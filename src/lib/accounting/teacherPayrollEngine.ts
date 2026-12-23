import { roundMoney, sanitizeMoney } from '@/lib/financeEngine';

export const FREE_LEAVES_PER_MONTH = 1;
export const PAYROLL_DAYS_DIVISOR = 30;
export const LEAVE_DEDUCTION_TRIGGER_THRESHOLD = 2;

export interface TeacherLeaveSummary {
  presentDays: number;
  lateDays: number;
  leaveDays: number;
  absentDays: number;
  /** Combined unpaid leave + absent days in the month (deduped per calendar day). */
  totalLeaves: number;
  unmarkedDays?: number;
}

export interface TeacherPaySlipInput {
  teacherId: string;
  teacherName: string;
  schoolId?: string;
  regNo?: string;
  designation?: string;
  qualification?: string;
  phone?: string;
  cnic?: string;
  /** YYYY-MM string, e.g. "2026-12" */
  month: string;
  /** Monthly Gross / Basic Pay (PKR). */
  grossPay: number;
  /** Optional Best Teacher / performance allowance (PKR). */
  bestTeacherAllowance?: number;
  /** Optional other allowances (PKR). */
  otherAllowance?: number;
  /** Optional monthly insurance deduction (PKR). */
  insuranceDeduction?: number;
  /** Optional salary advance recovery (PKR). */
  advanceRecovery?: number;
  /** Optional other manual deduction (PKR). */
  otherDeduction?: number;
  /** Total leaves/absents recorded for the month. */
  totalLeaves: number;
  /** Free leaves allowed per month (defaults to 1 per BLS policy). */
  freeLeaves?: number;
  /** Optional breakdown from attendance tracker. */
  attendance?: Partial<TeacherLeaveSummary>;
  /** Optional payment method when paid. */
  paymentMethod?: 'cash' | 'bank';
  /** Optional slip/voucher reference. */
  slipNo?: string;
  /** Optional status label. */
  status?: 'draft' | 'posted' | 'paid';
}

export interface TeacherPaySlipBreakdown {
  teacherId: string;
  teacherName: string;
  schoolId: string;
  regNo: string;
  designation: string;
  qualification: string;
  phone: string;
  cnic: string;
  month: string;
  slipNo: string;
  status: 'draft' | 'posted' | 'paid';
  paymentMethod?: 'cash' | 'bank';

  // Attendance & Leave Policy
  presentDays: number;
  lateDays: number;
  leaveDays: number;
  absentDays: number;
  totalLeaves: number;
  freeLeaves: number;
  /** Number of leave days deducted (0 when totalLeaves < 2; otherwise max(0, totalLeaves - freeLeaves)). */
  chargeableLeaves: number;
  divisorDays: number;
  perDayRate: number;
  leaveRuleApplied: boolean;
  leaveRuleDescription: string;

  // Earnings
  grossPay: number;
  bestTeacherAllowance: number;
  otherAllowance: number;
  totalEarnings: number;

  // Deductions
  leaveDeduction: number;
  insuranceDeduction: number;
  advanceRecovery: number;
  otherDeduction: number;
  totalDeductions: number;

  // Final Hisab Kitab / Balance
  /** Raw signed balance before clamping (negative only if deductions exceed total earnings). */
  rawBalance: number;
  /** Final net payable balance (>= 0). */
  netBalance: number;
  /** Excess deduction when totalDeductions > totalEarnings. */
  excessDeduction: number;
}

function sanitizeWholeDays(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num);
}

/**
 * Computes a teacher's monthly Pay Slip with the exact BLS policy:
 * - 1 chutti (leave/absent) per month is FREE (`freeLeaves = 1`).
 * - If `totalLeaves >= 2`: chargeable days = `max(0, totalLeaves - freeLeaves)`,
 *   deducted at `(grossPay / 30) * chargeableDays`.
 * - Multiplies before rounding to avoid rounding drift (e.g. 10000/30*3 = 1000.00 exact).
 * - Net Balance = max(0, Gross Pay + Best Teacher Allowance + Other Allowance
 *   - Leaves Deduct - Insurance Deduct - Advance Recovery - Other Deduction).
 */
export function computeTeacherPaySlip(input: TeacherPaySlipInput): TeacherPaySlipBreakdown {
  const grossPay = Math.max(0, roundMoney(sanitizeMoney(input.grossPay)));
  const bestTeacherAllowance = Math.max(0, roundMoney(sanitizeMoney(input.bestTeacherAllowance ?? 0)));
  const otherAllowance = Math.max(0, roundMoney(sanitizeMoney(input.otherAllowance ?? 0)));
  const insuranceDeduction = Math.max(0, roundMoney(sanitizeMoney(input.insuranceDeduction ?? 0)));
  const advanceRecovery = Math.max(0, roundMoney(sanitizeMoney(input.advanceRecovery ?? 0)));
  const otherDeduction = Math.max(0, roundMoney(sanitizeMoney(input.otherDeduction ?? 0)));

  const freeLeaves =
    input.freeLeaves === undefined ? FREE_LEAVES_PER_MONTH : sanitizeWholeDays(input.freeLeaves);
  const triggerThreshold = Math.max(LEAVE_DEDUCTION_TRIGGER_THRESHOLD, freeLeaves + 1);

  const presentDays = sanitizeWholeDays(input.attendance?.presentDays ?? 0);
  const lateDays = sanitizeWholeDays(input.attendance?.lateDays ?? 0);
  const leaveDays = sanitizeWholeDays(input.attendance?.leaveDays ?? 0);
  const absentDays = sanitizeWholeDays(input.attendance?.absentDays ?? 0);
  const totalLeaves = sanitizeWholeDays(input.totalLeaves);

  const leaveRuleApplied = totalLeaves >= triggerThreshold && totalLeaves > freeLeaves;
  const chargeableLeaves = leaveRuleApplied ? Math.max(0, totalLeaves - freeLeaves) : 0;

  const perDayRate = grossPay > 0 ? roundMoney(grossPay / PAYROLL_DAYS_DIVISOR) : 0;
  const leaveDeduction =
    leaveRuleApplied && grossPay > 0
      ? roundMoney((grossPay / PAYROLL_DAYS_DIVISOR) * chargeableLeaves)
      : 0;

  const leaveRuleDescription =
    totalLeaves === 0
      ? 'No leaves — Rs 0 deducted'
      : totalLeaves < triggerThreshold || chargeableLeaves === 0
      ? `${totalLeaves} leave (${freeLeaves} free/month) — Rs 0 deducted`
      : `${totalLeaves} leaves − ${freeLeaves} free = ${chargeableLeaves} day${chargeableLeaves === 1 ? '' : 's'} × (Pay ÷ ${PAYROLL_DAYS_DIVISOR})`;

  const totalEarnings = roundMoney(grossPay + bestTeacherAllowance + otherAllowance);
  const totalDeductions = roundMoney(
    leaveDeduction + insuranceDeduction + advanceRecovery + otherDeduction
  );
  const rawBalance = roundMoney(totalEarnings - totalDeductions);
  const netBalance = Math.max(0, rawBalance);
  const excessDeduction = rawBalance < 0 ? roundMoney(Math.abs(rawBalance)) : 0;

  const cleanCode = (input.schoolId || input.regNo || input.teacherId || 'TCH')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toUpperCase()
    .slice(-8);
  const monthCompact = (input.month || '').replace(/[^0-9]+/g, '').slice(0, 6) || 'SLIP';

  return {
    teacherId: input.teacherId,
    teacherName: (input.teacherName || '').trim() || 'Teacher',
    schoolId: (input.schoolId || '').trim(),
    regNo: (input.regNo || input.schoolId || '').trim() || 'N/A',
    designation: (input.designation || '').trim() || 'Teacher',
    qualification: (input.qualification || '').trim(),
    phone: (input.phone || '').trim(),
    cnic: (input.cnic || '').trim(),
    month: input.month,
    slipNo: (input.slipNo || '').trim() || `BLS-PAY-${monthCompact}-${cleanCode}`,
    status: input.status || 'draft',
    paymentMethod: input.paymentMethod,

    presentDays,
    lateDays,
    leaveDays,
    absentDays,
    totalLeaves,
    freeLeaves,
    chargeableLeaves,
    divisorDays: PAYROLL_DAYS_DIVISOR,
    perDayRate,
    leaveRuleApplied,
    leaveRuleDescription,

    grossPay,
    bestTeacherAllowance,
    otherAllowance,
    totalEarnings,

    leaveDeduction,
    insuranceDeduction,
    advanceRecovery,
    otherDeduction,
    totalDeductions,

    rawBalance,
    netBalance,
    excessDeduction,
  };
}

/**
 * Formats a YYYY-MM string into a readable label like "December 2026".
 */
export function formatPayrollMonthLabel(monthYm: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec((monthYm || '').trim());
  if (!match) return monthYm || '';
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const date = new Date(year, monthIdx, 1);
  if (Number.isNaN(date.getTime())) return monthYm;
  return date.toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

export function formatMoneyExact(amount: number): string {
  const rounded = roundMoney(Number.isFinite(amount) ? amount : 0);
  const hasCents = Math.abs(rounded - Math.round(rounded)) >= 0.005;
  return `Rs ${rounded.toLocaleString('en-PK', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })}`;
}
