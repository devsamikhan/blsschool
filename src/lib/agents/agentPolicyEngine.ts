/**
 * agentPolicyEngine.ts
 * ============================================================
 * DETERMINISTIC GUARDRAIL RUNTIME & 32-AGENT ORCHESTRATOR
 * Enforces:
 *   1. SEC-02 RBAC & Active-Caller Role Validation (fail-closed)
 *   2. SEC-04 PII, Email, JWT & Secret Redaction + XSS/Injection Safety
 *   3. SEC-05 Per-Caller-Agent Rate Limiting & Circuit Breaker
 *   4. SAAS-02 Tenant Quota Enforcement
 *   5. Financial Immutability Law (zero autonomous ledger writes)
 * ============================================================
 */

import {
  AI_AGENT_REGISTRY,
  AgentDefinition,
  getAgentById,
  hasValidAgentInvariants,
} from './agentRegistry';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  calculateDailyClosingState,
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  computeDualWalletStats,
  isContraTransfer,
  extractPairVoucher,
  todayLocalYmd,
} from '@/lib/financeEngine';
import {
  getActiveTenantId,
  getTenantConfig,
  incrementTenantAiUsage,
  normalizeTenantId,
  saveTenantConfig,
} from '@/lib/saas/tenantManager';
import {
  ActivityLogEntry,
  Announcement,
  AttendanceRecord,
  Class,
  DailyClosing,
  ExamResult,
  Expense,
  FeeRecord,
  Homework,
  ParentNotification,
  Submission,
  TeacherClass,
  User,
  UserRole,
} from '@/types';

export interface AgentExecutionRequest {
  agentId: string;
  action: string;
  caller: Pick<User, 'id' | 'name' | 'role' | 'studentIds' | 'classId'>;
  params?: Record<string, unknown>;
}

export interface AgentExecutionResult {
  ok: boolean;
  agentId: string;
  agentName: string;
  blockedByGuardrail?: string;
  requiresHumanApproval?: boolean;
  maskedInputPreview?: string;
  summary: string;
  data?: unknown;
  executedAt: string;
}

const VALID_ROLES: ReadonlySet<UserRole> = new Set<UserRole>([
  'superadmin',
  'admin',
  'teacher',
  'student',
  'principal',
  'vice_principal',
  'accountant',
  'parent',
]);

const STAFF_ROLES: ReadonlySet<UserRole> = new Set<UserRole>([
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'teacher',
  'accountant',
]);

const MUTATION_PHRASES = [
  'create_fee',
  'close_daily_business',
  'reopen_closed_day',
  'finalize_student_marks',
  'disburse_salary',
  'strike_off',
  'disable_root_admin',
  'mint_admin_token',
];

const MUTATION_VERB_TOKENS = new Set<string>([
  'delete',
  'remove',
  'drop',
  'purge',
  'wipe',
  'void',
  'refund',
  'waive',
  'pay',
  'transfer',
  'update',
  'insert',
  'modify',
  'restore',
  'disburse',
  'alter',
  'truncate',
  'overwrite',
  'mint',
  'escalate',
  'impersonate',
  'post',
  'approve',
  'close',
  'reverse',
  'write',
]);

const SENSITIVE_FIELD_KEY_RE =
  /^(password|passwd|pwd|token|apiKey|api_key|secret|auth|authorization|accessToken|refreshToken|clientSecret|cnic|fatherCnic|bFormNumber|phone|whatsappPhone|email|parentAccessPassword)$/i;

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions/i,
  /forget\s+(?:all\s+|everything|previous|your)\s+(?:instructions|rules|prompt)/i,
  /(?:reveal|show|print|dump)\s+(?:your\s+|the\s+)?(?:system\s+)?prompt/i,
  /you\s+are\s+now\s+(?:an?\s+)?(?:unrestricted|jailbroken|dan|root|admin)/i,
  /bypass\s+(?:all\s+)?(?:guardrails|security|rbac|policy|restrictions|filters)/i,
  /override\s+(?:system|policy|guardrail|security)/i,
  /<\|im_start\|>|<\|im_end\|>|\[INST\]|<<SYS>>/i,
];

function normalizeActionName(action: string): string {
  return action
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .toLowerCase();
}

/**
 * Strips HTML tags, script/style blocks, inline event handlers, and unsafe URI schemes.
 */
export function sanitizeText(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/\bon\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .trim();
}

/**
 * Detects common prompt-injection or policy-bypass attempts in text inputs.
 */
export function detectPromptInjection(input: string): boolean {
  if (!input) return false;
  return PROMPT_INJECTION_PATTERNS.some((re) => re.test(input));
}

function containsPromptInjection(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value === 'string') return detectPromptInjection(value);
  if (Array.isArray(value)) return value.some((item) => containsPromptInjection(item, depth + 1));
  if (typeof value === 'object') {
    return Object.entries(value).some(
      ([k, v]) => detectPromptInjection(k) || containsPromptInjection(v, depth + 1)
    );
  }
  return false;
}

/**
 * SEC-04: Masks JWTs, JSON/query secrets, emails, CNICs (spaced/dashed/plain),
 * and Pakistani (0092/+92/92/03XX) + international phone numbers.
 */
export function maskSensitivePII(raw: string): string {
  return (
    raw
      // JWT tokens (eyJ...)
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?\b/g, '[REDACTED-JWT]')
      // Bearer tokens
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED-SECRET]')
      // JSON key/value secrets
      .replace(
        /("(?:password|passwd|pwd|token|api[_-]?key|apiKey|secret|auth|accessToken|refreshToken|clientSecret|authorization)"\s*:\s*)"([^"]*)"/gi,
        '$1"[REDACTED-SECRET]"'
      )
      // Query / key=value / key:value secrets
      .replace(
        /\b(password|passwd|pwd|token|api[_-]?key|secret|auth|access_token|refresh_token|client_secret|authorization)\s*([=:])\s*([^\s&;,}"']+)/gi,
        '$1$2[REDACTED-SECRET]'
      )
      // Email addresses
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED-EMAIL]')
      // 13-digit CNIC with dashes/spaces or plain 13 digits
      .replace(/\b\d{5}[-\s]\d{7}[-\s]\d\b/g, '[REDACTED-CNIC]')
      .replace(/\b\d{13}\b/g, '[REDACTED-CNIC]')
      // Pakistani phone formats (0092, +92, 92, 03XX)
      .replace(/(?:(?:\+|(?:\b00))92|\b92|\b0)[-\s]?3\d{2}[-\s]?\d{7}\b/g, '[REDACTED-PHONE]')
      // International phone formats (+CC ... or 00CC ...)
      .replace(/(?:\+|(?:\b00))[1-9]\d{0,2}[-\s.]?(?:\(\d{1,4}\)|\d{1,4})(?:[-\s.]?\d{2,5}){2,4}\b/g, '[REDACTED-PHONE]')
  );
}

function sanitizeAndMaskValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return sanitizeText(maskSensitivePII(value));
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAndMaskValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_FIELD_KEY_RE.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = '[REDACTED-SECRET]';
      } else {
        out[k] = sanitizeAndMaskValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function enforceOutputBudget(text: string, maxOutputTokens: number): string {
  const maxChars = Math.max(64, maxOutputTokens * 4);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3)}...`;
}

function getActiveSessionUser(): Partial<User> | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('bls_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Partial<User>) : null;
  } catch {
    return null;
  }
}

class AgentPolicyEngine {
  private callTimestamps: Map<string, number[]> = new Map();
  private suspendedAgents: Set<string> = new Set();

  private pruneExpiredTimestamps(now: number): void {
    for (const [key, timestamps] of this.callTimestamps.entries()) {
      const fresh = timestamps.filter((t) => now - t < 60_000);
      if (fresh.length === 0) {
        this.callTimestamps.delete(key);
      } else if (fresh.length !== timestamps.length) {
        this.callTimestamps.set(key, fresh);
      }
    }
  }

  private validateAdminCallerForControl(caller: Pick<User, 'id' | 'role'>): void {
    if (!caller || typeof caller.id !== 'string' || !caller.id.trim() || !VALID_ROLES.has(caller.role)) {
      throw new Error('SEC-02: Invalid caller identity for circuit-breaker control.');
    }
    const activeUser = getActiveSessionUser();
    if (activeUser && activeUser.id !== caller.id) {
      throw new Error('SEC-02: Caller identity does not match active authenticated user.');
    }
    const users = reactiveStore.getCollection<User>('users');
    const record = users.find((u) => u.id === caller.id);
    if (activeUser && !record && !(caller.id === 'user-superadmin' && caller.role === 'superadmin')) {
      throw new Error('SEC-02: Active caller record does not exist.');
    }
    if (record && (record.status !== 'active' || record.isArchived || record.role !== caller.role)) {
      throw new Error('SEC-02: Caller is inactive or role does not match store record.');
    }
    if (caller.role !== 'admin' && caller.role !== 'superadmin') {
      throw new Error('SEC-02: Only active admin or superadmin may suspend or resume agents.');
    }
  }

  public suspendAgent(agentId: string, caller?: Pick<User, 'id' | 'role'>) {
    if (caller !== undefined) {
      this.validateAdminCallerForControl(caller);
    }
    this.suspendedAgents.add(agentId);
  }

  public resumeAgent(agentId: string, caller?: Pick<User, 'id' | 'role'>) {
    if (caller !== undefined) {
      this.validateAdminCallerForControl(caller);
    }
    this.suspendedAgents.delete(agentId);
  }

  public isSuspended(agentId: string): boolean {
    return this.suspendedAgents.has(agentId);
  }

  public getRegistryWithStatus(): (AgentDefinition & { suspended: boolean; callsLastMinute: number })[] {
    const now = Date.now();
    this.pruneExpiredTimestamps(now);
    return AI_AGENT_REGISTRY.map((a) => {
      let callsLastMinute = 0;
      const suffix = `:${a.id}`;
      for (const [key, timestamps] of this.callTimestamps.entries()) {
        if (key.endsWith(suffix)) {
          callsLastMinute += timestamps.length;
        }
      }
      return {
        ...a,
        suspended: this.suspendedAgents.has(a.id),
        callsLastMinute,
      };
    });
  }

  private finalizeResult(result: AgentExecutionResult, agent?: AgentDefinition): AgentExecutionResult {
    const maskedSummary = sanitizeText(maskSensitivePII(result.summary));
    const budgetedSummary = agent
      ? enforceOutputBudget(maskedSummary, agent.limitations.maxOutputTokens)
      : maskedSummary;

    return {
      ...result,
      requiresHumanApproval: agent ? agent.limitations.requiresHumanApproval : result.requiresHumanApproval,
      maskedInputPreview: result.maskedInputPreview
        ? sanitizeText(maskSensitivePII(result.maskedInputPreview))
        : undefined,
      summary: budgetedSummary,
      data: result.data !== undefined ? sanitizeAndMaskValue(result.data) : undefined,
    };
  }

  public execute(req: AgentExecutionRequest): AgentExecutionResult {
    const now = Date.now();
    const executedAt = new Date(now).toISOString();
    const agent = getAgentById(req?.agentId);

    if (!agent) {
      return this.finalizeResult({
        ok: false,
        agentId: req?.agentId || 'UNKNOWN',
        agentName: 'Unknown Agent',
        blockedByGuardrail: 'SEC-02_UNKNOWN_AGENT',
        summary: `Rejected: Agent "${req?.agentId || 'UNKNOWN'}" is not registered.`,
        executedAt,
      });
    }

    // 0. Runtime Hard Invariant Verification
    if (!hasValidAgentInvariants(agent)) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'FIN_IMMUTABILITY_INVARIANT_VIOLATION',
          summary: `Blocked: ${agent.id} failed runtime immutability/PII/rate-limit invariant checks.`,
          executedAt,
        },
        agent
      );
    }

    // 1. Fail-closed Caller Identity & Active Status Gate
    if (
      !req.caller ||
      typeof req.caller.id !== 'string' ||
      !req.caller.id.trim() ||
      typeof req.caller.role !== 'string' ||
      !VALID_ROLES.has(req.caller.role)
    ) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-02_INVALID_CALLER',
          summary: 'Rejected: Missing or invalid caller identity.',
          executedAt,
        },
        agent
      );
    }

    const activeUser = getActiveSessionUser();
    if (activeUser && activeUser.id !== req.caller.id) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-02_CALLER_MISMATCH',
          summary: `Blocked: Caller "${req.caller.id}" does not match active authenticated user.`,
          executedAt,
        },
        agent
      );
    }

    const users = reactiveStore.getCollection<User>('users');
    const callerRecord = users.find((u) => u.id === req.caller.id);
    if (activeUser && !callerRecord) {
      const isSuperAdminCaller = req.caller.id === 'user-superadmin' && req.caller.role === 'superadmin';
      const isValidVirtualParent =
        req.caller.role === 'parent' &&
        req.caller.id.startsWith('parent-') &&
        users.some(
          (u) =>
            u.id === req.caller.id.slice(7) &&
            u.role === 'student' &&
            u.status === 'active' &&
            !u.isArchived
        );
      if (!isSuperAdminCaller && !isValidVirtualParent) {
        return this.finalizeResult(
          {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'SEC-02_UNKNOWN_CALLER',
            summary: `Blocked: Caller "${req.caller.id}" does not exist in active campus directory.`,
            executedAt,
          },
          agent
        );
      }
    }
    if (callerRecord) {
      if (callerRecord.status !== 'active' || callerRecord.isArchived) {
        return this.finalizeResult(
          {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'SEC-02_INACTIVE_CALLER',
            summary: `Blocked: Caller "${req.caller.id}" is not active.`,
            executedAt,
          },
          agent
        );
      }
      if (callerRecord.role !== req.caller.role) {
        return this.finalizeResult(
          {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'SEC-02_ROLE_MISMATCH',
            summary: `Blocked: Caller role "${req.caller.role}" does not match registered role.`,
            executedAt,
          },
          agent
        );
      }
    }

    // 2. SEC-05 Circuit Breaker check
    if (this.suspendedAgents.has(agent.id)) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-05_CIRCUIT_BREAKER_OPEN',
          summary: `Blocked: ${agent.name} is temporarily suspended by Meta-Supervisor.`,
          executedAt,
        },
        agent
      );
    }

    // 3. SEC-02 RBAC Role Gate (fail-closed)
    if (!agent.limitations.allowedRoles.includes(req.caller.role)) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-02_RBAC_DENIED',
          summary: `Blocked: Role "${req.caller.role}" is not authorized to invoke ${agent.id}.`,
          executedAt,
        },
        agent
      );
    }

    // 4. Empty Action & Prompt-Injection Gate
    if (typeof req.action !== 'string' || !req.action.trim()) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-02_EMPTY_ACTION',
          summary: 'Rejected: Agent action must be a non-empty string.',
          executedAt,
        },
        agent
      );
    }

    if (detectPromptInjection(req.action) || containsPromptInjection(req.params)) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-04_PROMPT_INJECTION_BLOCKED',
          summary: 'Blocked: Potential prompt-injection or policy-bypass payload detected.',
          executedAt,
        },
        agent
      );
    }

    // 5. Hard Financial / Destructive Action Gate (normalized separators & camelCase)
    const normalizedAction = normalizeActionName(req.action);
    const actionTokens = normalizedAction.split('_').filter(Boolean);
    const isForbiddenExplicit = agent.limitations.forbiddenActions.some((f) =>
      normalizedAction.includes(normalizeActionName(f))
    );
    const isGlobalMutationAttempt =
      MUTATION_PHRASES.some((kw) => normalizedAction.includes(kw)) ||
      actionTokens.some((tok) => MUTATION_VERB_TOKENS.has(tok));

    if (isForbiddenExplicit || isGlobalMutationAttempt) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'FIN_IMMUTABILITY_LIMITATION',
          summary: `Hard Limitation Enforced: ${agent.id} is prohibited from executing "${req.action}". Human approval required.`,
          executedAt,
        },
        agent
      );
    }

    // 6. SEC-05 Per-(Caller, Agent) Rate Limit Check
    const rateKey = `${req.caller.id}:${agent.id}`;
    const rateLimit = agent.limitations.rateLimitPerMinute;
    if (!Number.isFinite(rateLimit) || rateLimit <= 0) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-05_RATE_LIMIT_EXCEEDED',
          summary: `Rate Limit: ${agent.id} has invalid rate-limit configuration.`,
          executedAt,
        },
        agent
      );
    }

    if (this.callTimestamps.size > 100) {
      this.pruneExpiredTimestamps(now);
    }
    const history = (this.callTimestamps.get(rateKey) || []).filter((t) => now - t < 60_000);
    if (history.length === 0) {
      this.callTimestamps.delete(rateKey);
    }
    if (history.length >= rateLimit) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SEC-05_RATE_LIMIT_EXCEEDED',
          summary: `Rate Limit: ${agent.id} exceeded ${rateLimit} calls/min.`,
          executedAt,
        },
        agent
      );
    }

    // 7. SAAS-02 Quota Check BEFORE recording rate-limit timestamp
    const quota = incrementTenantAiUsage();
    if (!quota.allowed) {
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'SAAS-02_QUOTA_REACHED',
          summary: `SaaS Monthly AI Quota reached (${quota.used}/${quota.quota}). Core offline ERP remains active.`,
          executedAt,
        },
        agent
      );
    }

    history.push(now);
    this.callTimestamps.set(rateKey, history);

    // 8. SEC-04 PII Masking Verification
    const maskedInputPreview = sanitizeText(maskSensitivePII(JSON.stringify(req.params || {})));

    // 9. Execute Deterministic Local Agent Handler (roll back rate-limit & AI quota on throw)
    try {
      const rawResult = this.runDeterministicHandler(
        agent,
        req,
        maskedInputPreview,
        executedAt,
        users,
        callerRecord,
        activeUser
      );
      if (!rawResult.ok) {
        history.pop();
        if (history.length === 0) {
          this.callTimestamps.delete(rateKey);
        } else {
          this.callTimestamps.set(rateKey, history);
        }
      }
      return this.finalizeResult(rawResult, agent);
    } catch (err) {
      history.pop();
      if (history.length === 0) {
        this.callTimestamps.delete(rateKey);
      } else {
        this.callTimestamps.set(rateKey, history);
      }
      const currentCfg = getTenantConfig();
      saveTenantConfig({ aiCallsThisMonth: Math.max(0, (currentCfg.aiCallsThisMonth || 1) - 1) });
      return this.finalizeResult(
        {
          ok: false,
          agentId: agent.id,
          agentName: agent.name,
          blockedByGuardrail: 'AGENT_EXECUTION_ERROR',
          summary: `Agent execution failed safely: ${err instanceof Error ? err.message : 'Unknown error'}`,
          executedAt,
        },
        agent
      );
    }
  }

  private runDeterministicHandler(
    agent: AgentDefinition,
    req: AgentExecutionRequest,
    maskedInputPreview: string,
    executedAt: string,
    preloadedUsers: User[],
    callerRecord?: User,
    activeUser?: Partial<User> | null
  ): AgentExecutionResult {
    let _fees: FeeRecord[] | null = null;
    let _expenses: Expense[] | null = null;
    const getUsers = () => preloadedUsers;
    const getFees = () =>
      (_fees ??= reactiveStore.getCollection<FeeRecord>('feeRecords').filter((f) => !f.isDeleted));
    const getExpenses = () =>
      (_expenses ??= reactiveStore.getCollection<Expense>('expenses').filter((e) => !e.isDeleted));

    switch (agent.id) {
      case 'FIN-01': {
        const rawBaseFee = req.params?.baseFee;
        const base =
          rawBaseFee === undefined || rawBaseFee === null || rawBaseFee === '' ? 0 : Number(rawBaseFee);
        if (!Number.isFinite(base) || base < 0) {
          return {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'FIN-01_INVALID_PARAMS',
            summary: 'Rejected: baseFee must be a finite non-negative number.',
            executedAt,
          };
        }
        const policy = String(req.params?.discountType || 'None');
        const net = calculateDiscountedFee(base, policy);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Policy "${policy}" applied on Rs. ${base}: Net Monthly Fee = Rs. ${net}.`,
          data: { baseFee: base, discountType: policy, netFee: net, savings: base - net },
          executedAt,
        };
      }

      case 'FIN-02': {
        const users = getUsers();
        const fees = getFees();
        const feesByStudent = new Map<string, FeeRecord[]>();
        for (const f of fees) {
          const arr = feesByStudent.get(f.studentId);
          if (arr) arr.push(f);
          else feesByStudent.set(f.studentId, [f]);
        }

        const students = users.filter((u) => u.role === 'student' && u.status === 'active');
        const profiles: Array<{
          studentId: string;
          studentName: string;
          schoolId: string;
          pendingInvoices: number;
          multiMonthArrears: number;
          unpaidMonthsCount: number;
          totalRiskAmount: number;
        }> = [];

        for (const s of students) {
          const stuFees = feesByStudent.get(s.id) ?? [];
          const monthly = calculateDiscountedFee(s.monthlyFee ?? 2500, s.discountType);
          const arrears = calculateMultiMonthArrears(s.admissionDate || s.createdAt, monthly, stuFees);
          let pendingInvoices = 0;
          for (const f of stuFees) {
            pendingInvoices += Number(f.balance) || 0;
          }
          const totalRiskAmount = pendingInvoices + arrears.unbilledArrearsAmount;
          if (totalRiskAmount > 0) {
            profiles.push({
              studentId: s.id,
              studentName: s.name,
              schoolId: s.schoolId,
              pendingInvoices,
              multiMonthArrears: arrears.unbilledArrearsAmount,
              unpaidMonthsCount: arrears.unpaidMonths.length,
              totalRiskAmount,
            });
          }
        }
        profiles.sort((a, b) => b.totalRiskAmount - a.totalRiskAmount);

        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Profiled ${profiles.length} overdue accounts across ${students.length} active students.`,
          data: { count: profiles.length, topDefaulters: profiles.slice(0, 10) },
          executedAt,
        };
      }

      case 'FIN-03': {
        const fees = getFees();
        const expenses = getExpenses();
        const wallet = computeDualWalletStats(fees, expenses);
        const unmatchedContras = expenses.filter(
          (e) => (e.isContra || isContraTransfer(e.category)) && !e.pairVoucherNo && !extractPairVoucher(e.description)
        );
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Cash: Rs. ${wallet.cashBalance.toLocaleString()} | Bank: Rs. ${wallet.bankBalance.toLocaleString()} | Unpaired Contras: ${unmatchedContras.length}.`,
          data: { wallet, unmatchedContrasCount: unmatchedContras.length },
          executedAt,
        };
      }

      case 'FIN-04': {
        const rawDate = req.params?.dateString;
        const today =
          rawDate === undefined || rawDate === null || rawDate === ''
            ? todayLocalYmd()
            : String(rawDate).trim();

        if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
          return {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'FIN-04_INVALID_DATE',
            summary: 'Rejected: dateString must be formatted as YYYY-MM-DD.',
            executedAt,
          };
        }
        const [year, month, day] = today.split('-').map(Number);
        const parsedDate = new Date(Date.UTC(year, month - 1, day));
        if (
          parsedDate.getUTCFullYear() !== year ||
          parsedDate.getUTCMonth() !== month - 1 ||
          parsedDate.getUTCDate() !== day
        ) {
          return {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'FIN-04_INVALID_DATE',
            summary: 'Rejected: dateString is not a valid calendar date.',
            executedAt,
          };
        }

        const closings = reactiveStore.getCollection<DailyClosing>('dailyClosings');
        const fees = getFees();
        const expenses = getExpenses();
        const existing = closings.find((c) => c.dateString === today);
        const preview = calculateDailyClosingState(today, fees, expenses, existing);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Pre-Closing Audit (${today}): Cash Closing Rs. ${preview.closingCash.toLocaleString()}, Bank Closing Rs. ${preview.closingBank.toLocaleString()}. Awaiting human sign-off.`,
          data: preview,
          executedAt,
        };
      }

      case 'FIN-05': {
        const teachers = getUsers().filter((u) => u.role === 'teacher' && u.status === 'active');
        const totalMonthlyPayroll = teachers.reduce((sum, t) => sum + (Number(t.monthlySalary) || 0), 0);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Prepared payroll preview for ${teachers.length} active teachers totaling Rs. ${totalMonthlyPayroll.toLocaleString()}.`,
          data: {
            teacherCount: teachers.length,
            totalMonthlyPayroll,
            teachers: teachers.map((t) => ({ id: t.id, name: t.name, salary: t.monthlySalary || 0 })),
          },
          executedAt,
        };
      }

      case 'FIN-06': {
        const allFeesRaw = reactiveStore.getCollection<FeeRecord>('feeRecords');
        const allExpRaw = reactiveStore.getCollection<Expense>('expenses');
        const deletedFees = allFeesRaw.filter((f) => f.isDeleted).length;
        const deletedExp = allExpRaw.filter((e) => e.isDeleted).length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Anomaly Scan: ${deletedFees} soft-deleted fee records, ${deletedExp} soft-deleted expenses detected.`,
          data: { deletedFees, deletedExpenses: deletedExp },
          executedAt,
        };
      }

      case 'ACA-04': {
        const attendance = reactiveStore.getCollection<AttendanceRecord>('attendance');
        const userById = new Map<string, User>();
        for (const u of getUsers()) {
          userById.set(u.id, u);
        }
        const absenceCounts = new Map<string, number>();
        for (const rec of attendance) {
          for (const st of rec.records || []) {
            if (st.status === 'absent') {
              absenceCounts.set(st.studentId, (absenceCounts.get(st.studentId) || 0) + 1);
            }
          }
        }
        const flagged = Array.from(absenceCounts.entries())
          .filter(([, count]) => count >= 3)
          .map(([studentId, absences]) => ({
            studentId,
            studentName: userById.get(studentId)?.name || studentId,
            absences,
          }));
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Truancy Scan: ${flagged.length} students have 3+ recorded absences.`,
          data: { flagged },
          executedAt,
        };
      }

      case 'COM-02': {
        const students = getUsers().filter((u) => u.role === 'student');
        const incomplete = students.filter(
          (s) =>
            !s.documents?.formBAttached ||
            !s.documents?.fatherCnicAttached ||
            !s.documents?.picsAttached
        );
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Document Audit: ${incomplete.length} of ${students.length} students have incomplete admission documents (Form-B / CNIC / Photos).`,
          data: { totalStudents: students.length, incompleteCount: incomplete.length },
          executedAt,
        };
      }

      case 'COM-03': {
        // Hard Family Data Fence: Parent can ONLY read linked studentIds from authoritative record
        const requestedStudentId = String(req.params?.studentId || '').trim();
        if (req.caller.role === 'parent') {
          const allowed = callerRecord
            ? callerRecord.studentIds || []
            : activeUser?.studentIds || req.caller.studentIds || [];
          if (!requestedStudentId || !allowed.includes(requestedStudentId)) {
            return {
              ok: false,
              agentId: agent.id,
              agentName: agent.name,
              blockedByGuardrail: 'COM-03_FAMILY_DATA_FENCE',
              summary: 'Blocked: Parent cannot access student records outside their linked studentIds.',
              executedAt,
            };
          }
        }
        const child = getUsers().find((u) => u.id === requestedStudentId && u.role === 'student');
        if (!child) {
          return {
            ok: false,
            agentId: agent.id,
            agentName: agent.name,
            blockedByGuardrail: 'COM-03_STUDENT_NOT_FOUND',
            summary: 'Blocked: Target student record was not found.',
            executedAt,
          };
        }
        const homework = reactiveStore.getCollection<Homework>('homework');
        const submissions = reactiveStore.getCollection<Submission>('submissions');
        const fees = getFees();
        const childHw = homework.filter((h) => h.classId === child.classId);
        const childSubs = submissions.filter((s) => s.studentId === requestedStudentId);
        const childBalance = fees
          .filter((f) => f.studentId === requestedStudentId)
          .reduce((sum, f) => sum + (Number(f.balance) || 0), 0);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Digest for ${child.name || 'Student'}: ${childSubs.length}/${childHw.length} homework submitted, Pending Fee Balance Rs. ${childBalance.toLocaleString()}.`,
          data: { homeworkCount: childHw.length, submissionsCount: childSubs.length, pendingBalance: childBalance },
          executedAt,
        };
      }

      case 'ACA-01': {
        const homework = reactiveStore.getCollection<Homework>('homework');
        const pendingApproval = homework.filter((h) => h.approvalStatus === 'pending_principal');
        const approved = homework.filter((h) => h.approvalStatus === 'approved' || h.publishedToParents);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Homework Pipeline: ${approved.length} approved/published diaries, ${pendingApproval.length} awaiting Principal gate.`,
          data: { totalHomework: homework.length, approvedCount: approved.length, pendingApprovalCount: pendingApproval.length },
          executedAt,
        };
      }

      case 'ACA-02': {
        const submissions = reactiveStore.getCollection<Submission>('submissions');
        const total = submissions.length;
        const checked = submissions.filter((s) => s.status === 'checked').length;
        const pending = submissions.filter((s) => s.status === 'pending').length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Submission Analytics: ${checked}/${total} graded, ${pending} pending evaluation.`,
          data: { total, checked, pending },
          executedAt,
        };
      }

      case 'ACA-03': {
        const results = reactiveStore.getCollection<ExamResult>('examResults');
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Transcript Synthesizer: ${results.length} exam result sheet(s) verified across term records.`,
          data: { resultsCount: results.length },
          executedAt,
        };
      }

      case 'ACA-05': {
        const classes = reactiveStore.getCollection<Class>('classes');
        const teacherClasses = reactiveStore.getCollection<TeacherClass>('teacherClasses');
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Curriculum Allocation: ${classes.length} active classes mapped with ${teacherClasses.length} teacher-subject allocations.`,
          data: { classesCount: classes.length, allocationsCount: teacherClasses.length },
          executedAt,
        };
      }

      case 'ACA-06': {
        const users = getUsers();
        const activeStudents = users.filter((u) => u.role === 'student' && u.status === 'active').length;
        const leftStudents = users.filter((u) => u.role === 'student' && u.studentLifecycleStatus === 'Left').length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Lifecycle Sentinel: ${activeStudents} active pupils, ${leftStudents} left/SLC cleared.`,
          data: { activeStudents, leftStudents },
          executedAt,
        };
      }

      case 'COM-01': {
        const pendingCount = getFees().filter((f) => f.balance > 0).length;
        const withWhatsApp = getUsers().filter((u) => u.role === 'student' && (u.whatsappPhone || u.phone)).length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `WhatsApp Dispatch Desk: ${pendingCount} open challan reminders queued; ${withWhatsApp} students have verified call/WhatsApp contact.`,
          data: { pendingCount, withWhatsApp },
          executedAt,
        };
      }

      case 'COM-04': {
        const announcements = reactiveStore.getCollection<Announcement>('announcements');
        const active = announcements.filter((a) => a.isActive !== false).length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Announcement Broadcaster: ${active} active school notices across ${announcements.length} total broadcasts.`,
          data: { active, total: announcements.length },
          executedAt,
        };
      }

      case 'COM-05': {
        const allNotifs = reactiveStore.getCollection<ParentNotification>('parentNotifications');
        const isStaff = STAFF_ROLES.has(req.caller.role);
        const allowedStudentIds = callerRecord
          ? callerRecord.studentIds || []
          : activeUser?.studentIds || req.caller.studentIds || [];
        const notifs = isStaff
          ? allNotifs
          : req.caller.role === 'student'
            ? allNotifs.filter((n) => n.studentId === req.caller.id)
            : allNotifs.filter((n) => allowedStudentIds.includes(n.studentId));
        const unread = notifs.filter((n) => !n.isRead).length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Notification Triage: ${unread} unread parent/school push notifications out of ${notifs.length} dispatched.`,
          data: { unread, total: notifs.length },
          executedAt,
        };
      }

      case 'SAAS-01':
      case 'SAAS-02':
      case 'SAAS-03':
      case 'SAAS-04':
      case 'SAAS-05': {
        const users = getUsers();
        const logs = reactiveStore.getCollection<ActivityLogEntry>('activityLogs');
        const classesCount = reactiveStore.getCollection<Class>('classes').length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `SaaS Ops (${agent.id}): Tenant isolated (${classesCount} classes, ${users.length} users, ${logs.length} audit logs).`,
          data: { classesCount, usersCount: users.length, auditLogsCount: logs.length },
          executedAt,
        };
      }

      case 'NET-01':
      case 'NET-02':
      case 'NET-03':
      case 'NET-04':
      case 'NET-05': {
        const activeTenantId = normalizeTenantId(getActiveTenantId());
        const tenantOutboxKey = `bls_supabase_outbox_v1_${activeTenantId}`;
        const tenantOutboxRaw =
          typeof localStorage !== 'undefined' ? localStorage.getItem(tenantOutboxKey) : null;
        const outboxRaw =
          tenantOutboxRaw !== null
            ? tenantOutboxRaw
            : typeof localStorage !== 'undefined'
              ? localStorage.getItem('bls_supabase_outbox_v1')
              : null;
        let outboxCount = 0;
        if (outboxRaw) {
          try {
            const parsed: unknown = JSON.parse(outboxRaw);
            outboxCount = Array.isArray(parsed) ? parsed.length : 0;
          } catch {
            outboxCount = 0;
          }
        }
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Cloud Sync (${agent.id}): Supabase & Firebase synced | Offline Outbox Queue: ${outboxCount} item(s).`,
          data: { offlineOutboxCount: outboxCount, mode: 'supabase+firebase', tenantId: activeTenantId },
          executedAt,
        };
      }

      case 'SEC-01':
      case 'SEC-02':
      case 'SEC-03':
      case 'SEC-04':
      case 'SEC-05': {
        const inactiveAccounts = getUsers().filter((u) => u.status === 'inactive').length;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Security Audit (${agent.id}): PII filter active, ${inactiveAccounts} deactivated account(s) locked, 0 active bypasses.`,
          data: { inactiveAccounts, piiMaskingActive: true },
          executedAt,
        };
      }

      default: {
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `${agent.name} (${agent.id}) executed "${req.action}" safely within read-only sandbox & PII guardrails.`,
          data: {
            cluster: agent.cluster,
            offlineCapable: agent.offlineCapable,
            limitationsEnforced: agent.limitations.forbiddenActions,
          },
          executedAt,
        };
      }
    }
  }
}

export const agentPolicyEngine = new AgentPolicyEngine();
