// centralDataManager.ts
// ============================================================
// CENTRAL DATA MANAGER
// Yeh file sab data operations handle karti hai
// Koi bhi component directly api.ts call kar sakta hai
// lekin jahan multiple collections update honi hain
// wahan yeh functions use karo
// ============================================================

import {
  createUser, updateUser, deleteUser, getUser, getAllUsers,
  createClass, updateClass, deleteClass, getClass, getAllClasses,
  removeClassFromTeacher, getTeacherClasses, assignClassToTeacher,
  createHomework, getAllHomework,
  createSubmission, getSubmissionByHomeworkAndStudent,
  updateSubmission, getSubmissionsByHomework,
  getAllFeeRecords, createFeeRecord, updateFeeRecord, deleteFeeRecord, recordActivityLog,
  generateDefaultParentFourDigitPin,
} from '@/lib/api';
import {
  User, Class, Homework, Submission, UserRole,
  FeeRecord, Payment, StudentLifecycleStatus,
} from '@/types';
import {
  calculateDiscountedFee,
  generateAtomicVoucherNo,
  hasAnnualChargeBilledForYear,
  hasOtherChargeBilledForCycle,
  recalculateFeeWithDiscountAndFine,
  resolveReceivedAmount,
  sanitizeMoney,
} from '@/lib/financeEngine';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  ROLE_ID_PREFIXES,
  arePersonNamesPhoneticallyMatching,
  findDuplicateStudentMatches,
  formatCanonicalStudentRegNo,
  formatDuplicateAdmissionError,
  formatPakistaniBForm,
  isValidPakistaniBForm,
} from '@/lib/studentIdentity';

export { ROLE_ID_PREFIXES };

const CANONICAL_REG_SEQ_RE = /^[A-Z]+-\d{2}-(\d{4,})$/i;
const LEGACY_REG_SEQ_RE = /^BLS-\d[A-Za-z0-9]*-(\d{4,})$/i;

const extractCanonicalRegSeq = (raw?: string | null): number | null => {
  const cleaned = raw?.trim();
  if (!cleaned) return null;
  const match = cleaned.match(CANONICAL_REG_SEQ_RE) || cleaned.match(LEGACY_REG_SEQ_RE);
  if (!match) return null;
  const seq = parseInt(match[1], 10);
  return Number.isNaN(seq) ? null : seq;
};

const resolveRegYear2Digit = (referenceDate: Date = new Date()): string =>
  String(Math.max(27, referenceDate.getFullYear() % 100)).padStart(2, '0');

const generateRandomTempPassword = (): string => {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(10);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
    let out = 'BLS-';
    for (let i = 0; i < bytes.length; i += 1) {
      out += charset.charAt(bytes[i] % charset.length);
    }
    return out;
  }
  return `BLS-${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
};

const inFlightAdmissionKeys = new Set<string>();
import { syncEngine } from '@/lib/p2p/syncEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  assertTenantIsolation,
  checkTenantQuota,
  getActiveTenantId,
  getTenantRecordById,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';
import {
  getEffectiveBillingCycle,
  getFinanceLaunchConfig,
  isAdvanceRecordLike,
  resolveMonthNumber,
} from '@/lib/finance/launchConfig';
import { allocateAtomicCampusIdentifier } from '@/lib/supabase/supabaseSync';

// ─────────────────────────────────────────
// ID GENERATORS
// ─────────────────────────────────────────
export const generateId = () => Date.now().toString();

const generateSafeEntityId = (prefix: string): string => {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const ROLE_PREFIX_ENTRY_LIST = Object.entries(ROLE_ID_PREFIXES).map(
  ([role, prefix]) => [role as UserRole, new RegExp(`^${prefix}-?(\\d+)$`, 'i')] as const
);

export interface UserIdentifierIndex {
  tenantId: string;
  usedIds: Set<string>;
  maxRoleSeq: Record<UserRole, number>;
  maxRegSeq: number;
  hasAdmin: boolean;
  activeStudents: number;
  activeTeachers: number;
}

/**
 * Builds an O(N) single-pass index of used IDs, sequence watermarks, and role counts
 * for a tenant so bulk imports and admissions allocate IDs/RegNos in O(1) amortized time.
 */
export function buildUserIdentifierIndex(
  existingUsers: User[],
  tenantId?: string
): UserIdentifierIndex {
  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  const usedIds = new Set<string>();
  const maxRoleSeq: Record<UserRole, number> = {
    admin: 0,
    principal: 0,
    vice_principal: 0,
    teacher: 0,
    accountant: 0,
    parent: 0,
    student: 0,
    superadmin: 0,
  };

  let studentCount = 0;
  let maxRegSeq = 0;
  let hasAdmin = false;
  let activeStudents = 0;
  let activeTeachers = 0;

  for (const u of existingUsers) {
    const inTenant = assertTenantIsolation(u.tenantId, targetTenantId);
    if (!inTenant) {
      if (u.role === 'superadmin') {
        for (const rawVal of [u.schoolId, u.regNo]) {
          const cleaned = rawVal?.trim();
          if (!cleaned) continue;
          const supMatch = cleaned.match(/^SUP-?(\d+)$/i);
          if (supMatch) {
            const seq = parseInt(supMatch[1], 10);
            if (!Number.isNaN(seq) && seq > maxRoleSeq.superadmin) {
              maxRoleSeq.superadmin = seq;
            }
          }
        }
      }
      continue;
    }

    if (u.role === 'admin') hasAdmin = true;
    if (u.role === 'student') {
      studentCount += 1;
      if (u.status !== 'inactive') activeStudents += 1;
    } else if (u.role === 'teacher' && u.status !== 'inactive') {
      activeTeachers += 1;
    }

    for (const rawVal of [u.schoolId, u.regNo]) {
      const cleaned = rawVal?.trim();
      if (!cleaned) continue;
      usedIds.add(cleaned.toUpperCase());

      for (const [role, pattern] of ROLE_PREFIX_ENTRY_LIST) {
        const match = cleaned.match(pattern);
        if (match) {
          const seq = parseInt(match[1], 10);
          if (!Number.isNaN(seq) && seq > maxRoleSeq[role]) {
            maxRoleSeq[role] = seq;
          }
        }
      }

      const regSeq = extractCanonicalRegSeq(cleaned);
      if (regSeq !== null && regSeq > maxRegSeq) {
        maxRegSeq = regSeq;
      }
    }
  }

  return {
    tenantId: targetTenantId,
    usedIds,
    maxRoleSeq,
    maxRegSeq: Math.max(studentCount, maxRegSeq),
    hasAdmin,
    activeStudents,
    activeTeachers,
  };
}

/**
 * Allocates the next unique sequential School ID for `role` in O(1) amortized time
 * and updates `index` in place.
 */
export function allocateNextSchoolIdFromIndex(
  index: UserIdentifierIndex,
  role: UserRole
): string {
  const rolePrefix = ROLE_ID_PREFIXES[role] || 'USR';
  let nextSeq = (index.maxRoleSeq[role] || 0) + 1;
  let candidate = `${rolePrefix}${String(nextSeq).padStart(3, '0')}`;
  while (index.usedIds.has(candidate.toUpperCase())) {
    nextSeq += 1;
    candidate = `${rolePrefix}${String(nextSeq).padStart(3, '0')}`;
  }
  index.maxRoleSeq[role] = nextSeq;
  index.usedIds.add(candidate.toUpperCase());
  return candidate;
}

/**
 * Allocates the next unique sequential class-free immutable Registration No
 * in `BLS-<YY>-0001` format (defaulting `YY` to `27` for 2027 launch or later year)
 * in O(1) amortized time and updates `index` in place.
 * Accepts and ignores `_classLabel` for backward compatibility with callers.
 */
export function allocateNextRegNoFromIndex(
  index: UserIdentifierIndex,
  _classLabel?: string,
  referenceDate: Date = new Date()
): string {
  const yy = resolveRegYear2Digit(referenceDate);

  let nextSeq = index.maxRegSeq + 1;
  let candidate = formatCanonicalStudentRegNo(yy, nextSeq, 'BLS');
  while (index.usedIds.has(candidate.toUpperCase())) {
    nextSeq += 1;
    candidate = formatCanonicalStudentRegNo(yy, nextSeq, 'BLS');
  }
  index.maxRegSeq = nextSeq;
  index.usedIds.add(candidate.toUpperCase());
  return candidate;
}

/**
 * Generates a guaranteed-unique sequential School ID per role within a tenant
 * (e.g. PRN001, TCH001, TCH002, ACC001, PAR001, STU001), checking both
 * `schoolId` and `regNo` across all tenant users (case-insensitive).
 */
export const generateUniqueSchoolId = (
  role: UserRole,
  existingUsers: User[],
  tenantId?: string
): string => {
  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  const rolePrefix = ROLE_ID_PREFIXES[role] || 'USR';
  const tenantUsers = existingUsers.filter(
    (u) =>
      (role === 'superadmin' && u.role === 'superadmin') ||
      assertTenantIsolation(u.tenantId, targetTenantId)
  );

  const usedIds = new Set<string>();
  const prefixPattern = new RegExp(`^${rolePrefix}-?(\\d+)$`, 'i');
  let maxSeq = 0;

  for (const u of tenantUsers) {
    for (const rawVal of [u.schoolId, u.regNo]) {
      const cleaned = rawVal?.trim();
      if (!cleaned) continue;
      usedIds.add(cleaned.toUpperCase());
      const match = cleaned.match(prefixPattern);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (!Number.isNaN(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }
  }

  let nextSeq = maxSeq + 1;
  let candidate = `${rolePrefix}${String(nextSeq).padStart(3, '0')}`;
  while (usedIds.has(candidate.toUpperCase())) {
    nextSeq += 1;
    candidate = `${rolePrefix}${String(nextSeq).padStart(3, '0')}`;
  }

  return candidate;
};

export const generateSchoolId = (role: UserRole, tenantId?: string): string => {
  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  const existingUsers = reactiveStore.getCollection<User>('users', targetTenantId);
  return generateUniqueSchoolId(role, existingUsers, targetTenantId);
};

/**
 * Computes academic session number (March 1 rollover).
 * Session 2 is active until Feb 28/29, 2027 and increments to 3 on 2027-03-01.
 */
export const getCurrentSessionNumber = (referenceDate: Date = new Date()): number => {
  const effectiveYear =
    referenceDate.getMonth() >= 2
      ? referenceDate.getFullYear()
      : referenceDate.getFullYear() - 1;
  return Math.max(1, effectiveYear - 2024); // 2026-11-29 => 2, 2027-03-01 => 3
};

/**
 * Normalizes a class label into the compact <Class> token used in Registration No.
 * Examples:
 *  - "Play Group", "PG" -> "PG"
 *  - "Nursery" -> "Nursery"
 *  - "KG" -> "KG"
 *  - "Prep" -> "Prep"
 *  - "Montessori" -> "Montessori"
 *  - "Pre-1" -> "Pre1"
 *  - "Class 5", "5th", "5 - A", "Grade 10" -> "5", "10"
 *  - "" / undefined -> "1"
 */
export const formatClassCode = (classLabel?: string): string => {
  const cleaned = (classLabel || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '1';

  // Check pre-grade tokens first before numeric extraction
  if (/\b(play\s*group|p\.?\s*g\.?)\b/i.test(cleaned)) return 'PG';
  if (/\b(nursery|nurs\.?)\b/i.test(cleaned)) return 'Nursery';
  if (/\b(k\.?\s*g\.?|kindergarten)\b/i.test(cleaned)) return 'KG';
  if (/\b(prep|preparatory)\b/i.test(cleaned)) return 'Prep';
  if (/\b(montessori|mont\.?)\b/i.test(cleaned)) return 'Montessori';
  if (/\bpre[\s-]*1\b/i.test(cleaned)) return 'Pre1';
  if (/\bpre[\s-]*primary\b/i.test(cleaned)) return 'PrePrimary';

  // Extract positive numeric grade (1..12+) e.g. "Class 5", "5th", "5 - A", "Grade 10", "cls-9a"
  const numMatch = cleaned.match(/(?:^|\D)(\d{1,2})(?:st|nd|rd|th)?(?=\D|$)/i);
  if (numMatch) {
    const num = parseInt(numMatch[1], 10);
    if (!Number.isNaN(num) && num >= 1) {
      return String(num);
    }
  }

  const token = cleaned.replace(/[^a-zA-Z0-9]/g, '');
  return token || '1';
};

/**
 * Generates a strong, non-sequential, non-repeating 4-digit numeric PIN for Parent Portal access.
 */
export const generateRandomStrongFourDigitPin = (phone?: string): string =>
  generateDefaultParentFourDigitPin(phone);

/**
 * Generates an unambiguous 8-char Parent Portal access password (e.g. "BLS-7K9M").
 * Excludes ambiguous characters O/0/I/1.
 */
export const generateParentAccessPassword = (): string => {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure random number generator (crypto.getRandomValues) is unavailable.');
  }
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += charset.charAt(bytes[i] % charset.length);
  }
  return `BLS-${code}`;
};

/**
 * Generates sequential class-free immutable Registration No in `BLS-<YY>-0001` format
 * (defaulting `YY` to `27` for 2027 launch or later year).
 * Checks across ALL users in the active tenant (`regNo` and `schoolId`, case-insensitive)
 * matching only canonical patterns (`BLS-YY-0001` or legacy `BLS-2Nursery-0117`) so
 * custom IDs ending in arbitrary digits/years never hijack the counter.
 * Accepts and ignores `_classLabel` for backward compatibility with callers.
 */
export const generateNextRegNo = (
  existingUsers: User[],
  _classLabel?: string,
  referenceDate: Date = new Date(),
  tenantId?: string
): string => {
  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  const yy = resolveRegYear2Digit(referenceDate);

  const tenantUsers = existingUsers.filter(
    (u) => assertTenantIsolation(u.tenantId, targetTenantId)
  );
  const students = tenantUsers.filter((u) => u.role === 'student');
  let maxSeq = students.length;

  const usedIds = new Set<string>();
  for (const u of tenantUsers) {
    for (const rawVal of [u.schoolId, u.regNo]) {
      const cleaned = rawVal?.trim();
      if (!cleaned) continue;
      usedIds.add(cleaned.toUpperCase());
      const seq = extractCanonicalRegSeq(cleaned);
      if (seq !== null && seq > maxSeq) {
        maxSeq = seq;
      }
    }
  }

  let nextSeq = maxSeq + 1;
  let candidate = formatCanonicalStudentRegNo(yy, nextSeq, 'BLS');
  while (usedIds.has(candidate.toUpperCase())) {
    nextSeq += 1;
    candidate = formatCanonicalStudentRegNo(yy, nextSeq, 'BLS');
  }

  return candidate;
};

// ─────────────────────────────────────────
// USER OPERATIONS
// ─────────────────────────────────────────

/**
 * Naya user banao
 */
export const createUserWithRelations = async (data: {
  name: string;
  role: UserRole;
  schoolId?: string;
  password?: string;
  passwordHash?: string;
  passwordUpdatedAt?: string;
  skipUserScan?: boolean;
  classId?: string;
  studentIds?: string[];
  subjects?: string[];
  email?: string;
  phone?: string;
  whatsappPhone?: string;
  address?: string;
  profilePic?: string;
  regNo?: string;
  parentAccessPassword?: string;
  fatherName?: string;
  bFormNumber?: string;
  fatherCnic?: string;
  previousSchoolName?: string;
  admissionDate?: string;
  studentLifecycleStatus?: StudentLifecycleStatus;
  discountType?: string;
  monthlyFee?: number;
  admissionFee?: number;
  annualCharges?: number;
  otherCharges?: number;
  documents?: User['documents'];
  designation?: string;
  cnic?: string;
  qualification?: string;
  monthlySalary?: number;
  pin?: string;
  pinHash?: string;
  mustChangePassword?: boolean;
  tenantId?: string;
}) => {
  const targetTenantId = normalizeTenantId(data.tenantId || getActiveTenantId());
  if (data.role === 'superadmin') {
    throw new Error('SuperAdmin accounts cannot be created via campus user management.');
  }

  let resolvedRegNo = data.role === 'student' ? data.regNo?.trim() || undefined : undefined;
  let schoolId = data.schoolId?.trim() || '';

  if (!data.skipUserScan) {
    const storeUsers = reactiveStore.getCollection<User>('users', targetTenantId);
    const index = buildUserIdentifierIndex(storeUsers, targetTenantId);

    if (data.role === 'admin' && index.hasAdmin) {
      throw new Error(
        'Only one Root Admin (admin@blsschool.edu.pk / ADM001) is allowed per campus. Additional Admin accounts cannot be created.'
      );
    }

    const runQuotaCheck = checkTenantQuota as (
      kind: 'students' | 'teachers',
      tenantId?: string
    ) => ReturnType<typeof checkTenantQuota>;

    if (data.role === 'student') {
      const quota = runQuotaCheck('students', targetTenantId);
      if (!quota.allowed) {
        throw new Error(
          `Campus student quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
        );
      }
    }
    if (data.role === 'teacher') {
      const quota = runQuotaCheck('teachers', targetTenantId);
      if (!quota.allowed) {
        throw new Error(
          `Campus teacher quota reached (${quota.current}/${quota.max}). Please upgrade your SaaS plan.`
        );
      }
    }

    if (data.role === 'student' && !resolvedRegNo) {
      resolvedRegNo = allocateNextRegNoFromIndex(index, undefined, new Date());
    } else if (resolvedRegNo) {
      index.usedIds.add(resolvedRegNo.toUpperCase());
    }

    if (!schoolId) {
      schoolId = allocateNextSchoolIdFromIndex(index, data.role);
    }
  }

  const normalizedPhone = formatPkPhone(data.phone);
  const normalizedWhatsapp = formatPkPhone(data.whatsappPhone) || normalizedPhone;

  const newUserBase: Partial<User> = {
    name: data.name,
    role: data.role,
    schoolId,
    password: data.passwordHash ? '' : data.password?.trim() || generateRandomTempPassword(),
    ...(data.passwordHash
      ? {
          passwordHash: data.passwordHash,
          passwordUpdatedAt: data.passwordUpdatedAt || new Date().toISOString(),
        }
      : {}),
    createdAt: new Date().toISOString(),
    status: 'active',
    tenantId: targetTenantId,
    email: data.email || '',
    phone: normalizedPhone,
    whatsappPhone: normalizedWhatsapp,
    address: data.address || '',
    profilePic: data.profilePic || '',
    subjects: data.subjects || [],
    studentIds: data.studentIds || [],
    regNo: data.role === 'student' ? resolvedRegNo : undefined,
    parentAccessPassword: data.parentAccessPassword,
    fatherName: data.fatherName,
    bFormNumber: data.bFormNumber,
    fatherCnic: data.fatherCnic,
    previousSchoolName: data.previousSchoolName,
    admissionDate: data.admissionDate,
    studentLifecycleStatus: data.studentLifecycleStatus,
    discountType: data.discountType,
    monthlyFee: data.monthlyFee,
    admissionFee: data.admissionFee,
    annualCharges: data.annualCharges,
    otherCharges: data.otherCharges,
    documents: data.documents,
    designation: data.designation,
    cnic: data.cnic,
    qualification: data.qualification,
    monthlySalary: data.monthlySalary,
    pin: data.pinHash ? '' : data.pin,
    ...(data.pinHash ? { pinHash: data.pinHash } : {}),
    ...(data.mustChangePassword !== undefined
      ? { mustChangePassword: data.mustChangePassword }
      : {}),
  };

  // Save classId for students and teachers
  if (data.classId) {
    newUserBase.classId = data.classId;
  }

  // 1. User save karo
  const savedUser = await createUser(newUserBase as Omit<User, 'id'>);

  // 2. Agar Teacher hai aur classId di hai to teacherClasses relation bhi banao
  if (data.role === 'teacher' && data.classId) {
    try {
      await assignClassToTeacher(
        savedUser.id,
        data.classId,
        data.subjects && data.subjects.length > 0 ? data.subjects[0] : 'All Subjects'
      );
    } catch (e) {
      console.warn('[DataManager] Failed to create teacherClasses relation:', e);
    }
  }

  return savedUser;
};

/**
 * User update karo
 */
/**
 * Keeps eligible unpaid/pending monthly tuition fee records synchronized when a
 * student's profile monthlyFee, discountType, or name is updated (e.g. from Manual User).
 *
 * Strictly protects:
 *   - Paid or partially paid invoices (resolveReceivedAmount > 0 or payment rows exist)
 *   - Deleted, archived, or advance credit records
 *   - Non-monthly charges (admission, annual, other, exam, fine)
 *   - Historical months strictly prior to the active billing cycle
 */
export const syncPendingMonthlyFeesForStudent = async (params: {
  student: User;
  targetTenantId?: string;
  now?: Date;
}): Promise<{ updatedCount: number; skippedCount: number }> => {
  const { student, now = new Date() } = params;
  if (!student || student.role !== 'student' || !student.id) {
    return { updatedCount: 0, skippedCount: 0 };
  }

  const targetTenantId = normalizeTenantId(
    params.targetTenantId || student.tenantId || getActiveTenantId()
  );
  const activeTenantRec = getTenantRecordById(targetTenantId);
  const effectiveCycle = getEffectiveBillingCycle(activeTenantRec, now);
  const minCycleKey = effectiveCycle.yearNumber * 100 + effectiveCycle.monthNumber;

  const hasExplicitMonthlyFee =
    student.monthlyFee !== undefined &&
    student.monthlyFee !== null &&
    Number.isFinite(Number(student.monthlyFee)) &&
    Number(student.monthlyFee) >= 0;

  const allFees = await getAllFeeRecords();
  let updatedCount = 0;
  let skippedCount = 0;

  for (const fee of allFees) {
    if (!fee || fee.isDeleted) continue;
    if (!assertTenantIsolation(fee.tenantId, targetTenantId)) continue;
    if (String(fee.studentId || '').trim() !== String(student.id).trim()) continue;
    if (isAdvanceRecordLike(fee)) continue;

    const feeType = String(fee.feeType || 'monthly').trim().toLowerCase();
    if (feeType !== 'monthly') continue;

    const received = resolveReceivedAmount(fee);
    const hasPayments =
      Array.isArray(fee.payments) && fee.payments.some((p) => Number(p?.amount) !== 0);
    if (received > 0.005 || hasPayments) {
      skippedCount += 1;
      continue;
    }

    const status = String(fee.status || '').trim().toLowerCase();
    const isZeroAmountSettled = status === 'paid' && sanitizeMoney(fee.totalFee) <= 0.005;
    if (
      status !== 'pending' &&
      status !== 'unpaid' &&
      status !== 'overdue' &&
      !isZeroAmountSettled
    ) {
      skippedCount += 1;
      continue;
    }

    const feeYearNum = Number(String(fee.year || '').trim());
    const feeMonthNum = resolveMonthNumber(fee.month);
    if (!Number.isFinite(feeYearNum) || !feeMonthNum) {
      skippedCount += 1;
      continue;
    }
    if (feeYearNum * 100 + feeMonthNum < minCycleKey) {
      skippedCount += 1;
      continue;
    }

    const currentBase = sanitizeMoney(fee.baseFee ?? fee.totalFee ?? 0);
    const nextBase = hasExplicitMonthlyFee ? sanitizeMoney(student.monthlyFee) : currentBase;
    const hasStudentDiscountField =
      student.discountType !== undefined && student.discountType !== null;
    const nextDiscountType = hasStudentDiscountField
      ? String(student.discountType).trim() || 'None'
      : String(fee.concessionType || 'None').trim() || 'None';
    const existingLateFine = sanitizeMoney(fee.lateFine ?? 0);

    const recalc = recalculateFeeWithDiscountAndFine({
      baseFee: nextBase,
      discountType: nextDiscountType,
      paid: 0,
      lateFine: existingLateFine,
    });
    const nextLateFine = recalc.discountedBase <= 0 ? 0 : existingLateFine;
    const nextStatus =
      status === 'overdue' && recalc.balance > 0.005 ? 'overdue' : recalc.status;
    const nextStudentName = student.name?.trim() || fee.studentName;
    const nextClassId = String(student.classId ?? fee.classId ?? '').trim();

    let nextClassName = fee.className;
    if (nextClassId && nextClassId !== String(fee.classId || '').trim() && typeof getAllClasses === 'function') {
      const classes = await getAllClasses().catch(() => []);
      const matchedCls = classes.find((c) => c.id === nextClassId);
      if (matchedCls) {
        nextClassName = `${matchedCls.name}${matchedCls.section ? ` (${matchedCls.section})` : ''}`;
      }
    }

    const changed =
      Math.abs(sanitizeMoney(fee.baseFee) - recalc.baseFee) > 0.005 ||
      Math.abs(sanitizeMoney(fee.totalFee) - recalc.totalFee) > 0.005 ||
      Math.abs(sanitizeMoney(fee.balance) - recalc.balance) > 0.005 ||
      Math.abs(sanitizeMoney(fee.concessionAmount) - recalc.concessionAmount) > 0.005 ||
      Math.abs(sanitizeMoney(fee.lateFine) - nextLateFine) > 0.005 ||
      String(fee.concessionType || 'None') !== nextDiscountType ||
      String(fee.status || '') !== nextStatus ||
      String(fee.studentName || '') !== nextStudentName ||
      (nextClassId !== '' && String(fee.classId || '') !== nextClassId) ||
      (nextClassName !== undefined && String(fee.className || '') !== String(nextClassName || ''));

    if (!changed) continue;

    const patchPayload: Partial<FeeRecord> = {
      baseFee: recalc.baseFee,
      concessionType: nextDiscountType,
      concessionAmount: recalc.concessionAmount,
      lateFine: nextLateFine,
      totalFee: recalc.totalFee,
      balance: recalc.balance,
      status: nextStatus,
      studentName: nextStudentName,
    };
    if (nextClassId && nextClassId !== String(fee.classId || '').trim()) {
      patchPayload.classId = nextClassId;
      if (nextClassName) {
        patchPayload.className = nextClassName;
      }
    }

    await updateFeeRecord(fee.id, patchPayload);
    updatedCount += 1;
  }

  return { updatedCount, skippedCount };
};

export const updateUserWithRelations = async (
  userId: string,
  data: {
    name: string;
    subjects?: string[];
    classId?: string;
    newClassId?: string;
    oldClassId?: string;
    studentIds?: string[];
    email?: string;
    phone?: string;
    whatsappPhone?: string;
    address?: string;
    status?: string;
    password?: string;
    regNo?: string;
    parentAccessPassword?: string;
    pin?: string;
    fatherName?: string;
    bFormNumber?: string;
    fatherCnic?: string;
    discountType?: string;
    monthlyFee?: number;
    documents?: User['documents'];
    designation?: string;
    cnic?: string;
    qualification?: string;
    monthlySalary?: number;
    profilePic?: string;
  }
) => {
  const existingUser = await getUser(userId).catch(() => null);
  const hasClassUpdate = data.newClassId !== undefined || data.classId !== undefined;
  const resolvedNewClassId = data.newClassId !== undefined ? data.newClassId : data.classId;
  const resolvedOldClassId = data.oldClassId !== undefined ? data.oldClassId : existingUser?.classId;

  const updatePayload: Partial<User> = { name: data.name };
  if (data.subjects) updatePayload.subjects = data.subjects;
  if (hasClassUpdate) updatePayload.classId = resolvedNewClassId || '';
  if (data.studentIds !== undefined) updatePayload.studentIds = data.studentIds;
  if (data.email !== undefined) updatePayload.email = data.email;
  if (data.phone !== undefined) updatePayload.phone = formatPkPhone(data.phone);
  if (data.whatsappPhone !== undefined) updatePayload.whatsappPhone = formatPkPhone(data.whatsappPhone);
  if (data.address !== undefined) updatePayload.address = data.address;
  if (data.status !== undefined) updatePayload.status = data.status as User['status'];
  if (data.password !== undefined && String(data.password).trim() !== '') {
    updatePayload.password = String(data.password).trim();
  }
  if (data.regNo !== undefined) updatePayload.regNo = data.regNo;
  if (
    data.parentAccessPassword !== undefined &&
    String(data.parentAccessPassword).trim() !== ''
  ) {
    updatePayload.parentAccessPassword = String(data.parentAccessPassword).trim();
  }
  if (data.pin !== undefined && String(data.pin).trim() !== '') {
    updatePayload.pin = String(data.pin).trim();
  }
  if (data.fatherName !== undefined) updatePayload.fatherName = data.fatherName;
  if (data.bFormNumber !== undefined) updatePayload.bFormNumber = data.bFormNumber;
  if (data.fatherCnic !== undefined) updatePayload.fatherCnic = data.fatherCnic;
  if (data.discountType !== undefined) updatePayload.discountType = data.discountType;
  if (data.monthlyFee !== undefined) updatePayload.monthlyFee = data.monthlyFee;
  if (data.documents !== undefined) updatePayload.documents = data.documents;
  if (data.designation !== undefined) updatePayload.designation = data.designation;
  if (data.cnic !== undefined) updatePayload.cnic = data.cnic;
  if (data.qualification !== undefined) updatePayload.qualification = data.qualification;
  if (data.monthlySalary !== undefined) updatePayload.monthlySalary = data.monthlySalary;
  if (data.profilePic !== undefined) updatePayload.profilePic = data.profilePic;

  // 1. User update karo
  const updatedUser = await updateUser(userId, updatePayload);

  // 2. Agar Teacher hai aur classId change/clear hui hai to stale teacherClasses primary assignment cleanly sync/remove karo
  if (hasClassUpdate && updatedUser.role === 'teacher') {
    try {
      const existing = await getTeacherClasses(userId);
      const unwrapTcClassId = (val: unknown): string => {
        if (typeof val === 'object' && val !== null) {
          const obj = val as Record<string, unknown>;
          return String(obj.classId ?? obj.id ?? '');
        }
        return typeof val === 'string' ? val : '';
      };

      const targetClassId = (resolvedNewClassId || '').trim();
      const prevClassId = (resolvedOldClassId || '').trim();
      const removedIds = new Set<string>();

      for (const tc of existing) {
        const tcClassId = unwrapTcClassId(tc.classId);
        const isStalePrevious = prevClassId !== '' && tcClassId === prevClassId && prevClassId !== targetClassId;
        const isClearedPrimary = targetClassId === '' && (!prevClassId || tcClassId === prevClassId || tc.subject === 'All Subjects');
        if (isStalePrevious || isClearedPrimary) {
          await removeClassFromTeacher(tc.id);
          removedIds.add(tc.id);
        }
      }

      if (targetClassId !== '') {
        const remaining = existing.filter((tc) => !removedIds.has(tc.id));
        const matching = remaining.filter((tc) => unwrapTcClassId(tc.classId) === targetClassId);
        if (matching.length === 0) {
          await assignClassToTeacher(
            userId,
            targetClassId,
            data.subjects && data.subjects.length > 0 ? data.subjects[0] : 'All Subjects'
          );
        } else if (matching.length > 1) {
          // Deduplicate accidental duplicate entries for the same classId
          for (const dup of matching.slice(1)) {
            await removeClassFromTeacher(dup.id);
          }
        }
      }
    } catch (e) {
      console.warn('[DataManager] Failed to sync teacherClasses relation on update:', e);
    }
  }

  // 3. Agar Student hai aur fee/concession/name/class edit hua hai to unpaid pending current/future monthly fee records sync karo
  if (
    updatedUser.role === 'student' &&
    (data.monthlyFee !== undefined ||
      data.discountType !== undefined ||
      data.name !== undefined ||
      hasClassUpdate)
  ) {
    try {
      await syncPendingMonthlyFeesForStudent({
        student: updatedUser,
        targetTenantId: normalizeTenantId(updatedUser.tenantId || getActiveTenantId()),
      });
    } catch (e) {
      console.warn('[DataManager] Failed to sync pending monthly fee records on student update:', e);
    }
  }

  return updatedUser;
};

/**
 * User delete karo
 */
export const deleteUserWithRelations = async (userId: string) => {
  const user = await getUser(userId);

  if (
    user &&
    (user.role === 'superadmin' ||
      user.role === 'admin' ||
      user.schoolId === 'SUP001' ||
      user.schoolId === 'ADM001' ||
      user.id === 'user-superadmin' ||
      user.id === 'user-root-admin')
  ) {
    throw new Error('CRITICAL SECURITY VIOLATION: Root Admin / SuperAdmin account is immutable and cannot be deleted.');
  }

  // Removed legacy studentIds lookup

  if (user?.role === 'teacher') {
    try {
      const teacherClasses = await getTeacherClasses(userId);
      await Promise.all(
        teacherClasses.map((tc) => removeClassFromTeacher(tc.id))
      );
    } catch (e) { /* ignore */ }
  }

  if (user?.role === 'student') {
    try {
      const targetTenantId = normalizeTenantId(user.tenantId || getActiveTenantId());
      const storeUsers = reactiveStore.getCollection<User>('users', targetTenantId);
      const linkedParents = storeUsers.filter(
        (u) =>
          u.role === 'parent' &&
          assertTenantIsolation(u.tenantId, targetTenantId) &&
          Array.isArray(u.studentIds) &&
          u.studentIds.includes(userId)
      );
      await Promise.all(
        linkedParents.map((parent) =>
          updateUser(parent.id, {
            studentIds: (parent.studentIds || []).filter((sid) => sid !== userId),
          }).catch(() => null)
        )
      );
    } catch (e) {
      console.warn('[DataManager] Failed to prune deleted studentId from parent records:', e);
    }
  }

  await deleteUser(userId);
};

// ─────────────────────────────────────────
// CLASS OPERATIONS
// ─────────────────────────────────────────

export const createNewClass = async (name: string, section: string = 'A') => {
  const newClass: Omit<Class, 'id'> = {
    name: name.trim(),
    section: section.trim(),
    maxStudents: 40,
    createdAt: new Date().toISOString(),
  };
  return await createClass(newClass);
};

export const deleteClassSafely = async (classId: string) => {
  await deleteClass(classId);
};

// ─────────────────────────────────────────
// HOMEWORK OPERATIONS
// ─────────────────────────────────────────

export const createHomeworkEntry = async (data: {
  title: string;
  description: string;
  subject: string;
  classId: string;
  dueDate: string;
  teacherId: string;
  teacherName: string;
}) => {
  const newHomework: Omit<Homework, 'id'> = {
    title: data.title,
    description: data.description,
    subject: data.subject,
    classId: data.classId,
    dueDate: data.dueDate,
    createdBy: data.teacherId,
    teacherName: data.teacherName,
    attachments: [],
    totalMarks: 100,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
  const created = await createHomework(newHomework);
  syncEngine.broadcastHomeworkCreated(created);
  return created;
};

// ─────────────────────────────────────────
// SUBMISSION OPERATIONS
// ─────────────────────────────────────────

export const submitHomework = async (data: {
  homeworkId: string;
  studentId: string;
  studentName: string;
  submissionText: string;
}) => {
  const existing = await getSubmissionByHomeworkAndStudent(data.homeworkId, data.studentId);
  if (existing) throw new Error('ALREADY_SUBMITTED');

  const newSubmission: Omit<Submission, 'id'> = {
    homeworkId: data.homeworkId,
    studentId: data.studentId,
    studentName: data.studentName,
    submissionText: data.submissionText,
    attachments: [],
    submittedAt: new Date().toISOString(),
    status: 'pending',
    marks: null,
    totalMarks: 100,
    feedback: '',
    checkedAt: '',
    checkedBy: ''
  };

  const created = await createSubmission(newSubmission);
  syncEngine.broadcastSubmissionCreated(created);
  return created;
};

export const checkSubmission = async (
  submissionId: string,
  currentSubmission: Submission,
  marks: number,
  feedback: string,
  teacherId: string,
  status: 'checked' | 'returned' = 'checked'
) => {
  const updatedPayload: Partial<Submission> = {
    ...currentSubmission,
    status,
    marks: status === 'checked' ? marks : null,
    feedback,
    checkedAt: new Date().toISOString(),
    checkedBy: teacherId
  };
  const result = await updateSubmission(submissionId, updatedPayload);
  syncEngine.broadcastSubmissionUpdated(result);
  return result;
};

export interface AdmitStudentInput {
  regNo?: string;
  name: string;
  fatherName: string;
  classId: string;
  className?: string;
  classNameLabel?: string;
  phone: string;
  whatsappPhone?: string;
  email?: string;
  address?: string;
  bFormNumber?: string;
  fatherCnic?: string;
  previousSchoolName?: string;
  admissionDate?: string;
  admissionFee: number;
  monthlyFee: number;
  annualCharges: number;
  otherCharges: number;
  discountType?: string;
  documents?: User['documents'];
  profilePic?: string;
  pin?: string;
  password?: string;
  parentAccessPassword?: string;
  createParentAccount?: boolean;
  initialFeeCollected?: number;
  initialFeeMode?: 'cash' | 'bank';
  recordedBy?: string;
  recordedByRole?: string;
  /** Explicit override allowed ONLY for soft/strong name matches (never B-Form or Reg No). */
  allowDuplicateIdentity?: boolean;
  /** Explicitly confirm linking to an existing parent sharing the same phone when parent name differs. */
  confirmExistingParentLink?: boolean;
  /** 'existing' = pre-launch / record migration (monthly only, optional skip challan); 'new' = fresh admission (admission + annual + monthly). */
  admissionEntryMode?: 'existing' | 'new';
  /** Defaults to true when admissionEntryMode === 'existing' (profile only, zero challans/payments/journals/expenses). Pass false explicitly to opt in to creating the monthly challan. */
  skipInitialMonthlyChallan?: boolean;
}

export type AdmissionPayload = AdmitStudentInput;

export interface AdmitStudentResult {
  regNo: string;
  student: User;
  parent: User | null;
  feeRecords: FeeRecord[];
  feeRecord: FeeRecord | null;
  initialVoucherNo: string | null;
  parentAccessPassword: string;
  credentialStatus?: 'newly_created' | 'existing_preserved';
}

/**
 * Full BLS Cash Record Student Admission & 4-Head Waterfall Initial Fee Allocation.
 * Allocates initial payment sequentially across:
 *   1. One-time Admission Fee ('admission')
 *   2. 1st Month Tuition Fee ('monthly', discounted via calculateDiscountedFee)
 *   3. Annual Session Charges ('annual')
 *   4. Other / Prospectus Charges ('other')
 *   5. Any excess advance tuition ('monthly')
 */
export const admitStudentWithInitialFees = async (
  input: AdmitStudentInput
): Promise<AdmitStudentResult> => {
  const activeTenantId = getActiveTenantId();
  const runQuotaCheck = checkTenantQuota as (
    kind: 'students' | 'teachers',
    tenantId?: string
  ) => ReturnType<typeof checkTenantQuota>;
  const studentQuota = runQuotaCheck('students', activeTenantId);
  if (!studentQuota.allowed) {
    throw new Error(
      `Campus student quota reached (${studentQuota.current}/${studentQuota.max}). Please upgrade your SaaS plan.`
    );
  }

  const validateFeeAmount = (val: unknown, label: string): number => {
    if (val === undefined || val === null || val === '') return 0;
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0) {
      throw new Error(`Invalid ${label}: must be a finite non-negative number.`);
    }
    return num;
  };

  const baseMonthly = validateFeeAmount(input.monthlyFee, 'monthlyFee');
  const isExistingEntry = input.admissionEntryMode === 'existing';
  const skipInitialChallans = isExistingEntry && input.skipInitialMonthlyChallan !== false;
  const admDue = isExistingEntry ? 0 : validateFeeAmount(input.admissionFee, 'admissionFee');
  const annDue = isExistingEntry ? 0 : validateFeeAmount(input.annualCharges, 'annualCharges');
  const othDue = isExistingEntry ? 0 : validateFeeAmount(input.otherCharges, 'otherCharges');
  const collected = skipInitialChallans ? 0 : validateFeeAmount(input.initialFeeCollected, 'initialFeeCollected');

  const rawStoreUsers = reactiveStore.getCollection<User>('users', activeTenantId);
  const existingUsers = rawStoreUsers.filter((u) =>
    assertTenantIsolation(u.tenantId, activeTenantId)
  );
  const allClasses = await getAllClasses();
  const rawFeeRecords = reactiveStore.getCollection<FeeRecord>('feeRecords', activeTenantId);
  let activeFeeCount = 0;
  for (const fee of rawFeeRecords) {
    if (assertTenantIsolation(fee.tenantId, activeTenantId) && !fee.isDeleted) {
      activeFeeCount += 1;
    }
  }

  const targetClassId = (input.classId || '').trim();
  if (!targetClassId) {
    throw new Error('Class selection is required for student admission.');
  }

  // Mandatory NADRA B-Form Number (13 digits) for every new student admission
  if (!isValidPakistaniBForm(input.bFormNumber)) {
    throw new Error(
      'NADRA B-Form Number (13 digits, e.g. 38301-1234567-1) is required for student admission.'
    );
  }
  const normalizedBForm = formatPakistaniBForm(input.bFormNumber);

  const userIndex = buildUserIdentifierIndex(existingUsers, activeTenantId);
  const targetClass = allClasses.find((c) => c.id === targetClassId);
  if (allClasses.length > 0 && !targetClass) {
    throw new Error(`Selected class "${targetClassId}" does not exist.`);
  }
  const classLabelForReg =
    input.className?.trim() ||
    input.classNameLabel?.trim() ||
    targetClass?.name ||
    targetClassId;

  const requestedRegNo = input.regNo?.trim();
  if (requestedRegNo && userIndex.usedIds.has(requestedRegNo.toUpperCase())) {
    throw new Error(`Registration No "${requestedRegNo}" is already in use in this campus.`);
  }

  const resolvedClassName = targetClass
    ? `${targetClass.name} (${targetClass.section})`
    : input.className?.trim() || input.classNameLabel?.trim() || 'Unassigned';

  const now = new Date();
  const nowIso = now.toISOString();
  const admissionDateIso = input.admissionDate
    ? input.admissionDate.includes('T')
      ? input.admissionDate
      : `${input.admissionDate.trim()}T00:00:00.000Z`
    : nowIso;

  const discountType = input.discountType || 'None';

  const callPhone = formatPkPhone(input.phone);
  const resolvedWhatsappPhone = formatPkPhone(input.whatsappPhone) || callPhone;

  // Atomic in-flight & duplicate admission guard (MUST run before allocating server RegNo/SchoolID counters
  // so rejected duplicate admissions or double-clicks never burn sequence numbers).
  const normLockName = input.name.trim().toLowerCase().replace(/\s+/g, ' ');
  const normLockFather = input.fatherName.trim().toLowerCase().replace(/\s+/g, ' ');
  const admissionLockKey = `${activeTenantId}::${normLockName}::${normLockFather}`;
  if (normLockName && inFlightAdmissionKeys.has(admissionLockKey)) {
    throw new Error(
      `Admission for "${input.name.trim()}" is already being processed. Please wait a moment.`
    );
  }

  const duplicateMatches = findDuplicateStudentMatches(
    {
      name: input.name,
      fatherName: input.fatherName,
      classId: targetClassId,
      phone: callPhone,
      whatsappPhone: resolvedWhatsappPhone,
      bFormNumber: input.bFormNumber,
      regNo: requestedRegNo,
      tenantId: activeTenantId,
      includeArchived: true,
    },
    existingUsers
  );
  const hardDup = duplicateMatches.find((m) => m.severity === 'hard');
  if (hardDup) {
    throw new Error(formatDuplicateAdmissionError(hardDup));
  }
  const activeStrongDup = duplicateMatches.find((m) => !m.isArchived);
  if (activeStrongDup && !input.allowDuplicateIdentity) {
    throw new Error(formatDuplicateAdmissionError(activeStrongDup));
  }

  if (normLockName) {
    inFlightAdmissionKeys.add(admissionLockKey);
  }

  const shouldCreateParent = input.createParentAccount !== false;

  const normalizeDigits = (val?: string) => formatPkPhone(val).replace(/\D/g, '');
  const normalizeCnicDigits = (val?: string) => (val || '').replace(/\D/g, '');
  const normalizeParentName = (val?: string) =>
    (val || '')
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .replace(/\s*\(parent\)\s*$/i, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ');
  const callPhoneDigits = normalizeDigits(callPhone);
  const whatsappDigits = normalizeDigits(resolvedWhatsappPhone);
  const cleanFatherCnic = normalizeCnicDigits(input.fatherCnic);
  const normalizedInputFather = normalizeParentName(input.fatherName);

  const canMatchParent =
    shouldCreateParent &&
    Boolean(input.fatherName.trim()) &&
    Boolean(
      callPhoneDigits.length >= 10 ||
        whatsappDigits.length >= 10 ||
        cleanFatherCnic.length === 13
    );

  // Prevent silent cross-family hijack via shared phone: require CNIC match OR (phone AND normalized parent name match) OR explicit confirmExistingParentLink.
  const existingParent = canMatchParent
    ? existingUsers.find((u) => {
        if (
          u.role !== 'parent' ||
          u.isArchived ||
          u.status === 'inactive' ||
          !assertTenantIsolation(u.tenantId, activeTenantId)
        ) {
          return false;
        }
        const uPhone = normalizeDigits(u.phone);
        const uWhatsapp = normalizeDigits(u.whatsappPhone);
        const matchesCallPhone =
          callPhoneDigits.length >= 10 &&
          (uPhone === callPhoneDigits || uWhatsapp === callPhoneDigits);
        const matchesWhatsapp =
          whatsappDigits.length >= 10 &&
          (uPhone === whatsappDigits || uWhatsapp === whatsappDigits);
        const uCnic = normalizeCnicDigits(u.fatherCnic || u.cnic);
        const matchesCnic = cleanFatherCnic.length === 13 && uCnic === cleanFatherCnic;
        if (matchesCnic) return true;
        if (!(matchesCallPhone || matchesWhatsapp)) return false;
        const existingParentName = normalizeParentName(u.name);
        const matchesName =
          Boolean(normalizedInputFather) &&
          Boolean(existingParentName) &&
          arePersonNamesPhoneticallyMatching(u.name, input.fatherName);
        return matchesName || Boolean(input.confirmExistingParentLink);
      })
    : undefined;

  const generatedParentAccessPassword =
    input.parentAccessPassword?.trim() || generateParentAccessPassword();
  const resolvedParentPin =
    input.pin?.trim() || generateRandomStrongFourDigitPin(callPhone);
  const credentialStatus: 'newly_created' | 'existing_preserved' =
    existingParent ? 'existing_preserved' : 'newly_created';
  // Never leak or copy an existing parent's credential onto responses or student records.
  const returnedParentAccessPassword = existingParent ? '' : generatedParentAccessPassword;
  const studentParentAccessPassword = existingParent ? undefined : generatedParentAccessPassword;
  const studentPin =
    input.pin?.trim() ||
    (existingParent ? undefined : resolvedParentPin);

  // Compensating transaction tracking for atomic rollback on partial failure
  let createdStudentId: string | null = null;
  let createdParentId: string | null = null;
  let updatedParentSnapshot: {
    id: string;
    studentIds: string[];
  } | null = null;
  const createdFeeRecords: FeeRecord[] = [];

  try {
    // Allocate server RegNo/SchoolID only after validation, in-flight lock, and duplicate guard pass
    const yy = resolveRegYear2Digit(now);
    const atomicRegNo = !requestedRegNo
      ? await allocateAtomicCampusIdentifier({
          tenantId: activeTenantId,
          kind: 'student_reg',
          prefix: `BLS-${yy}-`,
          pad: 4,
        })
      : null;
    const assignedRegNo = requestedRegNo
      ? requestedRegNo
      : atomicRegNo && !userIndex.usedIds.has(atomicRegNo.toUpperCase())
        ? atomicRegNo
        : allocateNextRegNoFromIndex(userIndex, classLabelForReg, now);
    userIndex.usedIds.add(assignedRegNo.toUpperCase());
    const atomicStudentSchoolId = await allocateAtomicCampusIdentifier({
      tenantId: activeTenantId,
      kind: 'school_id_student',
      prefix: ROLE_ID_PREFIXES.student || 'STU',
      pad: 3,
    });
    const studentSchoolId =
      atomicStudentSchoolId && !userIndex.usedIds.has(atomicStudentSchoolId.toUpperCase())
        ? atomicStudentSchoolId
        : allocateNextSchoolIdFromIndex(userIndex, 'student');
    userIndex.usedIds.add(studentSchoolId.toUpperCase());

    // 1. Create Student User with all BLS-Cash-Record fields
    const savedStudent = await createUserWithRelations({
      name: input.name.trim(),
      role: 'student',
      schoolId: studentSchoolId,
      skipUserScan: true,
      password: input.password?.trim() || undefined,
      classId: input.classId,
      email: input.email?.trim() || '',
      phone: callPhone,
      whatsappPhone: resolvedWhatsappPhone,
      address: input.address?.trim() || '',
      profilePic: input.profilePic || '',
      regNo: assignedRegNo,
      parentAccessPassword: studentParentAccessPassword,
      fatherName: input.fatherName.trim(),
      bFormNumber: normalizedBForm,
      fatherCnic: input.fatherCnic?.trim() || '',
      previousSchoolName: input.previousSchoolName?.trim() || '',
      admissionDate: admissionDateIso,
      studentLifecycleStatus: 'Active',
      discountType,
      monthlyFee: baseMonthly,
      admissionFee: admDue,
      annualCharges: annDue,
      otherCharges: othDue,
      documents: input.documents || {
        schoolCertAttached: false,
        formBAttached: false,
        fatherCnicAttached: false,
        picsAttached: false,
      },
      pin: studentPin,
      tenantId: activeTenantId,
    });
    createdStudentId = savedStudent.id;

    // 2. Create or Link Parent Account when requested & fatherName + contact/CNIC present
    let savedParent: User | null = null;
    if (canMatchParent) {
      if (existingParent) {
        updatedParentSnapshot = {
          id: existingParent.id,
          studentIds: [...(existingParent.studentIds || [])],
        };
        const mergedIds = Array.from(
          new Set([...(existingParent.studentIds || []), savedStudent.id])
        );
        // Never overwrite an existing parent's credentials or whatsappPhone during child admission
        savedParent = await updateUser(existingParent.id, {
          studentIds: mergedIds,
        });
      } else {
        const atomicParentSchoolId = await allocateAtomicCampusIdentifier({
          tenantId: activeTenantId,
          kind: 'school_id_parent',
          prefix: ROLE_ID_PREFIXES.parent || 'PAR',
          pad: 3,
        });
        const parentSchoolId =
          atomicParentSchoolId && !userIndex.usedIds.has(atomicParentSchoolId.toUpperCase())
            ? atomicParentSchoolId
            : allocateNextSchoolIdFromIndex(userIndex, 'parent');
        userIndex.usedIds.add(parentSchoolId.toUpperCase());
        savedParent = await createUserWithRelations({
          name: input.fatherName.trim(),
          role: 'parent',
          schoolId: parentSchoolId,
          skipUserScan: true,
          email: input.email?.trim() || '',
          phone: callPhone,
          whatsappPhone: resolvedWhatsappPhone,
          address: input.address?.trim() || '',
          fatherCnic: input.fatherCnic?.trim() || '',
          password: generatedParentAccessPassword,
          parentAccessPassword: generatedParentAccessPassword,
          pin: resolvedParentPin,
          studentIds: [savedStudent.id],
          tenantId: activeTenantId,
        });
        createdParentId = savedParent.id;
      }
    }

    // 3. 4-Head Waterfall Initial Fee Allocation (Launch-aware: pre-launch clamps to launchStartDate e.g. January 2027)
    const admissionYmd = admissionDateIso.slice(0, 10);
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(admissionYmd);
    const admissionDateObj = ymdMatch
      ? new Date(Number(ymdMatch[1]), Number(ymdMatch[2]) - 1, Number(ymdMatch[3]), 12, 0, 0)
      : (() => {
          const parsed = new Date(admissionDateIso);
          return Number.isNaN(parsed.getTime()) ? now : parsed;
        })();
    const activeTenantRec = getTenantRecordById(activeTenantId);
    const launchConfig = getFinanceLaunchConfig(activeTenantRec);
    const effectiveCycle = getEffectiveBillingCycle(activeTenantRec, admissionDateObj);
    const isClampedToLaunch =
      Boolean(ymdMatch) && admissionYmd < launchConfig.launchStartDate;
    const currentMonth = effectiveCycle.month;
    const currentYear = effectiveCycle.year;
    const dueDate = isClampedToLaunch
      ? `${effectiveCycle.year}-${String(effectiveCycle.monthNumber).padStart(2, '0')}-08`
      : admissionYmd;

    const discountedMonthly = calculateDiscountedFee(baseMonthly, discountType);
    const monthlyConcession = Math.max(0, baseMonthly - discountedMonthly);

    const mode: 'cash' | 'bank' = input.initialFeeMode === 'bank' ? 'bank' : 'cash';
    const recordedBy = input.recordedBy || 'Admissions Office';

    const initialVoucherNo =
      !skipInitialChallans && collected > 0
        ? generateAtomicVoucherNo('BLS-REC', activeFeeCount)
        : null;

    let remaining = skipInitialChallans ? 0 : collected;

    const heads: Array<{
      feeType: FeeRecord['feeType'];
      due: number;
      alwaysCreateIfZeroBase?: boolean;
      concessionAmount?: number;
      concessionType?: string;
      description: string;
    }> = skipInitialChallans
      ? []
      : [
          {
            feeType: 'admission',
            due: admDue,
            description: 'One-time Admission Fee',
          },
          {
            feeType: 'monthly',
            due: discountedMonthly,
            alwaysCreateIfZeroBase: baseMonthly > 0,
            concessionAmount: monthlyConcession,
            concessionType: discountType,
            description: isExistingEntry
              ? `Monthly Tuition Fee (${currentMonth} ${currentYear})`
              : `1st Month Tuition Fee (${currentMonth} ${currentYear})`,
          },
          {
            feeType: 'annual',
            due: annDue,
            description: 'Annual Session Charges',
          },
          {
            feeType: 'other',
            due: othDue,
            description: 'Other / Prospectus Charges',
          },
        ];

    for (const head of heads) {
      if (head.due <= 0 && !head.alwaysCreateIfZeroBase) continue;
      if (head.feeType === 'annual' && hasAnnualChargeBilledForYear(createdFeeRecords, currentYear)) {
        continue;
      }
      if (
        head.feeType === 'other' &&
        hasOtherChargeBilledForCycle(createdFeeRecords, currentMonth, currentYear)
      ) {
        continue;
      }

      const paidAmt = head.due > 0 && remaining > 0 ? Math.min(remaining, head.due) : 0;
      remaining = Math.max(0, remaining - paidAmt);
      const balance = Math.max(0, head.due - paidAmt);
      const status: FeeRecord['status'] =
        balance === 0 ? 'paid' : paidAmt > 0 ? 'partial' : 'pending';

      const headVoucherNo = paidAmt > 0 && initialVoucherNo ? initialVoucherNo : undefined;
      const payments: Payment[] =
        paidAmt > 0 && headVoucherNo
          ? [
              {
                id: generateSafeEntityId(`pay-${head.feeType}`),
                amount: paidAmt,
                date: nowIso,
                method: mode,
                receiptNo: headVoucherNo,
                receivedBy: recordedBy,
              },
            ]
          : [];

      const feeRecord = await createFeeRecord({
        studentId: savedStudent.id,
        studentName: savedStudent.name,
        classId: input.classId,
        className: resolvedClassName,
        feeType: head.feeType,
        baseFee: head.feeType === 'monthly' ? baseMonthly : head.due,
        totalFee: head.due,
        paid: paidAmt,
        balance,
        dueDate,
        status,
        month: currentMonth,
        year: currentYear,
        payments,
        concessionAmount: head.concessionAmount,
        concessionType: head.concessionType,
        voucherNo: headVoucherNo,
        paymentMode: paidAmt > 0 ? mode : undefined,
        recordedBy,
        description: `${head.description}${paidAmt > 0 ? ' — collected at admission' : ' — billed at admission'}`,
        createdAt: nowIso,
      });

      createdFeeRecords.push(feeRecord);
    }

    // Excess advance payment (matches BLS Cash Record AppViewModel.recordAdmissionInitialFee)
    if (remaining > 0 && initialVoucherNo) {
      const advanceRecord = await createFeeRecord({
        studentId: savedStudent.id,
        studentName: savedStudent.name,
        classId: input.classId,
        className: resolvedClassName,
        feeType: 'monthly',
        baseFee: remaining,
        totalFee: remaining,
        paid: remaining,
        balance: 0,
        dueDate,
        status: 'paid',
        month: `Advance (${currentMonth})`,
        year: currentYear,
        targetMonth: currentMonth,
        targetYear: currentYear,
        payments: [
          {
            id: generateSafeEntityId('pay-advance'),
            amount: remaining,
            date: nowIso,
            method: mode,
            receiptNo: initialVoucherNo,
            receivedBy: recordedBy,
          },
        ],
        voucherNo: initialVoucherNo,
        paymentMode: mode,
        recordedBy,
        description: 'Advance tuition payment collected at admission',
        createdAt: nowIso,
      });
      createdFeeRecords.push(advanceRecord);
    }

    // 4. Record Audit Activity Log (non-critical: never roll back committed admission/fees if logging fails)
    try {
      await recordActivityLog({
        action: `Admitted ${savedStudent.name} (${assignedRegNo}) into ${resolvedClassName}${
          collected > 0
            ? ` — Initial Rs. ${collected.toLocaleString()} collected via ${mode.toUpperCase()} [${initialVoucherNo}]`
            : skipInitialChallans
              ? ' — Existing student data entry (no initial challan)'
              : ''
        }`,
        user: recordedBy,
        role: input.recordedByRole || 'principal',
        type: 'user_management',
        metadata: {
          studentId: savedStudent.id,
          regNo: assignedRegNo,
          parentId: savedParent?.id || null,
          whatsappPhone: resolvedWhatsappPhone,
          initialFeeCollected: collected,
          initialFeeMode: mode,
          initialVoucherNo,
          feeRecordsCount: createdFeeRecords.length,
        },
      });
    } catch (logErr) {
      console.warn('[DataManager] Non-critical activity log write failed after admission:', logErr);
    }

    return {
      regNo: assignedRegNo,
      student: savedStudent,
      parent: savedParent,
      feeRecords: createdFeeRecords,
      feeRecord: createdFeeRecords[0] ?? null,
      initialVoucherNo,
      parentAccessPassword: returnedParentAccessPassword,
      credentialStatus,
    };
  } catch (err) {
    // Compensating rollback in reverse order: feeRecords -> parent -> student
    for (const fee of [...createdFeeRecords].reverse()) {
      if (fee?.id) {
        await deleteFeeRecord(fee.id).catch((rollbackErr) => {
          console.error(
            `[DataManager] Compensating rollback failed for feeRecord "${fee.id}":`,
            rollbackErr
          );
        });
      }
    }
    if (createdParentId) {
      await deleteUser(createdParentId).catch((rollbackErr) => {
        console.error(
          `[DataManager] Compensating rollback failed for created parent "${createdParentId}" (actor may lack users.archive permission):`,
          rollbackErr
        );
      });
    } else if (updatedParentSnapshot) {
      await updateUser(updatedParentSnapshot.id, {
        studentIds: updatedParentSnapshot.studentIds,
      }).catch((rollbackErr) => {
        console.error(
          `[DataManager] Compensating rollback failed while restoring parent "${updatedParentSnapshot.id}" studentIds:`,
          rollbackErr
        );
      });
    }
    if (createdStudentId) {
      await deleteUser(createdStudentId).catch((rollbackErr) => {
        console.error(
          `[DataManager] Compensating rollback failed for created student "${createdStudentId}" (actor may lack users.archive permission):`,
          rollbackErr
        );
      });
    }
    throw err;
  } finally {
    if (normLockName) {
      inFlightAdmissionKeys.delete(admissionLockKey);
    }
  }
};

export const registerStudentAndParent = admitStudentWithInitialFees;

export const DataManager = {
  generateId,
  generateSchoolId,
  generateUniqueSchoolId,
  getCurrentSessionNumber,
  formatClassCode,
  generateNextRegNo,
  generateParentAccessPassword,
  generateRandomStrongFourDigitPin,
  createUserWithRelations,
  updateUserWithRelations,
  deleteUserWithRelations,
  admitStudentWithInitialFees,
  registerStudentAndParent,
};

export { getAllHomework, getSubmissionsByHomework, getSubmissionByHomeworkAndStudent };