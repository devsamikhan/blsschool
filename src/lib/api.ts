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
  StudentAttendance,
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
  assertDateNotClosed,
  hasAnnualChargeBilledForYear,
  isAdvanceFeeRecord,
  isContraTransfer,
  isFeeOverdue,
  recalculateFeeWithDiscountAndFine,
  resolveReceivedAmount,
  roundMoney,
  sanitizeMoney,
  todayLocalYmd,
} from './financeEngine';
import {
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
} from './finance/launchConfig';
import {
  fetchAccountingBundle,
  postJournalEntry,
  recordExpenseWithJournal,
  type ErpAccountingBundle,
} from './accounting/erpService';
import {
  hashCredentialSecret,
  validatePasswordStrength,
  verifyCredentialSecret,
} from './security/credentialCrypto';
import {
  detectCurrentDeviceInfo,
  getActiveAuthenticatedUser,
  hasUserPermission,
  recordUserSessionLogin,
} from './security/rbacEngine';
import { normalizeCompactId } from './search/smartSearch';

// Local fallback matching normalizeCompactId semantics since studentIdentity.ts does not export normalizeLoginIdentifier.
const normalizeLoginIdentifier = (value?: string | null): string =>
  normalizeCompactId(value).toUpperCase();

const isUserTombstoned = (user?: Partial<User> | null): boolean =>
  Boolean(user && (user as { deletedAt?: string | null }).deletedAt);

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

import { normalizeResource, reactiveStore, DeltaMutation } from './reactiveStore';
import { getSupabaseClient } from './supabase/client';
import { allocateAtomicCampusIdentifier } from './supabase/supabaseSync';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  assertTenantIsolation,
  checkTenantQuota,
  fetchAllSaasTenants,
  getActiveTenantId,
  getDefaultTenantRecord,
  getEffectiveTenantStatus,
  getTenantRecordById,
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
  'parentAccessPasswordHash',
]);

type StoredUserWithParentHash = User & {
  parentAccessPasswordHash?: string;
};

const KNOWN_WRITE_ROLES = new Set<string>([
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'accountant',
  'teacher',
  'parent',
  'student',
]);

const PUBLIC_UNAUTH_POST_RESOURCES = new Set<string>([
  'admissions',
  'contactInquiries',
  'activityLogs',
]);

const ALLOWED_ATTENDANCE_STATUSES = new Set<string>([
  'present',
  'absent',
  'late',
  'leave',
]);

function isHeadlessTestMode(): boolean {
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as { env?: { MODE?: string } }).env
      : undefined;
  if (metaEnv?.MODE === 'test') return true;
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
}

function isDevOrTestMode(): boolean {
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as { env?: { DEV?: boolean; MODE?: string } }).env
      : undefined;
  if (metaEnv?.DEV || metaEnv?.MODE === 'test') return true;
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
}

function isValidCalendarYmd(dateStr: unknown): boolean {
  if (typeof dateStr !== 'string') return false;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function assertNonNegativeFinite(value: unknown, fieldName: string): void {
  if (value === undefined || value === null || value === '') return;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Validation failed: "${fieldName}" must be a finite non-negative number.`);
  }
}

function validateDomainWritePayload(
  resource: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  payload?: Record<string, any>
): void {
  if (method === 'DELETE' || !payload) return;

  if (resource === 'feeRecords') {
    for (const key of [
      'totalFee',
      'paid',
      'balance',
      'baseFee',
      'tuitionFee',
      'lateFine',
      'concessionAmount',
      'examFee',
      'otherCharges',
    ]) {
      assertNonNegativeFinite(payload[key], key);
    }
    return;
  }

  if (resource === 'expenses') {
    assertNonNegativeFinite(payload.amount, 'amount');
    return;
  }

  if (resource === 'examResults') {
    const validateMarkPair = (obt: unknown, tot: unknown, label: string) => {
      if (tot !== undefined && tot !== null && tot !== '') {
        const totNum = Number(tot);
        if (!Number.isFinite(totNum) || totNum <= 0) {
          throw new Error(`Validation failed: ${label} totalMarks must be a positive finite number.`);
        }
        if (obt !== undefined && obt !== null && obt !== '') {
          const obtNum = Number(obt);
          if (!Number.isFinite(obtNum) || obtNum < 0) {
            throw new Error(`Validation failed: ${label} obtainedMarks must be a finite non-negative number.`);
          }
          if (obtNum > totNum) {
            throw new Error(
              `Validation failed: ${label} obtainedMarks (${obtNum}) cannot exceed totalMarks (${totNum}).`
            );
          }
        }
      } else if (obt !== undefined && obt !== null && obt !== '') {
        assertNonNegativeFinite(obt, `${label} obtainedMarks`);
      }
    };

    validateMarkPair(payload.obtainedMarks, payload.totalMarks, 'exam');
    if (Array.isArray(payload.exams)) {
      payload.exams.forEach((entry: any, idx: number) => {
        if (entry && typeof entry === 'object') {
          validateMarkPair(entry.obtainedMarks, entry.totalMarks, `exams[${idx}]`);
        }
      });
    }
    return;
  }

  if (resource === 'submissions') {
    if (payload.marks !== undefined && payload.marks !== null && payload.marks !== '') {
      const marksNum = Number(payload.marks);
      if (!Number.isFinite(marksNum) || marksNum < 0) {
        throw new Error('Validation failed: submission marks must be a finite non-negative number.');
      }
      if (
        payload.totalMarks !== undefined &&
        payload.totalMarks !== null &&
        payload.totalMarks !== ''
      ) {
        const totNum = Number(payload.totalMarks);
        if (Number.isFinite(totNum) && totNum > 0 && marksNum > totNum) {
          throw new Error(
            `Validation failed: submission marks (${marksNum}) cannot exceed totalMarks (${totNum}).`
          );
        }
      }
    }
  }
}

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
  if (record instanceof Date) {
    return record.toISOString() as unknown as T;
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
      } else if (val instanceof Date) {
        out[key] = val.toISOString();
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

const RESTRICTED_PARENT_STUDENT_WRITE_RESOURCES = new Set([
  'users',
  'classes',
  'teacherClasses',
  'feeRecords',
  'expenses',
  'attendance',
  'examResults',
  'announcements',
  'news',
  'homework',
  'parentNotifications',
  'admissions',
  'contactInquiries',
  'inventory',
  'dailyClosings',
  'activityLogs',
]);

const RESTRICTED_TEACHER_WRITE_RESOURCES = new Set([
  'feeRecords',
  'expenses',
  'dailyClosings',
  'inventory',
  'users',
  'classes',
  'teacherClasses',
  'admissions',
  'announcements',
  'news',
]);

function getActiveAuthUser(): Partial<User> | null {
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

function resolveTeacherAssignedClassIds(
  teacher: Partial<User>,
  tenantId: string = getActiveTenantId()
): Set<string> {
  const assigned = new Set<string>();
  const teacherIds = new Set(
    [teacher.id, teacher.schoolId].filter((v): v is string => typeof v === 'string' && v.trim() !== '')
  );

  const teacherClasses = reactiveStore
    .getCollection<any>('teacherClasses', tenantId)
    .filter((tc) => assertTenantIsolation(tc?.tenantId, tenantId));
  for (const tc of teacherClasses) {
    const rawTId = typeof tc?.teacherId === 'object' ? tc.teacherId?.teacherId : tc?.teacherId;
    const rawCId = typeof tc?.classId === 'object' ? tc.classId?.classId : tc?.classId;
    if (typeof rawTId === 'string' && teacherIds.has(rawTId) && typeof rawCId === 'string' && rawCId) {
      assigned.add(rawCId);
    }
  }

  const classes = reactiveStore
    .getCollection<Class>('classes', tenantId)
    .filter((c) => assertTenantIsolation(c?.tenantId, tenantId));
  for (const cls of classes) {
    if (cls.teacherId && teacherIds.has(cls.teacherId)) {
      assigned.add(cls.id);
    }
  }

  if (typeof teacher.classId === 'string' && teacher.classId.trim()) {
    assigned.add(teacher.classId.trim());
  }

  const users = reactiveStore
    .getCollection<User>('users', tenantId)
    .filter((u) => assertTenantIsolation(u?.tenantId, tenantId));
  const storedTeacher = users.find((u) => teacherIds.has(u.id) || (u.schoolId && teacherIds.has(u.schoolId)));
  if (storedTeacher?.classId?.trim()) {
    assigned.add(storedTeacher.classId.trim());
  }

  return assigned;
}

interface WriteRoleContext {
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  payload?: Record<string, any>;
  resourceId?: string;
}

const TEACHER_ATTENDANCE_MARKER = '__TEACHER_ATTENDANCE__';

function isTeacherAttendancePayload(
  record?: { id?: string; classId?: string } | null
): boolean {
  if (!record) return false;
  if (record.classId === TEACHER_ATTENDANCE_MARKER) return true;
  if (typeof record.id === 'string' && record.id.includes(TEACHER_ATTENDANCE_MARKER)) {
    return true;
  }
  return false;
}

function assertWriteRoleAllowed(resource: string, context?: WriteRoleContext): void {
  const normalized = normalizeResource(resource);
  const activeUser = getActiveAuthUser();
  if (!activeUser) {
    if (
      context?.method === 'POST' &&
      PUBLIC_UNAUTH_POST_RESOURCES.has(normalized)
    ) {
      return;
    }
    if (isHeadlessTestMode()) {
      return;
    }
    throw new Error(`Authentication required: sign in before modifying ${normalized}.`);
  }
  if (!activeUser.role || !KNOWN_WRITE_ROLES.has(activeUser.role)) {
    throw new Error(
      `Access denied: unrecognized role "${String(activeUser.role || 'none')}" cannot mutate ${normalized}.`
    );
  }
  if (activeUser.isArchived || activeUser.status === 'inactive') {
    throw new Error('Access denied: active user account is inactive or archived.');
  }

  const activeTenantId = getActiveTenantId();

  if (normalized === 'attendance') {
    const targetAttId = String(context?.resourceId || context?.payload?.id || '');
    const existingAtt = targetAttId
      ? reactiveStore
          .getCollection<AttendanceRecord>('attendance', activeTenantId)
          .find((a) => a.id === targetAttId && assertTenantIsolation(a.tenantId, activeTenantId))
      : undefined;
    const isTeacherAttTarget =
      isTeacherAttendancePayload(context?.payload) ||
      isTeacherAttendancePayload({ id: targetAttId }) ||
      isTeacherAttendancePayload(existingAtt);

    if (isTeacherAttTarget) {
      if (
        activeUser.role !== 'principal' &&
        activeUser.role !== 'accountant' &&
        activeUser.role !== 'vice_principal'
      ) {
        throw new Error(
          'Access denied: only principal, vice_principal, and accountant accounts can manage teacher attendance.'
        );
      }
      return;
    }

    if (context?.method === 'DELETE') {
      if (!['superadmin', 'admin', 'principal'].includes(String(activeUser.role))) {
        throw new Error(
          'Access denied: Only SuperAdmin, Admin, or Principal can delete attendance records.'
        );
      }
    }
  }

  if (activeUser.role === 'vice_principal') {
    const vpNotifType = context?.payload?.type;
    const isAllowedVpNotification =
      normalized === 'parentNotifications' &&
      context?.method === 'POST' &&
      (vpNotifType === 'fee' ||
        vpNotifType === 'absent' ||
        vpNotifType === 'attendance' ||
        vpNotifType === 'general');
    const isAllowedVpResource =
      normalized === 'attendance' ||
      normalized === 'feeRecords' ||
      normalized === 'activityLogs' ||
      isAllowedVpNotification;
    if (!isAllowedVpResource) {
      throw new Error(`Access denied: vice_principal accounts cannot mutate ${normalized}.`);
    }
  }

  if (activeUser.role === 'accountant') {
    const isAllowedAccountantFeeNotification =
      normalized === 'parentNotifications' &&
      context?.method === 'POST' &&
      context.payload?.type === 'fee';
    const isAllowedAccountantResource =
      normalized === 'feeRecords' ||
      normalized === 'expenses' ||
      normalized === 'dailyClosings' ||
      normalized === 'activityLogs' ||
      isAllowedAccountantFeeNotification ||
      /^(erp|vendor|payroll|journal|ledger|closing|fee|expense)/i.test(normalized);
    if (!isAllowedAccountantResource) {
      throw new Error(`Access denied: accountant accounts cannot mutate ${normalized}.`);
    }
  }

  if (activeUser.role === 'parent' || activeUser.role === 'student') {
    if (
      activeUser.role === 'parent' &&
      normalized === 'parentNotifications' &&
      context?.method === 'PATCH'
    ) {
      const allowedStudentIds = Array.isArray(activeUser.studentIds) ? activeUser.studentIds : [];
      const payloadKeys =
        context.payload && typeof context.payload === 'object' ? Object.keys(context.payload) : [];
      const allowedReadFields = new Set(['isRead', 'readAt', 'updatedAt']);
      const onlyMutatesReadState =
        payloadKeys.length > 0 && payloadKeys.every((k) => allowedReadFields.has(k));
      if (!onlyMutatesReadState) {
        throw new Error(
          'Access denied: parent accounts can only update read state on parentNotifications.'
        );
      }
      const targetId = String(context.resourceId || context.payload?.id || '');
      const existingNotif = reactiveStore
        .getCollection<ParentNotification>('parentNotifications', activeTenantId)
        .find((n) => n.id === targetId && assertTenantIsolation(n.tenantId, activeTenantId));
      if (!existingNotif || !allowedStudentIds.includes(existingNotif.studentId)) {
        throw new Error('Access denied: Notification does not belong to your linked students.');
      }
      return;
    }

    if (activeUser.role === 'parent' && normalized === 'submissions' && context?.method) {
      const allowedStudentIds = Array.isArray(activeUser.studentIds) ? activeUser.studentIds : [];
      const targetId = String(context.resourceId || context.payload?.id || '');

      if (context.method === 'POST') {
        const studentId = context.payload?.studentId;
        if (
          targetId.startsWith('chk-') &&
          typeof studentId === 'string' &&
          allowedStudentIds.includes(studentId)
        ) {
          return;
        }
      } else if (context.method === 'PATCH' || context.method === 'PUT' || context.method === 'DELETE') {
        const existingSub = reactiveStore
          .getCollection<Submission>('submissions', activeTenantId)
          .find((s) => s.id === targetId && assertTenantIsolation(s.tenantId, activeTenantId));
        const nextStudentId = context.payload?.studentId;
        if (
          targetId.startsWith('chk-') &&
          existingSub &&
          allowedStudentIds.includes(existingSub.studentId) &&
          (nextStudentId === undefined || allowedStudentIds.includes(String(nextStudentId)))
        ) {
          return;
        }
      }
    }

    throw new Error(`Access denied: ${activeUser.role} accounts cannot mutate ${normalized}.`);
  }

  if (activeUser.role === 'teacher') {
    if (RESTRICTED_TEACHER_WRITE_RESOURCES.has(normalized)) {
      throw new Error(`Access denied: teacher accounts cannot mutate ${normalized}.`);
    }

    if (normalized === 'examResults' && context?.method) {
      if (context.method === 'DELETE') {
        throw new Error('Access denied: teachers cannot delete exam results.');
      }
      const assignedClassIds = resolveTeacherAssignedClassIds(activeUser, activeTenantId);
      if (context.method === 'POST') {
        const classId = context.payload?.classId;
        if (typeof classId !== 'string' || !assignedClassIds.has(classId)) {
          throw new Error('Access denied: teachers can only enter exam results for assigned classes.');
        }
      } else {
        const targetId = String(context.resourceId || context.payload?.id || '');
        const existingResult = reactiveStore
          .getCollection<ExamResult>('examResults', activeTenantId)
          .find((r) => r.id === targetId && assertTenantIsolation(r.tenantId, activeTenantId));
        if (existingResult && !assignedClassIds.has(existingResult.classId)) {
          throw new Error('Access denied: teachers can only update exam results for assigned classes.');
        }
        if (
          context.payload?.classId !== undefined &&
          !assignedClassIds.has(String(context.payload.classId))
        ) {
          throw new Error('Access denied: teachers cannot move exam results to an unassigned class.');
        }
      }
    }

    if (normalized === 'homework' && context?.method) {
      const assignedClassIds = resolveTeacherAssignedClassIds(activeUser, activeTenantId);
      const matchesTeacherOwner = (ownerId: unknown): boolean =>
        typeof ownerId === 'string' &&
        (ownerId === activeUser.id || (Boolean(activeUser.schoolId) && ownerId === activeUser.schoolId));

      if (context.method === 'POST') {
        const classId = context.payload?.classId;
        if (typeof classId !== 'string' || !assignedClassIds.has(classId)) {
          throw new Error('Access denied: Teachers can only create homework for assigned classes.');
        }
        if (context.payload?.createdBy !== undefined && !matchesTeacherOwner(context.payload.createdBy)) {
          throw new Error('Access denied: Homework createdBy must match your teacher account.');
        }
        if (context.payload?.teacherId !== undefined && !matchesTeacherOwner(context.payload.teacherId)) {
          throw new Error('Access denied: Homework teacherId must match your teacher account.');
        }
        if (context.payload?.approvalStatus === 'approved' || context.payload?.publishedToParents === true) {
          throw new Error('Access denied: Teachers cannot self-approve or publish homework directly.');
        }
      } else {
        const targetId = String(context.resourceId || context.payload?.id || '');
        const existingHw = reactiveStore
          .getCollection<Homework & { teacherId?: string }>('homework', activeTenantId)
          .find((h) => h.id === targetId && assertTenantIsolation(h.tenantId, activeTenantId));
        if (existingHw) {
          if (!assignedClassIds.has(existingHw.classId)) {
            throw new Error('Access denied: Teachers can only modify homework for assigned classes.');
          }
          if (
            context.payload?.classId !== undefined &&
            !assignedClassIds.has(String(context.payload.classId))
          ) {
            throw new Error('Access denied: Teachers cannot move homework to an unassigned class.');
          }
          if (!matchesTeacherOwner(existingHw.createdBy) && !matchesTeacherOwner(existingHw.teacherId)) {
            throw new Error('Access denied: Teachers can only modify homework they created.');
          }
          if (existingHw.approvalStatus === 'approved') {
            throw new Error('Access denied: Approved homework cannot be modified or deleted by a teacher.');
          }
          if (
            context.method !== 'DELETE' &&
            (context.payload?.approvalStatus === 'approved' || context.payload?.publishedToParents === true)
          ) {
            throw new Error('Access denied: Teachers cannot self-approve or publish homework directly.');
          }
        }
      }
    }

    if (normalized === 'attendance' && context?.method) {
      const assignedClassIds = resolveTeacherAssignedClassIds(activeUser, activeTenantId);
      if (context.method === 'POST') {
        const classId = context.payload?.classId;
        if (typeof classId !== 'string' || !assignedClassIds.has(classId)) {
          throw new Error('Access denied: Teachers can only mark attendance for assigned classes.');
        }
      } else {
        const targetId = String(context.resourceId || context.payload?.id || '');
        const existingAtt = reactiveStore
          .getCollection<AttendanceRecord>('attendance', activeTenantId)
          .find((a) => a.id === targetId && assertTenantIsolation(a.tenantId, activeTenantId));
        if (existingAtt) {
          if (existingAtt.isLocked !== false) {
            const canUnlock = hasUserPermission(activeUser as User, 'attendance.unlock');
            if (!(context.method !== 'DELETE' && context.payload?.isLocked === false && canUnlock)) {
              throw new Error('Attendance has already been submitted and locked. It cannot be edited.');
            }
          }
          if (!assignedClassIds.has(existingAtt.classId)) {
            throw new Error('Access denied: Teachers can only update attendance for assigned classes.');
          }
          if (
            context.payload?.classId !== undefined &&
            !assignedClassIds.has(String(context.payload.classId))
          ) {
            throw new Error('Access denied: Teachers cannot move attendance to an unassigned class.');
          }
        }
      }
    }
  }

  if (activeUser.role === 'principal' && (normalized === 'expenses' || normalized === 'dailyClosings')) {
    const hasFinanceRights =
      hasUserPermission(activeUser as User, 'fees.collect') ||
      hasUserPermission(activeUser as User, 'salary.disburse') ||
      hasUserPermission(activeUser as User, 'fees.waive');
    if (!hasFinanceRights) {
      throw new Error(
        `Access denied: principal accounts require finance permissions to mutate ${normalized}.`
      );
    }
  }
}

function assertParentStudentAccess(studentId: string): void {
  const activeUser = getActiveAuthUser();
  if (activeUser?.role !== 'parent') return;
  const allowedIds = Array.isArray(activeUser.studentIds) ? activeUser.studentIds : [];
  if (!studentId || !allowedIds.includes(studentId)) {
    throw new Error('Access denied: Student is not linked to your parent account.');
  }
}

function mirrorLocalApiIfEnabled(endpoint: string, options?: RequestInit): void {
  if (import.meta.env.VITE_ENABLE_LOCAL_API !== 'true') return;
  try {
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('auth_token') : null;
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    const cleanEndpoint = endpoint.replace(/^\/api\//, '').replace(/^\//, '');
    fetch(`${API_BASE}${endpoint.startsWith('/api') ? endpoint : `/api/${cleanEndpoint}`}`, {
      ...options,
      headers: { ...headers, ...(options?.headers || {}) },
    }).catch(() => {/* ignore background offline error */});
  } catch {
    /* ignore */
  }
}

function scopeCollectionForActor(
  rawResource: string,
  collection: any[],
  tenantId: string
): any[] {
  const activeUser = getActiveAuthUser();
  if (!activeUser) return collection;

  const role = activeUser.role;
  if (!role || !KNOWN_WRITE_ROLES.has(role)) {
    return [];
  }

  if (
    role === 'superadmin' ||
    role === 'admin' ||
    role === 'principal' ||
    role === 'vice_principal' ||
    role === 'accountant'
  ) {
    return collection;
  }

  const normalized = normalizeResource(rawResource);

  if (role === 'parent' || role === 'student') {
    const allowedStudentIds = new Set<string>(
      role === 'student'
        ? activeUser.id
          ? [activeUser.id]
          : []
        : Array.isArray(activeUser.studentIds)
          ? activeUser.studentIds.filter((sid): sid is string => typeof sid === 'string' && sid.length > 0)
          : []
    );

    if (
      normalized === 'expenses' ||
      normalized === 'dailyClosings' ||
      normalized === 'activityLogs' ||
      normalized === 'admissions' ||
      normalized === 'contactInquiries' ||
      normalized === 'inventory'
    ) {
      return [];
    }

    if (
      normalized === 'feeRecords' ||
      normalized === 'examResults' ||
      normalized === 'submissions' ||
      normalized === 'parentNotifications'
    ) {
      return collection.filter((item) => item && allowedStudentIds.has(item.studentId));
    }

    if (normalized === 'users') {
      return collection.filter(
        (u) =>
          u &&
          (u.id === activeUser.id ||
            allowedStudentIds.has(u.id) ||
            u.role === 'teacher' ||
            u.role === 'principal' ||
            u.role === 'vice_principal')
      );
    }

    if (normalized === 'attendance') {
      return collection
        .map((att) => {
          if (!att || !Array.isArray(att.records)) return null;
          const ownRecords = att.records.filter((r: any) => r && allowedStudentIds.has(r.studentId));
          if (ownRecords.length === 0) return null;
          return { ...att, records: ownRecords };
        })
        .filter(Boolean);
    }

    if (normalized === 'homework') {
      const users = reactiveStore
        .getCollection<User>('users', tenantId)
        .filter((u) => assertTenantIsolation(u?.tenantId, tenantId));
      const allowedClassIds = new Set<string>();
      for (const u of users) {
        if (allowedStudentIds.has(u.id) && u.classId) {
          allowedClassIds.add(u.classId);
        }
      }
      if (allowedClassIds.size === 0) return [];
      return collection.filter((hw) => hw && allowedClassIds.has(hw.classId));
    }

    return collection;
  }

  if (role === 'teacher') {
    if (
      normalized === 'feeRecords' ||
      normalized === 'expenses' ||
      normalized === 'dailyClosings' ||
      normalized === 'admissions' ||
      normalized === 'contactInquiries'
    ) {
      return [];
    }

    const assignedClassIds = resolveTeacherAssignedClassIds(activeUser, tenantId);
    if (normalized === 'attendance' || normalized === 'homework' || normalized === 'examResults') {
      if (assignedClassIds.size === 0) return [];
      return collection.filter((item) => item && assignedClassIds.has(item.classId));
    }

    if (normalized === 'submissions') {
      if (assignedClassIds.size === 0) return [];
      const users = reactiveStore
        .getCollection<User>('users', tenantId)
        .filter((u) => assertTenantIsolation(u?.tenantId, tenantId));
      const classStudentIds = new Set(
        users
          .filter((u) => u.role === 'student' && u.classId && assignedClassIds.has(u.classId))
          .map((u) => u.id)
      );
      const classHwIds = new Set(
        reactiveStore
          .getCollection<Homework>('homework', tenantId)
          .filter((h) => assertTenantIsolation(h?.tenantId, tenantId) && assignedClassIds.has(h.classId))
          .map((h) => h.id)
      );
      return collection.filter(
        (s) => s && (classStudentIds.has(s.studentId) || classHwIds.has(s.homeworkId))
      );
    }

    if (normalized === 'users') {
      const assignedStudentIds = new Set<string>();
      for (const u of collection) {
        if (u && u.role === 'student' && u.classId && assignedClassIds.has(u.classId)) {
          assignedStudentIds.add(u.id);
        }
      }
      return collection.filter((u) => {
        if (!u) return false;
        if (u.id === activeUser.id) return true;
        if (
          u.role === 'teacher' ||
          u.role === 'principal' ||
          u.role === 'vice_principal' ||
          u.role === 'accountant' ||
          u.role === 'admin'
        ) {
          return true;
        }
        if (u.role === 'student') {
          return Boolean(u.classId && assignedClassIds.has(u.classId));
        }
        if (u.role === 'parent') {
          return Array.isArray(u.studentIds) && u.studentIds.some((sid: string) => assignedStudentIds.has(sid));
        }
        return false;
      });
    }

    return collection;
  }

  return collection;
}

export function executeLocalWrite<T>(
  rawResource: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  payload?: Record<string, any>,
  resourceId?: string
): T {
  const resource = normalizeResource(rawResource);
  const activeTenantId = getActiveTenantId();
  assertWriteRoleAllowed(resource, { method, payload, resourceId });
  validateDomainWritePayload(resource, method, payload);

  if (import.meta.env.VITE_ENABLE_LOCAL_API === 'true') {
    const ep = resourceId ? `/${resource}/${resourceId}` : `/${resource}`;
    mirrorLocalApiIfEnabled(ep, {
      method,
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });
  }

  if (method === 'POST') {
    const sanitizedItem = sanitizeRecordFields(payload || {});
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
    const updateData = sanitizeRecordFields(payload || {});
    const targetId = resourceId || updateData.id;
    if (!targetId) {
      throw new Error(`Target record ID is required to update ${resource}.`);
    }
    if (
      updateData.tenantId !== undefined &&
      activeTenantId !== SUPERADMIN_TENANT_ID &&
      normalizeTenantId(updateData.tenantId) !== activeTenantId
    ) {
      throw new Error('Cross-tenant tenantId mutation denied.');
    }
    const existingItem = reactiveStore
      .getCollection<any>(resource, activeTenantId)
      .find((i) => i.id === targetId);
    if (activeTenantId !== SUPERADMIN_TENANT_ID) {
      if (!existingItem) {
        throw new Error(`Record "${targetId}" not found in active campus.`);
      }
      if (!assertTenantIsolation(existingItem.tenantId, activeTenantId)) {
        throw new Error('Cross-tenant mutation denied.');
      }
    }
    const targetPayload = { ...updateData, id: targetId };
    const updated = reactiveStore.mutate(resource, 'UPDATE', targetPayload);
    return updated as T;
  }

  // DELETE
  if (!resourceId) {
    throw new Error(`Target record ID is required to delete from ${resource}.`);
  }
  const existingItem = reactiveStore
    .getCollection<any>(resource, activeTenantId)
    .find((i) => i.id === resourceId);
  if (activeTenantId !== SUPERADMIN_TENANT_ID) {
    if (!existingItem) {
      throw new Error(`Record "${resourceId}" not found in active campus.`);
    }
    if (!assertTenantIsolation(existingItem.tenantId, activeTenantId)) {
      throw new Error('Cross-tenant deletion denied.');
    }
  }
  reactiveStore.mutate(resource, 'DELETE', { id: resourceId });
  return {} as T;
}

// Generic Local-First API Fetcher with In-Memory Reactive Cache & Remote Mirroring
export async function fetchAPI<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const method = (options?.method || 'GET').toUpperCase();
  const cleanEndpoint = endpoint.split('?')[0].replace(/^\/api\//, '').replace(/^\//, '');
  const resource = cleanEndpoint.split('/')[0];
  const resourceId = cleanEndpoint.split('/')[1];
  const activeTenantId = getActiveTenantId();

  if (method === 'GET') {
    mirrorLocalApiIfEnabled(endpoint, options);
    const tenantCollection = reactiveStore
      .getCollection<any>(resource, activeTenantId)
      .filter((item) => assertTenantIsolation(item?.tenantId, activeTenantId));
    const collection = scopeCollectionForActor(resource, tenantCollection, activeTenantId);
    if (resourceId) {
      const item = collection.find((i) => i.id === resourceId);
      return item as T;
    }
    return collection as unknown as T;
  }

  if (method === 'POST') {
    const rawItem = parseRequestBody(options?.body);
    return executeLocalWrite<T>(resource, 'POST', rawItem, resourceId);
  }

  if (method === 'PATCH' || method === 'PUT') {
    const rawUpdate = parseRequestBody(options?.body);
    return executeLocalWrite<T>(resource, method as 'PATCH' | 'PUT', rawUpdate, resourceId);
  }

  if (method === 'DELETE') {
    return executeLocalWrite<T>(resource, 'DELETE', undefined, resourceId);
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

// Security Helper: Strip password, plaintext pin, parent access password, and salted credential hashes before returning user objects to UI
export const sanitizeUser = (user: User): User => {
  const existingFlags = user as StoredUserWithParentHash & {
    hasPassword?: boolean;
    hasPin?: boolean;
    hasParentPin?: boolean;
  };
  const sanitized: User = {
    ...user,
    hasPassword: Boolean(user.password || user.passwordHash || existingFlags.hasPassword),
    hasPin: Boolean(user.pin || user.pinHash || existingFlags.hasPin),
    hasParentPin: Boolean(
      user.parentAccessPassword ||
        existingFlags.parentAccessPasswordHash ||
        existingFlags.hasParentPin
    ),
  };
  const mutable = sanitized as Partial<StoredUserWithParentHash>;
  delete mutable.password;
  delete mutable.passwordHash;
  delete mutable.pin;
  delete mutable.pinHash;
  delete mutable.parentAccessPassword;
  delete mutable.parentAccessPasswordHash;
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
  vice_principal: 'VP',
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
  assertWriteRoleAllowed('users');
  const activeActor = getActiveAuthUser();
  if (activeActor && !hasUserPermission(activeActor as User, 'users.create')) {
    throw new Error('Permission denied: missing "users.create" capability.');
  }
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
    const rolePrefix = ROLE_PREFIX_MAP[payload.role] || 'USR';
    const atomicSchoolId = await allocateAtomicCampusIdentifier({
      tenantId: targetTenantId,
      kind: `school_id_${payload.role}`,
      prefix: rolePrefix,
      pad: 3,
    });
    const atomicUpper = atomicSchoolId?.toUpperCase();
    const atomicCollides =
      !atomicUpper ||
      usedIds.has(atomicUpper) ||
      Boolean(payload.regNo && atomicUpper === payload.regNo.toUpperCase());
    payload.schoolId = !atomicCollides && atomicSchoolId
      ? atomicSchoolId
      : resolveNextUniqueSchoolId(payload.role, existingUsers, payload.regNo);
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
  } else if (payload.passwordHash && payload.password !== undefined) {
    payload.password = '';
  }
  const rawPin = payload.pin ? String(payload.pin).trim() : '';
  const rawParentPass = payload.parentAccessPassword
    ? String(payload.parentAccessPassword).trim()
    : '';
  if (rawPin !== '' && !payload.pinHash) {
    payload.pinHash = await hashCredentialSecret(rawPin);
    payload.pin = '';
  } else if (payload.pinHash && payload.pin !== undefined) {
    payload.pin = '';
  }
  if (payload.passwordHash) {
    payload.hasPassword = true;
  }
  if (payload.pinHash) {
    payload.hasPin = true;
  }
  if (rawParentPass) {
    (payload as StoredUserWithParentHash).parentAccessPasswordHash =
      await hashCredentialSecret(rawParentPass);
    payload.hasParentPin = true;
  }

  const saved = executeLocalWrite<User>('users', 'POST', payload);
  const result = sanitizeUser(saved);
  if (rawPin) {
    result.pin = rawPin;
  }
  if (rawParentPass) {
    result.parentAccessPassword = rawParentPass;
  }
  return result;
};

const SELF_SERVICE_ALLOWED_KEYS = new Set<string>([
  'name',
  'phone',
  'whatsappPhone',
  'address',
  'email',
  'profilePic',
  'password',
  'pin',
]);

const SELF_SERVICE_FORBIDDEN_KEYS = new Set<string>([
  'role',
  'permissions',
  'tenantId',
  'status',
  'isArchived',
  'studentIds',
  'schoolId',
  'regNo',
  'classId',
  'monthlySalary',
  'monthlyFee',
  'discountType',
  'sessionRevokedBefore',
  'passwordHash',
  'pinHash',
  'parentAccessPassword',
  'parentAccessPasswordHash',
]);

export interface SelfServiceProfileUpdate {
  name?: string;
  phone?: string;
  whatsappPhone?: string;
  address?: string;
  email?: string;
  profilePic?: string;
  password?: string;
  currentPassword?: string;
  newPassword?: string;
  pin?: string;
}

/**
 * Self-service profile & password update strictly scoped to the currently authenticated user.
 * Allows teacher, accountant, vice_principal, parent, and student accounts to update their own
 * contact details, photo, or password without hitting admin-only `users` write RBAC blocks.
 */
export const updateOwnProfile = async (
  userId: string,
  updates: SelfServiceProfileUpdate
): Promise<User> => {
  const activeUser = getActiveAuthenticatedUser();
  if (!activeUser) {
    throw new Error('Authentication required: no valid active session found.');
  }
  if (activeUser.id !== userId) {
    throw new Error('Permission denied: users may only update their own profile.');
  }

  for (const key of Object.keys(updates as Record<string, unknown>)) {
    if (SELF_SERVICE_FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Permission denied: cannot modify privileged field "${key}" via self-service.`);
    }
  }

  const isSuper = activeUser.role === 'superadmin';
  const targetTenantId = isSuper
    ? SUPERADMIN_TENANT_ID
    : normalizeTenantId(activeUser.tenantId || getActiveTenantId());
  const usersInBucket = reactiveStore.getCollection<StoredUserWithParentHash>('users', targetTenantId);
  const existing = usersInBucket.find((u) => u.id === userId);
  if (!existing && !isSuper) {
    throw new Error(`User "${userId}" not found in active campus.`);
  }
  if (existing && !isSuper && !assertTenantIsolation(existing.tenantId, targetTenantId)) {
    throw new Error('Cross-tenant profile update denied.');
  }

  const patch: Partial<StoredUserWithParentHash> = {};
  const pkPhoneRe = /^(\+923|923|03)\d{9}$/;
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const otherActiveUsers = usersInBucket.filter(
    (u) =>
      u.id !== userId &&
      !u.isArchived &&
      (u.status || '').toLowerCase() !== 'inactive' &&
      (isSuper || assertTenantIsolation(u.tenantId, targetTenantId))
  );

  if (updates.name !== undefined) {
    const trimmedName = sanitizeText(String(updates.name)).trim();
    if (!trimmedName) {
      throw new Error('Name cannot be empty.');
    }
    const isNameChanged = Boolean(
      existing &&
        trimmedName.toLowerCase() !== String(existing.name || '').trim().toLowerCase()
    );
    const canSelfRename = activeUser.role === 'admin' || activeUser.role === 'superadmin';
    if (isNameChanged && !canSelfRename) {
      throw new Error(
        'Permission denied: official name cannot be changed via self-service. Please request an Admin or Principal to update your name.'
      );
    }
    patch.name = trimmedName;
  }
  if (updates.phone !== undefined) {
    const rawPhone = String(updates.phone).trim();
    if (rawPhone !== '') {
      const compactPhone = rawPhone.replace(/[\s\-()]+/g, '');
      if (!pkPhoneRe.test(compactPhone)) {
        throw new Error(
          `Invalid Pakistani phone number "${rawPhone}". Use 03XXXXXXXXX or +923XXXXXXXXX.`
        );
      }
      const formatted = formatPkPhone(compactPhone);
      const duplicate = otherActiveUsers.find(
        (u) =>
          (u.phone && formatPkPhone(u.phone) === formatted) ||
          (u.whatsappPhone && formatPkPhone(u.whatsappPhone) === formatted)
      );
      if (duplicate) {
        throw new Error(`Phone number "${formatted}" is already registered to another active user.`);
      }
      patch.phone = formatted;
    } else {
      patch.phone = '';
    }
  }
  if (updates.whatsappPhone !== undefined) {
    const rawWa = String(updates.whatsappPhone).trim();
    if (rawWa !== '') {
      const compactWa = rawWa.replace(/[\s\-()]+/g, '');
      if (!pkPhoneRe.test(compactWa)) {
        throw new Error(
          `Invalid Pakistani WhatsApp number "${rawWa}". Use 03XXXXXXXXX or +923XXXXXXXXX.`
        );
      }
      const formattedWa = formatPkPhone(compactWa);
      const duplicateWa = otherActiveUsers.find(
        (u) =>
          (u.phone && formatPkPhone(u.phone) === formattedWa) ||
          (u.whatsappPhone && formatPkPhone(u.whatsappPhone) === formattedWa)
      );
      if (duplicateWa) {
        throw new Error(`WhatsApp number "${formattedWa}" is already registered to another active user.`);
      }
      patch.whatsappPhone = formattedWa;
    } else {
      patch.whatsappPhone = '';
    }
  }
  if (updates.address !== undefined) {
    patch.address = sanitizeText(String(updates.address));
  }
  if (updates.email !== undefined) {
    const rawEmail = sanitizeText(String(updates.email)).trim().toLowerCase();
    if (rawEmail !== '') {
      if (!emailRe.test(rawEmail)) {
        throw new Error(`Invalid email address "${rawEmail}".`);
      }
      const duplicateEmail = otherActiveUsers.find(
        (u) => u.email && String(u.email).trim().toLowerCase() === rawEmail
      );
      if (duplicateEmail) {
        throw new Error(`Email address "${rawEmail}" is already registered to another active user.`);
      }
    }
    patch.email = rawEmail;
  }
  if (updates.profilePic !== undefined) {
    patch.profilePic = sanitizeUrl(String(updates.profilePic));
  }

  const nextPasswordRaw =
    updates.newPassword !== undefined && String(updates.newPassword).trim() !== ''
      ? String(updates.newPassword).trim()
      : updates.password !== undefined && String(updates.password).trim() !== ''
        ? String(updates.password).trim()
        : '';

  if (nextPasswordRaw) {
    const isForcedFirstChange = Boolean(
      existing?.mustChangePassword || activeUser.mustChangePassword
    );
    const hasStoredSecret = Boolean(
      existing?.passwordHash ||
        existing?.pinHash ||
        (existing?.password && String(existing.password).trim() !== '') ||
        (existing?.pin && String(existing.pin).trim() !== '')
    );
    if (!isForcedFirstChange && existing && hasStoredSecret) {
      const currentRaw =
        updates.currentPassword !== undefined ? String(updates.currentPassword).trim() : '';
      if (!currentRaw) {
        throw new Error('Current password is required to change your password.');
      }
      const check = await verifyCredentialSecret(
        currentRaw,
        existing.passwordHash,
        existing.password
      );
      const pinCheck =
        !check.matched && (existing.pinHash || existing.pin)
          ? await verifyCredentialSecret(currentRaw, existing.pinHash, existing.pin)
          : { matched: false };
      if (!check.matched && !pinCheck.matched) {
        throw new Error('Current password is incorrect.');
      }
    }
    const strength = validatePasswordStrength(nextPasswordRaw, 'password');
    if (!strength.valid) {
      throw new Error(strength.reason || 'Password does not meet security requirements.');
    }
    patch.passwordHash = await hashCredentialSecret(nextPasswordRaw);
    patch.password = '';
    patch.hasPassword = true;
    patch.mustChangePassword = false;
    patch.passwordUpdatedAt = new Date().toISOString();
    patch.sessionRevokedBefore = Date.now();
  }

  if (updates.pin !== undefined && String(updates.pin).trim() !== '') {
    if (activeUser.role === 'admin' || activeUser.role === 'superadmin') {
      throw new Error('PIN authentication is disabled for admin and superadmin accounts.');
    }
    const pinStr = String(updates.pin).trim();
    const pinStrength = validatePasswordStrength(pinStr, 'pin');
    if (!pinStrength.valid) {
      throw new Error(pinStrength.reason || 'PIN does not meet security requirements.');
    }
    patch.pinHash = await hashCredentialSecret(pinStr);
    patch.pin = '';
    patch.hasPin = true;
  }

  const mutated = reactiveStore.mutate<Partial<StoredUserWithParentHash>>(
    'users',
    'UPDATE',
    {
      ...(existing ?? {}),
      ...patch,
      id: userId,
      tenantId: targetTenantId,
    } as Partial<StoredUserWithParentHash>,
    isSuper ? { superadminContext: true } : { targetTenantId }
  );
  return sanitizeUser({ ...(existing ?? activeUser), ...mutated } as User);
};

export const updateUser = async (id: string, data: Partial<User>) => {
  const activeUser = getActiveAuthUser();
  // Allow non-admin users to update strictly their own allowlisted profile/password fields.
  if (
    activeUser &&
    activeUser.id === id &&
    (activeUser.role === 'teacher' ||
      activeUser.role === 'accountant' ||
      activeUser.role === 'vice_principal' ||
      activeUser.role === 'parent' ||
      activeUser.role === 'student')
  ) {
    const updateKeys = Object.keys(data as Record<string, unknown>);
    const hasDisallowedKey = updateKeys.some((k) => !SELF_SERVICE_ALLOWED_KEYS.has(k));
    if (hasDisallowedKey) {
      const forbidden = updateKeys.filter((k) => !SELF_SERVICE_ALLOWED_KEYS.has(k));
      throw new Error(
        `Permission denied: cannot modify privileged field(s) [${forbidden.join(', ')}] on your own account.`
      );
    }
    return updateOwnProfile(id, data as SelfServiceProfileUpdate);
  }

  assertWriteRoleAllowed('users');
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
  if (!targetUser && activeTenantId !== SUPERADMIN_TENANT_ID) {
    throw new Error(`User "${id}" not found in active campus.`);
  }
  if (
    targetUser &&
    activeTenantId !== SUPERADMIN_TENANT_ID &&
    !assertTenantIsolation(targetUser.tenantId, activeTenantId)
  ) {
    throw new Error('Cross-tenant user update denied.');
  }

  const isSuperAdminContext =
    activeTenantId === SUPERADMIN_TENANT_ID || activeUser?.role === 'superadmin';
  const isTargetSuperAdmin =
    id === 'user-superadmin' ||
    targetUser?.schoolId === 'SUP001' ||
    targetUser?.role === 'superadmin';
  const isTargetRootAdmin =
    id === 'user-root-admin' ||
    targetUser?.schoolId === 'ADM001' ||
    targetUser?.role === 'admin';

  const isCredentialReset = Boolean(
    (data.password !== undefined && String(data.password).trim() !== '') ||
      (data.passwordHash !== undefined && String(data.passwordHash).trim() !== '') ||
      (data.pin !== undefined && String(data.pin).trim() !== '') ||
      (data.pinHash !== undefined && String(data.pinHash).trim() !== '') ||
      (data.parentAccessPassword !== undefined && String(data.parentAccessPassword).trim() !== '') ||
      data.sessionRevokedBefore !== undefined
  );
  const isArchiveOrDeactivate =
    data.isArchived === true || data.status === 'inactive';

  if (!isSuperAdminContext) {
    if (isTargetSuperAdmin) {
      if (
        (data.role !== undefined && data.role !== 'superadmin') ||
        isArchiveOrDeactivate ||
        isCredentialReset ||
        data.permissions !== undefined
      ) {
        throw new Error('Protected SuperAdmin account cannot be demoted, deactivated, archived, or reset.');
      }
    }
    if (isTargetRootAdmin) {
      const isSelfAdmin = Boolean(activeUser && activeUser.id === id && activeUser.role === 'admin');
      if (
        (data.role !== undefined && data.role !== 'admin') ||
        isArchiveOrDeactivate ||
        (!isSelfAdmin && (isCredentialReset || data.permissions !== undefined))
      ) {
        throw new Error('Protected Root Admin (ADM001) account cannot be demoted, deactivated, archived, or reset.');
      }
    }
  }

  if (activeUser && activeUser.id !== id) {
    if (isArchiveOrDeactivate && !hasUserPermission(activeUser as User, 'users.archive')) {
      throw new Error('Permission denied: missing "users.archive" capability.');
    }
    if (isCredentialReset && !hasUserPermission(activeUser as User, 'users.reset_credentials')) {
      throw new Error('Permission denied: missing "users.reset_credentials" capability.');
    }
    if (!isArchiveOrDeactivate && !isCredentialReset && data.permissions === undefined) {
      if (!hasUserPermission(activeUser as User, 'users.edit')) {
        throw new Error('Permission denied: missing "users.edit" capability.');
      }
    }
  }

  if (
    activeUser &&
    activeUser.role !== 'admin' &&
    activeUser.role !== 'superadmin' &&
    data.role !== undefined &&
    data.role !== targetUser?.role
  ) {
    throw new Error('Access denied: Only Admin or SuperAdmin can change user roles.');
  }

  if (data.permissions !== undefined && activeUser) {
    if (!hasUserPermission(activeUser, 'users.manage_permissions')) {
      throw new Error(
        `Permission denied: missing "users.manage_permissions" capability to modify permissions.`
      );
    }
    if (activeUser.role !== 'superadmin' && activeUser.id === id) {
      throw new Error('Permission denied: non-SuperAdmin users cannot modify their own permissions.');
    }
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
  const hasPlaintextPassword =
    sanitizedUpdate.password !== undefined && String(sanitizedUpdate.password).trim() !== '';
  const hasPasswordHash =
    sanitizedUpdate.passwordHash !== undefined && String(sanitizedUpdate.passwordHash).trim() !== '';
  if (hasPlaintextPassword && hasPasswordHash) {
    throw new Error('Conflicting credentials: pass either password or passwordHash, not both.');
  }
  if (hasPlaintextPassword) {
    sanitizedUpdate.passwordHash = await hashCredentialSecret(
      String(sanitizedUpdate.password).trim()
    );
    sanitizedUpdate.passwordUpdatedAt =
      sanitizedUpdate.passwordUpdatedAt || new Date().toISOString();
    sanitizedUpdate.password = '';
  } else if (hasPasswordHash) {
    sanitizedUpdate.password = '';
  } else if (
    sanitizedUpdate.password !== undefined &&
    String(sanitizedUpdate.password).trim() === ''
  ) {
    delete sanitizedUpdate.password;
  }

  const hasPlaintextPin =
    sanitizedUpdate.pin !== undefined && String(sanitizedUpdate.pin).trim() !== '';
  const hasPinHash =
    sanitizedUpdate.pinHash !== undefined && String(sanitizedUpdate.pinHash).trim() !== '';
  if (hasPlaintextPin && hasPinHash) {
    throw new Error('Conflicting credentials: pass either pin or pinHash, not both.');
  }
  if (hasPlaintextPin) {
    sanitizedUpdate.pinHash = await hashCredentialSecret(String(sanitizedUpdate.pin).trim());
    sanitizedUpdate.pin = '';
  } else if (hasPinHash) {
    sanitizedUpdate.pin = '';
  } else if (
    sanitizedUpdate.pin !== undefined &&
    String(sanitizedUpdate.pin).trim() === ''
  ) {
    delete sanitizedUpdate.pin;
  }

  if (
    sanitizedUpdate.passwordHash !== undefined &&
    String(sanitizedUpdate.passwordHash).trim() === ''
  ) {
    delete sanitizedUpdate.passwordHash;
  }
  if (
    sanitizedUpdate.pinHash !== undefined &&
    String(sanitizedUpdate.pinHash).trim() === ''
  ) {
    delete sanitizedUpdate.pinHash;
  }
  if (
    sanitizedUpdate.parentAccessPassword !== undefined &&
    String(sanitizedUpdate.parentAccessPassword).trim() === ''
  ) {
    delete sanitizedUpdate.parentAccessPassword;
  }

  if (sanitizedUpdate.passwordHash) {
    sanitizedUpdate.hasPassword = true;
  } else if (sanitizedUpdate.hasPassword === false) {
    delete sanitizedUpdate.hasPassword;
  }
  if (sanitizedUpdate.pinHash) {
    sanitizedUpdate.hasPin = true;
  } else if (sanitizedUpdate.hasPin === false) {
    delete sanitizedUpdate.hasPin;
  }
  if (
    sanitizedUpdate.parentAccessPassword !== undefined &&
    String(sanitizedUpdate.parentAccessPassword).trim() !== ''
  ) {
    (sanitizedUpdate as StoredUserWithParentHash).parentAccessPasswordHash =
      await hashCredentialSecret(String(sanitizedUpdate.parentAccessPassword).trim());
    sanitizedUpdate.hasParentPin = true;
  } else if (sanitizedUpdate.hasParentPin === false) {
    delete sanitizedUpdate.hasParentPin;
  }

  const updated = executeLocalWrite<User>('users', 'PATCH', sanitizedUpdate, id);
  return sanitizeUser(updated);
};

/**
 * Self-service password change scoped strictly to the currently authenticated user's own ID.
 * Allows non-admin roles (teacher, accountant, parent, etc.) to satisfy mandatory password
 * rotation gates without relaxing admin-only `updateUser` RBAC checks.
 */
export const changeOwnPassword = async (
  userId: string,
  newPassword: string,
  options?: { deferEvent?: boolean; currentPassword?: string }
): Promise<User> => {
  const activeUser = getActiveAuthenticatedUser();
  if (!activeUser) {
    throw new Error('Authentication required: no valid active session found.');
  }
  if (activeUser.id !== userId) {
    throw new Error('Permission denied: users may only change their own password.');
  }
  const strength = validatePasswordStrength(newPassword, 'password');
  if (!strength.valid) {
    throw new Error(strength.reason || 'Password does not meet security requirements.');
  }

  const trimmedNew = newPassword.trim();
  const isSuper = activeUser.role === 'superadmin';
  const targetTenantId = isSuper
    ? SUPERADMIN_TENANT_ID
    : normalizeTenantId(activeUser.tenantId || getActiveTenantId());
  const usersInBucket = reactiveStore.getCollection<User>('users', targetTenantId);
  const existing = usersInBucket.find((u) => u.id === userId);
  if (!existing && !isSuper) {
    throw new Error(`User "${userId}" not found in active campus.`);
  }
  if (existing && !isSuper && !assertTenantIsolation(existing.tenantId, targetTenantId)) {
    throw new Error('Cross-tenant password change denied.');
  }

  const isForcedFirstChange = Boolean(
    existing?.mustChangePassword || activeUser.mustChangePassword
  );
  const hasStoredSecret = Boolean(
    existing?.passwordHash ||
      existing?.pinHash ||
      (existing?.password && String(existing.password).trim() !== '') ||
      (existing?.pin && String(existing.pin).trim() !== '')
  );
  if (!isForcedFirstChange && existing && hasStoredSecret) {
    const currentRaw =
      options?.currentPassword !== undefined ? String(options.currentPassword).trim() : '';
    if (!currentRaw) {
      throw new Error('Current password is required to change your password.');
    }
    const check = await verifyCredentialSecret(
      currentRaw,
      existing.passwordHash,
      existing.password
    );
    const pinCheck =
      !check.matched && (existing.pinHash || existing.pin)
        ? await verifyCredentialSecret(currentRaw, existing.pinHash, existing.pin)
        : { matched: false };
    if (!check.matched && !pinCheck.matched) {
      throw new Error('Current password is incorrect.');
    }
  }

  const passwordHash = await hashCredentialSecret(trimmedNew);
  const nowMs = Date.now();
  const passwordUpdatedAt = new Date(nowMs).toISOString();
  const mutated = reactiveStore.mutate<Partial<User>>(
    'users',
    'UPDATE',
    {
      ...(existing ?? {}),
      id: userId,
      passwordHash,
      password: '',
      hasPassword: true,
      mustChangePassword: false,
      passwordUpdatedAt,
      sessionRevokedBefore: nowMs,
      tenantId: targetTenantId,
    } as Partial<User>,
    isSuper
      ? { superadminContext: true, silent: options?.deferEvent }
      : { targetTenantId, silent: options?.deferEvent }
  );
  return sanitizeUser({ ...(existing ?? activeUser), ...mutated } as User);
};

export const deleteUser = async (id: string) => {
  const activeActor = getActiveAuthUser();
  if (activeActor && !hasUserPermission(activeActor as User, 'users.archive')) {
    throw new Error('Permission denied: missing "users.archive" capability to delete users.');
  }
  const activeTenantId = getActiveTenantId();
  const targetUser = reactiveStore
    .getCollection<User>('users', activeTenantId)
    .find((u) => u.id === id);
  if (
    id === 'user-root-admin' ||
    id === 'user-superadmin' ||
    targetUser?.schoolId === 'ADM001' ||
    targetUser?.schoolId === 'SUP001' ||
    targetUser?.role === 'superadmin' ||
    targetUser?.role === 'admin'
  ) {
    throw new Error('Protected Root Admin / SuperAdmin account cannot be deleted.');
  }
  executeLocalWrite<void>('users', 'DELETE', undefined, id);
};

const isActiveStudentRecord = (s?: Partial<User> | null): boolean =>
  Boolean(
    s &&
      s.role === 'student' &&
      !isUserTombstoned(s) &&
      !s.isArchived &&
      s.status !== 'inactive' &&
      (!s.studentLifecycleStatus || s.studentLifecycleStatus === 'Active')
  );

/**
 * Resolves a Student record or Student token into the linked Parent Portal session.
 * Keeps student data attached via `studentIds` & `regNo` while always logging into `'parent'`.
 * Only merges active non-archived siblings sharing `householdId` or explicit `parent.studentIds`
 * (never merges unrelated students solely by shared phone number).
 */
export const resolveStudentToParentSession = (
  student: Partial<User> | undefined,
  allUsers: User[],
  fallbackSchoolId = '',
  fallbackName = 'Parent'
): User => {
  if (isUserTombstoned(student)) {
    throw new Error('Student account has been removed by Administrator.');
  }
  if (student?.isArchived) {
    throw new Error('Student account has been archived by Administrator.');
  }
  if (student?.status === 'inactive') {
    throw new Error('Student account has been deactivated by Administrator.');
  }
  if (student?.studentLifecycleStatus && student.studentLifecycleStatus !== 'Active') {
    throw new Error(
      `Student account lifecycle is "${student.studentLifecycleStatus}" and portal access is disabled.`
    );
  }
  const resolvedTenantId = normalizeTenantId(student?.tenantId || getActiveTenantId());
  const tenantUsers = allUsers.filter((u) => assertTenantIsolation(u.tenantId, resolvedTenantId));

  const studentHousehold = student?.householdId?.trim() || '';

  const activeSiblings = tenantUsers.filter((u) => {
    if (!isActiveStudentRecord(u)) return false;
    if (student?.id && u.id === student.id) return true;
    if (studentHousehold && u.householdId?.trim() === studentHousehold) return true;
    return false;
  });

  const activeTenantStudentIds = new Set(
    tenantUsers.filter(isActiveStudentRecord).map((s) => s.id)
  );
  const knownStudentIds = new Set(
    tenantUsers.filter((u) => u.role === 'student').map((s) => s.id)
  );

  const filterActiveChildIds = (ids: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      const isValid =
        (Boolean(student?.id) && id === student?.id) ||
        activeTenantStudentIds.has(id) ||
        (!knownStudentIds.has(id) && tenantUsers.length === 0);
      if (isValid) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };

  const linkedParents = student?.id
    ? tenantUsers.filter(
        (u) =>
          u.role === 'parent' &&
          Array.isArray(u.studentIds) &&
          u.studentIds.includes(student.id!)
      )
    : [];
  const activeLinkedParent = linkedParents.find(
    (p) => !isUserTombstoned(p) && !p.isArchived && p.status !== 'inactive'
  );
  if (linkedParents.length > 0 && !activeLinkedParent) {
    throw new Error('Parent account has been deactivated by Administrator.');
  }
  if (activeLinkedParent && student?.id) {
    const mergedStudentIds = filterActiveChildIds([
      ...(activeLinkedParent.studentIds || []),
      student.id,
      ...activeSiblings.map((s) => s.id),
    ]);
    return sanitizeUser({
      ...activeLinkedParent,
      studentIds: mergedStudentIds,
      regNo: student.regNo || activeLinkedParent.regNo,
      tenantId: student.tenantId || activeLinkedParent.tenantId || resolvedTenantId,
    });
  }
  const virtualStudentIds = filterActiveChildIds([
    ...(student?.id ? [student.id] : []),
    ...activeSiblings.map((s) => s.id),
  ]);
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
    studentIds: virtualStudentIds,
    subjects: [],
    profilePic: student?.profilePic || '',
    status: 'active',
    tenantId: resolvedTenantId,
    createdAt: student?.createdAt || new Date().toISOString(),
  } as User);
};

async function findSuperAdminRecord(): Promise<User | null> {
  const isDevOrTestEnv = isDevOrTestMode();
  const envSuperPass =
    typeof import.meta !== 'undefined'
      ? (
          (import.meta as { env?: { VITE_BOOTSTRAP_SUPERADMIN_PASSWORD?: string } }).env
            ?.VITE_BOOTSTRAP_SUPERADMIN_PASSWORD || ''
        ).trim()
      : '';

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
        const hasHashedOrUpdatedCreds = Boolean(
          payload.passwordHash || payload.pinHash || payload.passwordUpdatedAt
        );
        const allowBootstrapFallback = !hasHashedOrUpdatedCreds && isDevOrTestEnv;
        return {
          ...payload,
          id: data.id,
          schoolId: data.school_id || payload.schoolId || 'SUP001',
          name: data.name || payload.name || 'Platform Super Admin',
          email: data.email || payload.email || 'superadmin@blsschool.edu.pk',
          role: 'superadmin',
          password:
            data.password ||
            payload.password ||
            envSuperPass ||
            (allowBootstrapFallback ? 'superadmin123' : ''),
          pin: data.pin || payload.pin || (allowBootstrapFallback ? '0001' : ''),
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

const SEQUENTIAL_PIN_RUNS = new Set([
  '0123',
  '1234',
  '2345',
  '3456',
  '4567',
  '5678',
  '6789',
  '9876',
  '8765',
  '7654',
  '6543',
  '5432',
  '4321',
  '3210',
]);

function isStrongFourDigitPin(pin: string): boolean {
  if (!/^\d{4}$/.test(pin)) return false;
  if (SEQUENTIAL_PIN_RUNS.has(pin)) return false;
  return validatePasswordStrength(pin, 'pin').valid;
}

/**
 * Generates a strong, non-sequential, non-repeating 4-digit numeric PIN for Parent Portal access.
 */
export function generateDefaultParentFourDigitPin(phone?: string): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const buf = new Uint32Array(1);
    for (let attempt = 0; attempt < 64; attempt += 1) {
      globalThis.crypto.getRandomValues(buf);
      const candidate = String(1000 + (buf[0] % 9000));
      if (isStrongFourDigitPin(candidate)) {
        return candidate;
      }
    }
  }

  const phoneDigits = normalizePhoneKey(phone);
  let seed = 4829;
  for (let i = 0; i < phoneDigits.length; i += 1) {
    seed = (seed * 31 + phoneDigits.charCodeAt(i)) % 9000;
  }
  for (let offset = 0; offset < 9000; offset += 1) {
    const candidate = String(1000 + ((seed + offset) % 9000));
    if (isStrongFourDigitPin(candidate)) {
      return candidate;
    }
  }
  return '4829';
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

function normalizeRateLimitKey(identifierKey: string): string {
  const trimmedUpper = String(identifierKey || '').trim().toUpperCase();
  return trimmedUpper || '__ANON__';
}

function checkLoginRateLimit(identifierKey: string): void {
  const key = normalizeRateLimitKey(identifierKey);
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
  const key = normalizeRateLimitKey(identifierKey);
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
  const key = normalizeRateLimitKey(identifierKey);
  const map = readRateLimitMap();
  if (key in map) {
    delete map[key];
    writeRateLimitMap(map);
  }
}

const looksLikePhoneInput = (val: string): boolean => {
  const trimmed = val.trim();
  if (!trimmed || trimmed.includes('@') || /[a-z]/i.test(trimmed)) return false;
  return normalizePhoneKey(trimmed).length >= 10;
};

export const loginUser = async (
  schoolId: string,
  password: string,
  optionalTenantCode?: string
): Promise<User> => {
  const cleanId = schoolId.trim();
  const cleanPass = password.trim();
  const cleanUpperId = cleanId.toUpperCase();
  const cleanNormId = normalizeLoginIdentifier(cleanId);
  const cleanPhoneKey = normalizePhoneKey(cleanId);
  const isPhoneInput = looksLikePhoneInput(cleanId);
  const isSuperAdminIdentifier =
    cleanUpperId === 'SUP001' ||
    cleanUpperId === 'SUPERADMIN@BLSSCHOOL.EDU.PK' ||
    cleanUpperId === 'USER-SUPERADMIN';
  const initialRateTenant = isSuperAdminIdentifier
    ? SUPERADMIN_TENANT_ID
    : optionalTenantCode && optionalTenantCode.trim()
    ? normalizeTenantId(optionalTenantCode)
    : normalizeTenantId(getActiveTenantId());
  const baseRateLimitKey = normalizeRateLimitKey(
    isPhoneInput ? `PHONE:${cleanPhoneKey}` : cleanUpperId || cleanPhoneKey
  );
  const rateLimitKey = `${initialRateTenant}:${baseRateLimitKey}`;
  let resolvedRateLimitKey = rateLimitKey;
  const recordAllRateLimits = () => {
    recordFailedLoginAttempt(rateLimitKey);
    if (resolvedRateLimitKey !== rateLimitKey) {
      recordFailedLoginAttempt(resolvedRateLimitKey);
    }
  };
  const resetAllRateLimits = () => {
    resetLoginRateLimit(rateLimitKey);
    if (resolvedRateLimitKey !== rateLimitKey) {
      resetLoginRateLimit(resolvedRateLimitKey);
    }
  };

  checkLoginRateLimit(rateLimitKey);

  // 0A. PLATFORM SUPERADMIN AUTHENTICATION (SUP001 / superadmin@blsschool.edu.pk)
  if (isSuperAdminIdentifier) {
    const superAdmin = await findSuperAdminRecord();
    if (!superAdmin) {
      recordAllRateLimits();
      throw new Error('Platform SuperAdmin account is not configured.');
    }
    const hasSuperAdminCreds = Boolean(
      superAdmin.passwordHash || superAdmin.pinHash || superAdmin.passwordUpdatedAt
    );
    const isDevOrTestEnv =
      typeof import.meta !== 'undefined' &&
      Boolean(import.meta.env?.DEV || import.meta.env?.MODE === 'test');
    const expectedPass =
      superAdmin.password || (!hasSuperAdminCreds && isDevOrTestEnv ? 'superadmin123' : '');
    const passCheck = await verifyCredentialSecret(cleanPass, superAdmin.passwordHash, expectedPass);

    // Privileged superadmin accounts require full password authentication (4-digit PIN disabled).
    if (passCheck.matched) {
      if (isUserTombstoned(superAdmin)) {
        recordAllRateLimits();
        throw new Error('Account has been removed by Administrator.');
      }
      if (superAdmin.isArchived) {
        recordAllRateLimits();
        throw new Error('Account has been archived by Administrator.');
      }
      if (superAdmin.status === 'inactive') {
        recordAllRateLimits();
        throw new Error('Account has been deactivated by Administrator.');
      }
      const nowIso = new Date().toISOString();
      const device = detectCurrentDeviceInfo();
      if (passCheck.needsRehash && cleanPass) {
        try {
          const rehashed = await hashCredentialSecret(cleanPass);
          const localSuper = reactiveStore
            .getCollection<User>('users', SUPERADMIN_TENANT_ID)
            .find((u) => u.id === superAdmin.id || u.schoolId === 'SUP001');
          if (localSuper) {
            reactiveStore.mutate(
              'users',
              'UPDATE',
              {
                ...localSuper,
                id: localSuper.id,
                passwordHash: rehashed,
                password: '',
                hasPassword: true,
                passwordUpdatedAt: nowIso,
                lastLoginAt: nowIso,
                lastLoginDevice: device.deviceLabel,
                tenantId: SUPERADMIN_TENANT_ID,
              } as any,
              { superadminContext: true }
            );
          }
        } catch {
          /* Best-effort transparent rehash; never block valid SuperAdmin sign-in */
        }
      }
      resetAllRateLimits();
      recordUserSessionLogin(superAdmin.id, Date.now(), SUPERADMIN_TENANT_ID);
      return sanitizeUser({
        ...superAdmin,
        lastLoginAt: nowIso,
        lastLoginDevice: device.deviceLabel,
        tenantId: SUPERADMIN_TENANT_ID,
      });
    }
    recordAllRateLimits();
    throw new Error('Invalid SuperAdmin credentials. Please verify your password.');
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

  // Enforce campus lifecycle lock (including expired trialEndsAt / graceEndsAt)
  const effectiveTenantStatus = getEffectiveTenantStatus(resolvedTenant);
  if (effectiveTenantStatus === 'suspended') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" is currently suspended. Please contact SaaS support.`
    );
  }
  if (effectiveTenantStatus === 'archived') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" has been archived and access is disabled.`
    );
  }

  const resolvedTenantId = normalizeTenantId(resolvedTenant.id);
  resolvedRateLimitKey = `${resolvedTenantId}:${baseRateLimitKey}`;
  if (resolvedRateLimitKey !== rateLimitKey) {
    checkLoginRateLimit(resolvedRateLimitKey);
  }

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
      const hasStoredRootPassword = Boolean(
        storedRootAdmin?.passwordHash ||
          storedRootAdmin?.password ||
          storedRootAdmin?.passwordUpdatedAt ||
          storedRootAdmin?.hasPassword
      );
      const envBootstrapAdminPass =
        typeof import.meta !== 'undefined'
          ? (
              (import.meta as { env?: { VITE_BOOTSTRAP_ADMIN_PASSWORD?: string } }).env
                ?.VITE_BOOTSTRAP_ADMIN_PASSWORD || ''
            ).trim()
          : '';
      const bootstrapAdminPassword =
        envBootstrapAdminPass || (isDevOrTestMode() ? 'welcome123' : '');

      if (!hasStoredRootPassword && !bootstrapAdminPassword) {
        recordAllRateLimits();
        throw new Error(
          'Root Admin account is not initialized. Configure VITE_BOOTSTRAP_ADMIN_PASSWORD or complete first-run setup.'
        );
      }

      const rootPassword =
        storedRootAdmin?.password || (!hasStoredRootPassword ? bootstrapAdminPassword : '');
      const rootPassCheck = await verifyCredentialSecret(
        cleanPass,
        storedRootAdmin?.passwordHash,
        rootPassword
      );

      // Privileged admin accounts require full password authentication (4-digit PIN disabled).
      if (rootPassCheck.matched) {
        if (isUserTombstoned(storedRootAdmin)) {
          recordAllRateLimits();
          throw new Error('Account has been removed by Administrator.');
        }
        if (storedRootAdmin?.isArchived) {
          recordAllRateLimits();
          throw new Error('Account has been archived by Administrator.');
        }
        if (storedRootAdmin?.status === 'inactive') {
          recordAllRateLimits();
          throw new Error('Account has been deactivated by Administrator.');
        }
        const nowIso = new Date().toISOString();
        const device = detectCurrentDeviceInfo();
        const masterAdmin: User = storedRootAdmin || {
          id: 'user-root-admin',
          name: 'Institutional Root Admin',
          role: 'admin',
          schoolId: 'ADM001',
          password: '',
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

        setActiveTenantId(DEFAULT_TENANT_ID);
        if (!storedRootAdmin) {
          const rootHash = await hashCredentialSecret(bootstrapAdminPassword);
          reactiveStore.mutate(
            'users',
            'INSERT',
            {
              ...masterAdmin,
              password: '',
              passwordHash: rootHash,
              hasPassword: true,
              lastLoginAt: nowIso,
              lastLoginDevice: device.deviceLabel,
              tenantId: DEFAULT_TENANT_ID,
            } as any,
            { targetTenantId: DEFAULT_TENANT_ID }
          );
        } else {
          const patch: Partial<User> = {
            lastLoginAt: nowIso,
            lastLoginDevice: device.deviceLabel,
          };
          if (rootPassCheck.needsRehash && (storedRootAdmin.password || cleanPass)) {
            patch.passwordHash = await hashCredentialSecret(storedRootAdmin.password || cleanPass);
            patch.password = '';
            patch.hasPassword = true;
          }
          reactiveStore.mutate(
            'users',
            'UPDATE',
            {
              ...storedRootAdmin,
              ...patch,
              id: storedRootAdmin.id,
              tenantId: DEFAULT_TENANT_ID,
            } as any,
            { targetTenantId: DEFAULT_TENANT_ID }
          );
        }

        recordUserSessionLogin(masterAdmin.id, Date.now(), DEFAULT_TENANT_ID);
        resetAllRateLimits();
        return sanitizeUser({
          ...masterAdmin,
          lastLoginAt: nowIso,
          lastLoginDevice: device.deviceLabel,
          tenantId: DEFAULT_TENANT_ID,
        });
      }
    }
  }

  // 3a-0. Easy Verified Family Login: Registered Phone + Child RegNo (Zero Password Required!)
  const idLooksLikePhone = isPhoneInput;
  const passLooksLikePhone = looksLikePhoneInput(cleanPass);

  let familyRegMismatchError: string | null = null;
  if (idLooksLikePhone !== passLooksLikePhone) {
    const familyPhoneKey = normalizePhoneKey(idLooksLikePhone ? cleanId : cleanPass);
    const familyRegRaw = (idLooksLikePhone ? cleanPass : cleanId).trim();
    const familyRegUpper = familyRegRaw.toUpperCase();
    const familyRegNorm = normalizeLoginIdentifier(familyRegRaw);

    if (familyPhoneKey.length >= 10 && familyRegUpper) {
      const regMatchedStudents = rawUsers.filter(
        (u) =>
          u.role === 'student' &&
          (u.regNo?.trim().toUpperCase() === familyRegUpper ||
            u.schoolId?.trim().toUpperCase() === familyRegUpper ||
            (familyRegNorm.length > 0 &&
              (normalizeLoginIdentifier(u.regNo) === familyRegNorm ||
                normalizeLoginIdentifier(u.schoolId) === familyRegNorm)))
      );

      if (regMatchedStudents.length > 0) {
        let familyBlockedError: string | null = null;
        const verifiedFamilyMatches: Array<{ student: User; activeLinkedParent?: User }> = [];

        for (const studentCandidate of regMatchedStudents) {
          const linkedParents = rawUsers.filter(
            (u) =>
              u.role === 'parent' &&
              Array.isArray(u.studentIds) &&
              u.studentIds.includes(studentCandidate.id)
          );
          const studentOwnsPhone =
            normalizePhoneKey(studentCandidate.phone) === familyPhoneKey ||
            normalizePhoneKey(studentCandidate.whatsappPhone) === familyPhoneKey;
          const activeLinkedParentForPhone = linkedParents.find(
            (p) =>
              !isUserTombstoned(p) &&
              !p.isArchived &&
              p.status !== 'inactive' &&
              (normalizePhoneKey(p.phone) === familyPhoneKey ||
                normalizePhoneKey(p.whatsappPhone) === familyPhoneKey)
          );
          const hasInactiveLinkedParentForPhone = linkedParents.some(
            (p) =>
              (isUserTombstoned(p) || p.isArchived || p.status === 'inactive') &&
              (normalizePhoneKey(p.phone) === familyPhoneKey ||
                normalizePhoneKey(p.whatsappPhone) === familyPhoneKey)
          );

          if (!studentOwnsPhone && !activeLinkedParentForPhone) {
            if (hasInactiveLinkedParentForPhone && !familyBlockedError) {
              familyBlockedError = 'Parent account has been deactivated by Administrator.';
            }
            continue;
          }

          if (isUserTombstoned(studentCandidate)) {
            familyBlockedError = 'Student account has been removed by Administrator.';
            continue;
          }
          if (studentCandidate.isArchived) {
            familyBlockedError = 'Student account has been archived by Administrator.';
            continue;
          }
          if (studentCandidate.status === 'inactive') {
            familyBlockedError = 'Student account has been deactivated by Administrator.';
            continue;
          }
          if (
            studentCandidate.studentLifecycleStatus &&
            studentCandidate.studentLifecycleStatus !== 'Active'
          ) {
            familyBlockedError = `Student account lifecycle is "${studentCandidate.studentLifecycleStatus}" and portal access is disabled.`;
            continue;
          }

          verifiedFamilyMatches.push({
            student: studentCandidate,
            activeLinkedParent: activeLinkedParentForPhone,
          });
        }

        if (verifiedFamilyMatches.length > 0) {
          const primaryStudent = verifiedFamilyMatches[0].student;
          const matchedLinkedParent = verifiedFamilyMatches.find(
            (m) => m.activeLinkedParent
          )?.activeLinkedParent;
          const activeStudentIdSet = new Set(
            rawUsers.filter(isActiveStudentRecord).map((s) => s.id)
          );
          const extractCnicDigits = (raw?: string): string => String(raw || '').replace(/\D/g, '');
          const PLACEHOLDER_FATHER_NAMES = new Set([
            '',
            'n/a',
            'na',
            'none',
            'nil',
            'null',
            'unknown',
            'not provided',
            'not available',
            'father',
            'guardian',
            'parent',
            'mr',
            'mr.',
            '-',
            '--',
            '---',
            '.',
            'tbd',
            'pending',
          ]);
          const normalizeFatherNameKey = (raw?: string): string => {
            const norm = String(raw || '')
              .trim()
              .toLowerCase()
              .replace(/\s+/g, ' ');
            if (!norm || norm.length < 2 || PLACEHOLDER_FATHER_NAMES.has(norm)) return '';
            return norm;
          };
          const primaryCnic = extractCnicDigits(primaryStudent.fatherCnic);
          const primaryHousehold = primaryStudent.householdId?.trim() || '';
          const primaryFatherName = normalizeFatherNameKey(primaryStudent.fatherName);
          const matchesVerifiedFamilyIdentity = (candidate: User): boolean => {
            const candCnic = extractCnicDigits(candidate.fatherCnic);
            if (primaryCnic.length === 13 && candCnic.length === 13) {
              return candCnic === primaryCnic;
            }
            const candHousehold = candidate.householdId?.trim() || '';
            if (primaryHousehold && candHousehold) {
              return candHousehold === primaryHousehold;
            }
            const candFatherName = normalizeFatherNameKey(candidate.fatherName);
            if (primaryFatherName && candFatherName) {
              return candFatherName === primaryFatherName;
            }
            return false;
          };
          const phoneMatchedSiblingIds = rawUsers
            .filter((u) => {
              if (!isActiveStudentRecord(u)) return false;
              const matchesPhone =
                normalizePhoneKey(u.phone) === familyPhoneKey ||
                normalizePhoneKey(u.whatsappPhone) === familyPhoneKey ||
                rawUsers.some(
                  (p) =>
                    p.role === 'parent' &&
                    !p.isArchived &&
                    p.status !== 'inactive' &&
                    Array.isArray(p.studentIds) &&
                    p.studentIds.includes(u.id) &&
                    (normalizePhoneKey(p.phone) === familyPhoneKey ||
                      normalizePhoneKey(p.whatsappPhone) === familyPhoneKey)
                );
              return matchesPhone && matchesVerifiedFamilyIdentity(u);
            })
            .map((s) => s.id);

          if (matchedLinkedParent) {
            const baseSession = resolveStudentToParentSession(
              { ...primaryStudent, tenantId: primaryStudent.tenantId || resolvedTenantId },
              rawUsers
            );
            const mergedActiveIds = Array.from(
              new Set([
                ...(matchedLinkedParent.studentIds || []).filter((id) =>
                  activeStudentIdSet.has(id)
                ),
                ...(baseSession.studentIds || []).filter((id) => activeStudentIdSet.has(id)),
                ...verifiedFamilyMatches.map((m) => m.student.id),
                ...phoneMatchedSiblingIds,
              ])
            );
            const nowIso = new Date().toISOString();
            const device = detectCurrentDeviceInfo();
            recordUserSessionLogin(matchedLinkedParent.id, Date.now(), resolvedTenantId);
            setActiveTenantId(resolvedTenantId);
            reactiveStore.mutate(
              'users',
              'UPDATE',
              {
                id: matchedLinkedParent.id,
                lastLoginAt: nowIso,
                lastLoginDevice: device.deviceLabel,
                tenantId: resolvedTenantId,
              } as any,
              { targetTenantId: resolvedTenantId }
            );
            resetAllRateLimits();
            return sanitizeUser({
              ...matchedLinkedParent,
              lastLoginAt: nowIso,
              lastLoginDevice: device.deviceLabel,
              studentIds: mergedActiveIds,
              regNo: primaryStudent.regNo,
              tenantId: primaryStudent.tenantId || matchedLinkedParent.tenantId || resolvedTenantId,
            });
          }

          try {
            const parentSession = resolveStudentToParentSession(
              { ...primaryStudent, tenantId: primaryStudent.tenantId || resolvedTenantId },
              rawUsers
            );
            const mergedActiveIds = Array.from(
              new Set([
                ...(parentSession.studentIds || []).filter((id) => activeStudentIdSet.has(id)),
                ...verifiedFamilyMatches.map((m) => m.student.id),
                ...phoneMatchedSiblingIds,
              ])
            );
            resetAllRateLimits();
            setActiveTenantId(resolvedTenantId);
            return sanitizeUser({
              ...parentSession,
              studentIds: mergedActiveIds,
            });
          } catch (err) {
            familyBlockedError =
              err instanceof Error ? err.message : 'Parent account is disabled.';
          }
        }

        if (familyBlockedError) {
          recordAllRateLimits();
          throw new Error(familyBlockedError);
        }

        // Generic error message prevents enumerating valid student Registration Nos.
        familyRegMismatchError =
          'Invalid ID, Phone, Email, or Password/PIN. Please verify your credentials or contact the school office.';
      }
    }
  }

  // 3a. Direct Parent Portal Login via Child Registration ID (e.g., BLS-25-0001) or Registered Phone + PIN/Password
  // Iterate ALL matching student siblings (e.g., siblings sharing a father's phone number)
  const matchesPhone = (u: Partial<User>) =>
    cleanPhoneKey.length >= 10 &&
    (normalizePhoneKey(u.phone) === cleanPhoneKey || normalizePhoneKey(u.whatsappPhone) === cleanPhoneKey);

  const matchingStudents = rawUsers.filter(
    (u) =>
      u.role === 'student' &&
      (u.regNo?.trim().toUpperCase() === cleanUpperId ||
        (cleanNormId.length > 0 && normalizeLoginIdentifier(u.regNo) === cleanNormId) ||
        matchesPhone(u))
  );
  if (matchingStudents.length > 0) {
    let blockedSiblingError: string | null = null;
    const verifiedMatches: Array<{ student: User; linkedParent?: User }> = [];

    for (const studentCandidate of matchingStudents) {
      const linkedParents = rawUsers.filter(
        (u) => u.role === 'parent' && Array.isArray(u.studentIds) && u.studentIds.includes(studentCandidate.id)
      );
      const stuPassMatch = await verifyCredentialSecret(
        cleanPass,
        studentCandidate.passwordHash,
        studentCandidate.password
      );
      const stuPinMatch = await verifyCredentialSecret(
        cleanPass,
        studentCandidate.pinHash,
        studentCandidate.pin
      );
      const stuParentAccessCheck = await verifyCredentialSecret(
        cleanPass,
        (studentCandidate as StoredUserWithParentHash).parentAccessPasswordHash,
        studentCandidate.parentAccessPassword
      );
      const matchesStudentCredentials =
        stuParentAccessCheck.matched ||
        stuPinMatch.matched ||
        stuPassMatch.matched;

      let matchedLinkedParent: User | undefined;
      let matchedParentPassNeedsUpgrade = false;
      let blockedLinkedParentError: string | null = null;
      for (const p of linkedParents) {
        const pPass = await verifyCredentialSecret(cleanPass, p.passwordHash, p.password);
        const pPin = await verifyCredentialSecret(cleanPass, p.pinHash, p.pin);
        const pAccessCheck = await verifyCredentialSecret(
          cleanPass,
          (p as StoredUserWithParentHash).parentAccessPasswordHash,
          p.parentAccessPassword
        );
        if (pPass.matched || pPin.matched || pAccessCheck.matched) {
          if (isUserTombstoned(p) || p.isArchived || p.status === 'inactive') {
            blockedLinkedParentError = 'Parent account has been deactivated by Administrator.';
            continue;
          }
          matchedLinkedParent = p;
          matchedParentPassNeedsUpgrade = Boolean(pPass.matched && !p.passwordHash && p.password);
          break;
        }
      }

      if (!matchesStudentCredentials && !matchedLinkedParent) {
        if (blockedLinkedParentError && !blockedSiblingError) {
          blockedSiblingError = blockedLinkedParentError;
        }
        continue;
      }

      if (isUserTombstoned(studentCandidate)) {
        blockedSiblingError = 'Student account has been removed by Administrator.';
        continue;
      }
      if (studentCandidate.isArchived) {
        blockedSiblingError = 'Student account has been archived by Administrator.';
        continue;
      }
      if (studentCandidate.status === 'inactive') {
        blockedSiblingError = 'Student account has been deactivated by Administrator.';
        continue;
      }
      if (
        studentCandidate.studentLifecycleStatus &&
        studentCandidate.studentLifecycleStatus !== 'Active'
      ) {
        blockedSiblingError = `Student account lifecycle is "${studentCandidate.studentLifecycleStatus}" and portal access is disabled.`;
        continue;
      }

      // Silently auto-upgrade legacy plaintext password to salted PBKDF2 hash in the background
      if (stuPassMatch.matched && !studentCandidate.passwordHash && studentCandidate.password) {
        const upgradeTarget = studentCandidate;
        const secretToHash = upgradeTarget.password || cleanPass;
        void hashCredentialSecret(secretToHash)
          .then((passwordHash) => {
            reactiveStore.mutate(
              'users',
              'UPDATE',
              {
                id: upgradeTarget.id,
                passwordHash,
                password: '',
                hasPassword: true,
                tenantId: resolvedTenantId,
              } as any,
              { targetTenantId: resolvedTenantId }
            );
          })
          .catch(() => {});
      }
      if (matchedLinkedParent && matchedParentPassNeedsUpgrade) {
        const upgradeParent = matchedLinkedParent;
        const secretToHash = upgradeParent.password || cleanPass;
        void hashCredentialSecret(secretToHash)
          .then((passwordHash) => {
            reactiveStore.mutate(
              'users',
              'UPDATE',
              {
                id: upgradeParent.id,
                passwordHash,
                password: '',
                hasPassword: true,
                tenantId: resolvedTenantId,
              } as any,
              { targetTenantId: resolvedTenantId }
            );
          })
          .catch(() => {});
      }

      verifiedMatches.push({ student: studentCandidate, linkedParent: matchedLinkedParent });
    }

    if (verifiedMatches.length > 0) {
      const primaryStudent = verifiedMatches[0].student;
      const matchedLinkedParent = verifiedMatches.find((m) => m.linkedParent)?.linkedParent;
      const activeStudentIdSet = new Set(
        rawUsers.filter(isActiveStudentRecord).map((s) => s.id)
      );
      const verifiedSiblingIds = verifiedMatches.map((m) => m.student.id);

      if (matchedLinkedParent) {
        const baseSession = resolveStudentToParentSession(
          { ...primaryStudent, tenantId: primaryStudent.tenantId || resolvedTenantId },
          rawUsers
        );
        const mergedActiveIds = Array.from(
          new Set([
            ...(matchedLinkedParent.studentIds || []).filter((id) => activeStudentIdSet.has(id)),
            ...(baseSession.studentIds || []).filter((id) => activeStudentIdSet.has(id)),
            ...verifiedSiblingIds,
          ])
        );
        const nowIso = new Date().toISOString();
        const device = detectCurrentDeviceInfo();
        recordUserSessionLogin(matchedLinkedParent.id, Date.now(), resolvedTenantId);
        setActiveTenantId(resolvedTenantId);
        reactiveStore.mutate(
          'users',
          'UPDATE',
          {
            id: matchedLinkedParent.id,
            lastLoginAt: nowIso,
            lastLoginDevice: device.deviceLabel,
            tenantId: resolvedTenantId,
          } as any,
          { targetTenantId: resolvedTenantId }
        );
        resetAllRateLimits();
        return sanitizeUser({
          ...matchedLinkedParent,
          lastLoginAt: nowIso,
          lastLoginDevice: device.deviceLabel,
          studentIds: mergedActiveIds,
          regNo: primaryStudent.regNo,
          tenantId: primaryStudent.tenantId || matchedLinkedParent.tenantId || resolvedTenantId,
        });
      }

      try {
        const parentSession = resolveStudentToParentSession(
          { ...primaryStudent, tenantId: primaryStudent.tenantId || resolvedTenantId },
          rawUsers
        );
        const mergedActiveIds = Array.from(
          new Set([
            ...(parentSession.studentIds || []).filter((id) => activeStudentIdSet.has(id)),
            ...verifiedSiblingIds,
          ])
        );
        resetAllRateLimits();
        setActiveTenantId(resolvedTenantId);
        return sanitizeUser({
          ...parentSession,
          studentIds: mergedActiveIds,
        });
      } catch (err) {
        blockedSiblingError = err instanceof Error ? err.message : 'Parent account is disabled.';
      }
    }

    if (blockedSiblingError) {
      recordAllRateLimits();
      throw new Error(blockedSiblingError);
    }
  }

  // 3b. Exact match by schoolId, regNo, email, id, or normalized phone using PBKDF2 hash or legacy fallback
  const candidateUsers = rawUsers.filter(
    (u) =>
      u.schoolId?.trim().toUpperCase() === cleanUpperId ||
      u.regNo?.trim().toUpperCase() === cleanUpperId ||
      (cleanNormId.length > 0 &&
        (normalizeLoginIdentifier(u.schoolId) === cleanNormId ||
          normalizeLoginIdentifier(u.regNo) === cleanNormId)) ||
      u.email?.trim().toUpperCase() === cleanUpperId ||
      u.id?.trim().toUpperCase() === cleanUpperId ||
      matchesPhone(u)
  );

  let found: User | undefined;
  let foundNeedsPasswordRehash = false;
  let foundNeedsPinRehash = false;
  let foundNeedsParentAccessRehash = false;
  for (const candidate of candidateUsers) {
    const isPrivilegedRole = candidate.role === 'superadmin' || candidate.role === 'admin';
    const passCheck = await verifyCredentialSecret(cleanPass, candidate.passwordHash, candidate.password);
    // Restrict 4-digit PIN login away from privileged superadmin/admin accounts.
    const pinCheck = isPrivilegedRole
      ? { matched: false, needsRehash: false }
      : await verifyCredentialSecret(cleanPass, candidate.pinHash, candidate.pin);
    const parentAccessCheck =
      candidate.role === 'parent'
        ? await verifyCredentialSecret(
            cleanPass,
            (candidate as StoredUserWithParentHash).parentAccessPasswordHash,
            candidate.parentAccessPassword
          )
        : { matched: false, needsRehash: false };
    if (passCheck.matched || pinCheck.matched || parentAccessCheck.matched) {
      found = candidate;
      foundNeedsPasswordRehash = passCheck.matched && passCheck.needsRehash;
      foundNeedsPinRehash = pinCheck.matched && pinCheck.needsRehash;
      foundNeedsParentAccessRehash =
        parentAccessCheck.matched && parentAccessCheck.needsRehash;
      break;
    }
  }

  if (found) {
    if (isUserTombstoned(found)) {
      recordAllRateLimits();
      throw new Error('Account has been removed by Administrator.');
    }
    if (found.isArchived) {
      recordAllRateLimits();
      throw new Error('Account has been archived by Administrator.');
    }
    if (found.status === 'inactive') {
      recordAllRateLimits();
      throw new Error('Account has been deactivated by Administrator.');
    }
    if (found.role === 'student') {
      recordAllRateLimits();
      throw new Error('Student portal is disabled. Please login with your Parent account (Child RegNo / Phone & PIN).');
    }
    let resolvedParentStudentIds: string[] | undefined;
    if (found.role === 'parent') {
      const linkedIds = Array.isArray(found.studentIds) ? found.studentIds : [];
      const activeLinkedIds = linkedIds.filter((sid) =>
        isActiveStudentRecord(rawUsers.find((u) => u.id === sid))
      );
      if (activeLinkedIds.length === 0) {
        recordAllRateLimits();
        throw new Error(
          'Parent portal access is disabled because no active enrolled student remains linked to this account.'
        );
      }
      resolvedParentStudentIds = activeLinkedIds;
    }
    const nowIso = new Date().toISOString();
    const device = detectCurrentDeviceInfo();
    const loginPatch: Partial<User> = {
      lastLoginAt: nowIso,
      lastLoginDevice: device.deviceLabel,
    };
    if (foundNeedsPasswordRehash && (found.password || cleanPass)) {
      loginPatch.passwordHash = await hashCredentialSecret(found.password || cleanPass);
      loginPatch.password = '';
      loginPatch.hasPassword = true;
    }
    if (foundNeedsPinRehash && (found.pin || cleanPass)) {
      loginPatch.pinHash = await hashCredentialSecret(String(found.pin || cleanPass).trim());
      loginPatch.pin = '';
      loginPatch.hasPin = true;
    }
    if (foundNeedsParentAccessRehash && (found.parentAccessPassword || cleanPass)) {
      (loginPatch as StoredUserWithParentHash).parentAccessPasswordHash =
        await hashCredentialSecret(String(found.parentAccessPassword || cleanPass).trim());
      loginPatch.parentAccessPassword = '';
      loginPatch.hasParentPin = true;
    }
    setActiveTenantId(resolvedTenantId);
    reactiveStore.mutate(
      'users',
      'UPDATE',
      {
        ...loginPatch,
        id: found.id,
        tenantId: resolvedTenantId,
      } as any,
      { targetTenantId: resolvedTenantId }
    );
    recordUserSessionLogin(found.id, Date.now(), resolvedTenantId);
    resetAllRateLimits();
    return sanitizeUser({
      ...found,
      ...(resolvedParentStudentIds ? { studentIds: resolvedParentStudentIds } : {}),
      lastLoginAt: nowIso,
      lastLoginDevice: device.deviceLabel,
      tenantId: resolvedTenantId,
    });
  }

  recordAllRateLimits();
  if (familyRegMismatchError) {
    throw new Error(familyRegMismatchError);
  }
  throw new Error('Invalid ID, Phone, Email, or Password/PIN. Please verify your credentials or contact the school office.');
};

// Classes API
export const getAllClasses = () => fetchAPI<Class[]>('/classes');
export const getClassById = (id: string) => fetchAPI<Class>(`/classes/${id}`);
export const getClass = getClassById;
export const createClass = async (data: Omit<Class, 'id'>) => executeLocalWrite<Class>('classes', 'POST', data);
export const updateClass = async (id: string, data: Partial<Class>) => executeLocalWrite<Class>('classes', 'PATCH', data, id);
export const deleteClass = async (id: string) => executeLocalWrite<void>('classes', 'DELETE', undefined, id);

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
export const createHomework = async (data: Omit<Homework, 'id'>) => {
  const activeUser = getActiveAuthUser();
  const payload =
    activeUser?.role === 'teacher'
      ? {
          ...data,
          createdBy: data.createdBy || activeUser.id || '',
          approvalStatus: data.approvalStatus || ('pending_principal' as const),
          publishedToParents: false,
        }
      : data;
  return executeLocalWrite<Homework>('homework', 'POST', payload);
};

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
export const createSubmission = async (data: Omit<Submission, 'id'>) => executeLocalWrite<Submission>('submissions', 'POST', data);
export const updateSubmission = async (id: string, data: Partial<Submission>) => executeLocalWrite<Submission>('submissions', 'PATCH', data, id);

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
  assertWriteRoleAllowed('teacherClasses');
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

  // Only set primary User.classId if empty; teacherClasses is the multi-class source of truth.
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
        const shouldAssignPrimaryClass = !targetUser.classId || targetUser.classId.trim() === '';

        reactiveStore.mutate('users', 'UPDATE', {
          id: targetUser.id,
          ...(shouldAssignPrimaryClass ? { classId: cId } : {}),
          subjects: updatedSubjects,
        });
      }
    } catch {}
  }

  return executeLocalWrite<TeacherClass>('teacherClasses', 'POST', {
    teacherId: tId,
    classId: cId,
    subject: sub,
  });
};

export const assignTeacherToClass = assignClassToTeacher;
export const removeClassFromTeacher = async (id: string) => {
  assertWriteRoleAllowed('teacherClasses');
  const activeTenantId = getActiveTenantId();
  const allTc = reactiveStore
    .getCollection<any>('teacherClasses', activeTenantId)
    .filter((tc) => assertTenantIsolation(tc?.tenantId, activeTenantId));
  const targetTc = allTc.find((tc) => tc.id === id);

  executeLocalWrite<void>('teacherClasses', 'DELETE', undefined, id);

  if (targetTc) {
    const rawTId =
      typeof targetTc.teacherId === 'object' ? targetTc.teacherId?.teacherId : targetTc.teacherId;
    const rawCId =
      typeof targetTc.classId === 'object' ? targetTc.classId?.classId : targetTc.classId;
    if (rawTId && rawCId) {
      const remainingForTeacher = reactiveStore
        .getCollection<any>('teacherClasses', activeTenantId)
        .filter((tc) => {
          if (!assertTenantIsolation(tc?.tenantId, activeTenantId)) return false;
          const t = typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId;
          return t === rawTId;
        });
      const users = reactiveStore
        .getCollection<User>('users', activeTenantId)
        .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
      const teacherUser = users.find((u) => u.id === rawTId || u.schoolId === rawTId);
      if (teacherUser && teacherUser.classId === rawCId) {
        const nextRemaining = remainingForTeacher[0];
        const nextClassId = nextRemaining
          ? typeof nextRemaining.classId === 'object'
            ? nextRemaining.classId?.classId
            : nextRemaining.classId
          : '';
        reactiveStore.mutate('users', 'UPDATE', {
          id: teacherUser.id,
          classId: nextClassId || '',
        });
      }
    }
  }
};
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
  assertParentStudentAccess(studentId);
  const list = await getAllFeeRecords();
  return list.filter(f => f.studentId === studentId);
};
function assertLedgerDateOpenForTenant(
  dateYmd: string,
  tenantId: string = getActiveTenantId()
): void {
  const closings = reactiveStore
    .getCollection<DailyClosing>('dailyClosings', tenantId)
    .filter((c) => assertTenantIsolation(c.tenantId, tenantId));
  assertDateNotClosed(dateYmd, closings);
}

const FEE_MONTH_ALIASES: Record<string, string> = {
  jan: 'january', january: 'january', '01': 'january', '1': 'january',
  feb: 'february', february: 'february', '02': 'february', '2': 'february',
  mar: 'march', march: 'march', '03': 'march', '3': 'march',
  apr: 'april', april: 'april', '04': 'april', '4': 'april',
  may: 'may', '05': 'may', '5': 'may',
  jun: 'june', june: 'june', '06': 'june', '6': 'june',
  jul: 'july', july: 'july', '07': 'july', '7': 'july',
  aug: 'august', august: 'august', '08': 'august', '8': 'august',
  sep: 'september', sept: 'september', september: 'september', '09': 'september', '9': 'september',
  oct: 'october', october: 'october', '10': 'october',
  nov: 'november', november: 'november', '11': 'november',
  dec: 'december', december: 'december', '12': 'december',
};

function normalizeFeeMonthKey(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[.,]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return FEE_MONTH_ALIASES[cleaned] || cleaned;
}

export const createFeeRecord = async (data: Omit<FeeRecord, 'id'>) => {
  assertWriteRoleAllowed('feeRecords', { method: 'POST', payload: data });
  const activeUser = getActiveAuthUser();
  if (activeUser && !hasUserPermission(activeUser as User, 'fees.collect')) {
    throw new Error('Permission denied: missing "fees.collect" capability to create fee records.');
  }
  const targetYmd = toLocalYmd(data.payments?.[0]?.date || data.createdAt || todayLocalYmd());
  assertLedgerDateOpenForTenant(targetYmd);

  // Prevent duplicate billable fee records:
  // - Normalize month aliases ('dec' / 'Dec.' / 'December' -> 'december')
  // - For feeType === 'annual', block a second annual charge in the same calendar year regardless of month
  // Advance Credit records and miscellaneous 'other' charges are intentionally allowed multiple times.
  const normalizedMonth = normalizeFeeMonthKey(data.month);
  const normalizedYear = String(data.year || '').trim();
  const normalizedHead = String(data.feeType || 'monthly').trim().toLowerCase();
  const isAdvanceDeposit =
    normalizedMonth.includes('advance') ||
    String(data.voucherNo || '').toUpperCase().startsWith('BLS-ADV');
  if (!isAdvanceDeposit && normalizedHead !== 'other' && data.studentId && normalizedYear) {
    const activeTenantId = getActiveTenantId();
    const tenantFees = reactiveStore
      .getCollection<FeeRecord>('feeRecords', activeTenantId)
      .filter((f) => !f.isDeleted && assertTenantIsolation(f.tenantId, activeTenantId));

    if (normalizedHead === 'annual') {
      const existingAnnual = tenantFees.find(
        (f) =>
          !isAdvanceFeeRecord(f) &&
          f.studentId === data.studentId &&
          String(f.year || '').trim() === normalizedYear &&
          String(f.feeType || '').trim().toLowerCase() === 'annual'
      );
      if (existingAnnual) {
        if (existingAnnual.status === 'paid' || sanitizeMoney(existingAnnual.balance) <= 0) {
          throw new Error(
            `Annual fee for ${data.year} is already paid — duplicate annual charge blocked.`
          );
        }
        throw new Error(
          `Annual fee for ${data.year} already exists — collect remaining balance on the existing invoice.`
        );
      }
    } else if (normalizedMonth) {
      const existingDup = tenantFees.find((f) => {
        const fMonth = normalizeFeeMonthKey(f.month);
        const fHead = String(f.feeType || 'monthly').trim().toLowerCase();
        return (
          f.studentId === data.studentId &&
          fMonth === normalizedMonth &&
          String(f.year || '').trim() === normalizedYear &&
          fHead === normalizedHead
        );
      });
      if (existingDup) {
        if (existingDup.status === 'paid' || sanitizeMoney(existingDup.balance) <= 0) {
          throw new Error(
            `${data.month} ${data.year} ${normalizedHead} fee is already paid — collect Advance Fee for next month instead.`
          );
        }
        throw new Error(
          `${data.month} ${data.year} ${normalizedHead} challan already exists — collect remaining balance on the existing invoice.`
        );
      }
    }
  }

  return executeLocalWrite<FeeRecord>('feeRecords', 'POST', data);
};

export const updateFeeRecord = async (id: string, data: Partial<FeeRecord>) => {
  assertWriteRoleAllowed('feeRecords', { method: 'PATCH', payload: data, resourceId: id });
  validateDomainWritePayload('feeRecords', 'PATCH', data as Record<string, any>);
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<FeeRecord>('feeRecords', activeTenantId)
    .find((f) => f.id === id && assertTenantIsolation(f.tenantId, activeTenantId));

  const activeUser = getActiveAuthUser();
  const hasWaive = Boolean(activeUser && hasUserPermission(activeUser as User, 'fees.waive'));
  const existingReceived = existing ? resolveReceivedAmount(existing) : 0;
  const isExistingPaid = Boolean(
    existing &&
      (existing.status === 'paid' ||
        (existingReceived > 0 && existingReceived >= sanitizeMoney(existing.totalFee)))
  );

  // Immutable identity/ledger fields on existing paid vouchers
  if (existing && isExistingPaid) {
    if (
      data.studentId !== undefined &&
      String(data.studentId).trim() !== String(existing.studentId || '').trim()
    ) {
      throw new Error('Cannot mutate studentId on a paid fee voucher.');
    }
    if (
      data.month !== undefined &&
      normalizeFeeMonthKey(data.month) !== normalizeFeeMonthKey(existing.month)
    ) {
      throw new Error('Cannot mutate month on a paid fee voucher.');
    }
    if (
      data.year !== undefined &&
      String(data.year).trim() !== String(existing.year || '').trim()
    ) {
      throw new Error('Cannot mutate year on a paid fee voucher.');
    }
    if (
      data.feeType !== undefined &&
      String(data.feeType).trim().toLowerCase() !== String(existing.feeType || '').trim().toLowerCase()
    ) {
      throw new Error('Cannot mutate feeType on a paid fee voucher.');
    }
  }

  // Validate payment entries & guard negative refund entries
  let hasNewNegativePayment = false;
  if (Array.isArray(data.payments)) {
    const existingNegIds = new Set(
      (existing?.payments || [])
        .filter((p) => Number(p?.amount) < 0)
        .map((p) => p.id)
    );
    const existingNegCount = (existing?.payments || []).filter((p) => Number(p?.amount) < 0).length;
    let incomingNegCount = 0;
    for (const p of data.payments) {
      const amt = Number(p?.amount);
      if (!Number.isFinite(amt)) {
        throw new Error('Validation failed: payment entry amount must be a finite number.');
      }
      if (amt < 0) {
        incomingNegCount += 1;
        if (!p?.id || !existingNegIds.has(p.id)) {
          hasNewNegativePayment = true;
        }
      }
    }
    if (incomingNegCount > existingNegCount) {
      hasNewNegativePayment = true;
    }
  }

  if (hasNewNegativePayment && !hasWaive) {
    throw new Error('Permission denied: missing "fees.waive" capability to record negative refund entries.');
  }

  const isUnpaidProfileOrMetaSync = Boolean(
    existing &&
      !existing.isDeleted &&
      String(existing.feeType || 'monthly').trim().toLowerCase() === 'monthly' &&
      !isExistingPaid &&
      existingReceived <= 0.005 &&
      (!existing.payments || existing.payments.length === 0) &&
      data.payments === undefined &&
      (data as any).paidAmount === undefined &&
      data.paid === undefined &&
      data.isDeleted === undefined
  );

  if (activeUser) {
    const isMarkingPaidDirectlyWithoutLedger = Boolean(
      existing &&
        data.status === 'paid' &&
        existing.status !== 'paid' &&
        (() => {
          const nextTotal = sanitizeMoney(
            data.totalFee !== undefined ? data.totalFee : existing.totalFee
          );
          const nextReceived = resolveReceivedAmount({ ...existing, ...data });
          return nextTotal > 0 && nextReceived < nextTotal;
        })()
    );
    const isDeletingPaidVoucher = Boolean(
      existing && data.isDeleted === true && existingReceived > 0
    );

    const allowedSyncKeys = new Set([
      'baseFee',
      'concessionType',
      'concessionAmount',
      'lateFine',
      'totalFee',
      'balance',
      'status',
      'studentName',
      'classId',
      'className',
    ]);
    const dataKeys = Object.keys(data);
    const hasOnlyProfileSyncKeys =
      isUnpaidProfileOrMetaSync &&
      dataKeys.length > 0 &&
      dataKeys.every((k) => allowedSyncKeys.has(k));

    let isAuthoritativeStudentProfileSync = false;
    if (hasOnlyProfileSyncKeys && existing && hasUserPermission(activeUser as User, 'users.edit')) {
      const stu = reactiveStore
        .getCollection<User>('users', activeTenantId)
        .find(
          (u) =>
            u.id === existing.studentId &&
            u.role === 'student' &&
            assertTenantIsolation(u.tenantId, activeTenantId)
        );
      if (stu) {
        const hasStuMonthly =
          stu.monthlyFee !== undefined &&
          stu.monthlyFee !== null &&
          Number.isFinite(Number(stu.monthlyFee)) &&
          Number(stu.monthlyFee) >= 0;
        const expectedBase = hasStuMonthly
          ? sanitizeMoney(stu.monthlyFee)
          : sanitizeMoney(existing.baseFee ?? existing.totalFee ?? 0);
        const expectedDiscount =
          stu.discountType !== undefined && stu.discountType !== null
            ? String(stu.discountType).trim() || 'None'
            : String(existing.concessionType || 'None').trim() || 'None';
        const expectedLateFine = sanitizeMoney(
          data.lateFine !== undefined ? data.lateFine : (existing.lateFine ?? 0)
        );
        const recalc = recalculateFeeWithDiscountAndFine({
          baseFee: expectedBase,
          discountType: expectedDiscount,
          paid: 0,
          lateFine: expectedLateFine,
        });
        const expectedTotal = recalc.totalFee;
        const matchesStudentTotals =
          (data.baseFee === undefined ||
            Math.abs(sanitizeMoney(data.baseFee) - expectedBase) <= 0.005) &&
          (data.totalFee === undefined ||
            Math.abs(sanitizeMoney(data.totalFee) - expectedTotal) <= 0.005) &&
          (data.balance === undefined ||
            Math.abs(sanitizeMoney(data.balance) - recalc.balance) <= 0.005) &&
          (data.concessionAmount === undefined ||
            Math.abs(sanitizeMoney(data.concessionAmount) - recalc.concessionAmount) <= 0.005);
        if (matchesStudentTotals) {
          isAuthoritativeStudentProfileSync = true;
        }
      }
    }

    const isWaiveOrDiscount = Boolean(
      (data.concessionAmount !== undefined &&
        Number(data.concessionAmount) > Number(existing?.concessionAmount ?? 0)) ||
        (data.totalFee !== undefined &&
          existing &&
          Number(data.totalFee) < Number(existing.totalFee)) ||
        (data.lateFine !== undefined &&
          existing &&
          Number(data.lateFine) < Number(existing.lateFine ?? 0)) ||
        (data.discountType !== undefined &&
          existing &&
          data.discountType !== (existing as any).discountType) ||
        isMarkingPaidDirectlyWithoutLedger ||
        isDeletingPaidVoucher
    );
    if (!isAuthoritativeStudentProfileSync) {
      if (isWaiveOrDiscount && !hasWaive) {
        throw new Error('Permission denied: missing "fees.waive" capability to waive, discount, force-pay, or delete a paid fee voucher.');
      }
      if (!hasUserPermission(activeUser as User, 'fees.collect') && !isWaiveOrDiscount) {
        throw new Error('Permission denied: missing "fees.collect" capability to modify fee records.');
      }
    }
  }

  if (data.payments && data.payments.length > 0) {
    const latestPay = data.payments[data.payments.length - 1];
    assertLedgerDateOpenForTenant(toLocalYmd(latestPay?.date || todayLocalYmd()), activeTenantId);
  } else if (data.isDeleted === true) {
    assertLedgerDateOpenForTenant(todayLocalYmd(), activeTenantId);
    if (existing) {
      const latestExistingPay =
        existing.payments && existing.payments.length > 0
          ? existing.payments[existing.payments.length - 1]
          : undefined;
      assertLedgerDateOpenForTenant(
        toLocalYmd(latestExistingPay?.date || existing.createdAt),
        activeTenantId
      );
    }
  } else if (!isUnpaidProfileOrMetaSync) {
    assertLedgerDateOpenForTenant(todayLocalYmd(), activeTenantId);
  }

  return executeLocalWrite<FeeRecord>('feeRecords', 'PATCH', data, id);
};
export const addPaymentToFeeRecord = async (
  feeId: string,
  amount: number,
  receiptNo: string,
  method: 'cash' | 'bank' | 'online' | 'cheque' = 'cash',
  receivedBy: string = 'Accountant'
) => {
  assertWriteRoleAllowed('feeRecords');
  const activeUser = getActiveAuthUser();
  if (activeUser && !hasUserPermission(activeUser as User, 'fees.collect')) {
    throw new Error('Permission denied: missing "fees.collect" capability to collect fee payments.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payment amount must be a positive finite number.');
  }
  const activeTenantId = getActiveTenantId();
  const closings = reactiveStore
    .getCollection<DailyClosing>('dailyClosings', activeTenantId)
    .filter((c) => assertTenantIsolation(c.tenantId, activeTenantId));
  assertDateNotClosed(todayLocalYmd(), closings);

  const fee = await fetchAPI<FeeRecord>(`/feeRecords/${feeId}`);
  if (!fee || fee.isDeleted) throw new Error('Fee record not found');

  const normalizedReceipt = String(receiptNo || '').trim();
  if (normalizedReceipt) {
    const existingReceipt = (fee.payments || []).some(
      (p) => String(p?.receiptNo || '').trim().toLowerCase() === normalizedReceipt.toLowerCase()
    );
    if (existingReceipt) {
      throw new Error(`Duplicate receipt number "${normalizedReceipt}" already exists on this voucher.`);
    }
  }

  const safeAmount = roundMoney(amount);
  // Single source of truth: derive currentPaid from payments[] ledger instead of stale fee.paid
  const currentPaid = resolveReceivedAmount(fee);
  const currentTotal = roundMoney(sanitizeMoney(fee.totalFee));
  const currentBalance = roundMoney(Math.max(0, currentTotal - currentPaid));
  if (safeAmount > currentBalance) {
    throw new Error(`Payment amount (${safeAmount}) exceeds remaining fee balance (${currentBalance}).`);
  }

  const payments = [
    ...(fee.payments || []),
    { id: `pay-${Date.now()}`, amount: safeAmount, date: new Date().toISOString(), method, receiptNo: normalizedReceipt, receivedBy }
  ];
  const paid = resolveReceivedAmount({ ...fee, payments });
  const balance = roundMoney(Math.max(0, currentTotal - paid));
  const status = balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  return updateFeeRecord(feeId, { paid, balance, status, payments, paymentMode: method === 'cash' ? 'cash' : 'bank' });
};
export const softDeleteFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: true });
export const restoreFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: false });
export const getRevenueLeakage = (feeRecords: FeeRecord[]) => feeRecords.filter(f => !f.isDeleted).reduce((sum, f) => sum + (f.balance || 0), 0);
export const getOverdueRecords = (feeRecords: FeeRecord[], refYmd?: string) =>
  feeRecords.filter((f) => isFeeOverdue(f, refYmd));

function toLocalYmd(rawDate?: string): string {
  if (!rawDate) return todayLocalYmd();
  const trimmed = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? todayLocalYmd() : todayLocalYmd(parsed);
}

export function resolveOperationalFeeIncomeCode(fee: FeeRecord): string {
  if (isAdvanceFeeRecord(fee)) return '2120';
  if (fee.feeType === 'admission' || fee.feeType === 'annual') return '4200';
  if (fee.feeType === 'exam') return '4300';
  if (fee.feeType === 'other' || fee.feeType === 'transport') return '4400';
  return '4100';
}

export function resolveOperationalExpenseCode(category?: string): string {
  switch ((category || '').trim().toLowerCase()) {
    case 'salary':
    case 'teachers_pay':
      return '5100';
    case 'building_rent':
      return '5200';
    case 'electricity':
    case 'water':
    case 'utilities':
      return '5300';
    case 'maintenance':
      return '5400';
    case 'entertainment':
    case 'events':
      return '5500';
    case 'supplies':
      return '5600';
    case 'transport':
      return '5700';
    default:
      return '5500';
  }
}

function collectSeenIdempotencyKeys(bundle: ErpAccountingBundle): Set<string> {
  const keys = new Set<string>();
  for (const je of bundle.journalEntries) {
    if (je.idempotency_key) keys.add(je.idempotency_key);
  }
  return keys;
}

function computePriorNonAdvancePaid(
  fee: FeeRecord,
  amt: number,
  receiptNo: string,
  paymentId?: string
): number {
  const payments = fee.payments;
  if (payments && payments.length > 0) {
    const matchIdx = payments.findIndex(
      (p) => (paymentId && p.id === paymentId) || (receiptNo && p.receiptNo === receiptNo)
    );
    if (matchIdx >= 0) {
      let prior = 0;
      for (let i = 0; i < matchIdx; i++) {
        if (payments[i].method !== 'advance') {
          prior += sanitizeMoney(payments[i].amount);
        }
      }
      return roundMoney(prior);
    }
  }
  return roundMoney(Math.max(0, sanitizeMoney(fee.paid) - amt));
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
  paymentId?: string;
  preloadedBundle?: ErpAccountingBundle;
  seenIdemKeys?: Set<string>;
}): Promise<boolean> {
  const amt = roundMoney(sanitizeMoney(params.amount));
  if (amt <= 0) return false;
  const isAdvanceDeposit = isAdvanceFeeRecord(params.fee);
  const isAdvanceApplied = params.method === 'advance';
  if (isAdvanceApplied && isAdvanceDeposit) {
    return false;
  }

  try {
    const tenantId = normalizeTenantId(params.tenantId || params.fee.tenantId || getActiveTenantId());
    if (tenantId === SUPERADMIN_TENANT_ID) return false;
    const bundle = params.preloadedBundle ?? (await fetchAccountingBundle(tenantId));
    const seenKeys = params.seenIdemKeys ?? collectSeenIdempotencyKeys(bundle);

    const receiptNo = params.receiptNo || params.fee.voucherNo || params.fee.id;
    const idempotencyKey =
      params.idempotencyKey ||
      (isAdvanceApplied
        ? `op-fee-apply-adv-${params.paymentId || receiptNo}-${params.fee.id}`
        : `op-fee-${receiptNo}-${params.fee.id}`);

    const candidateKeys = [
      idempotencyKey,
      ...(params.paymentId
        ? [
            `op-fee-${params.paymentId}-${params.fee.id}`,
            `op-fee-apply-adv-${params.paymentId}-${params.fee.id}`,
          ]
        : []),
      `op-fee-${receiptNo}-${params.fee.id}`,
      `op-fam-${receiptNo}-${params.fee.id}`,
      `op-fam-adv-${receiptNo}-${params.fee.id}`,
      ...(isAdvanceDeposit ? [`op-fee-adv-${receiptNo}-${params.fee.id}`] : []),
      ...(isAdvanceApplied ? [`op-fee-apply-adv-${receiptNo}-${params.fee.id}`] : []),
    ];
    if (candidateKeys.some((k) => seenKeys.has(k))) {
      return false;
    }

    // Prevent double-posting payments that were already restored via an active op-fee-restore-* JE
    const isExplicitRestore = idempotencyKey.startsWith('op-fee-restore-');
    if (!isExplicitRestore) {
      const restorePrefixes = [
        ...(params.paymentId ? [`op-fee-restore-${params.paymentId}-${params.fee.id}-`] : []),
        ...(!params.paymentId ? [`op-fee-restore-${params.fee.id}-`] : []),
      ];
      if (restorePrefixes.length > 0) {
        const hasActiveRestoreJe = bundle.journalEntries.some(
          (je) =>
            je.status !== 'reversed' &&
            Boolean(je.idempotency_key) &&
            restorePrefixes.some((prefix) => je.idempotency_key!.startsWith(prefix))
        );
        if (hasActiveRestoreJe) {
          return false;
        }
      }
    }

    const debitCode = isAdvanceApplied ? '2120' : params.method === 'cash' ? '1110' : '1120';
    const creditCode = resolveOperationalFeeIncomeCode(params.fee);
    const debitAcc =
      bundle.accounts.find((a) => a.code === debitCode && a.is_active) ||
      bundle.accounts.find((a) => (isAdvanceApplied ? a.account_type === 'liability' : a.account_type === 'asset') && a.is_active);
    const creditAcc =
      bundle.accounts.find((a) => a.code === creditCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'income' && a.is_active);
    if (!debitAcc || !creditAcc) return false;

    // Split late fine portion to 4300 Exam & Late Fine Income when applicable
    const lateFine = !isAdvanceDeposit ? roundMoney(sanitizeMoney(params.fee.lateFine)) : 0;
    const fineAcc =
      lateFine > 0 && creditCode !== '4300'
        ? bundle.accounts.find((a) => a.code === '4300' && a.is_active)
        : undefined;

    let finePortion = 0;
    let principalPortion = amt;
    if (fineAcc && lateFine > 0) {
      // Allocate tuition/principal FIRST, then late fine from remaining payment
      // so waiving a fine never leaves principal revenue understated.
      const feeTotal = roundMoney(sanitizeMoney(params.fee.totalFee));
      const principalTotal = roundMoney(Math.max(0, feeTotal - lateFine));
      const priorPaid = computePriorNonAdvancePaid(params.fee, amt, receiptNo, params.paymentId);
      const remainingPrincipal = roundMoney(Math.max(0, principalTotal - priorPaid));
      principalPortion = roundMoney(Math.min(amt, remainingPrincipal));
      const remainderAfterPrincipal = roundMoney(Math.max(0, amt - principalPortion));
      const priorFinePaid = roundMoney(Math.max(0, priorPaid - principalTotal));
      const remainingFine = roundMoney(Math.max(0, lateFine - priorFinePaid));
      finePortion = roundMoney(Math.min(remainderAfterPrincipal, remainingFine));
      const unallocated = roundMoney(Math.max(0, amt - principalPortion - finePortion));
      if (unallocated > 0) {
        principalPortion = roundMoney(principalPortion + unallocated);
      }
    }

    const creditLines: Array<{
      account_id: string;
      debit: number;
      credit: number;
      description: string;
      student_id: string;
    }> = [];
    if (principalPortion > 0) {
      creditLines.push({
        account_id: creditAcc.id,
        debit: 0,
        credit: principalPortion,
        description: `${params.fee.feeType} fee - ${params.fee.studentName}`,
        student_id: params.fee.studentId,
      });
    }
    if (finePortion > 0 && fineAcc) {
      creditLines.push({
        account_id: fineAcc.id,
        debit: 0,
        credit: finePortion,
        description: `Late Fine - ${params.fee.studentName}`,
        student_id: params.fee.studentId,
      });
    }

    const entryDate = toLocalYmd(params.paymentDate);
    const jeRes = await postJournalEntry(tenantId, {
      entryDate,
      sourceType: isAdvanceApplied ? 'fee_advance_applied' : isAdvanceDeposit ? 'fee_advance' : 'fee_payment',
      sourceId: params.fee.id,
      description: isAdvanceApplied
        ? `Advance Applied ${receiptNo} - ${params.fee.studentName} (${params.fee.month} ${params.fee.year})`
        : `Fee Collection ${receiptNo} - ${params.fee.studentName} (${params.fee.month} ${params.fee.year})`,
      reference: receiptNo,
      createdBy: params.receivedBy || params.fee.recordedBy || 'Accountant',
      idempotencyKey,
      lines: [
        {
          account_id: debitAcc.id,
          debit: amt,
          credit: 0,
          description: isAdvanceApplied
            ? `Advance credit applied ${receiptNo}`
            : `${params.method.toUpperCase()} receipt ${receiptNo}`,
          student_id: params.fee.studentId,
        },
        ...creditLines,
      ],
    });
    seenKeys.add(idempotencyKey);
    if (params.preloadedBundle) {
      bundle.journalEntries.push({
        id: jeRes.id,
        tenant_id: tenantId,
        entry_no: jeRes.entry_no,
        entry_date: entryDate,
        period_id: null,
        source_type: isAdvanceApplied ? 'fee_advance_applied' : isAdvanceDeposit ? 'fee_advance' : 'fee_payment',
        source_id: params.fee.id,
        description: '',
        reference: receiptNo,
        status: 'posted',
        reversal_of_id: null,
        reversed_by: null,
        reversed_at: null,
        idempotency_key: idempotencyKey,
        created_by: params.receivedBy || 'Accountant',
        posted_by: params.receivedBy || 'Accountant',
        posted_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    return true;
  } catch (err) {
    console.warn(
      '[ERP] recordFeeCollectionToErp failed:',
      err instanceof Error ? err.message : err
    );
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
  preloadedBundle?: ErpAccountingBundle;
  seenIdemKeys?: Set<string>;
}): Promise<boolean> {
  const { expense } = params;
  const amt = roundMoney(sanitizeMoney(expense?.amount));
  if (!expense || expense.isDeleted || amt <= 0) return false;
  const approvedByNorm = String(expense.approvedBy || '').trim().toLowerCase();
  const approvalStatusNorm = String((expense as any).approvalStatus || '').trim().toLowerCase();
  if (approvedByNorm === 'rejected' || approvalStatusNorm === 'rejected') {
    return false;
  }
  try {
    const tenantId = normalizeTenantId(params.tenantId || expense.tenantId || getActiveTenantId());
    if (tenantId === SUPERADMIN_TENANT_ID) return false;
    const bundle = params.preloadedBundle ?? (await fetchAccountingBundle(tenantId));
    const seenKeys = params.seenIdemKeys ?? collectSeenIdempotencyKeys(bundle);
    const idempotencyKey = `op-exp-${expense.receiptNo || expense.id}`;
    if (
      seenKeys.has(idempotencyKey) ||
      bundle.expenseEntries.some(
        (ee) => ee.description && ee.description.includes(`[op:${expense.id}]`)
      )
    ) {
      return false;
    }

    const isContra = Boolean(expense.isContra || isContraTransfer(expense.category));
    const entryDate = toLocalYmd(expense.date);

    if (isContra) {
      const cashAcc = bundle.accounts.find((a) => a.code === '1110');
      const bankAcc = bundle.accounts.find((a) => a.code === '1120');
      if (!cashAcc || !bankAcc) return false;
      const catLower = (expense.category || '').trim().toLowerCase();
      const cashToBank =
        expense.contraDirection === 'cash_to_bank' ||
        catLower === 'bank_deposit' ||
        catLower === 'bank deposit' ||
        catLower === 'cash deposit' ||
        catLower === 'cash_deposit';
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
      seenKeys.add(idempotencyKey);
      return true;
    }

    const expCode = resolveOperationalExpenseCode(expense.category);
    const expAcc =
      bundle.accounts.find((a) => a.code === expCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'expense' && a.is_active);
    if (!expAcc) return false;

    const threshold = bundle.settings?.expense_approval_threshold ?? 25000;
    const isPendingApproval =
      approvedByNorm === 'pending' ||
      approvedByNorm === 'pending approval' ||
      approvalStatusNorm === 'pending' ||
      approvalStatusNorm === 'pending approval';
    const isPending = isPendingApproval || (amt > threshold && !params.isAdmin);
    if (isPending) {
      const createdEntry = await recordExpenseWithJournal(tenantId, {
        expenseDate: entryDate,
        expenseAccountId: expAcc.id,
        amount: amt,
        paymentMethod: expense.paymentMethod === 'cash' ? 'cash' : 'bank',
        title: `${expense.paidTo || expense.category}: ${expense.description}`.slice(0, 120),
        description: `${expense.description} [op:${expense.id}]`,
        createdBy: expense.recordedBy || 'Accountant',
        isAdmin: false,
        forcePending: isPendingApproval,
      });
      if (params.preloadedBundle) {
        bundle.expenseEntries.push(createdEntry);
      }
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
    seenKeys.add(idempotencyKey);
    return true;
  } catch (err) {
    console.warn(
      '[ERP] recordExpenseToErp failed:',
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

/**
 * Idempotently bridges all unsynced operational FeeRecords and Expenses into the ERP General Ledger
 * using a single preloaded bundle (zero N+1 queries).
 */
export async function syncOperationsToErpGl(
  tenantIdParam?: string,
  actorName: string = 'Accountant'
): Promise<{ syncedFees: number; syncedExpenses: number; skipped: number }> {
  const tenantId = normalizeTenantId(tenantIdParam || getActiveTenantId());
  if (tenantId === SUPERADMIN_TENANT_ID) {
    return { syncedFees: 0, syncedExpenses: 0, skipped: 0 };
  }

  const launchConfig = getFinanceLaunchConfig(getTenantRecordById(tenantId));
  const allFees = reactiveStore
    .getCollection<FeeRecord>('feeRecords', tenantId)
    .filter(
      (f) =>
        !f.isDeleted &&
        assertTenantIsolation(f.tenantId, tenantId) &&
        isFeeRecordOnOrAfterLaunch(f, launchConfig)
    );
  const allExpenses = reactiveStore
    .getCollection<Expense>('expenses', tenantId)
    .filter(
      (e) =>
        !e.isDeleted &&
        assertTenantIsolation(e.tenantId, tenantId) &&
        isExpenseOnOrAfterLaunch(e, launchConfig)
    );

  const bundle = await fetchAccountingBundle(tenantId);
  const seenIdemKeys = collectSeenIdempotencyKeys(bundle);

  let syncedFees = 0;
  let syncedExpenses = 0;
  let skipped = 0;

  for (const fee of allFees) {
    if (fee.payments && fee.payments.length > 0) {
      for (const p of fee.payments) {
        if (sanitizeMoney(p.amount) <= 0 || (p.method === 'advance' && isAdvanceFeeRecord(fee))) {
          skipped += 1;
          continue;
        }
        const ok = await recordFeeCollectionToErp({
          tenantId,
          fee,
          amount: p.amount,
          method: p.method,
          receiptNo: p.receiptNo || fee.voucherNo || fee.id,
          paymentDate: toLocalYmd(p.date || fee.createdAt),
          receivedBy: p.receivedBy || actorName,
          paymentId: p.id,
          idempotencyKey:
            p.method === 'advance'
              ? `op-fee-apply-adv-${p.id}-${fee.id}`
              : `op-fee-${p.id}-${fee.id}`,
          preloadedBundle: bundle,
          seenIdemKeys,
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
        paymentDate: toLocalYmd(fee.createdAt),
        receivedBy: fee.recordedBy || actorName,
        preloadedBundle: bundle,
        seenIdemKeys,
      });
      if (ok) syncedFees += 1;
      else skipped += 1;
    }
  }

  const activeSyncUser = getActiveAuthUser();
  const callerIsAdmin = Boolean(
    activeSyncUser &&
      ['superadmin', 'admin', 'principal'].includes(String(activeSyncUser.role).toLowerCase())
  );
  for (const exp of allExpenses) {
    const ok = await recordExpenseToErp({
      tenantId,
      expense: exp,
      isAdmin: callerIsAdmin,
      preloadedBundle: bundle,
      seenIdemKeys,
    });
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
export const createExpense = async (data: Omit<Expense, 'id'>) => {
  assertWriteRoleAllowed('expenses', { method: 'POST', payload: data });
  assertLedgerDateOpenForTenant(toLocalYmd(data.date || data.createdAt || todayLocalYmd()));
  return executeLocalWrite<Expense>('expenses', 'POST', data);
};
export const updateExpense = async (id: string, data: Partial<Expense>) => {
  assertWriteRoleAllowed('expenses', { method: 'PATCH', payload: data, resourceId: id });
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<Expense>('expenses', activeTenantId)
    .find((e) => e.id === id && assertTenantIsolation(e.tenantId, activeTenantId));

  assertLedgerDateOpenForTenant(
    toLocalYmd(data.date || existing?.date || existing?.createdAt || todayLocalYmd()),
    activeTenantId
  );
  if (data.date && existing?.date && toLocalYmd(data.date) !== toLocalYmd(existing.date)) {
    assertLedgerDateOpenForTenant(toLocalYmd(existing.date), activeTenantId);
  }
  if (data.isDeleted === true) {
    assertLedgerDateOpenForTenant(todayLocalYmd(), activeTenantId);
  }

  return executeLocalWrite<Expense>('expenses', 'PATCH', data, id);
};
export const deleteExpense = async (id: string) => {
  assertWriteRoleAllowed('expenses', { method: 'DELETE', resourceId: id });
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<Expense>('expenses', activeTenantId)
    .find((e) => e.id === id && assertTenantIsolation(e.tenantId, activeTenantId));
  assertLedgerDateOpenForTenant(
    toLocalYmd(existing?.date || existing?.createdAt || todayLocalYmd()),
    activeTenantId
  );
  return executeLocalWrite<void>('expenses', 'DELETE', undefined, id);
};
export const softDeleteExpense = (id: string) => updateExpense(id, { isDeleted: true });
export const restoreExpense = (id: string) => updateExpense(id, { isDeleted: false });

export const recordContraTransfer = async (data: {
  direction: 'cash_to_bank' | 'bank_to_cash';
  amount: number;
  remarks: string;
  recordedBy: string;
}) => {
  assertWriteRoleAllowed('expenses');
  const amt = roundMoney(data.amount);
  if (!Number.isFinite(data.amount) || amt <= 0) {
    throw new Error('Contra transfer amount must be a positive finite number.');
  }
  const activeTenantId = getActiveTenantId();
  const closings = reactiveStore
    .getCollection<DailyClosing>('dailyClosings', activeTenantId)
    .filter((c) => assertTenantIsolation(c.tenantId, activeTenantId));
  const todayYmd = todayLocalYmd();
  assertDateNotClosed(todayYmd, closings);

  const voucherNo = `BLS-TRN-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`;
  const isCashToBank = data.direction === 'cash_to_bank';
  return createExpense({
    date: todayYmd,
    category: isCashToBank ? 'bank_deposit' : 'cash_withdrawal',
    amount: amt,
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
export const saveDailyClosing = async (data: DailyClosing) => {
  assertWriteRoleAllowed('dailyClosings', {
    method: 'POST',
    payload: data,
    resourceId: data?.id,
  });
  const activeTenantId = getActiveTenantId();
  const targetDate = toLocalYmd(data?.dateString || todayLocalYmd());
  const existingClosed = reactiveStore
    .getCollection<DailyClosing>('dailyClosings', activeTenantId)
    .find(
      (c) =>
        assertTenantIsolation(c.tenantId, activeTenantId) &&
        c.isClosed === true &&
        ((data?.id && c.id === data.id) || (c.dateString && toLocalYmd(c.dateString) === targetDate))
    );
  if (existingClosed) {
    const activeUser = getActiveAuthUser();
    if (
      !activeUser ||
      (activeUser.role !== 'admin' &&
        activeUser.role !== 'principal' &&
        activeUser.role !== 'superadmin')
    ) {
      throw new Error(
        `Access denied: Daily register for ${targetDate} is already closed. Only Admin, Principal, or SuperAdmin can overwrite a closed day.`
      );
    }
  }
  return executeLocalWrite<DailyClosing>('dailyClosings', 'POST', data);
};
export const reopenDailyClosing = async (id: string) => {
  assertWriteRoleAllowed('dailyClosings', {
    method: 'PATCH',
    payload: { isClosed: false },
    resourceId: id,
  });
  const activeUser = getActiveAuthUser();
  if (
    activeUser &&
    activeUser.role !== 'admin' &&
    activeUser.role !== 'superadmin' &&
    activeUser.role !== 'principal'
  ) {
    throw new Error(
      'Access denied: Only Admin, Principal, or SuperAdmin can reopen a closed daily register.'
    );
  }
  return executeLocalWrite<DailyClosing>('dailyClosings', 'PATCH', { isClosed: false }, id);
};

// Activity Logs API
export const getAllActivityLogs = () => fetchAPI<ActivityLogEntry[]>('/activityLogs');
export const recordActivityLog = async (entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>) =>
  executeLocalWrite<ActivityLogEntry>('activityLogs', 'POST', {
    ...entry,
    timestamp: new Date().toISOString(),
  });

// Bulk Class Promotion, Demotion & Annual Session Rollover
export const bulkPromoteClassWithRollover = async (params: {
  sourceClassId: string;
  targetClassId: string;
  applyAnnualCharges?: boolean;
  annualChargeAmount?: number;
  recordedBy: string;
  recordedByRole?: string;
  direction?: 'promote' | 'demote';
}) => {
  assertWriteRoleAllowed('users');
  const direction = params.direction ?? 'promote';
  const isDemote = direction === 'demote';
  if (!params.sourceClassId?.trim() || !params.targetClassId?.trim()) {
    throw new Error('Both source and target classes are required for bulk class rollover.');
  }
  if (params.sourceClassId.trim() === params.targetClassId.trim()) {
    throw new Error('Source and target classes must be different for bulk class rollover.');
  }
  if (
    params.annualChargeAmount !== undefined &&
    (!Number.isFinite(Number(params.annualChargeAmount)) || Number(params.annualChargeAmount) < 0)
  ) {
    throw new Error('Annual charge amount must be a finite non-negative number.');
  }

  const allUsers = await getAllUsers();
  const students = allUsers.filter(
    (u) =>
      u.role === 'student' &&
      u.classId === params.sourceClassId &&
      u.status === 'active' &&
      !u.isArchived &&
      (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
  );
  const allClasses = await getAllClasses();
  const sourceClass = allClasses.find((c) => c.id === params.sourceClassId);
  const targetClass = allClasses.find((c) => c.id === params.targetClassId);
  if (!sourceClass) {
    throw new Error(`Source class "${params.sourceClassId}" does not exist.`);
  }
  if (!targetClass) {
    throw new Error(`Target class "${params.targetClassId}" does not exist.`);
  }
  const activeActor = getActiveAuthUser();
  const realActorRole = activeActor?.role || params.recordedByRole || 'admin';
  const shouldBillAnnual = !isDemote && Boolean(params.applyAnnualCharges);

  const targetClassLabel = targetClass
    ? targetClass.section
      ? `${targetClass.name} (${targetClass.section})`
      : targetClass.name
    : isDemote
      ? 'Demoted Class'
      : 'Promoted Class';

  const allFeeRecords = await getAllFeeRecords();
  const pendingFeesByStudentId = new Map<string, FeeRecord[]>();
  for (const fee of allFeeRecords) {
    if (fee.isDeleted || isAdvanceFeeRecord(fee)) continue;
    if (fee.status === 'pending' || fee.status === 'overdue' || fee.status === 'partial') {
      const list = pendingFeesByStudentId.get(fee.studentId);
      if (list) list.push(fee);
      else pendingFeesByStudentId.set(fee.studentId, [fee]);
    }
  }

  const targetDefaultFee =
    targetClass?.defaultMonthlyFee !== undefined &&
    targetClass.defaultMonthlyFee !== null &&
    Number.isFinite(Number(targetClass.defaultMonthlyFee))
      ? Number(targetClass.defaultMonthlyFee)
      : undefined;
  const sourceDefaultFee =
    sourceClass?.defaultMonthlyFee !== undefined &&
    sourceClass.defaultMonthlyFee !== null &&
    Number.isFinite(Number(sourceClass.defaultMonthlyFee))
      ? Number(sourceClass.defaultMonthlyFee)
      : undefined;

  for (const s of students) {
    const userPatch: Partial<User> = { classId: params.targetClassId };
    if (targetDefaultFee !== undefined) {
      if (s.monthlyFee == null || (sourceDefaultFee !== undefined && Number(s.monthlyFee) === sourceDefaultFee)) {
        userPatch.monthlyFee = targetDefaultFee;
      } else if (sourceDefaultFee && sourceDefaultFee > 0 && Number.isFinite(Number(s.monthlyFee))) {
        const ratio = Number(s.monthlyFee) / sourceDefaultFee;
        userPatch.monthlyFee = Math.round(targetDefaultFee * ratio);
      }
    }
    await updateUser(s.id, userPatch);

    const pendingStudentFees = pendingFeesByStudentId.get(s.id) || [];
    for (const fee of pendingStudentFees) {
      const feePatch: Partial<FeeRecord> = {};
      if (fee.classId !== params.targetClassId || fee.className !== targetClassLabel) {
        feePatch.classId = params.targetClassId;
        feePatch.className = targetClassLabel;
      }
      const received = resolveReceivedAmount(fee);
      const hasPayments =
        Array.isArray(fee.payments) && fee.payments.some((p) => Number(p?.amount) !== 0);
      const feeType = String(fee.feeType || 'monthly').trim().toLowerCase();
      if (userPatch.monthlyFee !== undefined && feeType === 'monthly' && received <= 0.005 && !hasPayments) {
        const nextDiscount = String(s.discountType || fee.concessionType || 'None').trim() || 'None';
        const existingFine = sanitizeMoney(fee.lateFine ?? 0);
        const recalc = recalculateFeeWithDiscountAndFine({
          baseFee: sanitizeMoney(userPatch.monthlyFee),
          discountType: nextDiscount,
          paid: 0,
          lateFine: existingFine,
        });
        const nextLateFine = recalc.discountedBase <= 0 ? 0 : existingFine;
        feePatch.baseFee = recalc.baseFee;
        feePatch.concessionType = nextDiscount;
        feePatch.concessionAmount = recalc.concessionAmount;
        feePatch.lateFine = nextLateFine;
        feePatch.totalFee = recalc.totalFee;
        feePatch.balance = recalc.balance;
        feePatch.status =
          fee.status === 'overdue' && recalc.balance > 0.005 ? 'overdue' : recalc.status;
      }
      if (Object.keys(feePatch).length > 0) {
        await updateFeeRecord(fee.id, feePatch);
      }
    }

    if (shouldBillAnnual && (params.annualChargeAmount || s.annualCharges || 0) > 0) {
      const currentYear = String(new Date().getFullYear());
      const existingStudentFees = allFeeRecords.filter((fee) => fee.studentId === s.id);
      if (!hasAnnualChargeBilledForYear(existingStudentFees, currentYear)) {
        const amt = params.annualChargeAmount || s.annualCharges || 0;
        await createFeeRecord({
          studentId: s.id,
          studentName: s.name,
          classId: params.targetClassId,
          className: targetClassLabel,
          feeType: 'annual',
          baseFee: amt,
          totalFee: amt,
          paid: 0,
          balance: amt,
          dueDate: todayLocalYmd(new Date(Date.now() + 15 * 86400000)),
          status: 'pending',
          month: new Date().toLocaleString('en-US', { month: 'long' }),
          year: currentYear,
          payments: [],
          recordedBy: params.recordedBy,
          description: `Annual Session Charges (${currentYear})`,
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  const sourceLabel = sourceClass ? `${sourceClass.name} ${sourceClass.section}` : params.sourceClassId;
  const targetLabel = targetClass ? `${targetClass.name} ${targetClass.section}` : params.targetClassId;

  await recordActivityLog({
    action: isDemote
      ? `Bulk Class Demotion: Moved ${students.length} students from ${sourceLabel} to ${targetLabel}`
      : `Bulk Class Promotion: Moved ${students.length} students from ${sourceLabel} to ${targetLabel}${shouldBillAnnual ? ' with Annual Charges Rollover' : ''}`,
    user: params.recordedBy,
    role: realActorRole,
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
export const createAnnouncement = async (data: Omit<Announcement, 'id'>) => executeLocalWrite<Announcement>('announcements', 'POST', data);
export const updateAnnouncement = async (id: string, data: Partial<Announcement>) => executeLocalWrite<Announcement>('announcements', 'PATCH', data, id);
export const deleteAnnouncement = async (id: string) => executeLocalWrite<void>('announcements', 'DELETE', undefined, id);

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
function validateAttendancePayload(
  data: { classId?: string; date?: string; records?: StudentAttendance[]; isLocked?: boolean },
  activeTenantId: string,
  requireNonEmptyRecords: boolean
): void {
  if (data.classId !== undefined && !String(data.classId).trim()) {
    throw new Error('Validation failed: attendance classId cannot be empty.');
  }
  if (requireNonEmptyRecords && (!data.classId || !String(data.classId).trim())) {
    throw new Error('Validation failed: attendance classId is required.');
  }
  if (requireNonEmptyRecords || data.date !== undefined) {
    if (!isValidCalendarYmd(data.date)) {
      throw new Error(
        `Validation failed: invalid attendance date "${String(data.date || '')}". Expected YYYY-MM-DD.`
      );
    }
    if (String(data.date).trim() > todayLocalYmd()) {
      throw new Error(
        `Validation failed: future attendance date "${String(data.date).trim()}" is not allowed.`
      );
    }
  }
  if (requireNonEmptyRecords || data.records !== undefined) {
    if (!Array.isArray(data.records)) {
      throw new Error('Validation failed: attendance records must be an array.');
    }
    const isTeacherAtt = data.classId === TEACHER_ATTENDANCE_MARKER;
    if (
      requireNonEmptyRecords &&
      data.records.length === 0 &&
      !isTeacherAtt &&
      data.isLocked !== false
    ) {
      throw new Error('Validation failed: cannot save empty attendance register.');
    }
    const tenantUsers = !isTeacherAtt
      ? reactiveStore
          .getCollection<User>('users', activeTenantId)
          .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId))
      : [];
    const userById = new Map<string, User>(tenantUsers.map((u) => [u.id, u]));
    const hasUsersDirectory = tenantUsers.length > 0;
    const seenStudentIds = new Set<string>();

    for (const rec of data.records) {
      const recStudentId = String(rec?.studentId || '').trim();
      if (!rec || typeof rec !== 'object' || !recStudentId) {
        throw new Error('Validation failed: every attendance entry must have a valid studentId.');
      }
      if (seenStudentIds.has(recStudentId)) {
        throw new Error(
          `Validation failed: duplicate studentId "${recStudentId}" in attendance register.`
        );
      }
      seenStudentIds.add(recStudentId);
      if (!ALLOWED_ATTENDANCE_STATUSES.has(String(rec.status || ''))) {
        throw new Error(
          `Validation failed: invalid attendance status "${String(rec.status || '')}" for student "${recStudentId}".`
        );
      }
      if (!isTeacherAtt && data.classId) {
        const knownUser = userById.get(recStudentId);
        if (!knownUser && hasUsersDirectory) {
          throw new Error(
            `Validation failed: unknown studentId "${recStudentId}" is not enrolled in this campus.`
          );
        }
        if (knownUser) {
          if (knownUser.role !== 'student') {
            throw new Error(
              `Validation failed: user "${recStudentId}" is not a student and cannot be marked in class attendance.`
            );
          }
          const uStatus = String(knownUser.status || '').trim().toLowerCase();
          const uLifecycle = String(knownUser.studentLifecycleStatus || '').trim().toLowerCase();
          if (
            knownUser.isArchived ||
            uStatus === 'inactive' ||
            uStatus === 'archived' ||
            uStatus === 'deleted' ||
            (uLifecycle && uLifecycle !== 'active')
          ) {
            throw new Error(
              `Validation failed: student "${knownUser.name || recStudentId}" is not Active (${knownUser.studentLifecycleStatus || knownUser.status || 'archived'}) and cannot be marked in attendance.`
            );
          }
          if (knownUser.classId && knownUser.classId !== data.classId) {
            throw new Error(
              `Validation failed: student "${knownUser.name || recStudentId}" does not belong to class "${data.classId}".`
            );
          }
        }
      }
    }
  }
}

export const createAttendance = async (data: Omit<AttendanceRecord, 'id'>) => {
  assertWriteRoleAllowed('attendance', { method: 'POST', payload: data });
  const activeTenantId = getActiveTenantId();
  validateAttendancePayload(data, activeTenantId, true);
  const existing = reactiveStore
    .getCollection<AttendanceRecord>('attendance', activeTenantId)
    .filter((a) => assertTenantIsolation(a.tenantId, activeTenantId))
    .find((a) => a.classId === data.classId && a.date === data.date);
  if (existing) {
    if (existing.isLocked !== false) {
      throw new Error('Attendance for this class and date has already been submitted and locked.');
    }
    const mergedByStudentId = new Map<string, StudentAttendance>();
    for (const r of existing.records || []) {
      if (r?.studentId) mergedByStudentId.set(r.studentId, r);
    }
    for (const r of data.records || []) {
      if (r?.studentId) mergedByStudentId.set(r.studentId, r);
    }
    const mergedRecords = Array.from(mergedByStudentId.values());
    return executeLocalWrite<AttendanceRecord>(
      'attendance',
      'PATCH',
      {
        ...data,
        records: mergedRecords,
        isLocked: data.isLocked ?? existing.isLocked ?? false,
        submittedAt: data.submittedAt || existing.submittedAt || new Date().toISOString(),
        ...(data.approvalStatus !== undefined || existing.approvalStatus !== undefined
          ? { approvalStatus: data.approvalStatus ?? existing.approvalStatus }
          : {}),
        ...(data.approvedBy !== undefined || existing.approvedBy !== undefined
          ? { approvedBy: data.approvedBy ?? existing.approvedBy }
          : {}),
        ...(data.approvedByName !== undefined || existing.approvedByName !== undefined
          ? { approvedByName: data.approvedByName ?? existing.approvedByName }
          : {}),
        ...(data.approvedAt !== undefined || existing.approvedAt !== undefined
          ? { approvedAt: data.approvedAt ?? existing.approvedAt }
          : {}),
        ...(data.parentReportSentAt !== undefined || existing.parentReportSentAt !== undefined
          ? { parentReportSentAt: data.parentReportSentAt ?? existing.parentReportSentAt }
          : {}),
        ...(data.windowClosedAt !== undefined || existing.windowClosedAt !== undefined
          ? { windowClosedAt: data.windowClosedAt ?? existing.windowClosedAt }
          : {}),
      },
      existing.id
    );
  }
  const deterministicId = `attendance_${activeTenantId}_${data.classId}_${data.date}`;
  return executeLocalWrite<AttendanceRecord>('attendance', 'POST', {
    ...data,
    id: deterministicId,
    isLocked: data.isLocked ?? true,
    submittedAt: data.submittedAt || new Date().toISOString(),
  });
};
export const updateAttendance = async (id: string, data: Partial<AttendanceRecord>) => {
  assertWriteRoleAllowed('attendance', { method: 'PATCH', payload: data, resourceId: id });
  const existing = await fetchAPI<AttendanceRecord>(`/attendance/${id}`);
  if (!existing) {
    throw new Error('Attendance record not found.');
  }
  const activeTenantId = getActiveTenantId();
  if (data.date !== undefined || data.records !== undefined || data.classId !== undefined) {
    validateAttendancePayload(
      {
        classId: data.classId ?? existing.classId,
        date: data.date ?? existing.date,
        records: data.records,
      },
      activeTenantId,
      false
    );
  }
  const activeUser = getActiveAuthUser();
  const canUnlock = activeUser
    ? !activeUser.isArchived &&
      activeUser.status !== 'inactive' &&
      hasUserPermission(activeUser as User, 'attendance.unlock')
    : false;
  const canApproveMeta = activeUser
    ? !activeUser.isArchived &&
      activeUser.status !== 'inactive' &&
      (hasUserPermission(activeUser as User, 'approvals.review') ||
        hasUserPermission(activeUser as User, 'attendance.unlock'))
    : true;
  const isApprovalMetaOnlyUpdate =
    data.records === undefined &&
    data.date === undefined &&
    data.classId === undefined &&
    data.isLocked === undefined &&
    (data.approvalStatus !== undefined ||
      data.approvedBy !== undefined ||
      data.approvedByName !== undefined ||
      data.approvedAt !== undefined ||
      data.parentReportSentAt !== undefined ||
      data.windowClosedAt !== undefined);
  let nextData: Partial<AttendanceRecord> = data;
  if (existing.isLocked !== false) {
    if (data.isLocked === false && canUnlock) {
      if (data.records !== undefined && data.approvalStatus === 'approved') {
        throw new Error(
          'Security error: cannot unlock, rewrite records, and approve an attendance register in one call. Unlock first, then update and approve separately.'
        );
      }
      if (data.approvalStatus === 'approved') {
        throw new Error(
          'Security error: cannot unlock and approve an attendance register in the same call. Approval must be a separate authorized action.'
        );
      }
      if (data.records !== undefined) {
        throw new Error(
          'Security error: cannot unlock and rewrite attendance records in the same call. Unlock first, then submit updated records.'
        );
      }
      // Transition cleanly out of approved state when unlocked
      if (existing.approvalStatus === 'approved' && data.approvalStatus === undefined) {
        nextData = { ...data, approvalStatus: 'pending_principal' };
      }
    } else if (isApprovalMetaOnlyUpdate && canApproveMeta) {
      // Authorized Principal/Admin approval metadata update on locked register
    } else {
      throw new Error('Attendance has already been submitted and locked. It cannot be edited.');
    }
  }
  return executeLocalWrite<AttendanceRecord>('attendance', 'PATCH', nextData, id);
};

// Exam Results API
export const getAllExamResults = () => fetchAPI<ExamResult[]>('/examResults');
export const getExamResultsByClass = async (classId: string) => {
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.classId === classId);
};
export const getExamResultsByStudent = async (studentId: string) => {
  assertParentStudentAccess(studentId);
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.studentId === studentId);
};
export const getExamResultById = (id: string) => fetchAPI<ExamResult>(`/examResults/${id}`);
export const createExamResult = async (data: Omit<ExamResult, 'id'>) => {
  assertWriteRoleAllowed('examResults', { method: 'POST', payload: data });
  validateDomainWritePayload('examResults', 'POST', data as Record<string, any>);
  const activeUser = getActiveAuthUser();
  const canPublish =
    !activeUser ||
    activeUser.role === 'admin' ||
    activeUser.role === 'superadmin' ||
    activeUser.role === 'principal';
  if (data.isPublished === true && !canPublish) {
    throw new Error('Access denied: only Admin or Principal can publish exam results.');
  }
  const normStudent = String(data.studentId || '').trim();
  const normSession = String(data.session || '').trim().toLowerCase();
  if (normStudent && normSession) {
    const activeTenantId = getActiveTenantId();
    const existingDup = reactiveStore
      .getCollection<ExamResult>('examResults', activeTenantId)
      .find(
        (r) =>
          assertTenantIsolation(r.tenantId, activeTenantId) &&
          String(r.studentId || '').trim() === normStudent &&
          String(r.session || '').trim().toLowerCase() === normSession
      );
    if (existingDup) {
      throw new Error(
        `Duplicate exam result: a result for student "${normStudent}" in session "${data.session}" already exists.`
      );
    }
  }
  return executeLocalWrite<ExamResult>('examResults', 'POST', data);
};
export const updateExamResult = async (id: string, data: Partial<ExamResult>) => {
  assertWriteRoleAllowed('examResults', { method: 'PATCH', payload: data, resourceId: id });
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<ExamResult>('examResults', activeTenantId)
    .find((r) => r.id === id && assertTenantIsolation(r.tenantId, activeTenantId));
  const activeUser = getActiveAuthUser();
  const canEditPublished =
    !activeUser ||
    activeUser.role === 'admin' ||
    activeUser.role === 'superadmin' ||
    activeUser.role === 'principal';
  if (existing?.isPublished === true && !canEditPublished) {
    throw new Error(
      'Access denied: published exam results cannot be modified by non-admin/non-principal users.'
    );
  }
  if (data.isPublished === true && activeUser && !canEditPublished) {
    throw new Error('Access denied: only Admin or Principal can publish exam results.');
  }
  const merged = existing ? { ...existing, ...data } : data;
  validateDomainWritePayload('examResults', 'PATCH', merged as Record<string, any>);
  if (existing && (data.studentId !== undefined || data.session !== undefined)) {
    const nextStudent = String(merged.studentId || '').trim();
    const nextSession = String(merged.session || '').trim().toLowerCase();
    if (nextStudent && nextSession) {
      const existingDup = reactiveStore
        .getCollection<ExamResult>('examResults', activeTenantId)
        .find(
          (r) =>
            r.id !== id &&
            assertTenantIsolation(r.tenantId, activeTenantId) &&
            String(r.studentId || '').trim() === nextStudent &&
            String(r.session || '').trim().toLowerCase() === nextSession
        );
      if (existingDup) {
        throw new Error(
          `Duplicate exam result: another result for student "${nextStudent}" in session "${merged.session}" already exists.`
        );
      }
    }
  }
  return executeLocalWrite<ExamResult>('examResults', 'PATCH', data, id);
};
export const deleteExamResult = async (id: string) => executeLocalWrite<void>('examResults', 'DELETE', undefined, id);

export const getAverageResultByClass = (examResults: ExamResult[], classes: Class[]) => {
  const statsByClass = new Map<string, { sumPct: number; count: number }>();
  for (const r of examResults) {
    let obt = 0;
    let tot = 0;
    for (const ex of r.exams || []) {
      obt += Number(ex.obtainedMarks) || 0;
      tot += Number(ex.totalMarks) || 0;
    }
    const pct = tot > 0 ? (obt / tot) * 100 : 0;
    const cur = statsByClass.get(r.classId);
    if (cur) {
      cur.sumPct += pct;
      cur.count += 1;
    } else {
      statsByClass.set(r.classId, { sumPct: pct, count: 1 });
    }
  }
  return classes.map((c) => {
    const entry = statsByClass.get(c.id);
    return {
      name: `${c.name} ${c.section}`,
      average: entry && entry.count > 0 ? Math.round(entry.sumPct / entry.count) : 0,
    };
  });
};

// Admissions & Inquiries API
export const getAllAdmissions = () => fetchAPI<AdmissionApplication[]>('/admissions');
export const getAdmissionById = (id: string) => fetchAPI<AdmissionApplication>(`/admissions/${id}`);
export const createAdmission = async (data: Omit<AdmissionApplication, 'id'>) => executeLocalWrite<AdmissionApplication>('admissions', 'POST', data);
export const updateAdmission = async (id: string, data: Partial<AdmissionApplication>) => executeLocalWrite<AdmissionApplication>('admissions', 'PATCH', data, id);
export const deleteAdmission = async (id: string) => executeLocalWrite<void>('admissions', 'DELETE', undefined, id);

export const getAllContactInquiries = () => fetchAPI<ContactInquiry[]>('/contactInquiries');
export const getAllInquiries = getAllContactInquiries;
export const getInquiryById = (id: string) => fetchAPI<ContactInquiry>(`/contactInquiries/${id}`);
export const createContactInquiry = async (data: Omit<ContactInquiry, 'id'>) => executeLocalWrite<ContactInquiry>('contactInquiries', 'POST', data);
export const createInquiry = createContactInquiry;
export const updateContactInquiry = async (id: string, data: Partial<ContactInquiry>) => executeLocalWrite<ContactInquiry>('contactInquiries', 'PATCH', data, id);
export const updateInquiry = updateContactInquiry;
export const deleteContactInquiry = async (id: string) => executeLocalWrite<void>('contactInquiries', 'DELETE', undefined, id);
export const deleteInquiry = deleteContactInquiry;

// News API
export const getAllNews = () => fetchAPI<NewsItem[]>('/news');
export const getNewsById = (id: string) => fetchAPI<NewsItem>(`/news/${id}`);
export const createNews = async (data: Omit<NewsItem, 'id'>) => executeLocalWrite<NewsItem>('news', 'POST', data);
export const updateNews = async (id: string, data: Partial<NewsItem>) => executeLocalWrite<NewsItem>('news', 'PATCH', data, id);
export const deleteNews = async (id: string) => executeLocalWrite<void>('news', 'DELETE', undefined, id);

// Inventory API
export const getAllInventoryItems = () => fetchAPI<InventoryItem[]>('/inventory');
export const getAllInventory = getAllInventoryItems;
export const getInventoryById = (id: string) => fetchAPI<InventoryItem>(`/inventory/${id}`);
export const createInventoryItem = async (data: Omit<InventoryItem, 'id'>) => executeLocalWrite<InventoryItem>('inventory', 'POST', data);
export const updateInventoryItem = async (id: string, data: Partial<InventoryItem>) => executeLocalWrite<InventoryItem>('inventory', 'PATCH', data, id);
export const deleteInventoryItem = async (id: string) => executeLocalWrite<void>('inventory', 'DELETE', undefined, id);

// Additional Aliases & Helpers
export const getHomeworkById = (id: string) => fetchAPI<Homework>(`/homework/${id}`);
export const deleteHomework = async (id: string) => executeLocalWrite<void>('homework', 'DELETE', undefined, id);
export const updateHomework = async (id: string, data: Partial<Homework>) => executeLocalWrite<Homework>('homework', 'PATCH', data, id);
export const deleteFeeRecord = async (id: string) => {
  assertWriteRoleAllowed('feeRecords', { method: 'DELETE', resourceId: id });
  const activeUser = getActiveAuthUser();
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<FeeRecord>('feeRecords', activeTenantId)
    .find((f) => f.id === id && assertTenantIsolation(f.tenantId, activeTenantId));
  const existingReceived = existing ? resolveReceivedAmount(existing) : 0;
  const hasPositivePayment = Boolean(
    existing &&
      Array.isArray(existing.payments) &&
      existing.payments.some((p) => sanitizeMoney(p?.amount) > 0)
  );
  const isPaidOrPartial = Boolean(
    existing &&
      (existingReceived > 0 ||
        sanitizeMoney(existing.paid) > 0 ||
        existing.status === 'paid' ||
        existing.status === 'partial' ||
        hasPositivePayment)
  );
  if (activeUser) {
    if (isPaidOrPartial && !hasUserPermission(activeUser as User, 'fees.waive')) {
      throw new Error(
        'Permission denied: missing "fees.waive" capability to delete a paid or partially paid fee voucher.'
      );
    }
    if (!hasUserPermission(activeUser as User, 'fees.collect') && !isPaidOrPartial) {
      throw new Error('Permission denied: missing "fees.collect" capability to delete fee records.');
    }
  }
  assertLedgerDateOpenForTenant(todayLocalYmd(), activeTenantId);
  if (existing) {
    const latestPay =
      existing.payments && existing.payments.length > 0
        ? existing.payments[existing.payments.length - 1]
        : undefined;
    assertLedgerDateOpenForTenant(toLocalYmd(latestPay?.date || existing.createdAt), activeTenantId);
  }
  return executeLocalWrite<void>('feeRecords', 'DELETE', undefined, id);
};

// Parent Notifications API (Absentee Alerts, Principal Built-In Notices, Fee/Diary Push)
export const getAllParentNotifications = () => fetchAPI<ParentNotification[]>('/parentNotifications');
export const getParentNotificationsByStudent = async (studentId: string) => {
  assertParentStudentAccess(studentId);
  const list = await fetchAPI<ParentNotification[]>('/parentNotifications');
  return list
    .filter(n => n.studentId === studentId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
};
export const createParentNotification = async (
  data: Omit<ParentNotification, 'id'> & { id?: string; targetDate?: string }
) => {
  const created = await executeLocalWrite<ParentNotification>('parentNotifications', 'POST', {
    ...data,
    isRead: data.isRead ?? false,
    createdAt: data.createdAt || new Date().toISOString(),
  });
  // Fire-and-forget background FCM push for sleeping/killed Android & Web devices
  import('@/lib/notifications/fcmPushService')
    .then(({ dispatchBackgroundPushNotification }) => {
      dispatchBackgroundPushNotification({
        tenantId: created.tenantId || getActiveTenantId(),
        studentId: created.studentId,
        title: created.title,
        body: created.message,
        type: created.type || 'general',
        urgent: created.type === 'absent' || created.type === 'fee',
        url: '/parent/dashboard',
      });
    })
    .catch(() => {
      // Non-critical: in-app Realtime alert is already saved
    });
  return created;
};
export const markParentNotificationRead = async (id: string) => {
  const activeUser = getActiveAuthUser();
  if (activeUser?.role === 'parent') {
    const activeTenantId = getActiveTenantId();
    const existing = reactiveStore
      .getCollection<ParentNotification>('parentNotifications', activeTenantId)
      .find((n) => n.id === id && assertTenantIsolation(n.tenantId, activeTenantId));
    const allowedIds = Array.isArray(activeUser.studentIds) ? activeUser.studentIds : [];
    if (!existing || !allowedIds.includes(existing.studentId)) {
      throw new Error('Access denied: Notification does not belong to your linked students.');
    }
  }
  return executeLocalWrite<ParentNotification>('parentNotifications', 'PATCH', { isRead: true }, id);
};

// Supabase Cloud Database Sync Helpers
export const hydrateSupabaseDatabase = () => reactiveStore.initSupabaseCloudSync();
export const syncResourceFromSupabase = <T>(resource: string) => reactiveStore.syncResource<T>(resource);