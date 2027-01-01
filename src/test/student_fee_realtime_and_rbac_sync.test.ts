import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createSealedSessionToken } from '@/contexts/AuthContext';
import { updateUserWithRelations } from '@/lib/DataManager';
import {
  bulkPromoteClassWithRollover,
  saveDailyClosing,
  updateFeeRecord,
} from '@/lib/api';
import { COLLECTION_SYNC_EVENT_PREFIX, EVENTS } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { reviewApprovalRequest, submitApprovalRequest } from '@/lib/security/rbacEngine';
import {
  clearSaasMetadataCache,
  DEFAULT_TENANT_ID,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import type { Class, DailyClosing, FeeRecord, User } from '@/types';

function setSession(user: User): void {
  const token = createSealedSessionToken(user, Date.now() + 60_000, Date.now());
  localStorage.setItem('bls_user', JSON.stringify(user));
  localStorage.setItem('bls_session', token);
}

describe('Student Fee Real-Time & RBAC End-to-End Sync Suite', () => {
  const now = new Date();
  const currentMonthName = now.toLocaleString('en-US', { month: 'long' });
  const currentYear = String(now.getFullYear());
  const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;

  const principalUser: User = {
    id: 'prn-sync-1',
    schoolId: 'PRN001',
    name: 'Principal Tariq',
    role: 'principal',
    status: 'active',
    tenantId: DEFAULT_TENANT_ID,
  };

  const adminUser: User = {
    id: 'adm-sync-1',
    schoolId: 'ADM001',
    name: 'Admin User',
    role: 'admin',
    status: 'active',
    tenantId: DEFAULT_TENANT_ID,
  };

  const pgClass: Class = {
    id: 'cls-pg',
    name: 'PG',
    section: 'A',
    tenantId: DEFAULT_TENANT_ID,
    defaultMonthlyFee: 2500,
    dueDayOfMonth: 8,
    defaultLateFine: 300,
  };

  const nurseryClass: Class = {
    id: 'cls-nursery',
    name: 'Nursery',
    section: 'B',
    tenantId: DEFAULT_TENANT_ID,
    defaultMonthlyFee: 3000,
    dueDayOfMonth: 8,
    defaultLateFine: 300,
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    reactiveStore.setCollection('classes', [pgClass, nurseryClass], DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('allows Principal (users.edit) to lower student monthlyFee 2500->2000 across pending & overdue unpaid monthly challans, even when daily closing is closed', async () => {
    const student: User = {
      id: 'stu-anas',
      schoolId: 'BLS-PG-01',
      name: 'Anas Shakeel',
      role: 'student',
      classId: 'cls-pg',
      monthlyFee: 2500,
      discountType: 'None',
      status: 'active',
      tenantId: DEFAULT_TENANT_ID,
    };

    const overdueUnpaidFee: FeeRecord = {
      id: 'fee-anas-cur',
      tenantId: DEFAULT_TENANT_ID,
      studentId: 'stu-anas',
      studentName: 'Anas Shakeel',
      classId: 'cls-pg',
      className: 'PG (A)',
      feeType: 'monthly',
      baseFee: 2500,
      concessionType: 'None',
      concessionAmount: 0,
      lateFine: 0,
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'overdue',
      month: currentMonthName,
      year: currentYear,
      dueDate: `${currentYear}-01-08`,
      payments: [],
    };

    const partiallyPaidFee: FeeRecord = {
      id: 'fee-anas-partial',
      tenantId: DEFAULT_TENANT_ID,
      studentId: 'stu-anas',
      studentName: 'Anas Shakeel',
      classId: 'cls-pg',
      className: 'PG (A)',
      feeType: 'monthly',
      baseFee: 2500,
      totalFee: 2500,
      paid: 500,
      balance: 2000,
      status: 'partial',
      month: currentMonthName,
      year: currentYear,
      dueDate: `${currentYear}-01-08`,
      payments: [{ id: 'pay-1', amount: 500, date: todayYmd, receiptNo: 'R-1', method: 'cash' }],
    };

    const annualFee: FeeRecord = {
      id: 'fee-anas-annual',
      tenantId: DEFAULT_TENANT_ID,
      studentId: 'stu-anas',
      studentName: 'Anas Shakeel',
      classId: 'cls-pg',
      className: 'PG (A)',
      feeType: 'annual',
      baseFee: 5000,
      totalFee: 5000,
      paid: 0,
      balance: 5000,
      status: 'pending',
      month: currentMonthName,
      year: currentYear,
      dueDate: `${currentYear}-01-08`,
      payments: [],
    };

    reactiveStore.setCollection('users', [principalUser, adminUser, student], DEFAULT_TENANT_ID);
    reactiveStore.setCollection(
      'feeRecords',
      [overdueUnpaidFee, partiallyPaidFee, annualFee],
      DEFAULT_TENANT_ID
    );

    // Close today's daily closing first — unpaid challan rate sync must still succeed
    setSession(adminUser);
    const closing: DailyClosing = {
      id: `close-${todayYmd}`,
      dateString: todayYmd,
      openingCash: 0,
      openingBank: 0,
      totalIncomeCash: 0,
      totalIncomeBank: 0,
      totalExpenseCash: 0,
      totalExpenseBank: 0,
      closingCash: 0,
      closingBank: 0,
      isClosed: true,
      closedBy: 'Admin User',
      closedAt: new Date().toISOString(),
      tenantId: DEFAULT_TENANT_ID,
    };
    await saveDailyClosing(closing);

    // Now switch to Principal (has users.edit, NO fees.waive / fees.collect)
    setSession(principalUser);

    await updateUserWithRelations('stu-anas', {
      name: 'Anas Shakeel',
      monthlyFee: 2000,
      discountType: 'None',
    });

    const updatedFees = reactiveStore.getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID);
    const updatedMonthly = updatedFees.find((f) => f.id === 'fee-anas-cur')!;
    const untouchedPartial = updatedFees.find((f) => f.id === 'fee-anas-partial')!;
    const untouchedAnnual = updatedFees.find((f) => f.id === 'fee-anas-annual')!;

    expect(updatedMonthly.baseFee).toBe(2000);
    expect(updatedMonthly.totalFee).toBe(2000);
    expect(updatedMonthly.balance).toBe(2000);
    expect(updatedMonthly.status).toBe('overdue');

    expect(untouchedPartial.totalFee).toBe(2500);
    expect(untouchedPartial.balance).toBe(2000);
    expect(untouchedAnnual.totalFee).toBe(5000);

    // Principal still CANNOT manually waive/discount an invoice below student's saved monthlyFee
    await expect(
      updateFeeRecord('fee-anas-cur', {
        totalFee: 1000,
        balance: 1000,
        concessionAmount: 1000,
      })
    ).rejects.toThrow(/Permission denied/i);
  });

  it('restores a previously 100%-concession unpaid monthly challan when discountType is cleared', async () => {
    const student: User = {
      id: 'stu-free',
      schoolId: 'BLS-PG-02',
      name: 'Bilal Ahmad',
      role: 'student',
      classId: 'cls-pg',
      monthlyFee: 2500,
      discountType: 'Free Tuition',
      status: 'active',
      tenantId: DEFAULT_TENANT_ID,
    };

    const zeroSettledFee: FeeRecord = {
      id: 'fee-free-cur',
      tenantId: DEFAULT_TENANT_ID,
      studentId: 'stu-free',
      studentName: 'Bilal Ahmad',
      classId: 'cls-pg',
      className: 'PG (A)',
      feeType: 'monthly',
      baseFee: 2500,
      concessionType: 'Free Tuition',
      concessionAmount: 2500,
      lateFine: 0,
      totalFee: 0,
      paid: 0,
      balance: 0,
      status: 'paid',
      month: currentMonthName,
      year: currentYear,
      dueDate: `${currentYear}-01-08`,
      payments: [],
    };

    reactiveStore.setCollection('users', [adminUser, student], DEFAULT_TENANT_ID);
    reactiveStore.setCollection('feeRecords', [zeroSettledFee], DEFAULT_TENANT_ID);
    setSession(adminUser);

    await updateUserWithRelations('stu-free', {
      name: 'Bilal Ahmad',
      monthlyFee: 2000,
      discountType: '',
    });

    const updated = reactiveStore
      .getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID)
      .find((f) => f.id === 'fee-free-cur')!;

    expect(updated.concessionType).toBe('None');
    expect(updated.concessionAmount).toBe(0);
    expect(updated.baseFee).toBe(2000);
    expect(updated.totalFee).toBe(2000);
    expect(updated.balance).toBe(2000);
    expect(updated.status).toBe('pending');
  });

  it('dispatches COLLECTION_SYNC and detects monthlyFee/totalFee diffs even without updatedAt changes', () => {
    const studentOld: User = {
      id: 'stu-sync-1',
      schoolId: 'BLS-PG-03',
      name: 'Anas',
      role: 'student',
      monthlyFee: 2500,
      status: 'active',
      tenantId: DEFAULT_TENANT_ID,
    };
    reactiveStore.setCollection('users', [studentOld], DEFAULT_TENANT_ID);

    let syncEvents = 0;
    let userEvents = 0;
    const onSync = () => {
      syncEvents += 1;
    };
    const onUser = () => {
      userEvents += 1;
    };
    window.addEventListener(`${COLLECTION_SYNC_EVENT_PREFIX}users`, onSync);
    window.addEventListener(EVENTS.USER_CHANGE, onUser);

    try {
      const changed = reactiveStore.setCollection(
        'users',
        [{ ...studentOld, monthlyFee: 2000 }],
        DEFAULT_TENANT_ID
      );
      expect(changed).toBe(true);
      expect(syncEvents).toBe(1);
      expect(userEvents).toBe(1);
    } finally {
      window.removeEventListener(`${COLLECTION_SYNC_EVENT_PREFIX}users`, onSync);
      window.removeEventListener(EVENTS.USER_CHANGE, onUser);
    }
  });

  it('syncs pending monthly fees when fee_concession_change is approved via rbacEngine and on bulkPromoteStudents', async () => {
    const student: User = {
      id: 'stu-appr-1',
      schoolId: 'BLS-PG-04',
      name: 'Hamza Khan',
      role: 'student',
      classId: 'cls-pg',
      monthlyFee: 2500,
      discountType: 'None',
      status: 'active',
      tenantId: DEFAULT_TENANT_ID,
    };
    const pendingFee: FeeRecord = {
      id: 'fee-appr-cur',
      tenantId: DEFAULT_TENANT_ID,
      studentId: 'stu-appr-1',
      studentName: 'Hamza Khan',
      classId: 'cls-pg',
      className: 'PG (A)',
      feeType: 'monthly',
      baseFee: 2500,
      concessionType: 'None',
      concessionAmount: 0,
      lateFine: 0,
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
      month: currentMonthName,
      year: currentYear,
      dueDate: `${currentYear}-01-08`,
      payments: [],
    };
    const accountantUser: User = {
      id: 'acc-req-1',
      schoolId: 'ACC001',
      name: 'Accountant',
      role: 'accountant',
      status: 'active',
      tenantId: DEFAULT_TENANT_ID,
    };

    reactiveStore.setCollection(
      'users',
      [adminUser, principalUser, accountantUser, student],
      DEFAULT_TENANT_ID
    );
    reactiveStore.setCollection('feeRecords', [pendingFee], DEFAULT_TENANT_ID);
    setSession(adminUser);

    const req = submitApprovalRequest({
      actionType: 'fee_concession_change',
      targetUserId: student.id,
      targetUserName: student.name,
      requestedBy: accountantUser.name,
      requestedById: accountantUser.id,
      requestedByRole: accountantUser.role,
      reason: 'Updated tuition fee to 2000',
      payload: { monthlyFee: 2000, discountType: 'None' },
      tenantId: DEFAULT_TENANT_ID,
    });

    reviewApprovalRequest({
      requestId: req.id,
      decision: 'approved',
      reviewerName: principalUser.name,
      reviewerRole: principalUser.role,
      reviewerId: principalUser.id,
      tenantId: DEFAULT_TENANT_ID,
    });

    // Wait a tick for async syncPendingMonthlyFeesForStudent spawned by executeApprovedUserAction
    await new Promise((r) => setTimeout(r, 30));

    let syncedFee = reactiveStore
      .getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID)
      .find((f) => f.id === 'fee-appr-cur')!;
    expect(syncedFee.baseFee).toBe(2000);
    expect(syncedFee.totalFee).toBe(2000);
    expect(syncedFee.balance).toBe(2000);

    // Verify bulkPromoteClassWithRollover also updates pending monthly fee amount alongside classId
    await bulkPromoteClassWithRollover({
      sourceClassId: 'cls-pg',
      targetClassId: 'cls-nursery',
      recordedBy: adminUser.name,
      recordedByRole: adminUser.role,
    });

    syncedFee = reactiveStore
      .getCollection<FeeRecord>('feeRecords', DEFAULT_TENANT_ID)
      .find((f) => f.id === 'fee-appr-cur')!;
    expect(syncedFee.classId).toBe('cls-nursery');
    expect(syncedFee.className).toBe('Nursery (B)');
    expect(syncedFee.baseFee).toBe(2400);
    expect(syncedFee.totalFee).toBe(2400);
    expect(syncedFee.balance).toBe(2400);
  });
});
