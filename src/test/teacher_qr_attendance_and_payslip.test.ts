import { describe, expect, it } from 'vitest';
import {
  FREE_LEAVES_PER_MONTH,
  computeTeacherPaySlip,
  formatPayrollMonthLabel,
} from '@/lib/accounting/teacherPayrollEngine';
import {
  TEACHER_ATTENDANCE_CLASS_ID,
  buildTeacherQrIndex,
  buildUpdatedTeacherAttendanceRecord,
  canAccessTeacherAttendance,
  isTeacherAttendanceRecord,
  resolveActiveTeacherByQrCode,
  summarizeTeacherMonthAttendance,
} from '@/lib/attendance/teacherAttendanceEngine';
import type { AttendanceRecord, User } from '@/types';

const teacherRafay: User = {
  id: 'tch-1',
  name: 'Rafay Habib',
  role: 'teacher',
  schoolId: 'TCH001',
  regNo: 'TCH001',
  password: '',
  email: '',
  phone: '+923438701874',
  address: '',
  classId: '',
  subjects: ['Robotics'],
  profilePic: '',
  status: 'active',
  createdAt: '2026-12-01T00:00:00Z',
  designation: 'Robotic Teacher',
  monthlySalary: 10000,
  tenantId: 'bls-esakhel-main',
};

const studentAli: User = {
  id: 'stu-1',
  name: 'Ali Hassan Shah',
  role: 'student',
  schoolId: 'STU103',
  regNo: 'BLS-22-0123',
  password: '',
  email: '',
  phone: '+923008396851',
  address: '',
  classId: 'cls-2nd',
  subjects: [],
  profilePic: '',
  status: 'active',
  createdAt: '2026-12-01T00:00:00Z',
  tenantId: 'bls-esakhel-main',
};

const archivedTeacher: User = {
  ...teacherRafay,
  id: 'tch-old',
  schoolId: 'TCH099',
  regNo: 'TCH099',
  isArchived: true,
  status: 'inactive',
};

describe('Teacher Pay Slip & Leave Deduction Engine (pay / 30, 1 free leave)', () => {
  it('defaults free leaves per month to 1', () => {
    expect(FREE_LEAVES_PER_MONTH).toBe(1);
  });

  it('deducts Rs 0 for 0 or 1 leave (1 chutti free)', () => {
    const zero = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      schoolId: 'TCH001',
      month: '2026-12',
      grossPay: 10000,
      totalLeaves: 0,
    });
    expect(zero.chargeableLeaves).toBe(0);
    expect(zero.leaveDeduction).toBe(0);
    expect(zero.leaveRuleApplied).toBe(false);
    expect(zero.netBalance).toBe(10000);

    const one = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      schoolId: 'TCH001',
      month: '2026-12',
      grossPay: 10000,
      totalLeaves: 1,
    });
    expect(one.chargeableLeaves).toBe(0);
    expect(one.leaveDeduction).toBe(0);
    expect(one.leaveRuleApplied).toBe(false);
    expect(one.netBalance).toBe(10000);
    expect(one.leaveRuleDescription).toMatch(/1 free/i);
  });

  it('deducts (totalLeaves - 1 free) * (pay / 30) when leaves >= 2 without rounding drift', () => {
    const two = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      month: '2026-12',
      grossPay: 10000,
      totalLeaves: 2,
    });
    expect(two.leaveRuleApplied).toBe(true);
    expect(two.chargeableLeaves).toBe(1);
    expect(two.leaveDeduction).toBe(333.33);
    expect(two.netBalance).toBe(9666.67);

    const three = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      month: '2026-12',
      grossPay: 10000,
      totalLeaves: 3,
    });
    expect(three.chargeableLeaves).toBe(2);
    expect(three.leaveDeduction).toBe(666.67);
    expect(three.netBalance).toBe(9333.33);

    // 4 leaves -> 3 chargeable days -> (10000 / 30) * 3 = Rs 1,000 exact!
    const four = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      month: '2026-12',
      grossPay: 10000,
      totalLeaves: 4,
    });
    expect(four.chargeableLeaves).toBe(3);
    expect(four.leaveDeduction).toBe(1000);
    expect(four.netBalance).toBe(9000);
  });

  it('calculates Best Teacher Allowance, Leaves Deduct, Insurance Deduct, and Final Balance cleanly', () => {
    const slip = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      schoolId: 'TCH001',
      designation: 'Robotic Teacher',
      month: '2026-12',
      grossPay: 10000,
      bestTeacherAllowance: 2000,
      insuranceDeduction: 500,
      totalLeaves: 3,
      attendance: { presentDays: 24, lateDays: 1, leaveDays: 2, absentDays: 1 },
    });

    expect(slip.totalEarnings).toBe(12000);
    expect(slip.leaveDeduction).toBe(666.67);
    expect(slip.insuranceDeduction).toBe(500);
    expect(slip.totalDeductions).toBe(1166.67);
    expect(slip.netBalance).toBe(10833.33);
    expect(slip.excessDeduction).toBe(0);
    expect(slip.slipNo).toBe('BLS-PAY-202612-TCH001');
    expect(formatPayrollMonthLabel('2026-12')).toBe('December 2026');
  });

  it('clamps netBalance at 0 and reports excessDeduction when deductions exceed earnings', () => {
    const slip = computeTeacherPaySlip({
      teacherId: 'tch-1',
      teacherName: 'Rafay Habib',
      month: '2026-12',
      grossPay: 3000,
      insuranceDeduction: 2500,
      advanceRecovery: 2000,
      totalLeaves: 0,
    });

    expect(slip.rawBalance).toBe(-1500);
    expect(slip.netBalance).toBe(0);
    expect(slip.excessDeduction).toBe(1500);
  });
});

describe('Teacher QR Attendance & Strict Access Guard', () => {
  it('grants access strictly to principal and accountant only', () => {
    expect(canAccessTeacherAttendance('principal')).toBe(true);
    expect(canAccessTeacherAttendance('accountant')).toBe(true);
    expect(canAccessTeacherAttendance('admin')).toBe(false);
    expect(canAccessTeacherAttendance('superadmin')).toBe(false);
    expect(canAccessTeacherAttendance('teacher')).toBe(false);
    expect(canAccessTeacherAttendance('parent')).toBe(false);
    expect(canAccessTeacherAttendance('student')).toBe(false);
    expect(canAccessTeacherAttendance(undefined)).toBe(false);
  });

  it('resolves active teacher QR codes and rejects student/archived codes', () => {
    const users = [teacherRafay, studentAli, archivedTeacher];
    expect(buildTeacherQrIndex(users).get('TCH001')?.id).toBe('tch-1');
    expect(buildTeacherQrIndex(users).get('TCH099')).toBeUndefined();

    const matched = resolveActiveTeacherByQrCode('TCH001', users);
    expect(matched.teacher?.id).toBe('tch-1');

    const studentScan = resolveActiveTeacherByQrCode('BLS-22-0123', users);
    expect(studentScan.teacher).toBeNull();
    expect(studentScan.reason).toBe('not_teacher');

    const archivedScan = resolveActiveTeacherByQrCode('TCH099', users);
    expect(archivedScan.teacher).toBeNull();
  });

  it('isolates teacher attendance records and summarizes monthly leaves accurately', () => {
    const day1 = buildUpdatedTeacherAttendanceRecord({
      existingRecord: null,
      tenantId: 'bls-esakhel-main',
      date: '2026-12-01',
      teacher: teacherRafay,
      status: 'present',
      markedBy: 'pri-1',
      markedByName: 'Principal',
      scanMethod: 'qr',
    });
    expect(isTeacherAttendanceRecord(day1)).toBe(true);
    expect(day1.classId).toBe(TEACHER_ATTENDANCE_CLASS_ID);

    const studentRec: AttendanceRecord = {
      id: 'att-stu-dec',
      classId: 'cls-2nd',
      date: '2026-12-02',
      records: [{ studentId: 'tch-1', studentName: 'Rafay Habib', status: 'absent' }],
      markedBy: 'adm-1',
      tenantId: 'bls-esakhel-main',
      createdAt: '2026-12-02T00:00:00Z',
    };

    const day2Leave = buildUpdatedTeacherAttendanceRecord({
      existingRecord: null,
      tenantId: 'bls-esakhel-main',
      date: '2026-12-02',
      teacher: teacherRafay,
      status: 'leave',
      markedBy: 'acc-1',
      markedByName: 'Accountant',
      scanMethod: 'manual',
    });
    const day3Absent = buildUpdatedTeacherAttendanceRecord({
      existingRecord: null,
      tenantId: 'bls-esakhel-main',
      date: '2026-12-03',
      teacher: teacherRafay,
      status: 'absent',
      markedBy: 'pri-1',
      markedByName: 'Principal',
      scanMethod: 'manual',
    });
    const day4Late = buildUpdatedTeacherAttendanceRecord({
      existingRecord: null,
      tenantId: 'bls-esakhel-main',
      date: '2026-12-04',
      teacher: teacherRafay,
      status: 'late',
      markedBy: 'pri-1',
      markedByName: 'Principal',
      scanMethod: 'qr',
    });
    const otherMonth = buildUpdatedTeacherAttendanceRecord({
      existingRecord: null,
      tenantId: 'bls-esakhel-main',
      date: '2026-11-15',
      teacher: teacherRafay,
      status: 'absent',
      markedBy: 'pri-1',
      markedByName: 'Principal',
      scanMethod: 'manual',
    });

    const summary = summarizeTeacherMonthAttendance('tch-1', '2026-12', [
      day1,
      studentRec,
      day2Leave,
      day3Absent,
      day4Late,
      otherMonth,
    ]);

    expect(summary).toEqual({
      presentDays: 1,
      lateDays: 1,
      leaveDays: 1,
      absentDays: 1,
      totalLeaves: 2,
    });
  });
});
