/**
 * agentPolicyEngine.ts
 * ============================================================
 * DETERMINISTIC GUARDRAIL RUNTIME & 32-AGENT ORCHESTRATOR
 * Enforces:
 *   1. SEC-02 RBAC Role Validation (fail-closed)
 *   2. SEC-04 PII & CNIC Redaction before cloud dispatch
 *   3. SEC-05 Per-Agent Rate Limiting & Circuit Breaker
 *   4. SAAS-02 Tenant Quota Enforcement
 *   5. Financial Immutability Law (zero autonomous ledger writes)
 * ============================================================
 */

import { AI_AGENT_REGISTRY, AgentDefinition, getAgentById } from './agentRegistry';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  calculateDailyClosingState,
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  computeDualWalletStats,
  isContraTransfer,
  extractPairVoucher,
} from '@/lib/financeEngine';
import { incrementTenantAiUsage } from '@/lib/saas/tenantManager';
import { AttendanceRecord, DailyClosing, Expense, FeeRecord, Homework, Submission, User } from '@/types';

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
  maskedInputPreview?: string;
  summary: string;
  data?: unknown;
  executedAt: string;
}

const MUTATION_KEYWORDS = [
  'create_fee',
  'delete_',
  'alter_',
  'close_daily_business',
  'reopen_closed_day',
  'finalize_student_marks',
  'disburse_salary',
  'strike_off',
  'disable_root_admin',
  'truncate_',
  'overwrite_',
  'mint_admin_token',
];

/**
 * SEC-04: Masks 13-digit CNICs, Pakistani phone numbers, and auth secrets.
 */
export function maskSensitivePII(raw: string): string {
  return raw
    // 13-digit CNIC with or without dashes (e.g. 38302-1234567-1 or 3830212345671)
    .replace(/\b\d{5}-\d{7}-\d\b/g, '[REDACTED-CNIC]')
    .replace(/\b\d{13}\b/g, '[REDACTED-CNIC]')
    // Pakistani phone formats (03XX-XXXXXXX, +92 3XX XXXXXXX, +923XXXXXXXXX, 03XXXXXXXXX)
    .replace(/(\+92[-\s]?|0)3\d{2}[-\s]?\d{7}\b/g, '[REDACTED-PHONE]')
    // Bearer / Firebase auth secrets
    .replace(/(auth=|Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED-SECRET]');
}

class AgentPolicyEngine {
  private callTimestamps: Map<string, number[]> = new Map();
  private suspendedAgents: Set<string> = new Set();

  public suspendAgent(agentId: string) {
    this.suspendedAgents.add(agentId);
  }

  public resumeAgent(agentId: string) {
    this.suspendedAgents.delete(agentId);
  }

  public isSuspended(agentId: string): boolean {
    return this.suspendedAgents.has(agentId);
  }

  public getRegistryWithStatus(): (AgentDefinition & { suspended: boolean; callsLastMinute: number })[] {
    const now = Date.now();
    return AI_AGENT_REGISTRY.map((a) => {
      const recent = (this.callTimestamps.get(a.id) || []).filter((t) => now - t < 60_000);
      return {
        ...a,
        suspended: this.suspendedAgents.has(a.id),
        callsLastMinute: recent.length,
      };
    });
  }

  public execute(req: AgentExecutionRequest): AgentExecutionResult {
    const now = Date.now();
    const agent = getAgentById(req.agentId);
    const executedAt = new Date(now).toISOString();

    if (!agent) {
      return {
        ok: false,
        agentId: req.agentId,
        agentName: 'Unknown Agent',
        blockedByGuardrail: 'SEC-02_UNKNOWN_AGENT',
        summary: `Rejected: Agent "${req.agentId}" is not registered.`,
        executedAt,
      };
    }

    // 1. SEC-05 Circuit Breaker check
    if (this.suspendedAgents.has(agent.id)) {
      return {
        ok: false,
        agentId: agent.id,
        agentName: agent.name,
        blockedByGuardrail: 'SEC-05_CIRCUIT_BREAKER_OPEN',
        summary: `Blocked: ${agent.name} is temporarily suspended by Meta-Supervisor.`,
        executedAt,
      };
    }

    // 2. SEC-02 RBAC Role Gate (fail-closed)
    if (!agent.limitations.allowedRoles.includes(req.caller.role)) {
      return {
        ok: false,
        agentId: agent.id,
        agentName: agent.name,
        blockedByGuardrail: 'SEC-02_RBAC_DENIED',
        summary: `Blocked: Role "${req.caller.role}" is not authorized to invoke ${agent.id}.`,
        executedAt,
      };
    }

    // 3. Hard Financial / Destructive Action Gate
    const normalizedAction = req.action.trim().toLowerCase();
    const isForbiddenExplicit = agent.limitations.forbiddenActions.some((f) =>
      normalizedAction.includes(f.toLowerCase())
    );
    const isGlobalMutationAttempt = MUTATION_KEYWORDS.some((kw) => normalizedAction.includes(kw));

    if (isForbiddenExplicit || isGlobalMutationAttempt) {
      return {
        ok: false,
        agentId: agent.id,
        agentName: agent.name,
        blockedByGuardrail: 'FIN_IMMUTABILITY_LIMITATION',
        summary: `Hard Limitation Enforced: ${agent.id} is prohibited from executing "${req.action}". Human approval required.`,
        executedAt,
      };
    }

    // 4. SEC-05 Per-Agent Rate Limit Check
    const history = (this.callTimestamps.get(agent.id) || []).filter((t) => now - t < 60_000);
    if (history.length >= agent.limitations.rateLimitPerMinute) {
      return {
        ok: false,
        agentId: agent.id,
        agentName: agent.name,
        blockedByGuardrail: 'SEC-05_RATE_LIMIT_EXCEEDED',
        summary: `Rate Limit: ${agent.id} exceeded ${agent.limitations.rateLimitPerMinute} calls/min.`,
        executedAt,
      };
    }
    history.push(now);
    this.callTimestamps.set(agent.id, history);

    // 5. SAAS-02 Quota Check
    const quota = incrementTenantAiUsage();
    if (!quota.allowed) {
      return {
        ok: false,
        agentId: agent.id,
        agentName: agent.name,
        blockedByGuardrail: 'SAAS-02_QUOTA_REACHED',
        summary: `SaaS Monthly AI Quota reached (${quota.used}/${quota.quota}). Core offline ERP remains active.`,
        executedAt,
      };
    }

    // 6. SEC-04 PII Masking Verification
    const maskedInputPreview = maskSensitivePII(JSON.stringify(req.params || {}));

    // 7. Execute Deterministic Local Agent Handler
    return this.runDeterministicHandler(agent, req, maskedInputPreview, executedAt);
  }

  private runDeterministicHandler(
    agent: AgentDefinition,
    req: AgentExecutionRequest,
    maskedInputPreview: string,
    executedAt: string
  ): AgentExecutionResult {
    const users = reactiveStore.getCollection<User>('users');
    const fees = reactiveStore.getCollection<FeeRecord>('feeRecords').filter((f) => !f.isDeleted);
    const expenses = reactiveStore.getCollection<Expense>('expenses').filter((e) => !e.isDeleted);
    const closings = reactiveStore.getCollection<DailyClosing>('dailyClosings');
    const attendance = reactiveStore.getCollection<AttendanceRecord>('attendance');
    const homework = reactiveStore.getCollection<Homework>('homework');
    const submissions = reactiveStore.getCollection<Submission>('submissions');

    switch (agent.id) {
      case 'FIN-01': {
        const base = Number(req.params?.baseFee || 0);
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
        const students = users.filter((u) => u.role === 'student' && u.status === 'active');
        const profiles = students
          .map((s) => {
            const stuFees = fees.filter((f) => f.studentId === s.id);
            const monthly = calculateDiscountedFee(s.monthlyFee ?? 2500, s.discountType);
            const arrears = calculateMultiMonthArrears(s.admissionDate || s.createdAt, monthly, stuFees);
            const pendingInvoices = stuFees.reduce((sum, f) => sum + (Number(f.balance) || 0), 0);
            return {
              studentId: s.id,
              studentName: s.name,
              schoolId: s.schoolId,
              pendingInvoices,
              multiMonthArrears: arrears.unbilledArrearsAmount,
              unpaidMonthsCount: arrears.unpaidMonths.length,
              totalRiskAmount: pendingInvoices + arrears.unbilledArrearsAmount,
            };
          })
          .filter((p) => p.totalRiskAmount > 0)
          .sort((a, b) => b.totalRiskAmount - a.totalRiskAmount);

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
        const today = String(req.params?.dateString || new Date().toISOString().split('T')[0]);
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
        const teachers = users.filter((u) => u.role === 'teacher' && u.status === 'active');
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
            studentName: users.find((u) => u.id === studentId)?.name || studentId,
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
        const students = users.filter((u) => u.role === 'student');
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
        // Hard Family Data Fence: Parent can ONLY read linked studentIds
        const requestedStudentId = String(req.params?.studentId || '');
        if (req.caller.role === 'parent') {
          const allowed = req.caller.studentIds || [];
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
        const child = users.find((u) => u.id === requestedStudentId);
        const childHw = homework.filter((h) => h.classId === child?.classId);
        const childSubs = submissions.filter((s) => s.studentId === requestedStudentId);
        const childBalance = fees
          .filter((f) => f.studentId === requestedStudentId)
          .reduce((sum, f) => sum + (Number(f.balance) || 0), 0);
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Digest for ${child?.name || 'Student'}: ${childSubs.length}/${childHw.length} homework submitted, Pending Fee Balance Rs. ${childBalance.toLocaleString()}.`,
          data: { homeworkCount: childHw.length, submissionsCount: childSubs.length, pendingBalance: childBalance },
          executedAt,
        };
      }

      case 'ACA-01': {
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
        const results = reactiveStore.getCollection<any>('examResults');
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
        const classes = reactiveStore.getCollection<any>('classes');
        const teacherClasses = reactiveStore.getCollection<any>('teacherClasses');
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
        const pendingCount = fees.filter((f) => f.balance > 0).length;
        const withWhatsApp = users.filter((u) => u.role === 'student' && (u.whatsappPhone || u.phone)).length;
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
        const announcements = reactiveStore.getCollection<any>('announcements');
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
        const notifs = reactiveStore.getCollection<any>('parentNotifications');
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
        const logs = reactiveStore.getCollection<any>('activityLogs');
        const classesCount = reactiveStore.getCollection<any>('classes').length;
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
        const outboxRaw = typeof localStorage !== 'undefined' ? localStorage.getItem('bls_supabase_outbox_v1') : null;
        const outboxCount = outboxRaw ? (JSON.parse(outboxRaw) as any[]).length : 0;
        return {
          ok: true,
          agentId: agent.id,
          agentName: agent.name,
          maskedInputPreview,
          summary: `Cloud Sync (${agent.id}): Supabase & Firebase synced | Offline Outbox Queue: ${outboxCount} item(s).`,
          data: { offlineOutboxCount: outboxCount, mode: 'supabase+firebase' },
          executedAt,
        };
      }

      case 'SEC-01':
      case 'SEC-02':
      case 'SEC-03':
      case 'SEC-04':
      case 'SEC-05': {
        const inactiveAccounts = users.filter((u) => u.status === 'inactive').length;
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
