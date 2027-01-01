import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeeRecord, User } from '@/types';

const { mockFees, mockUpdateFeeRecord, mockState } = vi.hoisted(() => {
  const fees: FeeRecord[] = [];
  const state = {
    user: {
      id: 'stu-anas-1',
      schoolId: 'BLS-27-0224',
      regNo: 'BLS-27-0224',
      name: 'Anas Shakeel',
      email: '',
      role: 'student',
      phone: '+923001234567',
      classId: 'cls-pg',
      status: 'active',
      monthlyFee: 2500,
      discountType: 'None',
      tenantId: 'bls-esakhel-main',
      createdAt: '2026-12-30T10:00:00.000Z',
    } as User,
  };
  const updateFee = vi.fn(async (id: string, patch: Partial<FeeRecord>) => {
    const idx = fees.findIndex((f) => f.id === id);
    if (idx === -1) throw new Error(`Fee not found: ${id}`);
    fees[idx] = { ...fees[idx], ...patch };
    return fees[idx];
  });
  return { mockFees: fees, mockUpdateFeeRecord: updateFee, mockState: state };
});

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    getUser: vi.fn(async (id: string) => (id === mockState.user.id ? { ...mockState.user } : null)),
    updateUser: vi.fn(async (_id: string, patch: Partial<User>) => {
      mockState.user = { ...mockState.user, ...patch };
      return { ...mockState.user };
    }),
    getAllFeeRecords: vi.fn(async () => mockFees.map((f) => ({ ...f }))),
    updateFeeRecord: mockUpdateFeeRecord,
  };
});

import { syncPendingMonthlyFeesForStudent, updateUserWithRelations } from '@/lib/DataManager';

function makeFee(overrides: Partial<FeeRecord> = {}): FeeRecord {
  return {
    id: 'fee-jan-2027',
    studentId: 'stu-anas-1',
    studentName: 'Anas Shakeel',
    classId: 'cls-pg',
    className: 'PG A',
    feeType: 'monthly',
    baseFee: 2500,
    concessionType: 'None',
    concessionAmount: 0,
    lateFine: 0,
    totalFee: 2500,
    paid: 0,
    balance: 2500,
    status: 'pending',
    month: 'January',
    year: '2027',
    dueDate: '2027-01-08',
    payments: [],
    tenantId: 'bls-esakhel-main',
    createdAt: '2026-12-30T21:00:00.000Z',
    updatedAt: '2026-12-30T21:00:00.000Z',
    voucherNo: 'BLS-REC-2026-0119',
    description: 'Monthly Tuition Fee (January 2027)',
    ...overrides,
  };
}

describe('Student fee edit syncs pending monthly fee records', () => {
  beforeEach(() => {
    mockFees.length = 0;
    mockUpdateFeeRecord.mockClear();
    mockState.user = {
      id: 'stu-anas-1',
      schoolId: 'BLS-27-0224',
      regNo: 'BLS-27-0224',
      name: 'Anas Shakeel',
      email: '',
      role: 'student',
      phone: '+923001234567',
      classId: 'cls-pg',
      status: 'active',
      monthlyFee: 2500,
      discountType: 'None',
      tenantId: 'bls-esakhel-main',
      createdAt: '2026-12-30T10:00:00.000Z',
    };
  });

  it('syncs pending January 2027 monthly fee when editing student monthlyFee from 2500 to 2000', async () => {
    mockFees.push(makeFee());

    await updateUserWithRelations('stu-anas-1', {
      name: 'Anas Shakeel',
      monthlyFee: 2000,
      discountType: 'None',
    });

    expect(mockUpdateFeeRecord).toHaveBeenCalledTimes(1);
    expect(mockFees[0].baseFee).toBe(2000);
    expect(mockFees[0].totalFee).toBe(2000);
    expect(mockFees[0].balance).toBe(2000);
    expect(mockFees[0].concessionAmount).toBe(0);
    expect(mockFees[0].status).toBe('pending');
  });

  it('recalculates concession amount and totalFee when discountType changes', async () => {
    mockFees.push(makeFee());

    await updateUserWithRelations('stu-anas-1', {
      name: 'Anas Shakeel',
      monthlyFee: 2000,
      discountType: 'Sibling 20%',
    });

    expect(mockUpdateFeeRecord).toHaveBeenCalledTimes(1);
    expect(mockFees[0].baseFee).toBe(2000);
    expect(mockFees[0].concessionType).toBe('Sibling 20%');
    expect(mockFees[0].concessionAmount).toBe(400);
    expect(mockFees[0].totalFee).toBe(1600);
    expect(mockFees[0].balance).toBe(1600);
    expect(mockFees[0].status).toBe('pending');
  });

  it('zeroes lateFine, totalFee, and balance for 100% concession', async () => {
    mockFees.push(makeFee({ lateFine: 300, totalFee: 2800, balance: 2800 }));

    await syncPendingMonthlyFeesForStudent({
      student: { ...mockState.user, monthlyFee: 2000, discountType: 'Owner Discount 100%' },
      now: new Date('2026-12-31T08:00:00Z'),
    });

    expect(mockFees[0].concessionAmount).toBe(2000);
    expect(mockFees[0].lateFine).toBe(0);
    expect(mockFees[0].totalFee).toBe(0);
    expect(mockFees[0].balance).toBe(0);
    expect(mockFees[0].status).toBe('paid');
  });

  it('never overwrites paid, partial, annual, advance, deleted, or past-month invoices', async () => {
    mockFees.push(
      makeFee({
        id: 'fee-paid',
        status: 'paid',
        paid: 2500,
        balance: 0,
        payments: [{ id: 'p1', amount: 2500, date: '2027-01-02', method: 'cash', receiptNo: 'R1', receivedBy: 'Admin' }],
      }),
      makeFee({
        id: 'fee-partial',
        status: 'partial',
        paid: 1000,
        balance: 1500,
        payments: [{ id: 'p2', amount: 1000, date: '2027-01-02', method: 'cash', receiptNo: 'R2', receivedBy: 'Admin' }],
      }),
      makeFee({ id: 'fee-annual', feeType: 'annual', baseFee: 5000, totalFee: 5000, balance: 5000 }),
      makeFee({
        id: 'fee-advance',
        month: 'Advance Credit',
        voucherNo: 'BLS-ADV-001',
        baseFee: 2500,
        totalFee: 2500,
        balance: 2500,
      }),
      makeFee({ id: 'fee-deleted', isDeleted: true }),
      makeFee({ id: 'fee-past', month: 'January', year: '2027' }),
      makeFee({ id: 'fee-future', month: 'February', year: '2027' })
    );

    const res = await syncPendingMonthlyFeesForStudent({
      student: { ...mockState.user, monthlyFee: 2000, discountType: 'None' },
      // Simulate Feb 10, 2027 so Jan 2027 is historical and Feb 2027 is current
      now: new Date('2027-02-10T08:00:00Z'),
    });

    expect(res.updatedCount).toBe(1);
    expect(mockUpdateFeeRecord).toHaveBeenCalledTimes(1);
    expect(mockFees.find((f) => f.id === 'fee-future')?.totalFee).toBe(2000);
    expect(mockFees.find((f) => f.id === 'fee-past')?.totalFee).toBe(2500);
    expect(mockFees.find((f) => f.id === 'fee-paid')?.totalFee).toBe(2500);
    expect(mockFees.find((f) => f.id === 'fee-partial')?.totalFee).toBe(2500);
    expect(mockFees.find((f) => f.id === 'fee-annual')?.totalFee).toBe(5000);
    expect(mockFees.find((f) => f.id === 'fee-advance')?.totalFee).toBe(2500);
    expect(mockFees.find((f) => f.id === 'fee-deleted')?.totalFee).toBe(2500);
  });

  it('skips update when pending monthly fee already matches the student profile', async () => {
    mockFees.push(makeFee({ baseFee: 2000, totalFee: 2000, balance: 2000 }));

    await updateUserWithRelations('stu-anas-1', {
      name: 'Anas Shakeel',
      monthlyFee: 2000,
      discountType: 'None',
    });

    expect(mockUpdateFeeRecord).not.toHaveBeenCalled();
  });
});
