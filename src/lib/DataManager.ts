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
  getAllFeeRecords, createFeeRecord, deleteFeeRecord, recordActivityLog,
} from '@/lib/api';
import {
  User, Class, Homework, Submission, UserRole,
  FeeRecord, Payment, StudentLifecycleStatus,
} from '@/types';
import { calculateDiscountedFee, generateAtomicVoucherNo } from '@/lib/financeEngine';
import { syncEngine } from '@/lib/p2p/syncEngine';
import {
  assertTenantIsolation,
  checkTenantQuota,
  getActiveTenantId,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';

// ─────────────────────────────────────────
// ID GENERATORS
// ─────────────────────────────────────────
export const generateId = () => Date.now().toString();

export const generateSchoolId = (role: UserRole): string => {
  const now = new Date();
  const year = now.getFullYear();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');
  
  const prefixes: Record<UserRole, string> = {
    superadmin: 'SUP',
    admin: 'ADM',
    accountant: 'ACC',
    principal: 'PRN',
    teacher: 'TCH',
    student: 'STU',
    parent: 'PAR'
  };

  const rolePrefix = prefixes[role] || 'USR';
  
  // Unique Session Marker
  const session = role === 'student' ? 'ACAD' : 'FAC';
  
  // 4-digit professional random hex
  const hex = Math.floor(Math.random() * 65535).toString(16).toUpperCase().padStart(4, '0');
  
  // Result: STU-202603-ACAD-F3B1
  return `${rolePrefix}-${year}${month}-${session}-${hex}`;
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
 * Generates sequential Registration No in BLS-<Session><Class>-0001 format.
 * Sequence number increments per active tenant across registered students.
 */
export const generateNextRegNo = (
  existingUsers: User[],
  classLabel?: string,
  referenceDate: Date = new Date(),
  tenantId?: string
): string => {
  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  const sessionNum = getCurrentSessionNumber(referenceDate);
  const classToken = formatClassCode(classLabel);
  const prefix = `BLS-${sessionNum}${classToken}-`;

  const students = existingUsers.filter(
    (u) => u.role === 'student' && assertTenantIsolation(u.tenantId, targetTenantId)
  );
  let maxSeq = students.length;

  for (const s of students) {
    if (s.regNo) {
      const match = s.regNo.trim().match(/-(\d+)$/);
      if (match) {
        const suffix = parseInt(match[1], 10);
        if (!Number.isNaN(suffix) && suffix > maxSeq) {
          maxSeq = suffix;
        }
      }
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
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
  password?: string;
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
  tenantId?: string;
}) => {
  const targetTenantId = normalizeTenantId(data.tenantId || getActiveTenantId());
  if (data.role === 'superadmin') {
    throw new Error('SuperAdmin accounts cannot be created via campus user management.');
  }
  if (data.role === 'admin') {
    const existingUsers = await getAllUsers();
    const hasAdmin = existingUsers.some(
      (u) => assertTenantIsolation(u.tenantId, targetTenantId) && u.role === 'admin'
    );
    if (hasAdmin) {
      throw new Error(
        'Only one Root Admin (admin@blsschool.edu.pk / ADM001) is allowed per campus. Additional Admin accounts cannot be created.'
      );
    }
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
  const schoolId = generateSchoolId(data.role);

  const newUserBase: Partial<User> = {
    name: data.name,
    role: data.role,
    schoolId,
    password: data.password || 'welcome123',
    createdAt: new Date().toISOString(),
    status: 'active',
    tenantId: targetTenantId,
    email: data.email || '',
    phone: data.phone || '',
    whatsappPhone: (data.whatsappPhone ?? '').trim() || data.phone || '',
    address: data.address || '',
    profilePic: data.profilePic || '',
    subjects: data.subjects || [],
    studentIds: data.studentIds || [],
    regNo: data.regNo,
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
    pin: data.pin,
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
export const updateUserWithRelations = async (
  userId: string,
  data: {
    name: string;
    subjects?: string[];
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
  }
) => {
  const updatePayload: Partial<User> = { name: data.name };
  if (data.subjects) updatePayload.subjects = data.subjects;
  if (data.newClassId !== undefined) updatePayload.classId = data.newClassId;
  if (data.studentIds !== undefined) updatePayload.studentIds = data.studentIds;
  if (data.email !== undefined) updatePayload.email = data.email;
  if (data.phone !== undefined) updatePayload.phone = data.phone;
  if (data.whatsappPhone !== undefined) updatePayload.whatsappPhone = data.whatsappPhone;
  if (data.address !== undefined) updatePayload.address = data.address;
  if (data.status !== undefined) updatePayload.status = data.status as User['status'];
  if (data.password) updatePayload.password = data.password;
  if (data.regNo !== undefined) updatePayload.regNo = data.regNo;
  if (data.parentAccessPassword !== undefined) updatePayload.parentAccessPassword = data.parentAccessPassword;
  if (data.pin !== undefined) updatePayload.pin = data.pin;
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

  // 1. User update karo
  const updatedUser = await updateUser(userId, updatePayload);

  // 2. Agar Teacher hai aur newClassId di hai to teacherClasses relation sync karo
  if (data.newClassId && updatedUser.role === 'teacher') {
    try {
      const existing = await getTeacherClasses(userId);
      if (!existing.some((tc) => tc.classId === data.newClassId)) {
        await assignClassToTeacher(
          userId,
          data.newClassId,
          data.subjects && data.subjects.length > 0 ? data.subjects[0] : 'All Subjects'
        );
      }
    } catch (e) {
      console.warn('[DataManager] Failed to sync teacherClasses relation on update:', e);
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
  const admDue = validateFeeAmount(input.admissionFee, 'admissionFee');
  const annDue = validateFeeAmount(input.annualCharges, 'annualCharges');
  const othDue = validateFeeAmount(input.otherCharges, 'otherCharges');
  const collected = validateFeeAmount(input.initialFeeCollected, 'initialFeeCollected');

  const [existingUsers, allClasses, existingFees] = await Promise.all([
    getAllUsers(),
    getAllClasses(),
    getAllFeeRecords(),
  ]);

  const targetClass = allClasses.find((c) => c.id === input.classId);
  const classLabelForReg =
    input.className?.trim() ||
    input.classNameLabel?.trim() ||
    targetClass?.name ||
    input.classId;

  const assignedRegNo = input.regNo?.trim()
    ? input.regNo.trim()
    : generateNextRegNo(existingUsers, classLabelForReg, new Date(), activeTenantId);

  const resolvedClassName = targetClass
    ? `${targetClass.name} (${targetClass.section})`
    : input.className?.trim() || input.classNameLabel?.trim() || 'Unassigned';

  const now = new Date();
  const nowIso = now.toISOString();
  const admissionDateIso = input.admissionDate
    ? input.admissionDate.includes('T')
      ? input.admissionDate
      : new Date(`${input.admissionDate}T00:00:00`).toISOString()
    : nowIso;

  const discountType = input.discountType || 'None';

  const callPhone = input.phone.trim();
  const resolvedWhatsappPhone = input.whatsappPhone?.trim() || callPhone;
  const parentAccessPassword =
    input.parentAccessPassword?.trim() || generateParentAccessPassword();

  // Compensating transaction tracking for atomic rollback on partial failure
  let createdStudentId: string | null = null;
  let createdParentId: string | null = null;
  let updatedParentSnapshot: {
    id: string;
    studentIds: string[];
    phone: string;
    whatsappPhone?: string;
  } | null = null;
  const createdFeeRecords: FeeRecord[] = [];

  try {
    // 1. Create Student User with all BLS-Cash-Record fields
    const savedStudent = await createUserWithRelations({
      name: input.name.trim(),
      role: 'student',
      password: input.password || 'welcome123',
      classId: input.classId,
      email: input.email?.trim() || '',
      phone: callPhone,
      whatsappPhone: resolvedWhatsappPhone,
      address: input.address?.trim() || '',
      profilePic: input.profilePic || '',
      regNo: assignedRegNo,
      parentAccessPassword,
      fatherName: input.fatherName.trim(),
      bFormNumber: input.bFormNumber?.trim() || '',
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
      pin: input.pin?.trim() || undefined,
      tenantId: activeTenantId,
    });
    createdStudentId = savedStudent.id;

    // 2. Create or Link Parent Account when requested & fatherName + phone/email present
    let savedParent: User | null = null;
    const shouldCreateParent = input.createParentAccount !== false;
    if (shouldCreateParent && input.fatherName.trim() && (callPhone || input.email?.trim())) {
      const normalizeDigits = (val?: string) => (val || '').replace(/\D/g, '');
      const phoneDigits = normalizeDigits(callPhone);
      const existingParent =
        phoneDigits.length >= 7
          ? existingUsers.find(
              (u) =>
                u.role === 'parent' &&
                assertTenantIsolation(u.tenantId, activeTenantId) &&
                normalizeDigits(u.phone) === phoneDigits
            )
          : undefined;

      if (existingParent) {
        updatedParentSnapshot = {
          id: existingParent.id,
          studentIds: [...(existingParent.studentIds || [])],
          phone: existingParent.phone,
          whatsappPhone: existingParent.whatsappPhone,
        };
        const mergedIds = Array.from(
          new Set([...(existingParent.studentIds || []), savedStudent.id])
        );
        const existingHasPass = Boolean((existingParent as any).password || existingParent.parentAccessPassword);
        savedParent = await updateUser(existingParent.id, {
          studentIds: mergedIds,
          phone: existingParent.phone || callPhone,
          whatsappPhone:
            input.whatsappPhone?.trim() ||
            existingParent.whatsappPhone ||
            resolvedWhatsappPhone,
          ...(!existingHasPass ? { password: parentAccessPassword, parentAccessPassword } : {}),
          ...(input.pin?.trim() ? { pin: input.pin.trim() } : {}),
        });
      } else {
        savedParent = await createUserWithRelations({
          name: input.fatherName.trim(),
          role: 'parent',
          email: input.email?.trim() || '',
          phone: callPhone,
          whatsappPhone: resolvedWhatsappPhone,
          address: input.address?.trim() || '',
          fatherCnic: input.fatherCnic?.trim() || '',
          password: parentAccessPassword,
          parentAccessPassword,
          pin: input.pin?.trim() || undefined,
          studentIds: [savedStudent.id],
          tenantId: activeTenantId,
        });
        createdParentId = savedParent.id;
      }
    }

    // 3. 4-Head Waterfall Initial Fee Allocation
    const currentMonth = now.toLocaleString('en-US', { month: 'long' });
    const currentYear = String(now.getFullYear());
    const dueDate = admissionDateIso.split('T')[0];

    const discountedMonthly = calculateDiscountedFee(baseMonthly, discountType);
    const monthlyConcession = Math.max(0, baseMonthly - discountedMonthly);

    const mode: 'cash' | 'bank' = input.initialFeeMode === 'bank' ? 'bank' : 'cash';
    const recordedBy = input.recordedBy || 'Admissions Office';

    const initialVoucherNo =
      collected > 0 ? generateAtomicVoucherNo('BLS-REC', existingFees.length) : null;

    let remaining = collected;

    const heads: Array<{
      feeType: FeeRecord['feeType'];
      due: number;
      alwaysCreateIfZeroBase?: boolean;
      concessionAmount?: number;
      concessionType?: string;
      description: string;
    }> = [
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
        description: `1st Month Tuition Fee (${currentMonth} ${currentYear})`,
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
                id: `pay-${Date.now()}-${head.feeType}`,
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
        payments: [
          {
            id: `pay-${Date.now()}-advance`,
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

    // 4. Record Audit Activity Log
    await recordActivityLog({
      action: `Admitted ${savedStudent.name} (${assignedRegNo}) into ${resolvedClassName}${
        collected > 0
          ? ` — Initial Rs. ${collected.toLocaleString()} collected via ${mode.toUpperCase()} [${initialVoucherNo}]`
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

    return {
      regNo: assignedRegNo,
      student: savedStudent,
      parent: savedParent,
      feeRecords: createdFeeRecords,
      feeRecord: createdFeeRecords[0] ?? null,
      initialVoucherNo,
      parentAccessPassword,
    };
  } catch (err) {
    // Compensating rollback in reverse order: feeRecords -> parent -> student
    for (const fee of [...createdFeeRecords].reverse()) {
      if (fee?.id) {
        await deleteFeeRecord(fee.id).catch(() => {});
      }
    }
    if (createdParentId) {
      await deleteUser(createdParentId).catch(() => {});
    } else if (updatedParentSnapshot) {
      await updateUser(updatedParentSnapshot.id, {
        studentIds: updatedParentSnapshot.studentIds,
        phone: updatedParentSnapshot.phone,
        whatsappPhone: updatedParentSnapshot.whatsappPhone,
      }).catch(() => {});
    }
    if (createdStudentId) {
      await deleteUser(createdStudentId).catch(() => {});
    }
    throw err;
  }
};

export const registerStudentAndParent = admitStudentWithInitialFees;

export const DataManager = {
  generateId,
  generateSchoolId,
  getCurrentSessionNumber,
  formatClassCode,
  generateNextRegNo,
  generateParentAccessPassword,
  createUserWithRelations,
  updateUserWithRelations,
  deleteUserWithRelations,
  admitStudentWithInitialFees,
  registerStudentAndParent,
};

export { getAllHomework, getSubmissionsByHomework, getSubmissionByHomeworkAndStudent };