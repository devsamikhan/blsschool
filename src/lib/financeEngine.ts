/**
 * financeEngine.ts
 * ============================================================
 * UNIFIED FINANCIAL & ACCOUNTING ENGINE
 * Ported & verified from BLS Cash Record (Kotlin DomainConstants + AppRepository)
 * into deterministic TypeScript for Tauri v2 Desktop & Web.
 * ============================================================
 */

import {
  DailyClosing,
  DiscountPolicyType,
  Expense,
  FeeRecord,
  User,
} from '@/types';

export const DISCOUNT_POLICIES: DiscountPolicyType[] = [
  'None',
  'Sibling 20%',
  'Sibling 40%',
  'Orphan 50%',
  'Teacher son 50%',
  'Poor Free',
  'Owner Discount 100%',
  'Special Discount 10%',
];

export const CONTRA_CATEGORIES = [
  'bank_deposit',
  'cash_withdrawal',
  'Bank Deposit',
  'Cash Deposit',
  'Bank Withdrawal',
  'Cash From Bank',
];

export const EXPENSE_CATEGORIES: { value: Expense['category']; label: string }[] = [
  { value: 'salary', label: 'Staff Salary' },
  { value: 'teachers_pay', label: 'Teachers Pay' },
  { value: 'building_rent', label: 'Building Rent' },
  { value: 'electricity', label: 'Electricity / Utility Bills' },
  { value: 'water', label: 'Water & Sanitation' },
  { value: 'maintenance', label: 'Repair & Maintenance' },
  { value: 'supplies', label: 'Stationery & Exam Papers' },
  { value: 'entertainment', label: 'Entertainment Expenses' },
  { value: 'transport', label: 'Transport & Fuel' },
  { value: 'events', label: 'School Events' },
  { value: 'other', label: 'Other Expense' },
];

export function isContraTransfer(category?: string): boolean {
  if (!category) return false;
  return CONTRA_CATEGORIES.some((c) => c.toLowerCase() === category.trim().toLowerCase());
}

/**
 * Pure business logic calculation for applying concession discount to standard monthly fee.
 */
export function calculateDiscountedFee(baseMonthlyFee: number, discountType?: string): number {
  const fee = Math.max(0, Number(baseMonthlyFee) || 0);
  switch ((discountType || 'None').trim()) {
    case 'Sibling 20%':
      return Math.round(fee * 0.8);
    case 'Sibling 40%':
      return Math.round(fee * 0.6);
    case 'Orphan 50%':
    case 'Teacher son 50%':
      return Math.round(fee * 0.5);
    case 'Poor Free':
    case 'Owner Discount 100%':
      return 0;
    case 'Special Discount 10%':
      return Math.round(fee * 0.9);
    default:
      return fee;
  }
}

/**
 * Converts a numeric Rupee amount to English legal words for official fee challans & SLCs.
 */
export function convertNumberToWords(amount: number): string {
  const n = Math.floor(Math.max(0, Number(amount) || 0));
  if (n <= 0) return 'Zero Rupees Only';

  const units = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const convertLessThanThousand = (num: number): string => {
    let current = num;
    let result = '';
    if (current >= 100) {
      result += `${units[Math.floor(current / 100)]} Hundred `;
      current %= 100;
    }
    if (current > 0 && current <= 19) {
      result += `${units[current]} `;
    } else if (current >= 20) {
      result += `${tens[Math.floor(current / 10)]} `;
      if (current % 10 > 0) {
        result += `${units[current % 10]} `;
      }
    }
    return result.trim();
  };

  let num = n;
  let words = '';

  if (num >= 10000000) {
    const crore = Math.floor(num / 10000000);
    words += `${convertLessThanThousand(crore)} Crore `;
    num %= 10000000;
  }
  if (num >= 100000) {
    const lac = Math.floor(num / 100000);
    words += `${convertLessThanThousand(lac)} Lac `;
    num %= 100000;
  }
  if (num >= 1000) {
    const thousand = Math.floor(num / 1000);
    words += `${convertLessThanThousand(thousand)} Thousand `;
    num %= 1000;
  }
  if (num > 0) {
    words += convertLessThanThousand(num);
  }

  return `${words.trim()} Rupees Only`;
}

/**
 * Extracts embedded late fee fine amount from payment description (e.g. "Late Fine: Rs. 300").
 */
export function extractLateFineFromDescription(description?: string): number {
  if (!description) return 0;
  const match = description.match(/Late Fine:\s*Rs\.?\s*(\d+)/i);
  return match && match[1] ? Number(match[1]) || 0 : 0;
}

export function extractPairVoucher(description?: string): string {
  if (!description) return '';
  const match = description.match(/\[Pair:\s*([^\]]+)\]/i);
  return match && match[1] ? match[1].trim() : '';
}

/**
 * Calculates previous unpaid months' arrears (up to 12 months) for a student.
 * Handles paid, partial, pending, and unbilled historical months cleanly without double-counting.
 */
export function calculateMultiMonthArrears(
  admissionDateIso: string | undefined,
  discountedMonthlyFee: number,
  studentFeeRecords: FeeRecord[],
  referenceDate: Date = new Date()
): {
  arrearsAmount: number;
  unpaidMonths: string[];
  unbilledArrearsAmount: number;
  unbilledMonths: string[];
  billedPendingBalance: number;
} {
  if (discountedMonthlyFee <= 0 && studentFeeRecords.length === 0) {
    return {
      arrearsAmount: 0,
      unpaidMonths: [],
      unbilledArrearsAmount: 0,
      unbilledMonths: [],
      billedPendingBalance: 0,
    };
  }

  const admDate = admissionDateIso
    ? new Date(admissionDateIso)
    : new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1);
  const admMonthStart = new Date(admDate.getFullYear(), admDate.getMonth(), 1);
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  const activeRecords = studentFeeRecords.filter((f) => !f.isDeleted);
  const unpaidMonths: string[] = [];
  const unbilledMonths: string[] = [];
  let arrearsAmount = 0;
  let unbilledArrearsAmount = 0;
  let billedPendingBalance = 0;

  for (let i = 1; i <= 12; i++) {
    const d = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - i, 1);
    if (d < admMonthStart) break;
    const monthName = monthNames[d.getMonth()];
    const yearStr = String(d.getFullYear());
    const label = `${monthName} ${yearStr}`;

    const monthInvoices = activeRecords.filter(
      (f) =>
        (f.month || '').trim().toLowerCase().includes(monthName.toLowerCase()) &&
        String(f.year || '').trim() === yearStr &&
        (f.feeType === 'monthly' || !f.feeType)
    );

    if (monthInvoices.length > 0) {
      const remainingForMonth = monthInvoices.reduce(
        (sum, inv) => sum + Math.max(0, (Number(inv.totalFee) || 0) - (Number(inv.paid) || 0)),
        0
      );
      if (remainingForMonth > 0) {
        unpaidMonths.push(label);
        arrearsAmount += remainingForMonth;
        billedPendingBalance += remainingForMonth;
      }
    } else if (discountedMonthlyFee > 0) {
      unpaidMonths.push(label);
      unbilledMonths.push(label);
      arrearsAmount += discountedMonthlyFee;
      unbilledArrearsAmount += discountedMonthlyFee;
    }
  }

  return {
    arrearsAmount,
    unpaidMonths,
    unbilledArrearsAmount,
    unbilledMonths,
    billedPendingBalance,
  };
}

/**
 * Computes advance wallet credit balance from overpaid receipts or explicit advance deposits.
 */
export function calculateStudentAdvanceWallet(studentFeeRecords: FeeRecord[]): {
  advanceBalance: number;
  advanceRecords: FeeRecord[];
} {
  const active = studentFeeRecords.filter((f) => !f.isDeleted);
  let advanceBalance = 0;
  const advanceRecords: FeeRecord[] = [];

  for (const fee of active) {
    const descLower = (fee.description || '').toLowerCase();
    const isMarkedApplied = descLower.includes('[applied');
    const excessOverTotal = isMarkedApplied
      ? 0
      : Math.max(0, (Number(fee.paid) || 0) - (Number(fee.totalFee) || 0));
    const isExplicitAdvanceDeposit =
      descLower.includes('advance') &&
      !isMarkedApplied &&
      fee.status === 'paid' &&
      (Number(fee.totalFee) || 0) === (Number(fee.paid) || 0) &&
      (fee.month || '').toLowerCase().includes('advance');

    if (excessOverTotal > 0) {
      advanceBalance += excessOverTotal;
      advanceRecords.push(fee);
    } else if (isExplicitAdvanceDeposit) {
      advanceBalance += Number(fee.paid) || 0;
      advanceRecords.push(fee);
    }
  }

  return { advanceBalance, advanceRecords };
}

/**
 * Suggests default late fee fine after configured cutoff day of month (default: 08th -> Rs. 300).
 * When a valid future dueDateStr is present, does not apply fine prematurely.
 */
export function computeLateFineSuggestion(
  dueDateStr?: string,
  dueDayOfMonth: number = 8,
  defaultLateFine: number = 300,
  referenceDate: Date = new Date()
): { isPastDue: boolean; suggestedFine: number } {
  const dayOfMonth = referenceDate.getDate();
  if (dueDateStr) {
    const parsedDue = new Date(dueDateStr);
    if (!Number.isNaN(parsedDue.getTime())) {
      const dueMidnight = new Date(parsedDue.getFullYear(), parsedDue.getMonth(), parsedDue.getDate(), 23, 59, 59);
      if (referenceDate.getTime() > dueMidnight.getTime()) {
        return { isPastDue: true, suggestedFine: defaultLateFine };
      }
      return { isPastDue: false, suggestedFine: 0 };
    }
  }
  if (dayOfMonth > dueDayOfMonth) {
    return { isPastDue: true, suggestedFine: defaultLateFine };
  }
  return { isPastDue: false, suggestedFine: 0 };
}

/**
 * Computes consistent invoice totals from immutable baseFee + discountPolicy + additive lateFine
 * so partial payments never double-add lateFine.
 */
export function recalculateFeeWithDiscountAndFine(params: {
  baseFee: number;
  discountType?: string;
  paid: number;
  lateFine: number;
}): {
  baseFee: number;
  discountedBase: number;
  concessionAmount: number;
  totalFee: number;
  balance: number;
  status: FeeRecord['status'];
} {
  const safeBase = Math.max(0, Number(params.baseFee) || 0);
  const discountedBase = calculateDiscountedFee(safeBase, params.discountType);
  const concessionAmount = Math.max(0, safeBase - discountedBase);
  const safeFine = Math.max(0, Number(params.lateFine) || 0);
  const totalFee = discountedBase + safeFine;
  const safePaid = Math.max(0, Number(params.paid) || 0);
  const balance = Math.max(0, totalFee - safePaid);
  const status: FeeRecord['status'] =
    balance === 0 ? 'paid' : safePaid > 0 ? 'partial' : 'pending';

  return {
    baseFee: safeBase,
    discountedBase,
    concessionAmount,
    totalFee,
    balance,
    status,
  };
}

/**
 * Formats ISO YYYY-MM-DD due date anchored to configured cutoff day (default 08th).
 */
export function getDueDateForMonth(
  monthName: string,
  yearStr: string,
  dueDayOfMonth: number = 8
): string {
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const mIdx = monthNames.findIndex((m) => m.toLowerCase() === monthName.trim().toLowerCase());
  const yearNum = parseInt(yearStr, 10) || new Date().getFullYear();
  const safeIdx = mIdx >= 0 ? mIdx : new Date().getMonth();
  const paddedMonth = String(safeIdx + 1).padStart(2, '0');
  const paddedDay = String(Math.min(28, Math.max(1, dueDayOfMonth))).padStart(2, '0');
  return `${yearNum}-${paddedMonth}-${paddedDay}`;
}

export interface DualWalletStats {
  totalCashIncome: number;
  totalBankIncome: number;
  totalCashExpense: number;
  totalBankExpense: number;
  cashBalance: number;
  bankBalance: number;
  totalIncome: number;
  totalExpense: number;
  netBalance: number;
}

/**
 * Dual-Wallet Cash vs. Bank Accounting Aggregator.
 * Uses payment method / paymentMode split across active (non-deleted) fees and expenses.
 * Contra transfers adjust Cash <-> Bank wallets cleanly without inflating real income/expense KPIs when paired.
 */
export function computeDualWalletStats(fees: FeeRecord[], expenses: Expense[]): DualWalletStats {
  let totalCashIncome = 0;
  let totalBankIncome = 0;
  let totalCashExpense = 0;
  let totalBankExpense = 0;
  let pureExpenseCash = 0;
  let pureExpenseBank = 0;
  let contraCashIn = 0;
  let contraBankIn = 0;

  for (const fee of fees) {
    if (fee.isDeleted) continue;
    if (fee.payments && fee.payments.length > 0) {
      for (const p of fee.payments) {
        if (p.method === 'advance') continue;
        const amt = Number(p.amount) || 0;
        if (p.method === 'cash') totalCashIncome += amt;
        else totalBankIncome += amt;
      }
    } else if ((Number(fee.paid) || 0) > 0) {
      const amt = Number(fee.paid) || 0;
      if (fee.paymentMode === 'bank') totalBankIncome += amt;
      else totalCashIncome += amt;
    }
  }

  for (const exp of expenses) {
    if (exp.isDeleted) continue;
    const amt = Number(exp.amount) || 0;
    const isContra = exp.isContra || isContraTransfer(exp.category);
    if (isContra) {
      // Cash Deposit to Bank: Cash goes out, Bank goes in
      if (exp.contraDirection === 'cash_to_bank' || exp.category === 'bank_deposit') {
        totalCashExpense += amt;
        contraBankIn += amt;
      } else {
        // Bank Withdrawal to Cash: Bank goes out, Cash goes in
        totalBankExpense += amt;
        contraCashIn += amt;
      }
    } else {
      if (exp.paymentMethod === 'cash') {
        totalCashExpense += amt;
        pureExpenseCash += amt;
      } else {
        totalBankExpense += amt;
        pureExpenseBank += amt;
      }
    }
  }

  const cashBalance = totalCashIncome + contraCashIn - totalCashExpense;
  const bankBalance = totalBankIncome + contraBankIn - totalBankExpense;
  const totalIncome = totalCashIncome + totalBankIncome;
  const totalExpense = pureExpenseCash + pureExpenseBank;
  const netBalance = cashBalance + bankBalance;

  return {
    totalCashIncome,
    totalBankIncome,
    totalCashExpense,
    totalBankExpense,
    cashBalance,
    bankBalance,
    totalIncome,
    totalExpense,
    netBalance,
  };
}

/**
 * Computes opening, day inflows/outflows, and closing balances for a given YYYY-MM-DD date.
 */
export function calculateDailyClosingState(
  dateString: string,
  fees: FeeRecord[],
  expenses: Expense[],
  existingClosing?: DailyClosing | null
): DailyClosing {
  const targetDayStart = new Date(`${dateString}T00:00:00`).getTime();
  const targetDayEnd = new Date(`${dateString}T23:59:59.999`).getTime();

  let prevInCash = 0;
  let prevInBank = 0;
  let prevOutCash = 0;
  let prevOutBank = 0;

  let dayInCash = 0;
  let dayInBank = 0;
  let dayOutCash = 0;
  let dayOutBank = 0;

  for (const fee of fees) {
    if (fee.isDeleted) continue;
    const payments = fee.payments && fee.payments.length > 0
      ? fee.payments
      : (Number(fee.paid) || 0) > 0
      ? [{ id: fee.id, amount: fee.paid, date: fee.createdAt, method: fee.paymentMode || 'cash', receiptNo: fee.voucherNo || fee.id, receivedBy: fee.recordedBy || 'Accountant' }]
      : [];

    for (const p of payments) {
      const ts = new Date(p.date).getTime();
      if (isNaN(ts)) continue;
      const amt = Number(p.amount) || 0;
      const isCash = p.method === 'cash';
      if (ts < targetDayStart) {
        if (isCash) prevInCash += amt;
        else prevInBank += amt;
      } else if (ts >= targetDayStart && ts <= targetDayEnd) {
        if (isCash) dayInCash += amt;
        else dayInBank += amt;
      }
    }
  }

  for (const exp of expenses) {
    if (exp.isDeleted) continue;
    const ts = new Date(exp.date.includes('T') ? exp.date : `${exp.date}T12:00:00`).getTime();
    if (isNaN(ts)) continue;
    const amt = Number(exp.amount) || 0;
    const isContra = exp.isContra || isContraTransfer(exp.category);

    if (isContra) {
      const cashToBank = exp.contraDirection === 'cash_to_bank' || exp.category === 'bank_deposit';
      if (ts < targetDayStart) {
        if (cashToBank) {
          prevOutCash += amt;
          prevInBank += amt;
        } else {
          prevOutBank += amt;
          prevInCash += amt;
        }
      } else if (ts >= targetDayStart && ts <= targetDayEnd) {
        if (cashToBank) {
          dayOutCash += amt;
          dayInBank += amt;
        } else {
          dayOutBank += amt;
          dayInCash += amt;
        }
      }
    } else {
      const isCash = exp.paymentMethod === 'cash';
      if (ts < targetDayStart) {
        if (isCash) prevOutCash += amt;
        else prevOutBank += amt;
      } else if (ts >= targetDayStart && ts <= targetDayEnd) {
        if (isCash) dayOutCash += amt;
        else dayOutBank += amt;
      }
    }
  }

  const openingCash = prevInCash - prevOutCash;
  const openingBank = prevInBank - prevOutBank;
  const closingCash = openingCash + dayInCash - dayOutCash;
  const closingBank = openingBank + dayInBank - dayOutBank;

  return {
    id: existingClosing?.id || `closing-${dateString}`,
    dateString,
    openingCash,
    openingBank,
    totalIncomeCash: dayInCash,
    totalIncomeBank: dayInBank,
    totalExpenseCash: dayOutCash,
    totalExpenseBank: dayOutBank,
    closingCash,
    closingBank,
    isClosed: existingClosing?.isClosed || false,
    closedBy: existingClosing?.closedBy || '',
    closedAt: existingClosing?.closedAt || '',
  };
}

export function generateAtomicVoucherNo(
  prefix: 'BLS-REC' | 'BLS-EXP' | 'BLS-TRN' | 'BLS-SAL' | 'BLS-ADV' | 'BLS-FAM' | 'BLS-EXIT',
  existingCount: number
): string {
  const year = new Date().getFullYear();
  const seq = String(existingCount + 1).padStart(4, '0');
  const rand = Math.floor(10 + Math.random() * 89);
  return `${prefix}-${year}-${seq}-${rand}`;
}

/**
 * Group active students by family (fatherCnic or phone) for Family Fee Collection.
 */
export function groupStudentsByFamily(students: User[]): { familyKey: string; guardianName: string; phone: string; fatherCnic: string; members: User[] }[] {
  const map = new Map<string, { guardianName: string; phone: string; fatherCnic: string; members: User[] }>();

  for (const s of students) {
    if (s.role !== 'student' || s.status !== 'active') continue;
    const cnicKey = (s.fatherCnic || '').replace(/\D/g, '');
    const phoneKey = (s.phone || '').replace(/\D/g, '');
    const key = cnicKey.length >= 6 ? `cnic:${cnicKey}` : phoneKey.length >= 7 ? `phone:${phoneKey}` : `single:${s.id}`;

    if (!map.has(key)) {
      map.set(key, {
        guardianName: s.fatherName || `${s.name}'s Guardian`,
        phone: s.phone || '',
        fatherCnic: s.fatherCnic || '',
        members: [],
      });
    }
    map.get(key)!.members.push(s);
  }

  return Array.from(map.entries()).map(([familyKey, info]) => ({
    familyKey,
    ...info,
  }));
}

export function buildWhatsAppReminderUrl(
  phone: string,
  studentName: string,
  fatherName: string | undefined,
  amountDue: number,
  monthLabel: string
): string {
  const digits = phone.replace(/\D/g, '');
  const normalized = digits.startsWith('0') ? `92${digits.slice(1)}` : digits.startsWith('92') ? digits : `92${digits}`;
  const greeting = fatherName ? `Assalam-o-Alaikum ${fatherName}` : 'Assalam-o-Alaikum Respected Parent';
  const msg = `${greeting},\n\nThis is a polite reminder from BLS School regarding ${studentName}'s pending tuition fee of Rs. ${amountDue.toLocaleString()} for ${monthLabel}.\nKindly clear the dues at the school accounts office at your earliest convenience.\n\nJazakAllah Khair,\nBLS Accounts Office`;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(msg)}`;
}
