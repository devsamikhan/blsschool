import {
  AttendanceRecord,
  Class,
  ParentNotification,
  StudentAttendance,
  User,
} from '@/types';
import {
  createAttendance,
  createParentNotification,
  updateAttendance,
} from '@/lib/api';
import { formatPkPhone } from '@/lib/phoneUtils';
import { reactiveStore } from '@/lib/reactiveStore';
import { assertTenantIsolation, getActiveTenantId } from '@/lib/saas/tenantManager';
import { isActiveEnrolledStudent, todayLocalYmd } from '@/lib/teacher/teacherScope';

export type QrScanStatus =
  | 'marked'
  | 'already_marked'
  | 'not_found'
  | 'class_not_allowed'
  | 'inactive_student'
  | 'register_locked';

export interface QrScanActor {
  id: string;
  name: string;
  role?: string;
}

export interface StudentQrIndex {
  activeByRegNo: Map<string, User>;
  activeBySchoolId: Map<string, User>;
  activeById: Map<string, User>;
  inactiveByRegNo: Map<string, User>;
  inactiveBySchoolId: Map<string, User>;
  inactiveById: Map<string, User>;
}

export interface ResolveStudentQrOptions {
  allowedClassIds?: string[] | Set<string>;
  index?: StudentQrIndex;
}

export interface ResolveStudentQrResult {
  ok: boolean;
  status: 'matched' | 'not_found' | 'inactive_student' | 'class_not_allowed';
  student: User | null;
  normalizedCode: string;
}

export interface ApplyQrAttendanceScanParams {
  rawCode: string;
  classList: Class[];
  students: User[];
  existingAttendance: AttendanceRecord[];
  actor: QrScanActor;
  allowedClassIds?: string[] | Set<string>;
  date?: string;
  markTime?: string | Date;
  autoCreateMissingRecord?: boolean;
  scanMethod?: 'qr' | 'usb';
  notifyParentOnArrival?: boolean;
}

export interface ApplyQrAttendanceScanResult {
  status: QrScanStatus;
  normalizedCode: string;
  student: User | null;
  studentClass: Class | null;
  attendanceRecord: AttendanceRecord | null;
  studentEntry: StudentAttendance | null;
  checkInTime?: string;
  message: string;
  notifiedParent?: boolean;
}

export interface RevertQrAttendanceScanParams {
  studentId: string;
  classId: string;
  date?: string;
  existingAttendance?: AttendanceRecord[];
  actor: QrScanActor;
  allowedClassIds?: string[] | Set<string>;
}

export interface FinalizeQrAttendanceParams {
  classIds: string[];
  classList: Class[];
  students: User[];
  existingAttendance: AttendanceRecord[];
  actor: QrScanActor;
  date?: string;
  sendAbsenteeNotifications?: boolean;
  allowedClassIds?: string[] | Set<string>;
}

export interface FinalizeQrAttendanceResult {
  lockedCount: number;
  skippedLockedCount: number;
  totalPresent: number;
  totalAbsent: number;
  totalLate: number;
  alertsSent: number;
  alertsFailed: number;
}

const studentIndexCache = new WeakMap<User[], StudentQrIndex>();

function normalizeLookupKey(value?: string | null): string {
  if (!value) return '';
  return String(value).trim().replace(/\s+/g, ' ').toUpperCase();
}

function decodeBase64Utf8(b64: string): string {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(padded, 'base64').toString('utf8');
  }
  return '';
}

function formatClassLabel(cls?: Class | null): string {
  if (!cls) return 'Class';
  return `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
}

export function formatCheckInTime(markTime?: string | Date): string {
  if (typeof markTime === 'string' && markTime.trim()) {
    return markTime.trim();
  }
  const d = markTime instanceof Date && !Number.isNaN(markTime.getTime()) ? markTime : new Date();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const suffix = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${suffix}`;
}

/**
 * Extracts ordered candidate identifiers from any BLS QR / Barcode payload:
 * - Plain RegNo (`BLS-202609A-0001`) or School ID (`STU001`)
 * - ID Card pipe format (`schoolId|regNo|name|role`)
 * - Welcome Slip cryptographic token (`ED25519.<base64>.<sig>`)
 * - JSON payloads (`{"regNo": "...", "schoolId": "..."}`)
 * - URLs or query strings (`?regNo=BLS-202609A-0001`)
 * - Key-value strings (`REG:BLS-202609A-0001`, `REGNO=...`)
 */
export function extractQrCandidateCodes(rawText: string): string[] {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return [];

  const candidates: string[] = [];
  const push = (val?: unknown) => {
    if (typeof val !== 'string' && typeof val !== 'number') return;
    const norm = normalizeLookupKey(String(val));
    if (norm && !candidates.includes(norm)) {
      candidates.push(norm);
    }
  };

  // 1. ED25519.<payloadB64>.<signature> from tokenGenerator.ts / UserWelcomeSlipModal
  if (/^ED25519\.[A-Za-z0-9+/=_-]+\.[A-Za-z0-9+/=_-]+$/i.test(trimmed)) {
    const parts = trimmed.split('.');
    try {
      const jsonStr = decodeBase64Utf8(parts[1] || '');
      if (jsonStr) {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        push(parsed.regNo as string);
        push(parsed.reg_no as string);
        push(parsed.school_id as string);
        push(parsed.schoolId as string);
        push(parsed.user_id as string);
        push(parsed.userId as string);
      }
    } catch {
      /* ignore malformed token payload */
    }
  }

  // 2. JSON object payload
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        push(parsed.regNo as string);
        push(parsed.reg_no as string);
        push(parsed.registrationNo as string);
        push(parsed.reg as string);
        push(parsed.schoolId as string);
        push(parsed.school_id as string);
        push(parsed.studentId as string);
        push(parsed.userId as string);
        push(parsed.id as string);
      }
    } catch {
      /* ignore invalid JSON */
    }
  }

  // 3. Pipe-delimited ID card payload: `${schoolId}|${regNo}|${name}|${role}`
  if (trimmed.includes('|')) {
    const parts = trimmed.split('|').map((p) => p.trim());
    if (parts.length >= 2) {
      // Prioritize explicit regNo slot (index 1) then schoolId slot (index 0)
      push(parts[1]);
      push(parts[0]);
    }
  }

  // 4. URL / Query string (?regNo=... or regNo=...)
  if (trimmed.includes('=') && (trimmed.includes('?') || trimmed.includes('&') || /^(reg|regno|schoolid|studentid|id|code)=/i.test(trimmed))) {
    try {
      const queryPart = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1) : trimmed;
      const params = new URLSearchParams(queryPart);
      for (const key of ['regNo', 'reg_no', 'regno', 'reg', 'schoolId', 'school_id', 'code', 'studentId', 'id']) {
        const val = params.get(key);
        if (val) push(val);
      }
    } catch {
      /* ignore query parse failure */
    }
  }

  // 5. Key-value prefix or multiline label: `REG:BLS-202609A-0001`, `Reg No: ...`
  const labeledMatch = trimmed.match(
    /(?:^|[\r\n,;])\s*(?:reg(?:istration)?\s*(?:no|number)?|bls[\s-]*qr|student[\s_-]*id|school[\s_-]*id|id|qr)\s*[:=]\s*([^\r\n,;|]+)/i
  );
  if (labeledMatch?.[1]) {
    push(labeledMatch[1]);
  }

  // 6. Plain direct code fallback
  push(trimmed);

  return candidates;
}

/**
 * Extracts a single clean normalized RegNo (or primary identifier) from plain or structured QR text.
 */
export function extractRegNoFromQrPayload(rawText: string): string {
  const candidates = extractQrCandidateCodes(rawText);
  return candidates[0] || '';
}

/**
 * Builds an O(1) lookup index across active & inactive students by regNo, schoolId, and id.
 * Automatically cached in a WeakMap per `students` array reference.
 */
export function buildStudentQrIndex(students: User[]): StudentQrIndex {
  const cached = studentIndexCache.get(students);
  if (cached) return cached;

  const index: StudentQrIndex = {
    activeByRegNo: new Map(),
    activeBySchoolId: new Map(),
    activeById: new Map(),
    inactiveByRegNo: new Map(),
    inactiveBySchoolId: new Map(),
    inactiveById: new Map(),
  };

  for (const user of students) {
    if (!user || user.role !== 'student') continue;
    const regKey = normalizeLookupKey(user.regNo);
    const schoolKey = normalizeLookupKey(user.schoolId);
    const idKey = normalizeLookupKey(user.id);

    if (isActiveEnrolledStudent(user)) {
      if (regKey && !index.activeByRegNo.has(regKey)) index.activeByRegNo.set(regKey, user);
      if (schoolKey && !index.activeBySchoolId.has(schoolKey)) index.activeBySchoolId.set(schoolKey, user);
      if (idKey && !index.activeById.has(idKey)) index.activeById.set(idKey, user);
    } else {
      if (regKey && !index.inactiveByRegNo.has(regKey)) index.inactiveByRegNo.set(regKey, user);
      if (schoolKey && !index.inactiveBySchoolId.has(schoolKey)) index.inactiveBySchoolId.set(schoolKey, user);
      if (idKey && !index.inactiveById.has(idKey)) index.inactiveById.set(idKey, user);
    }
  }

  studentIndexCache.set(students, index);
  return index;
}

/**
 * O(1) indexed lookup matching `regNo` (with `schoolId` and `id` fallback) across
 * active non-archived enrolled students, optionally scoped to `allowedClassIds`.
 */
export function resolveActiveStudentByQrCode(
  rawCode: string,
  students: User[],
  options?: ResolveStudentQrOptions
): ResolveStudentQrResult {
  const candidates = extractQrCandidateCodes(rawCode);
  const normalizedCode = candidates[0] || '';
  if (candidates.length === 0) {
    return { ok: false, status: 'not_found', student: null, normalizedCode: '' };
  }

  const index = options?.index || buildStudentQrIndex(students);

  let activeMatch: User | undefined;
  let matchedKey = normalizedCode;

  for (const code of candidates) {
    const found =
      index.activeByRegNo.get(code) ||
      index.activeBySchoolId.get(code) ||
      index.activeById.get(code);
    if (found) {
      activeMatch = found;
      matchedKey = code;
      break;
    }
  }

  if (activeMatch) {
    if (options?.allowedClassIds !== undefined) {
      const allowedSet =
        options.allowedClassIds instanceof Set
          ? options.allowedClassIds
          : new Set(options.allowedClassIds);
      if (!allowedSet.has(activeMatch.classId)) {
        return {
          ok: false,
          status: 'class_not_allowed',
          student: activeMatch,
          normalizedCode: matchedKey,
        };
      }
    }

    return {
      ok: true,
      status: 'matched',
      student: activeMatch,
      normalizedCode: matchedKey,
    };
  }

  for (const code of candidates) {
    const inactiveMatch =
      index.inactiveByRegNo.get(code) ||
      index.inactiveBySchoolId.get(code) ||
      index.inactiveById.get(code);
    if (inactiveMatch) {
      return {
        ok: false,
        status: 'inactive_student',
        student: inactiveMatch,
        normalizedCode: code,
      };
    }
  }

  return { ok: false, status: 'not_found', student: null, normalizedCode };
}

function findTodayClassRecord(
  classId: string,
  date: string,
  existingAttendance: AttendanceRecord[]
): AttendanceRecord | null {
  const activeTenantId = getActiveTenantId();
  const fromStore = reactiveStore
    .getCollection<AttendanceRecord>('attendance', activeTenantId)
    .filter((a) => assertTenantIsolation(a?.tenantId, activeTenantId))
    .find((a) => a.classId === classId && a.date === date);

  if (fromStore) return fromStore;

  return (
    existingAttendance.find((a) => a.classId === classId && a.date === date) || null
  );
}

/**
 * Resolves a scanned student QR/barcode and creates or updates today's unlocked
 * `AttendanceRecord` with `status: 'present'`, `checkInTime`, and `scanMethod`.
 */
export async function applyQrAttendanceScan(
  params: ApplyQrAttendanceScanParams
): Promise<ApplyQrAttendanceScanResult> {
  const {
    rawCode,
    classList,
    students,
    existingAttendance,
    actor,
    allowedClassIds,
    date = todayLocalYmd(),
    markTime,
    autoCreateMissingRecord = true,
    scanMethod = 'qr',
    notifyParentOnArrival = false,
  } = params;

  const resolution = resolveActiveStudentByQrCode(rawCode, students, {
    allowedClassIds,
  });

  if (resolution.status === 'not_found' || !resolution.student) {
    return {
      status: 'not_found',
      normalizedCode: resolution.normalizedCode,
      student: null,
      studentClass: null,
      attendanceRecord: null,
      studentEntry: null,
      message: resolution.normalizedCode
        ? `No enrolled student matches "${resolution.normalizedCode}".`
        : 'Empty or unreadable QR code.',
    };
  }

  const student = resolution.student;
  const studentClass = classList.find((c) => c.id === student.classId) || null;
  const classLabel = formatClassLabel(studentClass);

  if (resolution.status === 'inactive_student') {
    return {
      status: 'inactive_student',
      normalizedCode: resolution.normalizedCode,
      student,
      studentClass,
      attendanceRecord: null,
      studentEntry: null,
      message: `${student.name} (${student.regNo || student.schoolId}) is inactive or archived.`,
    };
  }

  if (resolution.status === 'class_not_allowed') {
    return {
      status: 'class_not_allowed',
      normalizedCode: resolution.normalizedCode,
      student,
      studentClass,
      attendanceRecord: null,
      studentEntry: null,
      message: `${student.name} belongs to ${classLabel}, which is not in your assigned classes.`,
    };
  }

  const existingRecord = findTodayClassRecord(student.classId, date, existingAttendance);

  if (existingRecord && existingRecord.isLocked !== false) {
    return {
      status: 'register_locked',
      normalizedCode: resolution.normalizedCode,
      student,
      studentClass,
      attendanceRecord: existingRecord,
      studentEntry: null,
      message: `${classLabel} register for ${date} is already locked.`,
    };
  }

  if (existingRecord) {
    const existingEntry = existingRecord.records.find((r) => r.studentId === student.id);
    if (existingEntry && existingEntry.status === 'present') {
      return {
        status: 'already_marked',
        normalizedCode: resolution.normalizedCode,
        student,
        studentClass,
        attendanceRecord: existingRecord,
        studentEntry: existingEntry,
        checkInTime: existingEntry.checkInTime,
        message: `${student.name} is already marked Present today${existingEntry.checkInTime ? ` (${existingEntry.checkInTime})` : ''}.`,
      };
    }
  } else if (!autoCreateMissingRecord) {
    return {
      status: 'not_found',
      normalizedCode: resolution.normalizedCode,
      student,
      studentClass,
      attendanceRecord: null,
      studentEntry: null,
      message: `No open attendance register found for ${classLabel} on ${date}.`,
    };
  }

  const checkInTime = formatCheckInTime(markTime);
  const regNo = student.regNo || student.schoolId || '';
  const phone = formatPkPhone(student.phone) || student.phone || '';
  const whatsappPhone =
    formatPkPhone(student.whatsappPhone || student.phone) ||
    student.whatsappPhone ||
    student.phone ||
    '';

  const newEntry: StudentAttendance = {
    studentId: student.id,
    studentName: student.name,
    regNo,
    phone,
    whatsappPhone,
    status: 'present',
    checkInTime,
    scanMethod,
  };

  let savedRecord: AttendanceRecord;
  const nowIso = new Date().toISOString();

  if (existingRecord) {
    const hasEntry = existingRecord.records.some((r) => r.studentId === student.id);
    const nextRecords = hasEntry
      ? existingRecord.records.map((r) => (r.studentId === student.id ? newEntry : r))
      : [...existingRecord.records, newEntry];

    // Omit isLocked so teachers can update an unlocked live QR record without triggering unlock-only RBAC
    savedRecord = await updateAttendance(existingRecord.id, {
      records: nextRecords,
      markedBy: actor.id,
      markedByName: actor.name,
    });
  } else {
    savedRecord = await createAttendance({
      classId: student.classId,
      className: classLabel,
      date,
      records: [newEntry],
      markedBy: actor.id,
      markedByName: actor.name,
      isLocked: false,
      submittedAt: nowIso,
      createdAt: nowIso,
    });
  }

  let notifiedParent = false;
  if (notifyParentOnArrival) {
    try {
      const payload: Omit<ParentNotification, 'id'> = {
        studentId: student.id,
        studentName: student.name,
        studentRegNo: regNo,
        classId: student.classId,
        className: classLabel,
        title: 'Arrival Check-In Confirmed',
        message: `${student.name} (${regNo || 'Student'}) checked in at school via QR at ${checkInTime} on ${date}.`,
        type: 'general',
        senderName: actor.name,
        senderRole: actor.role || 'staff',
        channel: 'push',
        isRead: false,
        createdAt: nowIso,
      };
      await createParentNotification(payload);
      notifiedParent = true;
    } catch {
      notifiedParent = false;
    }
  }

  return {
    status: 'marked',
    normalizedCode: resolution.normalizedCode,
    student,
    studentClass,
    attendanceRecord: savedRecord,
    studentEntry: newEntry,
    checkInTime,
    notifiedParent,
    message: `${student.name} (${classLabel}) marked Present at ${checkInTime}.`,
  };
}

/**
 * Reverts an accidental QR/USB scan on an unlocked attendance register back to unmarked
 * so the student can either remain absent or be scanned again.
 */
export async function revertQrAttendanceScan(
  params: RevertQrAttendanceScanParams
): Promise<{ ok: boolean; attendanceRecord: AttendanceRecord | null; message: string }> {
  const {
    studentId,
    classId,
    date = todayLocalYmd(),
    existingAttendance = [],
    actor,
    allowedClassIds,
  } = params;

  if (allowedClassIds !== undefined) {
    const allowedSet =
      allowedClassIds instanceof Set ? allowedClassIds : new Set(allowedClassIds);
    if (!allowedSet.has(classId)) {
      return {
        ok: false,
        attendanceRecord: null,
        message: 'Class is outside your assigned scope and cannot be reverted.',
      };
    }
  }

  const existingRecord = findTodayClassRecord(classId, date, existingAttendance);
  if (!existingRecord) {
    return {
      ok: false,
      attendanceRecord: null,
      message: 'No attendance record found to undo.',
    };
  }
  if (existingRecord.isLocked !== false) {
    return {
      ok: false,
      attendanceRecord: existingRecord,
      message: 'Register is already locked and cannot be reverted.',
    };
  }

  const nextRecords = existingRecord.records.filter((r) => r.studentId !== studentId);
  const updated = await updateAttendance(existingRecord.id, {
    records: nextRecords,
    markedBy: actor.id,
    markedByName: actor.name,
  });

  return {
    ok: true,
    attendanceRecord: updated,
    message: 'Scan reverted. Student is now unmarked.',
  };
}

/**
 * Marks all remaining unscanned active students in the specified class(es) as Absent,
 * locks the attendance register(s), and optionally dispatches Parent App absentee alerts.
 */
export async function finalizeQrAttendanceRegisters(
  params: FinalizeQrAttendanceParams
): Promise<FinalizeQrAttendanceResult> {
  const {
    classIds,
    classList,
    students,
    existingAttendance,
    actor,
    date = todayLocalYmd(),
    sendAbsenteeNotifications = true,
    allowedClassIds,
  } = params;

  let lockedCount = 0;
  let skippedLockedCount = 0;
  let totalPresent = 0;
  let totalAbsent = 0;
  let totalLate = 0;
  let alertsSent = 0;
  let alertsFailed = 0;

  const uniqueClassIds = Array.from(new Set(classIds)).filter(Boolean);
  if (allowedClassIds !== undefined) {
    const allowedSet =
      allowedClassIds instanceof Set ? allowedClassIds : new Set(allowedClassIds);
    const outOfScope = uniqueClassIds.filter((cid) => !allowedSet.has(cid));
    if (outOfScope.length > 0) {
      throw new Error(
        `Access denied: class(es) ${outOfScope.join(', ')} are outside your assigned scope.`
      );
    }
  }
  const activeStudents = students.filter(isActiveEnrolledStudent);
  const nowIso = new Date().toISOString();

  for (const cid of uniqueClassIds) {
    const cls = classList.find((c) => c.id === cid) || null;
    const classLabel = formatClassLabel(cls);
    const classStudents = activeStudents.filter((s) => s.classId === cid);
    if (classStudents.length === 0) continue;

    const existingRecord = findTodayClassRecord(cid, date, existingAttendance);
    if (existingRecord && existingRecord.isLocked !== false) {
      skippedLockedCount += 1;
      continue;
    }

    const existingByStudentId = new Map<string, StudentAttendance>();
    (existingRecord?.records || []).forEach((r) => {
      existingByStudentId.set(r.studentId, r);
    });

    const finalRecords: StudentAttendance[] = classStudents.map((stu) => {
      const prev = existingByStudentId.get(stu.id);
      const regNo = prev?.regNo || stu.regNo || stu.schoolId || '';
      const phone = prev?.phone || formatPkPhone(stu.phone) || stu.phone || '';
      const whatsappPhone =
        prev?.whatsappPhone ||
        formatPkPhone(stu.whatsappPhone || stu.phone) ||
        stu.whatsappPhone ||
        stu.phone ||
        '';

      if (prev && (prev.status === 'present' || prev.status === 'late' || prev.status === 'leave')) {
        return {
          ...prev,
          regNo,
          phone,
          whatsappPhone,
        };
      }

      return {
        studentId: stu.id,
        studentName: stu.name,
        regNo,
        phone,
        whatsappPhone,
        status: 'absent',
      };
    });

    if (existingRecord) {
      await updateAttendance(existingRecord.id, {
        records: finalRecords,
        markedBy: actor.id,
        markedByName: actor.name,
        isLocked: true,
        submittedAt: nowIso,
      });
    } else {
      await createAttendance({
        classId: cid,
        className: classLabel,
        date,
        records: finalRecords,
        markedBy: actor.id,
        markedByName: actor.name,
        isLocked: true,
        submittedAt: nowIso,
        createdAt: nowIso,
      });
    }

    lockedCount += 1;
    const absentEntries = finalRecords.filter((r) => r.status === 'absent');
    totalPresent += finalRecords.filter((r) => r.status === 'present').length;
    totalAbsent += absentEntries.length;
    totalLate += finalRecords.filter((r) => r.status === 'late').length;

    if (sendAbsenteeNotifications && absentEntries.length > 0) {
      const results = await Promise.allSettled(
        absentEntries.map((entry) =>
          createParentNotification({
            studentId: entry.studentId,
            studentName: entry.studentName,
            studentRegNo: entry.regNo,
            classId: cid,
            className: classLabel,
            title: 'Absentee Alert',
            message: `${entry.studentName} was marked Absent on ${date}.`,
            type: 'absent',
            senderName: actor.name,
            senderRole: actor.role || 'staff',
            channel: 'push',
            isRead: false,
            createdAt: nowIso,
          })
        )
      );
      results.forEach((res) => {
        if (res.status === 'fulfilled') alertsSent += 1;
        else alertsFailed += 1;
      });
    }
  }

  return {
    lockedCount,
    skippedLockedCount,
    totalPresent,
    totalAbsent,
    totalLate,
    alertsSent,
    alertsFailed,
  };
}
