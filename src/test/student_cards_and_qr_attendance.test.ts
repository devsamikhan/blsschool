import React from 'react';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import jsQR from 'jsqr';
import { StudentCardModal } from '@/components/cards/StudentCardModal';
import { StudentCardsPage } from '@/pages/shared/StudentCardsPage';
import { getQrBooleanMatrix, buildRealQrSvg } from '@/lib/pdf/qrMatrix';
import {
  DEFAULT_CARD_VALIDITY_LABEL,
  buildIdCardPrintHtml,
  mapUsersToIdCards,
} from '@/lib/pdf/idCardPrinter';
import {
  resolveCanonicalCardContact,
  resolveCanonicalCardRegNo,
  resolveCardRoleTheme,
} from '@/lib/pdf/idCardSpec';
import { generateClientA4IdCardsPdfBytes } from '@/lib/pdf/clientA4PdfEngine';
import { AuthContext, AuthContextType } from '@/contexts/AuthContext/AuthContext';
import type { SaaSTenant } from '@/types';
import {
  applyQrAttendanceScan,
  approveClassAttendanceAndNotifyParents,
  autoStageAttendanceAfterCutoff,
  extractQrCandidateCodes,
  finalizeQrAttendanceRegisters,
  getAttendanceWindowState,
  resolveActiveStudentByQrCode,
  revertQrAttendanceScan,
} from '@/lib/attendance/qrAttendanceEngine';
import {
  getStoredScannerSoundMode,
  playWelcomeFeedback,
  setStoredScannerSoundMode,
  stopScannerSpeech,
} from '@/lib/attendance/scannerAudio';
import { AuthProvider, createSealedSessionToken } from '@/contexts/AuthContext';
import { Login, formatPkMobileLoginInput } from '@/pages/auth/Login';
import { createAttendance, getAllAttendance, getAllParentNotifications, loginUser } from '@/lib/api';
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
      now: new Date(2026, 11, 15, 7, 30, 0),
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
      now: new Date(2026, 11, 15, 7, 30, 0),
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
      now: new Date(2026, 11, 15, 7, 30, 0),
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
      now: new Date(2026, 11, 15, 7, 30, 0),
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
      now: new Date(2026, 11, 15, 7, 30, 0),
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: teacherActor,
      allowedClassIds: ['cls-9a'],
      date: today,
    });
    expect(postLock.status).toBe('register_locked');
  });

  afterEach(() => {
    stopScannerSpeech();
    vi.useRealTimers();
    delete (window as { BlsNativeTts?: unknown }).BlsNativeTts;
    localStorage.removeItem('bls_user');
    localStorage.removeItem('bls_session');
  });

  it('triggers debounced Welcome Voice via BlsNativeTts and interrupts rapid consecutive scans cleanly', () => {
    vi.useFakeTimers();
    const speakMock = vi.fn();
    const stopMock = vi.fn();
    (window as unknown as { BlsNativeTts?: unknown }).BlsNativeTts = {
      isAvailable: () => true,
      speak: speakMock,
      stop: stopMock,
    };

    expect(getStoredScannerSoundMode()).toBe('voice');
    setStoredScannerSoundMode('chime');
    expect(getStoredScannerSoundMode()).toBe('chime');
    setStoredScannerSoundMode('voice');
    expect(getStoredScannerSoundMode()).toBe('voice');

    // Two rapid scans 20ms apart -> cancels first and speaks ONLY single word "Welcome"
    playWelcomeFeedback('Ahmed Raza (Morning)', 'voice');
    vi.advanceTimersByTime(20);
    playWelcomeFeedback('Zainab Bibi', 'voice');
    vi.advanceTimersByTime(90);

    expect(stopMock).toHaveBeenCalled();
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(speakMock).toHaveBeenCalledWith('Welcome', 1.03);
  });

  it('merges concurrent class attendance creates deterministically, preserves late status on QR scan, and blocks accountant writes', async () => {
    const today = todayLocalYmd();
    const adminActor = {
      id: 'adm-1',
      name: 'Root Admin',
      schoolId: 'ADM001',
      role: 'admin' as const,
      password: '',
      email: '',
      phone: '+923001112233',
      address: '',
      classId: '',
      subjects: [],
      profilePic: '',
      status: 'active' as const,
      tenantId: 'bls-test-campus',
      createdAt: '2026-01-01T00:00:00Z',
    };
    localStorage.setItem('bls_user', JSON.stringify(adminActor));
    localStorage.setItem('bls_session', createSealedSessionToken(adminActor, Date.now() + 60_000));

    await createAttendance({
      classId: 'cls-9a',
      className: 'Class 9 (A)',
      date: today,
      records: [{ studentId: 'stu-1', studentName: 'Ahmed Raza', status: 'late', checkInTime: '08:20 AM', scanMethod: 'manual' }],
      markedBy: 'tch-9',
      markedByName: 'Sir Tariq',
      submittedAt: new Date().toISOString(),
      isLocked: false,
    });

    await createAttendance({
      classId: 'cls-9a',
      className: 'Class 9 (A)',
      date: today,
      records: [{ studentId: 'stu-2', studentName: 'Zainab Bibi', status: 'present', checkInTime: '08:21 AM', scanMethod: 'qr' }],
      markedBy: 'adm-1',
      markedByName: 'Root Admin',
      submittedAt: new Date().toISOString(),
      isLocked: false,
    });

    const all = await getAllAttendance();
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(`attendance_bls-test-campus_cls-9a_${today}`);
    expect(all[0].records.map((r) => r.studentId)).toEqual(expect.arrayContaining(['stu-1', 'stu-2']));

    // Re-scanning an already-marked Late student preserves 'late' instead of overwriting to 'present'
    const lateScan = await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0001',
      now: new Date(2026, 11, 15, 7, 30, 0),
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: all,
      actor: adminActor,
      date: today,
    });
    expect(lateScan.status).toBe('already_marked');
    expect(lateScan.attendanceRecord?.records.find((r) => r.studentId === 'stu-1')?.status).toBe('late');

    // Accountant role must be blocked from mutating attendance
    const accountantActor = { ...adminActor, id: 'acc-1', schoolId: 'ACC001', role: 'accountant' as const };
    localStorage.setItem('bls_user', JSON.stringify(accountantActor));
    localStorage.setItem('bls_session', createSealedSessionToken(accountantActor, Date.now() + 60_000));
    await expect(
      createAttendance({
        classId: 'cls-9a',
        className: 'Class 9 (A)',
        date: today,
        records: [],
        markedBy: 'acc-1',
        markedByName: 'Accountant',
        submittedAt: new Date().toISOString(),
        isLocked: false,
      })
    ).rejects.toThrow();
  });

  it('renders Both-Sided Minimalist StudentCardModal (Front w/ School Logo + Pure White Back Big QR) matching Print & PDF', () => {
    const tinyLogoPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVR42mNkYPhfDwAEggH+J/V5twAAAABJRU5ErkJggg==';
    const studentNoFather: User = {
      ...SAMPLE_STUDENTS[0],
      fatherName: '',
    };

    render(
      React.createElement(StudentCardModal, {
        isOpen: true,
        onClose: () => {},
        students: [studentNoFather],
        classes: SAMPLE_CLASSES,
        schoolName: 'BLS Model High School',
        schoolLogoUrl: tinyLogoPng,
      })
    );

    expect(screen.getAllByText('Ahmed Raza').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('BLS Model High School').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('+923001234567').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Valid from 2026 - 2028').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Guardian')).toBeNull();

    const logoImg = document.querySelector(`img[src="${tinyLogoPng}"]`);
    expect(logoImg).not.toBeNull();

    // Print HTML & Client A4 PDF parity with custom logoDataUrl & Fold+Cut both-sided layout
    const cards = mapUsersToIdCards([studentNoFather], SAMPLE_CLASSES);
    const html = buildIdCardPrintHtml(cards, {
      schoolName: 'BLS Model High School',
      logoDataUrl: tinyLogoPng,
      printLayoutMode: 'fold_pair',
      classes: SAMPLE_CLASSES,
    });
    expect(html).toContain(tinyLogoPng);
    expect(html).toContain('FOLD');
    expect(html).not.toContain('Guardian');

    const pdfBytes = generateClientA4IdCardsPdfBytes({
      schoolName: 'BLS Model High School',
      logoDataUrl: tinyLogoPng,
      printLayoutMode: 'fold_pair',
      cards,
    });
    expect(new TextDecoder('latin1').decode(pdfBytes.slice(0, 12))).toContain('%PDF-1.4');
  });

  it('enforces 05:00 AM - 09:30 AM window, auto-stages after 09:30 AM, and sends class-wise Principal-approved reports to Parents', async () => {
    const beforeOpen = new Date(2026, 11, 15, 4, 45, 0);
    const duringWindow = new Date(2026, 11, 15, 7, 30, 0);
    const afterCutoff = new Date(2026, 11, 15, 9, 45, 0);
    expect(getAttendanceWindowState(beforeOpen).phase).toBe('before_open');
    expect(getAttendanceWindowState(duringWindow).isOpen).toBe(true);
    expect(getAttendanceWindowState(afterCutoff).isAfterCutoff).toBe(true);

    const principalActor = {
      id: 'pri-1',
      name: 'Tariq Aziz',
      schoolId: 'PRI001',
      role: 'principal' as const,
      password: '',
      email: '',
      phone: '+923001112233',
      address: '',
      classId: '',
      subjects: [],
      profilePic: '',
      status: 'active' as const,
      tenantId: 'bls-test-campus',
      createdAt: '2026-01-01T00:00:00Z',
    };
    localStorage.setItem('bls_user', JSON.stringify(principalActor));
    localStorage.setItem('bls_session', createSealedSessionToken(principalActor, Date.now() + 60_000));

    const targetDate = todayLocalYmd(afterCutoff);
    // Morning QR scan for Ahmed Raza only (Zainab still unscanned)
    await applyQrAttendanceScan({
      rawCode: 'BLS-202609A-0001',
      now: duringWindow,
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: [],
      actor: principalActor,
      date: targetDate,
      sendNotification: false,
    });

    // Before 09:30 AM -> auto-stage must NOT run
    const preCutoff = await autoStageAttendanceAfterCutoff({
      date: targetDate,
      now: duringWindow,
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: principalActor,
    });
    expect(preCutoff.stagedCount).toBe(0);

    // At 09:45 AM -> auto-stages classes into pending_principal WITHOUT notifying parents yet
    const postCutoff = await autoStageAttendanceAfterCutoff({
      date: targetDate,
      now: afterCutoff,
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: principalActor,
    });
    expect(postCutoff.stagedCount).toBeGreaterThanOrEqual(2);
    expect(await getAllParentNotifications()).toHaveLength(0);

    // Principal approves Class 9-A -> marks Zainab absent, sets approved, notifies ALL active students in Class 9-A
    const approved = await approveClassAttendanceAndNotifyParents({
      classIds: ['cls-9a'],
      date: targetDate,
      classList: SAMPLE_CLASSES,
      students: SAMPLE_STUDENTS,
      existingAttendance: reactiveStore.getCollection<AttendanceRecord>('attendance', 'bls-test-campus'),
      actor: principalActor,
    });
    expect(approved.approvedCount).toBe(1);
    expect(approved.notificationsSent).toBe(2);

    const notifs = await getAllParentNotifications();
    expect(notifs).toHaveLength(2);
    expect(notifs.find((n) => n.studentId === 'stu-1')?.reportData?.status).toBe('present');
    expect(notifs.find((n) => n.studentId === 'stu-2')?.reportData?.status).toBe('absent');
    expect(notifs[0].approvedByName).toBe('Tariq Aziz');
  });

  it('allows Easy Parent Login via Registered Phone + Child RegNo even when no password or PIN was set', async () => {
    const noPasswordStudent: User = {
      ...SAMPLE_STUDENTS[0],
      id: 'stu-nopass',
      schoolId: 'STU999',
      regNo: 'BLS-2026-9999',
      fatherName: 'Muhammad Tariq',
      fatherCnic: '38302-1234567-1',
      phone: '+923007778899',
      whatsappPhone: '+923007778899',
      password: '',
      passwordHash: '',
      pin: '',
      pinHash: '',
      parentAccessPassword: '',
      tenantId: 'bls-test-campus',
    };
    const siblingNoPass: User = {
      ...SAMPLE_STUDENTS[1],
      id: 'stu-nopass-2',
      schoolId: 'STU998',
      regNo: 'BLS-2026-9998',
      fatherName: 'Muhammad Tariq',
      fatherCnic: '38302-1234567-1',
      phone: '+923007778899',
      whatsappPhone: '+923007778899',
      password: '',
      passwordHash: '',
      pin: '',
      pinHash: '',
      parentAccessPassword: '',
      tenantId: 'bls-test-campus',
    };
    const unrelatedSamePhone: User = {
      ...SAMPLE_STUDENTS[2],
      id: 'stu-unrelated',
      schoolId: 'STU997',
      regNo: 'BLS-2026-9997',
      fatherName: 'Different Father',
      fatherCnic: '38302-9999999-9',
      phone: '+923007778899',
      whatsappPhone: '+923007778899',
      password: '',
      passwordHash: '',
      pin: '',
      pinHash: '',
      parentAccessPassword: '',
      tenantId: 'bls-test-campus',
    };
    reactiveStore.setCollection('users', [noPasswordStudent, siblingNoPass, unrelatedSamePhone], 'bls-test-campus', false);

    // Phone + Child RegNo works with zero password and links verified siblings only
    const parentSession = await loginUser('03007778899', 'BLS-2026-9999');
    expect(parentSession.role).toBe('parent');
    expect(parentSession.studentIds).toEqual(expect.arrayContaining(['stu-nopass', 'stu-nopass-2']));
    expect(parentSession.studentIds).not.toContain('stu-unrelated');

    // Mismatched phone + RegNo must still be rejected
    await expect(loginUser('03001111111', 'BLS-2026-9999')).rejects.toThrow();
  });

  it('auto-formats Pakistani mobile input as 0300-1234567 and moves focus on 11 digits', async () => {
    expect(formatPkMobileLoginInput('0300')).toEqual({ formatted: '0300', localDigits: '0300' });
    expect(formatPkMobileLoginInput('03001234567')).toEqual({
      formatted: '0300-1234567',
      localDigits: '03001234567',
    });
    expect(formatPkMobileLoginInput('+92 300 1234567')).toEqual({
      formatted: '0300-1234567',
      localDigits: '03001234567',
    });
    expect(formatPkMobileLoginInput('BLS-2026-0001')).toEqual({
      formatted: 'BLS-2026-0001',
      localDigits: '',
    });

    render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AuthProvider, null, React.createElement(Login))
      )
    );

    const mobileInput = screen.getByLabelText('Registered Mobile Number') as HTMLInputElement;
    const regNoInput = screen.getByLabelText('Child Registration No') as HTMLInputElement;

    mobileInput.focus();
    fireEvent.change(mobileInput, { target: { value: '03001234567' } });

    expect(mobileInput.value).toBe('0300-1234567');
    await waitFor(() => {
      expect(document.activeElement).toBe(regNoInput);
    });
  });

  it('mapUsersToIdCards excludes Alumni, Left, Struck Off, inactive, and isArchived users by default', () => {
    const base = SAMPLE_STUDENTS[0];
    const mixedUsers: User[] = [
      { ...base, id: 'stu-active', name: 'Active Student', regNo: 'BLS-101' },
      { ...base, id: 'stu-alumni', name: 'Alumni Student', regNo: 'BLS-102', studentLifecycleStatus: 'Alumni' },
      { ...base, id: 'stu-left', name: 'Left Student', regNo: 'BLS-103', studentLifecycleStatus: 'Left' },
      { ...base, id: 'stu-struck', name: 'Struck Student', regNo: 'BLS-104', studentLifecycleStatus: 'Struck Off' },
      { ...base, id: 'stu-inactive', name: 'Inactive Student', regNo: 'BLS-105', status: 'inactive' },
      { ...base, id: 'stu-archived', name: 'Archived Student', regNo: 'BLS-106', isArchived: true },
    ];

    const activeCards = mapUsersToIdCards(mixedUsers, SAMPLE_CLASSES);
    expect(activeCards.map((c) => c.id)).toEqual(['stu-active']);

    const allCards = mapUsersToIdCards(mixedUsers, SAMPLE_CLASSES, undefined, {
      includeInactive: true,
    });
    expect(allCards).toHaveLength(6);
  });

  it('resolveCanonicalCardRegNo & resolveCanonicalCardContact handle whitespace regNo and prefer valid phone over malformed whatsappPhone', () => {
    expect(
      resolveCanonicalCardRegNo({ regNo: '   ', schoolId: 'STU-777', id: 'u-777' })
    ).toBe('STU-777');
    expect(
      resolveCanonicalCardRegNo({ regNo: '   ', schoolId: '  ', id: '  ' }, 'BLS')
    ).toBe('BLS');
    expect(
      resolveCanonicalCardRegNo({ regNo: ' BLS-2026-0042 ', schoolId: 'STU-777', id: 'u-777' })
    ).toBe('BLS-2026-0042');

    const preferredValidPhone = resolveCanonicalCardContact('not-a-number', '03001234567');
    expect(preferredValidPhone).toEqual({ formatted: '+923001234567', isValid: true });

    const invalidBoth = resolveCanonicalCardContact('bad', '123');
    expect(invalidBoth.isValid).toBe(false);
  });

  it('buildIdCardPrintHtml duplex sheets enforce fixed .sheet-header height & nowrap, Flip on Long Edge badge, and image onerror fallbacks', () => {
    const studentWithAvatar: User = {
      ...SAMPLE_STUDENTS[0],
      profilePic: 'https://cdn.example.edu.pk/avatar.jpg',
    };
    const cards = mapUsersToIdCards([studentWithAvatar], SAMPLE_CLASSES);
    const html = buildIdCardPrintHtml(cards, {
      schoolName: 'Campus Alpha',
      schoolLogoUrl: 'https://cdn.example.edu.pk/logo.png',
      printLayoutMode: 'duplex_sheet',
      classes: SAMPLE_CLASSES,
    });

    expect(html).toContain('height: 6.5mm');
    expect(html).toContain('white-space: nowrap');
    expect(html).toContain('Flip on Long Edge (2-Sided A4)');
    expect(html).toContain('onerror="this.style.display=\'none\'');
  });

  it('clientA4PdfEngine merges horizontal QR runs cleanly and prevents prototype pollution on theme lookup', () => {
    // Prototype keys must not resolve to Object.prototype methods/constructors
    const protoTheme = resolveCardRoleTheme('constructor');
    expect(protoTheme.accent).toBe('#0D47A1');
    expect(protoTheme.label).toBe('CONSTRUCTOR');
    expect(resolveCardRoleTheme('__proto__').label).toBe('__PROTO__');
    expect(resolveCardRoleTheme('toString').label).toBe('TOSTRING');

    const regNo = 'BLS-202609A-0001';
    const matrix = getQrBooleanMatrix(regNo);
    let totalDarkCells = 0;
    for (const row of matrix) {
      for (const cell of row) {
        if (cell) totalDarkCells += 1;
      }
    }

    const cards = mapUsersToIdCards([SAMPLE_STUDENTS[0]], SAMPLE_CLASSES);
    const pdfBytes = generateClientA4IdCardsPdfBytes({
      schoolName: 'Campus Alpha',
      cards,
    });
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText.startsWith('%PDF-1.')).toBe(true);
    // Horizontal run merging significantly reduces emitted rectangle draw commands vs 1-rect-per-module
    const rectOps = pdfText.match(/\bre\b/g)?.length ?? 0;
    expect(rectOps).toBeGreaterThan(10);
    expect(rectOps).toBeLessThan(totalDarkCells);
  });

  it('StudentCardsPage renders readiness telemetry, excludes Alumni, preserves tenant-isolated branding, and blocks disabled pro_print module', async () => {
    const adminUser: User = {
      id: 'adm-cards-1',
      name: 'Campus Admin',
      schoolId: 'ADM001',
      role: 'admin',
      password: '',
      email: 'admin@campus2.edu.pk',
      phone: '+923001112233',
      address: '',
      classId: '',
      subjects: [],
      profilePic: '',
      status: 'active',
      tenantId: 'campus-beta',
      createdAt: '2026-01-01T00:00:00Z',
    };

    const campusTenant: SaaSTenant = {
      id: 'campus-beta',
      schoolCode: 'BETA',
      schoolName: 'Beta Science Academy',
      address: 'Lahore',
      phone: '+923001112233',
      email: 'info@beta.edu.pk',
      academicYear: '2026-2027',
      planId: 'finance_pro',
      status: 'active',
      quotaOverrides: {},
      enabledModules: {
        fees: true,
        diaries: true,
        attendance: true,
        inventory: true,
        p2p_mesh: true,
        cloud_sync: true,
        ai_agents: true,
        pro_print: true,
      },
      aiCallsThisMonth: 0,
      aiQuotaResetMonth: '2026-12',
      cloudSyncMode: 'lan_only',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    // Seed unscoped legacy keys from default campus to ensure non-default tenant never leaks them
    localStorage.setItem('bls_school_name', 'Leaked Default School');
    localStorage.setItem('bls_academic_year', '1999-2000');
    setActiveTenantId('campus-beta');
    localStorage.setItem('bls_user', JSON.stringify(adminUser));
    localStorage.setItem('bls_session', createSealedSessionToken(adminUser, Date.now() + 60_000));

    const campusClasses: Class[] = [
      {
        id: 'beta-9a',
        name: 'Grade 9',
        section: 'Blue',
        maxStudents: 40,
        tenantId: 'campus-beta',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];
    const campusUsers: User[] = [
      {
        ...SAMPLE_STUDENTS[0],
        id: 'beta-stu-ready',
        name: 'Ayesha Noor',
        regNo: 'BETA-001',
        profilePic: 'https://cdn.example.edu.pk/ayesha.jpg',
        classId: 'beta-9a',
        tenantId: 'campus-beta',
      },
      {
        ...SAMPLE_STUDENTS[1],
        id: 'beta-stu-missing',
        name: 'Bilal Tariq',
        regNo: '   ',
        profilePic: '',
        phone: 'invalid',
        whatsappPhone: '',
        classId: 'beta-9a',
        tenantId: 'campus-beta',
      },
      {
        ...SAMPLE_STUDENTS[2],
        id: 'beta-stu-alumni',
        name: 'Former Alumni Student',
        regNo: 'BETA-OLD-99',
        studentLifecycleStatus: 'Alumni',
        classId: 'beta-9a',
        tenantId: 'campus-beta',
      },
    ];
    reactiveStore.setCollection('classes', campusClasses, 'campus-beta', false);
    reactiveStore.setCollection('users', campusUsers, 'campus-beta', false);

    const makeAuthContext = (tenant: SaaSTenant): AuthContextType => ({
      user: adminUser,
      isAuthenticated: true,
      login: async () => {},
      logout: () => {},
      isLoading: false,
      isResumedSession: false,
      activeTenantId: tenant.id,
      activeTenant: tenant,
      impersonatedTenantId: null,
      impersonateTenant: async () => {},
      exitImpersonation: async () => {},
      refreshTenantConfig: async () => tenant,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { rerender } = render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthContext(campusTenant) },
            React.createElement(StudentCardsPage)
          )
        )
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Grade 9 (Blue)')).toBeTruthy();
    });

    // Tenant-isolated branding & no leakage from unscoped bls_school_name
    expect(screen.getByText(/Beta Science Academy/)).toBeTruthy();
    expect(screen.queryByText(/Leaked Default School/)).toBeNull();

    // Readiness telemetry: 2 active students (Alumni excluded), 1/2 ready (50%)
    expect(screen.getByText('Print Ready')).toBeTruthy();
    expect(screen.getByText('1/2 ready')).toBeTruthy();
    expect(screen.getAllByText('50%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('2').length).toBeGreaterThanOrEqual(1);

    // Enter Step 2 and verify Alumni student is excluded while active students & readiness tags render
    fireEvent.click(screen.getByRole('button', { name: /^Roster$/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Ayesha Noor').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getAllByText('Bilal Tariq').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Former Alumni Student')).toBeNull();
    expect(screen.getByText(/Ready \(1\)/)).toBeTruthy();
    expect(screen.getByText(/No Reg No \(1\)/)).toBeTruthy();

    // Disabled pro_print module blocks gracefully
    const lockedTenant: SaaSTenant = {
      ...campusTenant,
      enabledModules: {
        ...campusTenant.enabledModules,
        pro_print: false,
      },
    };
    rerender(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthContext(lockedTenant) },
            React.createElement(StudentCardsPage)
          )
        )
      )
    );
    expect(screen.getByText('Module Disabled')).toBeTruthy();
  });
});
