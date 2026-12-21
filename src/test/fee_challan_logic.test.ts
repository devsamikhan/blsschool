import { describe, it, expect } from 'vitest';
import {
  calculateMultiMonthArrears,
  computeChallanChargeBreakdown,
  hasAnnualChargeBilledForYear,
  hasOtherChargeBilledForCycle,
  pickAuthoritativeFeeRecord,
  resolveReceivedAmount,
} from '@/lib/financeEngine';
import { Class, FeeRecord, User } from '@/types';

function makeStudent(overrides: Partial<User> = {}): User {
  return {
    id: 'stu-1',
    name: 'Muhammad Ali',
    role: 'student',
    schoolId: 'STU001',
    regNo: 'BLS-25-0001',
    password: '',
    email: '',
    phone: '+923001234567',
    address: 'Esakhel',
    classId: 'cls-5',
    subjects: [],
    profilePic: '',
    status: 'active',
    admissionDate: '2026-09-01',
    monthlyFee: 3000,
    annualCharges: 2000,
    otherCharges: 500,
    discountType: 'None',
    createdAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeClass(overrides: Partial<Class> = {}): Class {
  return {
    id: 'cls-5',
    name: 'Class 5',
    section: 'A',
    maxStudents: 40,
    defaultMonthlyFee: 3000,
    defaultAnnualCharges: 1500,
    defaultOtherCharges: 400,
    dueDayOfMonth: 8,
    defaultLateFine: 300,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFee(overrides: Partial<FeeRecord> = {}): FeeRecord {
  return {
    id: 'fee-1',
    studentId: 'stu-1',
    studentName: 'Muhammad Ali',
    classId: 'cls-5',
    className: 'Class 5 (A)',
    feeType: 'monthly',
    baseFee: 3000,
    totalFee: 3000,
    paid: 0,
    balance: 3000,
    dueDate: '2026-10-08',
    status: 'pending',
    month: 'October',
    year: '2026',
    payments: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Canonical Fee Logic, Annual/Other Guards & Anti-Duplication', () => {
  it('excludes annual and other charges by default on regular monthly challans', () => {
    const stu = makeStudent({ annualCharges: 2500, otherCharges: 600 });
    const cls = makeClass();
    const res = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: [
        makeFee({ id: 'f-sep', month: 'September', year: '2026', paid: 3000, balance: 0, status: 'paid' }),
        makeFee({ id: 'f-oct', month: 'October', year: '2026', paid: 3000, balance: 0, status: 'paid' }),
      ],
      referenceDate: new Date(2026, 10, 1), // November 2026
    });

    expect(res.targetMonth).toBe('November');
    expect(res.targetYear).toBe('2026');
    expect(res.tuitionFee).toBe(3000);
    expect(res.annualCharges).toBe(0);
    expect(res.otherCharges).toBe(0);
    expect(res.arrearsAmount).toBe(0);
    expect(res.totalBeforeFine).toBe(3000);
    expect(res.totalAfterFine).toBe(3300);
    expect(res.balanceDue).toBe(3000);
  });

  it('auto-skips annual charges when already billed for the same year (by feeType, embedded field, or description)', () => {
    const stu = makeStudent({ annualCharges: 2000 });
    const cls = makeClass();

    const byType = [
      makeFee({ id: 'ann-1', feeType: 'annual', month: 'March', year: '2026', totalFee: 2000, paid: 2000, balance: 0, status: 'paid' }),
    ];
    expect(hasAnnualChargeBilledForYear(byType, '2026')).toBe(true);
    expect(hasAnnualChargeBilledForYear(byType, '2027')).toBe(false);

    const byDesc = [
      makeFee({ id: 'ann-2', feeType: 'other', month: 'April', year: '2026', description: 'Annual Session Charges — collected at admission' }),
    ];
    expect(hasAnnualChargeBilledForYear(byDesc, 2026)).toBe(true);

    const negatedDesc = [
      makeFee({ id: 'mon-1', feeType: 'monthly', month: 'May', year: '2026', description: 'Monthly tuition (without annual charges)' }),
    ];
    expect(hasAnnualChargeBilledForYear(negatedDesc, '2026')).toBe(false);

    const softDeleted = [
      makeFee({ id: 'ann-del', feeType: 'annual', month: 'March', year: '2026', isDeleted: true }),
    ];
    expect(hasAnnualChargeBilledForYear(softDeleted, '2026')).toBe(false);

    const breakdownSkipped = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: byType,
      referenceDate: new Date(2026, 10, 1),
      includeAnnualCharges: true,
    });
    expect(breakdownSkipped.annualCharges).toBe(0);
    expect(breakdownSkipped.annualSkippedReason).toBe('Already billed for 2026');

    const breakdownNextYear = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: byType,
      referenceDate: new Date(2027, 2, 1), // March 2027
      includeAnnualCharges: true,
    });
    expect(breakdownNextYear.annualCharges).toBe(2000);
    expect(breakdownNextYear.annualSkippedReason).toBeUndefined();
  });

  it('bills other charges only when opted in and auto-skips if already billed for that month+year', () => {
    const stu = makeStudent({ otherCharges: 500 });
    const cls = makeClass();
    const fees = [
      makeFee({ id: 'f-sep', month: 'September', year: '2026', paid: 3000, balance: 0, status: 'paid' }),
      makeFee({ id: 'f-oct', month: 'October', year: '2026', paid: 3000, balance: 0, status: 'paid' }),
      makeFee({ id: 'oth-oct', feeType: 'other', month: 'October', year: '2026', totalFee: 500, paid: 0, balance: 500 }),
      makeFee({ id: 'oth-nov-del', feeType: 'other', month: 'November', year: '2026', totalFee: 500, isDeleted: true }),
    ];

    expect(hasOtherChargeBilledForCycle(fees, 'October', '2026')).toBe(true);
    expect(hasOtherChargeBilledForCycle(fees, 'November', '2026')).toBe(false);

    const resNov = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: fees,
      referenceDate: new Date(2026, 10, 1), // November 2026
      includeOtherCharges: true,
    });
    expect(resNov.otherCharges).toBe(500);
    expect(resNov.otherSkippedReason).toBeUndefined();

    const resOct = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: fees,
      referenceDate: new Date(2026, 9, 1), // October 2026
      includeOtherCharges: true,
    });
    expect(resOct.otherCharges).toBe(0);
    expect(resOct.otherSkippedReason).toBe('Already billed for October 2026');
  });

  it('respects explicit per-student 0 annual/other override instead of falling back to class defaults', () => {
    const stu = makeStudent({ annualCharges: 0, otherCharges: 0 });
    const cls = makeClass({ defaultAnnualCharges: 2500, defaultOtherCharges: 800 });

    const res = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: [],
      referenceDate: new Date(2026, 8, 1),
      includeAnnualCharges: true,
      includeOtherCharges: true,
    });

    expect(res.annualCharges).toBe(0);
    expect(res.otherCharges).toBe(0);
  });

  it('applies discount/concession exactly once, never negative, and never double-discounts existing invoices', () => {
    const siblingStu = makeStudent({ monthlyFee: 3000, discountType: 'Sibling 20%' });
    const cls = makeClass();

    // Unbilled cycle
    const unbilled = computeChallanChargeBreakdown({
      student: siblingStu,
      cls,
      studentFees: [],
      referenceDate: new Date(2026, 8, 1), // September 2026 (admission month)
    });
    expect(unbilled.tuitionFee).toBe(3000);
    expect(unbilled.discountAmount).toBe(600);
    expect(unbilled.netTuitionFee).toBe(2400);
    expect(unbilled.totalBeforeFine).toBe(2400);
    expect(unbilled.balanceDue).toBe(2400);

    // Existing already-discounted invoice — must NOT apply 20% again!
    const existing = makeFee({
      id: 'f-sep-disc',
      month: 'September',
      year: '2026',
      baseFee: 3000,
      concessionType: 'Sibling 20%',
      concessionAmount: 600,
      totalFee: 2400,
      paid: 0,
      balance: 2400,
    });
    const billed = computeChallanChargeBreakdown({
      student: siblingStu,
      cls,
      studentFees: [existing],
      referenceDate: new Date(2026, 8, 1),
    });
    expect(billed.tuitionFee).toBe(3000);
    expect(billed.discountAmount).toBe(600);
    expect(billed.netTuitionFee).toBe(2400);
    expect(billed.totalBeforeFine).toBe(2400);

    // Poor Free (100% discount) -> 0 tuition and no phantom unbilled arrears
    const freeStu = makeStudent({ monthlyFee: 3000, discountType: 'Poor Free' });
    const freeRes = computeChallanChargeBreakdown({
      student: freeStu,
      cls,
      studentFees: [],
      referenceDate: new Date(2026, 11, 1),
    });
    expect(freeRes.netTuitionFee).toBe(0);
    expect(freeRes.arrearsAmount).toBe(0);
    expect(freeRes.totalBeforeFine).toBe(0);

    // Corrupted concession larger than baseFee floors at 0
    const badFee = makeFee({ baseFee: 500, concessionAmount: 9999, totalFee: 0, paid: 0, balance: 0 });
    const badRes = computeChallanChargeBreakdown({
      student: makeStudent(),
      cls,
      singleFee: badFee,
    });
    expect(badRes.discountAmount).toBe(500);
    expect(badRes.netTuitionFee).toBe(0);
    expect(badRes.balanceDue).toBe(0);
  });

  it('never counts the current billing month in arrears, skips Advance records, and deduplicates duplicate monthly rows', () => {
    const fees: FeeRecord[] = [
      // Duplicate October 2026 records (accidental retry): one paid 1500, one unpaid 0
      makeFee({ id: 'oct-dup-unpaid', month: 'October', year: '2026', totalFee: 3000, paid: 0, balance: 3000, status: 'pending' }),
      makeFee({
        id: 'oct-dup-paid',
        month: 'October',
        year: '2026',
        totalFee: 3000,
        paid: 1500,
        balance: 1500,
        status: 'partial',
        payments: [{ id: 'p1', amount: 1500, date: '2026-10-05', method: 'cash', receiptNo: 'R1', receivedBy: 'Acc' }],
      }),
      // September 2026 paid in full
      makeFee({ id: 'sep-paid', month: 'September', year: '2026', totalFee: 3000, paid: 3000, balance: 0, status: 'paid' }),
      // Advance wallet credit containing month name "November" — must NOT mask or inflate November!
      makeFee({
        id: 'adv-nov',
        feeType: 'monthly',
        month: 'Advance (November)',
        year: '2026',
        voucherNo: 'BLS-ADV-001',
        totalFee: 1000,
        paid: 1000,
        balance: 0,
        status: 'paid',
      }),
      // Current target month (November 2026) — MUST NOT appear in arrears!
      makeFee({ id: 'nov-cur', month: 'November', year: '2026', totalFee: 3000, paid: 0, balance: 3000, status: 'pending' }),
    ];

    expect(pickAuthoritativeFeeRecord([fees[0], fees[1]])?.id).toBe('oct-dup-paid');

    const arrears = calculateMultiMonthArrears(
      '2026-09-01',
      3000,
      fees,
      new Date(2026, 10, 1) // November 2026
    );
    // Only October remaining balance (1500). Not 3000+1500, not November (3000).
    expect(arrears.unpaidMonths).toEqual(['October 2026']);
    expect(arrears.arrearsAmount).toBe(1500);
    expect(arrears.billedPendingBalance).toBe(1500);

    // Full breakdown for December 2026 must still treat November 2026 as unmasked arrears (3000) + Oct (1500) = 4500
    const decRes = computeChallanChargeBreakdown({
      student: makeStudent({ admissionDate: '2026-09-01', monthlyFee: 3000 }),
      cls: makeClass(),
      studentFees: fees,
      referenceDate: new Date(2026, 11, 1), // December 2026
    });
    expect(decRes.arrearsAmount).toBe(4500);
    expect(decRes.totalBeforeFine).toBe(7500); // 3000 Dec + 4500 arrears (never doubled!)
  });

  it('in singleFee mode never re-adds student annual/other charges or doubles lateFine', () => {
    const stu = makeStudent({ annualCharges: 5000, otherCharges: 1200, discountType: 'Sibling 20%' });
    const cls = makeClass({ defaultLateFine: 300 });

    const singleWithBakedFine = makeFee({
      id: 'single-1',
      feeType: 'monthly',
      month: 'October',
      year: '2026',
      baseFee: 3000,
      concessionType: 'Sibling 20%',
      concessionAmount: 600,
      lateFine: 300,
      totalFee: 2700, // 2400 net + 300 fine already included!
      paid: 0,
      balance: 2700,
      status: 'pending',
    });

    const res = computeChallanChargeBreakdown({
      student: stu,
      cls,
      singleFee: singleWithBakedFine,
      includeAnnualCharges: true,
      includeOtherCharges: true,
      defaultLateFine: 300,
    });

    expect(res.tuitionFee).toBe(3000);
    expect(res.discountAmount).toBe(600);
    expect(res.netTuitionFee).toBe(2400);
    expect(res.annualCharges).toBe(0);
    expect(res.otherCharges).toBe(0);
    expect(res.arrearsAmount).toBe(0);
    expect(res.lateFine).toBe(300); // NOT 600!
    expect(res.totalBeforeFine).toBe(2400);
    expect(res.totalAfterFine).toBe(2700); // NOT 3000!
    expect(res.balanceDue).toBe(2700);
    expect(res.annualSkippedReason).toBeTruthy();
    expect(res.otherSkippedReason).toBeTruthy();
  });

  it('reconciles receivedAmount with payments[] sum when fee.paid is stale', () => {
    const staleFee = makeFee({
      id: 'stale-paid',
      totalFee: 3000,
      paid: 1000, // stale
      balance: 2000,
      payments: [
        { id: 'p1', amount: 1000, date: '2026-10-02', method: 'cash', receiptNo: 'R1', receivedBy: 'Acc' },
        { id: 'p2', amount: 1200, date: '2026-10-06', method: 'bank', receiptNo: 'R2', receivedBy: 'Acc' },
      ],
    });

    expect(resolveReceivedAmount(staleFee)).toBe(2200);

    const res = computeChallanChargeBreakdown({
      student: makeStudent(),
      cls: makeClass(),
      singleFee: staleFee,
    });
    expect(res.receivedAmount).toBe(2200);
    expect(res.balanceDue).toBe(800);
  });

  it('handles selecting a past billing month without counting that month twice inside arrears', () => {
    const stu = makeStudent({ admissionDate: '2026-08-01', monthlyFee: 2500 });
    const cls = makeClass();
    const fees = [
      makeFee({ id: 'aug', month: 'August', year: '2026', totalFee: 2500, paid: 2500, balance: 0, status: 'paid' }),
      makeFee({ id: 'sep', month: 'September', year: '2026', totalFee: 2500, paid: 0, balance: 2500, status: 'pending' }),
      makeFee({ id: 'oct', month: 'October', year: '2026', totalFee: 2500, paid: 0, balance: 2500, status: 'pending' }),
    ];

    const sepBreakdown = computeChallanChargeBreakdown({
      student: stu,
      cls,
      studentFees: fees,
      referenceDate: new Date(2026, 8, 1), // September 2026
    });
    // August was paid, so arrears before Sep is 0, and Sep itself is 2500 (never 5000 or 7500!)
    expect(sepBreakdown.arrearsAmount).toBe(0);
    expect(sepBreakdown.totalBeforeFine).toBe(2500);
    expect(sepBreakdown.balanceDue).toBe(2500);
  });
});
