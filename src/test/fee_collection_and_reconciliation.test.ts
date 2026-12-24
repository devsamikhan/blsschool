import { describe, it, expect, beforeEach } from 'vitest';
import {
  getNextCalendarMonth,
  getStudentPreviousDuesInvoices,
  recalculateFeeWithDiscountAndFine,
  reconcileFeeTotals,
  resolveReceivedAmount,
  validateFeeAmount,
  MAX_FEE_AMOUNT,
  getDueDateForMonth,
} from '@/lib/financeEngine';
import { createFeeRecord } from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import type { FeeRecord } from '@/types';

const TENANT = 'bls-esakhel-main';

function makeFee(overrides: Partial<FeeRecord>): FeeRecord {
  return {
    id: overrides.id || `fee-${Math.random().toString(36).slice(2, 8)}`,
    tenantId: TENANT,
    studentId: overrides.studentId || 'stu-1',
    studentName: overrides.studentName || 'Ali Raza',
    classId: overrides.classId || 'cls-5',
    className: overrides.className || 'Class 5',
    feeType: overrides.feeType || 'monthly',
    baseFee: overrides.baseFee ?? 2500,
    totalFee: overrides.totalFee ?? 2500,
    paid: overrides.paid ?? 0,
    balance: overrides.balance ?? 2500,
    dueDate: overrides.dueDate || '2026-12-08',
    status: overrides.status || 'pending',
    month: overrides.month || 'December',
    year: overrides.year || '2026',
    payments: overrides.payments || [],
    ...overrides,
  };
}

describe('Fee Collection & Balance Bugs Regression Suite (24 Dec 2026)', () => {
  beforeEach(() => {
    localStorage.clear();
    reactiveStore.setCollection('feeRecords', [], TENANT);
    reactiveStore.setCollection(
      'users',
      [
        {
          id: 'user-root-admin',
          schoolId: 'ADM001',
          name: 'Admin',
          role: 'admin',
          status: 'active',
          tenantId: TENANT,
        },
      ],
      TENANT
    );
    localStorage.setItem('user', JSON.stringify({ id: 'user-root-admin', role: 'admin', tenantId: TENANT }));
  });

  it('Bug 1: blocks duplicate billable fee record for same (studentId, month, year, feeType) while allowing Advance Credit and other charges', async () => {
    await createFeeRecord(
      makeFee({
        id: 'dec-paid',
        studentId: 'stu-dup',
        month: 'December',
        year: '2026',
        feeType: 'monthly',
        totalFee: 2500,
        paid: 2500,
        balance: 0,
        status: 'paid',
      })
    );

    await expect(
      createFeeRecord(
        makeFee({
          id: 'dec-dup-2',
          studentId: 'stu-dup',
          month: 'December',
          year: '2026',
          feeType: 'monthly',
          totalFee: 2500,
          paid: 2500,
          balance: 0,
          status: 'paid',
        })
      )
    ).rejects.toThrow(/already paid.*Advance Fee/i);

    // Explicit Advance Credit deposit IS allowed
    const adv = await createFeeRecord(
      makeFee({
        id: 'adv-jan',
        studentId: 'stu-dup',
        month: 'Advance Credit',
        year: '2027',
        feeType: 'monthly',
        voucherNo: 'BLS-ADV-0001',
        totalFee: 2500,
        paid: 2500,
        balance: 0,
        status: 'paid',
        description: 'Advance Fee for January 2027',
      })
    );
    expect(adv.voucherNo).toBe('BLS-ADV-0001');

    // Multiple miscellaneous 'other' charges ARE allowed
    await createFeeRecord(
      makeFee({ id: 'oth-1', studentId: 'stu-dup', month: 'December', year: '2026', feeType: 'other', totalFee: 500, balance: 500 })
    );
    await createFeeRecord(
      makeFee({ id: 'oth-2', studentId: 'stu-dup', month: 'December', year: '2026', feeType: 'other', totalFee: 300, balance: 300 })
    );
  });

  it('Bug 2: uses payments[] as single source of truth and guarantees Invoiced === Collected + Pending with separate Advance liability', () => {
    const staleFee = makeFee({
      id: 'stale-1',
      paid: 2500, // stale inflated stored paid!
      totalFee: 2500,
      balance: 0,
      payments: [{ id: 'p1', amount: 1000, date: '2026-12-05', method: 'cash', receiptNo: 'R1', receivedBy: 'Acc' }],
    });
    expect(resolveReceivedAmount(staleFee)).toBe(1000);

    const records: FeeRecord[] = [
      // Partial payment (2500 billed, 1000 paid -> 1500 pending)
      staleFee,
      // Overpaid existing invoice (2500 billed, 3000 paid -> 2500 applied, 500 advance)
      makeFee({
        id: 'overpay-1',
        studentId: 'stu-2',
        totalFee: 2500,
        paid: 3000,
        balance: 0,
        status: 'paid',
        payments: [{ id: 'p2', amount: 3000, date: '2026-12-05', method: 'bank', receiptNo: 'R2', receivedBy: 'Acc' }],
      }),
      // Advance wallet deposit (1000 separate liability)
      makeFee({
        id: 'adv-1',
        studentId: 'stu-3',
        month: 'Advance Credit',
        year: '2027',
        voucherNo: 'BLS-ADV-99',
        totalFee: 1000,
        paid: 1000,
        balance: 0,
        status: 'paid',
        description: 'Advance Fee for January 2027',
        payments: [{ id: 'p3', amount: 1000, date: '2026-12-10', method: 'cash', receiptNo: 'BLS-ADV-99', receivedBy: 'Acc' }],
      }),
      // Partially refunded invoice (2000 paid, -500 refunded -> 1500 net received, 500 pending)
      makeFee({
        id: 'ref-1',
        studentId: 'stu-4',
        totalFee: 2000,
        paid: 2000,
        balance: 0,
        status: 'paid',
        payments: [
          { id: 'p4', amount: 2000, date: '2026-12-02', method: 'cash', receiptNo: 'R4', receivedBy: 'Acc' },
          { id: 'p5', amount: -500, date: '2026-12-12', method: 'cash', receiptNo: 'RF-1', receivedBy: 'Admin' },
        ],
      }),
    ];

    const summary = reconcileFeeTotals(records);
    expect(summary.totalInvoiced).toBe(7000); // 2500 + 2500 + 2000
    expect(summary.totalCollected).toBe(5000); // 1000 + 2500 + 1500
    expect(summary.totalPending).toBe(2000); // 1500 + 0 + 500
    expect(summary.totalInvoiced).toBe(summary.totalCollected + summary.totalPending);
    expect(summary.totalAdvanceCredit).toBe(1500); // 500 overpayment + 1000 advance deposit
    expect(summary.variance).toBe(0);
    expect(summary.isReconciled).toBe(true);
  });

  it('Bug 3 & Bug 4: computes next calendar month cleanly and lists Previous Dues oldest-first with historical stored amounts', () => {
    expect(getNextCalendarMonth('December', '2026')).toEqual({ month: 'January', year: '2027' });
    expect(getNextCalendarMonth('March', '2026')).toEqual({ month: 'April', year: '2026' });

    const studentFees: FeeRecord[] = [
      makeFee({ id: 'dec', month: 'December', year: '2026', totalFee: 3000, paid: 0, balance: 3000 }),
      makeFee({ id: 'oct', month: 'October', year: '2026', totalFee: 2200, lateFine: 300, paid: 500, balance: 1700, status: 'partial', payments: [{ id: 'po', amount: 500, date: '2026-10-05', method: 'cash', receiptNo: 'RO', receivedBy: 'Acc' }] }),
      makeFee({ id: 'nov', month: 'November', year: '2026', totalFee: 2500, paid: 0, balance: 2500 }),
      makeFee({ id: 'sep-paid', month: 'September', year: '2026', totalFee: 2200, paid: 2200, balance: 0, status: 'paid', payments: [{ id: 'ps', amount: 2200, date: '2026-09-04', method: 'cash', receiptNo: 'RS', receivedBy: 'Acc' }] }),
      makeFee({ id: 'adv-skip', month: 'Advance Credit', year: '2027', totalFee: 2500, paid: 2500, balance: 0, status: 'paid', voucherNo: 'BLS-ADV-1' }),
    ];

    const prev = getStudentPreviousDuesInvoices(studentFees, 'dec');
    expect(prev.map((p) => p.fee.id)).toEqual(['oct', 'nov']);
    expect(prev[0].historicalTotal).toBe(2200);
    expect(prev[0].paid).toBe(500);
    expect(prev[0].balance).toBe(1700);
    expect(prev[1].historicalTotal).toBe(2500);
    expect(prev[1].balance).toBe(2500);
  });

  it('Bug 5 & Bug 6 & A-13: 100% discount zeros late fine, amount cap blocks absurd values, due dates clamp to real month length', () => {
    const freeBreakdown = recalculateFeeWithDiscountAndFine({
      baseFee: 2500,
      discountType: 'Poor Free',
      lateFine: 300,
      paid: 0,
    });
    expect(freeBreakdown.discountedBase).toBe(0);
    expect(freeBreakdown.concessionAmount).toBe(2500);
    expect(freeBreakdown.totalFee).toBe(0);
    expect(freeBreakdown.balance).toBe(0);

    expect(validateFeeAmount(MAX_FEE_AMOUNT + 1).valid).toBe(false);
    expect(validateFeeAmount(-100).valid).toBe(false);
    expect(validateFeeAmount(2500).valid).toBe(true);

    expect(getDueDateForMonth('February', 2026, 31)).toBe('2026-02-28');
    expect(getDueDateForMonth('April', 2026, 31)).toBe('2026-04-30');
    expect(() => getDueDateForMonth('NotAMonth', 2026, 8)).toThrow();
  });
});
