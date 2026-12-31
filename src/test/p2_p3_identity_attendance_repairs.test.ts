import { describe, expect, it, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const allocateAtomicSpy = vi.fn(async () => 'BLS-27-0999');

vi.mock('@/lib/supabase/supabaseSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/supabase/supabaseSync')>();
  return {
    ...actual,
    allocateAtomicCampusIdentifier: (...args: Parameters<typeof actual.allocateAtomicCampusIdentifier>) =>
      allocateAtomicSpy(...args),
  };
});

import { admitStudentWithInitialFees } from '@/lib/DataManager';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  checkAttendanceDateRestriction,
  todayPktYmd,
} from '@/lib/attendance/qrAttendanceEngine';
import {
  buildTeacherQrIndex,
  isFutureAttendanceDate,
  resolveActiveTeacherByQrCode,
} from '@/lib/attendance/teacherAttendanceEngine';
import type { Class, User } from '@/types';

const TENANT_ID = 'bls-esakhel-main';

const mockClass: Class = {
  id: 'cls-1a',
  name: '1',
  section: 'A',
  tenantId: TENANT_ID,
  defaultMonthlyFee: 2500,
  defaultAdmissionFee: 4000,
  defaultAnnualCharges: 3000,
};

const existingStudent: User = {
  id: 'stu-existing',
  schoolId: 'STU001',
  regNo: 'BLS-27-0001',
  name: 'Hira Fatima',
  fatherName: 'Tariq Mahmood',
  role: 'student',
  classId: 'cls-1a',
  phone: '+923001112233',
  whatsappPhone: '+923001112233',
  bFormNumber: '38301-1234567-2',
  status: 'active',
  studentLifecycleStatus: 'Active',
  tenantId: TENANT_ID,
  email: '',
};

const makeTeacher = (overrides: Partial<User> & { id: string; name: string }): User => ({
  role: 'teacher',
  schoolId: 'TCH001',
  regNo: 'TCH-REG-01',
  email: '',
  phone: '+923001234567',
  address: '',
  classId: '',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: TENANT_ID,
  ...overrides,
});

describe('P2/P3 Controlled Repair Lane C', () => {
  beforeEach(() => {
    allocateAtomicSpy.mockClear();
    localStorage.clear();
    localStorage.setItem('bls_active_tenant_id', TENANT_ID);
    reactiveStore.setCollection('classes', [mockClass], TENANT_ID);
    reactiveStore.setCollection('users', [existingStudent], TENANT_ID);
    reactiveStore.setCollection('feeRecords', [], TENANT_ID);
  });

  describe('H-13: No server counter burn on rejected duplicate admissions', () => {
    it('does not call allocateAtomicCampusIdentifier for hard or strong duplicate rejections', async () => {
      await expect(
        admitStudentWithInitialFees({
          name: 'Hira Fatima',
          fatherName: 'Tariq Mahmood',
          classId: 'cls-1a',
          phone: '+923001112233',
          bFormNumber: '38301-7777777-7',
          admissionFee: 4000,
          monthlyFee: 2500,
          annualCharges: 3000,
          otherCharges: 0,
        })
      ).rejects.toThrow(/Duplicate admission blocked/i);
      expect(allocateAtomicSpy).not.toHaveBeenCalled();

      await expect(
        admitStudentWithInitialFees({
          name: 'Different Child',
          fatherName: 'Different Father',
          classId: 'cls-1a',
          phone: '+923004445566',
          bFormNumber: '38301-1234567-2',
          admissionFee: 4000,
          monthlyFee: 2500,
          annualCharges: 3000,
          otherCharges: 0,
        })
      ).rejects.toThrow(/Same B-Form/i);
      expect(allocateAtomicSpy).not.toHaveBeenCalled();

      await expect(
        admitStudentWithInitialFees({
          name: 'Unique Student',
          fatherName: 'Unique Father',
          classId: 'cls-1a',
          phone: '+923004445566',
          bFormNumber: '38301-5555555-5',
          regNo: 'BLS-27-0001',
          admissionFee: 4000,
          monthlyFee: 2500,
          annualCharges: 3000,
          otherCharges: 0,
        })
      ).rejects.toThrow(/already in use/i);
      expect(allocateAtomicSpy).not.toHaveBeenCalled();
    });

    it('allocates atomic identifiers only after passing duplicate & lock guards', async () => {
      allocateAtomicSpy
        .mockResolvedValueOnce('BLS-27-0100')
        .mockResolvedValueOnce('STU100')
        .mockResolvedValueOnce('PAR100');

      const result = await admitStudentWithInitialFees({
        name: 'Amina Noor',
        fatherName: 'Salman Khan',
        classId: 'cls-1a',
        phone: '+923009990011',
        bFormNumber: '38301-8888888-8',
        admissionFee: 4000,
        monthlyFee: 2500,
        annualCharges: 3000,
        otherCharges: 0,
      });

      expect(result.regNo).toBe('BLS-27-0100');
      expect(result.student.schoolId).toBe('STU100');
      expect(allocateAtomicSpy).toHaveBeenCalled();
    });
  });

  describe('M-13: PKT timezone calendar date helper (todayPktYmd)', () => {
    it('returns 2026-12-31 for 2026-12-30T21:00:00Z (02:00 PKT next day)', () => {
      expect(todayPktYmd(new Date('2026-12-30T21:00:00Z'))).toBe('2026-12-31');
      expect(todayPktYmd(new Date('2026-12-30T19:00:00Z'))).toBe('2026-12-31');
      expect(todayPktYmd(new Date('2026-12-30T18:59:59Z'))).toBe('2026-12-30');
    });

    it('uses PKT date for attendance date restrictions and teacher future-date checks', () => {
      const pktNextDayInstant = new Date('2026-12-30T21:00:00Z'); // 2026-12-31 02:00 PKT (Thursday)

      const todayCheck = checkAttendanceDateRestriction({
        date: '2026-12-31',
        now: pktNextDayInstant,
        actorRole: 'teacher',
      });
      expect(todayCheck.allowed).toBe(true);

      const futureCheck = checkAttendanceDateRestriction({
        date: '2027-01-01',
        now: pktNextDayInstant,
        actorRole: 'teacher',
      });
      expect(futureCheck.allowed).toBe(false);
      expect(futureCheck.code).toBe('future_date');

      expect(isFutureAttendanceDate('2026-12-31', pktNextDayInstant)).toBe(false);
      expect(isFutureAttendanceDate('2027-01-01', pktNextDayInstant)).toBe(true);
    });
  });

  describe('Teacher QR Collision Detection', () => {
    it('detects collisions across 2+ active teachers and never picks the wrong teacher', () => {
      const t1 = makeTeacher({ id: 'tch-1', name: 'Teacher One', schoolId: 'TCH010', regNo: 'REG-10' });
      const t2 = makeTeacher({ id: 'tch-2', name: 'Teacher Two', schoolId: 'TCH010', regNo: 'REG-20' });
      const t3 = makeTeacher({ id: 'tch-3', name: 'Teacher Three', schoolId: 'TCH010', regNo: 'REG-30' });
      const unique = makeTeacher({ id: 'tch-4', name: 'Teacher Four', schoolId: 'TCH040', regNo: 'REG-40' });

      const users = [t1, t2, t3, unique];
      const index = buildTeacherQrIndex(users);

      expect(index.duplicateKeys.has('TCH010')).toBe(true);
      expect(index.get('TCH010')).toBeUndefined();
      expect(index.collisionsByKey.get('TCH010')?.map((u) => u.id)).toEqual([
        'tch-1',
        'tch-2',
        'tch-3',
      ]);
      expect(index.get('TCH040')?.id).toBe('tch-4');

      const collisionRes = resolveActiveTeacherByQrCode('TCH010', users);
      expect(collisionRes.teacher).toBeNull();
      expect(collisionRes.reason).toBe('collision');
      expect(collisionRes.collidingTeachers).toHaveLength(3);

      const uniqueRes = resolveActiveTeacherByQrCode('TCH040', users);
      expect(uniqueRes.teacher?.id).toBe('tch-4');
    });
  });

  describe('H-08: Explicit standing override respected in PrincipalReports', () => {
    it('counts explicit HELD/PROBATION students with >=40% as not promoted', () => {
      const countPromoted = (
        entries: Array<{ standing?: 'PROMOTED' | 'HELD' | 'PROBATION'; pct: number }>
      ) => {
        let promoted = 0;
        entries.forEach((entry) => {
          if (entry.standing) {
            if (entry.standing === 'PROMOTED') promoted += 1;
          } else if (entry.pct >= 40) {
            promoted += 1;
          }
        });
        return promoted;
      };

      expect(
        countPromoted([
          { standing: 'HELD', pct: 48 },
          { standing: 'PROBATION', pct: 45 },
          { standing: 'PROMOTED', pct: 38 },
          { pct: 42 },
          { pct: 35 },
        ])
      ).toBe(2);

      // Verify PrincipalReports.tsx implements the explicit standing branch
      const source = readFileSync(
        resolve(process.cwd(), 'src/pages/principal/PrincipalReports.tsx'),
        'utf8'
      );
      expect(source).toContain('if (entry.standing)');
      expect(source).toContain("if (entry.standing === 'PROMOTED') promoted += 1;");
      expect(source).not.toContain("if (entry.standing === 'PROMOTED' || pct >= 40) promoted += 1;");
    });
  });
});
