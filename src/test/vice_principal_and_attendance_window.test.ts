import { describe, expect, it, beforeEach } from 'vitest';
import {
  ATTENDANCE_CLOSED_MESSAGE,
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  applyQrAttendanceScan,
  getAttendanceClosedNotice,
  getAttendanceWindowState,
} from '@/lib/attendance/qrAttendanceEngine';
import {
  canAccessTeacherAttendance,
  TEACHER_ATTENDANCE_CLASS_ID,
} from '@/lib/attendance/teacherAttendanceEngine';
import { buildSmsUrl } from '@/lib/sms';
import { buildWholeSchoolDailyAttendanceHtml } from '@/lib/pdf/schoolDailyAttendanceReport';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { hasAccountingPermission } from '@/lib/accounting/erpTypes';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import { resolveProfileAccess } from '@/lib/users/profileAccess';
import { createSealedSessionToken } from '@/contexts/AuthContext';
import { createAttendance, createExpense, createFeeRecord, createUser } from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import type { AttendanceRecord, Class, User } from '@/types';

const TENANT_ID = 'bls-vp-test';

const vpUser: User = {
  id: 'vp-1',
  name: 'Kamran Malik',
  role: 'vice_principal',
  schoolId: 'VP001',
  password: '',
  email: '',
  phone: '+923001234567',
  address: '',
  classId: '',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: TENANT_ID,
  createdAt: '2026-12-01T00:00:00Z',
};

const cls: Class = {
  id: 'cls-pg',
  name: 'PG',
  section: 'A',
  tenantId: TENANT_ID,
};

const student: User = {
  id: 'stu-1',
  name: 'Aizal Fatima',
  fatherName: 'Kaleem Ullah Khan',
  role: 'student',
  schoolId: 'STU001',
  regNo: 'BLS-2PG-0001',
  password: '',
  email: '',
  phone: '+923086324577',
  address: '',
  classId: cls.id,
  subjects: [],
  profilePic: '',
  status: 'active',
  studentLifecycleStatus: 'Active',
  tenantId: TENANT_ID,
  createdAt: '2026-12-01T00:00:00Z',
};

describe('05:00 AM - 09:30 AM Hard Attendance Window, SMS & Single-A4 Report', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('bls_active_tenant_id', TENANT_ID);
    reactiveStore.setCollection('classes', [cls], TENANT_ID);
    reactiveStore.setCollection('users', [vpUser, student], TENANT_ID);
    reactiveStore.setCollection('attendance', [], TENANT_ID);
    reactiveStore.setCollection('feeRecords', [], TENANT_ID);
  });

  it('enforces exact 05:00 AM inclusive to 09:30 AM exclusive window', () => {
    expect(ATTENDANCE_WINDOW_START_LABEL).toBe('05:00 AM');
    expect(ATTENDANCE_WINDOW_END_LABEL).toBe('09:30 AM');

    expect(getAttendanceWindowState(new Date(2026, 11, 23, 4, 59)).phase).toBe('before_open');
    expect(getAttendanceWindowState(new Date(2026, 11, 23, 5, 0)).isOpen).toBe(true);
    expect(getAttendanceWindowState(new Date(2026, 11, 23, 9, 29)).isOpen).toBe(true);
    expect(getAttendanceWindowState(new Date(2026, 11, 23, 9, 30)).phase).toBe('closed_cutoff');
    expect(getAttendanceWindowState(new Date(2026, 11, 23, 11, 0)).isAfterCutoff).toBe(true);

    // Explicit UTC instants locked to Asia/Karachi (PKT = UTC+5)
    expect(getAttendanceWindowState(new Date('2026-12-22T23:59:00Z')).phase).toBe('before_open'); // 04:59 PKT
    expect(getAttendanceWindowState(new Date('2026-12-23T00:00:00Z')).isOpen).toBe(true); // 05:00 PKT
    expect(getAttendanceWindowState(new Date('2026-12-23T04:29:00Z')).isOpen).toBe(true); // 09:29 PKT
    expect(getAttendanceWindowState(new Date('2026-12-23T04:30:00Z')).phase).toBe('closed_cutoff'); // 09:30 PKT

    const notice = getAttendanceClosedNotice(getAttendanceWindowState(new Date('2026-12-23T06:00:00Z')));
    expect(notice.message).toContain('05:00 AM');
    expect(notice.message).toContain('09:30 AM');
    expect(notice.message).toContain('Asia/Karachi');
  });

  it('blocks QR attendance scan at 11:00 AM with outside_window status', async () => {
    const res = await applyQrAttendanceScan({
      rawCode: 'BLS-2PG-0001',
      classList: [cls],
      students: [student],
      existingAttendance: [],
      actor: vpUser,
      date: '2026-12-23',
      now: new Date(2026, 11, 23, 11, 0, 0),
      sendNotification: false,
    });
    expect(res.status).toBe('outside_window');
    expect(res.message).toBe(ATTENDANCE_CLOSED_MESSAGE);
    expect(res.attendanceRecord).toBeNull();
  });

  it('builds safe sms:+923... fallback URLs for parents without WhatsApp', () => {
    const url = buildSmsUrl('0308-6324577', 'Assalam-o-Alaikum, Aizal is absent today.');
    expect(url).toContain('sms:+923086324577?body=');
    expect(url).toContain('Aizal');
    expect(buildSmsUrl('abc', 'hi')).toBeNull();
  });

  it('renders single-A4 whole-school daily report excluding teacher attendance records', () => {
    const studentAtt: AttendanceRecord = {
      id: 'att-pg-1',
      classId: cls.id,
      className: 'PG (A)',
      date: '2026-12-23',
      records: [
        {
          studentId: student.id,
          studentName: student.name,
          regNo: student.regNo,
          status: 'absent',
        },
      ],
      markedBy: vpUser.id,
      tenantId: TENANT_ID,
      createdAt: '2026-12-23T04:00:00Z',
    };
    const teacherAtt: AttendanceRecord = {
      id: `attendance_${TENANT_ID}_${TEACHER_ATTENDANCE_CLASS_ID}_2026-12-23`,
      classId: TEACHER_ATTENDANCE_CLASS_ID,
      className: 'Teaching Staff',
      date: '2026-12-23',
      records: [
        {
          studentId: 'tch-hidden',
          studentName: 'Should Not Appear',
          status: 'present',
        },
      ],
      markedBy: vpUser.id,
      tenantId: TENANT_ID,
      createdAt: '2026-12-23T04:00:00Z',
    };

    const html = buildWholeSchoolDailyAttendanceHtml({
      schoolName: 'BLS Main School',
      date: '2026-12-23',
      classes: [cls],
      students: [student],
      attendanceRecords: [studentAtt, teacherAtt],
      printedByName: vpUser.name,
      printedByRole: 'Vice Principal',
    });

    expect(html).toContain('BLS Main School');
    expect(html).toContain('05:00 AM');
    expect(html).toContain('09:30 AM');
    expect(html).toContain('Aizal Fatima');
    expect(html).toContain('PG (A)');
    expect(html).not.toContain('Should Not Appear');
    expect(html).toContain('Vice Principal');
  });
});

describe('Vice Principal Role Scope & Security', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('bls_active_tenant_id', TENANT_ID);
    localStorage.setItem('bls_user', JSON.stringify(vpUser));
    localStorage.setItem('bls_session', createSealedSessionToken(vpUser, Date.now() + 60_000));
    reactiveStore.setCollection('classes', [cls], TENANT_ID);
    reactiveStore.setCollection('users', [vpUser, student], TENANT_ID);
    reactiveStore.setCollection('attendance', [], TENANT_ID);
    reactiveStore.setCollection('feeRecords', [], TENANT_ID);
    reactiveStore.setCollection('expenses', [], TENANT_ID);
  });

  it('grants scoped permissions & readable labels for vice_principal', () => {
    expect(formatRoleLabel('vice_principal')).toBe('Vice Principal');
    expect(canAccessTeacherAttendance('vice_principal')).toBe(true);
    expect(hasUserPermission(vpUser, 'fees.collect')).toBe(true);
    expect(hasUserPermission(vpUser, 'attendance.unlock')).toBe(true);
    expect(hasUserPermission(vpUser, 'salary.disburse')).toBe(false);
    expect(hasUserPermission(vpUser, 'users.create')).toBe(false);
    expect(hasAccountingPermission('vice_principal', 'accounting.fees.collect')).toBe(true);
    expect(hasAccountingPermission('vice_principal', 'accounting.expenses.create')).toBe(false);

    const profileAccess = resolveProfileAccess(vpUser, student);
    expect(profileAccess.readOnly).toBe(true);
    expect(profileAccess.showAttendance).toBe(true);
    expect(profileAccess.showFinancials).toBe(true);
    expect(profileAccess.showPayroll).toBe(false);
  });

  it('allows vice_principal to write attendance & fees but strictly blocks expenses and users', async () => {
    await expect(
      createAttendance({
        classId: TEACHER_ATTENDANCE_CLASS_ID,
        className: 'Teaching Staff',
        date: '2026-12-23',
        records: [],
        markedBy: vpUser.id,
        markedByName: vpUser.name,
        isLocked: false,
      })
    ).resolves.toBeTruthy();

    await expect(
      createFeeRecord({
        studentId: student.id,
        studentName: student.name,
        classId: cls.id,
        feeType: 'monthly',
        totalFee: 2500,
        paid: 0,
        balance: 2500,
        dueDate: '2026-12-10',
        status: 'pending',
        month: 'December',
        year: '2026',
      })
    ).resolves.toBeTruthy();

    await expect(
      createExpense({
        title: 'Blocked Expense',
        category: 'utilities',
        amount: 500,
        date: '2026-12-23',
        paidTo: 'WAPDA',
        paymentMode: 'cash',
      } as never)
    ).rejects.toThrow(/Access denied/i);

    await expect(
      createUser({
        name: 'Unauthorized User',
        role: 'teacher',
        password: 'Password123!',
        email: '',
        phone: '+923001112233',
        address: '',
        classId: '',
        subjects: [],
        profilePic: '',
        status: 'active',
      })
    ).rejects.toThrow(/Access denied/i);
  });
});
