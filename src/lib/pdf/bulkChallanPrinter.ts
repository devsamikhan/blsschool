import { Class, FeeRecord, User } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  calculateStudentAdvanceWallet,
  convertNumberToWords,
  getMonthYearSortKey,
  getStudentPreviousDuesInvoices,
  hasAnnualChargeBilledForYear,
  hasOtherChargeBilledForCycle,
  isAdvanceFeeRecord,
  resolveReceivedAmount,
  roundMoney,
  sanitizeMoney,
} from '../financeEngine';
import {
  DEFAULT_FINANCE_LAUNCH_CONFIG,
  type FinanceLaunchConfig,
  isFeeRecordOnOrAfterLaunch,
  resolveMonthNumber,
} from '../finance/launchConfig';
import { printHtmlContentSafely, type PrintBridgeResult } from './printBridge';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  getTenantInitials,
  sanitizeCardAssetUri,
} from './idCardSpec';
import {
  resolveChallanReference,
  resolveStudentFatherName,
  resolveStudentRegNo,
} from '@/lib/studentIdentity';
import {
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  PrintActor,
  resolveCurrentPrintActor,
  SmartPdfResult,
} from './pythonPrintClient';

export interface BulkChallanStudentInput {
  student: User;
  cls?: Class;
  studentFees: FeeRecord[];
  /** Optional single fee record (used by FeeVoucherModal for exact 1-to-1 WYSIWYG parity). */
  singleFee?: FeeRecord;
}

export interface ChallanPaymentHistoryItem {
  id?: string;
  date: string;
  method: string;
  receiptNo: string;
  amount: number;
}

export interface SignedChallanBalanceInfo {
  signedBalance: number;
  direction: 'credit' | 'due' | 'settled';
  formatted: string;
  shortTag: string;
  textColor: string;
  bgColor: string;
}

/**
 * Canonical signed balance calculation for 2xA5 Fee Challan Row 11:
 *   signedBalance = roundMoney(received - total)
 *   > 0 => BLS owes money back (Advance / Credit)  => "+ Rs <amount>" (emerald)
 *   < 0 => Student/Parent owes BLS (Due)           => "- Rs <amount>" (rose/crimson)
 *   = 0 => Exact settled                           => "Rs 0"          (emerald/slate)
 */
export function formatSignedChallanBalance(
  totalPayable: number,
  receivedAmount: number
): SignedChallanBalanceInfo {
  const safeTotal = Number.isFinite(Number(totalPayable)) ? Number(totalPayable) : 0;
  const safeReceived = Number.isFinite(Number(receivedAmount)) ? Number(receivedAmount) : 0;
  const signedBalance = roundMoney(safeReceived - safeTotal);
  const absVal = Math.abs(signedBalance);
  const absStr = Number.isInteger(absVal)
    ? absVal.toLocaleString('en-US')
    : absVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  if (signedBalance > 0) {
    return {
      signedBalance,
      direction: 'credit',
      formatted: `+ Rs ${absStr}`,
      shortTag: '+CREDIT',
      textColor: '#047857',
      bgColor: '#ECFDF5',
    };
  }
  if (signedBalance < 0) {
    return {
      signedBalance,
      direction: 'due',
      formatted: `- Rs ${absStr}`,
      shortTag: 'Due',
      textColor: '#BE123C',
      bgColor: '#FFF1F2',
    };
  }
  return {
    signedBalance: 0,
    direction: 'settled',
    formatted: 'Rs 0',
    shortTag: 'Settled',
    textColor: '#047857',
    bgColor: '#F1F5F9',
  };
}

export interface ResolvedSignedBalanceResult {
  signedBalanceInfo: SignedChallanBalanceInfo;
  advanceWalletCredit: number;
  effectiveReceived: number;
  messageBalanceText: string;
}

/**
 * Single source of truth for challan (2xA5 / A4 / 80mm) and WhatsApp/SMS signed balance.
 * Prevents printed challans and message previews from ever drifting apart.
 */
export function resolveSignedChallanBalance(
  totalDue: number,
  paidAmount: number,
  advanceBalance = 0
): ResolvedSignedBalanceResult {
  const safePaid = roundMoney(sanitizeMoney(paidAmount));
  const safeAdvance = Math.max(0, roundMoney(sanitizeMoney(advanceBalance)));
  const baseSigned = formatSignedChallanBalance(totalDue, safePaid);
  const advanceWalletCredit =
    baseSigned.signedBalance === 0 && safeAdvance > 0 ? safeAdvance : 0;
  const signedBalanceInfo =
    advanceWalletCredit > 0
      ? formatSignedChallanBalance(0, advanceWalletCredit)
      : baseSigned;
  const effectiveReceived = roundMoney(safePaid + advanceWalletCredit);
  const messageBalanceText =
    signedBalanceInfo.direction === 'credit'
      ? `+CREDIT ${signedBalanceInfo.formatted.replace(/^\+\s*/, '')} (Advance Credit)`
      : signedBalanceInfo.direction === 'due'
        ? `${signedBalanceInfo.formatted} (Due)`
        : 'Rs 0 (Settled)';

  return {
    signedBalanceInfo,
    advanceWalletCredit,
    effectiveReceived,
    messageBalanceText,
  };
}

/**
 * Resolves the campus BLS helpline phone number strictly from explicit prop/options,
 * tenant-scoped/global localStorage keys, or fallback string (never invents fake numbers).
 */
export function resolveChallanSchoolPhone(opts: {
  schoolPhone?: string | null;
  tenantId?: string | null;
  tenantPhone?: string | null;
} = {}): string {
  const readLs = (key: string): string => {
    try {
      if (typeof localStorage !== 'undefined') {
        return (localStorage.getItem(key) || '').trim();
      }
    } catch {
      // ignore storage errors
    }
    return '';
  };
  const tid = (opts.tenantId || '').trim();
  const candidates = [
    (opts.schoolPhone || '').trim(),
    tid ? readLs(`bls_school_phone_${tid}`) : '',
    readLs('bls_school_phone'),
    tid ? readLs(`bls_accounts_helpline_${tid}`) : '',
    (opts.tenantPhone || '').trim(),
  ].filter(Boolean);

  for (const raw of candidates) {
    const formatted = formatPkPhone(raw);
    if (formatted) return formatted;
    if (raw.length >= 5) return raw;
  }
  return '';
}

/**
 * Resolves the campus BLS school logo URL strictly from explicit prop/options,
 * tenant-scoped/global localStorage keys, tenant logoUrl, or bundled `/assets/logo.png`.
 */
export function resolveChallanSchoolLogoUrl(opts: {
  schoolLogoUrl?: string | null;
  schoolLogoDataUrl?: string | null;
  tenantId?: string | null;
  tenantLogoUrl?: string | null;
} = {}): string {
  const readLs = (key: string): string => {
    try {
      if (typeof localStorage !== 'undefined') {
        return (localStorage.getItem(key) || '').trim();
      }
    } catch {
      // ignore storage errors
    }
    return '';
  };
  const tid = (opts.tenantId || '').trim();
  const candidates = [
    opts.schoolLogoDataUrl,
    opts.schoolLogoUrl,
    tid ? readLs(`bls_school_logo_${tid}`) : '',
    readLs('bls_school_logo'),
    opts.tenantLogoUrl,
    BUNDLED_DEFAULT_LOGO_PATH,
  ];
  for (const raw of candidates) {
    const clean = sanitizeCardAssetUri(raw);
    if (clean) return clean;
  }
  return BUNDLED_DEFAULT_LOGO_PATH;
}

/**
 * Extracts a student's last 5 real payments across all active fee records,
 * deduplicated by (id, receiptNo, date, amount) and sorted newest-first.
 */
export function extractLastFivePayments(
  studentFees: FeeRecord[] = [],
  singleFee?: FeeRecord
): ChallanPaymentHistoryItem[] {
  const pool: FeeRecord[] = [];
  if (Array.isArray(studentFees)) {
    pool.push(...studentFees);
  }
  if (singleFee) {
    pool.push(singleFee);
  }

  const seen = new Set<string>();
  const collected: Array<ChallanPaymentHistoryItem & { ts: number; order: number }> = [];
  let order = 0;

  for (const record of pool) {
    if (!record || record.isDeleted) continue;
    const payments = Array.isArray(record.payments) ? record.payments : [];
    for (const p of payments) {
      if (!p) continue;
      const amt = Number(p.amount) || 0;
      const dateStr = String(p.date || '').trim();
      const recStr = String(p.receiptNo || '').trim();
      const idStr = String(p.id || '').trim();
      const methodStr = String(p.method || 'cash').trim().toUpperCase();
      const dedupeKey = `${idStr}|${recStr}|${dateStr}|${roundMoney(amt)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const parsedTs = dateStr ? Date.parse(dateStr) : NaN;
      collected.push({
        id: idStr || undefined,
        date: dateStr,
        method: methodStr || 'CASH',
        receiptNo: recStr || 'REC',
        amount: amt,
        ts: Number.isFinite(parsedTs) ? parsedTs : 0,
        order,
      });
      order += 1;
    }
  }

  collected.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    return b.order - a.order;
  });

  return collected.slice(0, 5).map(({ id, date, method, receiptNo, amount }) => ({
    id,
    date,
    method,
    receiptNo,
    amount,
  }));
}

function formatPaymentHistoryDate(rawDate: string): string {
  if (!rawDate) return '-';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    return rawDate.slice(0, 10);
  }
  return parsed.toLocaleDateString('en-GB');
}

/**
 * Returns positive whole days when dueDateStr is strictly before local today; 0 otherwise.
 * Parses YYYY-MM-DD as local midnight to avoid UTC off-by-one shifts.
 */
export function computeDaysOverdue(dueDateStr?: string, refDate?: Date): number {
  if (!dueDateStr || typeof dueDateStr !== 'string') return 0;
  const trimmed = dueDateStr.trim();
  if (!trimmed) return 0;

  let dueLocal: Date | null = null;
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]) - 1;
    const d = Number(ymdMatch[3]);
    dueLocal = new Date(y, m, d);
  } else {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      dueLocal = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
    }
  }
  if (!dueLocal || Number.isNaN(dueLocal.getTime())) return 0;

  const ref = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
  const todayLocal = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const diffMs = todayLocal.getTime() - dueLocal.getTime();
  const wholeDays = Math.floor(diffMs / 86_400_000);
  return wholeDays > 0 ? wholeDays : 0;
}

/**
 * Formats a fee payment method string into a crisp uppercase challan badge label.
 */
export function formatChallanPaymentMethodBadge(method?: string): string {
  const norm = String(method || '').trim().toLowerCase();
  if (!norm) return '';
  if (norm === 'cash') return 'CASH';
  if (norm === 'bank') return 'BANK DEPOSIT';
  if (norm === 'online') return 'ONLINE PAY';
  if (norm === 'cheque') return 'CHEQUE';
  return norm.toUpperCase();
}

/**
 * Returns the concise 1-line status-matched note for the challan helpline strip.
 */
export function getChallanStatusNote(status: string): string {
  const norm = String(status || '').trim().toLowerCase();
  if (norm === 'paid') return 'Official payment proof — please keep this copy.';
  if (norm === 'overdue') return 'Please clear dues immediately at school office or bank.';
  if (norm === 'partial') return 'Please clear the remaining balance before the due date.';
  return 'Please deposit fees by the due date to avoid late fine.';
}

/**
 * Resolves optional school bank account hint strictly from explicit option or
 * tenant-scoped localStorage key `bls_school_bank_info_<tenantId>` (never invents numbers).
 */
export function resolveChallanBankInfo(opts: {
  bankInfo?: string | null;
  tenantId?: string | null;
} = {}): string {
  const explicit = (opts.bankInfo || '').trim();
  if (explicit) return explicit;
  const tid = (opts.tenantId || '').trim();
  if (!tid) return '';
  try {
    if (typeof localStorage !== 'undefined') {
      return (localStorage.getItem(`bls_school_bank_info_${tid}`) || '').trim();
    }
  } catch {
    // ignore storage errors
  }
  return '';
}

function formatPaidBadgeDate(rawDate?: string): string {
  if (!rawDate) return '';
  const trimmed = rawDate.trim();
  if (!trimmed) return '';
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  const parsed = ymdMatch
    ? new Date(Number(ymdMatch[1]), Number(ymdMatch[2]) - 1, Number(ymdMatch[3]))
    : new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed.slice(0, 12);
  return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getChallanStatusPalette(statusLower: string): {
  pillBg: string;
  pillColor: string;
  noteColor: string;
  wmText: string;
  wmColor: string;
} {
  if (statusLower === 'paid') {
    return {
      pillBg: '#047857',
      pillColor: '#ffffff',
      noteColor: '#047857',
      wmText: 'PAID',
      wmColor: 'rgba(4,120,87,0.06)',
    };
  }
  if (statusLower === 'overdue') {
    return {
      pillBg: '#BE123C',
      pillColor: '#ffffff',
      noteColor: '#BE123C',
      wmText: 'OVERDUE',
      wmColor: 'rgba(190,18,60,0.07)',
    };
  }
  if (statusLower === 'partial') {
    return {
      pillBg: '#B45309',
      pillColor: '#ffffff',
      noteColor: '#B45309',
      wmText: 'PARTIAL',
      wmColor: 'rgba(180,83,9,0.06)',
    };
  }
  return {
    pillBg: '#0f172a',
    pillColor: '#ffffff',
    noteColor: '#475569',
    wmText: '',
    wmColor: '',
  };
}

const SHORT_MONTH_LABELS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Formats a month + year pair into a concise label such as `"Jan 2027"`.
 * Accepts either `(month, year)` or a combined string like `"January 2027"`.
 */
export function formatShortMonthYear(
  month: string | number | undefined | null,
  year?: string | number | undefined | null
): string {
  const rawMonth = String(month ?? '').trim();
  const rawYear = String(year ?? '').trim();
  const combinedMatch = /^([A-Za-z]+|\d{1,2})\s+(\d{4})$/.exec(rawMonth);
  const monthToken = combinedMatch ? combinedMatch[1] : rawMonth;
  const yearToken = combinedMatch ? combinedMatch[2] : rawYear;
  const monthNum = resolveMonthNumber(monthToken);
  const shortMonth =
    monthNum !== null
      ? SHORT_MONTH_LABELS[monthNum - 1]
      : monthToken
        ? monthToken.slice(0, 3)
        : '';

  if (shortMonth && yearToken) return `${shortMonth} ${yearToken}`;
  return shortMonth || yearToken || '';
}

/**
 * Formats a list of unpaid month labels compactly (truncating beyond 3 months,
 * e.g. `Jan 2027, Feb 2027 +2 more`).
 */
export function formatUnpaidMonthsSummary(months: string[] | undefined | null): string {
  const clean = Array.isArray(months)
    ? months.map((m) => String(m || '').trim()).filter(Boolean)
    : [];
  if (clean.length === 0) return '';
  if (clean.length <= 3) return clean.join(', ');
  return `${clean.slice(0, 2).join(', ')} +${clean.length - 2} more`;
}

function parseLocalIsoDate(raw?: string): Date | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]) - 1;
    const d = Number(ymdMatch[3]);
    const dt = new Date(y, m, d);
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getFullYear() === y &&
      dt.getMonth() === m &&
      dt.getDate() === d
    ) {
      return dt;
    }
    return null;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

function formatLocalDueDate(raw?: string): string {
  const parsed = parseLocalIsoDate(raw);
  if (!parsed) return '';
  return parsed.toLocaleDateString('en-GB');
}

function toLocalYmdString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface BulkChallanPrintOptions {
  monthYear: string;
  dueDayOfMonth?: number;
  /** Optional explicit YYYY-MM-DD due date override from Bulk Challans modal. */
  dueDateOverride?: string;
  /** Optional tenant finance launch config (defaults to 2027-01-01). */
  launchConfig?: FinanceLaunchConfig;
  lateFine?: number;
  /** Backwards-compatible flag to include both annualCharges and otherCharges on bulk monthly challans. Default false. */
  includeAnnualAndOther?: boolean;
  /** Explicit toggle for Annual Charges on bulk monthly challans (overrides includeAnnualAndOther). Default false. */
  includeAnnualCharges?: boolean;
  /** Explicit toggle for Other Charges on bulk monthly challans (overrides includeAnnualAndOther). Default false. */
  includeOtherCharges?: boolean;
  schoolName?: string;
  schoolPhone?: string;
  schoolLogoUrl?: string;
  schoolLogoDataUrl?: string;
  /** Optional bank account deposit info line shown inside the helpline strip when configured. */
  bankInfo?: string;
  tenantId?: string;
  printedByName?: string;
  printedByRole?: string;
  receivedByName?: string;
  receivedByRole?: string;
  /** Optional directory list used to look up linked parent accounts for missing fatherName. */
  allUsers?: User[];
}

interface ChallanCopyConfig {
  label: string;
  color: string;
  softBg: string;
}

export const TWO_PART_A5_COPIES: ChallanCopyConfig[] = [
  { label: 'SCHOOL COPY', color: '#1B5E20', softBg: '#E8F5E9' },
  { label: 'STUDENT / PARENT COPY', color: '#B71C1C', softBg: '#FFEBEE' },
];

type FeeRecordWithHeads = FeeRecord & {
  annualCharges?: number;
  otherCharges?: number;
};

interface ResolvedChallanData {
  challanNo: string;
  issueDate: string;
  monthYear: string;
  dueDayOrdinal: string;
  dueDateIso: string;
  displayDueLabel: string;
  studentId: string;
  regNo: string;
  studentName: string;
  fatherName: string;
  className: string;
  contact: string;
  feeType: string;
  status: string;
  grossMonthly: number;
  discountPolicy: string;
  discountAmount: number;
  tuitionFee: number;
  annualCharges: number;
  otherCharges: number;
  annualAndOther: number;
  arrearsAmount: number;
  unpaidMonths: string[];
  unpaidMonthsCount: number;
  prevArrearsAmount: number;
  prevUnpaidMonths: string[];
  combinedWithArrears: number;
  appliedLateFine: number;
  lateFine: number;
  totalPayable: number;
  totalWithinDue: number;
  totalAfterDue: number;
  receivedAmount: number;
  balance: number;
  signedBalanceInfo: SignedChallanBalanceInfo;
  advanceWalletCredit: number;
  amountInWords: string;
  receivedBy: string | null;
  daysOverdue: number;
  paidMethodLabel: string;
  paidDateLabel: string;
  statusNote: string;
  singlePayments: FeeRecord['payments'];
  paymentHistory: ChallanPaymentHistoryItem[];
  useSingle: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatOrdinalDay(day: number): string {
  const safeDay = Math.min(31, Math.max(1, Math.floor(day) || 1));
  const padded = String(safeDay).padStart(2, '0');
  const mod100 = safeDay % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${padded}th`;
  switch (safeDay % 10) {
    case 1:
      return `${padded}st`;
    case 2:
      return `${padded}nd`;
    case 3:
      return `${padded}rd`;
    default:
      return `${padded}th`;
  }
}

function parseMonthYearToDate(monthYear: string): Date {
  const now = new Date();
  if (!monthYear) return now;

  const fullMonths = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ];
  const shortMonths = [
    'jan', 'feb', 'mar', 'apr', 'may', 'jun',
    'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
  ];

  const lower = monthYear.trim().toLowerCase();
  const yearMatch = lower.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? parseInt(yearMatch[0], 10) : now.getFullYear();

  let monthIdx = fullMonths.findIndex((m) => lower.includes(m));
  if (monthIdx === -1) {
    monthIdx = shortMonths.findIndex((m) => new RegExp(`\\b${m}\\b`).test(lower));
  }
  if (monthIdx === -1) {
    const numericMatch = lower.match(/\b(0?[1-9]|1[0-2])\b/);
    if (numericMatch) {
      monthIdx = parseInt(numericMatch[1], 10) - 1;
    }
  }

  return monthIdx >= 0 ? new Date(year, monthIdx, 1) : now;
}

function findMatchingCycleFee(studentFees: FeeRecord[], monthYear: string): FeeRecord | undefined {
  const lowerMonthYear = (monthYear || '').trim().toLowerCase();
  if (!lowerMonthYear) return undefined;
  return studentFees.find((f) => {
    if (f.isDeleted) return false;
    const fMonth = (f.month || '').trim().toLowerCase();
    const fYear = String(f.year || '').trim().toLowerCase();
    const matchesCycle =
      Boolean(fMonth && lowerMonthYear.includes(fMonth)) &&
      (!fYear || lowerMonthYear.includes(fYear));
    return matchesCycle;
  });
}

function resolveStudentMonthReceivedBy(
  studentFees: FeeRecord[],
  monthYear: string,
  options: BulkChallanPrintOptions,
  actor: PrintActor,
  singleFee?: FeeRecord
): string | null {
  if (options.receivedByName && options.receivedByName.trim()) {
    return formatActorLabel(
      options.receivedByName,
      options.receivedByRole || (options.receivedByName.trim() === actor.name ? actor.role : 'Accountant'),
      actor
    );
  }

  const targetPool = singleFee ? [singleFee, ...studentFees] : studentFees;
  const matched = singleFee
    ? singleFee.status === 'paid' ||
      (Number(singleFee.paid) || 0) > 0 ||
      (Array.isArray(singleFee.payments) && singleFee.payments.length > 0)
      ? singleFee
      : undefined
    : (() => {
        const lowerMonthYear = (monthYear || '').trim().toLowerCase();
        return targetPool.find((f) => {
          if (f.isDeleted) return false;
          const fMonth = (f.month || '').trim().toLowerCase();
          const fYear = String(f.year || '').trim().toLowerCase();
          const matchesCycle =
            Boolean(fMonth && lowerMonthYear.includes(fMonth)) &&
            (!fYear || lowerMonthYear.includes(fYear));
          return (
            matchesCycle &&
            (f.status === 'paid' ||
              (Number(f.paid) || 0) > 0 ||
              (Array.isArray(f.payments) && f.payments.length > 0))
          );
        });
      })();

  if (!matched) return null;

  const payments = Array.isArray(matched.payments) ? matched.payments : [];
  const latestPayment = payments[payments.length - 1];
  const rawReceiver = (latestPayment?.receivedBy || matched.recordedBy || '').trim();
  if (!rawReceiver) {
    return matched.status === 'paid' || (Number(matched.paid) || 0) > 0 ? actor.label : null;
  }

  const inferredRole =
    options.receivedByRole ||
    (rawReceiver === actor.name ? actor.role : 'Accountant');
  return formatActorLabel(rawReceiver, inferredRole, actor);
}

/**
 * Single source of truth for the 11-Field BLS Cash Record Challan math & metadata.
 * Shared across `buildBulk3PartChallanHtml` and `buildBulkChallanPythonPayload` so
 * Preview, Print HTML, Client PDF, and Python PDF stay 100% in sync with zero double-counting.
 */
function resolveChallanData(
  item: BulkChallanStudentInput,
  options: BulkChallanPrintOptions,
  actor: PrintActor,
  issueDate: string,
  referenceDate: Date
): ResolvedChallanData {
  const { student, cls, studentFees, singleFee } = item;
  const monthYear = options.monthYear;
  const launchConfig = options.launchConfig ?? DEFAULT_FINANCE_LAUNCH_CONFIG;
  const launchKey = launchConfig.startYear * 100 + launchConfig.startMonth;
  const cleanDueDateOverride = (options.dueDateOverride || '').trim();
  const parsedDueOverride = parseLocalIsoDate(cleanDueDateOverride);
  const dueDayOfMonth = parsedDueOverride
    ? parsedDueOverride.getDate()
    : options.dueDayOfMonth ?? cls?.dueDayOfMonth ?? 8;
  const dueDayOrdinal = formatOrdinalDay(dueDayOfMonth);
  const regNo = resolveStudentRegNo({
    student,
    fee: singleFee,
    allUsers: options.allUsers,
    fallback: student.id,
  });
  const fatherName = resolveStudentFatherName({
    student,
    fee: singleFee,
    allUsers: options.allUsers,
    fallback: '—',
  });
  const className = cls
    ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
    : singleFee?.className || 'Assigned Class';
  const rawContact = student.whatsappPhone || student.phone || '';
  const contact = formatPkPhone(rawContact) || rawContact || 'N/A';

  const useSingle = Boolean(singleFee);
  let grossMonthly = 0;
  let discountPolicy = 'None';
  let discountAmount = 0;
  let tuitionFee = 0;
  let annualCharges = 0;
  let otherCharges = 0;
  let arrearsAmount = 0;
  let unpaidMonths: string[] = [];
  let unpaidMonthsCount = 0;
  let prevArrearsAmount = 0;
  let prevUnpaidMonths: string[] = [];
  let combinedWithArrears = 0;
  let appliedLateFine = 0;
  let lateFine = sanitizeMoney(options.lateFine ?? cls?.defaultLateFine ?? 300);
  let totalPayable = 0;
  let receivedAmount = 0;
  let balance = 0;
  let feeType = 'monthly';
  let status = '';
  let singlePayments: FeeRecord['payments'] = [];

  if (useSingle && singleFee) {
    const feeExt = singleFee as FeeRecordWithHeads;
    feeType = singleFee.feeType || 'monthly';
    status = (singleFee.status || '').toUpperCase();
    singlePayments = Array.isArray(singleFee.payments) ? singleFee.payments : [];
    discountAmount = sanitizeMoney(singleFee.concessionAmount ?? 0);
    discountPolicy = singleFee.concessionType || student.discountType || 'Policy';
    appliedLateFine = sanitizeMoney(singleFee.lateFine ?? 0);
    const rawTotal = sanitizeMoney(singleFee.totalFee);
    grossMonthly =
      singleFee.baseFee !== undefined && singleFee.baseFee !== null
        ? sanitizeMoney(singleFee.baseFee)
        : Math.max(0, rawTotal + discountAmount - appliedLateFine);
    const netBase = Math.max(0, grossMonthly - discountAmount);

    const hasExplicitAnnual = feeExt.annualCharges !== undefined && feeExt.annualCharges !== null;
    const hasExplicitOther = feeExt.otherCharges !== undefined && feeExt.otherCharges !== null;

    if (hasExplicitAnnual || hasExplicitOther) {
      annualCharges = hasExplicitAnnual ? sanitizeMoney(feeExt.annualCharges) : 0;
      otherCharges = hasExplicitOther ? sanitizeMoney(feeExt.otherCharges) : 0;
      if (feeType === 'annual' && annualCharges === 0 && otherCharges === 0) {
        annualCharges = netBase;
        tuitionFee = 0;
      } else if (
        (feeType === 'other' || feeType === 'exam' || feeType === 'transport' || feeType === 'admission') &&
        annualCharges === 0 &&
        otherCharges === 0
      ) {
        otherCharges = netBase;
        tuitionFee = 0;
      } else if (
        Math.abs(netBase + appliedLateFine - rawTotal) <= 1 &&
        netBase >= annualCharges + otherCharges
      ) {
        // Explicit heads are already included inside baseFee/totalFee — subtract cleanly (no double-count).
        tuitionFee = Math.max(0, netBase - annualCharges - otherCharges);
      } else {
        tuitionFee = netBase;
      }
    } else if (feeType === 'annual') {
      tuitionFee = 0;
      annualCharges = netBase;
      otherCharges = 0;
    } else if (
      feeType === 'other' ||
      feeType === 'exam' ||
      feeType === 'transport' ||
      feeType === 'admission'
    ) {
      tuitionFee = 0;
      annualCharges = 0;
      otherCharges = netBase;
    } else {
      tuitionFee = netBase;
      annualCharges = 0;
      otherCharges = 0;
    }

    receivedAmount = resolveReceivedAmount(singleFee);
    totalPayable =
      rawTotal > 0 ? rawTotal : tuitionFee + annualCharges + otherCharges + appliedLateFine;
    balance =
      singleFee.balance !== undefined && singleFee.balance !== null
        ? Math.max(0, sanitizeMoney(singleFee.balance))
        : Math.max(0, totalPayable - receivedAmount);
    lateFine = appliedLateFine > 0 ? appliedLateFine : sanitizeMoney(options.lateFine ?? cls?.defaultLateFine ?? 300);

    // Informational memo only: never fold prior unpaid months into this single invoice's totalPayable/signedBalance
    const launchFilteredFees = studentFees.filter(
      (f) => f && !f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)
    );
    const prevDueRows = getStudentPreviousDuesInvoices(
      launchFilteredFees,
      singleFee.id,
      singleFee.month,
      singleFee.year
    );
    prevArrearsAmount = roundMoney(prevDueRows.reduce((sum, row) => sum + row.balance, 0));
    prevUnpaidMonths = prevDueRows
      .map((row) => formatShortMonthYear(row.fee.month, row.fee.year))
      .filter(Boolean);
    const singleStatusLower = (status || '').toLowerCase();
    const currentPayable =
      balance > 0 ? balance : singleStatusLower === 'paid' ? 0 : totalPayable;
    combinedWithArrears =
      prevArrearsAmount > 0 ? roundMoney(currentPayable + prevArrearsAmount) : currentPayable;
  } else {
    const includeAnnual = options.includeAnnualCharges ?? options.includeAnnualAndOther ?? false;
    const includeOther = options.includeOtherCharges ?? options.includeAnnualAndOther ?? false;

    const targetMonthName = referenceDate.toLocaleString('en-US', { month: 'long' });
    const targetYearStr = String(referenceDate.getFullYear());
    const annualAlreadyBilled = hasAnnualChargeBilledForYear(studentFees, targetYearStr);
    const otherAlreadyBilled = hasOtherChargeBilledForCycle(
      studentFees,
      targetMonthName,
      targetYearStr
    );

    grossMonthly = sanitizeMoney(student.monthlyFee ?? cls?.defaultMonthlyFee ?? 2500);
    discountPolicy = student.discountType || 'None';
    tuitionFee = calculateDiscountedFee(grossMonthly, discountPolicy);
    discountAmount = Math.max(0, grossMonthly - tuitionFee);

    annualCharges =
      includeAnnual && !annualAlreadyBilled
        ? sanitizeMoney(student.annualCharges ?? cls?.defaultAnnualCharges ?? 0)
        : 0;
    otherCharges =
      includeOther && !otherAlreadyBilled
        ? sanitizeMoney(student.otherCharges ?? cls?.defaultOtherCharges ?? 0)
        : 0;

    // Strictly filter to real invoiced unpaid records on/after launch (ZERO phantom unbilled months)
    const launchFilteredFees = studentFees.filter(
      (f) => f && !f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)
    );
    const arrearsInfo = calculateMultiMonthArrears(
      student.admissionDate || student.createdAt,
      tuitionFee,
      launchFilteredFees,
      referenceDate
    );
    const realBilledRows = arrearsInfo.arrearsBreakdown
      .filter((row) => {
        if (row.isEstimatedUnbilled || row.amount <= 0) return false;
        const parts = row.monthLabel.trim().split(/\s+/);
        const rowKey = getMonthYearSortKey(parts[0], parts[1]);
        return rowKey >= launchKey;
      })
      .sort((a, b) => {
        const pa = a.monthLabel.trim().split(/\s+/);
        const pb = b.monthLabel.trim().split(/\s+/);
        return getMonthYearSortKey(pa[0], pa[1]) - getMonthYearSortKey(pb[0], pb[1]);
      });

    arrearsAmount = roundMoney(realBilledRows.reduce((sum, row) => sum + row.amount, 0));
    unpaidMonths = realBilledRows
      .map((row) => formatShortMonthYear(row.monthLabel))
      .filter(Boolean);
    unpaidMonthsCount = unpaidMonths.length;

    const matchedCycle = findMatchingCycleFee(studentFees, monthYear);
    receivedAmount = matchedCycle ? resolveReceivedAmount(matchedCycle) : 0;
    totalPayable = tuitionFee + annualCharges + otherCharges + arrearsAmount;
    balance = Math.max(0, totalPayable - receivedAmount);
    status = matchedCycle?.status ? matchedCycle.status.toUpperCase() : '';
  }

  const annualAndOther = annualCharges + otherCharges;
  const totalWithinDue = useSingle
    ? totalPayable
    : tuitionFee + annualAndOther + arrearsAmount;
  const remainingDueForFine = useSingle
    ? balance
    : Math.max(0, totalWithinDue - receivedAmount);
  const totalAfterDue =
    useSingle && (balance === 0 || appliedLateFine > 0)
      ? totalWithinDue
      : remainingDueForFine + lateFine;

  const challanNo = useSingle
    ? resolveChallanReference(singleFee, regNo)
    : `CHL-${regNo}`;
  const matchedCycleForMeta = useSingle ? singleFee : findMatchingCycleFee(studentFees, monthYear);
  const dueDateIsoForOverdue = cleanDueDateOverride
    ? parsedDueOverride
      ? toLocalYmdString(parsedDueOverride)
      : cleanDueDateOverride
    : matchedCycleForMeta?.dueDate
      ? matchedCycleForMeta.dueDate
      : (() => {
          const y = referenceDate.getFullYear();
          const m = referenceDate.getMonth();
          const maxDay = new Date(y, m + 1, 0).getDate();
          const d = Math.min(maxDay, Math.max(1, Math.floor(dueDayOfMonth) || 8));
          return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        })();
  const displayDueLabel = cleanDueDateOverride
    ? formatLocalDueDate(cleanDueDateOverride) || `${dueDayOrdinal} ${monthYear}`
    : matchedCycleForMeta?.dueDate
      ? formatLocalDueDate(matchedCycleForMeta.dueDate) || `${dueDayOrdinal} ${monthYear}`
      : `${dueDayOrdinal} ${monthYear}`;
  const statusLower = (status || '').toLowerCase();
  const daysOverdue =
    statusLower === 'paid' ? 0 : computeDaysOverdue(dueDateIsoForOverdue);
  if (!useSingle && daysOverdue === 0) {
    appliedLateFine = 0;
  }
  const paymentHistory = extractLastFivePayments(studentFees, singleFee);
  const latestPoolPayments =
    singlePayments && singlePayments.length > 0 ? singlePayments : [];
  const latestSinglePayment = latestPoolPayments[latestPoolPayments.length - 1];
  const latestHistPayment = paymentHistory[0];
  const rawPaidMethod =
    latestSinglePayment?.method ||
    matchedCycleForMeta?.paymentMode ||
    latestHistPayment?.method ||
    '';
  const rawPaidDate =
    latestSinglePayment?.date ||
    matchedCycleForMeta?.paidAt ||
    latestHistPayment?.date ||
    '';
  const paidMethodLabel =
    statusLower === 'paid' ? formatChallanPaymentMethodBadge(rawPaidMethod) : '';
  const paidDateLabel =
    statusLower === 'paid' ? formatPaidBadgeDate(rawPaidDate) : '';
  const statusNote = getChallanStatusNote(statusLower || 'pending');
  const receivedBy = resolveStudentMonthReceivedBy(
    studentFees,
    monthYear,
    options,
    actor,
    singleFee
  );

  const shouldIncludeAdvanceWallet =
    statusLower === 'paid' || (useSingle && singleFee && isAdvanceFeeRecord(singleFee));
  const feePoolForBalance = shouldIncludeAdvanceWallet
    ? singleFee && !studentFees.some((f) => f.id === singleFee.id)
      ? [...studentFees, singleFee]
      : studentFees
    : [];
  const { signedBalanceInfo: effectiveSignedBalanceInfo, advanceWalletCredit } =
    resolveSignedChallanBalance(
      totalWithinDue,
      receivedAmount,
      shouldIncludeAdvanceWallet
        ? calculateStudentAdvanceWallet(feePoolForBalance).advanceBalance
        : 0
    );

  return {
    challanNo,
    issueDate,
    monthYear,
    dueDayOrdinal,
    dueDateIso: dueDateIsoForOverdue,
    displayDueLabel,
    studentId: student.id,
    regNo,
    studentName: student.name,
    fatherName,
    className,
    contact,
    feeType,
    status,
    grossMonthly,
    discountPolicy,
    discountAmount,
    tuitionFee,
    annualCharges,
    otherCharges,
    annualAndOther,
    arrearsAmount,
    unpaidMonths,
    unpaidMonthsCount,
    prevArrearsAmount,
    prevUnpaidMonths,
    combinedWithArrears,
    appliedLateFine,
    lateFine,
    totalPayable: totalWithinDue,
    totalWithinDue,
    totalAfterDue,
    receivedAmount,
    balance,
    signedBalanceInfo: effectiveSignedBalanceInfo,
    advanceWalletCredit,
    amountInWords: convertNumberToWords(totalWithinDue),
    receivedBy,
    daysOverdue,
    paidMethodLabel,
    paidDateLabel,
    statusNote,
    singlePayments,
    paymentHistory,
    useSingle,
  };
}

/**
 * Generates HTML matching the modern Landscape A4 2-Part (2 x A5 Portrait) Fee Challan layout
 * with the exact 11-field order inside each A5 copy:
 *   1. Reg No  2. Date  3. Name  4. Father Name  5. Class  6. Tuition Fee
 *   7. Annual Charges  8. Other  9. Total  10. Received  11. Balance (+ / -)
 *
 * Split cleanly at center into:
 *   - Left A5:  SCHOOL COPY (A5) (#1B5E20)
 *   - Right A5: STUDENT / PARENT COPY (A5) (#B71C1C)
 */
export function buildBulk3PartChallanHtml(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): string {
  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedByLabel = formatActorLabel(printedByName, printedByRole, actor);

  const schoolName = options.schoolName || 'BLS School System';
  const schoolInitials = getTenantInitials(schoolName) || 'BLS';
  const schoolLogoUrl = resolveChallanSchoolLogoUrl({
    schoolLogoDataUrl: options.schoolLogoDataUrl,
    schoolLogoUrl: options.schoolLogoUrl,
    tenantId: options.tenantId,
  });
  const schoolPhone = resolveChallanSchoolPhone({
    schoolPhone: options.schoolPhone,
    tenantId: options.tenantId,
  });
  const bankInfo = resolveChallanBankInfo({
    bankInfo: options.bankInfo,
    tenantId: options.tenantId,
  });
  const monthYear = options.monthYear;
  const referenceDate = parseMonthYearToDate(monthYear);
  const issueDate = new Date().toLocaleDateString('en-GB');
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const pagesHtml = items
    .map((item) => {
      const data = resolveChallanData(item, options, actor, issueDate, referenceDate);
      const statusLower = (data.status || '').toLowerCase();
      const palette = getChallanStatusPalette(statusLower);
      const isPaid = data.receivedAmount > 0;
      const isStatusPaid = statusLower === 'paid';
      const hasDiscount = data.discountAmount > 0 && data.tuitionFee > 0;
      const hasHelperLines = data.arrearsAmount > 0 || data.appliedLateFine > 0;
      const unpaidMonthsSummary =
        data.unpaidMonths.length > 0
          ? formatUnpaidMonthsSummary(data.unpaidMonths)
          : `${data.unpaidMonthsCount || 1}m`;
      const prevUnpaidMonthsSummary = formatUnpaidMonthsSummary(data.prevUnpaidMonths);
      const showAfterDue =
        !isStatusPaid &&
        data.balance > 0 &&
        data.lateFine > 0 &&
        (!data.useSingle || data.appliedLateFine === 0);
      const paidBadgeText = [data.paidMethodLabel, data.paidDateLabel]
        .filter(Boolean)
        .join(' \u2022 ');
      const sb = data.signedBalanceInfo;

      const columnsHtml = TWO_PART_A5_COPIES.map((copy) => {
        const historyRowsHtml =
          data.paymentHistory.length > 0
            ? data.paymentHistory
                .map(
                  (p) => `
                    <tr>
                      <td class="ph-date mono">${escapeHtml(formatPaymentHistoryDate(p.date))}</td>
                      <td class="ph-method">${escapeHtml(p.method)} <span class="ph-rec mono">${escapeHtml(p.receiptNo)}</span></td>
                      <td class="ph-amt mono">Rs ${Number(p.amount).toLocaleString()}</td>
                    </tr>`
                )
                .join('')
            : `<tr><td colspan="3" class="ph-empty">No previous payments</td></tr>`;

        return `
          <div class="challan-col">
            ${
              palette.wmText
                ? `<div class="challan-watermark" style="color:${palette.wmColor};">${escapeHtml(palette.wmText)}</div>`
                : ''
            }
            <div class="col-top col-content">
              <div class="col-banner" style="background:${copy.color};">
                <div class="logo-box">
                  <img class="school-logo" src="${escapeHtml(schoolLogoUrl)}" alt="${escapeHtml(schoolInitials)}" />
                </div>
                <div class="banner-text">
                  <div class="school-title">${escapeHtml(schoolName)}</div>
                  <div class="school-period">Fee Challan &bull; ${escapeHtml(data.monthYear)}</div>
                </div>
              </div>

              <div class="copy-badge-row">
                <div class="copy-badge" style="background:${copy.softBg};color:${copy.color};border:1px solid ${copy.color}38;">
                  ${copy.label} (A5)
                </div>
                ${
                  data.status
                    ? `<span class="status-pill" style="background:${palette.pillBg};color:${palette.pillColor};">${escapeHtml(data.status)}</span>`
                    : ''
                }
              </div>

              <div class="challan-submeta">
                <span><strong>Challan #:</strong> <span class="mono">${escapeHtml(data.challanNo)}</span></span>
                <span class="due-group">
                  <span class="due-text">DUE: ${escapeHtml(data.displayDueLabel)}</span>
                  ${
                    statusLower === 'overdue' && data.daysOverdue > 0
                      ? `<span class="overdue-pill">${data.daysOverdue}d Overdue</span>`
                      : ''
                  }
                  ${
                    isStatusPaid && paidBadgeText
                      ? `<span class="paid-meta-pill">${escapeHtml(paidBadgeText)}</span>`
                      : ''
                  }
                </span>
              </div>

              <table class="ledger-11-table">
                <tbody>
                  <tr class="reg-highlight" style="background:${copy.softBg};">
                    <td class="f-idx">1.</td>
                    <td class="f-lbl">Reg No</td>
                    <td class="f-val mono reg-val" style="color:${copy.color};">${escapeHtml(data.regNo)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">2.</td>
                    <td class="f-lbl">Date</td>
                    <td class="f-val mono">${escapeHtml(data.issueDate)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">3.</td>
                    <td class="f-lbl">Name</td>
                    <td class="f-val stu-name-val">${escapeHtml(data.studentName)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">4.</td>
                    <td class="f-lbl">Father Name</td>
                    <td class="f-val">${escapeHtml(data.fatherName)}</td>
                  </tr>
                  <tr class="section-sep">
                    <td class="f-idx">5.</td>
                    <td class="f-lbl">Class</td>
                    <td class="f-val">${escapeHtml(data.className)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">6.</td>
                    <td class="f-lbl">
                      Tuition Fee
                      ${
                        hasDiscount
                          ? `<div class="sub-note">(- Rs ${data.discountAmount.toLocaleString()} Discount: ${escapeHtml(data.discountPolicy)})</div>`
                          : ''
                      }
                    </td>
                    <td class="f-val right mono">Rs ${data.tuitionFee.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">7.</td>
                    <td class="f-lbl">Annual Charges</td>
                    <td class="f-val right mono">Rs ${data.annualCharges.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">8.</td>
                    <td class="f-lbl">Other</td>
                    <td class="f-val right mono">Rs ${data.otherCharges.toLocaleString()}</td>
                  </tr>
                  <tr class="total-highlight" style="background:${copy.softBg};border-top:1.5px solid ${copy.color};border-bottom:1.5px solid ${copy.color};">
                    <td class="f-idx" style="color:${copy.color};">9.</td>
                    <td class="f-lbl total-lbl" style="color:${copy.color};">
                      Total
                      ${
                        hasHelperLines
                          ? `<div class="sub-note-dark">${
                              data.arrearsAmount > 0
                                ? `Prev. Arrears (${escapeHtml(unpaidMonthsSummary)}): Rs ${data.arrearsAmount.toLocaleString()}`
                                : ''
                            }${
                              data.arrearsAmount > 0 && data.appliedLateFine > 0 ? ' &bull; ' : ''
                            }${
                              data.appliedLateFine > 0
                                ? `Incl. Late Fine: Rs ${data.appliedLateFine.toLocaleString()}`
                                : ''
                            }</div>`
                          : ''
                      }
                    </td>
                    <td class="f-val right mono total-amt" style="color:${copy.color};">Rs ${data.totalPayable.toLocaleString()}</td>
                  </tr>
                  <tr class="${isPaid ? 'received-highlight' : ''}">
                    <td class="f-idx">10.</td>
                    <td class="f-lbl">Received</td>
                    <td class="f-val right mono ${isPaid ? 'received-val' : 'muted-val'}">Rs ${data.receivedAmount.toLocaleString()}</td>
                  </tr>
                  <tr class="balance-row" style="background:${sb.bgColor};">
                    <td class="f-idx bal-top-cell" style="color:${sb.textColor};">11.</td>
                    <td class="f-lbl balance-lbl bal-top-cell" style="color:${sb.textColor};">
                      Balance
                      <span class="bal-tag" style="color:${sb.textColor};border-color:${sb.textColor}44;">${escapeHtml(sb.shortTag)}</span>
                    </td>
                    <td class="f-val right mono balance-val bal-top-cell" style="color:${sb.textColor};">${escapeHtml(sb.formatted)}</td>
                  </tr>
                  <tr class="balance-meta-row" style="background:${sb.bgColor};">
                    <td colspan="3" class="bal-meta-cell">
                      <div class="bal-meta-inner">
                        ${
                          showAfterDue
                            ? `<div class="bal-after-due"><span>After Due (+Rs ${data.lateFine.toLocaleString()} Fine):</span> <strong class="mono">Rs ${data.totalAfterDue.toLocaleString()}</strong></div>`
                            : ''
                        }
                        ${
                          data.advanceWalletCredit > 0
                            ? `<div class="bal-status-note" style="color:#047857;">Includes Rs ${data.advanceWalletCredit.toLocaleString()} Advance Credit on account.</div>`
                            : ''
                        }
                        <div class="bal-status-note" style="color:${palette.noteColor};">${escapeHtml(data.statusNote)}</div>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>

              ${
                data.arrearsAmount > 0
                  ? `<div class="arrears-notice-strip">Previous Fee Unpaid: <strong>${escapeHtml(unpaidMonthsSummary)}</strong> (Rs ${data.arrearsAmount.toLocaleString()}) &mdash; please clear with this challan.</div>`
                  : data.prevArrearsAmount > 0
                    ? `<div class="arrears-notice-strip memo">Previous Unpaid Fee: <strong>${escapeHtml(prevUnpaidMonthsSummary || 'Prior Month(s)')}</strong> (Rs ${data.prevArrearsAmount.toLocaleString()}) &bull; Total w/ Arrears: <strong>Rs ${data.combinedWithArrears.toLocaleString()}</strong></div>`
                    : ''
              }

              <div class="helpline-bar" style="border-left-color:${copy.color};">
                <div class="helpline-main">
                  <div class="helpline-left">
                    <span class="helpline-lbl">BLS Helpline:</span>
                    <span class="helpline-num mono">${escapeHtml(schoolPhone || 'N/A')}</span>
                  </div>
                  ${
                    bankInfo
                      ? `<div class="helpline-bank" title="${escapeHtml(bankInfo)}">${escapeHtml(bankInfo)}</div>`
                      : ''
                  }
                </div>
              </div>

              <div class="receipt-history">
                <div class="rh-title">Payment History (Last 5)</div>
                <table class="ph-table">
                  <thead>
                    <tr>
                      <th class="ph-date">Date</th>
                      <th class="ph-method">Method / Receipt</th>
                      <th class="ph-amt">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${historyRowsHtml}
                  </tbody>
                </table>
              </div>
            </div>

            <div class="col-bottom col-content">
              <div class="sig-row">
                <div class="sig-line">Accounts / Office Signature</div>
                <div class="sig-line">Cashier Stamp</div>
              </div>

              <div class="audit-footer">
                <div><strong>Printed By:</strong> ${escapeHtml(printedByLabel)}</div>
                <div class="audit-ts">Printed: ${escapeHtml(printedTimestamp)}</div>
              </div>
            </div>
          </div>
        `;
      }).join('<div class="a5-cut-divider"><span>&#9986; CUT (2 &times; A5)</span></div>');

      return `<div class="challan-page">${columnsHtml}</div>`;
    })
    .join('');

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>BLS 2-Part A5 Fee Challans - ${escapeHtml(monthYear)}</title>
        <style>
          @page { size: A4 landscape; margin: 4mm; }
          * { box-sizing: border-box; }
          body {
            margin: 0;
            font-family: Arial, Helvetica, sans-serif;
            color: #1e293b;
            background: #fff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .challan-page {
            display: grid;
            grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr);
            gap: 4px;
            page-break-after: always;
            break-after: page;
            padding: 1px;
            width: 100%;
            align-items: stretch;
          }
          .challan-page:last-child { page-break-after: auto; break-after: auto; }
          .a5-cut-divider {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .a5-cut-divider::before {
            content: '';
            position: absolute;
            top: 4px;
            bottom: 4px;
            left: 50%;
            border-left: 1.5px dashed #94a3b8;
          }
          .a5-cut-divider span {
            position: relative;
            background: #fff;
            color: #64748b;
            font-size: 7px;
            font-weight: 800;
            letter-spacing: 0.6px;
            writing-mode: vertical-rl;
            transform: rotate(180deg);
            padding: 6px 1px;
            white-space: nowrap;
          }
          .challan-col {
            position: relative;
            border: 1.5px solid #cbd5e1;
            border-radius: 10px;
            padding: 9px 11px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            height: 196mm;
            max-height: 198mm;
            overflow: hidden;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .challan-watermark {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%) rotate(-30deg);
            font-size: 86px;
            font-weight: 900;
            letter-spacing: 10px;
            text-transform: uppercase;
            white-space: nowrap;
            pointer-events: none;
            user-select: none;
            z-index: 0;
          }
          .col-content {
            position: relative;
            z-index: 1;
          }
          .col-banner {
            color: #ffffff;
            border-radius: 8px;
            padding: 8px 11px;
            display: flex;
            align-items: center;
            gap: 11px;
          }
          .logo-box {
            width: 44px;
            height: 44px;
            border-radius: 9px;
            background: #ffffff;
            padding: 3px;
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
          }
          .school-logo {
            width: 100%;
            height: 100%;
            object-fit: contain;
            display: block;
          }
          .banner-text {
            flex: 1;
            min-width: 0;
          }
          .school-title {
            font-size: 18px;
            font-weight: 900;
            letter-spacing: 0.2px;
            line-height: 1.1;
            word-break: break-word;
          }
          .school-period {
            font-size: 9px;
            font-weight: 700;
            opacity: 0.92;
            margin-top: 2px;
            letter-spacing: 0.5px;
            text-transform: uppercase;
          }
          .copy-badge-row {
            display: flex;
            align-items: center;
            gap: 6px;
            margin: 5px 0 4px 0;
          }
          .copy-badge {
            flex: 1;
            text-align: center;
            font-size: 9.5px;
            font-weight: 800;
            padding: 3.5px 8px;
            border-radius: 5px;
            letter-spacing: 0.7px;
          }
          .status-pill {
            font-size: 8.2px;
            font-weight: 800;
            padding: 3.5px 7px;
            border-radius: 5px;
            background: #0f172a;
            color: #fff;
            letter-spacing: 0.4px;
            white-space: nowrap;
          }
          .challan-submeta {
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-wrap: wrap;
            gap: 4px 8px;
            font-size: 8.8px;
            color: #475569;
            margin-bottom: 5px;
          }
          .due-group {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            flex-wrap: wrap;
            justify-content: flex-end;
          }
          .due-text { color: #B71C1C; font-weight: 800; }
          .overdue-pill {
            display: inline-block;
            padding: 1px 5px;
            border-radius: 4px;
            background: #FFF1F2;
            color: #BE123C;
            border: 1px solid #FECDD3;
            font-size: 7.4px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.3px;
            white-space: nowrap;
          }
          .paid-meta-pill {
            display: inline-block;
            padding: 1px 5px;
            border-radius: 4px;
            background: #ECFDF5;
            color: #047857;
            border: 1px solid #A7F3D0;
            font-size: 7.2px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.25px;
            white-space: nowrap;
          }
          .bal-top-cell {
            border-bottom: none !important;
            padding-top: 5.5px !important;
            padding-bottom: 2px !important;
          }
          .bal-meta-cell {
            border-bottom: none !important;
            padding: 0 7px 6px 26px !important;
          }
          .bal-meta-inner {
            border-top: 1px dashed rgba(15, 23, 42, 0.14);
            padding-top: 3px;
          }
          .bal-after-due {
            display: flex;
            justify-content: space-between;
            align-items: baseline;
            gap: 6px;
            font-size: 7.7px;
            font-weight: 700;
            color: #BE123C;
            line-height: 1.25;
            margin-bottom: 1.5px;
          }
          .bal-status-note {
            font-size: 7.3px;
            font-weight: 700;
            line-height: 1.25;
          }
          .helpline-bank {
            font-size: 7.1px;
            font-weight: 600;
            color: #334155;
            text-align: right;
            max-width: 55%;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          .mono { font-family: monospace; font-variant-numeric: tabular-nums; }
          .ledger-11-table {
            width: 100%;
            border-collapse: collapse;
            border: 1.5px solid #cbd5e1;
            font-size: 9.8px;
            margin-bottom: 6px;
          }
          .ledger-11-table td {
            padding: 4.5px 7px;
            border-bottom: 1px solid #e2e8f0;
            vertical-align: middle;
          }
          .ledger-11-table tr:last-child td { border-bottom: none; }
          .f-idx {
            width: 22px;
            font-size: 8.8px;
            font-weight: 800;
            color: #64748b;
            text-align: right;
            padding-right: 4px !important;
          }
          .f-lbl {
            width: 44%;
            font-weight: 700;
            color: #334155;
            font-size: 9.5px;
          }
          .f-val {
            font-weight: 600;
            color: #0f172a;
            font-size: 9.8px;
          }
          .reg-val { font-size: 10.6px; font-weight: 800; letter-spacing: 0.3px; }
          .stu-name-val { font-size: 10.5px; font-weight: 800; text-transform: uppercase; }
          .section-sep td { border-bottom: 1.5px solid #94a3b8 !important; }
          .sub-note { font-size: 7.6px; font-weight: 700; color: #2E7D32; margin-top: 1px; }
          .sub-note-dark { font-size: 7.6px; font-weight: 600; color: #475569; margin-top: 1px; }
          .total-lbl { font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; }
          .total-amt { font-size: 12.5px; font-weight: 900; }
          .received-highlight { background: #ECFDF5; }
          .received-val { color: #047857; font-weight: 800; }
          .balance-lbl { font-size: 10px; font-weight: 800; }
          .bal-tag {
            display: inline-block;
            margin-left: 4px;
            padding: 0.5px 4px;
            border: 1px solid;
            border-radius: 3px;
            font-size: 7px;
            font-weight: 800;
            text-transform: uppercase;
            vertical-align: middle;
            letter-spacing: 0.3px;
          }
          .balance-val { font-size: 11.5px; font-weight: 900; }
          .muted-val { color: #64748b; }
          .right { text-align: right !important; }
          .arrears-notice-strip {
            background: #fff1f2;
            border: 1px solid #fecdd3;
            border-left: 4px solid #be123c;
            border-radius: 5px;
            padding: 3.5px 7px;
            margin-bottom: 5px;
            font-size: 7.5px;
            line-height: 1.25;
            color: #9f1239;
          }
          .arrears-notice-strip.memo {
            background: #fffbeb;
            border-color: #fcd34d;
            border-left-color: #d97706;
            color: #92400e;
          }
          .helpline-bar {
            background: #f8fafc;
            border: 1px solid #cbd5e1;
            border-left-width: 4px;
            border-radius: 6px;
            padding: 4.5px 9px;
            margin-bottom: 7px;
          }
          .helpline-main {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            flex-wrap: wrap;
          }
          .helpline-left {
            display: inline-flex;
            align-items: baseline;
            gap: 5px;
            white-space: nowrap;
          }
          .helpline-lbl {
            font-size: 8.2px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.4px;
            color: #475569;
          }
          .helpline-num {
            font-size: 11px;
            font-weight: 900;
            color: #0f172a;
            letter-spacing: 0.25px;
          }
          .receipt-history {
            background: #ffffff;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            overflow: hidden;
            margin-bottom: 4px;
          }
          .rh-title {
            background: #f1f5f9;
            padding: 3px 7px;
            font-weight: 800;
            text-transform: uppercase;
            color: #334155;
            font-size: 7.6px;
            letter-spacing: 0.4px;
            border-bottom: 1px solid #cbd5e1;
          }
          .ph-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 7.9px;
          }
          .ph-table th {
            text-align: left;
            padding: 2.5px 6px;
            background: #f8fafc;
            color: #64748b;
            font-size: 7.2px;
            font-weight: 800;
            text-transform: uppercase;
            border-bottom: 1px solid #e2e8f0;
          }
          .ph-table td {
            padding: 2.8px 6px;
            border-bottom: 1px solid #f1f5f9;
            color: #334155;
          }
          .ph-table tr:last-child td { border-bottom: none; }
          .ph-date { width: 64px; white-space: nowrap; }
          .ph-method { font-weight: 600; }
          .ph-rec { color: #64748b; font-size: 7.2px; margin-left: 3px; }
          .ph-amt { text-align: right !important; font-weight: 800; color: #047857; white-space: nowrap; }
          .ph-empty { text-align: center; color: #94a3b8; font-style: italic; padding: 5px 6px !important; }
          .sig-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 14px;
            margin-top: 16px;
          }
          .sig-line {
            border-top: 1px solid #94a3b8;
            padding-top: 3px;
            text-align: center;
            font-size: 8px;
            color: #475569;
            text-transform: uppercase;
            font-weight: 700;
          }
          .audit-footer {
            margin-top: 6px;
            padding-top: 4px;
            border-top: 1px dashed #cbd5e1;
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            font-size: 7.6px;
            color: #475569;
          }
          .audit-ts {
            font-family: monospace;
            color: #64748b;
            font-size: 7.4px;
          }
        </style>
      </head>
      <body>
        ${pagesHtml}
        <script>
          setTimeout(function () { window.print(); }, 350);
        </script>
      </body>
    </html>
  `;
}

/**
 * Builds a structured payload for the Python & Client A4 Landscape 2-Part (2 x A5) Challan PDF engines.
 * Explicitly includes all 11 fields (`regNo`, `issueDate`, `studentName`, `fatherName`, `className`,
 * `tuitionFee`, `annualCharges`, `otherCharges`, `totalPayable`, `receivedAmount`, `signedBalance`)
 * plus `schoolPhone`, `schoolLogoUrl`, `schoolLogoDataUrl`, and `paymentHistory` (last 5).
 */
export function buildBulkChallanPythonPayload(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): Record<string, unknown> {
  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedBy = formatActorLabel(printedByName, printedByRole, actor);
  const schoolName = options.schoolName || 'BLS School System';
  const schoolPhone = resolveChallanSchoolPhone({
    schoolPhone: options.schoolPhone,
    tenantId: options.tenantId,
  });
  const bankInfo = resolveChallanBankInfo({
    bankInfo: options.bankInfo,
    tenantId: options.tenantId,
  });
  const schoolLogoUrl = resolveChallanSchoolLogoUrl({
    schoolLogoDataUrl: options.schoolLogoDataUrl,
    schoolLogoUrl: options.schoolLogoUrl,
    tenantId: options.tenantId,
  });
  const monthYear = options.monthYear;
  const dueDayOfMonth = options.dueDayOfMonth ?? 8;
  const dueDateOverride = (options.dueDateOverride || '').trim();
  const referenceDate = parseMonthYearToDate(monthYear);
  const issueDate = new Date().toLocaleDateString('en-GB');

  const challans = items.map((item) => {
    const data = resolveChallanData(item, options, actor, issueDate, referenceDate);

    return {
      challanNo: data.challanNo,
      issueDate: data.issueDate,
      monthYear: data.monthYear,
      dueDayOrdinal: data.dueDayOrdinal,
      dueDate: data.dueDateIso,
      studentId: data.studentId,
      regNo: data.regNo,
      studentName: data.studentName,
      fatherName: data.fatherName,
      className: data.className,
      contact: data.contact,
      schoolPhone,
      schoolLogoUrl,
      feeType: data.feeType,
      status: data.status || undefined,
      tuitionFee: data.tuitionFee,
      grossMonthly: data.grossMonthly,
      discountPolicy: data.discountPolicy,
      discountAmount: data.discountAmount,
      annualCharges: data.annualCharges,
      otherCharges: data.otherCharges,
      annualAndOther: data.annualAndOther,
      arrearsAmount: data.arrearsAmount,
      unpaidMonths: data.unpaidMonths,
      unpaidMonthsCount: data.unpaidMonthsCount,
      prevArrearsAmount: data.prevArrearsAmount,
      prevUnpaidMonths: data.prevUnpaidMonths,
      combinedWithArrears: data.combinedWithArrears,
      appliedLateFine: data.appliedLateFine,
      lateFine: data.lateFine,
      totalPayable: data.totalPayable,
      totalWithinDue: data.totalWithinDue,
      totalAfterDue: data.totalAfterDue,
      receivedAmount: data.receivedAmount,
      paid: data.receivedAmount,
      balance: data.balance,
      signedBalance: data.signedBalanceInfo.signedBalance,
      amountInWords: data.amountInWords,
      daysOverdue: data.daysOverdue,
      paidMethodLabel: data.paidMethodLabel || undefined,
      paidDateLabel: data.paidDateLabel || undefined,
      statusNote: data.statusNote,
      bankInfo: bankInfo || undefined,
      paymentHistory: data.paymentHistory,
      payments: data.paymentHistory,
      printedBy,
      receivedBy: data.receivedBy,
    };
  });

  return {
    schoolName,
    schoolPhone,
    schoolLogoUrl,
    ...(bankInfo ? { bankInfo } : {}),
    ...(options.schoolLogoDataUrl ? { logoDataUrl: options.schoolLogoDataUrl, schoolLogoDataUrl: options.schoolLogoDataUrl } : {}),
    monthYear,
    dueDayOfMonth,
    ...(dueDateOverride ? { dueDateOverride } : {}),
    orientation: 'landscape',
    paperSize: 'A4',
    printedBy,
    printedByName,
    printedByRole,
    receivedBy: options.receivedByName
      ? formatActorLabel(options.receivedByName, options.receivedByRole || actor.role, actor)
      : undefined,
    printedAt: new Date().toLocaleString('en-GB'),
    challans,
  };
}

/**
 * Generates and downloads a Landscape A4 2-Part (2 × A5) Challan PDF via the Python PDF engine
 * when online, or automatically via the client-side A4 PDF engine when offline.
 */
export async function downloadSmartBulk3PartChallanPdf(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions,
  filename?: string
): Promise<SmartPdfResult> {
  const safeMonth = (options.monthYear || 'challans')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const resolvedFilename = filename || `BLS_Challans_${safeMonth}.pdf`;
  if (items.length === 0) {
    return { ok: false, mode: 'failed', filename: resolvedFilename };
  }
  const payload = buildBulkChallanPythonPayload(items, options);
  return downloadSmartA4Pdf('challan', payload, resolvedFilename);
}

/**
 * Generates and downloads a Landscape A4 2-Part (2 × A5) Challan PDF via Python (online)
 * or the built-in client A4 PDF engine (offline).
 */
export async function tryDownloadBulk3PartChallanPythonPdf(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions,
  filename?: string
): Promise<boolean> {
  const result = await downloadSmartBulk3PartChallanPdf(items, options, filename);
  return result.ok;
}

/**
 * Prints the Landscape A4 2-Part (2 × A5) Class Challan batch safely using the zero-popup
 * print bridge (hidden offscreen iframe -> in-DOM @media print -> popup -> .html download),
 * returning full result metadata for accurate user feedback.
 */
export function printBulk3PartChallanSafely(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): PrintBridgeResult {
  if (items.length === 0) return { ok: false, method: 'blocked', reason: 'empty_items' };
  const html = buildBulk3PartChallanHtml(items, options);
  const safeMonth = (options.monthYear || 'challans')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  return printHtmlContentSafely(html, {
    title: `BLS 2-Part A5 Fee Challans - ${options.monthYear}`,
    downloadFallbackFilename: `BLS_Challans_${safeMonth}.html`,
  });
}

/**
 * Prints the Landscape A4 2-Part (2 × A5) Class Challan batch safely using a hidden offscreen
 * iframe on Desktop/Web (avoiding popup blockers), with inline, popup, and `.html` download fallbacks.
 */
export function openBulk3PartChallanPrintWindow(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): boolean {
  return printBulk3PartChallanSafely(items, options).ok;
}

export interface OfficialFeeMessageParams {
  kind: 'challan' | 'receipt';
  schoolName: string;
  studentName: string;
  regNo?: string;
  className?: string;
  fatherName?: string;
  periodLabel: string;
  referenceNo: string;
  status: string;
  totalFee: number;
  paidAmount: number;
  dueDate?: string;
  lateFine?: number;
  daysOverdue?: number;
  schoolPhone?: string;
  /** Unapplied student Advance Wallet Credit when the main voucher itself is settled at Rs 0. */
  advanceCredit?: number;
  /** Optional informational prior unpaid monthly arrears amount (never folded into single voucher total). */
  prevArrearsAmount?: number;
  /** Optional short labels for prior unpaid monthly arrears (e.g. ["Jan 2027"]). */
  prevUnpaidMonths?: string[];
  /** Strip WhatsApp bold `*` markers for clean mobile SMS delivery. */
  plainText?: boolean;
}

/**
 * Builds a respectful, official school Fee Challan / Receipt message
 * suitable for both WhatsApp and standard mobile SMS.
 */
export function buildOfficialFeeMessage(params: OfficialFeeMessageParams): string {
  const b = (text: string) => (params.plainText ? text : `*${text}*`);
  const docTitle = params.kind === 'receipt' ? 'Official Fee Receipt' : 'Official Fee Challan';
  const refLabel = params.kind === 'receipt' ? 'Receipt #' : 'Challan #';
  const statusUpper = (params.status || 'pending').toUpperCase();
  const statusLower = statusUpper.toLowerCase();
  const {
    advanceWalletCredit: extraAdvanceCredit,
    effectiveReceived: totalReceivedDisplay,
    messageBalanceText: balanceTag,
  } = resolveSignedChallanBalance(params.totalFee, params.paidAmount, params.advanceCredit || 0);

  const cleanReg = (params.regNo || '').trim();
  const studentLine = cleanReg && cleanReg !== 'N/A'
    ? `${params.studentName} (${cleanReg})`
    : params.studentName;
  const cleanFather = (params.fatherName || '').trim();
  const hasRealFather =
    Boolean(cleanFather) &&
    cleanFather !== '—' &&
    cleanFather !== 'N/A' &&
    cleanFather.toLowerCase() !== 'guardian';

  const lines: string[] = [
    'Assalam-o-Alaikum,',
    '',
    b(`${params.schoolName} — ${docTitle}`),
    `• Student: ${studentLine}`,
  ];
  if (hasRealFather) {
    lines.push(`• Father Name: ${cleanFather}`);
  }
  if (params.className && params.className.trim()) {
    lines.push(`• Class: ${params.className.trim()}`);
  }
  lines.push(
    `• Period: ${params.periodLabel}`,
    `• ${refLabel}: ${params.referenceNo}`,
    `• Status: ${statusUpper}${params.daysOverdue && params.daysOverdue > 0 && statusLower !== 'paid' ? ` (${params.daysOverdue}d Overdue)` : ''}`,
    `• Total Fee: Rs ${Math.round(sanitizeMoney(params.totalFee)).toLocaleString()}`,
    `• Received: Rs ${Math.round(sanitizeMoney(totalReceivedDisplay)).toLocaleString()}`,
    `• Balance: ${balanceTag}`
  );
  if (extraAdvanceCredit > 0) {
    lines.push(
      `• Advance Credit on Account: +Rs ${Math.round(extraAdvanceCredit).toLocaleString()}`
    );
  }

  const remainingDueAfterPaid = Math.max(
    0,
    roundMoney(sanitizeMoney(params.totalFee) - sanitizeMoney(params.paidAmount))
  );
  if (statusLower !== 'paid' && params.dueDate && remainingDueAfterPaid > 0) {
    lines.push(`• Due Date: ${params.dueDate}`);
    if (params.lateFine && params.lateFine > 0) {
      lines.push(`• After Due (+Rs ${Math.round(params.lateFine).toLocaleString()} Fine): Rs ${Math.round(remainingDueAfterPaid + params.lateFine).toLocaleString()}`);
    }
  }

  const prevArrears = roundMoney(sanitizeMoney(params.prevArrearsAmount));
  if (prevArrears > 0) {
    const monthsText =
      formatUnpaidMonthsSummary(params.prevUnpaidMonths) || 'prior month(s)';
    const formatRs = (amt: number) =>
      `Rs ${Math.round(sanitizeMoney(amt)).toLocaleString()}`;
    lines.push(
      `Note: Previous unpaid fee — ${monthsText} (${formatRs(prevArrears)}) is also pending.`
    );
  }

  lines.push('', getChallanStatusNote(statusLower));

  if (params.schoolPhone && params.schoolPhone.trim() && params.schoolPhone.trim() !== 'N/A') {
    lines.push('', `Helpline: ${params.schoolPhone.trim()}`);
  }
  lines.push('JazakAllah Khair,', `${params.schoolName} Accounts Office`);

  return lines.join('\n');
}

export function formatPdfShareFeedback(
  method: string | undefined,
  filename: string,
  hasPhone: boolean,
  opts?: { whatsAppOpened?: boolean; whatsAppReason?: string }
): { tone: 'success' | 'info' | 'warning'; message: string } {
  if (opts?.whatsAppOpened === false && method !== 'android_native_share' && method !== 'web_share_api') {
    const reasonHint =
      opts.whatsAppReason === 'popup_blocked'
        ? ' (pop-up blocked)'
        : opts.whatsAppReason === 'invalid_phone' || opts.whatsAppReason === 'missing_phone'
          ? ' (invalid/missing phone number)'
          : '';
    return {
      tone: 'warning',
      message: `PDF "${filename}" saved/downloaded, but WhatsApp could not open${reasonHint}. Message copied to clipboard — allow pop-ups or share manually.`,
    };
  }
  switch (method) {
    case 'android_native_share':
    case 'web_share_api':
      return {
        tone: 'success',
        message: `PDF "${filename}" attached and ready to send!`,
      };
    case 'tauri_saved_folder_wa_failed':
      return {
        tone: 'warning',
        message: `PDF "${filename}" saved in Downloads, but WhatsApp Web could not open automatically. Open WhatsApp manually and attach the PDF.`,
      };
    case 'download_wa_blocked':
      return {
        tone: 'warning',
        message:
          opts?.whatsAppReason === 'popup_blocked'
            ? `PDF "${filename}" downloaded, but WhatsApp could not open (pop-up blocked). Message copied to clipboard — allow pop-ups or share manually.`
            : `PDF "${filename}" downloaded, but WhatsApp failed to open. Message copied to clipboard — share manually.`,
      };
    case 'tauri_saved_folder_and_wa':
      return {
        tone: 'info',
        message: hasPhone
          ? `PDF "${filename}" saved in Downloads & WhatsApp Web opened. Please attach the PDF file in chat (WhatsApp Web cannot auto-attach local files).`
          : `PDF "${filename}" saved in Downloads & message copied to clipboard. Open WhatsApp and attach the PDF.`,
      };
    case 'download_and_wa_link':
      return {
        tone: 'info',
        message: `PDF "${filename}" downloaded & WhatsApp opened. Please attach the downloaded PDF in chat.`,
      };
    case 'download':
      return {
        tone: 'info',
        message: `PDF "${filename}" downloaded & official message copied! Share it on WhatsApp manually.`,
      };
    default:
      return {
        tone: 'success',
        message: `PDF "${filename}" prepared for sharing.`,
      };
  }
}
