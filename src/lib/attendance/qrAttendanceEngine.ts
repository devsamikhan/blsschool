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
  fetchAPI,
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
  | 'collision'
  | 'class_not_allowed'
  | 'inactive_student'
  | 'register_locked'
  | 'outside_window';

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
  duplicateActiveKeys: Set<string>;
  collisionsByKey: Map<string, User[]>;
}

export interface ResolveStudentQrOptions {
  allowedClassIds?: string[] | Set<string>;
  index?: StudentQrIndex;
}

export interface ResolveStudentQrResult {
  ok: boolean;
  status: 'matched' | 'not_found' | 'collision' | 'inactive_student' | 'class_not_allowed';
  student: User | null;
  normalizedCode: string;
  collidingStudents?: User[];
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
  now?: Date;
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

export const ATTENDANCE_WINDOW_START_LABEL = '05:00 AM';
export const ATTENDANCE_WINDOW_END_LABEL = '09:30 AM';

export const ATTENDANCE_WINDOW_START_MINUTES = 5 * 60; // 300
export const ATTENDANCE_WINDOW_END_MINUTES = 9 * 60 + 30; // 570

export const ATTENDANCE_CLOSED_MESSAGE =
  'Attendance is only open from 05:00 AM to 09:30 AM. Outside these hours, attendance is automatically closed.';

export type AttendanceWindowPhase = 'before_open' | 'open' | 'closed_cutoff';

export interface AttendanceWindowState {
  phase: AttendanceWindowPhase;
  startLabel: string;
  endLabel: string;
  isOpen: boolean;
  isAfterCutoff: boolean;
  minutesRemaining: number;
}

export interface AttendanceClosedNotice {
  title: string;
  message: string;
  romanUrdu: string;
  hoursLabel: string;
  statusLabel: string;
}

/**
 * Returns localized, user-friendly messaging describing why attendance marking is locked
 * outside the `05:00 AM – 09:30 AM` morning window.
 */
export function getAttendanceClosedNotice(
  state?: AttendanceWindowState
): AttendanceClosedNotice {
  const resolved = state ?? getAttendanceWindowState();
  const hoursLabel = `${resolved.startLabel} – ${resolved.endLabel}`;
  const statusLabel =
    resolved.phase === 'before_open'
      ? `Opens at ${resolved.startLabel}`
      : resolved.phase === 'closed_cutoff'
        ? `Closed after ${resolved.endLabel} — View reports anytime`
        : `Open until ${resolved.endLabel}`;

  return {
    title: 'Attendance Closed',
    message: ATTENDANCE_CLOSED_MESSAGE,
    romanUrdu: 'Attendance sirf subha 5:00 AM se 9:30 AM tak hi open hoti hai.',
    hoursLabel,
    statusLabel,
  };
}

/**
 * Computes the morning attendance window state (`05:00 AM – 09:30 AM` local time).
 * Strictly exclusive at `09:30 AM` (totalMinutes === 570 is `closed_cutoff`).
 */
export function getAttendanceWindowState(now?: Date): AttendanceWindowState {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const totalMinutes = d.getHours() * 60 + d.getMinutes();

  let phase: AttendanceWindowPhase;
  if (totalMinutes < ATTENDANCE_WINDOW_START_MINUTES) {
    phase = 'before_open';
  } else if (totalMinutes < ATTENDANCE_WINDOW_END_MINUTES) {
    phase = 'open';
  } else {
    phase = 'closed_cutoff';
  }

  return {
    phase,
    startLabel: ATTENDANCE_WINDOW_START_LABEL,
    endLabel: ATTENDANCE_WINDOW_END_LABEL,
    isOpen: phase === 'open',
    isAfterCutoff: phase === 'closed_cutoff',
    minutesRemaining:
      phase === 'open' ? Math.max(0, ATTENDANCE_WINDOW_END_MINUTES - totalMinutes) : 0,
  };
}

export interface AutoStageAttendanceParams {
  date?: string;
  now?: Date;
  classList: Class[];
  students: User[];
  existingAttendance: AttendanceRecord[];
  actor: Pick<User, 'id' | 'name' | 'role'>;
}

export interface AutoStageAttendanceResult {
  stagedCount: number;
  stagedClassIds: string[];
  updatedRecords: AttendanceRecord[];
}

export interface ApproveClassAttendanceParams {
  classIds: string[];
  date?: string;
  classList: Class[];
  students: User[];
  existingAttendance: AttendanceRecord[];
  actor: Pick<User, 'id' | 'name' | 'role'>;
}

export interface ApproveClassAttendanceResult {
  approvedCount: number;
  approvedClassIds: string[];
  updatedRecords: AttendanceRecord[];
  notificationsSent: number;
  notificationsSkipped: number;
  notificationsFailed: number;
}

const studentIndexCache = new WeakMap<User[], StudentQrIndex>();
const classDateScanQueues = new Map<string, Promise<unknown>>();

function runSerializedScan<T>(queueKey: string, task: () => Promise<T>): Promise<T> {
  const prev = classDateScanQueues.get(queueKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const tail = next.finally(() => {
    if (classDateScanQueues.get(queueKey) === tail) {
      classDateScanQueues.delete(queueKey);
    }
  });
  classDateScanQueues.set(queueKey, tail);
  return next;
}

function normalizeLookupKey(value?: string | null): string {
  if (!value) return '';
  return String(value).trim().replace(/\s+/g, ' ').toUpperCase();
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

  // 1. Reject unverified ED25519.<payloadB64>.<signature> tokens (no signature verification here)
  if (/^ED25519\./i.test(trimmed)) {
    return [];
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

  // 5. Key-value prefix or multiline label: prioritize REG NO / REG / REGISTRATION before generic ID/QR lines
  const regLabelRegex =
    /(?:^|[\r\n,;])\s*(?:reg(?:istration)?\s*(?:no|number)?)\s*[:=]\s*([^\r\n,;|]+)/gi;
  for (const match of trimmed.matchAll(regLabelRegex)) {
    if (match[1]) push(match[1]);
  }
  const otherLabelRegex =
    /(?:^|[\r\n,;])\s*(?:bls[\s-]*qr|student[\s_-]*id|school[\s_-]*id|id|qr)\s*[:=]\s*([^\r\n,;|]+)/gi;
  for (const match of trimmed.matchAll(otherLabelRegex)) {
    if (match[1]) push(match[1]);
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
    duplicateActiveKeys: new Set(),
    collisionsByKey: new Map(),
  };

  const registerActiveKey = (map: Map<string, User>, key: string, user: User) => {
    if (!key) return;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, user);
      return;
    }
    if (existing.id !== user.id) {
      index.duplicateActiveKeys.add(key);
      const list = index.collisionsByKey.get(key) || [existing];
      if (!list.some((item) => item.id === user.id)) {
        list.push(user);
      }
      index.collisionsByKey.set(key, list);
    }
  };

  for (const user of students) {
    if (!user || user.role !== 'student') continue;
    const regKey = normalizeLookupKey(user.regNo);
    const schoolKey = normalizeLookupKey(user.schoolId);
    const idKey = normalizeLookupKey(user.id);

    if (isActiveEnrolledStudent(user)) {
      registerActiveKey(index.activeByRegNo, regKey, user);
      registerActiveKey(index.activeBySchoolId, schoolKey, user);
      registerActiveKey(index.activeById, idKey, user);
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
    if (index.duplicateActiveKeys.has(code)) {
      const collidingStudents = index.collisionsByKey.get(code) || [];
      return {
        ok: false,
        status: 'collision',
        student: null,
        normalizedCode: code,
        collidingStudents,
      };
    }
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
      if (options?.allowedClassIds !== undefined) {
        const allowedSet =
          options.allowedClassIds instanceof Set
            ? options.allowedClassIds
            : new Set(options.allowedClassIds);
        if (!allowedSet.has(inactiveMatch.classId)) {
          return {
            ok: false,
            status: 'class_not_allowed',
            student: inactiveMatch,
            normalizedCode: code,
          };
        }
      }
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

const TEACHER_ATTENDANCE_MARKER = '__TEACHER_ATTENDANCE__';

function isTeacherAttendanceEntry(
  record?: { id?: string; classId?: string } | null
): boolean {
  if (!record) return false;
  return (
    record.classId === TEACHER_ATTENDANCE_MARKER ||
    (typeof record.id === 'string' && record.id.includes(TEACHER_ATTENDANCE_MARKER))
  );
}

function findTodayClassRecord(
  classId: string,
  date: string,
  existingAttendance: AttendanceRecord[]
): AttendanceRecord | null {
  if (classId === TEACHER_ATTENDANCE_MARKER) return null;
  const activeTenantId = getActiveTenantId();
  const fromStore = reactiveStore
    .getCollection<AttendanceRecord>('attendance', activeTenantId)
    .filter((a) => assertTenantIsolation(a?.tenantId, activeTenantId) && !isTeacherAttendanceEntry(a))
    .find((a) => a.classId === classId && a.date === date);

  if (fromStore) return fromStore;

  return (
    existingAttendance
      .filter((a) => assertTenantIsolation(a?.tenantId, activeTenantId) && !isTeacherAttendanceEntry(a))
      .find((a) => a.classId === classId && a.date === date) || null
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
    now,
    autoCreateMissingRecord = true,
    scanMethod = 'qr',
    notifyParentOnArrival = false,
  } = params;

  const windowState = getAttendanceWindowState(now);
  if (!windowState.isOpen) {
    return {
      status: 'outside_window',
      normalizedCode: extractRegNoFromQrPayload(rawCode),
      student: null,
      studentClass: null,
      attendanceRecord: null,
      studentEntry: null,
      message: ATTENDANCE_CLOSED_MESSAGE,
    };
  }

  const resolution = resolveActiveStudentByQrCode(rawCode, students, {
    allowedClassIds,
  });

  if (resolution.status === 'collision') {
    const names = (resolution.collidingStudents || []).map((s) => s.name).filter(Boolean);
    const namesLabel = names.length > 0 ? ` (${names.join(', ')})` : '';
    return {
      status: 'collision',
      normalizedCode: resolution.normalizedCode,
      student: null,
      studentClass: null,
      attendanceRecord: null,
      studentEntry: null,
      message: `Duplicate RegNo / School ID collision for "${resolution.normalizedCode}"${namesLabel}. Please resolve duplicate IDs before scanning or mark manually.`,
    };
  }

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

  const activeTenantId = getActiveTenantId();
  const queueKey = `${activeTenantId}:${student.classId}:${date}`;

  return runSerializedScan(queueKey, async () => {
    const existingRecord = findTodayClassRecord(student.classId, date, existingAttendance);

    if (
      existingRecord &&
      (existingRecord.isLocked !== false ||
        existingRecord.approvalStatus === 'approved' ||
        existingRecord.approvalStatus === 'pending_principal')
    ) {
      return {
        status: 'register_locked',
        normalizedCode: resolution.normalizedCode,
        student,
        studentClass,
        attendanceRecord: existingRecord,
        studentEntry: null,
        message:
          existingRecord.approvalStatus === 'approved'
            ? `${classLabel} register for ${date} is approved by Principal and locked.`
            : existingRecord.approvalStatus === 'pending_principal'
              ? `${classLabel} register for ${date} is pending Principal approval and locked.`
              : `${classLabel} register for ${date} is already locked.`,
      };
    }

    if (existingRecord) {
      const existingEntry = existingRecord.records.find((r) => r.studentId === student.id);
      if (
        existingEntry &&
        (existingEntry.status === 'present' ||
          existingEntry.status === 'late' ||
          existingEntry.status === 'leave')
      ) {
        const statusLabel =
          existingEntry.status === 'late'
            ? 'Late'
            : existingEntry.status === 'leave'
              ? 'On Leave'
              : 'Present';
        return {
          status: 'already_marked',
          normalizedCode: resolution.normalizedCode,
          student,
          studentClass,
          attendanceRecord: existingRecord,
          studentEntry: existingEntry,
          checkInTime: existingEntry.checkInTime,
          message: `${student.name} is already marked ${statusLabel} today${existingEntry.checkInTime ? ` (${existingEntry.checkInTime})` : ''}.`,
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
    // Keep live unlocked QR scans in 'open_window' so subsequent scans accumulate cleanly;
    // 'pending_principal' is applied strictly by finalizeQrAttendanceRegisters / autoStageAttendanceAfterCutoff.
    const draftApprovalStatus = 'open_window' as const;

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
        approvalStatus: draftApprovalStatus,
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
        approvalStatus: draftApprovalStatus,
        submittedAt: nowIso,
        createdAt: nowIso,
      });
    }

    let notifiedParent = false;
    if (notifyParentOnArrival) {
      try {
        const notifId = `notif-arrival-${activeTenantId}-${student.id}-${date}`;
        const existingNotifs = reactiveStore
          .getCollection<ParentNotification & { targetDate?: string }>(
            'parentNotifications',
            activeTenantId
          )
          .filter((n) => assertTenantIsolation(n?.tenantId, activeTenantId));
        const alreadySent = existingNotifs.some(
          (n) =>
            n.id === notifId ||
            (n.studentId === student.id &&
              n.type === 'general' &&
              n.title === 'Arrival Check-In Confirmed' &&
              (n.targetDate === date ||
                (typeof n.message === 'string' && n.message.includes(date))))
        );
        if (!alreadySent) {
          const methodLabel = scanMethod === 'usb' ? 'USB Scanner' : 'QR Scan';
          const payload: Omit<ParentNotification, 'id'> & { id?: string; targetDate?: string } = {
            id: notifId,
            studentId: student.id,
            studentName: student.name,
            studentRegNo: regNo,
            classId: student.classId,
            className: classLabel,
            title: 'Arrival Check-In Confirmed',
            message: `${student.name} (${regNo || 'Student'}) checked in at school via ${methodLabel} at ${checkInTime} on ${date}.`,
            type: 'general',
            senderName: actor.name,
            senderRole: actor.role || 'staff',
            channel: 'push',
            isRead: false,
            targetDate: date,
            createdAt: nowIso,
          };
          await createParentNotification(payload);
          notifiedParent = true;
        }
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
  });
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

  const activeTenantId = getActiveTenantId();
  const queueKey = `${activeTenantId}:${classId}:${date}`;

  return runSerializedScan(queueKey, async () => {
    const existingRecord = findTodayClassRecord(classId, date, existingAttendance);
    if (!existingRecord) {
      return {
        ok: false,
        attendanceRecord: null,
        message: 'No attendance record found to undo.',
      };
    }
    if (existingRecord.isLocked !== false || existingRecord.approvalStatus === 'approved') {
      return {
        ok: false,
        attendanceRecord: existingRecord,
        message:
          existingRecord.approvalStatus === 'approved'
            ? 'Register is approved by Principal and cannot be reverted.'
            : 'Register is already locked and cannot be reverted.',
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
  });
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

  const uniqueClassIds = Array.from(new Set(classIds)).filter(
    (cid) => Boolean(cid) && cid !== TEACHER_ATTENDANCE_MARKER
  );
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

  const matchesAbsentNotifDate = (
    notif: ParentNotification & { targetDate?: string },
    targetYmd: string
  ): boolean => {
    if (typeof notif.targetDate === 'string' && notif.targetDate.trim() === targetYmd) {
      return true;
    }
    const msgMatch = /\b(\d{4}-\d{2}-\d{2})\b/.exec(notif.message || '');
    if (msgMatch) return msgMatch[1] === targetYmd;
    if (notif.createdAt) {
      const parsed = new Date(notif.createdAt);
      if (!Number.isNaN(parsed.getTime())) {
        return todayLocalYmd(parsed) === targetYmd;
      }
    }
    return false;
  };

  for (const cid of uniqueClassIds) {
    const cls = classList.find((c) => c.id === cid) || null;
    const classLabel = formatClassLabel(cls);
    const existingRecord = findTodayClassRecord(cid, date, existingAttendance);
    if (existingRecord && existingRecord.isLocked !== false) {
      skippedLockedCount += 1;
      continue;
    }

    const classStudents = activeStudents.filter((s) => s.classId === cid);
    if (classStudents.length === 0 && !existingRecord) continue;

    const existingByStudentId = new Map<string, StudentAttendance>();
    (existingRecord?.records || []).forEach((r) => {
      existingByStudentId.set(r.studentId, r);
    });

    const finalRecords: StudentAttendance[] =
      classStudents.length > 0
        ? classStudents.map((stu) => {
            const prev = existingByStudentId.get(stu.id);
            const regNo = prev?.regNo || stu.regNo || stu.schoolId || '';
            const phone = prev?.phone || formatPkPhone(stu.phone) || stu.phone || '';
            const whatsappPhone =
              prev?.whatsappPhone ||
              formatPkPhone(stu.whatsappPhone || stu.phone) ||
              stu.whatsappPhone ||
              stu.phone ||
              '';

            if (
              prev &&
              (prev.status === 'present' || prev.status === 'late' || prev.status === 'leave')
            ) {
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
          })
        : existingRecord?.records || [];

    if (existingRecord) {
      await updateAttendance(existingRecord.id, {
        records: finalRecords,
        markedBy: actor.id,
        markedByName: actor.name,
        isLocked: true,
        approvalStatus:
          existingRecord.approvalStatus === 'approved' ? 'approved' : 'pending_principal',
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
        approvalStatus: 'pending_principal',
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
      const activeTenantId = getActiveTenantId();
      const existingNotifs = reactiveStore
        .getCollection<ParentNotification & { targetDate?: string }>(
          'parentNotifications',
          activeTenantId
        )
        .filter((n) => assertTenantIsolation(n?.tenantId, activeTenantId));

      const entriesToNotify = absentEntries.filter((entry) => {
        const notifId = `notif-absent-${activeTenantId}-${entry.studentId}-${date}`;
        return !existingNotifs.some(
          (n) =>
            n.id === notifId ||
            (n.studentId === entry.studentId &&
              n.type === 'absent' &&
              matchesAbsentNotifDate(n, date))
        );
      });

      if (entriesToNotify.length > 0) {
        const results = await Promise.allSettled(
          entriesToNotify.map((entry) =>
            createParentNotification({
              id: `notif-absent-${activeTenantId}-${entry.studentId}-${date}`,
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
              targetDate: date,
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

function buildFinalizedClassEntries(
  classStudents: User[],
  existingRecord: AttendanceRecord | null
): StudentAttendance[] {
  if (classStudents.length === 0) {
    return existingRecord?.records || [];
  }

  const existingByStudentId = new Map<string, StudentAttendance>();
  (existingRecord?.records || []).forEach((r) => {
    existingByStudentId.set(r.studentId, r);
  });

  return classStudents.map((stu) => {
    const prev = existingByStudentId.get(stu.id);
    const regNo = prev?.regNo || stu.regNo || stu.schoolId || '';
    const phone = prev?.phone || formatPkPhone(stu.phone) || stu.phone || '';
    const whatsappPhone =
      prev?.whatsappPhone ||
      formatPkPhone(stu.whatsappPhone || stu.phone) ||
      stu.whatsappPhone ||
      stu.phone ||
      '';

    if (
      prev &&
      (prev.status === 'present' || prev.status === 'late' || prev.status === 'leave')
    ) {
      return {
        ...prev,
        studentName: prev.studentName || stu.name,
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
}

async function patchAttendanceWithUnlockIfAuthorized(
  existingRecord: AttendanceRecord,
  patch: Partial<AttendanceRecord>,
  actor: Pick<User, 'id' | 'name' | 'role'>
): Promise<AttendanceRecord> {
  if (existingRecord.isLocked !== false) {
    try {
      await updateAttendance(existingRecord.id, { isLocked: false });
    } catch (err) {
      const hasSessionUser =
        typeof localStorage !== 'undefined' && Boolean(localStorage.getItem('bls_user'));
      const canActorApprove = ['principal', 'vice_principal', 'admin', 'superadmin'].includes(
        String(actor.role || '').toLowerCase()
      );
      if (!hasSessionUser && canActorApprove) {
        return fetchAPI<AttendanceRecord>(`/attendance/${existingRecord.id}`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        });
      }
      throw err;
    }
  }
  return updateAttendance(existingRecord.id, patch);
}

/**
 * Automatically stages all unapproved / open morning attendance registers at or after
 * `09:30 AM` into `approvalStatus: 'pending_principal'` without dispatching parent alerts.
 */
export async function autoStageAttendanceAfterCutoff(
  params: AutoStageAttendanceParams
): Promise<AutoStageAttendanceResult> {
  const { date, now, classList, students, existingAttendance, actor } = params;
  const refDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  if (!getAttendanceWindowState(refDate).isAfterCutoff) {
    return { stagedCount: 0, stagedClassIds: [], updatedRecords: [] };
  }

  const targetDate = date || todayLocalYmd(refDate);
  const nowIso = refDate.toISOString();
  const activeStudents = students.filter(isActiveEnrolledStudent);

  const stagedClassIds: string[] = [];
  const updatedRecords: AttendanceRecord[] = [];

  for (const cls of classList) {
    if (!cls?.id || cls.id === TEACHER_ATTENDANCE_MARKER) continue;
    const classStudents = activeStudents.filter((s) => s.classId === cls.id);
    if (classStudents.length === 0) continue;

    const existingRecord = findTodayClassRecord(cls.id, targetDate, existingAttendance);
    if (existingRecord?.approvalStatus === 'approved') continue;

    if (existingRecord?.approvalStatus === 'pending_principal') {
      const existingIds = new Set((existingRecord.records || []).map((r) => r.studentId));
      if (classStudents.every((s) => existingIds.has(s.id))) {
        continue;
      }
    }

    const stagedRecords = buildFinalizedClassEntries(classStudents, existingRecord);
    const classLabel = formatClassLabel(cls);

    const saved = existingRecord
      ? await patchAttendanceWithUnlockIfAuthorized(
          existingRecord,
          {
            className: existingRecord.className || classLabel,
            records: stagedRecords,
            markedBy: existingRecord.markedBy || actor.id,
            markedByName: existingRecord.markedByName || actor.name,
            isLocked: true,
            approvalStatus: 'pending_principal',
            windowClosedAt: existingRecord.windowClosedAt || nowIso,
            submittedAt: existingRecord.submittedAt || nowIso,
          },
          actor
        )
      : await createAttendance({
          classId: cls.id,
          className: classLabel,
          date: targetDate,
          records: stagedRecords,
          markedBy: actor.id,
          markedByName: actor.name,
          isLocked: true,
          approvalStatus: 'pending_principal',
          windowClosedAt: nowIso,
          submittedAt: nowIso,
          createdAt: nowIso,
        });

    stagedClassIds.push(cls.id);
    updatedRecords.push(saved);
  }

  return {
    stagedCount: stagedClassIds.length,
    stagedClassIds,
    updatedRecords,
  };
}

/**
 * Principal class-wise approval: finalizes unscanned active students as `absent`,
 * locks & marks the register `approved`, and dispatches official daily attendance
 * report `ParentNotification` items for EVERY active student in the class.
 */
export async function approveClassAttendanceAndNotifyParents(
  params: ApproveClassAttendanceParams
): Promise<ApproveClassAttendanceResult> {
  const {
    classIds,
    date = todayLocalYmd(),
    classList,
    students,
    existingAttendance,
    actor,
  } = params;

  const uniqueClassIds = Array.from(new Set(classIds)).filter(
    (cid) => Boolean(cid) && cid !== TEACHER_ATTENDANCE_MARKER
  );
  const activeStudents = students.filter(isActiveEnrolledStudent);
  const nowIso = new Date().toISOString();
  const activeTenantId = getActiveTenantId();

  const approvedClassIds: string[] = [];
  const updatedRecords: AttendanceRecord[] = [];
  let notificationsSent = 0;
  let notificationsSkipped = 0;
  let notificationsFailed = 0;

  for (const cid of uniqueClassIds) {
    const cls = classList.find((c) => c.id === cid) || null;
    const classLabel = formatClassLabel(cls);
    const existingRecord = findTodayClassRecord(cid, date, existingAttendance);
    const classStudents = activeStudents.filter((s) => s.classId === cid);

    if (classStudents.length === 0 && !existingRecord) continue;

    const finalRecords = buildFinalizedClassEntries(classStudents, existingRecord);
    const saved = existingRecord
      ? await patchAttendanceWithUnlockIfAuthorized(
          existingRecord,
          {
            className: existingRecord.className || classLabel,
            records: finalRecords,
            markedBy: existingRecord.markedBy || actor.id,
            markedByName: existingRecord.markedByName || actor.name,
            isLocked: true,
            approvalStatus: 'approved',
            approvedBy: actor.id,
            approvedByName: actor.name,
            approvedAt: nowIso,
            parentReportSentAt: nowIso,
            submittedAt: existingRecord.submittedAt || nowIso,
          },
          actor
        )
      : await createAttendance({
          classId: cid,
          className: classLabel,
          date,
          records: finalRecords,
          markedBy: actor.id,
          markedByName: actor.name,
          isLocked: true,
          approvalStatus: 'approved',
          approvedBy: actor.id,
          approvedByName: actor.name,
          approvedAt: nowIso,
          parentReportSentAt: nowIso,
          submittedAt: nowIso,
          createdAt: nowIso,
        });

    approvedClassIds.push(cid);
    updatedRecords.push(saved);

    const presentCount = finalRecords.filter((r) => r.status === 'present').length;
    const absentCount = finalRecords.filter((r) => r.status === 'absent').length;
    const lateCount = finalRecords.filter((r) => r.status === 'late').length;
    const leaveCount = finalRecords.filter((r) => r.status === 'leave').length;
    const totalEnrolled = finalRecords.length;

    const existingNotifs = reactiveStore
      .getCollection<ParentNotification>('parentNotifications', activeTenantId)
      .filter((n) => assertTenantIsolation(n?.tenantId, activeTenantId));
    const existingNotifIds = new Set(existingNotifs.map((n) => n.id));

    const entriesToNotify = finalRecords.filter((entry) => {
      const notifId = `notif-daily-report-${activeTenantId}-${entry.studentId}-${date}`;
      if (existingNotifIds.has(notifId)) {
        notificationsSkipped += 1;
        return false;
      }
      return true;
    });

    if (entriesToNotify.length > 0) {
      const results = await Promise.allSettled(
        entriesToNotify.map((entry) => {
          const notifId = `notif-daily-report-${activeTenantId}-${entry.studentId}-${date}`;
          const isPresentOrLate = entry.status === 'present' || entry.status === 'late';
          const checkInTime = isPresentOrLate ? entry.checkInTime : undefined;
          const scanMethod = isPresentOrLate ? entry.scanMethod : undefined;
          const statusTitle =
            entry.status === 'present'
              ? 'Present'
              : entry.status === 'late'
                ? 'Late'
                : entry.status === 'leave'
                  ? 'On Leave'
                  : 'Absent';

          return createParentNotification({
            id: notifId,
            studentId: entry.studentId,
            studentName: entry.studentName,
            studentRegNo: entry.regNo,
            classId: cid,
            className: classLabel,
            title: `Daily Attendance Report — ${statusTitle}`,
            message: `${entry.studentName} (${classLabel}) was marked ${statusTitle}${checkInTime ? ` at ${checkInTime}` : ''} on ${date}. Approved by ${actor.name}.`,
            type: entry.status === 'absent' ? 'absent' : 'general',
            senderName: actor.name,
            senderRole: actor.role || 'principal',
            channel: 'push',
            targetDate: date,
            attendanceStatus: entry.status,
            ...(checkInTime ? { checkInTime } : {}),
            approvedByName: actor.name,
            reportData: {
              className: classLabel,
              date,
              status: entry.status,
              ...(checkInTime ? { checkInTime } : {}),
              ...(scanMethod ? { scanMethod } : {}),
              presentCount,
              absentCount,
              lateCount,
              leaveCount,
              totalEnrolled,
              approvedByName: actor.name,
              approvedAt: nowIso,
            },
            isRead: false,
            createdAt: nowIso,
          } as Omit<ParentNotification, 'id'> & { id: string });
        })
      );

      results.forEach((res) => {
        if (res.status === 'fulfilled') notificationsSent += 1;
        else notificationsFailed += 1;
      });
    }
  }

  return {
    approvedCount: approvedClassIds.length,
    approvedClassIds,
    updatedRecords,
    notificationsSent,
    notificationsSkipped,
    notificationsFailed,
  };
}
