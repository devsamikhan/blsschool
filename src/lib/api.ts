import {
  User,
  Class,
  Homework,
  Submission,
  TeacherClass,
  FeeRecord,
  Expense,
  Announcement,
  AttendanceRecord,
  ExamResult,
  AdmissionApplication,
  ContactInquiry,
  NewsItem,
  InventoryItem,
  DailyClosing,
  ActivityLogEntry,
  ParentNotification,
} from '../types';
import { dispatchCustomEvent, EVENTS } from './events';
import { dummyUsers } from '../data/users';
import { formatPkPhone } from './phoneUtils';
import {
  isAdvanceFeeRecord,
  isContraTransfer,
  isFeeOverdue,
  roundMoney,
  sanitizeMoney,
  todayLocalYmd,
} from './financeEngine';
import {
  fetchAccountingBundle,
  postJournalEntry,
  recordExpenseWithJournal,
} from './accounting/erpService';
import { hashCredentialSecret, verifyCredentialSecret } from './security/credentialCrypto';
import { detectCurrentDeviceInfo, recordUserSessionLogin } from './security/rbacEngine';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:3001';

// Local-First Device Storage Database Wrapper
const getLocalStorageData = <T>(key: string, defaultValue: T): T => {
  try {
    const item = localStorage.getItem(`bls_device_${key}`);
    return item ? (JSON.parse(item) as T) : defaultValue;
  } catch (e) {
    return defaultValue;
  }
};

const setLocalStorageData = <T>(key: string, value: T): T => {
  try {
    localStorage.setItem(`bls_device_${key}`, JSON.stringify(value));
  } catch (e) {
    console.error('[Device Storage Error]', e);
  }
  return value;
};

import { reactiveStore, DeltaMutation } from './reactiveStore';
import { getSupabaseClient } from './supabase/client';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  assertTenantIsolation,
  checkTenantQuota,
  fetchAllSaasTenants,
  getActiveTenantId,
  getDefaultTenantRecord,
  normalizeTenantId,
  setActiveTenantId,
} from './saas/tenantManager';
import type { SaaSTenant } from '../types';

const URL_FIELD_NAMES = new Set([
  'profilePic',
  'avatar',
  'avatarUrl',
  'photo',
  'image',
  'imageUrl',
  'url',
  'attachmentUrl',
  'logoUrl',
  'downloadUrl',
  'signatureUrl',
  'fileUrl',
]);

const SKIP_TEXT_SANITIZE_FIELDS = new Set([
  'password',
  'passwordHash',
  'pin',
  'pinHash',
  'parentAccessPassword',
]);

/**
 * Strips null bytes, dangerous control characters, and inline script/HTML injection vectors.
 */
export function sanitizeText(value: string): string {
  return String(value)
    .replace(/\0/g, '')
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|applet|meta|link|base)\b[^>]*>/gi, '')
    .replace(/<([^>]+)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)([^>]*)>/gi, '<$1$2>')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/data\s*:\s*text\/html/gi, '');
}

/**
 * Allows only safe http:, https:, and base64 raster image data URLs (png, jpeg, webp, gif).
 * Blocks javascript:, data:text/html, image/svg+xml, vbscript:, file:, etc.
 */
export function sanitizeUrl(value: string): string {
  const cleaned = String(value)
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim();
  if (!cleaned) return '';

  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
    return cleaned;
  }

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return cleaned;
      }
    } catch {
      return '';
    }
  }

  return '';
}

/**
 * Recursively sanitizes record fields before persistence, guarding against XSS and prototype pollution.
 */
export function sanitizeRecordFields<T>(record: T): T {
  if (typeof record === 'string') {
    return sanitizeText(record) as unknown as T;
  }
  if (Array.isArray(record)) {
    return record.map((item) => sanitizeRecordFields(item)) as unknown as T;
  }
  if (record && typeof record === 'object') {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(record as Record<string, any>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (typeof val === 'string') {
        if (SKIP_TEXT_SANITIZE_FIELDS.has(key)) {
          out[key] = val.replace(/\0/g, '');
        } else if (URL_FIELD_NAMES.has(key)) {
          out[key] = sanitizeUrl(val);
        } else {
          out[key] = sanitizeText(val);
        }
      } else if (val && typeof val === 'object') {
        out[key] = sanitizeRecordFields(val);
      } else {
        out[key] = val;
      }
    }
    return out as T;
  }
  return record;
}

function parseRequestBody(body: BodyInit | null | undefined): Record<string, any> {
  if (!body) return {};
  if (typeof body !== 'string') {
    throw new Error('Invalid request payload: expected JSON string.');
  }
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid request payload: expected JSON object.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Invalid request payload:')) {
      throw err;
    }
    throw new Error('Invalid JSON payload in request body.');
  }
}

// Generic Local-First API Fetcher with In-Memory Reactive Cache & Remote Mirroring
export async function fetchAPI<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const method = options?.method || 'GET';
  const cleanEndpoint = endpoint.split('?')[0].replace(/^\/api\//, '').replace(/^\//, '');
  const resource = cleanEndpoint.split('/')[0];
  const resourceId = cleanEndpoint.split('/')[1];
  const activeTenantId = getActiveTenantId();

  // Optional Legacy Local Express Mirroring (disabled by default since Supabase is primary cloud DB)
  if (import.meta.env.VITE_ENABLE_LOCAL_API === 'true') {
    try {
      const token = localStorage.getItem('auth_token');
      const headers: HeadersInit = {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      };

      fetch(`${API_BASE}${endpoint.startsWith('/api') ? endpoint : `/api/${cleanEndpoint}`}`, {
        ...options,
        headers: { ...headers, ...(options?.headers || {}) },
      }).catch(() => {/* ignore background offline error */});
    } catch (e) { /* ignore */ }
  }

  if (method === 'GET') {
    const collection = reactiveStore
      .getCollection<any>(resource, activeTenantId)
      .filter((item) => assertTenantIsolation(item?.tenantId, activeTenantId));
    if (resourceId) {
      const item = collection.find(i => i.id === resourceId);
      return item as T;
    }
    return collection as unknown as T;
  }

  if (method === 'POST') {
    const rawItem = parseRequestBody(options?.body);
    const sanitizedItem = sanitizeRecordFields(rawItem);
    const pinnedTenantId =
      activeTenantId === SUPERADMIN_TENANT_ID && sanitizedItem.tenantId
        ? normalizeTenantId(sanitizedItem.tenantId)
        : activeTenantId;
    const saved = reactiveStore.mutate(resource, 'INSERT', {
      ...sanitizedItem,
      tenantId: pinnedTenantId,
    });
    return saved as T;
  }

  if (method === 'PATCH' || method === 'PUT') {
    const rawUpdate = parseRequestBody(options?.body);
    const updateData = sanitizeRecordFields(rawUpdate);
    const targetId = resourceId || updateData.id;
    if (
      updateData.tenantId !== undefined &&
      activeTenantId !== SUPERADMIN_TENANT_ID &&
      normalizeTenantId(updateData.tenantId) !== activeTenantId
    ) {
      throw new Error('Cross-tenant tenantId mutation denied.');
    }
    const existingItem = targetId
      ? reactiveStore.getCollection<any>(resource, activeTenantId).find((i) => i.id === targetId)
      : undefined;
    if (
      existingItem &&
      activeTenantId !== SUPERADMIN_TENANT_ID &&
      !assertTenantIsolation(existingItem.tenantId, activeTenantId)
    ) {
      throw new Error('Cross-tenant mutation denied.');
    }
    const targetPayload = { ...updateData, id: targetId };
    const updated = reactiveStore.mutate(resource, 'UPDATE', targetPayload);
    return updated as T;
  }

  if (method === 'DELETE') {
    const existingItem = resourceId
      ? reactiveStore.getCollection<any>(resource, activeTenantId).find((i) => i.id === resourceId)
      : undefined;
    if (
      existingItem &&
      activeTenantId !== SUPERADMIN_TENANT_ID &&
      !assertTenantIsolation(existingItem.tenantId, activeTenantId)
    ) {
      throw new Error('Cross-tenant deletion denied.');
    }
    reactiveStore.mutate(resource, 'DELETE', { id: resourceId });
    return {} as T;
  }

  return reactiveStore
    .getCollection<any>(resource, activeTenantId)
    .filter((item) => assertTenantIsolation(item?.tenantId, activeTenantId)) as unknown as T;
}

// Function to apply incoming remote delta to device storage & memory cache
export const applyRemoteDeltaToStorage = (
  resource: string,
  mutationType: string,
  item: any,
  tenantIdOverride?: string
) => {
  const resolvedTenant = tenantIdOverride || item?.tenantId;
  if (!resolvedTenant) return;
  const delta: DeltaMutation = {
    id: `remote-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    resource,
    mutationType: mutationType as 'INSERT' | 'UPDATE' | 'DELETE',
    item: { ...item, tenantId: resolvedTenant },
    tenantId: resolvedTenant,
    lamportClock: Date.now(),
    deviceId: 'remote-peer',
    timestamp: new Date().toISOString(),
  };
  reactiveStore.applyIncomingDelta(delta, false);
};

// Initial Default Collections for Clean Production Initialization
function getDefaultInitialCollection(resource: string): any[] {
  if (resource === 'users') return dummyUsers;
  return [];
}

// Event Sync Dispatcher
function triggerAutoSyncEvent(resource: string) {
  const eventMap: Record<string, string> = {
    'users': EVENTS.USER_CHANGE,
    'classes': EVENTS.CLASS_CHANGE,
    'homework': EVENTS.HOMEWORK_CHANGE,
    'submissions': EVENTS.SUBMISSION_CHANGE,
    'feeRecords': EVENTS.FEE_CHANGE,
    'expenses': EVENTS.EXPENSE_CHANGE,
    'announcements': EVENTS.ANNOUNCEMENT_CHANGE,
    'attendance': EVENTS.ATTENDANCE_CHANGE,
    'admissions': EVENTS.ADMISSION_CHANGE,
    'contactInquiries': EVENTS.INQUIRY_CHANGE,
    'news': EVENTS.NEWS_CHANGE,
    'inventory': EVENTS.INVENTORY_CHANGE || 'inventory-storage-change',
    'teacherClasses': EVENTS.CLASS_CHANGE,
    'exam-results': 'exam-results-change',
    'examResults': 'exam-results-change'
  };
  const eventToFire = eventMap[resource];
  if (eventToFire) {
    console.log(`[Device Storage Auto-Sync] Dispatching ${eventToFire} for resource ${resource}`);
    dispatchCustomEvent(eventToFire);
  }
}

// Security Helper: Strip password and salted credential hashes before returning user objects to UI
export const sanitizeUser = (user: User): User => {
  const sanitized = { ...user };
  const mutable = sanitized as Partial<User>;
  delete mutable.password;
  delete mutable.passwordHash;
  delete mutable.pinHash;
  return sanitized;
};

// Users API
export const getAllUsers = async () => {
  const users = await fetchAPI<User[]>('/users');
  return users.map(sanitizeUser);
};

export const getUserById = async (id: string) => {
  const user = await fetchAPI<User>(`/users/${id}`);
  return user ? sanitizeUser(user) : null;
};
export const getUser = getUserById;

export const getUsersByRole = async (role: string) => {
  const users = await fetchAPI<User[]>('/users');
  return users.filter(u => u.role === role).map(sanitizeUser);
};

const runTenantQuotaCheck = (kind: 'students' | 'teachers', tenantId: string) =>
  (
    checkTenantQuota as (
      k: 'students' | 'teachers',
      tId?: string
    ) => ReturnType<typeof checkTenantQuota>
  )(kind, tenantId);

const ROLE_PREFIX_MAP: Record<User['role'], string> = {
  admin: 'ADM',
  principal: 'PRN',
  teacher: 'TCH',
  accountant: 'ACC',
  parent: 'PAR',
  student: 'STU',
  superadmin: 'SUP',
};

const collectUsedUserIdentifiers = (users: User[]): Set<string> => {
  const used = new Set<string>();
  for (const u of users) {
    if (u.schoolId?.trim()) used.add(u.schoolId.trim().toUpperCase());
    if (u.regNo?.trim()) used.add(u.regNo.trim().toUpperCase());
  }
  return used;
};

const resolveNextUniqueSchoolId = (
  role: User['role'],
  tenantUsers: User[],
  reservedId?: string
): string => {
  const prefix = ROLE_PREFIX_MAP[role] || 'USR';
  const used = collectUsedUserIdentifiers(tenantUsers);
  if (reservedId?.trim()) {
    used.add(reservedId.trim().toUpperCase());
  }
  const pattern = new RegExp(`^${prefix}-?(\\d+)$`, 'i');
  let maxSeq = 0;
  for (const u of tenantUsers) {
    for (const val of [u.schoolId, u.regNo]) {
      const cleaned = val?.trim();
      if (!cleaned) continue;
      const match = cleaned.match(pattern);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (!Number.isNaN(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }
  }
  let nextSeq = maxSeq + 1;
  let candidate = `${prefix}${String(nextSeq).padStart(3, '0')}`;
  while (used.has(candidate.toUpperCase())) {
    nextSeq += 1;
    candidate = `${prefix}${String(nextSeq).padStart(3, '0')}`;
  }
  return candidate;
};

let userIdSequence = 0;
const generateUniqueUserId = (existingUsers: User[]): string => {
  const existingIds = new Set(existingUsers.map((u) => u.id));
  let candidate =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? `users-${globalThis.crypto.randomUUID()}`
      : `users-${Date.now()}-${++userIdSequence}-${Math.floor(Math.random() * 100000)}`;
  while (existingIds.has(candidate)) {
    userIdSequence += 1;
    candidate = `users-${Date.now()}-${userIdSequence}-${Math.floor(Math.random() * 100000)}`;
  }
  return candidate;
};

export const createUser = async (user: Omit<User, 'id'>) => {
  if (user.role === 'superadmin') {
    throw new Error('SuperAdmin accounts cannot be created via campus user management.');
  }
  const activeTenantId = getActiveTenantId();
  if (
    user.tenantId &&
    activeTenantId !== SUPERADMIN_TENANT_ID &&
    normalizeTenantId(user.tenantId) !== activeTenantId
  ) {
    throw new Error('Cross-tenant user creation denied.');
  }
  const targetTenantId = normalizeTenantId(user.tenantId || activeTenantId);
  if (user.role === 'student' && user.status !== 'inactive') {
    const quota = runTenantQuotaCheck('students', targetTenantId);
    if (!quota.allowed) {
      throw new Error(
        `Campus student quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
      );
    }
  }
  if (user.role === 'teacher' && user.status !== 'inactive') {
    const quota = runTenantQuotaCheck('teachers', targetTenantId);
    if (!quota.allowed) {
      throw new Error(
        `Campus teacher quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
      );
    }
  }

  const existingUsers = reactiveStore
    .getCollection<User>('users', targetTenantId)
    .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));

  if (user.role === 'admin') {
    const hasTenantAdmin = existingUsers.some((u) => u.role === 'admin');
    if (hasTenantAdmin) {
      throw new Error(
        'Only one Root Admin (admin@blsschool.edu.pk / ADM001) is allowed per campus. Additional Admin accounts cannot be created.'
      );
    }
  }

  const usedIds = collectUsedUserIdentifiers(existingUsers);
  const payload: Omit<User, 'id'> & { id?: string } = {
    ...user,
    tenantId: targetTenantId,
  };

  if (payload.role !== 'student') {
    delete payload.regNo;
  } else {
    const cleanedRegNo = payload.regNo?.trim();
    if (cleanedRegNo) {
      if (usedIds.has(cleanedRegNo.toUpperCase())) {
        throw new Error(
          `Registration No "${cleanedRegNo}" is already assigned to another user in this campus.`
        );
      }
      payload.regNo = cleanedRegNo;
    } else {
      delete payload.regNo;
    }
  }

  const requestedSchoolId = payload.schoolId?.trim();
  const collidesWithOwnRegNo =
    Boolean(requestedSchoolId) &&
    Boolean(payload.regNo) &&
    requestedSchoolId!.toUpperCase() === payload.regNo!.toUpperCase();

  if (!requestedSchoolId || usedIds.has(requestedSchoolId.toUpperCase()) || collidesWithOwnRegNo) {
    payload.schoolId = resolveNextUniqueSchoolId(payload.role, existingUsers, payload.regNo);
  } else {
    payload.schoolId = requestedSchoolId;
  }

  const requestedId = (user as Partial<User>).id?.trim();
  payload.id =
    requestedId && !existingUsers.some((u) => u.id === requestedId)
      ? requestedId
      : generateUniqueUserId(existingUsers);

  if (payload.phone) {
    payload.phone = formatPkPhone(payload.phone);
  }
  if (payload.whatsappPhone) {
    payload.whatsappPhone = formatPkPhone(payload.whatsappPhone);
  }
  if (payload.password && String(payload.password).trim() !== '' && !payload.passwordHash) {
    payload.passwordHash = await hashCredentialSecret(String(payload.password).trim());
    payload.passwordUpdatedAt = payload.passwordUpdatedAt || new Date().toISOString();
    payload.password = '';
  }
  if (payload.pin && String(payload.pin).trim() !== '' && !payload.pinHash) {
    payload.pinHash = await hashCredentialSecret(String(payload.pin).trim());
  }

  const saved = await fetchAPI<User>('/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return sanitizeUser(saved);
};

export const updateUser = async (id: string, data: Partial<User>) => {
  if (data.role === 'superadmin' && id !== 'user-superadmin') {
    throw new Error('SuperAdmin role cannot be assigned to campus accounts.');
  }
  const activeTenantId = getActiveTenantId();
  if (
    data.tenantId !== undefined &&
    activeTenantId !== SUPERADMIN_TENANT_ID &&
    normalizeTenantId(data.tenantId) !== activeTenantId
  ) {
    throw new Error('Cross-tenant tenantId mutation denied.');
  }

  const lookupTenantId =
    activeTenantId === SUPERADMIN_TENANT_ID && data.tenantId
      ? data.tenantId === SUPERADMIN_TENANT_ID
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(data.tenantId)
      : activeTenantId;
  const allInBucket = reactiveStore.getCollection<User>('users', lookupTenantId);
  const targetUser = allInBucket.find((u) => u.id === id);
  if (
    targetUser &&
    activeTenantId !== SUPERADMIN_TENANT_ID &&
    !assertTenantIsolation(targetUser.tenantId, activeTenantId)
  ) {
    throw new Error('Cross-tenant user update denied.');
  }

  const nextRole = data.role ?? targetUser?.role;
  const nextStatus = data.status ?? targetUser?.status ?? 'active';
  const wasActiveStudent = targetUser?.role === 'student' && targetUser?.status !== 'inactive';
  const wasActiveTeacher = targetUser?.role === 'teacher' && targetUser?.status !== 'inactive';
  const rawTargetTenant =
    targetUser?.tenantId ||
    (activeTenantId === SUPERADMIN_TENANT_ID && data.tenantId ? data.tenantId : activeTenantId);
  const targetTenantId =
    rawTargetTenant === SUPERADMIN_TENANT_ID
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(rawTargetTenant);

  if (
    targetTenantId !== SUPERADMIN_TENANT_ID &&
    nextRole === 'student' &&
    nextStatus !== 'inactive' &&
    !wasActiveStudent
  ) {
    const quota = runTenantQuotaCheck('students', targetTenantId);
    if (!quota.allowed) {
      throw new Error(
        `Campus student quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
      );
    }
  }
  if (
    targetTenantId !== SUPERADMIN_TENANT_ID &&
    nextRole === 'teacher' &&
    nextStatus !== 'inactive' &&
    !wasActiveTeacher
  ) {
    const quota = runTenantQuotaCheck('teachers', targetTenantId);
    if (!quota.allowed) {
      throw new Error(
        `Campus teacher quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
      );
    }
  }

  const tenantUsers = reactiveStore
    .getCollection<User>('users', targetTenantId)
    .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));

  if (data.role === 'admin') {
    const currentUser = tenantUsers.find((u) => u.id === id);
    const otherAdmin = tenantUsers.find((u) => u.role === 'admin' && u.id !== id);
    if (id !== 'user-root-admin' && currentUser?.role !== 'admin' && otherAdmin) {
      throw new Error('Only one Root Admin (ADM001) is allowed per campus.');
    }
  }

  const otherUsers = tenantUsers.filter((u) => u.id !== id);
  const otherUsedIds = collectUsedUserIdentifiers(otherUsers);
  const sanitizedUpdate: Partial<User> = { ...data };

  if (sanitizedUpdate.schoolId !== undefined) {
    const cleanedSchoolId = sanitizedUpdate.schoolId.trim();
    if (!cleanedSchoolId) {
      throw new Error('School ID cannot be empty.');
    }
    if (otherUsedIds.has(cleanedSchoolId.toUpperCase())) {
      throw new Error(
        `School ID "${cleanedSchoolId}" is already assigned to another user in this campus.`
      );
    }
    sanitizedUpdate.schoolId = cleanedSchoolId;
  }

  if (nextRole !== 'student') {
    if (targetUser?.regNo) {
      sanitizedUpdate.regNo = '';
    } else {
      delete sanitizedUpdate.regNo;
    }
  } else if (sanitizedUpdate.regNo !== undefined) {
    const cleanedRegNo = sanitizedUpdate.regNo.trim();
    if (cleanedRegNo && otherUsedIds.has(cleanedRegNo.toUpperCase())) {
      throw new Error(
        `Registration No "${cleanedRegNo}" is already assigned to another user in this campus.`
      );
    }
    const effectiveSchoolId = (sanitizedUpdate.schoolId ?? targetUser?.schoolId)?.trim();
    if (
      cleanedRegNo &&
      effectiveSchoolId &&
      cleanedRegNo.toUpperCase() === effectiveSchoolId.toUpperCase()
    ) {
      throw new Error(
        `Registration No "${cleanedRegNo}" cannot match the user's School ID.`
      );
    }
    sanitizedUpdate.regNo = cleanedRegNo;
  }

  if (sanitizedUpdate.phone !== undefined) {
    sanitizedUpdate.phone = formatPkPhone(sanitizedUpdate.phone);
  }
  if (sanitizedUpdate.whatsappPhone !== undefined) {
    sanitizedUpdate.whatsappPhone = formatPkPhone(sanitizedUpdate.whatsappPhone);
  }
  if (
    sanitizedUpdate.password !== undefined &&
    String(sanitizedUpdate.password).trim() !== '' &&
    !sanitizedUpdate.passwordHash
  ) {
    sanitizedUpdate.passwordHash = await hashCredentialSecret(
      String(sanitizedUpdate.password).trim()
    );
    sanitizedUpdate.passwordUpdatedAt =
      sanitizedUpdate.passwordUpdatedAt || new Date().toISOString();
    sanitizedUpdate.password = '';
  }
  if (
    sanitizedUpdate.pin !== undefined &&
    String(sanitizedUpdate.pin).trim() !== '' &&
    !sanitizedUpdate.pinHash
  ) {
    sanitizedUpdate.pinHash = await hashCredentialSecret(String(sanitizedUpdate.pin).trim());
  }

  const updated = await fetchAPI<User>(`/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(sanitizedUpdate),
  });
  return sanitizeUser(updated);
};

export const deleteUser = (id: string) => fetchAPI<void>(`/users/${id}`, { method: 'DELETE' });

/**
 * Resolves a Student record or Student token into the linked Parent Portal session.
 * Keeps student data attached via `studentIds` & `regNo` while always logging into `'parent'`.
 */
export const resolveStudentToParentSession = (
  student: Partial<User> | undefined,
  allUsers: User[],
  fallbackSchoolId = '',
  fallbackName = 'Parent'
): User => {
  if (student?.status === 'inactive') {
    throw new Error('Student account has been deactivated by Administrator.');
  }
  const resolvedTenantId = normalizeTenantId(student?.tenantId || getActiveTenantId());
  const linkedParents = student?.id
    ? allUsers.filter(
        (u) =>
          u.role === 'parent' &&
          assertTenantIsolation(u.tenantId, resolvedTenantId) &&
          Array.isArray(u.studentIds) &&
          u.studentIds.includes(student.id!)
      )
    : [];
  const activeLinkedParent = linkedParents.find((p) => p.status !== 'inactive');
  if (linkedParents.length > 0 && !activeLinkedParent) {
    throw new Error('Parent account has been deactivated by Administrator.');
  }
  if (activeLinkedParent && student?.id) {
    return sanitizeUser({
      ...activeLinkedParent,
      studentIds: Array.from(new Set([...(activeLinkedParent.studentIds || []), student.id])),
      regNo: student.regNo || activeLinkedParent.regNo,
      tenantId: student.tenantId || activeLinkedParent.tenantId || resolvedTenantId,
    });
  }
  const safeIdBase = (student?.id || fallbackSchoolId || 'student')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
  return sanitizeUser({
    id: student?.id ? `parent-${student.id}` : `parent-${safeIdBase}`,
    schoolId: student?.regNo || student?.schoolId || fallbackSchoolId,
    regNo: student?.regNo || fallbackSchoolId,
    name: student?.fatherName
      ? `${student.fatherName} (Parent)`
      : `Parent of ${student?.name || fallbackName}`,
    email: student?.email || `${safeIdBase}@blsschool.edu.pk`,
    role: 'parent',
    phone: student?.phone || '',
    whatsappPhone: student?.whatsappPhone || student?.phone || '',
    address: student?.address || '',
    classId: student?.classId || '',
    studentIds: student?.id ? [student.id] : [],
    subjects: [],
    profilePic: student?.profilePic || '',
    status: 'active',
    tenantId: resolvedTenantId,
    createdAt: student?.createdAt || new Date().toISOString(),
  } as User);
};

async function findSuperAdminRecord(): Promise<User | null> {
  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('users')
        .select('*')
        .eq('id', 'user-superadmin')
        .maybeSingle();
      if (!error && data) {
        const payload = data.data && typeof data.data === 'object' ? data.data : {};
        return {
          ...payload,
          id: data.id,
          schoolId: data.school_id || payload.schoolId || 'SUP001',
          name: data.name || payload.name || 'Platform Super Admin',
          email: data.email || payload.email || 'superadmin@blsschool.edu.pk',
          role: 'superadmin',
          password: data.password || payload.password || 'superadmin123',
          pin: data.pin || payload.pin || '0001',
          status: data.status || payload.status || 'active',
          tenantId: SUPERADMIN_TENANT_ID,
          classId: '',
          subjects: [],
          phone: data.phone || payload.phone || '+92 300 0000001',
          address: payload.address || 'SaaS Platform Control Plane',
          profilePic: payload.profilePic || '',
          createdAt: data.created_at || payload.createdAt || '2026-01-01T00:00:00.000Z',
        } as User;
      }
    } catch {
      /* fallback to local */
    }
  }

  const localSuper = reactiveStore
    .getCollection<User>('users', SUPERADMIN_TENANT_ID)
    .find((u) => u.id === 'user-superadmin' || u.schoolId === 'SUP001');
  if (localSuper) return localSuper;

  return dummyUsers.find((u) => u.id === 'user-superadmin' || u.schoolId === 'SUP001') || null;
}

function normalizePhoneKey(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('92') && digits.length >= 12) {
    return digits.slice(-10);
  }
  if (digits.startsWith('0') && digits.length === 11) {
    return digits.slice(-10);
  }
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

const LOGIN_RATE_LIMIT_KEY = 'bls_login_rate_limit_v1';
const MAX_LOGIN_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30_000;
const MAX_LOCKOUT_MS = 15 * 60_000;
const memoryRateLimits = new Map<string, { attempts: number; lockedUntil: number }>();

function readRateLimitMap(): Record<string, { attempts: number; lockedUntil: number }> {
  if (typeof localStorage === 'undefined') {
    return Object.fromEntries(memoryRateLimits.entries());
  }
  try {
    const raw = localStorage.getItem(LOGIN_RATE_LIMIT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeRateLimitMap(map: Record<string, { attempts: number; lockedUntil: number }>): void {
  if (typeof localStorage === 'undefined') {
    memoryRateLimits.clear();
    for (const [k, v] of Object.entries(map)) {
      memoryRateLimits.set(k, v);
    }
    return;
  }
  try {
    localStorage.setItem(LOGIN_RATE_LIMIT_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota errors */
  }
}

function checkLoginRateLimit(identifierKey: string): void {
  const key = identifierKey || '__anon__';
  const map = readRateLimitMap();
  const entry = map[key];
  if (entry && entry.lockedUntil > Date.now()) {
    const remainingSec = Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 1000));
    throw new Error(
      `Too many failed login attempts. Please wait ${remainingSec} seconds before trying again.`
    );
  }
}

function recordFailedLoginAttempt(identifierKey: string): void {
  const key = identifierKey || '__anon__';
  const map = readRateLimitMap();
  const prev = map[key] || { attempts: 0, lockedUntil: 0 };
  const attempts = prev.attempts + 1;
  const lockedUntil =
    attempts >= MAX_LOGIN_ATTEMPTS
      ? Date.now() + Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * Math.pow(2, attempts - MAX_LOGIN_ATTEMPTS))
      : 0;
  map[key] = { attempts, lockedUntil };
  writeRateLimitMap(map);
}

function resetLoginRateLimit(identifierKey: string): void {
  const key = identifierKey || '__anon__';
  const map = readRateLimitMap();
  if (key in map) {
    delete map[key];
    writeRateLimitMap(map);
  }
}

export const loginUser = async (
  schoolId: string,
  password: string,
  optionalTenantCode?: string
): Promise<User> => {
  const cleanId = schoolId.trim();
  const cleanPass = password.trim();
  const cleanUpperId = cleanId.toUpperCase();
  const cleanPhoneKey = normalizePhoneKey(cleanId);
  const rateLimitKey = cleanUpperId || cleanPhoneKey || '__anon__';

  checkLoginRateLimit(rateLimitKey);

  // 0A. PLATFORM SUPERADMIN AUTHENTICATION (SUP001 / superadmin@blsschool.edu.pk)
  if (
    cleanUpperId === 'SUP001' ||
    cleanUpperId === 'SUPERADMIN@BLSSCHOOL.EDU.PK' ||
    cleanUpperId === 'USER-SUPERADMIN'
  ) {
    const superAdmin = await findSuperAdminRecord();
    if (!superAdmin) {
      recordFailedLoginAttempt(rateLimitKey);
      throw new Error('Platform SuperAdmin account is not configured.');
    }
    const expectedPass = superAdmin.password || 'superadmin123';
    const expectedPin = superAdmin.pin ? String(superAdmin.pin).trim() : '';
    const passCheck = await verifyCredentialSecret(cleanPass, superAdmin.passwordHash, expectedPass);
    const pinCheck =
      expectedPin !== '' || superAdmin.pinHash
        ? await verifyCredentialSecret(cleanPass, superAdmin.pinHash, expectedPin)
        : { matched: false, needsRehash: false };

    if (passCheck.matched || pinCheck.matched) {
      if (superAdmin.isArchived) {
        throw new Error('Account has been archived by Administrator.');
      }
      if (superAdmin.status === 'inactive') {
        throw new Error('Account has been deactivated by Administrator.');
      }
      resetLoginRateLimit(rateLimitKey);
      const nowIso = new Date().toISOString();
      const device = detectCurrentDeviceInfo();
      recordUserSessionLogin(superAdmin.id, Date.now(), SUPERADMIN_TENANT_ID);
      return sanitizeUser({
        ...superAdmin,
        lastLoginAt: nowIso,
        lastLoginDevice: device.deviceLabel,
        tenantId: SUPERADMIN_TENANT_ID,
      });
    }
    recordFailedLoginAttempt(rateLimitKey);
    throw new Error('Invalid SuperAdmin credentials. Please verify password or PIN.');
  }

  // 0B. TOKEN LOGIN REMOVED: Reject legacy token bundles clearly
  if (cleanId.includes('payload_b64') || (cleanId.startsWith('{') && cleanId.includes('signature'))) {
    throw new Error('Token-based login has been disabled. Please sign in with your ID / Phone and Password / PIN.');
  }

  // 1. RESOLVE TARGET CAMPUS (optionalTenantCode -> global Supabase email lookup -> activeTenantId)
  const tenants = await fetchAllSaasTenants().catch(() => []);
  let resolvedTenant: SaaSTenant | undefined;

  if (optionalTenantCode && optionalTenantCode.trim()) {
    const cleanCode = optionalTenantCode.trim();
    resolvedTenant = tenants.find(
      (t) =>
        t.schoolCode.trim().toUpperCase() === cleanCode.toUpperCase() ||
        t.id.toLowerCase() === cleanCode.toLowerCase() ||
        t.id === normalizeTenantId(cleanCode)
    );
    if (!resolvedTenant) {
      throw new Error(`School Code "${cleanCode}" not found. Please check your campus code.`);
    }
  } else if (cleanId.includes('@')) {
    const client = getSupabaseClient();
    if (client) {
      try {
        const { data } = await client
          .from('users')
          .select('id, tenant_id, role')
          .ilike('email', cleanId);
        const nonSuper = (data || []).filter((r: any) => r.role !== 'superadmin');
        const uniqueTenants = Array.from(
          new Set(nonSuper.map((r: any) => normalizeTenantId(r.tenant_id)))
        );
        if (uniqueTenants.length > 1) {
          throw new Error('Multiple campuses match this email. Please provide your School Code.');
        }
        if (uniqueTenants.length === 1) {
          resolvedTenant =
            tenants.find((t) => t.id === uniqueTenants[0]) ||
            getDefaultTenantRecord(uniqueTenants[0]);
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('Multiple campuses')) {
          throw err;
        }
      }
    }

    // Offline multi-tenant email check across cached tenants
    if (!resolvedTenant && tenants.length > 1) {
      const matchingTenants: SaaSTenant[] = [];
      for (const t of tenants) {
        const usersInTenant = reactiveStore.getCollection<User>('users', t.id);
        if (usersInTenant.some((u) => u.email?.trim().toLowerCase() === cleanId.toLowerCase())) {
          matchingTenants.push(t);
        }
      }
      if (matchingTenants.length === 1) {
        resolvedTenant = matchingTenants[0];
      } else if (matchingTenants.length > 1) {
        throw new Error('Multiple campuses match this email. Please provide your School Code.');
      }
    }
  }

  if (!resolvedTenant) {
    const activeId = getActiveTenantId();
    resolvedTenant =
      tenants.find((t) => t.id === activeId) || getDefaultTenantRecord(activeId);
  }

  // Enforce campus lifecycle lock
  if (resolvedTenant.status === 'suspended') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" is currently suspended. Please contact SaaS support.`
    );
  }
  if (resolvedTenant.status === 'archived') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" has been archived and access is disabled.`
    );
  }

  const resolvedTenantId = normalizeTenantId(resolvedTenant.id);

  // Sync latest users from Supabase Cloud DB for resolved campus (no-op in offline/unit tests)
  await reactiveStore.syncResource('users', resolvedTenantId).catch(() => {});

  const rawUsers = reactiveStore
    .getCollection<any>('users', resolvedTenantId)
    .filter((u) => assertTenantIsolation(u.tenantId, resolvedTenantId));

  // 2. MASTER ROOT ADMIN GUARANTEE FOR DEFAULT ESAKHEL CAMPUS
  if (resolvedTenantId === DEFAULT_TENANT_ID) {
    const storedRootAdmin = rawUsers.find(
      (u) => u.id === 'user-root-admin' || u.schoolId === 'ADM001'
    );
    if (
      cleanUpperId === 'ADM001' ||
      cleanUpperId === 'ADMIN' ||
      cleanUpperId === 'ADMIN-001' ||
      cleanUpperId === 'ADMIN001' ||
      cleanUpperId === 'ADMIN@BLSSCHOOL.EDU' ||
      cleanUpperId === 'ADMIN@BLSSCHOOL.EDU.PK' ||
      cleanUpperId === 'BLS.ESAKHEL@GMAIL.COM' ||
      cleanUpperId === 'USER-ROOT-ADMIN'
    ) {
      const rootPassword = storedRootAdmin?.password || 'welcome123';
      const rootPin = storedRootAdmin?.pin ? String(storedRootAdmin.pin).trim() : '';
      const rootPassCheck = await verifyCredentialSecret(
        cleanPass,
        storedRootAdmin?.passwordHash,
        rootPassword
      );
      const rootPinCheck =
        rootPin !== '' || storedRootAdmin?.pinHash
          ? await verifyCredentialSecret(cleanPass, storedRootAdmin?.pinHash, rootPin)
          : { matched: false, needsRehash: false };

      if (rootPassCheck.matched || rootPinCheck.matched) {
        if (storedRootAdmin?.isArchived) {
          throw new Error('Account has been archived by Administrator.');
        }
        if (storedRootAdmin?.status === 'inactive') {
          throw new Error('Account has been deactivated by Administrator.');
        }
        const nowIso = new Date().toISOString();
        const device = detectCurrentDeviceInfo();
        const masterAdmin: User = storedRootAdmin || {
          id: 'user-root-admin',
          name: 'Institutional Root Admin',
          role: 'admin',
          schoolId: 'ADM001',
          password: 'welcome123',
          email: 'admin@blsschool.edu.pk',
          phone: '+92 300 0000000',
          address: 'BLS Esakhel Campus Master Node',
          classId: '',
          studentIds: [],
          profilePic: '',
          status: 'active',
          subjects: [],
          tenantId: DEFAULT_TENANT_ID,
          createdAt: '2026-01-01T00:00:00.000Z',
        };

        if (!storedRootAdmin) {
          const rootHash = await hashCredentialSecret('welcome123');
          reactiveStore.mutate('users', 'INSERT', {
            ...masterAdmin,
            password: '',
            passwordHash: rootHash,
            lastLoginAt: nowIso,
            lastLoginDevice: device.deviceLabel,
            tenantId: DEFAULT_TENANT_ID,
          } as any);
        } else {
          const patch: Partial<User> = {
            lastLoginAt: nowIso,
            lastLoginDevice: device.deviceLabel,
          };
          if (rootPassCheck.needsRehash && storedRootAdmin.password) {
            patch.passwordHash = await hashCredentialSecret(storedRootAdmin.password);
            patch.password = '';
          }
          reactiveStore.mutate('users', 'UPDATE', { id: storedRootAdmin.id, ...patch } as any);
        }

        recordUserSessionLogin(masterAdmin.id, Date.now(), DEFAULT_TENANT_ID);
        resetLoginRateLimit(rateLimitKey);
        setActiveTenantId(DEFAULT_TENANT_ID);
        return sanitizeUser({
          ...masterAdmin,
          lastLoginAt: nowIso,
          lastLoginDevice: device.deviceLabel,
          tenantId: DEFAULT_TENANT_ID,
        });
      }
    }
  }

  // 3a. Direct Parent Portal Login via Child Registration ID (e.g., BLS-25-0001) or Registered Phone + PIN/Password
  const matchesPhone = (u: Partial<User>) =>
    cleanPhoneKey.length >= 10 &&
    (normalizePhoneKey(u.phone) === cleanPhoneKey || normalizePhoneKey(u.whatsappPhone) === cleanPhoneKey);

  const studentByIdentifier = rawUsers.find(
    (u) =>
      u.role === 'student' &&
      (u.regNo?.trim().toUpperCase() === cleanUpperId || matchesPhone(u))
  );
  if (studentByIdentifier) {
    const linkedParents = rawUsers.filter(
      (u) => u.role === 'parent' && Array.isArray(u.studentIds) && u.studentIds.includes(studentByIdentifier.id)
    );
    const stuPassMatch = await verifyCredentialSecret(
      cleanPass,
      studentByIdentifier.passwordHash,
      studentByIdentifier.password
    );
    const stuPinMatch = await verifyCredentialSecret(
      cleanPass,
      studentByIdentifier.pinHash,
      studentByIdentifier.pin
    );
    const matchesStudentCredentials =
      (Boolean(studentByIdentifier.parentAccessPassword) &&
        String(studentByIdentifier.parentAccessPassword).trim() === cleanPass) ||
      stuPinMatch.matched ||
      stuPassMatch.matched;

    let matchedLinkedParent: User | undefined;
    for (const p of linkedParents) {
      const pPass = await verifyCredentialSecret(cleanPass, p.passwordHash, p.password);
      const pPin = await verifyCredentialSecret(cleanPass, p.pinHash, p.pin);
      if (pPass.matched || pPin.matched) {
        matchedLinkedParent = p;
        break;
      }
    }

    if (matchesStudentCredentials || matchedLinkedParent) {
      if (matchedLinkedParent) {
        if (studentByIdentifier.isArchived || studentByIdentifier.status === 'inactive') {
          throw new Error('Student account has been deactivated by Administrator.');
        }
        if (matchedLinkedParent.isArchived || matchedLinkedParent.status === 'inactive') {
          throw new Error('Parent account has been deactivated by Administrator.');
        }
        const nowIso = new Date().toISOString();
        const device = detectCurrentDeviceInfo();
        recordUserSessionLogin(matchedLinkedParent.id, Date.now(), resolvedTenantId);
        reactiveStore.mutate('users', 'UPDATE', {
          id: matchedLinkedParent.id,
          lastLoginAt: nowIso,
          lastLoginDevice: device.deviceLabel,
        } as any);
        resetLoginRateLimit(rateLimitKey);
        setActiveTenantId(resolvedTenantId);
        return sanitizeUser({
          ...matchedLinkedParent,
          lastLoginAt: nowIso,
          lastLoginDevice: device.deviceLabel,
          studentIds: Array.from(new Set([...(matchedLinkedParent.studentIds || []), studentByIdentifier.id])),
          regNo: studentByIdentifier.regNo,
          tenantId: studentByIdentifier.tenantId || matchedLinkedParent.tenantId || resolvedTenantId,
        });
      }
      const parentSession = resolveStudentToParentSession(
        { ...studentByIdentifier, tenantId: studentByIdentifier.tenantId || resolvedTenantId },
        rawUsers
      );
      resetLoginRateLimit(rateLimitKey);
      setActiveTenantId(resolvedTenantId);
      return parentSession;
    }
  }

  // 3b. Exact match by schoolId, regNo, email, id, or normalized phone using PBKDF2 hash or legacy fallback
  const candidateUsers = rawUsers.filter(
    (u) =>
      u.schoolId?.trim().toUpperCase() === cleanUpperId ||
      u.regNo?.trim().toUpperCase() === cleanUpperId ||
      u.email?.trim().toUpperCase() === cleanUpperId ||
      u.id?.trim().toUpperCase() === cleanUpperId ||
      matchesPhone(u)
  );

  let found: User | undefined;
  let foundNeedsPasswordRehash = false;
  let foundNeedsPinRehash = false;
  for (const candidate of candidateUsers) {
    const passCheck = await verifyCredentialSecret(cleanPass, candidate.passwordHash, candidate.password);
    const pinCheck = await verifyCredentialSecret(cleanPass, candidate.pinHash, candidate.pin);
    if (passCheck.matched || pinCheck.matched) {
      found = candidate;
      foundNeedsPasswordRehash = passCheck.matched && passCheck.needsRehash;
      foundNeedsPinRehash = pinCheck.matched && pinCheck.needsRehash;
      break;
    }
  }

  if (found) {
    if (found.isArchived) {
      throw new Error('Account has been archived by Administrator.');
    }
    if (found.status === 'inactive') {
      throw new Error('Account has been deactivated by Administrator.');
    }
    if (found.role === 'student') {
      throw new Error('Student portal is disabled. Please login with your Parent account (Child RegNo / Phone & PIN).');
    }
    const nowIso = new Date().toISOString();
    const device = detectCurrentDeviceInfo();
    const loginPatch: Partial<User> = {
      lastLoginAt: nowIso,
      lastLoginDevice: device.deviceLabel,
    };
    if (foundNeedsPasswordRehash && found.password) {
      loginPatch.passwordHash = await hashCredentialSecret(found.password);
      loginPatch.password = '';
    }
    if (foundNeedsPinRehash && found.pin) {
      loginPatch.pinHash = await hashCredentialSecret(String(found.pin).trim());
    }
    reactiveStore.mutate('users', 'UPDATE', { id: found.id, ...loginPatch } as any);
    recordUserSessionLogin(found.id, Date.now(), resolvedTenantId);
    resetLoginRateLimit(rateLimitKey);
    setActiveTenantId(resolvedTenantId);
    return sanitizeUser({
      ...found,
      lastLoginAt: nowIso,
      lastLoginDevice: device.deviceLabel,
      tenantId: resolvedTenantId,
    });
  }

  recordFailedLoginAttempt(rateLimitKey);
  throw new Error('Invalid ID, Phone, Email, or Password/PIN. Please verify your credentials or contact the school office.');
};

// Classes API
export const getAllClasses = () => fetchAPI<Class[]>('/classes');
export const getClassById = (id: string) => fetchAPI<Class>(`/classes/${id}`);
export const getClass = getClassById;
export const createClass = (data: Omit<Class, 'id'>) => fetchAPI<Class>('/classes', { method: 'POST', body: JSON.stringify(data) });
export const updateClass = (id: string, data: Partial<Class>) => fetchAPI<Class>(`/classes/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteClass = (id: string) => fetchAPI<void>(`/classes/${id}`, { method: 'DELETE' });

// Homework API
export const getAllHomework = () => fetchAPI<Homework[]>('/homework');
export const getHomeworkByTeacher = async (teacherId: string) => {
  const list = await fetchAPI<Homework[]>('/homework');
  return list.filter(h => h.createdBy === teacherId || (h as any).teacherId === teacherId);
};
export const getHomeworkByClass = async (classId: string) => {
  const list = await fetchAPI<Homework[]>('/homework');
  return list.filter(h => h.classId === classId);
};
export const createHomework = (data: Omit<Homework, 'id'>) => fetchAPI<Homework>('/homework', { method: 'POST', body: JSON.stringify(data) });

// Submissions API
export const getAllSubmissions = () => fetchAPI<Submission[]>('/submissions');
export const getSubmissionsByStudent = async (studentId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.filter(s => s.studentId === studentId || (s as any).student_id === studentId);
};
export const getSubmissionsByHomework = async (homeworkId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.filter(s => s.homeworkId === homeworkId || (s as any).homework_id === homeworkId);
};
export const getSubmissionByHomeworkAndStudent = async (homeworkId: string, studentId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.find(s => 
    (s.homeworkId === homeworkId || (s as any).homework_id === homeworkId) &&
    (s.studentId === studentId || (s as any).student_id === studentId)
  ) || null;
};
export const createSubmission = (data: Omit<Submission, 'id'>) => fetchAPI<Submission>('/submissions', { method: 'POST', body: JSON.stringify(data) });
export const updateSubmission = (id: string, data: Partial<Submission>) => fetchAPI<Submission>(`/submissions/${id}`, { method: 'PATCH', body: JSON.stringify(data) });

// Teacher-Class Relations API
export const getAllTeacherClasses = () => fetchAPI<TeacherClass[]>('/teacherClasses');

export const getTeacherClasses = async (teacherId: string) => {
  const list = await fetchAPI<TeacherClass[]>('/teacherClasses');
  
  // 1. Direct or unpacked object matching
  const matched = list.filter((tc: any) => {
    const rawTId = typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId;
    return rawTId === teacherId;
  });

  if (matched.length > 0) {
    return matched.map((tc: any) => ({
      id: tc.id,
      teacherId: typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId,
      classId: typeof tc.classId === 'object' ? tc.classId?.classId : tc.classId,
      subject: tc.subject || 'All Subjects',
      createdAt: tc.createdAt || new Date().toISOString(),
    }));
  }

  // 2. Intelligent Fallback: Check if teacher user record has classId directly!
  try {
    const activeTenantId = getActiveTenantId();
    const rawUsers = reactiveStore
      .getCollection<User>('users', activeTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
    const user = rawUsers.find((u) => u.id === teacherId || u.schoolId === teacherId);
    if (user && user.classId) {
      return [
        {
          id: `tc-${teacherId}-${user.classId}`,
          teacherId: user.id || teacherId,
          classId: user.classId,
          subject: user.subjects && user.subjects.length > 0 ? user.subjects[0] : 'All Subjects',
          tenantId: activeTenantId,
          createdAt: user.createdAt || new Date().toISOString(),
        },
      ];
    }
  } catch (e) {
    /* ignore */
  }

  return [];
};

export const assignClassToTeacher = async (
  teacherIdOrObj: string | { teacherId: string; classId: string; subject?: string },
  classId?: string,
  subject?: string
) => {
  let tId = '';
  let cId = '';
  let sub = 'All Subjects';

  if (typeof teacherIdOrObj === 'string') {
    tId = teacherIdOrObj;
    cId = classId || '';
    sub = subject || 'All Subjects';
  } else if (teacherIdOrObj !== null) {
    tId = teacherIdOrObj.teacherId;
    cId = teacherIdOrObj.classId;
    sub = teacherIdOrObj.subject || 'All Subjects';
  }

  // Auto-sync classId directly to teacher user account!
  if (tId && cId) {
    try {
      const activeTenantId = getActiveTenantId();
      const users = reactiveStore
        .getCollection<User>('users', activeTenantId)
        .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
      const targetUser = users.find((u) => u.id === tId || u.schoolId === tId);
      if (targetUser) {
        const existingSubjects = targetUser.subjects || [];
        const updatedSubjects = existingSubjects.includes(sub)
          ? existingSubjects
          : [...existingSubjects, sub].filter(Boolean);

        reactiveStore.mutate('users', 'UPDATE', {
          ...targetUser,
          classId: cId,
          subjects: updatedSubjects,
        });
      }
    } catch {}
  }

  return fetchAPI<TeacherClass>('/teacherClasses', {
    method: 'POST',
    body: JSON.stringify({ teacherId: tId, classId: cId, subject: sub }),
  });
};

export const assignTeacherToClass = assignClassToTeacher;
export const removeClassFromTeacher = async (id: string) => fetchAPI<void>(`/teacherClasses/${id}`, { method: 'DELETE' });
export const removeTeacherFromClass = removeClassFromTeacher;

export const getAllStudents = async () => {
  const users = await getAllUsers();
  return users.filter(u => u.role === 'student');
};
export const getAllTeachers = async () => {
  const users = await getAllUsers();
  return users.filter(u => u.role === 'teacher');
};

// Fee Records API
export const getAllFeeRecords = async () => {
  const list = await fetchAPI<FeeRecord[]>('/feeRecords');
  return list.filter(f => !f.isDeleted);
};
export const getAllFeeRecordsWithDeleted = () => fetchAPI<FeeRecord[]>('/feeRecords');
export const getFeeRecordsByStudent = async (studentId: string) => {
  const list = await getAllFeeRecords();
  return list.filter(f => f.studentId === studentId);
};
export const createFeeRecord = (data: Omit<FeeRecord, 'id'>) => fetchAPI<FeeRecord>('/feeRecords', { method: 'POST', body: JSON.stringify(data) });
export const updateFeeRecord = (id: string, data: Partial<FeeRecord>) => fetchAPI<FeeRecord>(`/feeRecords/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const addPaymentToFeeRecord = async (
  feeId: string,
  amount: number,
  receiptNo: string,
  method: 'cash' | 'bank' | 'online' | 'cheque' = 'cash',
  receivedBy: string = 'Accountant'
) => {
  const fee = await fetchAPI<FeeRecord>(`/feeRecords/${feeId}`);
  if (!fee) throw new Error('Fee record not found');
  const paid = (fee.paid || 0) + amount;
  const balance = Math.max(0, (fee.totalFee || 0) - paid);
  const status = balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  const payments = [
    ...(fee.payments || []),
    { id: `pay-${Date.now()}`, amount, date: new Date().toISOString(), method, receiptNo, receivedBy }
  ];
  return updateFeeRecord(feeId, { paid, balance, status, payments, paymentMode: method === 'cash' ? 'cash' : 'bank' });
};
export const softDeleteFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: true });
export const restoreFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: false });
export const getRevenueLeakage = (feeRecords: FeeRecord[]) => feeRecords.filter(f => !f.isDeleted).reduce((sum, f) => sum + (f.balance || 0), 0);
export const getOverdueRecords = (feeRecords: FeeRecord[], refYmd?: string) =>
  feeRecords.filter((f) => isFeeOverdue(f, refYmd));

function resolveOperationalFeeIncomeCode(fee: FeeRecord): string {
  if (isAdvanceFeeRecord(fee)) return '2120';
  if (fee.feeType === 'admission' || fee.feeType === 'exam') return '4200';
  if (fee.feeType === 'other' || fee.feeType === 'transport') return '4300';
  return '4100';
}

function resolveOperationalExpenseCode(category?: string): string {
  switch ((category || '').toLowerCase()) {
    case 'salary':
    case 'teachers_pay':
      return '5100';
    case 'building_rent':
      return '5200';
    case 'electricity':
    case 'water':
      return '5300';
    case 'maintenance':
      return '5400';
    case 'supplies':
      return '5500';
    case 'transport':
      return '5600';
    default:
      return '5700';
  }
}

/**
 * Best-effort, idempotent bridge that posts an operational fee collection
 * into the Double-Entry ERP General Ledger without throwing or disrupting UI/offline flows.
 */
export async function recordFeeCollectionToErp(params: {
  tenantId?: string;
  fee: FeeRecord;
  amount: number;
  method: 'cash' | 'bank' | 'online' | 'cheque' | 'advance';
  receiptNo: string;
  paymentDate?: string;
  receivedBy?: string;
  idempotencyKey?: string;
}): Promise<boolean> {
  const amt = roundMoney(sanitizeMoney(params.amount));
  if (amt <= 0 || params.method === 'advance') return false;
  try {
    const tenantId = normalizeTenantId(params.tenantId || params.fee.tenantId || getActiveTenantId());
    if (tenantId === SUPERADMIN_TENANT_ID) return false;
    const bundle = await fetchAccountingBundle(tenantId);
    const idempotencyKey =
      params.idempotencyKey || `op-fee-${params.receiptNo || params.fee.id}-${params.fee.id}`;
    if (bundle.journalEntries.some((je) => je.idempotency_key === idempotencyKey)) {
      return false;
    }

    const debitCode = params.method === 'cash' ? '1110' : '1120';
    const creditCode = resolveOperationalFeeIncomeCode(params.fee);
    const debitAcc =
      bundle.accounts.find((a) => a.code === debitCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'asset' && a.is_active);
    const creditAcc =
      bundle.accounts.find((a) => a.code === creditCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'income' && a.is_active);
    if (!debitAcc || !creditAcc) return false;

    const entryDate = (params.paymentDate || todayLocalYmd()).slice(0, 10);
    await postJournalEntry(tenantId, {
      entryDate,
      sourceType: isAdvanceFeeRecord(params.fee) ? 'fee_advance' : 'fee_payment',
      sourceId: params.fee.id,
      description: `Fee Collection ${params.receiptNo} - ${params.fee.studentName} (${params.fee.month} ${params.fee.year})`,
      reference: params.receiptNo,
      createdBy: params.receivedBy || params.fee.recordedBy || 'Accountant',
      idempotencyKey,
      lines: [
        {
          account_id: debitAcc.id,
          debit: amt,
          credit: 0,
          description: `${params.method.toUpperCase()} receipt ${params.receiptNo}`,
          student_id: params.fee.studentId,
        },
        {
          account_id: creditAcc.id,
          debit: 0,
          credit: amt,
          description: `${params.fee.feeType} fee - ${params.fee.studentName}`,
          student_id: params.fee.studentId,
        },
      ],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort, idempotent bridge that posts an operational expense (or contra transfer)
 * into the Double-Entry ERP General Ledger without throwing.
 */
export async function recordExpenseToErp(params: {
  tenantId?: string;
  expense: Expense;
  isAdmin?: boolean;
}): Promise<boolean> {
  const { expense } = params;
  const amt = roundMoney(sanitizeMoney(expense?.amount));
  if (!expense || expense.isDeleted || amt <= 0) return false;
  try {
    const tenantId = normalizeTenantId(params.tenantId || expense.tenantId || getActiveTenantId());
    if (tenantId === SUPERADMIN_TENANT_ID) return false;
    const bundle = await fetchAccountingBundle(tenantId);
    const idempotencyKey = `op-exp-${expense.receiptNo || expense.id}`;
    if (
      bundle.journalEntries.some((je) => je.idempotency_key === idempotencyKey) ||
      bundle.expenseEntries.some(
        (ee) => ee.description && ee.description.includes(`[op:${expense.id}]`)
      )
    ) {
      return false;
    }

    const isContra = Boolean(expense.isContra || isContraTransfer(expense.category));
    const entryDate = (expense.date || todayLocalYmd()).slice(0, 10);

    if (isContra) {
      const cashAcc = bundle.accounts.find((a) => a.code === '1110');
      const bankAcc = bundle.accounts.find((a) => a.code === '1120');
      if (!cashAcc || !bankAcc) return false;
      const catLower = (expense.category || '').toLowerCase();
      const cashToBank =
        expense.contraDirection === 'cash_to_bank' ||
        catLower === 'bank_deposit' ||
        catLower === 'bank deposit';
      await postJournalEntry(tenantId, {
        entryDate,
        sourceType: 'bank_contra',
        sourceId: expense.id,
        description: expense.description || (cashToBank ? 'Cash Deposit to Bank' : 'Bank Withdrawal to Cash'),
        reference: expense.receiptNo || '',
        createdBy: expense.recordedBy || 'Accountant',
        idempotencyKey,
        lines: [
          {
            account_id: cashToBank ? bankAcc.id : cashAcc.id,
            debit: amt,
            credit: 0,
            description: expense.description || 'Contra transfer in',
          },
          {
            account_id: cashToBank ? cashAcc.id : bankAcc.id,
            debit: 0,
            credit: amt,
            description: expense.description || 'Contra transfer out',
          },
        ],
      });
      return true;
    }

    const expCode = resolveOperationalExpenseCode(expense.category);
    const expAcc =
      bundle.accounts.find((a) => a.code === expCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'expense' && a.is_active);
    if (!expAcc) return false;

    const threshold = bundle.settings?.expense_approval_threshold ?? 25000;
    const isPending =
      expense.approvedBy === 'Pending Approval' || (amt > threshold && !params.isAdmin);
    if (isPending) {
      await recordExpenseWithJournal(tenantId, {
        expenseDate: entryDate,
        expenseAccountId: expAcc.id,
        amount: amt,
        paymentMethod: expense.paymentMethod === 'cash' ? 'cash' : 'bank',
        title: `${expense.paidTo || expense.category}: ${expense.description}`.slice(0, 120),
        description: `${expense.description} [op:${expense.id}]`,
        createdBy: expense.recordedBy || 'Accountant',
        isAdmin: false,
      });
      return true;
    }

    const creditCode = expense.paymentMethod === 'cash' ? '1110' : '1120';
    const creditAcc =
      bundle.accounts.find((a) => a.code === creditCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'asset' && a.is_active);
    if (!creditAcc) return false;

    await postJournalEntry(tenantId, {
      entryDate,
      sourceType: 'expense',
      sourceId: expense.id,
      description: `Expense ${expense.receiptNo || ''}: ${expense.description}`.trim(),
      reference: expense.receiptNo || '',
      createdBy: expense.recordedBy || 'Accountant',
      idempotencyKey,
      lines: [
        {
          account_id: expAcc.id,
          debit: amt,
          credit: 0,
          description: `${expense.paidTo || 'Payee'} - ${expense.description}`,
        },
        {
          account_id: creditAcc.id,
          debit: 0,
          credit: amt,
          description: `Paid via ${expense.paymentMethod}`,
        },
      ],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotently bridges all unsynced operational FeeRecords and Expenses into the ERP General Ledger.
 */
export async function syncOperationsToErpGl(
  tenantIdParam?: string,
  actorName: string = 'Accountant'
): Promise<{ syncedFees: number; syncedExpenses: number; skipped: number }> {
  const tenantId = normalizeTenantId(tenantIdParam || getActiveTenantId());
  if (tenantId === SUPERADMIN_TENANT_ID) {
    return { syncedFees: 0, syncedExpenses: 0, skipped: 0 };
  }

  const allFees = reactiveStore
    .getCollection<FeeRecord>('feeRecords', tenantId)
    .filter((f) => !f.isDeleted && assertTenantIsolation(f.tenantId, tenantId));
  const allExpenses = reactiveStore
    .getCollection<Expense>('expenses', tenantId)
    .filter((e) => !e.isDeleted && assertTenantIsolation(e.tenantId, tenantId));

  let syncedFees = 0;
  let syncedExpenses = 0;
  let skipped = 0;

  for (const fee of allFees) {
    if (fee.payments && fee.payments.length > 0) {
      for (const p of fee.payments) {
        if (p.method === 'advance' || sanitizeMoney(p.amount) <= 0) {
          skipped += 1;
          continue;
        }
        const ok = await recordFeeCollectionToErp({
          tenantId,
          fee,
          amount: p.amount,
          method: p.method,
          receiptNo: p.receiptNo || fee.voucherNo || fee.id,
          paymentDate: (p.date || fee.createdAt || todayLocalYmd()).slice(0, 10),
          receivedBy: p.receivedBy || actorName,
          idempotencyKey: `op-fee-${p.id}-${fee.id}`,
        });
        if (ok) syncedFees += 1;
        else skipped += 1;
      }
    } else if (sanitizeMoney(fee.paid) > 0) {
      const ok = await recordFeeCollectionToErp({
        tenantId,
        fee,
        amount: fee.paid,
        method: fee.paymentMode === 'bank' ? 'bank' : 'cash',
        receiptNo: fee.voucherNo || fee.id,
        paymentDate: (fee.createdAt || todayLocalYmd()).slice(0, 10),
        receivedBy: fee.recordedBy || actorName,
      });
      if (ok) syncedFees += 1;
      else skipped += 1;
    }
  }

  for (const exp of allExpenses) {
    const ok = await recordExpenseToErp({ tenantId, expense: exp, isAdmin: true });
    if (ok) syncedExpenses += 1;
    else skipped += 1;
  }

  return { syncedFees, syncedExpenses, skipped };
}

// Expenses & Contra Transfers API
export const getAllExpenses = async () => {
  const list = await fetchAPI<Expense[]>('/expenses');
  return list.filter(e => !e.isDeleted);
};
export const getAllExpensesWithDeleted = () => fetchAPI<Expense[]>('/expenses');
export const createExpense = (data: Omit<Expense, 'id'>) => fetchAPI<Expense>('/expenses', { method: 'POST', body: JSON.stringify(data) });
export const updateExpense = (id: string, data: Partial<Expense>) => fetchAPI<Expense>(`/expenses/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteExpense = (id: string) => fetchAPI<void>(`/expenses/${id}`, { method: 'DELETE' });
export const softDeleteExpense = (id: string) => updateExpense(id, { isDeleted: true });
export const restoreExpense = (id: string) => updateExpense(id, { isDeleted: false });

export const recordContraTransfer = async (data: {
  direction: 'cash_to_bank' | 'bank_to_cash';
  amount: number;
  remarks: string;
  recordedBy: string;
}) => {
  const voucherNo = `BLS-TRN-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`;
  const isCashToBank = data.direction === 'cash_to_bank';
  return createExpense({
    date: todayLocalYmd(),
    category: isCashToBank ? 'bank_deposit' : 'cash_withdrawal',
    amount: data.amount,
    description: `${isCashToBank ? 'Cash Deposit to Bank' : 'Cash Withdrawal from Bank'}${data.remarks ? ` - ${data.remarks}` : ''}`,
    paidTo: isCashToBank ? 'School Bank Account' : 'School Cash Box',
    paymentMethod: isCashToBank ? 'cash' : 'bank',
    receiptNo: voucherNo,
    approvedBy: data.recordedBy,
    recordedBy: data.recordedBy,
    isContra: true,
    contraDirection: data.direction,
    pairVoucherNo: voucherNo,
    createdAt: new Date().toISOString(),
  });
};

// Daily Closings API
export const getAllDailyClosings = () => fetchAPI<DailyClosing[]>('/dailyClosings');
export const saveDailyClosing = (data: DailyClosing) =>
  fetchAPI<DailyClosing>('/dailyClosings', { method: 'POST', body: JSON.stringify(data) });
export const reopenDailyClosing = (id: string) =>
  fetchAPI<DailyClosing>(`/dailyClosings/${id}`, { method: 'PATCH', body: JSON.stringify({ isClosed: false }) });

// Activity Logs API
export const getAllActivityLogs = () => fetchAPI<ActivityLogEntry[]>('/activityLogs');
export const recordActivityLog = (entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>) =>
  fetchAPI<ActivityLogEntry>('/activityLogs', {
    method: 'POST',
    body: JSON.stringify({
      ...entry,
      timestamp: new Date().toISOString(),
    }),
  });

// Bulk Class Promotion, Demotion & Annual Session Rollover
export const bulkPromoteClassWithRollover = async (params: {
  sourceClassId: string;
  targetClassId: string;
  applyAnnualCharges?: boolean;
  annualChargeAmount?: number;
  recordedBy: string;
  direction?: 'promote' | 'demote';
}) => {
  const direction = params.direction ?? 'promote';
  const isDemote = direction === 'demote';
  const allUsers = await getAllUsers();
  const students = allUsers.filter(
    (u) => u.role === 'student' && u.classId === params.sourceClassId && u.status === 'active'
  );
  const allClasses = await getAllClasses();
  const sourceClass = allClasses.find((c) => c.id === params.sourceClassId);
  const targetClass = allClasses.find((c) => c.id === params.targetClassId);
  const shouldBillAnnual = !isDemote && Boolean(params.applyAnnualCharges);

  for (const s of students) {
    await updateUser(s.id, { classId: params.targetClassId });
    if (shouldBillAnnual && (params.annualChargeAmount || s.annualCharges || 0) > 0) {
      const amt = params.annualChargeAmount || s.annualCharges || 0;
      await createFeeRecord({
        studentId: s.id,
        studentName: s.name,
        classId: params.targetClassId,
        className: targetClass
          ? `${targetClass.name} ${targetClass.section}`
          : isDemote
            ? 'Demoted Class'
            : 'Promoted Class',
        feeType: 'annual',
        totalFee: amt,
        paid: 0,
        balance: amt,
        dueDate: todayLocalYmd(new Date(Date.now() + 15 * 86400000)),
        status: 'pending',
        month: new Date().toLocaleString('en-US', { month: 'long' }),
        year: String(new Date().getFullYear()),
        payments: [],
        recordedBy: params.recordedBy,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const sourceLabel = sourceClass ? `${sourceClass.name} ${sourceClass.section}` : params.sourceClassId;
  const targetLabel = targetClass ? `${targetClass.name} ${targetClass.section}` : params.targetClassId;

  await recordActivityLog({
    action: isDemote
      ? `Bulk Class Demotion: Moved ${students.length} students from ${sourceLabel} to ${targetLabel}`
      : `Bulk Class Promotion: Moved ${students.length} students from ${sourceLabel} to ${targetLabel}${shouldBillAnnual ? ' with Annual Charges Rollover' : ''}`,
    user: params.recordedBy,
    role: 'admin',
    type: 'user_management',
    metadata: {
      event: isDemote ? 'CLASS_DEMOTED' : 'CLASS_PROMOTED',
      direction,
      sourceClassId: params.sourceClassId,
      targetClassId: params.targetClassId,
      studentCount: students.length,
      applyAnnualCharges: shouldBillAnnual,
    },
  });

  return students.length;
};

// Announcements API
export const getAllAnnouncements = () => fetchAPI<Announcement[]>('/announcements');
export const createAnnouncement = (data: Omit<Announcement, 'id'>) => fetchAPI<Announcement>('/announcements', { method: 'POST', body: JSON.stringify(data) });
export const updateAnnouncement = (id: string, data: Partial<Announcement>) => fetchAPI<Announcement>(`/announcements/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteAnnouncement = (id: string) => fetchAPI<void>(`/announcements/${id}`, { method: 'DELETE' });

// Attendance API
export const getAllAttendance = () => fetchAPI<AttendanceRecord[]>('/attendance');
export const getAttendanceByDate = async (date: string) => {
  const list = await fetchAPI<AttendanceRecord[]>('/attendance');
  return list.filter(a => a.date === date);
};
export const getAttendanceByClass = async (classId: string) => {
  const list = await fetchAPI<AttendanceRecord[]>('/attendance');
  return list.filter(a => a.classId === classId);
};
export const createAttendance = async (data: Omit<AttendanceRecord, 'id'>) => {
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<AttendanceRecord>('attendance', activeTenantId)
    .filter((a) => assertTenantIsolation(a.tenantId, activeTenantId))
    .find(a => a.classId === data.classId && a.date === data.date);
  if (existing) {
    throw new Error('Attendance for this class and date has already been submitted and locked.');
  }
  return fetchAPI<AttendanceRecord>('/attendance', {
    method: 'POST',
    body: JSON.stringify({
      ...data,
      isLocked: data.isLocked ?? true,
      submittedAt: data.submittedAt || new Date().toISOString(),
    }),
  });
};
export const updateAttendance = async (id: string, data: Partial<AttendanceRecord>) => {
  const existing = await fetchAPI<AttendanceRecord>(`/attendance/${id}`);
  if (existing?.isLocked) {
    throw new Error('Attendance has already been submitted and locked. It cannot be edited.');
  }
  return fetchAPI<AttendanceRecord>(`/attendance/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
};

// Exam Results API
export const getAllExamResults = () => fetchAPI<ExamResult[]>('/examResults');
export const getExamResultsByClass = async (classId: string) => {
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.classId === classId);
};
export const getExamResultsByStudent = async (studentId: string) => {
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.studentId === studentId);
};
export const getExamResultById = (id: string) => fetchAPI<ExamResult>(`/examResults/${id}`);
export const createExamResult = (data: Omit<ExamResult, 'id'>) => fetchAPI<ExamResult>('/examResults', { method: 'POST', body: JSON.stringify(data) });
export const updateExamResult = (id: string, data: Partial<ExamResult>) => fetchAPI<ExamResult>(`/examResults/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteExamResult = (id: string) => fetchAPI<void>(`/examResults/${id}`, { method: 'DELETE' });

export const getAverageResultByClass = (examResults: ExamResult[], classes: Class[]) => {
  return classes.map(c => {
    const classResults = examResults.filter(r => r.classId === c.id);
    if (classResults.length === 0) {
      return { name: `${c.name} ${c.section}`, average: 0 };
    }
    const avg =
      classResults.reduce((s, r) => {
        const obt = (r.exams || []).reduce((acc, ex) => acc + (Number(ex.obtainedMarks) || 0), 0);
        const tot = (r.exams || []).reduce((acc, ex) => acc + (Number(ex.totalMarks) || 0), 0);
        return s + (tot > 0 ? (obt / tot) * 100 : 0);
      }, 0) / classResults.length;
    return { name: `${c.name} ${c.section}`, average: Math.round(avg) };
  });
};

// Admissions & Inquiries API
export const getAllAdmissions = () => fetchAPI<AdmissionApplication[]>('/admissions');
export const getAdmissionById = (id: string) => fetchAPI<AdmissionApplication>(`/admissions/${id}`);
export const createAdmission = (data: Omit<AdmissionApplication, 'id'>) => fetchAPI<AdmissionApplication>('/admissions', { method: 'POST', body: JSON.stringify(data) });
export const updateAdmission = (id: string, data: Partial<AdmissionApplication>) => fetchAPI<AdmissionApplication>(`/admissions/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteAdmission = (id: string) => fetchAPI<void>(`/admissions/${id}`, { method: 'DELETE' });

export const getAllContactInquiries = () => fetchAPI<ContactInquiry[]>('/contactInquiries');
export const getAllInquiries = getAllContactInquiries;
export const getInquiryById = (id: string) => fetchAPI<ContactInquiry>(`/contactInquiries/${id}`);
export const createContactInquiry = (data: Omit<ContactInquiry, 'id'>) => fetchAPI<ContactInquiry>('/contactInquiries', { method: 'POST', body: JSON.stringify(data) });
export const createInquiry = createContactInquiry;
export const updateContactInquiry = (id: string, data: Partial<ContactInquiry>) => fetchAPI<ContactInquiry>(`/contactInquiries/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const updateInquiry = updateContactInquiry;
export const deleteContactInquiry = (id: string) => fetchAPI<void>(`/contactInquiries/${id}`, { method: 'DELETE' });
export const deleteInquiry = deleteContactInquiry;

// News API
export const getAllNews = () => fetchAPI<NewsItem[]>('/news');
export const getNewsById = (id: string) => fetchAPI<NewsItem>(`/news/${id}`);
export const createNews = (data: Omit<NewsItem, 'id'>) => fetchAPI<NewsItem>('/news', { method: 'POST', body: JSON.stringify(data) });
export const updateNews = (id: string, data: Partial<NewsItem>) => fetchAPI<NewsItem>(`/news/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteNews = (id: string) => fetchAPI<void>(`/news/${id}`, { method: 'DELETE' });

// Inventory API
export const getAllInventoryItems = () => fetchAPI<InventoryItem[]>('/inventory');
export const getAllInventory = getAllInventoryItems;
export const getInventoryById = (id: string) => fetchAPI<InventoryItem>(`/inventory/${id}`);
export const createInventoryItem = (data: Omit<InventoryItem, 'id'>) => fetchAPI<InventoryItem>('/inventory', { method: 'POST', body: JSON.stringify(data) });
export const updateInventoryItem = (id: string, data: Partial<InventoryItem>) => fetchAPI<InventoryItem>(`/inventory/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteInventoryItem = (id: string) => fetchAPI<void>(`/inventory/${id}`, { method: 'DELETE' });

// Additional Aliases & Helpers
export const getHomeworkById = (id: string) => fetchAPI<Homework>(`/homework/${id}`);
export const deleteHomework = (id: string) => fetchAPI<void>(`/homework/${id}`, { method: 'DELETE' });
export const updateHomework = (id: string, data: Partial<Homework>) => fetchAPI<Homework>(`/homework/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteFeeRecord = (id: string) => fetchAPI<void>(`/feeRecords/${id}`, { method: 'DELETE' });

// Parent Notifications API (Absentee Alerts, Principal Built-In Notices, Fee/Diary Push)
export const getAllParentNotifications = () => fetchAPI<ParentNotification[]>('/parentNotifications');
export const getParentNotificationsByStudent = async (studentId: string) => {
  const list = await fetchAPI<ParentNotification[]>('/parentNotifications');
  return list
    .filter(n => n.studentId === studentId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
};
export const createParentNotification = (data: Omit<ParentNotification, 'id'>) =>
  fetchAPI<ParentNotification>('/parentNotifications', {
    method: 'POST',
    body: JSON.stringify({
      ...data,
      isRead: data.isRead ?? false,
      createdAt: data.createdAt || new Date().toISOString(),
    }),
  });
export const markParentNotificationRead = (id: string) =>
  fetchAPI<ParentNotification>(`/parentNotifications/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ isRead: true }),
  });

// Supabase Cloud Database Sync Helpers
export const hydrateSupabaseDatabase = () => reactiveStore.initSupabaseCloudSync();
export const syncResourceFromSupabase = <T>(resource: string) => reactiveStore.syncResource<T>(resource);