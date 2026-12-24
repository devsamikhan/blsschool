import type { AttendanceRecord, StudentAttendance, User } from '@/types';
import {
  extractQrCandidateCodes,
  formatCheckInTime,
} from '@/lib/attendance/qrAttendanceEngine';
import type { TeacherLeaveSummary } from '@/lib/accounting/teacherPayrollEngine';

/**
 * Reserved virtual class_id inside `public.attendance_records` for Teaching Staff QR attendance.
 * Reuses the live Supabase table & real-time sync with zero DB migration required while remaining
 * strictly isolated from student class registers.
 */
export const TEACHER_ATTENDANCE_CLASS_ID = '__TEACHER_ATTENDANCE__';
export const TEACHER_ATTENDANCE_CLASS_NAME = 'Teaching Staff';

export type TeacherAttendanceStatus = 'present' | 'late' | 'leave' | 'absent';

function getLocalTodayYmd(now?: Date): string {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isFutureAttendanceDate(dateYmd: string, now?: Date): boolean {
  const clean = (dateYmd || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  return clean > getLocalTodayYmd(now);
}

function getRecordSortKey(record: AttendanceRecord): { ts: number; locked: number; id: string } {
  const rawTs = record.approvedAt || record.submittedAt || record.createdAt || '';
  const parsed = rawTs ? Date.parse(rawTs) : NaN;
  return {
    ts: Number.isFinite(parsed) ? parsed : 0,
    locked: record.isLocked ? 1 : 0,
    id: String(record.id || ''),
  };
}

function compareTeacherRecordsDeterministically(a: AttendanceRecord, b: AttendanceRecord): number {
  const ka = getRecordSortKey(a);
  const kb = getRecordSortKey(b);
  if (ka.ts !== kb.ts) return ka.ts - kb.ts;
  if (ka.locked !== kb.locked) return ka.locked - kb.locked;
  return ka.id.localeCompare(kb.id);
}

export function isTeacherAttendanceRecord(
  record?: Partial<AttendanceRecord> | { id?: string; classId?: string } | null
): boolean {
  if (!record) return false;
  if (record.classId === TEACHER_ATTENDANCE_CLASS_ID) return true;
  if (typeof record.id === 'string' && record.id.includes(TEACHER_ATTENDANCE_CLASS_ID)) {
    return true;
  }
  return false;
}

export function isActiveTeacherUser(user?: User | null): user is User {
  if (!user) return false;
  if ((user.role || '').toLowerCase() !== 'teacher') return false;
  if (user.isArchived) return false;
  const status = (user.status || '').toLowerCase();
  if (status === 'inactive' || status === 'archived' || status === 'deleted') return false;
  return true;
}

export function canAccessTeacherAttendance(role?: string | null): boolean {
  const normalized = (role || '').toLowerCase().trim();
  return (
    normalized === 'principal' ||
    normalized === 'accountant' ||
    normalized === 'vice_principal'
  );
}

export function buildTeacherQrIndex(users: User[]): Map<string, User> {
  const index = new Map<string, User>();
  const register = (raw: string | undefined, teacher: User) => {
    const clean = (raw || '').trim().toUpperCase();
    if (!clean) return;
    if (!index.has(clean)) {
      index.set(clean, teacher);
    }
  };

  for (const user of users) {
    if (!isActiveTeacherUser(user)) continue;
    register(user.regNo, user);
    register(user.schoolId, user);
    register(user.id, user);
  }
  return index;
}

export interface ResolvedTeacherQrResult {
  teacher: User | null;
  matchedCode: string;
  candidates: string[];
  reason?: 'invalid_qr' | 'not_found' | 'not_teacher';
}

export function resolveActiveTeacherByQrCode(
  rawPayload: string,
  users: User[]
): ResolvedTeacherQrResult {
  const candidates = extractQrCandidateCodes(rawPayload);
  if (candidates.length === 0) {
    return { teacher: null, matchedCode: '', candidates: [], reason: 'invalid_qr' };
  }

  const teacherIndex = buildTeacherQrIndex(users);
  for (const candidate of candidates) {
    const key = candidate.trim().toUpperCase();
    const matched = teacherIndex.get(key);
    if (matched) {
      return { teacher: matched, matchedCode: key, candidates };
    }
  }

  // Check if the code belongs to a student/other role so the scanner gives a helpful message
  const anyOtherMatch = users.find((u) => {
    if (isActiveTeacherUser(u)) return false;
    const keys = [u.regNo, u.schoolId, u.id]
      .filter(Boolean)
      .map((k) => String(k).trim().toUpperCase());
    return candidates.some((c) => keys.includes(c.trim().toUpperCase()));
  });

  if (anyOtherMatch) {
    return {
      teacher: null,
      matchedCode: candidates[0],
      candidates,
      reason: 'not_teacher',
    };
  }

  return {
    teacher: null,
    matchedCode: candidates[0],
    candidates,
    reason: 'not_found',
  };
}

export function getTeacherAttendanceRecordId(tenantId: string, date: string): string {
  return `attendance_${tenantId}_${TEACHER_ATTENDANCE_CLASS_ID}_${date}`;
}

export function findTeacherDayEntry(
  record: AttendanceRecord | null | undefined,
  teacherId: string
): StudentAttendance | undefined {
  if (!record || !Array.isArray(record.records)) return undefined;
  return record.records.find((r) => r.studentId === teacherId);
}

export interface UpsertTeacherEntryParams {
  existingRecord: AttendanceRecord | null | undefined;
  tenantId: string;
  date: string;
  teacher: User;
  status: TeacherAttendanceStatus;
  markedBy: string;
  markedByName: string;
  scanMethod?: 'qr' | 'manual' | 'usb';
  checkInTime?: string;
}

export function buildUpdatedTeacherAttendanceRecord({
  existingRecord,
  tenantId,
  date,
  teacher,
  status,
  markedBy,
  markedByName,
  scanMethod = 'manual',
  checkInTime,
}: UpsertTeacherEntryParams): AttendanceRecord {
  if (isFutureAttendanceDate(date)) {
    throw new Error(`Cannot mark teacher attendance for future date "${date}".`);
  }
  const existingEntries: StudentAttendance[] = Array.isArray(existingRecord?.records)
    ? [...existingRecord!.records]
    : [];
  const existingIdx = existingEntries.findIndex((r) => r.studentId === teacher.id);

  const resolvedTime =
    status === 'present' || status === 'late'
      ? checkInTime || existingEntries[existingIdx]?.checkInTime || formatCheckInTime(new Date())
      : undefined;

  const entry: StudentAttendance = {
    studentId: teacher.id,
    studentName: teacher.name,
    regNo: teacher.regNo || teacher.schoolId || teacher.id,
    phone: teacher.phone || '',
    whatsappPhone: teacher.whatsappPhone || teacher.phone || '',
    status,
    checkInTime: resolvedTime,
    scanMethod,
  };

  if (existingIdx >= 0) {
    existingEntries[existingIdx] = entry;
  } else {
    existingEntries.push(entry);
  }

  return {
    id: existingRecord?.id || getTeacherAttendanceRecordId(tenantId, date),
    classId: TEACHER_ATTENDANCE_CLASS_ID,
    className: TEACHER_ATTENDANCE_CLASS_NAME,
    date,
    records: existingEntries,
    markedBy: markedBy || existingRecord?.markedBy || '',
    markedByName: markedByName || existingRecord?.markedByName || '',
    isLocked: false,
    approvalStatus: 'open_window',
    tenantId,
    createdAt: existingRecord?.createdAt || new Date().toISOString(),
  };
}

/**
 * Summarizes a single teacher's attendance across all TEACHER_ATTENDANCE records
 * for the given YYYY-MM month. Deduplicates deterministically by calendar date
 * (latest timestamp / locked / lexicographically highest record id wins) so
 * payroll leave counts never depend on input array ordering.
 */
export function summarizeTeacherMonthAttendance(
  teacherId: string,
  monthYm: string,
  allAttendance: AttendanceRecord[]
): TeacherLeaveSummary {
  const prefix = `${(monthYm || '').trim()}-`;
  const byDate = new Map<string, StudentAttendance['status']>();

  const matchingRecords = allAttendance
    .filter(
      (record) =>
        isTeacherAttendanceRecord(record) &&
        Boolean(record.date) &&
        record.date.startsWith(prefix) &&
        Array.isArray(record.records)
    )
    .sort(compareTeacherRecordsDeterministically);

  for (const record of matchingRecords) {
    const teacherEntries = record.records.filter((r) => r.studentId === teacherId);
    if (teacherEntries.length === 0) continue;
    // Pick the last matching entry deterministically; if multiple statuses exist within one day,
    // prefer active attendance over unmarked absence if timestamps are absent.
    const statusPriority: Record<StudentAttendance['status'], number> = {
      present: 4,
      late: 3,
      leave: 2,
      absent: 1,
    };
    const chosen = teacherEntries.reduce((best, curr) => {
      if (curr.checkInTime && !best.checkInTime) return curr;
      if (!curr.checkInTime && best.checkInTime) return best;
      return statusPriority[curr.status] >= statusPriority[best.status] ? curr : best;
    });
    byDate.set(record.date, chosen.status);
  }

  let presentDays = 0;
  let lateDays = 0;
  let leaveDays = 0;
  let absentDays = 0;

  for (const status of byDate.values()) {
    if (status === 'present') presentDays += 1;
    else if (status === 'late') lateDays += 1;
    else if (status === 'leave') leaveDays += 1;
    else if (status === 'absent') absentDays += 1;
  }

  return {
    presentDays,
    lateDays,
    leaveDays,
    absentDays,
    totalLeaves: leaveDays + absentDays,
  };
}
