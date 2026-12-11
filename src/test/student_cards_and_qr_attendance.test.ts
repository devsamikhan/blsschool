import { describe, it, expect, beforeEach } from 'vitest';
import jsQR from 'jsqr';
import { getQrBooleanMatrix, buildRealQrSvg } from '@/lib/pdf/qrMatrix';
import {
  DEFAULT_CARD_VALIDITY_LABEL,
  buildIdCardPrintHtml,
  mapUsersToIdCards,
} from '@/lib/pdf/idCardPrinter';
import { generateClientA4IdCardsPdfBytes } from '@/lib/pdf/clientA4PdfEngine';
import {
  applyQrAttendanceScan,
  extractQrCandidateCodes,
  finalizeQrAttendanceRegisters,
  resolveActiveStudentByQrCode,
  revertQrAttendanceScan,
} from '@/lib/attendance/qrAttendanceEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import { setActiveTenantId } from '@/lib/saas/tenantManager';
import { todayLocalYmd } from '@/lib/teacher/teacherScope';
import type { AttendanceRecord, Class, User } from '@/types';

const SAMPLE_CLASSES: Class[] = [
  {
    id: 'cls-9a',
    name: 'Class 9',
    section: 'A',
    maxStudents: 40,
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cls-10a',
    name: 'Class 10',
    section: 'A',
    maxStudents: 40,
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const SAMPLE_STUDENTS: User[] = [
  {
    id: 'stu-1',
    name: 'Ahmed Raza',
    fatherName: 'Muhammad Tariq',
    role: 'student',
    schoolId: 'STU001',
    regNo: 'BLS-202609A-0001',
    password: '',
    email: 'stu1@bls.edu.pk',
    phone: '03001234567',
    whatsappPhone: '+923001234567',
    address: 'Esakhel',
    classId: 'cls-9a',
    subjects: [],
    profilePic: '',
    status: 'active',
    studentLifecycleStatus: 'Active',
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'stu-2',
    name: 'Zainab Fatima',
    fatherName: 'Khalid Mehmood',
    role: 'student',
    schoolId: 'STU002',
    regNo: 'BLS-202609A-0002',
    password: '',
    email: 'stu2@bls.edu.pk',
    phone: '+923117654321',
    whatsappPhone: '+923117654321',
    address: 'Esakhel',
    classId: 'cls-9a',
    subjects: [],
    profilePic: '',
    status: 'active',
    studentLifecycleStatus: 'Active',
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'stu-3',
    name: 'Hamza Khan',
    fatherName: 'Aslam Khan',
    role: 'student',
    schoolId: 'STU003',
    regNo: 'BLS-202610A-0001',
    password: '',
    email: 'stu3@bls.edu.pk',
    phone: '+923215551234',
    whatsappPhone: '+923215551234',
    address: 'Mianwali',
    classId: 'cls-10a',
    subjects: [],
    profilePic: '',
    status: 'active',
    studentLifecycleStatus: 'Active',
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'stu-left',
    name: 'Saad Alumni',
    fatherName: 'Imran Ali',
    role: 'student',
    schoolId: 'STU004',
    regNo: 'BLS-202609A-0099',
    password: '',
    email: 'stu4@bls.edu.pk',
    phone: '+923339998877',
    whatsappPhone: '+923339998877',
    address: 'Esakhel',
    classId: 'cls-9a',
    subjects: [],
    profilePic: '',
    status: 'inactive',
    isArchived: true,
    studentLifecycleStatus: 'Left',
    tenantId: 'bls-test-campus',
    createdAt: '2026-01-01T00:00:00Z',
  },
];

function renderQrMatrixToRgba(matrix: boolean[][], scale = 6, quiet = 4) {
  const n = matrix.length;
  const side = (n + quiet * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4);
  data.fill(255);
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (!matrix[r][c]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = (c + quiet) * scale + dx;
          const py = (r + quiet) * scale + dy;
          const idx = (py * side + px) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = 255;
        }
      }
    }
  }
  return { data, side };
}

describe('Student ID Card (Real QR) & QR Auto-Attendance System', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId('bls-test-campus');
    reactiveStore.setCollection('classes', SAMPLE_CLASSES, 'bls-test-campus', false);
    reactiveStore.setCollection('users', SAMPLE_STUDENTS, 'bls-test-campus', false);
    reactiveStore.setCollection('attendance', [], 'bls-test-campus', false);
    reactiveStore.setCollection('parentNotifications', [], 'bls-test-campus', false);
  });

  it('generates a real ISO-18004 QR matrix & SVG that jsQR decodes back to the exact student regNo', () => {
    const regNo = 'BLS-202609A-0001';
    const matrix = getQrBooleanMatrix(regNo);
    expect(matrix.length).toBeGreaterThanOrEqual(21);

    const { data, side } = renderQrMatrixToRgba(matrix);
    const decoded = jsQR(data, side, side);
    expect(decoded).not.toBeNull();
    expect(decoded?.data).toBe(regNo);

    const svg = buildRealQrSvg(regNo, '#0f172a', 84);
    expect(svg).toContain('<svg');
    expect(svg).toContain(`aria-label="QR Code for ${regNo}"`);
    expect(svg).toContain('<path');
  });

  it('renders Student Name, Father Name, +923 Contact, Valid from 2026 - 2028, School Name & QR in HTML & PDF', () => {
    const cards = mapUsersToIdCards([SAMPLE_STUDENTS[0]], SAMPLE_CLASSES);
    expect(cards[0].validityLabel).toBe(DEFAULT_CARD_VALIDITY_LABEL);
    expect(cards[0].emergencyPhone).toBe('+923001234567');

    const html = buildIdCardPrintHtml(cards, {
      schoolName: 'Bismillah Logical School',
      classes: SAMPLE_CLASSES,
      printedByName: 'Admin One',
      printedByRole: 'admin',
    });

    expect(html).toContain('Ahmed Raza');
    expect(html).toContain('Muhammad Tariq');
    expect(html).toContain('+923001234567');
    expect(html).toContain('Valid from 2026 - 2028');
    expect(html).toContain('Bismillah Logical School');
    expect(html).toContain('BLS-202609A-0001');

    const pdfBytes = generateClientA4IdCardsPdfBytes({
      schoolName: 'Bismillah Logical School',
      cards,
      validityLabel: 'Valid from 2026 - 2028',
    });
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText.startsWith('%PDF-1.')).toBe(true);
    expect(pdfText).toContain('Ahmed Raza');
    expect(pdfText).toContain('Valid from 2026 - 2028');
  });

  it('auto-marks Present on QR scan, accumulates multiple students without locking early, blocks duplicates/inactive/unassigned classes, and finalizes cleanly', async () => {
    const today = todayLocalYmd();
    const teacherActor = { id: 'tch-1', name: 'Sir Bilal', role: 'teacher' };

    expect(extractQrCandidateCodes('  bls-202609a-0001  ')).toContain('BLS-202609A-0001');

    // Scan #1: Class 9-A student #1
    const res1 = await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0001',
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
      markTime: '07:58 AM',
      scanMethod: 'qr',
      notifyParentOnArrival: true,
    });
    expect(res1.status).toBe('marked');
    expect(res1.student?.id).toBe('stu-1');
    expect(res1.attendanceRecord?.isLocked).toBe(false);
    expect(res1.studentEntry?.status).toBe('present');
    expect(res1.studentEntry?.checkInTime).toBe('07:58 AM');
    expect(res1.studentEntry?.scanMethod).toBe('qr');
    expect(res1.notifiedParent).toBe(true);

    // Duplicate scan of Student #1 -> already_marked
    const dupRes = await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0001',
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
    });
    expect(dupRes.status).toBe('already_marked');

    // Scan #2: Class 9-A student #2 -> appends into same unlocked class register
    const res2 = await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0002',
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
      markTime: '08:03 AM',
      scanMethod: 'usb',
    });
    expect(res2.status).toBe('marked');
    expect(res2.attendanceRecord?.records).toHaveLength(2);
    expect(res2.attendanceRecord?.isLocked).toBe(false);

    // Unassigned class check for Teacher -> blocked
    const wrongClassRes = await applyQrAttendanceScan({
      rawCode: 'BLS-202610A-0001',
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
    });
    expect(wrongClassRes.status).toBe('class_not_allowed');

    // Inactive / Left student -> blocked
    const inactiveCheck = resolveActiveStudentByQrCode('BLS-202609A-0099', SAMPLE_STUDENTS);
    expect(inactiveCheck.status).toBe('inactive_student');

    // Revert Student #2 before lock
    const reverted = await revertQrAttendanceScan({
      studentId: 'stu-2',
      classId: 'cls-9a',
      date: today,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
    });
    expect(reverted.ok).toBe(true);
    expect(reverted.attendanceRecord?.records).toHaveLength(1);

    // Finalize & Lock Class 9-A -> marks Zainab absent and locks register
    const finalized = await finalizeQrAttendanceRegisters({
      classIds: ['cls-9a'],
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      date: today,
      sendAbsenteeNotifications: true,
    });
    expect(finalized.lockedCount).toBe(1);
    expect(finalized.totalPresent).toBe(1);
    expect(finalized.totalAbsent).toBe(1);

    // Scanning after register is locked -> blocked
    const postLock = await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0002',
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
    });
    expect(postLock.status).toBe('register_locked');
  });
});
