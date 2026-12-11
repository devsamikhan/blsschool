import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { reactiveStore } from '@/lib/reactiveStore';
import { createSealedSessionToken } from '@/contexts/AuthContext';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  clearSaasMetadataCache,
  getActiveTenantRecord,
  setActiveTenantId,
  setImpersonatedTenantId,
  updateActiveTenantIdentity,
} from '@/lib/saas/tenantManager';
import { resolveActiveTenantIdFromStorage } from '@/lib/supabase/supabaseSync';
import {
  bulkPromoteClassWithRollover,
  createFeeRecord,
  createHomework,
  createSubmission,
  getAllFeeRecords,
  getAllUsers,
  loginUser,
  sanitizeUser,
} from '@/lib/api';
import { archiveUserRecord } from '@/lib/users/userLifecycleEngine';
import { computeDualWalletStats, generateAtomicVoucherNo } from '@/lib/financeEngine';
import { generateClientA4IdCardsPdfBytes } from '@/lib/pdf/clientA4PdfEngine';
import { hashCredentialSecret } from '@/lib/security/credentialCrypto';
import type { Class, Expense, FeeRecord, TeacherClass, User, UserRole } from '@/types';

function makeUser(overrides: Partial<User> & { id: string; role: UserRole }): User {
  return {
    name: overrides.name || `User ${overrides.id}`,
    schoolId: overrides.schoolId || overrides.id.toUpperCase(),
    password: '',
    email: overrides.email ?? '',
    phone: overrides.phone ?? '+923001234567',
    whatsappPhone: overrides.whatsappPhone ?? '+923001234567',
    address: overrides.address ?? 'Esakhel, Mianwali',
    classId: overrides.classId ?? '',
    subjects: overrides.subjects ?? [],
    profilePic: '',
    status: overrides.status ?? 'active',
    tenantId: overrides.tenantId ?? DEFAULT_TENANT_ID,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function setSession(user: User): void {
  const token = createSealedSessionToken(user, Date.now() + 60_000);
  localStorage.setItem('bls_user', JSON.stringify(user));
  localStorage.setItem('bls_session', token);
}

describe('CEO Audit Decision Regression Suite (6 Roles)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
  });

  it('scopes un-impersonated SuperAdmin to SUPERADMIN_TENANT_ID and lets Admin update only campus identity', async () => {
    const superadmin = makeUser({
      id: 'user-superadmin',
      role: 'superadmin',
      schoolId: 'SUPERADMIN',
      tenantId: SUPERADMIN_TENANT_ID,
    });
    setSession(superadmin);

    expect(resolveActiveTenantIdFromStorage()).toBe(SUPERADMIN_TENANT_ID);
    expect(getActiveTenantRecord().id).toBe(SUPERADMIN_TENANT_ID);

    // Switch to campus admin
    const admin = makeUser({ id: 'adm-1', role: 'admin', schoolId: 'ADM001', tenantId: DEFAULT_TENANT_ID });
    setSession(admin);

    const updatedTenant = await updateActiveTenantIdentity({
      schoolName: 'BLS Model High School',
      phone: '03009876543',
      academicYear: '2026-2027',
    });
    expect(updatedTenant.schoolName).toBe('BLS Model High School');
    expect(updatedTenant.phone).toBe('+923009876543');
    expect(updatedTenant.id).toBe(DEFAULT_TENANT_ID);

    // Teacher must be rejected from changing tenant identity
    const teacher = makeUser({ id: 'tch-1', role: 'teacher', schoolId: 'TCH001' });
    setSession(teacher);
    await expect(
      updateActiveTenantIdentity({ schoolName: 'Hijacked Campus' })
    ).rejects.toThrow();
  });

  it('enforces Teacher & Parent write boundaries and strips parentAccessPassword from user reads', async () => {
    reactiveStore.setCollection<Class>(
      'classes',
      [{ id: 'cls-1', name: 'Class 1', section: 'A', tenantId: DEFAULT_TENANT_ID, defaultMonthlyFee: 2500 }],
      DEFAULT_TENANT_ID
    );
    reactiveStore.setCollection<TeacherClass>(
      'teacherClasses',
      [{ id: 'tc-1', teacherId: 'tch-1', classId: 'cls-1', subject: 'Math', tenantId: DEFAULT_TENANT_ID }],
      DEFAULT_TENANT_ID
    );
    const stu = makeUser({
      id: 'stu-1',
      role: 'student',
      schoolId: 'BLS-1',
      classId: 'cls-1',
      parentAccessPassword: 'secret-parent-pass',
      pin: '4829',
    });
    const tch = makeUser({ id: 'tch-1', role: 'teacher', schoolId: 'TCH001', classId: 'cls-1' });
    const parent = makeUser({ id: 'par-1', role: 'parent', schoolId: 'PAR001', studentIds: ['stu-1'] });
    reactiveStore.setCollection<User>('users', [stu, tch, parent], DEFAULT_TENANT_ID);

    // sanitizeUser & getAllUsers never leak parentAccessPassword or pin
    const sanitized = sanitizeUser(stu) as User & { hasPin?: boolean; hasParentPin?: boolean };
    expect(sanitized.parentAccessPassword).toBeUndefined();
    expect(sanitized.pin).toBeUndefined();
    expect(sanitized.hasPin).toBe(true);
    expect(sanitized.hasParentPin).toBe(true);

    // Teacher cannot write feeRecords or unassigned-class homework
    setSession(tch);
    await expect(
      createFeeRecord({
        studentId: 'stu-1',
        studentName: 'Student 1',
        classId: 'cls-1',
        className: 'Class 1',
        month: '2026-12',
        tuitionFee: 2500,
        examFee: 0,
        otherCharges: 0,
        totalFee: 2500,
        paid: 0,
        balance: 2500,
        status: 'pending',
        dueDate: '2026-12-10',
        payments: [],
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow();

    await expect(
      createHomework({
        classId: 'cls-unassigned',
        className: 'Class 9',
        subject: 'Physics',
        title: 'Unauthorized',
        description: 'Blocked',
        teacherId: 'tch-1',
        teacherName: tch.name,
        createdBy: 'tch-1',
        dueDate: '2026-12-12',
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow();

    // Parent can only save own child's chk-* checklist submission, never arbitrary homework/fees
    setSession(parent);
    const checklist = await createSubmission({
      id: 'chk-stu-1-hw-1',
      homeworkId: 'hw-1',
      studentId: 'stu-1',
      status: 'checked',
      submittedAt: new Date().toISOString(),
    } as any);
    expect(checklist.studentId).toBe('stu-1');

    await expect(
      createSubmission({
        id: 'chk-other-stu-hw-1',
        homeworkId: 'hw-1',
        studentId: 'stu-other',
        status: 'checked',
        submittedAt: new Date().toISOString(),
      } as any)
    ).rejects.toThrow();
  });

  it('returns all active phone-matched siblings on parent login and blocks login when all children are withdrawn', async () => {
    const pinHash = await hashCredentialSecret('7391');
    const sibling1 = makeUser({
      id: 'stu-a',
      role: 'student',
      schoolId: 'BLS-A',
      phone: '+923001112233',
      pinHash,
      studentLifecycleStatus: 'Active',
    });
    const sibling2 = makeUser({
      id: 'stu-b',
      role: 'student',
      schoolId: 'BLS-B',
      phone: '+923001112233',
      pinHash,
      studentLifecycleStatus: 'Active',
    });
    const withdrawnSibling = makeUser({
      id: 'stu-left',
      role: 'student',
      schoolId: 'BLS-L',
      phone: '+923001112233',
      pinHash,
      status: 'inactive',
      isArchived: true,
      studentLifecycleStatus: 'Left',
    });
    const parentAcc = makeUser({
      id: 'par-1',
      role: 'parent',
      schoolId: 'PAR001',
      phone: '+923009998877',
      passwordHash: pinHash,
      studentIds: ['stu-a'],
    });
    reactiveStore.setCollection<User>(
      'users',
      [sibling1, sibling2, withdrawnSibling, parentAcc],
      DEFAULT_TENANT_ID
    );

    const phoneLogin = await loginUser('03001112233', '7391');
    expect(phoneLogin).not.toBeNull();
    expect(phoneLogin?.studentIds).toEqual(expect.arrayContaining(['stu-a', 'stu-b']));
    expect(phoneLogin?.studentIds).not.toContain('stu-left');

    // Archive stu-a -> regular parent with 0 active linked children must be blocked & revoked
    const admin = makeUser({ id: 'adm-1', role: 'admin', schoolId: 'ADM001' });
    setSession(admin);
    await archiveUserRecord(sibling1.id, {
      archivedBy: admin.id,
      archivedByRole: 'admin',
      reason: 'Transferred',
      lifecycleStatus: 'Left',
    });
    const refreshedParent = (await getAllUsers()).find((u) => u.id === 'par-1');
    expect(refreshedParent?.sessionRevokedBefore).toBeTypeOf('number');

    localStorage.removeItem('bls_user');
    localStorage.removeItem('bls_session');
    await expect(loginUser('PAR001', '7391')).rejects.toThrow(/no active enrolled (student|child)/i);
  });

  it('updates student monthlyFee & pending challans on class rollover and excludes unapproved expenses from wallet stats', async () => {
    const admin = makeUser({ id: 'adm-1', role: 'admin', schoolId: 'ADM001' });
    setSession(admin);

    reactiveStore.setCollection<Class>(
      'classes',
      [
        { id: 'cls-1', name: 'Class 1', section: 'A', defaultMonthlyFee: 2000, tenantId: DEFAULT_TENANT_ID },
        { id: 'cls-2', name: 'Class 2', section: 'A', defaultMonthlyFee: 3500, tenantId: DEFAULT_TENANT_ID },
      ],
      DEFAULT_TENANT_ID
    );
    const stu = makeUser({
      id: 'stu-promo',
      role: 'student',
      schoolId: 'BLS-P1',
      classId: 'cls-1',
      monthlyFee: 2000,
    });
    reactiveStore.setCollection<User>('users', [admin, stu], DEFAULT_TENANT_ID);
    reactiveStore.setCollection<FeeRecord>(
      'feeRecords',
      [
        {
          id: 'fee-p1',
          studentId: 'stu-promo',
          studentName: stu.name,
          classId: 'cls-1',
          className: 'Class 1 (A)',
          month: '2026-12',
          tuitionFee: 2000,
          examFee: 0,
          otherCharges: 0,
          totalFee: 2000,
          paid: 0,
          balance: 2000,
          status: 'pending',
          dueDate: '2026-12-10',
          payments: [],
          createdAt: '2026-12-01T00:00:00.000Z',
          tenantId: DEFAULT_TENANT_ID,
        },
      ],
      DEFAULT_TENANT_ID
    );

    const promoResult = await bulkPromoteClassWithRollover({
      sourceClassId: 'cls-1',
      targetClassId: 'cls-2',
      recordedBy: 'Admin',
      direction: 'promote',
    });
    expect(promoResult).toBe(1);

    const updatedStu = (await getAllUsers()).find((u) => u.id === 'stu-promo');
    expect(updatedStu?.classId).toBe('cls-2');
    expect(updatedStu?.monthlyFee).toBe(3500);

    const updatedFee = (await getAllFeeRecords()).find((f) => f.id === 'fee-p1');
    expect(updatedFee?.classId).toBe('cls-2');
    expect(updatedFee?.className).toBe('Class 2 (A)');

    // Wallet stats exclude Pending Approval & Rejected expenses
    const expenses: Expense[] = [
      { id: 'e1', title: 'Approved', category: 'Utility', amount: 1000, date: '2026-12-10', description: '', recordedBy: 'Acc', approvedBy: 'Principal', paymentMethod: 'cash', createdAt: '2026-12-10T00:00:00.000Z' },
      { id: 'e2', title: 'Pending', category: 'Utility', amount: 30000, date: '2026-12-10', description: '', recordedBy: 'Acc', approvedBy: 'Pending Approval', paymentMethod: 'cash', createdAt: '2026-12-10T00:00:00.000Z' },
      { id: 'e3', title: 'Rejected', category: 'Utility', amount: 5000, date: '2026-12-10', description: '', recordedBy: 'Acc', approvedBy: 'Rejected', paymentMethod: 'cash', createdAt: '2026-12-10T00:00:00.000Z' },
    ];
    const wallet = computeDualWalletStats([], expenses);
    expect(wallet.totalExpense).toBe(1000);

    // Voucher IDs do not collide on consecutive calls
    const v1 = generateAtomicVoucherNo('BLS-REC', 10);
    const v2 = generateAtomicVoucherNo('BLS-REC', 10);
    expect(v1).not.toBe(v2);
  });

  it('embeds valid PNG student photos into Client A4 ID Card PDFs and falls back safely on invalid images', () => {
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVR42mNkYPhfDwAEggH+J/V5twAAAABJRU5ErkJggg==';
    const pdfBytes = generateClientA4IdCardsPdfBytes({
      schoolName: 'BLS Model Campus',
      printedByName: 'Admin',
      printedByRole: 'Admin',
      cards: [
        {
          id: 'stu-1',
          name: 'Ayesha Khan',
          fatherName: 'Tariq Khan',
          regNo: 'BLS-2026-0001',
          className: 'Class 5 (A)',
          contact: '+923001234567',
          role: 'student',
          profilePic: tinyPngDataUrl,
        },
        {
          id: 'stu-2',
          name: 'Hamza Ali',
          fatherName: 'Bilal Ali',
          regNo: 'BLS-2026-0002',
          className: 'Class 5 (A)',
          contact: '+923001234568',
          role: 'student',
          profilePic: 'data:image/png;base64,INVALID',
        },
      ],
    });
    const text = new TextDecoder().decode(pdfBytes.slice(0, 64));
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(pdfBytes.length).toBeGreaterThan(800);
  });
});
