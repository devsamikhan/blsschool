/**
 * Enterprise RBAC Engine, Active Session Registry & Maker-Checker Approval Queue.
 */

import type {
  User,
  UserApprovalRequest,
  UserPermissionKey,
  UserRole,
  UserSessionRecord,
} from '@/types';
import { dispatchCustomEvent, EVENTS } from '@/lib/events';
import { getActiveTenantId, normalizeTenantId } from '@/lib/saas/tenantManager';
import { recordActivityLog } from '@/lib/api';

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
  accountant: ['users.view', 'fees.collect', 'salary.disburse', 'reports.export'],
  teacher: ['users.view', 'reports.export'],
  parent: [],
  student: [],
};

const APPROVER_ROLES = new Set<UserRole>(['admin', 'principal', 'superadmin']);
const SESSIONS_KEY_PREFIX = 'bls_user_sessions_v1_';
const APPROVALS_KEY_PREFIX = 'bls_user_approvals_v1_';
const MAX_SESSIONS_PER_USER = 15;
const MAX_SESSIONS_PER_TENANT = 150;
const MAX_APPROVALS_PER_TENANT = 250;

const memoryFallbackStore = new Map<string, string>();

function readTenantStorage<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw) as T;
    }
  } catch {
    // Fall back to in-memory storage when localStorage is unavailable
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
 * SuperAdmin and Root Admin retain full core permissions merged with any custom flags.
 */
export function getEffectivePermissions(
  user: Pick<User, 'role' | 'permissions'> | null | undefined
): UserPermissionKey[] {
  if (!user) return [];

  const defaults = DEFAULT_ROLE_PERMISSIONS[user.role] ?? [];
  const hasExplicit = Array.isArray(user.permissions);

  if (user.role === 'superadmin' || user.role === 'admin') {
    const merged = new Set<UserPermissionKey>(defaults);
    if (hasExplicit) {
      for (const perm of user.permissions!) {
        if (VALID_PERMISSION_SET.has(perm)) {
          merged.add(perm);
        }
      }
    }
    return Array.from(merged);
  }

  if (hasExplicit) {
    const filtered = new Set<UserPermissionKey>();
    for (const perm of user.permissions!) {
      if (VALID_PERMISSION_SET.has(perm)) {
        filtered.add(perm);
      }
    }
    return Array.from(filtered);
  }

  return [...defaults];
}

/**
 * Returns the currently authenticated user from localStorage (`bls_user`), or `null`
 * in headless/unauthenticated contexts.
 */
export function getActiveAuthenticatedUser(): User | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('bls_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as User;
    if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.role) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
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
 * When no user session is active (headless unit tests), returns `null` for backwards compatibility.
 */
export function assertActiveRoleOrHeadless(
  allowedRoles: readonly UserRole[],
  actionName: string
): User | null {
  const activeUser = getActiveAuthenticatedUser();
  if (!activeUser) return null;

  if (activeUser.isArchived || activeUser.status === 'inactive') {
    throw new Error(
      `Permission denied for ${actionName}: active user account is inactive or archived.`
    );
  }
  if (!allowedRoles.includes(activeUser.role)) {
    throw new Error(
      `Permission denied for ${actionName}: role "${activeUser.role}" is not authorized.`
    );
  }
  return activeUser;
}

/**
 * Enforces that any active authenticated session holds `permission` (accounting for role defaults
 * and custom per-user `permissions` overrides). Returns `null` when headless (no `bls_user` session).
 */
export function assertActivePermission(
  permission: UserPermissionKey,
  actionName: string
): User | null {
  const activeUser = getActiveAuthenticatedUser();
  if (!activeUser) return null;

  if (activeUser.isArchived || activeUser.status === 'inactive') {
    throw new Error(
      `Permission denied for ${actionName}: active user account is inactive or archived.`
    );
  }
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

/**
 * Approves or rejects a pending Maker-Checker request. Restricted to Admin, Principal, or SuperAdmin.
 * Enforces Maker != Checker separation and uses authoritative active session role when logged in.
 */
export function reviewApprovalRequest(
  params: ReviewApprovalRequestInput
): UserApprovalRequest {
  const { requestId, decision, reviewerName, reviewerRole, reviewerId, reviewNote, tenantId } =
    params;

  const activeUser = getActiveAuthenticatedUser();
  if (activeUser && (activeUser.isArchived || activeUser.status === 'inactive')) {
    throw new Error(
      'Permission denied: active user account is inactive or archived.'
    );
  }

  const effectiveRole: UserRole = activeUser ? activeUser.role : reviewerRole;
  const effectiveReviewerId = activeUser ? activeUser.id : reviewerId;
  const effectiveReviewerName = activeUser?.name || reviewerName;

  if (!APPROVER_ROLES.has(effectiveRole)) {
    throw new Error(
      `Permission denied: role "${effectiveRole}" is not authorized to review approval requests.`
    );
  }
  if (activeUser && !hasUserPermission(activeUser, 'approvals.review')) {
    throw new Error(
      `Permission denied: user "${activeUser.name}" lacks "approvals.review" capability.`
    );
  }

  const resolvedTenant = resolveTenantScope(tenantId);
  const key = getApprovalsStorageKey(resolvedTenant);
  const existing = readTenantStorage<UserApprovalRequest[]>(key, []);
  const idx = existing.findIndex((item) => item.id === requestId);

  if (idx === -1) {
    throw new Error(`Approval request "${requestId}" was not found.`);
  }

  const current = existing[idx];
  if (current.status !== 'pending') {
    throw new Error(`Approval request "${requestId}" is already ${current.status}.`);
  }

  if (current.requestedById && effectiveReviewerId && current.requestedById === effectiveReviewerId) {
    throw new Error('Self-approval blocked: Maker cannot approve own request.');
  }

  const updated: UserApprovalRequest = {
    ...current,
    status: decision,
    reviewedBy: effectiveReviewerName,
    reviewedAt: new Date().toISOString(),
    reviewNote: reviewNote?.trim() || undefined,
  };

  const nextList = [...existing];
  nextList[idx] = updated;
  writeTenantStorage(key, nextList);

  logSecurityActivityBestEffort(
    `${decision === 'approved' ? 'Approved' : 'Rejected'} ${updated.actionType} request for ${updated.targetUserName}`,
    effectiveReviewerName,
    effectiveRole
  );

  return updated;
}
