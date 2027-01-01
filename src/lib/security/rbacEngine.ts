/**
 * Enterprise RBAC Engine, Active Session Registry & Maker-Checker Approval Queue.
 *
 * SECURITY BOUNDARY NOTICE (DEFENSE-IN-DEPTH ONLY):
 * Client-side RBAC checks in this module exist strictly for UX gating and
 * client-side defense-in-depth. Because browser/desktop JavaScript state can
 * be inspected or tampered with locally, ALL authoritative authorization MUST
 * be enforced server-side via verified Supabase JWT RLS policies, database
 * triggers (`trg_prevent_user_self_escalation`), `SECURITY DEFINER` RPC guards,
 * and Edge Functions (`bls-auth`, `bls-activation`).
 */

const WILDCARD_STUDENT_ID_TOKENS = new Set(['*', 'all', 'any', '%', 'null', 'undefined']);

/**
 * Sanitizes parent `studentIds` lists by dropping non-strings, empty/whitespace values,
 * wildcard tokens (`*`, `all`, `%`, `any`), and duplicates.
 */
export function sanitizeParentStudentIds(studentIds: unknown): string[] {
  if (!Array.isArray(studentIds)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of studentIds) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (WILDCARD_STUDENT_ID_TOKENS.has(trimmed.toLowerCase())) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Checks whether an active, non-archived parent account is explicitly linked to
 * a concrete (non-empty, non-wildcard) student ID.
 * Note: UI defense-in-depth helper — authoritative enforcement lives in SQL `app_is_parent_of`.
 */
export function isParentLinkedToStudent(
  parent:
    | (Pick<User, 'role' | 'studentIds'> & Partial<Pick<User, 'status' | 'isArchived'>>)
    | null
    | undefined,
  studentId: string | null | undefined
): boolean {
  if (!parent || parent.role !== 'parent' || parent.isArchived || parent.status === 'inactive') {
    return false;
  }
  if (typeof studentId !== 'string') return false;
  const target = studentId.trim();
  if (!target || WILDCARD_STUDENT_ID_TOKENS.has(target.toLowerCase())) {
    return false;
  }
  return sanitizeParentStudentIds(parent.studentIds).includes(target);
}

import type {
  StudentLifecycleStatus,
  User,
  UserApprovalRequest,
  UserPermissionKey,
  UserRole,
  UserSessionRecord,
} from '@/types';
import { dispatchCustomEvent, EVENTS } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  getActiveTenantId,
  normalizeTenantId,
  SUPERADMIN_TENANT_ID,
} from '@/lib/saas/tenantManager';
import { pushMutationToSupabase } from '@/lib/supabase/supabaseSync';
import { recordActivityLog } from '@/lib/api';
import { syncPendingMonthlyFeesForStudent } from '@/lib/DataManager';
import { timingSafeEqual } from '@/lib/security/credentialCrypto';

export type PermissionGroup =
  | 'Users & Access'
  | 'Finance & Payroll'
  | 'Academics & Reports';

export interface PermissionDefinition {
  key: UserPermissionKey;
  label: string;
  description: string;
  group: PermissionGroup;
}

export const ALL_PERMISSION_DEFINITIONS: PermissionDefinition[] = [
  {
    key: 'users.view',
    label: 'View Directory',
    description: 'Browse campus students, teachers, parents, and staff profiles.',
    group: 'Users & Access',
  },
  {
    key: 'users.create',
    label: 'Create Accounts',
    description: 'Admit new students or register staff, teachers, and parent accounts.',
    group: 'Users & Access',
  },
  {
    key: 'users.edit',
    label: 'Edit Profiles',
    description: 'Update user contact details, classes, and demographic records.',
    group: 'Users & Access',
  },
  {
    key: 'users.archive',
    label: 'Archive / Strike Off',
    description: 'Soft-archive staff or strike off/leave students safely.',
    group: 'Users & Access',
  },
  {
    key: 'users.reset_credentials',
    label: 'Reset Passwords & PINs',
    description: 'Issue temporary passwords, 4-digit PINs, and force session logouts.',
    group: 'Users & Access',
  },
  {
    key: 'users.manage_permissions',
    label: 'Manage RBAC Permissions',
    description: 'Customize per-user capability overrides and security policies.',
    group: 'Users & Access',
  },
  {
    key: 'approvals.review',
    label: 'Review Approval Queue',
    description: 'Approve or reject Maker-Checker requests from campus staff.',
    group: 'Users & Access',
  },
  {
    key: 'fees.collect',
    label: 'Collect Fees',
    description: 'Receive student fee payments and issue cash/bank vouchers.',
    group: 'Finance & Payroll',
  },
  {
    key: 'fees.waive',
    label: 'Waive / Discount Fees',
    description: 'Apply fee concessions, scholarships, or late-fine waivers.',
    group: 'Finance & Payroll',
  },
  {
    key: 'salary.disburse',
    label: 'Disburse Staff Payroll',
    description: 'Process monthly staff salary runs and payroll payouts.',
    group: 'Finance & Payroll',
  },
  {
    key: 'attendance.unlock',
    label: 'Unlock Locked Attendance',
    description: 'Re-open finalized daily attendance registers for correction.',
    group: 'Academics & Reports',
  },
  {
    key: 'reports.export',
    label: 'Export Reports & Slips',
    description: 'Export CSV, PDF, and official campus academic/finance statements.',
    group: 'Academics & Reports',
  },
];

const ALL_PERMISSION_KEYS: UserPermissionKey[] = ALL_PERMISSION_DEFINITIONS.map((d) => d.key);
const VALID_PERMISSION_SET = new Set<UserPermissionKey>(ALL_PERMISSION_KEYS);

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, UserPermissionKey[]> = {
  superadmin: [...ALL_PERMISSION_KEYS],
  admin: [...ALL_PERMISSION_KEYS],
  principal: [
    'users.view',
    'users.create',
    'users.edit',
    'users.archive',
    'users.reset_credentials',
    'attendance.unlock',
    'reports.export',
    'approvals.review',
  ],
  vice_principal: ['users.view', 'fees.collect', 'attendance.unlock', 'reports.export'],
  // A-05 Maker-Checker: accountant intentionally omits 'fees.waive' and 'approvals.review'.
  // Fee concessions, waivers, and refunds require principal/admin/superadmin approval or explicit override.
  accountant: ['users.view', 'fees.collect', 'salary.disburse', 'reports.export'],
  teacher: ['users.view', 'reports.export'],
  parent: [],
  student: [],
};

function isKnownRole(role: unknown): role is UserRole {
  return (
    typeof role === 'string' &&
    Object.prototype.hasOwnProperty.call(DEFAULT_ROLE_PERMISSIONS, role)
  );
}

const APPROVER_ROLES = new Set<UserRole>(['admin', 'principal', 'superadmin']);
const SESSIONS_KEY_PREFIX = 'bls_user_sessions_v1_';
const APPROVALS_KEY_PREFIX = 'bls_user_approvals_v1_';
const MAX_SESSIONS_PER_USER = 15;
const MAX_SESSIONS_PER_TENANT = 150;
const MAX_APPROVALS_PER_TENANT = 250;

const memoryFallbackStore = new Map<string, string>();
const executedRequestIds = new Set<string>();

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_SEAL_DOMAIN = 'bls-school-auth-seal-v1';
const VALID_LIFECYCLE_STATUSES = new Set<StudentLifecycleStatus>([
  'Active',
  'Left',
  'Alumni',
  'Struck Off',
]);

function isHeadlessTestEnvironment(): boolean {
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as { env?: { MODE?: string } }).env
      : undefined;
  if (metaEnv?.MODE === 'test') return true;
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
}

function computeRbacSessionSeal(payload: {
  id: string;
  role: string;
  tenantId: string;
  iat: number;
  exp: number;
  nonce: string;
}): string {
  const input = `${SESSION_SEAL_DOMAIN}|${payload.nonce}|${payload.id}|${payload.role}|${payload.tenantId}|${payload.iat}|${payload.exp}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 ^= h2 >>> 15;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function verifySealedSessionTokenForUser(
  rawSession: string,
  user: User
): { valid: boolean; iat: number } {
  if (!rawSession || typeof rawSession !== 'string') {
    return { valid: false, iat: 0 };
  }
  let decoded = '';
  try {
    decoded = decodeURIComponent(escape(atob(rawSession)));
  } catch {
    try {
      decoded = atob(rawSession);
    } catch {
      return { valid: false, iat: 0 };
    }
  }
  if (!decoded.trim().startsWith('{')) {
    return { valid: false, iat: 0 };
  }
  try {
    const parsed = JSON.parse(decoded) as {
      v?: number;
      id?: string;
      role?: string;
      tenantId?: string;
      iat?: number;
      exp?: number;
      nonce?: string;
      seal?: string;
    };
    const now = Date.now();
    const expectedTenantId =
      user.role === 'superadmin' ? SUPERADMIN_TENANT_ID : normalizeTenantId(user.tenantId);

    if (
      parsed.v !== 1 ||
      typeof parsed.id !== 'string' ||
      typeof parsed.role !== 'string' ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      parsed.iat < 0 ||
      parsed.iat > now + 60_000 ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.iat > parsed.exp ||
      typeof parsed.nonce !== 'string' ||
      parsed.nonce.length < 16 ||
      typeof parsed.seal !== 'string'
    ) {
      return { valid: false, iat: 0 };
    }
    if (now > parsed.exp || parsed.exp - now > SESSION_TTL_MS + 60_000) {
      return { valid: false, iat: 0 };
    }
    if (
      parsed.id !== user.id ||
      parsed.role !== user.role ||
      parsed.tenantId !== expectedTenantId
    ) {
      return { valid: false, iat: 0 };
    }

    const expectedSeal = computeRbacSessionSeal({
      id: parsed.id,
      role: parsed.role,
      tenantId: parsed.tenantId,
      iat: parsed.iat,
      exp: parsed.exp,
      nonce: parsed.nonce,
    });
    if (!timingSafeEqual(parsed.seal, expectedSeal)) {
      return { valid: false, iat: 0 };
    }
    return { valid: true, iat: parsed.iat };
  } catch {
    return { valid: false, iat: 0 };
  }
}

type ActorSessionResolution =
  | { status: 'none' }
  | { status: 'valid'; user: User }
  | { status: 'invalid'; reason: string };

function resolveAuthenticatedActorState(): ActorSessionResolution {
  if (typeof localStorage === 'undefined') return { status: 'none' };
  let rawUser: string | null = null;
  let rawSession: string | null = null;
  try {
    rawUser = localStorage.getItem('bls_user');
    rawSession = localStorage.getItem('bls_session');
  } catch {
    return { status: 'none' };
  }
  if (!rawUser) return { status: 'none' };

  let parsed: User;
  try {
    parsed = JSON.parse(rawUser) as User;
  } catch {
    return { status: 'invalid', reason: 'Malformed active session payload.' };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.role) {
    return { status: 'invalid', reason: 'Malformed active session payload.' };
  }
  if (parsed.isArchived || parsed.status === 'inactive') {
    return { status: 'invalid', reason: 'active user account is inactive or archived.' };
  }

  const expectedTenant =
    parsed.role === 'superadmin'
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(parsed.tenantId || getActiveTenantId());
  const storeUsers = reactiveStore.getCollection<User>('users', expectedTenant);
  const authoritativeUser = storeUsers.find((u) => u.id === parsed.id);

  if (
    authoritativeUser &&
    (authoritativeUser.isArchived ||
      authoritativeUser.status === 'inactive' ||
      authoritativeUser.role !== parsed.role)
  ) {
    return { status: 'invalid', reason: 'active user account is inactive, archived, or mismatched.' };
  }

  if (!rawSession) {
    if (!isHeadlessTestEnvironment()) {
      return { status: 'invalid', reason: 'missing sealed session token.' };
    }
    if (parsed.role === 'parent') {
    parsed = {
      ...parsed,
      studentIds: sanitizeParentStudentIds(parsed.studentIds),
    };
  }

  return { status: 'valid', user: parsed };
  }

  const tokenCheck = verifySealedSessionTokenForUser(rawSession, parsed);
  if (!tokenCheck.valid) {
    return { status: 'invalid', reason: 'invalid or expired session token.' };
  }

  const revokedBefore =
    authoritativeUser?.sessionRevokedBefore ?? parsed.sessionRevokedBefore;
  if (Boolean(revokedBefore) && tokenCheck.iat < Number(revokedBefore)) {
    return { status: 'invalid', reason: 'active session has been revoked.' };
  }

  const trackedSessions = getUserTrackedSessions(parsed.id, revokedBefore, expectedTenant);
  const matchingTracked = trackedSessions.find((s) => s.issuedAt === tokenCheck.iat);
  if (matchingTracked?.revoked) {
    return { status: 'invalid', reason: 'active session has been revoked.' };
  }

  if (parsed.role === 'parent') {
    parsed = {
      ...parsed,
      studentIds: sanitizeParentStudentIds(parsed.studentIds),
    };
  }

  return { status: 'valid', user: parsed };
}

function readTenantStorage<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    }
  } catch {
    // Fall back to in-memory storage when localStorage is unavailable or throws
  }
  const memRaw = memoryFallbackStore.get(key);
  if (memRaw) {
    try {
      return JSON.parse(memRaw) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function writeTenantStorage<T>(key: string, value: T): void {
  const serialized = JSON.stringify(value);
  memoryFallbackStore.set(key, serialized);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, serialized);
    }
  } catch {
    // Ignore storage quota / restricted environment errors
  }
}

function resolveTenantScope(tenantId?: string): string {
  return normalizeTenantId(tenantId || getActiveTenantId());
}

function generateId(prefix: string): string {
  const randomPart =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${randomPart}`;
}

function logSecurityActivityBestEffort(
  action: string,
  actorName: string,
  actorRole: UserRole | string = 'admin'
): void {
  try {
    void recordActivityLog({
      action,
      user: actorName || 'System',
      role: actorRole,
      type: 'security',
    }).catch(() => {});
  } catch {
    // Best-effort logging only
  }
  if (typeof window !== 'undefined') {
    dispatchCustomEvent(EVENTS.ACTIVITY_LOG_CHANGE);
  }
}

/**
 * Returns the effective deduplicated permission list for a user.
 *
 * Security invariants (R-06 / R-14):
 * - Unknown / invalid roles ALWAYS fail closed (`[]`), even when explicit permissions are attached.
 * - Explicit negation tokens (`!<permissionKey>`) revoke default or granted rights for any role
 *   (including `admin`), while `superadmin` retains recovery permissions unless explicitly revoked
 *   via an external policy.
 * - For `admin`: an empty `permissions: []` preserves full defaults (protecting root admins against
 *   uninitialized DB default `[]::jsonb` rows), while a non-empty explicit permission list restricts
 *   the admin to those explicitly listed permissions (minus any `!` revocations).
 * - For non-admin roles: `permissions: []` continues to mean explicitly restricted (`[]`); callers
 *   hydrating from Supabase's `DEFAULT '[]'::jsonb` column should pass `undefined` when no custom
 *   override was saved.
 */
export function getEffectivePermissions(
  user:
    | (Pick<User, 'role' | 'permissions'> & { revokedPermissions?: readonly UserPermissionKey[] })
    | null
    | undefined
): UserPermissionKey[] {
  if (!user || !isKnownRole(user.role)) return [];

  const defaults = DEFAULT_ROLE_PERMISSIONS[user.role];
  const hasExplicit = Array.isArray(user.permissions);
  const rawList = hasExplicit ? (user.permissions as readonly string[]) : [];

  const explicitAllows = new Set<UserPermissionKey>();
  const explicitDenies = new Set<UserPermissionKey>();

  if (Array.isArray(user.revokedPermissions)) {
    for (const perm of user.revokedPermissions) {
      if (VALID_PERMISSION_SET.has(perm)) {
        explicitDenies.add(perm);
      }
    }
  }

  for (const rawEntry of rawList) {
    if (typeof rawEntry !== 'string') continue;
    const trimmed = rawEntry.trim();
    if (trimmed.startsWith('!')) {
      const target = trimmed.slice(1) as UserPermissionKey;
      if (VALID_PERMISSION_SET.has(target)) {
        explicitDenies.add(target);
      }
    } else if (VALID_PERMISSION_SET.has(trimmed as UserPermissionKey)) {
      explicitAllows.add(trimmed as UserPermissionKey);
    }
  }

  const applyDenies = (perms: Iterable<UserPermissionKey>): UserPermissionKey[] => {
    const out = new Set<UserPermissionKey>();
    for (const perm of perms) {
      if (VALID_PERMISSION_SET.has(perm) && !explicitDenies.has(perm)) {
        out.add(perm);
      }
    }
    return Array.from(out);
  };

  if (user.role === 'superadmin') {
    const merged = new Set<UserPermissionKey>(defaults);
    for (const perm of explicitAllows) merged.add(perm);
    return applyDenies(merged);
  }

  if (user.role === 'admin') {
    // Empty array preserves root admin defaults (backwards compatible with DB DEFAULT '[]'::jsonb
    // and existing Root Admin sessions). Any explicit allow entries or `!perm` revocations restrict.
    if (explicitAllows.size > 0) {
      return applyDenies(explicitAllows);
    }
    return applyDenies(defaults);
  }

  if (hasExplicit) {
    return applyDenies(explicitAllows);
  }

  return applyDenies(defaults);
}

/**
 * Returns the currently authenticated user from localStorage (`bls_user`), or `null`
 * in headless/unauthenticated or invalid-session contexts.
 */
export function getActiveAuthenticatedUser(): User | null {
  const resolved = resolveAuthenticatedActorState();
  return resolved.status === 'valid' ? resolved.user : null;
}

/**
 * Checks whether a user holds a given permission key.
 */
export function hasUserPermission(
  user:
    | (Pick<User, 'role' | 'permissions'> & Partial<Pick<User, 'status' | 'isArchived'>>)
    | null
    | undefined,
  perm: UserPermissionKey
): boolean {
  if (!user || user.isArchived || user.status === 'inactive') {
    return false;
  }
  return getEffectivePermissions(user).includes(perm);
}

/**
 * Enforces that any active authenticated session holds one of `allowedRoles`.
 * When no user session is active (headless unit tests), returns `null` for backwards compatibility,
 * while failing closed on forged, expired, or revoked sessions.
 */
export function assertActiveRoleOrHeadless(
  allowedRoles: readonly UserRole[],
  actionName: string
): User | null {
  const resolved = resolveAuthenticatedActorState();
  if (resolved.status === 'none') return null;
  if (resolved.status === 'invalid') {
    throw new Error(`Permission denied for ${actionName}: ${resolved.reason}`);
  }
  const activeUser = resolved.user;
  if (!allowedRoles.includes(activeUser.role)) {
    throw new Error(
      `Permission denied for ${actionName}: role "${activeUser.role}" is not authorized.`
    );
  }
  return activeUser;
}

/**
 * Enforces that any active authenticated session holds `permission` (accounting for role defaults
 * and custom per-user `permissions` overrides). Returns `null` when headless (no `bls_user` session),
 * while failing closed on forged, expired, or revoked sessions.
 */
export function assertActivePermission(
  permission: UserPermissionKey,
  actionName: string
): User | null {
  const resolved = resolveAuthenticatedActorState();
  if (resolved.status === 'none') return null;
  if (resolved.status === 'invalid') {
    throw new Error(`Permission denied for ${actionName}: ${resolved.reason}`);
  }
  const activeUser = resolved.user;
  if (!hasUserPermission(activeUser, permission)) {
    throw new Error(
      `Permission denied for ${actionName}: missing "${permission}" capability.`
    );
  }
  return activeUser;
}

/**
 * Detects current runtime device label and platform safely across Tauri, Capacitor, Browser, and SSR/Vitest.
 */
export function detectCurrentDeviceInfo(): {
  deviceLabel: string;
  platform: 'windows' | 'android' | 'web';
} {
  const isTauri =
    typeof globalThis !== 'undefined' &&
    ('__TAURI_INTERNALS__' in globalThis || '__TAURI__' in globalThis);
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';

  if (/android/i.test(ua)) {
    const isCapacitor = typeof globalThis !== 'undefined' && 'Capacitor' in globalThis;
    return {
      deviceLabel: isCapacitor ? 'BLS Android App' : 'Android Mobile Browser',
      platform: 'android',
    };
  }

  if (isTauri || /windows/i.test(ua)) {
    return {
      deviceLabel: isTauri ? 'BLS Windows Desktop' : 'Windows Desktop Browser',
      platform: 'windows',
    };
  }

  if (/macintosh|mac os x/i.test(ua)) {
    return { deviceLabel: 'macOS Web Browser', platform: 'web' };
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return { deviceLabel: 'iOS Safari Browser', platform: 'web' };
  }
  if (/linux/i.test(ua)) {
    return { deviceLabel: 'Linux Web Browser', platform: 'web' };
  }

  return { deviceLabel: 'Web Client', platform: 'web' };
}

function getSessionsStorageKey(tenantId?: string): string {
  return `${SESSIONS_KEY_PREFIX}${resolveTenantScope(tenantId)}`;
}

/**
 * Records a login session for device tracking and remote force-logout enforcement.
 */
export function recordUserSessionLogin(
  userId: string,
  issuedAt: number = Date.now(),
  tenantId?: string
): UserSessionRecord {
  const key = getSessionsStorageKey(tenantId);
  const existing = readTenantStorage<UserSessionRecord[]>(key, []);
  const device = detectCurrentDeviceInfo();

  const record: UserSessionRecord = {
    sessionId: generateId(`sess_${userId}`),
    userId,
    deviceLabel: device.deviceLabel,
    platform: device.platform,
    issuedAt,
    lastSeenAt: issuedAt,
    revoked: false,
  };

  // Cap per-user sessions cleanly while preserving other users' sessions
  const userSessions = [record, ...existing.filter((s) => s.userId === userId)].slice(
    0,
    MAX_SESSIONS_PER_USER
  );
  const otherSessions = existing.filter((s) => s.userId !== userId);
  const combined = [...userSessions, ...otherSessions]
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .slice(0, MAX_SESSIONS_PER_TENANT);

  writeTenantStorage(key, combined);
  return record;
}

/**
 * Returns tracked sessions for a user, automatically marking sessions issued before
 * `sessionRevokedBefore` as revoked.
 */
export function getUserTrackedSessions(
  userId: string,
  sessionRevokedBefore?: number,
  tenantId?: string
): UserSessionRecord[] {
  const key = getSessionsStorageKey(tenantId);
  const existing = readTenantStorage<UserSessionRecord[]>(key, []);
  const cutoff = typeof sessionRevokedBefore === 'number' && sessionRevokedBefore > 0
    ? sessionRevokedBefore
    : 0;

  return existing
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .map((session) => ({
      ...session,
      revoked: Boolean(session.revoked || (cutoff > 0 && session.issuedAt < cutoff)),
    }));
}

/**
 * Revokes all tracked sessions for a user and returns the cutoff epoch (`sessionRevokedBefore`).
 */
export function revokeAllUserSessions(
  userId: string,
  actorName: string,
  tenantId?: string
): number {
  assertActivePermission('users.reset_credentials', 'revoke user sessions');
  const key = getSessionsStorageKey(tenantId);
  const existing = readTenantStorage<UserSessionRecord[]>(key, []);
  const now = Date.now();
  const maxSaneIssuedAt = now + 60_000;
  const maxIssuedAt = existing
    .filter(
      (s) =>
        s.userId === userId &&
        Number.isFinite(s.issuedAt) &&
        s.issuedAt <= maxSaneIssuedAt
    )
    .reduce((max, s) => Math.max(max, s.issuedAt), 0);

  // Ensure cutoff is strictly greater than any sane recorded session issuedAt without future-clock lockouts
  const cutoff = Math.min(maxSaneIssuedAt + 1, Math.max(now, maxIssuedAt + 1));

  const updated = existing.map((session) =>
    session.userId === userId ? { ...session, revoked: true } : session
  );
  writeTenantStorage(key, updated);

  logSecurityActivityBestEffort(
    `Force-logged out all active sessions for user ${userId} (cutoff ${cutoff})`,
    actorName,
    'admin'
  );

  return cutoff;
}

function getApprovalsStorageKey(tenantId?: string): string {
  return `${APPROVALS_KEY_PREFIX}${resolveTenantScope(tenantId)}`;
}

/**
 * Lists Maker-Checker approval requests for the active or specified tenant.
 */
export function listApprovalRequests(tenantId?: string): UserApprovalRequest[] {
  const key = getApprovalsStorageKey(tenantId);
  const items = readTenantStorage<UserApprovalRequest[]>(key, []);
  return [...items].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

/**
 * Submits a new Maker-Checker approval request into the pending queue.
 */
export function submitApprovalRequest(
  input: Omit<UserApprovalRequest, 'id' | 'requestedAt' | 'status'>
): UserApprovalRequest {
  const resolvedTenant = resolveTenantScope(input.tenantId);
  const key = getApprovalsStorageKey(resolvedTenant);
  const existing = readTenantStorage<UserApprovalRequest[]>(key, []);

  const request: UserApprovalRequest = {
    ...input,
    id: generateId('apr'),
    requestedAt: new Date().toISOString(),
    status: 'pending',
    tenantId: resolvedTenant,
  };

  const next = [request, ...existing].slice(0, MAX_APPROVALS_PER_TENANT);
  writeTenantStorage(key, next);
  logSecurityActivityBestEffort(
    `Submitted ${request.actionType} approval request for ${request.targetUserName}`,
    request.requestedBy,
    request.requestedByRole
  );

  return request;
}

export interface ReviewApprovalRequestInput {
  requestId: string;
  decision: 'approved' | 'rejected';
  reviewerName: string;
  reviewerRole: UserRole;
  reviewerId?: string;
  reviewNote?: string;
  tenantId?: string;
}

type TrackedApprovalRequest = UserApprovalRequest & { executedAt?: string };

export interface ExecuteApprovedActionResult {
  executed: boolean;
  reason?:
    | 'invalid_request'
    | 'not_pending'
    | 'already_executed'
    | 'target_not_found'
    | 'unsupported_action';
  updatedUser?: User;
}

function buildPatchForApprovedRequest(
  req: UserApprovalRequest,
  targetUser: User,
  actorName?: string
): Partial<User> | null {
  const payload = (req.payload && typeof req.payload === 'object' ? req.payload : {}) as Record<
    string,
    unknown
  >;
  const isProtectedAccount =
    targetUser.id === 'user-root-admin' ||
    targetUser.schoolId === 'ADM001' ||
    targetUser.id === 'user-superadmin' ||
    targetUser.schoolId === 'SUP001' ||
    targetUser.role === 'superadmin';

  switch (req.actionType) {
    case 'fee_concession_change': {
      const rawDiscount = payload.discountType ?? payload.requestedDiscount;
      const rawFee = payload.monthlyFee;
      const patch: Partial<User> = {};
      if (typeof rawDiscount === 'string' && rawDiscount.trim()) {
        patch.discountType = rawDiscount.trim();
      }
      if (rawFee !== undefined && rawFee !== null && rawFee !== '') {
        const parsedFee = Number(rawFee);
        if (Number.isFinite(parsedFee) && parsedFee >= 0) {
          patch.monthlyFee = parsedFee;
        }
      }
      return Object.keys(patch).length > 0 ? patch : null;
    }
    case 'salary_change': {
      const rawSalary = payload.monthlySalary ?? payload.salary;
      const parsedSalary = Number(rawSalary);
      if (!Number.isFinite(parsedSalary) || parsedSalary < 0) {
        return null;
      }
      return { monthlySalary: parsedSalary };
    }
    case 'student_strike_off': {
      if (isProtectedAccount) {
        throw new Error('Protected Root Admin / SuperAdmin account cannot be struck off.');
      }
      const rawLifecycle = payload.studentLifecycleStatus ?? payload.lifecycleStatus;
      const lifecycle: StudentLifecycleStatus =
        typeof rawLifecycle === 'string' &&
        VALID_LIFECYCLE_STATUSES.has(rawLifecycle as StudentLifecycleStatus)
          ? (rawLifecycle as StudentLifecycleStatus)
          : 'Struck Off';
      const archiveReason =
        typeof payload.archiveReason === 'string' && payload.archiveReason.trim()
          ? payload.archiveReason.trim()
          : req.reason || `Marked ${lifecycle} via approval request`;
      return {
        studentLifecycleStatus: lifecycle,
        isArchived: true,
        status: 'inactive',
        archivedAt: new Date().toISOString(),
        archivedBy: actorName || req.reviewedBy || req.requestedBy || 'Administrator',
        archiveReason,
        sessionRevokedBefore: Date.now(),
      };
    }
    case 'user_archive': {
      if (isProtectedAccount) {
        throw new Error('Protected Root Admin / SuperAdmin account cannot be archived.');
      }
      const archiveReason =
        typeof payload.archiveReason === 'string' && payload.archiveReason.trim()
          ? payload.archiveReason.trim()
          : req.reason || 'Approved archive request';
      const patch: Partial<User> = {
        isArchived: true,
        status: 'inactive',
        archivedAt: new Date().toISOString(),
        archivedBy: actorName || req.reviewedBy || req.requestedBy || 'Administrator',
        archiveReason,
        sessionRevokedBefore: Date.now(),
      };
      if (targetUser.role === 'student') {
        const rawLifecycle = payload.studentLifecycleStatus ?? payload.lifecycleStatus;
        patch.studentLifecycleStatus =
          typeof rawLifecycle === 'string' &&
          VALID_LIFECYCLE_STATUSES.has(rawLifecycle as StudentLifecycleStatus)
            ? (rawLifecycle as StudentLifecycleStatus)
            : targetUser.studentLifecycleStatus && targetUser.studentLifecycleStatus !== 'Active'
            ? targetUser.studentLifecycleStatus
            : 'Left';
      }
      return patch;
    }
    case 'permission_escalation': {
      const rawPerms = Array.isArray(payload.permissions) ? payload.permissions : [];
      const validIncoming = rawPerms.filter(
        (p): p is UserPermissionKey =>
          typeof p === 'string' && VALID_PERMISSION_SET.has(p as UserPermissionKey)
      );
      const merged = Array.from(
        new Set<UserPermissionKey>([...getEffectivePermissions(targetUser), ...validIncoming])
      );
      return { permissions: merged };
    }
    default:
      return null;
  }
}

/**
 * Atomically executes an approved Maker-Checker request payload against `reactiveStore`
 * without ever wiping or overwriting user credentials. Guards against duplicate execution.
 */
export function executeApprovedRequestAction(
  req: UserApprovalRequest,
  tenantId?: string,
  actorName?: string
): ExecuteApprovedActionResult {
  if (!req || !req.id) {
    return { executed: false, reason: 'invalid_request' };
  }
  if (req.status !== 'pending') {
    return { executed: false, reason: 'not_pending' };
  }
  if (executedRequestIds.has(req.id)) {
    return { executed: false, reason: 'already_executed' };
  }

  const resolvedTenant = resolveTenantScope(tenantId || req.tenantId);
  const approvalsKey = getApprovalsStorageKey(resolvedTenant);
  const existingApprovals = readTenantStorage<TrackedApprovalRequest[]>(approvalsKey, []);
  const persistedIdx = existingApprovals.findIndex((item) => item.id === req.id);
  const persisted = persistedIdx !== -1 ? existingApprovals[persistedIdx] : undefined;

  if (persisted && (persisted.status !== 'pending' || Boolean(persisted.executedAt))) {
    return { executed: false, reason: 'already_executed' };
  }

  const tenantUsers = reactiveStore.getCollection<User>('users', resolvedTenant);
  const targetIdx = tenantUsers.findIndex((u) => u.id === req.targetUserId);
  if (targetIdx === -1) {
    return { executed: false, reason: 'target_not_found' };
  }

  const targetUser = tenantUsers[targetIdx];
  const patch = buildPatchForApprovedRequest(req, targetUser, actorName);
  if (!patch) {
    return { executed: false, reason: 'unsupported_action' };
  }

  const nowIso = new Date().toISOString();
  let updatedUser: User;

  if (resolvedTenant === getActiveTenantId() || targetUser.role === 'superadmin') {
    updatedUser = reactiveStore.mutate<User>('users', 'UPDATE', {
      id: targetUser.id,
      ...patch,
      tenantId: targetUser.tenantId || resolvedTenant,
    } as User);
  } else {
    updatedUser = {
      ...targetUser,
      ...patch,
      tenantId: targetUser.tenantId || resolvedTenant,
      updatedAt: nowIso,
    } as User & { updatedAt: string };
    const nextUsers = [...tenantUsers];
    nextUsers[targetIdx] = updatedUser;
    reactiveStore.setCollection('users', nextUsers, resolvedTenant);
    void pushMutationToSupabase('users', 'UPDATE', updatedUser as unknown as Record<string, unknown>).catch(
      () => {}
    );
  }

  executedRequestIds.add(req.id);
  if (persistedIdx !== -1) {
    const nextApprovals = [...existingApprovals];
    nextApprovals[persistedIdx] = {
      ...nextApprovals[persistedIdx],
      executedAt: nowIso,
    };
    writeTenantStorage(approvalsKey, nextApprovals);
  }

  if (
    updatedUser.role === 'student' &&
    (req.actionType === 'fee_concession_change' ||
      'monthlyFee' in patch ||
      'discountType' in patch ||
      'name' in patch)
  ) {
    void syncPendingMonthlyFeesForStudent({
      student: updatedUser,
      targetTenantId: resolvedTenant,
    }).catch((err) => {
      console.warn('[RBAC] Failed to sync pending monthly fees after approval:', err);
    });
  }

  return { executed: true, updatedUser };
}

/**
 * Approves or rejects a pending Maker-Checker request. Restricted to Admin, Principal, or SuperAdmin.
 * Enforces Maker != Checker separation, authoritative session verification, and atomic action execution.
 */
export function reviewApprovalRequest(
  params: ReviewApprovalRequestInput
): UserApprovalRequest {
  const { requestId, decision, reviewerName, reviewerRole, reviewerId, reviewNote, tenantId } =
    params;

  const actorState = resolveAuthenticatedActorState();
  if (actorState.status === 'invalid') {
    throw new Error(`Permission denied: ${actorState.reason}`);
  }
  const activeUser = actorState.status === 'valid' ? actorState.user : null;

  // R-14: Outside headless unit tests, never trust caller-supplied reviewerRole/reviewerId
  // when no authenticated reviewer session is available.
  if (!activeUser && !isHeadlessTestEnvironment()) {
    throw new Error(
      'Permission denied: an active authenticated reviewer session is required to review approval requests.'
    );
  }

  const effectiveRole: UserRole = activeUser ? activeUser.role : reviewerRole;
  const effectiveReviewerId = activeUser ? activeUser.id : reviewerId;
  const effectiveReviewerName = activeUser?.name || reviewerName;

  if (!isKnownRole(effectiveRole) || !APPROVER_ROLES.has(effectiveRole)) {
    throw new Error(
      `Permission denied: role "${String(effectiveRole)}" is not authorized to review approval requests.`
    );
  }
  if (activeUser && !hasUserPermission(activeUser, 'approvals.review')) {
    throw new Error(
      `Permission denied: user "${activeUser.name}" lacks "approvals.review" capability.`
    );
  }

  const resolvedTenant = resolveTenantScope(tenantId);
  const key = getApprovalsStorageKey(resolvedTenant);
  const existing = readTenantStorage<TrackedApprovalRequest[]>(key, []);
  const idx = existing.findIndex((item) => item.id === requestId);

  if (idx === -1) {
    throw new Error(`Approval request "${requestId}" was not found.`);
  }

  const current = existing[idx];
  if (current.status !== 'pending') {
    throw new Error(`Approval request "${requestId}" is already ${current.status}.`);
  }

  if (
    effectiveReviewerId &&
    current.targetUserId &&
    current.targetUserId === effectiveReviewerId &&
    decision === 'approved'
  ) {
    throw new Error('Self-approval blocked: User cannot approve a request targeting their own account.');
  }

  if (
    current.requestedById &&
    effectiveReviewerId &&
    current.requestedById === effectiveReviewerId
  ) {
    throw new Error('Self-approval blocked: Maker cannot approve own request.');
  }
  if (
    decision === 'approved' &&
    current.requestedBy &&
    effectiveReviewerName &&
    !current.requestedById &&
    current.requestedBy.trim().toLowerCase() === effectiveReviewerName.trim().toLowerCase()
  ) {
    throw new Error('Self-approval blocked: Maker cannot approve own request.');
  }

  if (decision === 'approved' && current.actionType === 'permission_escalation') {
    if (activeUser && !hasUserPermission(activeUser, 'users.manage_permissions')) {
      throw new Error(
        `Permission denied: user "${activeUser.name}" lacks "users.manage_permissions" capability.`
      );
    }
    if (!activeUser && !DEFAULT_ROLE_PERMISSIONS[effectiveRole]?.includes('users.manage_permissions')) {
      throw new Error(
        `Permission denied: role "${effectiveRole}" lacks "users.manage_permissions" capability.`
      );
    }
    const targetUsers = reactiveStore.getCollection<User>('users', resolvedTenant);
    const targetUser = targetUsers.find((u) => u.id === current.targetUserId);
    if (targetUser && (targetUser.role === 'parent' || targetUser.role === 'student')) {
      throw new Error(
        `Permission escalation denied: "${targetUser.role}" accounts cannot receive elevated staff permissions.`
      );
    }
    const rawPerms =
      current.payload && typeof current.payload === 'object' && Array.isArray((current.payload as Record<string, unknown>).permissions)
        ? ((current.payload as Record<string, unknown>).permissions as unknown[])
        : [];
    const reviewerPerms = new Set(
      activeUser ? getEffectivePermissions(activeUser) : DEFAULT_ROLE_PERMISSIONS[effectiveRole] ?? []
    );
    for (const perm of rawPerms) {
      if (
        typeof perm === 'string' &&
        VALID_PERMISSION_SET.has(perm as UserPermissionKey) &&
        !reviewerPerms.has(perm as UserPermissionKey)
      ) {
        throw new Error(
          `Permission escalation denied: reviewer cannot grant "${perm}" beyond their own permissions.`
        );
      }
    }
  }

  if (decision === 'approved') {
    const execResult = executeApprovedRequestAction(current, resolvedTenant, effectiveReviewerName);
    if (!execResult.executed) {
      throw new Error(
        `Approval action could not be executed (${execResult.reason || 'unknown_error'}). Request remains pending.`
      );
    }
  }

  const latestApprovals = readTenantStorage<TrackedApprovalRequest[]>(key, []);
  const latestIdx = latestApprovals.findIndex((item) => item.id === requestId);
  const targetIdx = latestIdx !== -1 ? latestIdx : idx;
  const targetRecord = latestApprovals[targetIdx] ?? current;

  const nowIso = new Date().toISOString();
  const updated: TrackedApprovalRequest = {
    ...targetRecord,
    status: decision,
    reviewedBy: effectiveReviewerName,
    reviewedAt: nowIso,
    ...(decision === 'approved' ? { executedAt: targetRecord.executedAt || nowIso } : {}),
    reviewNote: reviewNote?.trim() || undefined,
  };

  const nextList = [...latestApprovals];
  nextList[targetIdx] = updated;
  writeTenantStorage(key, nextList);

  logSecurityActivityBestEffort(
    `${decision === 'approved' ? 'Approved' : 'Rejected'} ${updated.actionType} request for ${updated.targetUserName}`,
    effectiveReviewerName,
    effectiveRole
  );

  return updated;
}
