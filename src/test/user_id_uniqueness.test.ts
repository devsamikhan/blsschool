import { describe, it, expect, beforeEach } from 'vitest';
import {
  generateUniqueSchoolId,
  generateSchoolId,
  generateNextRegNo,
  createUserWithRelations,
} from '@/lib/DataManager';
import { createUser, updateUser, getAllUsers } from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  DEFAULT_TENANT_ID,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import { User } from '@/types';

describe('User & Account ID Uniqueness Engine', () => {
  beforeEach(() => {
    localStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
  });

  it('generates clean sequential role-prefixed schoolIds without cross-role or case-insensitive collisions', () => {
    const existing: Partial<User>[] = [
      { id: 'u1', role: 'admin', schoolId: 'ADM001', tenantId: DEFAULT_TENANT_ID },
      { id: 'u2', role: 'teacher', schoolId: 'tch001', tenantId: DEFAULT_TENANT_ID },
      { id: 'u3', role: 'teacher', schoolId: 'TCH-002', tenantId: DEFAULT_TENANT_ID },
      { id: 'u4', role: 'student', schoolId: 'STU001', regNo: 'PRN001', tenantId: DEFAULT_TENANT_ID },
    ];

    expect(generateUniqueSchoolId('teacher', existing as User[])).toBe('TCH003');
    // PRN001 exists in another user's regNo, so Principal must skip PRN001 -> PRN002
    expect(generateUniqueSchoolId('principal', existing as User[])).toBe('PRN002');
    expect(generateUniqueSchoolId('accountant', existing as User[])).toBe('ACC001');
    expect(generateUniqueSchoolId('parent', existing as User[])).toBe('PAR001');
    expect(generateUniqueSchoolId('student', existing as User[])).toBe('STU002');
    expect(generateUniqueSchoolId('admin', existing as User[])).toBe('ADM002');
    expect(generateUniqueSchoolId('superadmin', existing as User[])).toBe('SUP001');
  });

  it('generateSchoolId reads reactiveStore users automatically to guarantee uniqueness', async () => {
    expect(generateSchoolId('teacher')).toBe('TCH001');

    await createUser({
      name: 'Teacher One',
      role: 'teacher',
      schoolId: 'TCH001',
      email: 't1@bls.edu.pk',
      status: 'active',
      createdAt: new Date().toISOString(),
    });

    expect(generateSchoolId('teacher')).toBe('TCH002');
    expect(generateSchoolId('principal')).toBe('PRN001');
  });

  it('generateNextRegNo checks across ALL users (regNo and schoolId) to prevent collisions', () => {
    const nov2026 = new Date('2026-11-29T10:00:00Z');
    const existing: Partial<User>[] = [
      { id: 's1', role: 'student', schoolId: 'STU001', regNo: 'BLS-21-0001', tenantId: DEFAULT_TENANT_ID },
      // Non-student legacy record holding BLS-21-0002 in schoolId
      { id: 't1', role: 'teacher', schoolId: 'BLS-21-0002', tenantId: DEFAULT_TENANT_ID },
    ];

    expect(generateNextRegNo(existing as User[], 'Class 1', nov2026)).toBe('BLS-21-0003');
  });

  it('assigns distinct sequential schoolIds to Teacher, Principal, and Accountant and strips stale regNo on non-students', async () => {
    const teacher1 = await createUserWithRelations({
      name: 'Teacher One',
      role: 'teacher',
      email: 'teacher1@bls.edu.pk',
      regNo: 'BLS-21-0001', // stale regNo passed erroneously
    });
    const principal1 = await createUserWithRelations({
      name: 'Principal One',
      role: 'principal',
      email: 'principal1@bls.edu.pk',
      regNo: 'BLS-21-0001', // stale regNo passed erroneously
    });
    const teacher2 = await createUserWithRelations({
      name: 'Teacher Two',
      role: 'teacher',
      email: 'teacher2@bls.edu.pk',
    });
    const accountant1 = await createUserWithRelations({
      name: 'Accountant One',
      role: 'accountant',
      email: 'acc1@bls.edu.pk',
    });

    expect(teacher1.schoolId).toBe('TCH001');
    expect(principal1.schoolId).toBe('PRN001');
    expect(teacher2.schoolId).toBe('TCH002');
    expect(accountant1.schoolId).toBe('ACC001');

    expect(teacher1.regNo).toBeUndefined();
    expect(principal1.regNo).toBeUndefined();
    expect(teacher2.regNo).toBeUndefined();
    expect(accountant1.regNo).toBeUndefined();

    const ids = new Set([teacher1.id, principal1.id, teacher2.id, accountant1.id]);
    expect(ids.size).toBe(4);
  });

  it('enforces uniqueness and role regNo rules at the api.ts createUser & updateUser boundary', async () => {
    const t1 = await createUser({
      name: 'Staff A',
      role: 'teacher',
      schoolId: '',
      regNo: 'BLS-21-0001',
      email: 'staffa@bls.edu.pk',
      status: 'active',
      createdAt: new Date().toISOString(),
    });
    expect(t1.schoolId).toBe('TCH001');
    expect(t1.regNo).toBeUndefined();

    // Duplicate schoolId on POST /users auto-assigns next unique sequential schoolId
    const t2 = await createUser({
      name: 'Staff B',
      role: 'teacher',
      schoolId: 'TCH001',
      email: 'staffb@bls.edu.pk',
      status: 'active',
      createdAt: new Date().toISOString(),
    });
    expect(t2.schoolId).toBe('TCH002');

    // Student with unique regNo succeeds; second student with same regNo fails
    const s1 = await createUser({
      name: 'Student A',
      role: 'student',
      schoolId: '',
      regNo: 'BLS-21-0001',
      status: 'active',
      createdAt: new Date().toISOString(),
    });
    expect(s1.schoolId).toBe('STU001');
    expect(s1.regNo).toBe('BLS-21-0001');

    await expect(
      createUser({
        name: 'Student B',
        role: 'student',
        schoolId: '',
        regNo: 'bls-21-0001',
        status: 'active',
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow(/already assigned/i);

    const s2 = await createUser({
      name: 'Student B',
      role: 'student',
      schoolId: '',
      regNo: 'BLS-21-0002',
      status: 'active',
      createdAt: new Date().toISOString(),
    });

    // PATCH /users/:id blocks colliding schoolId or regNo
    await expect(updateUser(t2.id, { schoolId: 'TCH001' })).rejects.toThrow(/already assigned/i);
    await expect(updateUser(s2.id, { regNo: 'BLS-21-0001' })).rejects.toThrow(/already assigned/i);

    // PATCH /users/:id strips regNo on non-students
    const updatedTeacher = await updateUser(t1.id, { regNo: 'BLS-99-9999' });
    expect(updatedTeacher.regNo).toBeUndefined();

    const all = await getAllUsers();
    const schoolIds = all.map((u) => u.schoolId);
    expect(new Set(schoolIds).size).toBe(schoolIds.length);
  });
});
