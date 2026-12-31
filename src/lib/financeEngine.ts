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
  Payment,
  User,
} from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import { buildWhatsAppUrls } from '@/lib/whatsapp';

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

/**
 * Maximum single fee collection/charge amount accepted (PKR 10,000,000).
 * Prevents accidental typo entries (e.g. phone number pasted into amount box).
 */
export const MAX_FEE_AMOUNT = 10_000_000;

/**
 * Validates a fee amount against non-finite, negative, zero (optional), and MAX_FEE_AMOUNT bounds.
 */
export function validateFeeAmount(
  val: unknown,
  options: { allowZero?: boolean; label?: string; max?: number } = {}
): { valid: boolean; value: number; error?: string } {
  const { allowZero = false, label = 'Amount', max = MAX_FEE_AMOUNT } = options;
  if (val === '' || val === null || val === undefined) {
    return {
      valid: allowZero,
      value: 0,
      error: allowZero ? undefined : `${label} is required.`,
    };
  }
  const n = typeof val === 'number' ? val : Number(String(val).replace(/,/g, '').trim());
  if (!Number.isFinite(n)) {
    return { valid: false, value: 0, error: `${label} must be a valid finite number.` };
  }
  if (n < 0) {
    return { valid: false, value: 0, error: `${label} cannot be negative.` };
  }
  if (!allowZero && n <= 0) {
    return { valid: false, value: 0, error: `Please enter a valid positive ${label.toLowerCase()}.` };
  }
  if (n > max) {
    return {
      valid: false,
      value: 0,
      error: `${label} cannot exceed Rs ${max.toLocaleString()} PKR.`,
    };
  }
  return { valid: true, value: roundMoney(n) };
}

/**
 * Sanitizes a monetary input: rejects NaN, Infinity, and negative values, and bounds to [0, max].
 */
export function sanitizeMoney(val: unknown, max: number = 1e12): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  const safeMax = Number.isFinite(max) && max >= 0 ? max : 1e12;
  return Math.min(n, safeMax);
}

/**
 * Rounds a monetary value to 2 decimal places (paisa precision) using EPSILON adjustment.
 */
export function roundMoney(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const rounded = Math.round((val + Number.EPSILON) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Canonical Pakistani Rupee formatter (e.g. "Rs 1,250" or "-Rs 500").
 * Safe against NaN, Infinity, null, undefined, and non-numeric strings.
 */
export function formatRs(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return 'Rs 0';
  const raw = typeof amount === 'number' ? amount : Number(String(amount).replace(/,/g, '').trim());
  if (!Number.isFinite(raw)) return 'Rs 0';
  const isNegative = raw < 0;
  const absRounded = roundMoney(Math.abs(raw));
  const isWhole = Math.abs(absRounded - Math.round(absRounded)) < 0.005;
  const formatted = absRounded.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  });
  return isNegative ? `-Rs ${formatted}` : `Rs ${formatted}`;
}

/**
 * Checks whether an operational fee record (or specific payment row) has already
 * been posted to the ERP General Ledger under any canonical or legacy idempotency key.
 */
export function isPaymentPostedToGl(
  postedKeys: Set<string>,
  fee: FeeRecord,
  payment?: Payment
): boolean {
  if (!postedKeys || postedKeys.size === 0 || !fee?.id) return false;
  const feeId = fee.id;
  const feeVoucher = fee.voucherNo || feeId;

  if (payment) {
    const pId = payment.id;
    const pRec = payment.receiptNo;
    if (pId) {
      if (
        postedKeys.has(`op-fee-${pId}-${feeId}`) ||
        postedKeys.has(`op-fee-apply-adv-${pId}-${feeId}`)
      ) {
        return true;
      }
      const restorePrefix = `op-fee-restore-${pId}-${feeId}-`;
      for (const k of postedKeys) {
        if (k.startsWith(restorePrefix)) return true;
      }
    }
    if (pRec) {
      if (
        postedKeys.has(`op-fee-${pRec}-${feeId}`) ||
        postedKeys.has(`op-fam-${pRec}-${feeId}`) ||
        postedKeys.has(`op-fee-adv-${pRec}-${feeId}`) ||
        postedKeys.has(`op-fam-adv-${pRec}-${feeId}`) ||
        postedKeys.has(`op-fee-apply-adv-${pRec}-${feeId}`)
      ) {
        return true;
      }
    }
    // Check voucher-based legacy key safely (avoid false-positive on multi-payment fees with distinct receipt numbers)
    if (!pRec || pRec === feeVoucher || (fee.payments?.length ?? 0) <= 1) {
      if (
        postedKeys.has(`op-fee-${feeVoucher}-${feeId}`) ||
        postedKeys.has(`op-fam-${feeVoucher}-${feeId}`) ||
        postedKeys.has(`op-fee-adv-${feeVoucher}-${feeId}`) ||
        postedKeys.has(`op-fam-adv-${feeVoucher}-${feeId}`)
      ) {
        return true;
      }
    }
    return false;
  }

  if (
    postedKeys.has(`op-fee-${feeVoucher}-${feeId}`) ||
    postedKeys.has(`op-fam-${feeVoucher}-${feeId}`) ||
    postedKeys.has(`op-fee-adv-${feeVoucher}-${feeId}`) ||
    postedKeys.has(`op-fam-adv-${feeVoucher}-${feeId}`)
  ) {
    return true;
  }
  const restoreFeePrefix = `op-fee-restore-${feeId}-`;
  for (const k of postedKeys) {
    if (k.startsWith(restoreFeePrefix)) return true;
  }
  return false;
}

/**
 * Formats a Date into local calendar YYYY-MM-DD (never UTC toISOString().slice(0,10)),
 * preventing premature midnight/05:00 AM PKT date rollover bugs.
 */
export function todayLocalYmd(date: Date = new Date()): string {
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const y = safe.getFullYear();
  const m = String(safe.getMonth() + 1).padStart(2, '0');
  const d = String(safe.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Identifies synthetic Advance Wallet Credit holding records so they are not
 * double-counted in totalInvoiced / totalCollected fee recovery metrics.
 */
export function isAdvanceFeeRecord(fee: Partial<FeeRecord> | null | undefined): boolean {
  if (!fee) return false;
  const monthLower = (fee.month || '').trim().toLowerCase();
  const descLower = (fee.description || '').trim().toLowerCase();
  const voucherUpper = (fee.voucherNo || '').trim().toUpperCase();
  return (
    monthLower.includes('advance') ||
    voucherUpper.startsWith('BLS-ADV') ||
    descLower.includes('advance wallet credit')
  );
}

/**
 * Returns true strictly when a non-deleted, unpaid/partial fee record has positive
 * balance and its due date (local YYYY-MM-DD) is strictly earlier than refYmd.
 */
export function isFeeOverdue(
  fee: Partial<FeeRecord> | null | undefined,
  refYmd: string = todayLocalYmd()
): boolean {
  if (!fee || fee.isDeleted) return false;
  if (fee.status === 'paid') return false;
  if (sanitizeMoney(fee.balance) <= 0) return false;
  const dueYmd = (fee.dueDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueYmd)) return false;
  return dueYmd < refYmd;
}

/**
 * Parses a signed payment amount (supporting negative refund entries) while rejecting NaN/Infinity.
 */
export function parseSignedPaymentAmount(val: unknown, maxAbs: number = 1e12): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-maxAbs, Math.min(maxAbs, n));
}

/**
 * Returns actual cash/bank collected on a fee record, excluding internal 'advance' credit transfers.
 * Supports signed negative refund entries appended to preserve immutable historical receipts.
 */
export function getNonAdvancePaidAmount(fee: FeeRecord): number {
  if (!fee || fee.isDeleted) return 0;
  if (fee.payments && fee.payments.length > 0) {
    return roundMoney(
      Math.max(
        0,
        fee.payments.reduce(
          (sum, p) => (p.method === 'advance' ? sum : sum + parseSignedPaymentAmount(p.amount)),
          0
        )
      )
    );
  }
  return roundMoney(sanitizeMoney(fee.paid));
}

function parseLocalDate(dateStr?: string): Date | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]) - 1;
    const day = Number(ymd[3]);
    const d = new Date(year, month, day, 12, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isCashToBankContra(exp: Expense): boolean {
  if (exp.contraDirection === 'cash_to_bank') return true;
  if (exp.contraDirection === 'bank_to_cash') return false;
  const cat = (exp.category || '').trim().toLowerCase();
  return cat === 'bank_deposit' || cat === 'bank deposit' || cat === 'cash deposit';
}

export function isContraTransfer(category?: string): boolean {
  if (!category) return false;
  return CONTRA_CATEGORIES.some((c) => c.toLowerCase() === category.trim().toLowerCase());
}

/**
 * Pure business logic calculation for applying concession discount to standard monthly fee.
 */
export function calculateDiscountedFee(baseMonthlyFee: number, discountType?: string): number {
  const fee = sanitizeMoney(baseMonthlyFee);
  switch ((discountType || 'none').trim().toLowerCase()) {
    case 'sibling 20%':
      return Math.round(fee * 0.8);
    case 'sibling 40%':
      return Math.round(fee * 0.6);
    case 'orphan 50%':
    case 'teacher son 50%':
      return Math.round(fee * 0.5);
    case 'poor free':
    case 'owner discount 100%':
      return 0;
    case 'special discount 10%':
      return Math.round(fee * 0.9);
    default:
      return Math.round(fee);
  }
}

/**
 * Converts a numeric Rupee amount to English legal words for official fee challans & SLCs.
 */
export function convertNumberToWords(amount: number): string {
  const n = Math.floor(sanitizeMoney(amount, 9_999_999_999));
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

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Returns total amount received/credited against a specific fee record,
 * reconciling stored `paid` with the sum of `payments[]` so stale `paid`
 * fields never cause balance/received mismatches.
 * When `payments[]` contains immutable negative refund entries, computes the net signed sum (floored at 0).
 */
export function resolveReceivedAmount(fee: Partial<FeeRecord> | null | undefined): number {
  if (!fee || fee.isDeleted) return 0;
  const payments = Array.isArray(fee.payments) ? fee.payments : [];
  if (payments.length > 0) {
    // Payments ledger is the single source of truth whenever entries exist (handles refunds & prevents stale fee.paid drift).
    const paymentsSum = payments.reduce((sum, p) => sum + parseSignedPaymentAmount(p?.amount), 0);
    return roundMoney(Math.max(0, paymentsSum));
  }
  return roundMoney(sanitizeMoney(fee.paid));
}

export interface ReconciledFeeTotals {
  totalInvoiced: number;
  totalCollected: number;
  totalPending: number;
  totalAdvanceCredit: number;
  totalAdvanceSettled: number;
  totalCashAndBankCollected: number;
  variance: number;
  isReconciled: boolean;
}

/**
 * Single source of truth for school / class / student fee reconciliation.
 * Guarantees: totalInvoiced === totalCollected + totalPending (variance === 0),
 * while keeping Advance Wallet Credit cleanly tracked as a separate liability.
 */
export function reconcileFeeTotals(records: FeeRecord[]): ReconciledFeeTotals {
  const active = Array.isArray(records) ? records.filter((f) => !f.isDeleted) : [];
  const billable = active.filter((f) => !isAdvanceFeeRecord(f));
  const byStudent = new Map<string, FeeRecord[]>();

  let totalInvoiced = 0;
  let totalCollected = 0;
  let totalPending = 0;
  let totalAdvanceSettled = 0;
  let rawCashAndBankSigned = 0;

  for (const fee of active) {
    const list = byStudent.get(fee.studentId) || [];
    list.push(fee);
    byStudent.set(fee.studentId, list);

    // Derive actual cash & bank collected from non-'advance' payment ledger entries
    // across ALL active records (including active/applied advance deposits and negative refunds).
    const payments = Array.isArray(fee.payments) ? fee.payments : [];
    if (payments.length > 0) {
      for (const p of payments) {
        if (p?.method !== 'advance') {
          rawCashAndBankSigned = roundMoney(
            rawCashAndBankSigned + parseSignedPaymentAmount(p?.amount)
          );
        }
      }
    } else {
      rawCashAndBankSigned = roundMoney(rawCashAndBankSigned + sanitizeMoney(fee.paid));
    }
  }

  for (const fee of billable) {
    const invoiced = roundMoney(sanitizeMoney(fee.totalFee));
    const receivedRaw = resolveReceivedAmount(fee);
    // Cap applied collection to invoiced amount so Invoiced = Collected + Pending holds exactly;
    // any excess belongs in Advance Credit liability.
    const appliedToInvoice = roundMoney(Math.min(invoiced, receivedRaw));
    const pending = roundMoney(Math.max(0, invoiced - appliedToInvoice));

    totalInvoiced = roundMoney(totalInvoiced + invoiced);
    totalCollected = roundMoney(totalCollected + appliedToInvoice);
    totalPending = roundMoney(totalPending + pending);

    const payments = Array.isArray(fee.payments) ? fee.payments : [];
    for (const p of payments) {
      if (p.method === 'advance') {
        totalAdvanceSettled = roundMoney(totalAdvanceSettled + parseSignedPaymentAmount(p.amount));
      }
    }
  }

  let totalAdvanceCredit = 0;
  for (const stuFees of byStudent.values()) {
    totalAdvanceCredit = roundMoney(
      totalAdvanceCredit + calculateStudentAdvanceWallet(stuFees).advanceBalance
    );
  }

  const totalCashAndBankCollected = roundMoney(Math.max(0, rawCashAndBankSigned));
  const variance = roundMoney(totalInvoiced - (totalCollected + totalPending));

  return {
    totalInvoiced,
    totalCollected,
    totalPending,
    totalAdvanceCredit,
    totalAdvanceSettled: roundMoney(Math.max(0, totalAdvanceSettled)),
    totalCashAndBankCollected,
    variance,
    isReconciled: Math.abs(variance) < 0.01,
  };
}

/**
 * Returns chronological YYYYMM integer key for sorting months oldest-first.
 */
export function getMonthYearSortKey(month: string | undefined, year: string | number | undefined): number {
  const idx = MONTH_NAMES.findIndex(
    (m) => m.toLowerCase() === String(month || '').trim().toLowerCase()
  );
  const y = Number.parseInt(String(year ?? ''), 10);
  if (!Number.isFinite(y) || y < 1900 || idx < 0) return Number.MAX_SAFE_INTEGER;
  return y * 100 + (idx + 1);
}

/**
 * Returns the next calendar month & year (e.g., December 2026 -> January 2027).
 */
export function getNextCalendarMonth(
  month?: string,
  year?: string | number
): { month: string; year: string } {
  const now = new Date();
  const idx = MONTH_NAMES.findIndex(
    (m) => m.toLowerCase() === String(month || '').trim().toLowerCase()
  );
  const baseIdx = idx >= 0 ? idx : now.getMonth();
  const parsedY = Number.parseInt(String(year ?? ''), 10);
  const baseYear = Number.isFinite(parsedY) && parsedY >= 2000 ? parsedY : now.getFullYear();
  if (baseIdx === 11) {
    return { month: MONTH_NAMES[0], year: String(baseYear + 1) };
  }
  return { month: MONTH_NAMES[baseIdx + 1], year: String(baseYear) };
}

/**
 * Lists every unpaid/partial previous-month invoice for a student strictly oldest-first,
 * preserving each month's real historical stored fee, fine, paid, and remaining balance.
 */
export function getStudentPreviousDuesInvoices(
  studentFees: FeeRecord[],
  excludeFeeId?: string,
  referenceMonth?: string,
  referenceYear?: string | number
): Array<{
  fee: FeeRecord;
  historicalTotal: number;
  lateFine: number;
  paid: number;
  balance: number;
  sortKey: number;
}> {
  const active = Array.isArray(studentFees) ? studentFees : [];
  const excludedFee = excludeFeeId ? active.find((f) => f.id === excludeFeeId) : undefined;
  const effRefMonth = referenceMonth ?? excludedFee?.month;
  const effRefYear = referenceYear ?? excludedFee?.year;
  const refSortKey =
    effRefMonth && effRefYear ? getMonthYearSortKey(effRefMonth, effRefYear) : Number.MAX_SAFE_INTEGER;

  // Filter strictly to monthly tuition heads (exclude annual / admission / other / future / advance)
  const monthlyCandidates = active.filter((f) => {
    if (!f || f.isDeleted || isAdvanceFeeRecord(f) || f.id === excludeFeeId) return false;
    const head = (f.feeType || 'monthly').trim().toLowerCase();
    if (head !== 'monthly') return false;
    const sortKey = getMonthYearSortKey(f.month, f.year);
    if (refSortKey !== Number.MAX_SAFE_INTEGER && sortKey >= refSortKey) return false;
    return true;
  });

  // Deduplicate by normalized (month, year, feeType), keeping the most authoritative record
  const grouped = new Map<string, FeeRecord[]>();
  for (const fee of monthlyCandidates) {
    const key = `${String(fee.month || '').trim().toLowerCase()}::${String(fee.year || '').trim()}::${(fee.feeType || 'monthly').trim().toLowerCase()}`;
    const list = grouped.get(key);
    if (list) list.push(fee);
    else grouped.set(key, [fee]);
  }

  const deduped: FeeRecord[] = [];
  for (const group of grouped.values()) {
    const picked = pickAuthoritativeFeeRecord(group);
    if (picked) deduped.push(picked);
  }

  return deduped
    .map((fee) => {
      const historicalTotal = roundMoney(sanitizeMoney(fee.totalFee));
      const lateFine = roundMoney(sanitizeMoney(fee.lateFine));
      const paid = resolveReceivedAmount(fee);
      const balance = roundMoney(Math.max(0, historicalTotal - paid));
      return {
        fee,
        historicalTotal,
        lateFine,
        paid,
        balance,
        sortKey: getMonthYearSortKey(fee.month, fee.year),
      };
    })
    .filter((row) => row.balance > 0)
    .sort((a, b) => a.sortKey - b.sortKey || String(a.fee.dueDate || '').localeCompare(String(b.fee.dueDate || '')));
}

/**
 * Returns true if any active (non-deleted, non-advance) fee record for the
 * student in the given academic/calendar year already billed Annual Charges.
 */
export function hasAnnualChargeBilledForYear(
  studentFees: FeeRecord[],
  year: string | number
): boolean {
  const targetYear = String(year ?? '').trim();
  if (!targetYear || !Array.isArray(studentFees)) return false;

  const annualDescRegex = /\bannual\s+(?:session\s+)?(?:charges?|fees?|fund)\b/i;
  const negatedAnnualRegex = /\b(?:no|without|skipped|excluded)\s+annual\b/i;

  return studentFees.some((f) => {
    if (!f || f.isDeleted || isAdvanceFeeRecord(f)) return false;
    const fYear = String(f.year || '').trim();
    const recordYear =
      fYear ||
      (f.dueDate || '').trim().slice(0, 4) ||
      (f.createdAt || '').trim().slice(0, 4);
    if (recordYear !== targetYear) return false;

    if (f.feeType === 'annual') return true;
    const embeddedAnnual = sanitizeMoney((f as { annualCharges?: unknown }).annualCharges);
    if (embeddedAnnual > 0) return true;

    const desc = (f.description || '').trim();
    if (desc && annualDescRegex.test(desc) && !negatedAnnualRegex.test(desc)) {
      return true;
    }
    return false;
  });
}

/**
 * Returns true if any active (non-deleted, non-advance) fee record for the
 * student in the given month + year already billed Other Charges.
 */
export function hasOtherChargeBilledForCycle(
  studentFees: FeeRecord[],
  month: string,
  year: string | number
): boolean {
  const targetMonthLower = (month || '').trim().toLowerCase();
  const targetYear = String(year ?? '').trim();
  if (!targetMonthLower || !targetYear || !Array.isArray(studentFees)) return false;

  const monthRegex = new RegExp(`\\b${targetMonthLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');

  return studentFees.some((f) => {
    if (!f || f.isDeleted || isAdvanceFeeRecord(f)) return false;
    const fYear = String(f.year || '').trim();
    if (fYear !== targetYear) return false;
    const fMonth = (f.month || '').trim().toLowerCase();
    if (!fMonth || (fMonth !== targetMonthLower && !monthRegex.test(fMonth))) return false;

    if (f.feeType === 'other') return true;
    const embeddedOther = sanitizeMoney((f as { otherCharges?: unknown }).otherCharges);
    if (embeddedOther > 0) return true;

    return false;
  });
}

/**
 * Selects the single authoritative monthly FeeRecord when accidental duplicate
 * invoices exist for the same student/month/year cycle (prevents doubling).
 */
export function pickAuthoritativeFeeRecord(records: FeeRecord[]): FeeRecord | null {
  if (!records || records.length === 0) return null;
  if (records.length === 1) return records[0];
  return [...records].sort((a, b) => {
    const recDiff = resolveReceivedAmount(b) - resolveReceivedAmount(a);
    if (Math.abs(recDiff) > 0.005) return recDiff;
    const aPaidRank = a.status === 'paid' ? 1 : 0;
    const bPaidRank = b.status === 'paid' ? 1 : 0;
    if (bPaidRank !== aPaidRank) return bPaidRank - aPaidRank;
    const aTs = new Date(a.createdAt || a.dueDate || 0).getTime() || 0;
    const bTs = new Date(b.createdAt || b.dueDate || 0).getTime() || 0;
    return bTs - aTs;
  })[0];
}

/**
 * Calculates previous unpaid months' arrears (up to 12 months) for a student.
 * Handles paid, partial, pending, and unbilled historical months cleanly without double-counting.
 * Strictly excludes the reference billing month itself, advance wallet credits, and duplicate rows.
 */
export function calculateMultiMonthArrears(
  admissionDateIso: string | undefined,
  discountedMonthlyFee: number,
  studentFeeRecords: FeeRecord[],
  referenceDate: Date = new Date()
): {
  arrearsAmount: number;
  unpaidMonths: string[];
  billedMonths: string[];
  unbilledArrearsAmount: number;
  unbilledMonths: string[];
  unbilledMonthsCount: number;
  billedPendingBalance: number;
  isEstimatedUnbilled: boolean;
  arrearsBreakdown: Array<{ monthLabel: string; amount: number; isEstimatedUnbilled: boolean }>;
} {
  const safeMonthlyFee = roundMoney(sanitizeMoney(discountedMonthlyFee));
  const safeRefDate = Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate;

  if (safeMonthlyFee <= 0 && studentFeeRecords.length === 0) {
    return {
      arrearsAmount: 0,
      unpaidMonths: [],
      billedMonths: [],
      unbilledArrearsAmount: 0,
      unbilledMonths: [],
      unbilledMonthsCount: 0,
      billedPendingBalance: 0,
      isEstimatedUnbilled: false,
      arrearsBreakdown: [],
    };
  }

  const parsedAdm = parseLocalDate(admissionDateIso);
  const admDate = parsedAdm || new Date(safeRefDate.getFullYear(), safeRefDate.getMonth(), 1);
  const admMonthStart = new Date(admDate.getFullYear(), admDate.getMonth(), 1);

  const unpaidMonths: string[] = [];
  const billedMonths: string[] = [];
  const unbilledMonths: string[] = [];
  const arrearsBreakdown: Array<{ monthLabel: string; amount: number; isEstimatedUnbilled: boolean }> = [];
  let arrearsAmount = 0;
  let unbilledArrearsAmount = 0;
  let billedPendingBalance = 0;

  const targetSlots: Array<{
    monthLower: string;
    monthRegex: RegExp;
    yearStr: string;
    label: string;
  }> = [];
  const slotsByYear = new Map<string, Array<{ monthLower: string; monthRegex: RegExp; label: string }>>();

  // Start at i = 1 so the reference/current billing month is NEVER counted as arrears.
  for (let i = 1; i <= 12; i++) {
    const d = new Date(safeRefDate.getFullYear(), safeRefDate.getMonth() - i, 1);
    if (d < admMonthStart) break;
    const monthName = MONTH_NAMES[d.getMonth()];
    const monthLower = monthName.toLowerCase();
    const monthRegex = new RegExp(`\\b${monthLower}\\b`, 'i');
    const yearStr = String(d.getFullYear());
    const label = `${monthName} ${yearStr}`;
    targetSlots.push({ monthLower, monthRegex, yearStr, label });
    const list = slotsByYear.get(yearStr);
    if (list) list.push({ monthLower, monthRegex, label });
    else slotsByYear.set(yearStr, [{ monthLower, monthRegex, label }]);
  }

  const recordsByLabel = new Map<string, FeeRecord[]>();

  for (const f of studentFeeRecords) {
    if (!f || f.isDeleted || isAdvanceFeeRecord(f)) continue;
    if (f.feeType && f.feeType !== 'monthly') continue;
    const fYear = String(f.year || '').trim();
    const yearSlots = slotsByYear.get(fYear);
    if (!yearSlots) continue;
    const fMonthLower = (f.month || '').trim().toLowerCase();
    if (!fMonthLower) continue;

    for (const slot of yearSlots) {
      if (fMonthLower === slot.monthLower || slot.monthRegex.test(fMonthLower)) {
        const list = recordsByLabel.get(slot.label);
        if (list) list.push(f);
        else recordsByLabel.set(slot.label, [f]);
      }
    }
  }

  for (const slot of targetSlots) {
    const matching = recordsByLabel.get(slot.label);
    if (matching && matching.length > 0) {
      const authoritative = pickAuthoritativeFeeRecord(matching);
      if (authoritative) {
        const remainingForMonth = roundMoney(
          Math.max(0, sanitizeMoney(authoritative.totalFee) - resolveReceivedAmount(authoritative))
        );
        if (remainingForMonth > 0) {
          unpaidMonths.push(slot.label);
          billedMonths.push(slot.label);
          arrearsAmount += remainingForMonth;
          billedPendingBalance += remainingForMonth;
          arrearsBreakdown.push({
            monthLabel: slot.label,
            amount: remainingForMonth,
            isEstimatedUnbilled: false,
          });
        }
      }
    } else if (safeMonthlyFee > 0) {
      unpaidMonths.push(slot.label);
      unbilledMonths.push(slot.label);
      arrearsAmount += safeMonthlyFee;
      unbilledArrearsAmount += safeMonthlyFee;
      arrearsBreakdown.push({
        monthLabel: slot.label,
        amount: safeMonthlyFee,
        isEstimatedUnbilled: true,
      });
    }
  }

  return {
    arrearsAmount: roundMoney(arrearsAmount),
    unpaidMonths,
    billedMonths,
    unbilledArrearsAmount: roundMoney(unbilledArrearsAmount),
    unbilledMonths,
    unbilledMonthsCount: unbilledMonths.length,
    billedPendingBalance: roundMoney(billedPendingBalance),
    isEstimatedUnbilled: unbilledMonths.length > 0,
    arrearsBreakdown,
  };
}

export interface ChallanChargeBreakdownInput {
  student: Partial<User>;
  cls?: Partial<import('@/types').Class>;
  studentFees?: FeeRecord[];
  singleFee?: FeeRecord;
  referenceDate?: Date;
  includeAnnualCharges?: boolean;
  includeOtherCharges?: boolean;
  defaultLateFine?: number;
  fallbackMonthlyFee?: number;
}

export interface ChallanChargeBreakdown {
  tuitionFee: number;
  discountPolicy: string;
  discountAmount: number;
  netTuitionFee: number;
  annualCharges: number;
  otherCharges: number;
  arrearsAmount: number;
  unpaidMonthsCount: number;
  unpaidMonths: string[];
  unbilledArrearsAmount?: number;
  unbilledMonths?: string[];
  unbilledMonthsCount?: number;
  isEstimatedUnbilled?: boolean;
  lateFine: number;
  totalBeforeFine: number;
  totalAfterFine: number;
  receivedAmount: number;
  balanceDue: number;
  annualSkippedReason?: string;
  otherSkippedReason?: string;
  alreadyPaidForCycle: boolean;
  targetMonth: string;
  targetYear: string;
}

/**
 * Canonical, non-duplicated fee challan breakdown for both single FeeRecord views
 * and bulk monthly generation/printing previews.
 *
 * Rules:
 * - `includeAnnualCharges` defaults to `false`; even when `true`, auto-skips if already billed for that year.
 * - `includeOtherCharges` defaults to `false`; even when `true`, auto-skips if already billed for that month+year.
 * - When `singleFee` is passed, reads exact stored amounts without re-adding student annual/other or doubling fines/discounts.
 * - Reduced/concession fee subtracts `discountAmount` exactly once, floored at 0.
 * - `receivedAmount` reconciles `fee.paid` with `fee.payments` sum.
 */
export function computeChallanChargeBreakdown(
  input: ChallanChargeBreakdownInput
): ChallanChargeBreakdown {
  const {
    student,
    cls,
    studentFees = [],
    singleFee,
    referenceDate,
    includeAnnualCharges = false,
    includeOtherCharges = false,
    defaultLateFine,
    fallbackMonthlyFee,
  } = input;

  const safeRefDate =
    referenceDate && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date();
  const configuredFine = roundMoney(
    sanitizeMoney(defaultLateFine ?? cls?.defaultLateFine ?? 0)
  );

  if (singleFee) {
    const targetMonth = (singleFee.month || MONTH_NAMES[safeRefDate.getMonth()]).trim();
    const targetYear = String(singleFee.year || safeRefDate.getFullYear()).trim();
    const storedTotal = roundMoney(sanitizeMoney(singleFee.totalFee));
    const storedLateFine = roundMoney(sanitizeMoney(singleFee.lateFine));
    const storedConcession = roundMoney(sanitizeMoney(singleFee.concessionAmount));
    const receivedAmount = resolveReceivedAmount(singleFee);
    const baseTotalBeforeFine = roundMoney(Math.max(0, storedTotal - storedLateFine));
    const isMonthlySingle = !singleFee.feeType || singleFee.feeType === 'monthly';

    const tuitionFee =
      singleFee.baseFee !== undefined && singleFee.baseFee !== null
        ? roundMoney(sanitizeMoney(singleFee.baseFee))
        : roundMoney(Math.max(0, baseTotalBeforeFine + storedConcession));

    let discountAmount = 0;
    if (storedConcession > 0) {
      discountAmount = roundMoney(Math.min(tuitionFee, storedConcession));
    } else if (
      isMonthlySingle &&
      singleFee.baseFee !== undefined &&
      singleFee.baseFee !== null &&
      baseTotalBeforeFine < tuitionFee
    ) {
      discountAmount = roundMoney(Math.max(0, tuitionFee - baseTotalBeforeFine));
    }

    const netTuitionFee = roundMoney(Math.max(0, tuitionFee - discountAmount));
    const discountPolicy = singleFee.concessionType || student.discountType || 'None';
    // 100%-discounted monthly tuition challans must never demand a late fine or balance due
    if (isMonthlySingle && netTuitionFee <= 0) {
      return {
        tuitionFee,
        discountPolicy,
        discountAmount,
        netTuitionFee: 0,
        annualCharges: 0,
        otherCharges: 0,
        arrearsAmount: 0,
        unpaidMonthsCount: 0,
        unpaidMonths: [],
        lateFine: 0,
        totalBeforeFine: 0,
        totalAfterFine: 0,
        receivedAmount,
        balanceDue: 0,
        annualSkippedReason: includeAnnualCharges
          ? 'Single fee record mode — stored charges only'
          : undefined,
        otherSkippedReason: includeOtherCharges
          ? 'Single fee record mode — stored charges only'
          : undefined,
        alreadyPaidForCycle: true,
        targetMonth,
        targetYear,
      };
    }
    const rawRemaining = roundMoney(Math.max(0, storedTotal - receivedAmount));
    const balanceDue = rawRemaining <= 0.005 ? 0 : rawRemaining;
    const alreadyPaidForCycle = balanceDue === 0;
    const lateFine =
      storedLateFine > 0
        ? storedLateFine
        : alreadyPaidForCycle || baseTotalBeforeFine <= 0
          ? 0
          : configuredFine;
    const totalAfterFine = roundMoney(baseTotalBeforeFine + lateFine);

    return {
      tuitionFee,
      discountPolicy,
      discountAmount,
      netTuitionFee,
      annualCharges: 0,
      otherCharges: 0,
      arrearsAmount: 0,
      unpaidMonthsCount: 0,
      unpaidMonths: [],
      lateFine,
      totalBeforeFine: baseTotalBeforeFine,
      totalAfterFine,
      receivedAmount,
      balanceDue,
      annualSkippedReason: includeAnnualCharges
        ? 'Single fee record mode — stored charges only'
        : undefined,
      otherSkippedReason: includeOtherCharges
        ? 'Single fee record mode — stored charges only'
        : undefined,
      alreadyPaidForCycle,
      targetMonth,
      targetYear,
    };
  }

  const targetMonth = MONTH_NAMES[safeRefDate.getMonth()];
  const targetMonthLower = targetMonth.toLowerCase();
  const targetYear = String(safeRefDate.getFullYear());
  const targetMonthRegex = new RegExp(`\\b${targetMonthLower}\\b`, 'i');

  const activeFees = studentFees.filter(
    (f) => f && !f.isDeleted && (!student.id || !f.studentId || f.studentId === student.id)
  );

  const cycleMonthlyCandidates = activeFees.filter((f) => {
    if (isAdvanceFeeRecord(f)) return false;
    if (f.feeType && f.feeType !== 'monthly') return false;
    if (String(f.year || '').trim() !== targetYear) return false;
    const fMonth = (f.month || '').trim().toLowerCase();
    return fMonth === targetMonthLower || targetMonthRegex.test(fMonth);
  });

  const existingInv = pickAuthoritativeFeeRecord(cycleMonthlyCandidates);

  let tuitionFee = 0;
  let discountPolicy = student.discountType || 'None';
  let discountAmount = 0;
  let netTuitionFee = 0;
  let receivedAmount = 0;
  let storedLateFine = 0;
  let alreadyPaidForCycle = false;

  if (existingInv) {
    storedLateFine = roundMoney(sanitizeMoney(existingInv.lateFine));
    const storedTotal = roundMoney(sanitizeMoney(existingInv.totalFee));
    const storedConcession = roundMoney(sanitizeMoney(existingInv.concessionAmount));
    const baseTotalBeforeFine = roundMoney(Math.max(0, storedTotal - storedLateFine));
    receivedAmount = resolveReceivedAmount(existingInv);
    discountPolicy = existingInv.concessionType || student.discountType || 'None';

    tuitionFee =
      existingInv.baseFee !== undefined && existingInv.baseFee !== null
        ? roundMoney(sanitizeMoney(existingInv.baseFee))
        : roundMoney(Math.max(0, baseTotalBeforeFine + storedConcession));

    if (storedConcession > 0) {
      discountAmount = roundMoney(Math.min(tuitionFee, storedConcession));
    } else if (
      existingInv.baseFee !== undefined &&
      existingInv.baseFee !== null &&
      baseTotalBeforeFine < tuitionFee
    ) {
      discountAmount = roundMoney(Math.max(0, tuitionFee - baseTotalBeforeFine));
    }

    netTuitionFee = roundMoney(Math.max(0, tuitionFee - discountAmount));
    const cycleRem = roundMoney(Math.max(0, storedTotal - receivedAmount));
    alreadyPaidForCycle =
      cycleRem <= 0.005 && (existingInv.status === 'paid' || receivedAmount > 0 || netTuitionFee === 0);
  } else {
    tuitionFee = roundMoney(
      sanitizeMoney(student.monthlyFee ?? cls?.defaultMonthlyFee ?? fallbackMonthlyFee ?? 0)
    );
    netTuitionFee = roundMoney(calculateDiscountedFee(tuitionFee, discountPolicy));
    discountAmount = roundMoney(Math.max(0, tuitionFee - netTuitionFee));
    receivedAmount = 0;
    alreadyPaidForCycle = false;
  }

  let annualCharges = 0;
  let annualSkippedReason: string | undefined;
  if (includeAnnualCharges) {
    if (hasAnnualChargeBilledForYear(activeFees, targetYear)) {
      annualCharges = 0;
      annualSkippedReason = `Already billed for ${targetYear}`;
    } else {
      annualCharges = roundMoney(
        sanitizeMoney(student.annualCharges ?? cls?.defaultAnnualCharges ?? 0)
      );
    }
  }

  let otherCharges = 0;
  let otherSkippedReason: string | undefined;
  if (includeOtherCharges) {
    if (hasOtherChargeBilledForCycle(activeFees, targetMonth, targetYear)) {
      otherCharges = 0;
      otherSkippedReason = `Already billed for ${targetMonth} ${targetYear}`;
    } else {
      otherCharges = roundMoney(
        sanitizeMoney(student.otherCharges ?? cls?.defaultOtherCharges ?? 0)
      );
    }
  }

  const arrearsRefDate = new Date(
    Number(targetYear) || safeRefDate.getFullYear(),
    safeRefDate.getMonth(),
    1
  );
  const arrearsInfo = calculateMultiMonthArrears(
    student.admissionDate || student.createdAt,
    netTuitionFee,
    activeFees,
    arrearsRefDate
  );

  // Never lump estimated unbilled months silently into real invoiced challan arrears
  const realBilledArrears = arrearsInfo.billedPendingBalance;
  const isZeroDueFreeStudent =
    netTuitionFee <= 0 &&
    annualCharges <= 0 &&
    otherCharges <= 0 &&
    realBilledArrears <= 0;
  const lateFine =
    netTuitionFee <= 0 || alreadyPaidForCycle || isZeroDueFreeStudent
      ? 0
      : storedLateFine > 0
        ? storedLateFine
        : configuredFine;

  const totalBeforeFine = isZeroDueFreeStudent
    ? 0
    : roundMoney(netTuitionFee + annualCharges + otherCharges + realBilledArrears);
  const totalAfterFine = isZeroDueFreeStudent ? 0 : roundMoney(totalBeforeFine + lateFine);
  const rawBalanceDue = isZeroDueFreeStudent
    ? 0
    : roundMoney(
        Math.max(0, totalBeforeFine + (netTuitionFee <= 0 ? 0 : storedLateFine) - receivedAmount)
      );
  const balanceDue = rawBalanceDue <= 0.005 ? 0 : rawBalanceDue;

  return {
    tuitionFee,
    discountPolicy,
    discountAmount,
    netTuitionFee,
    annualCharges,
    otherCharges,
    arrearsAmount: realBilledArrears,
    unpaidMonthsCount: arrearsInfo.billedMonths.length,
    unpaidMonths: arrearsInfo.billedMonths,
    unbilledArrearsAmount: arrearsInfo.unbilledArrearsAmount,
    unbilledMonths: arrearsInfo.unbilledMonths,
    unbilledMonthsCount: arrearsInfo.unbilledMonthsCount,
    isEstimatedUnbilled: arrearsInfo.isEstimatedUnbilled,
    lateFine,
    totalBeforeFine,
    totalAfterFine,
    receivedAmount,
    balanceDue,
    annualSkippedReason,
    otherSkippedReason,
    alreadyPaidForCycle,
    targetMonth,
    targetYear,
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
    const safePaid = resolveReceivedAmount(fee);
    const safeTotalFee = sanitizeMoney(fee.totalFee);
    const excessOverTotal = isMarkedApplied
      ? 0
      : Math.max(0, roundMoney(safePaid - safeTotalFee));
    const isExplicitAdvanceDeposit =
      descLower.includes('advance') &&
      !isMarkedApplied &&
      fee.status === 'paid' &&
      safePaid > 0 &&
      roundMoney(safeTotalFee) === roundMoney(safePaid) &&
      (fee.month || '').toLowerCase().includes('advance');

    if (excessOverTotal > 0) {
      advanceBalance += excessOverTotal;
      advanceRecords.push(fee);
    } else if (isExplicitAdvanceDeposit) {
      advanceBalance += safePaid;
      advanceRecords.push(fee);
    }
  }

  return { advanceBalance: roundMoney(advanceBalance), advanceRecords };
}

/**
 * Extracts explicit target month/year scope from an advance deposit record
 * (from `targetMonth`/`targetYear` fields or legacy "Advance Fee for Month YYYY" description).
 */
export function resolveAdvanceTargetScope(fee: Partial<FeeRecord> | null | undefined): {
  targetMonth?: string;
  targetYear?: string;
} {
  if (!fee) return {};
  const directMonth = (fee.targetMonth || '').trim();
  const directYear = String(fee.targetYear || '').trim();
  if (directMonth && directYear) {
    return { targetMonth: directMonth, targetYear: directYear };
  }
  const desc = (fee.description || '').trim();
  const m = desc.match(/\bAdvance\s+Fee\s+for\s+([A-Za-z]+)\s+(\d{4})\b/i);
  if (m && m[1] && m[2]) {
    return { targetMonth: m[1], targetYear: m[2] };
  }
  return {};
}

/**
 * Computes advance wallet credit eligible for a specific target billing month/year.
 * Scoped advances (e.g. January 2027) are strictly reserved for their target month and
 * will NOT be consumed by an earlier/backfilled month (e.g. December 2026).
 * Unscoped legacy advances and overpayments remain eligible for any month.
 */
export function getApplicableAdvanceWallet(
  studentFeeRecords: FeeRecord[],
  targetMonth?: string,
  targetYear?: string | number
): {
  advanceBalance: number;
  advanceRecords: FeeRecord[];
  reservedAdvanceBalance: number;
} {
  const wallet = calculateStudentAdvanceWallet(studentFeeRecords);
  const tMonth = (targetMonth || '').trim().toLowerCase();
  const tYear = String(targetYear ?? '').trim();

  if (!tMonth || !tYear) {
    return {
      advanceBalance: wallet.advanceBalance,
      advanceRecords: wallet.advanceRecords,
      reservedAdvanceBalance: 0,
    };
  }

  const eligibleRecords: FeeRecord[] = [];
  let eligibleBalance = 0;
  let reservedBalance = 0;

  for (const fee of wallet.advanceRecords) {
    const scope = resolveAdvanceTargetScope(fee);
    const isScoped = Boolean(scope.targetMonth && scope.targetYear);
    const matchesTarget =
      !isScoped ||
      (scope.targetMonth!.toLowerCase() === tMonth && String(scope.targetYear) === tYear);

    const safePaid = resolveReceivedAmount(fee);
    const safeTotal = sanitizeMoney(fee.totalFee);
    const descLower = (fee.description || '').toLowerCase();
    const isExplicitDeposit =
      descLower.includes('advance') &&
      fee.status === 'paid' &&
      safePaid > 0 &&
      roundMoney(safeTotal) === roundMoney(safePaid) &&
      (fee.month || '').toLowerCase().includes('advance');
    const contribution = isExplicitDeposit
      ? safePaid
      : Math.max(0, roundMoney(safePaid - safeTotal));

    if (matchesTarget) {
      eligibleRecords.push(fee);
      eligibleBalance = roundMoney(eligibleBalance + contribution);
    } else {
      reservedBalance = roundMoney(reservedBalance + contribution);
    }
  }

  return {
    advanceBalance: roundMoney(eligibleBalance),
    advanceRecords: eligibleRecords,
    reservedAdvanceBalance: roundMoney(reservedBalance),
  };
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
  const safeRefDate = Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate;
  const safeFine = roundMoney(sanitizeMoney(defaultLateFine));
  const lastDayOfRefMonth = new Date(
    safeRefDate.getFullYear(),
    safeRefDate.getMonth() + 1,
    0
  ).getDate();
  const safeDueDay = Number.isFinite(dueDayOfMonth)
    ? Math.min(lastDayOfRefMonth, Math.max(1, Math.floor(dueDayOfMonth)))
    : Math.min(lastDayOfRefMonth, 8);
  const dayOfMonth = safeRefDate.getDate();

  if (dueDateStr) {
    const parsedDue = parseLocalDate(dueDateStr);
    if (parsedDue) {
      const dueMidnight = new Date(parsedDue.getFullYear(), parsedDue.getMonth(), parsedDue.getDate(), 23, 59, 59, 999);
      if (safeRefDate.getTime() > dueMidnight.getTime()) {
        return { isPastDue: true, suggestedFine: safeFine };
      }
      return { isPastDue: false, suggestedFine: 0 };
    }
  }
  if (dayOfMonth > safeDueDay) {
    return { isPastDue: true, suggestedFine: safeFine };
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
  overpayment: number;
  status: FeeRecord['status'];
} {
  const safeBase = roundMoney(sanitizeMoney(params.baseFee));
  const discountedBase = roundMoney(calculateDiscountedFee(safeBase, params.discountType));
  const concessionAmount = roundMoney(Math.max(0, safeBase - discountedBase));
  // 100% discount / free scholarship students must never incur a late fee fine
  const safeFine = discountedBase <= 0 ? 0 : roundMoney(sanitizeMoney(params.lateFine));
  const totalFee = roundMoney(discountedBase + safeFine);
  const safePaid = roundMoney(sanitizeMoney(params.paid));
  const rawDiff = totalFee - safePaid;
  const balance = rawDiff <= 0.005 ? 0 : roundMoney(rawDiff);
  const overpayment = safePaid - totalFee > 0.005 ? roundMoney(safePaid - totalFee) : 0;
  const status: FeeRecord['status'] =
    balance <= 0.005 ? 'paid' : safePaid > 0.005 ? 'partial' : 'pending';

  return {
    baseFee: safeBase,
    discountedBase,
    concessionAmount,
    totalFee,
    balance,
    overpayment,
    status,
  };
}

/**
 * Formats ISO YYYY-MM-DD due date anchored to configured cutoff day (default 08th).
 * Clamps `dueDayOfMonth` to the actual last day of that month (e.g. Feb 28/29, Apr 30, Jan 31).
 * Throws an explicit Error for unknown month names or invalid years instead of silently inventing a date.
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
  const trimmedMonth = String(monthName ?? '').trim();
  const mIdx = monthNames.findIndex((m) => m.toLowerCase() === trimmedMonth.toLowerCase());
  if (mIdx < 0) {
    throw new Error(`Invalid month name for due date: "${trimmedMonth}"`);
  }
  const parsedYear = Number(String(yearStr ?? '').trim());
  if (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100) {
    throw new Error(`Invalid year for due date: "${String(yearStr ?? '')}"`);
  }
  const lastDayOfMonth = new Date(parsedYear, mIdx + 1, 0).getDate();
  const safeDueDay = Number.isFinite(dueDayOfMonth) ? Math.floor(dueDayOfMonth) : 8;
  const clampedDay = Math.min(lastDayOfMonth, Math.max(1, safeDueDay));
  const paddedMonth = String(mIdx + 1).padStart(2, '0');
  const paddedDay = String(clampedDay).padStart(2, '0');
  return `${parsedYear}-${paddedMonth}-${paddedDay}`;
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
 * Checks whether a given date (YYYY-MM-DD or ISO timestamp) has a sealed/closed DailyClosing.
 */
export function isDateClosed(dateString: string, closings: DailyClosing[] = []): boolean {
  if (!dateString || !Array.isArray(closings)) return false;
  const targetDay = dateString.trim().slice(0, 10);
  if (!targetDay) return false;
  return closings.some(
    (c) => c.isClosed === true && (c.dateString || '').trim().slice(0, 10) === targetDay
  );
}

/**
 * Throws an Error if the given date is closed and immutable.
 */
export function assertDateNotClosed(dateString: string, closings: DailyClosing[] = []): void {
  if (isDateClosed(dateString, closings)) {
    throw new Error(`Ledger date ${dateString.trim().slice(0, 10)} is closed and immutable.`);
  }
}

function isUnapprovedOrRejectedExpense(exp: Partial<Expense> | null | undefined): boolean {
  if (!exp) return false;
  const approvedBy = (exp.approvedBy || '').trim().toLowerCase();
  const status = (
    (exp as { approvalStatus?: string; approval_status?: string }).approvalStatus ||
    (exp as { approval_status?: string }).approval_status ||
    ''
  )
    .trim()
    .toLowerCase();
  return (
    approvedBy === 'pending approval' ||
    approvedBy === 'rejected' ||
    status === 'pending' ||
    status === 'rejected'
  );
}

function shouldSkipDuplicateContraPair(exp: Expense, seenPairs: Set<string>): boolean {
  const pairTag = extractPairVoucher(exp.description).toLowerCase();
  if (!pairTag) return false;
  const receiptKey = (exp.receiptNo || '').trim().toLowerCase();
  const canonicalPair = receiptKey ? [receiptKey, pairTag].sort().join('|') : pairTag;
  if (seenPairs.has(pairTag) || seenPairs.has(canonicalPair)) {
    return true;
  }
  seenPairs.add(pairTag);
  seenPairs.add(canonicalPair);
  if (receiptKey) seenPairs.add(receiptKey);
  return false;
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
  const seenContraPairs = new Set<string>();

  for (const fee of fees) {
    if (fee.isDeleted) continue;
    if (fee.payments && fee.payments.length > 0) {
      for (const p of fee.payments) {
        if (p.method === 'advance') continue;
        const amt = parseSignedPaymentAmount(p.amount);
        if (p.method === 'cash') totalCashIncome += amt;
        else totalBankIncome += amt;
      }
    } else if (sanitizeMoney(fee.paid) > 0) {
      const amt = sanitizeMoney(fee.paid);
      if (fee.paymentMode === 'bank') totalBankIncome += amt;
      else totalCashIncome += amt;
    }
  }

  for (const exp of expenses) {
    if (exp.isDeleted || isUnapprovedOrRejectedExpense(exp)) continue;
    const amt = sanitizeMoney(exp.amount);
    const isContra = exp.isContra || isContraTransfer(exp.category);
    if (isContra) {
      if (shouldSkipDuplicateContraPair(exp, seenContraPairs)) continue;
      // Cash Deposit to Bank: Cash goes out, Bank goes in
      if (isCashToBankContra(exp)) {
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

  const rCashIn = roundMoney(totalCashIncome);
  const rBankIn = roundMoney(totalBankIncome);
  const rCashOut = roundMoney(totalCashExpense);
  const rBankOut = roundMoney(totalBankExpense);
  const cashBalance = roundMoney(rCashIn + contraCashIn - rCashOut);
  const bankBalance = roundMoney(rBankIn + contraBankIn - rBankOut);
  const totalIncome = roundMoney(rCashIn + rBankIn);
  const totalExpense = roundMoney(pureExpenseCash + pureExpenseBank);
  const netBalance = roundMoney(cashBalance + bankBalance);

  return {
    totalCashIncome: rCashIn,
    totalBankIncome: rBankIn,
    totalCashExpense: rCashOut,
    totalBankExpense: rBankOut,
    cashBalance,
    bankBalance,
    totalIncome,
    totalExpense,
    netBalance,
  };
}

export type DailyClosingResult = DailyClosing & { tamperDetected?: boolean };

/**
 * Computes opening, day inflows/outflows, and closing balances for a given YYYY-MM-DD date.
 */
export function calculateDailyClosingState(
  dateString: string,
  fees: FeeRecord[],
  expenses: Expense[],
  existingClosing?: DailyClosing | null
): DailyClosingResult {
  const ymd = (dateString || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const targetDayStart = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 0, 0, 0, 0).getTime()
    : new Date(`${dateString}T00:00:00`).getTime();
  const targetDayEnd = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 23, 59, 59, 999).getTime()
    : new Date(`${dateString}T23:59:59.999`).getTime();

  let prevInCash = 0;
  let prevInBank = 0;
  let prevOutCash = 0;
  let prevOutBank = 0;

  let dayInCash = 0;
  let dayInBank = 0;
  let dayOutCash = 0;
  let dayOutBank = 0;

  const seenContraPairs = new Set<string>();

  for (const fee of fees) {
    if (fee.isDeleted) continue;
    const payments = fee.payments && fee.payments.length > 0
      ? fee.payments
      : sanitizeMoney(fee.paid) > 0
      ? [{ id: fee.id, amount: fee.paid, date: fee.createdAt, method: fee.paymentMode || 'cash', receiptNo: fee.voucherNo || fee.id, receivedBy: fee.recordedBy || 'Accountant' }]
      : [];

    for (const p of payments) {
      if (p.method === 'advance') continue;
      const parsedDate = parseLocalDate(p.date);
      if (!parsedDate) continue;
      const ts = parsedDate.getTime();
      const amt = parseSignedPaymentAmount(p.amount);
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
    if (exp.isDeleted || isUnapprovedOrRejectedExpense(exp)) continue;
    const parsedDate = parseLocalDate(exp.date);
    if (!parsedDate) continue;
    const ts = parsedDate.getTime();
    const amt = sanitizeMoney(exp.amount);
    const isContra = exp.isContra || isContraTransfer(exp.category);

    if (isContra) {
      if (shouldSkipDuplicateContraPair(exp, seenContraPairs)) continue;
      const cashToBank = isCashToBankContra(exp);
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

  const openingCash = roundMoney(prevInCash - prevOutCash);
  const openingBank = roundMoney(prevInBank - prevOutBank);
  const rDayInCash = roundMoney(dayInCash);
  const rDayInBank = roundMoney(dayInBank);
  const rDayOutCash = roundMoney(dayOutCash);
  const rDayOutBank = roundMoney(dayOutBank);
  const closingCash = roundMoney(openingCash + rDayInCash - rDayOutCash);
  const closingBank = roundMoney(openingBank + rDayInBank - rDayOutBank);

  if (existingClosing?.isClosed === true) {
    const diverges =
      Math.abs(roundMoney(existingClosing.openingCash) - openingCash) > 0.005 ||
      Math.abs(roundMoney(existingClosing.openingBank) - openingBank) > 0.005 ||
      Math.abs(roundMoney(existingClosing.totalIncomeCash) - rDayInCash) > 0.005 ||
      Math.abs(roundMoney(existingClosing.totalIncomeBank) - rDayInBank) > 0.005 ||
      Math.abs(roundMoney(existingClosing.totalExpenseCash) - rDayOutCash) > 0.005 ||
      Math.abs(roundMoney(existingClosing.totalExpenseBank) - rDayOutBank) > 0.005 ||
      Math.abs(roundMoney(existingClosing.closingCash) - closingCash) > 0.005 ||
      Math.abs(roundMoney(existingClosing.closingBank) - closingBank) > 0.005;

    return {
      ...existingClosing,
      openingCash: roundMoney(existingClosing.openingCash),
      openingBank: roundMoney(existingClosing.openingBank),
      totalIncomeCash: roundMoney(existingClosing.totalIncomeCash),
      totalIncomeBank: roundMoney(existingClosing.totalIncomeBank),
      totalExpenseCash: roundMoney(existingClosing.totalExpenseCash),
      totalExpenseBank: roundMoney(existingClosing.totalExpenseBank),
      closingCash: roundMoney(existingClosing.closingCash),
      closingBank: roundMoney(existingClosing.closingBank),
      isClosed: true,
      tamperDetected: diverges,
    };
  }

  return {
    id: existingClosing?.id || `closing-${dateString}`,
    dateString,
    openingCash,
    openingBank,
    totalIncomeCash: rDayInCash,
    totalIncomeBank: rDayInBank,
    totalExpenseCash: rDayOutCash,
    totalExpenseBank: rDayOutBank,
    closingCash,
    closingBank,
    isClosed: existingClosing?.isClosed || false,
    closedBy: existingClosing?.closedBy || '',
    closedAt: existingClosing?.closedAt || '',
    tamperDetected: false,
  };
}

export function generateAtomicVoucherNo(
  prefix:
    | 'BLS-REC'
    | 'BLS-EXP'
    | 'BLS-TRN'
    | 'BLS-SAL'
    | 'BLS-ADV'
    | 'BLS-FAM'
    | 'BLS-EXIT'
    | 'BLS-ANN'
    | 'BLS-ADM'
    | 'BLS-OTH'
    | 'BLS-ARR',
  existingCount: number
): string {
  const year = new Date().getFullYear();
  const seq = String(existingCount + 1).padStart(4, '0');
  const tsPart = Date.now().toString(36).slice(-4).toUpperCase();
  const entropy =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(2)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase()
      : Math.floor(0x1000 + Math.random() * 0xefff)
          .toString(16)
          .toUpperCase();
  return `${prefix}-${year}-${seq}-${tsPart}${entropy}`;
}

/**
 * Group active students by family strictly by 13-digit fatherCnic OR
 * (normalized phone + normalized fatherName) so unrelated families sharing
 * only a phone number are never accidentally merged.
 */
export function groupStudentsByFamily(students: User[]): { familyKey: string; guardianName: string; phone: string; fatherCnic: string; members: User[] }[] {
  const map = new Map<string, { guardianName: string; phone: string; fatherCnic: string; members: User[] }>();

  for (const s of students) {
    if (
      s.role !== 'student' ||
      s.status !== 'active' ||
      s.isArchived ||
      (s.studentLifecycleStatus && s.studentLifecycleStatus !== 'Active')
    ) {
      continue;
    }
    const cnicKey = (s.fatherCnic || '').replace(/\D/g, '');
    const formattedPhone = formatPkPhone(s.phone);
    const phoneKey = formattedPhone.replace(/\D/g, '');
    const fatherKey = (s.fatherName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const key =
      cnicKey.length === 13
        ? `cnic:${cnicKey}`
        : phoneKey.length >= 10 && fatherKey.length >= 2
          ? `phone-father:${phoneKey}::${fatherKey}`
          : `single:${s.id}`;

    if (!map.has(key)) {
      map.set(key, {
        guardianName: s.fatherName || `${s.name}'s Guardian`,
        phone: formattedPhone,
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

export function buildWhatsAppReminderMessage(
  studentName: string,
  fatherName: string | undefined,
  amountDue: number,
  monthLabel: string
): string {
  const greeting = fatherName ? `Assalam-o-Alaikum ${fatherName}` : 'Assalam-o-Alaikum Respected Parent';
  return `${greeting},\n\nThis is a polite reminder from BLS School regarding ${studentName}'s pending tuition fee of Rs. ${amountDue.toLocaleString()} for ${monthLabel}.\nKindly clear the dues at the school accounts office at your earliest convenience.\n\nJazakAllah Khair,\nBLS Accounts Office`;
}

export function buildWhatsAppReminderUrl(
  phone: string,
  studentName: string,
  fatherName: string | undefined,
  amountDue: number,
  monthLabel: string
): string {
  const msg = buildWhatsAppReminderMessage(studentName, fatherName, amountDue, monthLabel);
  return buildWhatsAppUrls({ phone, message: msg }).primaryUrl;
}
