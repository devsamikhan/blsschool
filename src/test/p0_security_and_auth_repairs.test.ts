import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyClosing, Expense, FeeRecord, ParentNotification, User, UserRole } from '@/types';
import {
  deleteFeeRecord,
  executeLocalWrite,
  loginUser,
  markParentNotificationRead,
  recordExpenseToErp,
  saveDailyClosing,
  syncOperationsToErpGl,
} from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import { createSealedSessionToken } from '@/contexts/AuthContext';
import {
  clearSaasMetadataCache,
  DEFAULT_TENANT_ID,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import { fetchAccountingBundle, fetchFinancialStatements } from '@/lib/accounting/erpService';
import { isSafePushRedirectUrl } from '@/lib/notifications/fcmPushService';
import {
  clearServerJwt,
  SERVER_JWT_STORAGE_KEY,
  setInMemoryServerJwt,
} from '@/lib/security/serverAuthClient';

function makeUser(overrides: Partial<User> & { id: string; role: UserRole }): User {
  return {
    name: overrides.name || `User ${overrides.id}`,
    schoolId: overrides.schoolId || overrides.id.toUpperCase(),
    password: '',
    email: overrides.email ?? '',
    phone: overrides.phone ?? '+923001234567',
    whatsappPhone: overrides.whatsappPhone ?? '+923001234567',
    address: overrides.address ?? 'Esakhel',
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
  const token = createSealedSessionToken(user, Date.now() + 60_000, Date.now());
  localStorage.setItem('bls_user', JSON.stringify(user));
  localStorage.setItem('bls_session', token);
}

describe('P0 Security & Auth Repairs (Lane A)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    clearServerJwt();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    clearServerJwt();
    vi.restoreAllMocks();
  });

  describe('H-01: Parent notification read-state RBAC', () => {
    it('allows owning parent to PATCH read-state fields only and blocks non-owners, extra fields, POST, and DELETE', async () => {
      const parent1 = makeUser({ id: 'par-1', role: 'parent', studentIds: ['stu-1'] });
      const parent2 = makeUser({ id: 'par-2', role: 'parent', studentIds: ['stu-2'] });
      const notif: ParentNotification = {
        id: 'notif-1',
        studentId: 'stu-1',
        studentName: 'Ayesha',
        studentRegNo: 'BLS-1',
        classId: 'cls-1',
        className: 'Class 1',
        title: 'Notice',
        message: 'Original message',
        type: 'general',
        senderName: 'Principal',
        senderRole: 'principal',
        channel: 'push',
        isRead: false,
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-12-01T08:00:00.000Z',
      };
      reactiveStore.setCollection('parentNotifications', [notif], DEFAULT_TENANT_ID, false);

      // Owning parent can mark read via API helper
      setSession(parent1);
      const updated = await markParentNotificationRead(notif.id);
      expect(updated.isRead).toBe(true);

      // Owning parent can PATCH readAt/updatedAt only
      const patchedReadAt = executeLocalWrite<ParentNotification>(
        'parentNotifications',
        'PATCH',
        { isRead: true, readAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z' },
        notif.id
      );
      expect(patchedReadAt.isRead).toBe(true);

      // Owning parent CANNOT mutate other fields
      expect(() =>
        executeLocalWrite(
          'parentNotifications',
          'PATCH',
          { isRead: true, message: 'tampered' },
          notif.id
        )
      ).toThrow(/Access denied/i);

      // Owning parent CANNOT POST or DELETE
      expect(() =>
        executeLocalWrite('parentNotifications', 'POST', { ...notif, id: 'notif-new' })
      ).toThrow(/Access denied/i);
      expect(() =>
        executeLocalWrite('parentNotifications', 'DELETE', undefined, notif.id)
      ).toThrow(/Access denied/i);

      // Non-owning parent CANNOT mark read
      setSession(parent2);
      await expect(markParentNotificationRead(notif.id)).rejects.toThrow(/Access denied/i);
      expect(() =>
        executeLocalWrite('parentNotifications', 'PATCH', { isRead: true }, notif.id)
      ).toThrow(/Access denied/i);
    });
  });

  describe('H-02: deleteFeeRecord enforces fees.waive for paid/partial vouchers', () => {
    it('blocks deleting paid/partial/positive-payment vouchers without fees.waive', async () => {
      const accountantNoWaive = makeUser({
        id: 'acc-1',
        role: 'accountant',
        permissions: ['fees.collect'],
      });
      const adminWithWaive = makeUser({
        id: 'adm-1',
        role: 'admin',
      });

      const paidFee: FeeRecord = {
        id: 'fee-paid-1',
        studentId: 'stu-1',
        studentName: 'Student 1',
        classId: 'cls-1',
        totalFee: 1000,
        paid: 1000,
        balance: 0,
        dueDate: '2026-12-10',
        status: 'paid',
        month: 'December',
        year: '2026',
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-12-01T00:00:00.000Z',
        payments: [
          {
            id: 'pay-1',
            amount: 1000,
            date: '2026-12-01T00:00:00.000Z',
            method: 'cash',
            receiptNo: 'REC-1',
            receivedBy: 'Acc',
          },
        ],
      };
      const partialFee: FeeRecord = {
        ...paidFee,
        id: 'fee-partial-1',
        paid: 400,
        balance: 600,
        status: 'partial',
        payments: [
          {
            id: 'pay-2',
            amount: 400,
            date: '2026-12-01T00:00:00.000Z',
            method: 'cash',
            receiptNo: 'REC-2',
            receivedBy: 'Acc',
          },
        ],
      };
      const unpaidFee: FeeRecord = {
        ...paidFee,
        id: 'fee-unpaid-1',
        paid: 0,
        balance: 1000,
        status: 'pending',
        payments: [],
      };
      reactiveStore.setCollection(
        'feeRecords',
        [paidFee, partialFee, unpaidFee],
        DEFAULT_TENANT_ID,
        false
      );

      setSession(accountantNoWaive);
      await expect(deleteFeeRecord(paidFee.id)).rejects.toThrow(/fees\.waive/i);
      await expect(deleteFeeRecord(partialFee.id)).rejects.toThrow(/fees\.waive/i);

      // Unpaid voucher can still be deleted with fees.collect
      await expect(deleteFeeRecord(unpaidFee.id)).resolves.toBeDefined();
      expect(
        reactiveStore.getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID).some((f) => f.id === unpaidFee.id)
      ).toBe(false);

      // Admin with fees.waive can delete paid voucher
      setSession(adminWithWaive);
      await expect(deleteFeeRecord(paidFee.id)).resolves.toBeDefined();
      expect(
        reactiveStore.getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID).some((f) => f.id === paidFee.id)
      ).toBe(false);
    });
  });

  describe('H-05: Case-insensitive expense approval checks & syncOperationsToErpGl', () => {
    it('never posts rejected or pending expenses (any casing) and respects caller role on sync', async () => {
      localStorage.setItem(
        'bls_saas_tenants_cache',
        JSON.stringify([
          {
            id: DEFAULT_TENANT_ID,
            schoolCode: 'BLS',
            schoolName: 'BLS Test',
            academicYear: '2026-2027',
            planId: 'enterprise',
            status: 'active',
            enabledModules: { fees: true },
            aiCallsThisMonth: 0,
            cloudSyncMode: 'lan_only',
            metadata: {
              financeLaunch: {
                launchStartDate: '2026-01-01',
                startMonth: 1,
                startYear: 2026,
              },
            },
          },
        ])
      );

      const rejectedLower: Expense = {
        id: 'exp-rej-lower',
        date: '2026-12-05',
        category: 'supplies',
        amount: 1200,
        description: 'Rejected lower',
        paidTo: 'Vendor',
        paymentMethod: 'cash',
        receiptNo: 'EXP-REJ-1',
        approvedBy: '  rejected  ',
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-12-05T10:00:00.000Z',
      };
      const pendingLower: Expense = {
        id: 'exp-pend-lower',
        date: '2026-12-05',
        category: 'supplies',
        amount: 1500,
        description: 'Pending lower',
        paidTo: 'Vendor',
        paymentMethod: 'cash',
        receiptNo: 'EXP-PEND-1',
        approvedBy: 'pending',
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-12-05T10:00:00.000Z',
      };
      const overThresholdUnapproved: Expense = {
        id: 'exp-big-1',
        date: '2026-12-05',
        category: 'supplies',
        amount: 99999,
        description: 'Big purchase',
        paidTo: 'Vendor',
        paymentMethod: 'cash',
        receiptNo: 'EXP-BIG-1',
        approvedBy: 'Accountant',
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-12-05T10:00:00.000Z',
      };

      expect(
        await recordExpenseToErp({ tenantId: DEFAULT_TENANT_ID, expense: rejectedLower, isAdmin: true })
      ).toBe(false);

      reactiveStore.setCollection(
        'expenses',
        [rejectedLower, pendingLower, overThresholdUnapproved],
        DEFAULT_TENANT_ID,
        false
      );

      // Sync as non-admin accountant -> neither rejected, pending, nor over-threshold hits GL
      const accountant = makeUser({ id: 'acc-sync', role: 'accountant' });
      setSession(accountant);
      await syncOperationsToErpGl(DEFAULT_TENANT_ID, accountant.name);

      const bundle = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      expect(bundle.expenseEntries.some((e) => e.description.includes('[op:exp-rej-lower]'))).toBe(false);

      const pendingEntry = bundle.expenseEntries.find((e) =>
        e.description.includes('[op:exp-pend-lower]')
      );
      expect(pendingEntry?.approval_status).toBe('pending');
      expect(pendingEntry?.journal_entry_id).toBeNull();

      const bigEntry = bundle.expenseEntries.find((e) => e.description.includes('[op:exp-big-1]'));
      expect(bigEntry?.approval_status).toBe('pending');
      expect(bigEntry?.journal_entry_id).toBeNull();

      const stmts = await fetchFinancialStatements(DEFAULT_TENANT_ID, '2026-01-01', '2026-12-31');
      const totalExpenseBalance = stmts.accounts
        .filter((a) => a.account_type === 'expense')
        .reduce((sum, a) => sum + Number(a.net_balance || 0), 0);
      expect(totalExpenseBalance).toBe(0);
    });
  });

  describe('H-11: serverAuthClient sessionStorage persistence', () => {
    it('persists JWT in sessionStorage across module reloads and clears on logout/expiry', async () => {
      const exp = Date.now() + 120_000;
      setInMemoryServerJwt('hdr.pay.sig', exp);

      const raw = sessionStorage.getItem(SERVER_JWT_STORAGE_KEY);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw!)).toEqual({ token: 'hdr.pay.sig', expiresAt: exp });

      // Simulate page reload by resetting module cache
      vi.resetModules();
      const reloaded = await import('@/lib/security/serverAuthClient');
      expect(reloaded.getInMemoryServerJwt()).toBe('hdr.pay.sig');

      // Clear wipes sessionStorage
      reloaded.clearServerJwt();
      expect(sessionStorage.getItem(SERVER_JWT_STORAGE_KEY)).toBeNull();
      expect(reloaded.getInMemoryServerJwt()).toBeNull();

      // Expired persisted token (within 30s grace window) is rejected & removed on reload
      sessionStorage.setItem(
        SERVER_JWT_STORAGE_KEY,
        JSON.stringify({ token: 'old.tok.sig', expiresAt: Date.now() + 5_000 })
      );
      vi.resetModules();
      const reloadedExpired = await import('@/lib/security/serverAuthClient');
      expect(reloadedExpired.getInMemoryServerJwt()).toBeNull();
      expect(sessionStorage.getItem(SERVER_JWT_STORAGE_KEY)).toBeNull();
    });
  });

  describe('H-15: Passwordless Family Login isolates unrelated families sharing a phone', () => {
    it('only merges phone-matched students sharing CNIC, householdId, or non-placeholder fatherName', async () => {
      const sharedPhone = '03001112233';
      const stuA1 = makeUser({
        id: 'stu-a1',
        role: 'student',
        regNo: 'BLS-A1',
        schoolId: 'BLS-A1',
        phone: sharedPhone,
        fatherCnic: '38302-1234567-1',
        fatherName: 'Muhammad Ali',
      });
      const stuA2 = makeUser({
        id: 'stu-a2',
        role: 'student',
        regNo: 'BLS-A2',
        schoolId: 'BLS-A2',
        phone: sharedPhone,
        fatherCnic: '3830212345671', // Same 13 digits
        fatherName: 'Muhammad Ali',
      });
      const unrelatedDiffCnic = makeUser({
        id: 'stu-b1',
        role: 'student',
        regNo: 'BLS-B1',
        schoolId: 'BLS-B1',
        phone: sharedPhone,
        fatherCnic: '38302-9999999-9', // Different CNIC even with same fatherName!
        fatherName: 'Muhammad Ali',
      });
      reactiveStore.setCollection(
        'users',
        [stuA1, stuA2, unrelatedDiffCnic],
        DEFAULT_TENANT_ID,
        false
      );

      const sessionA = await loginUser(sharedPhone, 'BLS-A1');
      expect(sessionA.studentIds).toContain('stu-a1');
      expect(sessionA.studentIds).toContain('stu-a2');
      expect(sessionA.studentIds).not.toContain('stu-b1');

      // Placeholder fatherName without CNIC or householdId must NOT merge unrelated students
      const stuC1 = makeUser({
        id: 'stu-c1',
        role: 'student',
        regNo: 'BLS-C1',
        schoolId: 'BLS-C1',
        phone: '03005556677',
        fatherName: 'N/A',
      });
      const stuC2 = makeUser({
        id: 'stu-c2',
        role: 'student',
        regNo: 'BLS-C2',
        schoolId: 'BLS-C2',
        phone: '03005556677',
        fatherName: 'n/a',
      });
      const stuD1 = makeUser({
        id: 'stu-d1',
        role: 'student',
        regNo: 'BLS-D1',
        schoolId: 'BLS-D1',
        phone: '03007778899',
        fatherName: 'Tariq Mahmood',
      });
      const stuD2 = makeUser({
        id: 'stu-d2',
        role: 'student',
        regNo: 'BLS-D2',
        schoolId: 'BLS-D2',
        phone: '03007778899',
        fatherName: '  tariq   mahmood ',
      });
      reactiveStore.setCollection(
        'users',
        [stuC1, stuC2, stuD1, stuD2],
        DEFAULT_TENANT_ID,
        false
      );

      const sessionC = await loginUser('03005556677', 'BLS-C1');
      expect(sessionC.studentIds).toEqual(['stu-c1']);

      const sessionD = await loginUser('03007778899', 'BLS-D1');
      expect(sessionD.studentIds?.sort()).toEqual(['stu-d1', 'stu-d2']);
    });
  });

  describe('H-16: FCM push redirect URL guard', () => {
    it('permits safe relative paths and rejects protocol-relative or backslash bypass URLs', () => {
      expect(isSafePushRedirectUrl('/parent/dashboard')).toBe(true);
      expect(isSafePushRedirectUrl('/fees?tab=pending')).toBe(true);
      expect(isSafePushRedirectUrl('//evil.com/phish')).toBe(false);
      expect(isSafePushRedirectUrl('/\\evil.com/phish')).toBe(false);
      expect(isSafePushRedirectUrl('https://evil.com')).toBe(false);
      expect(isSafePushRedirectUrl('javascript:alert(1)')).toBe(false);
      expect(isSafePushRedirectUrl('')).toBe(false);
      expect(isSafePushRedirectUrl(null)).toBe(false);
    });
  });

  describe('H-21: saveDailyClosing RBAC and closed-day overwrite guard', () => {
    it('blocks unauthorized roles and prevents non-admin from overwriting an already closed day', async () => {
      const teacher = makeUser({ id: 'tch-1', role: 'teacher' });
      const accountant = makeUser({ id: 'acc-1', role: 'accountant' });
      const principalNoFinance = makeUser({ id: 'prn-0', role: 'principal' });
      const principalWithFinance = makeUser({
        id: 'prn-1',
        role: 'principal',
        permissions: ['fees.collect'],
      });
      const admin = makeUser({ id: 'adm-1', role: 'admin' });
      const dateStr = '2026-12-20';
      const closing: DailyClosing = {
        id: 'close-2026-12-20',
        dateString: dateStr,
        openingCash: 100,
        openingBank: 200,
        totalIncomeCash: 50,
        totalIncomeBank: 0,
        totalExpenseCash: 20,
        totalExpenseBank: 0,
        closingCash: 130,
        closingBank: 200,
        isClosed: true,
        closedBy: 'Accountant',
        closedAt: '2026-12-20T16:00:00.000Z',
        tenantId: DEFAULT_TENANT_ID,
      };

      // Teacher cannot save daily closing
      setSession(teacher);
      await expect(saveDailyClosing(closing)).rejects.toThrow(/Access denied/i);

      // Principal without finance permission is still blocked by assertWriteRoleAllowed
      setSession(principalNoFinance);
      await expect(saveDailyClosing(closing)).rejects.toThrow(/finance permissions/i);

      // Accountant can close an open day
      setSession(accountant);
      await expect(saveDailyClosing(closing)).resolves.toMatchObject({ id: closing.id, isClosed: true });

      // Accountant CANNOT overwrite an already closed day
      await expect(
        saveDailyClosing({ ...closing, closingCash: 999 })
      ).rejects.toThrow(/already closed/i);

      // Principal WITH finance permission CAN overwrite an already closed day
      setSession(principalWithFinance);
      await expect(
        saveDailyClosing({ ...closing, closingCash: 140 })
      ).resolves.toMatchObject({ id: closing.id, closingCash: 140 });

      // Admin CAN overwrite an already closed day
      setSession(admin);
      await expect(
        saveDailyClosing({ ...closing, closingCash: 150 })
      ).resolves.toMatchObject({ id: closing.id, closingCash: 150 });
    });
  });
});
