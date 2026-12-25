import { describe, it, expect, beforeEach } from 'vitest';
import {
  archiveUserRecord,
  buildUserFinancialAndAttendanceSummary,
  filterUserActivityLogs,
  findFamilyMatches,
  formatCnicDisplay,
  linkFamilyHousehold,
  maskCredentialSecret,
  normalizeCnicDigits,
  restoreArchivedUser,
} from '@/lib/users/userLifecycleEngine';
import {
  createAttendance,
  createFeeRecord,
  createUser,
  getAllActivityLogs,
  getAllAttendance,
  getAllUsers,
  getFeeRecordsByStudent,
  getUserById,
} from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  DEFAULT_TENANT_ID,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import { ActivityLogEntry, FeeRecord, User } from '@/types';

describe('Phase 1: User Lifecycle, Soft-Archive & Family Graph Engine', () => {
  beforeEach(() => {
    localStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
  });

  describe('maskCredentialSecret', () => {
    it('returns em-dash for empty/null/undefined values and never leaks PINs or passwords', () => {
      expect(maskCredentialSecret(undefined)).toBe('—');
      expect(maskCredentialSecret(null)).toBe('—');
      expect(maskCredentialSecret('')).toBe('—');
      expect(maskCredentialSecret('   ')).toBe('—');

      expect(maskCredentialSecret('1234')).toBe('••••');
      expect(maskCredentialSecret('1234', 2)).toBe('••••');
      expect(maskCredentialSecret('1234', 4)).toBe('••••');
      expect(maskCredentialSecret('MySuperSecretPass')).toBe('••••');
      expect(maskCredentialSecret('MySuperSecretPass')).not.toContain('MySuperSecretPass');
      expect(maskCredentialSecret('MySuperSecretPass', 2)).toBe('••••ss');
    });
  });

  describe('archiveUserRecord & restoreArchivedUser', () => {
    it('blocks archiving ADM001, user-root-admin, and superadmin accounts', async () => {
      const existingUsers = await getAllUsers();
      const rootAdmin = existingUsers.find(
        (u) => u.id === 'user-root-admin' || u.schoolId === 'ADM001'
      );
      expect(rootAdmin).toBeDefined();

      await expect(
        archiveUserRecord(rootAdmin!.id, {
          archivedBy: 'Principal Khan',
          reason: 'Test block',
        })
      ).rejects.toThrow(/Root Admin|ADM001|cannot be archived/i);

      const superAdmin: User = {
        id: 'user-superadmin',
        name: 'SaaS Owner',
        role: 'superadmin',
        schoolId: 'SUP001',
        password: 'hash',
        email: 'sup@bls.edu.pk',
        phone: '',
        address: '',
        classId: '',
        subjects: [],
        profilePic: '',
        status: 'active',
        createdAt: new Date().toISOString(),
        tenantId: DEFAULT_TENANT_ID,
      };
      reactiveStore.setCollection(
        'users',
        [...reactiveStore.getCollection<User>('users', DEFAULT_TENANT_ID), superAdmin],
        DEFAULT_TENANT_ID
      );

      await expect(
        archiveUserRecord(superAdmin.id, {
          archivedBy: 'Principal Khan',
        })
      ).rejects.toThrow(/cannot be archived/i);
    });

    it('soft-archives and restores a student while keeping fee ledgers and attendance intact', async () => {
      const student = await createUser({
        name: 'Bilal Ahmed',
        role: 'student',
        schoolId: 'STU001',
        regNo: 'BLS-26-0001',
        classId: 'cls-1',
        phone: '03001234567',
        status: 'active',
        studentLifecycleStatus: 'Active',
        createdAt: new Date().toISOString(),
      });

      const fee = await createFeeRecord({
        studentId: student.id,
        studentName: student.name,
        classId: 'cls-1',
        className: 'Class 1',
        feeType: 'monthly',
        totalFee: 3000,
        paid: 1000,
        balance: 2000,
        dueDate: '2026-12-10',
        status: 'partial',
        month: 'December',
        year: '2026',
        payments: [],
        createdAt: new Date().toISOString(),
      });

      await createAttendance({
        classId: 'cls-1',
        date: '2026-12-01',
        records: [
          {
            studentId: student.id,
            studentName: student.name,
            status: 'present',
          },
        ],
        markedBy: 'TCH001',
        createdAt: new Date().toISOString(),
      });

      const archived = await archiveUserRecord(student.id, {
        archivedBy: 'Admin Tariq',
        archivedByRole: 'admin',
        reason: 'Family relocated',
        lifecycleStatus: 'Left',
      });

      expect(archived.isArchived).toBe(true);
      expect(archived.status).toBe('inactive');
      expect(archived.archivedBy).toBe('Admin Tariq');
      expect(archived.archiveReason).toBe('Family relocated');
      expect(archived.archivedAt).toBeTruthy();
      expect(archived.studentLifecycleStatus).toBe('Left');

      // Ledgers must remain untouched after soft-archiving
      const studentFees = await getFeeRecordsByStudent(student.id);
      expect(studentFees).toHaveLength(1);
      expect(studentFees[0].id).toBe(fee.id);
      expect(studentFees[0].balance).toBe(2000);

      const allAttendance = await getAllAttendance();
      expect(allAttendance).toHaveLength(1);
      expect(allAttendance[0].records[0].studentId).toBe(student.id);

      const restored = await restoreArchivedUser(student.id, 'Principal Nadia', 'principal');
      expect(restored.isArchived).toBe(false);
      expect(restored.status).toBe('active');
      expect(restored.archivedAt).toBe('');
      expect(restored.archivedBy).toBe('');
      expect(restored.archiveReason).toBe('');
      expect(restored.studentLifecycleStatus).toBe('Active');

      const fetched = await getUserById(student.id);
      expect(fetched.isArchived).toBe(false);
      expect(fetched.status).toBe('active');

      const logs = await getAllActivityLogs();
      expect(logs.some((l) => l.action.includes('Soft-archived') && l.action.includes('Bilal Ahmed'))).toBe(true);
      expect(logs.some((l) => l.action.includes('Restored archived') && l.action.includes('Bilal Ahmed'))).toBe(true);
    });
  });

  describe('Family Graph & Sibling Auto-Detection', () => {
    it('normalizes CNIC digits and formats display cleanly', () => {
      expect(normalizeCnicDigits('38302-1234567-1')).toBe('3830212345671');
      expect(normalizeCnicDigits('3830212345671')).toBe('3830212345671');
      expect(formatCnicDisplay('3830212345671')).toBe('38302-1234567-1');
    });

    it('detects siblings via normalized Father CNIC and PK phone formats and suggests Sibling 20% / 40%', () => {
      const sibling1 = {
        id: 'stu-1',
        name: 'Ayesha Khan',
        fatherName: 'Tariq Khan',
        role: 'student',
        schoolId: 'STU001',
        regNo: 'BLS-26-0001',
        fatherCnic: '38302-1234567-1',
        phone: '+923001234567',
        whatsappPhone: '+923001234567',
        status: 'active',
        tenantId: DEFAULT_TENANT_ID,
      } as User;

      const sibling2 = {
        id: 'stu-2',
        name: 'Zain Khan',
        role: 'student',
        schoolId: 'STU002',
        regNo: 'BLS-26-0002',
        fatherCnic: '3830212345671',
        phone: '+923119998887',
        status: 'active',
        householdId: 'hh-existing-khan',
        tenantId: DEFAULT_TENANT_ID,
      } as User;

      const archivedSibling = {
        id: 'stu-archived',
        name: 'Old Sibling',
        role: 'student',
        schoolId: 'STU003',
        fatherCnic: '38302-1234567-1',
        phone: '+923001234567',
        status: 'inactive',
        isArchived: true,
        tenantId: DEFAULT_TENANT_ID,
      } as User;

      const otherTenantStudent = {
        id: 'stu-other-tenant',
        name: 'Other Campus Student',
        role: 'student',
        schoolId: 'STU004',
        fatherCnic: '38302-1234567-1',
        phone: '+923001234567',
        status: 'active',
        tenantId: 'campus-other',
      } as User;

      const parent = {
        id: 'par-1',
        name: 'Tariq Khan',
        role: 'parent',
        schoolId: 'PAR001',
        phone: '+923001234567',
        studentIds: ['stu-1'],
        status: 'active',
        tenantId: DEFAULT_TENANT_ID,
      } as User;

      // Phone-only without fatherName must NOT merge unrelated families
      const phoneOnly = findFamilyMatches({
        phone: '0300-1234567',
        users: [sibling1, archivedSibling, otherTenantStudent, parent],
      });
      expect(phoneOnly.siblings).toEqual([]);

      // Match 1 sibling via local 03... phone + matching fatherName
      const phoneMatch = findFamilyMatches({
        phone: '0300-1234567',
        fatherName: 'Tariq Khan',
        users: [sibling1, archivedSibling, otherTenantStudent, parent],
      });
      expect(phoneMatch.siblings.map((s) => s.id)).toEqual(['stu-1']);
      expect(phoneMatch.matchingParents.map((p) => p.id)).toEqual(['par-1']);
      expect(phoneMatch.suggestedDiscount).toBe('Sibling 20%');
      expect(phoneMatch.suggestedHouseholdId).toBe('hh-3001234567');

      // Match 2 siblings via unformatted CNIC -> suggests Sibling 40% & reuses existing householdId
      const cnicMatch = findFamilyMatches({
        fatherCnic: '3830212345671',
        users: [sibling1, sibling2, archivedSibling, otherTenantStudent, parent],
      });
      expect(cnicMatch.siblings.map((s) => s.id)).toEqual(['stu-1', 'stu-2']);
      expect(cnicMatch.matchingParents.map((p) => p.id)).toEqual(['par-1']);
      expect(cnicMatch.suggestedDiscount).toBe('Sibling 40%');
      expect(cnicMatch.suggestedHouseholdId).toBe('hh-existing-khan');

      // Deterministic hh-<cnicDigits> when no sibling has householdId yet
      const freshCnicMatch = findFamilyMatches({
        fatherCnic: '38302-1234567-1',
        users: [sibling1],
      });
      expect(freshCnicMatch.suggestedHouseholdId).toBe('hh-3830212345671');
    });

    it('linkFamilyHousehold assigns unified householdId and merges parent studentIds without duplicates', async () => {
      const s1 = await createUser({
        name: 'Child One',
        role: 'student',
        schoolId: 'STU010',
        regNo: 'BLS-26-0010',
        fatherCnic: '38302-7654321-9',
        phone: '+923005551112',
        status: 'active',
        createdAt: new Date().toISOString(),
      });

      const s2 = await createUser({
        name: 'Child Two',
        role: 'student',
        schoolId: 'STU011',
        regNo: 'BLS-26-0011',
        fatherCnic: '3830276543219',
        phone: '+923005551112',
        status: 'active',
        createdAt: new Date().toISOString(),
      });

      const parent = await createUser({
        name: 'Guardian Malik',
        role: 'parent',
        schoolId: 'PAR010',
        phone: '+923005551112',
        studentIds: [s1.id],
        status: 'active',
        createdAt: new Date().toISOString(),
      });

      const result = await linkFamilyHousehold({
        studentIds: [s1.id, s2.id, s1.id],
        parentId: parent.id,
        fatherCnic: '38302-7654321-9',
        performedBy: 'Admin Office',
      });

      expect(result.householdId).toBe('hh-3830276543219');
      expect(result.updatedCount).toBe(3);

      const updatedS1 = await getUserById(s1.id);
      const updatedS2 = await getUserById(s2.id);
      const updatedParent = await getUserById(parent.id);

      expect(updatedS1.householdId).toBe('hh-3830276543219');
      expect(updatedS2.householdId).toBe('hh-3830276543219');
      expect(updatedParent.householdId).toBe('hh-3830276543219');
      expect(updatedParent.studentIds).toEqual([s1.id, s2.id]);
    });
  });

  describe('buildUserFinancialAndAttendanceSummary & filterUserActivityLogs', () => {
    it('computes accurate fee totals, attendance percentage, and filters per-user logs', () => {
      const student = {
        id: 'stu-99',
        name: 'Hina Fatima',
        role: 'student',
        schoolId: 'STU099',
        regNo: 'BLS-26-0099',
        status: 'active',
      } as User;

      const fees: FeeRecord[] = [
        {
          id: 'f1',
          studentId: 'stu-99',
          studentName: 'Hina Fatima',
          classId: 'c1',
          className: 'Class 5',
          feeType: 'monthly',
          totalFee: 4000,
          paid: 4000,
          balance: 0,
          dueDate: '2026-11-10',
          status: 'paid',
          month: 'November',
          year: '2026',
          payments: [],
          createdAt: '2026-11-01T00:00:00Z',
        },
        {
          id: 'f2',
          studentId: 'stu-99',
          studentName: 'Hina Fatima',
          classId: 'c1',
          className: 'Class 5',
          feeType: 'monthly',
          totalFee: 4000,
          paid: 1500,
          balance: 2500,
          dueDate: '2020-01-10',
          status: 'partial',
          month: 'December',
          year: '2026',
          payments: [],
          createdAt: '2026-12-01T00:00:00Z',
        },
        {
          id: 'f-deleted',
          studentId: 'stu-99',
          studentName: 'Hina Fatima',
          classId: 'c1',
          className: 'Class 5',
          feeType: 'other',
          totalFee: 9999,
          paid: 0,
          balance: 9999,
          dueDate: '2026-12-10',
          status: 'pending',
          month: 'December',
          year: '2026',
          payments: [],
          isDeleted: true,
          createdAt: '2026-12-01T00:00:00Z',
        },
      ];

      const attendance = [
        { records: [{ studentId: 'stu-99', studentName: 'Hina Fatima', status: 'present' as const }] },
        { records: [{ studentId: 'stu-99', studentName: 'Hina Fatima', status: 'present' as const }] },
        { records: [{ studentId: 'stu-99', studentName: 'Hina Fatima', status: 'late' as const }] },
        { records: [{ studentId: 'stu-99', studentName: 'Hina Fatima', status: 'absent' as const }] },
      ];

      const summary = buildUserFinancialAndAttendanceSummary(student, fees, attendance);
      expect(summary.totalBilled).toBe(8000);
      expect(summary.totalPaid).toBe(5500);
      expect(summary.pendingBalance).toBe(2500);
      expect(summary.overdueCount).toBe(1);
      expect(summary.feeRecordsCount).toBe(2);
      expect(summary.totalMarkedDays).toBe(4);
      expect(summary.attendancePercentage).toBe(75);
      expect(summary.hasAttendanceData).toBe(true);

      const logs: ActivityLogEntry[] = [
        {
          id: 'l1',
          action: 'Collected fee from Hina Fatima (BLS-26-0099)',
          user: 'Accountant',
          role: 'accountant',
          timestamp: '2026-12-01T10:00:00Z',
          type: 'finance',
        },
        {
          id: 'l2',
          action: 'Updated unrelated teacher salary',
          user: 'Admin',
          role: 'admin',
          timestamp: '2026-12-02T10:00:00Z',
          type: 'finance',
        },
        {
          id: 'l3',
          action: 'Profile edited',
          user: 'Admin',
          role: 'admin',
          timestamp: '2026-12-03T10:00:00Z',
          type: 'user_management',
          metadata: { targetUserId: 'stu-99' },
        },
      ];

      const filtered = filterUserActivityLogs(student, logs, 15);
      expect(filtered.map((l) => l.id)).toEqual(['l3', 'l1']);
    });
  });
});
