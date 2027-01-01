/**
 * launchConfig.ts
 * ============================================================
 * Canonical Official Financial Launch & Optional Charge Schedule
 * stored per-tenant inside `saas_tenants.metadata.financeLaunch`.
 *
 * Defaults for the January 2027 fresh launch:
 *   - Official Financial Start Date: 2027-01-01 (January 2027)
 *   - Annual Charges: INACTIVE by default (Admin chooses collection month, e.g. Feb/Mar)
 *   - Other / Additional Charges: INACTIVE by default
 *
 * Pre-2027 fee records, expenses, and payment entries are excluded from
 * active dashboards, balances, and financial reports when filtering through
 * `isFeeRecordOnOrAfterLaunch` / `isExpenseOnOrAfterLaunch`.
 * ============================================================
 */

import type { Expense, FeeRecord, SaaSTenant } from '@/types';

export const BILLING_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export interface ScheduledChargeConfig {
  /** Whether Admin has explicitly activated this charge type for billing. */
  enabled: boolean;
  /** Target collection month (1 = January .. 12 = December), or null for any month when enabled. */
  collectionMonth: number | null;
  /** Target collection year (e.g. 2027). */
  collectionYear: number;
  /** Optional custom display label (used for Other / Additional Charges). */
  label?: string;
  /** Audit timestamp when Admin activated/updated this schedule. */
  updatedAt?: string;
  /** Actor name/role who last updated this schedule. */
  updatedBy?: string;
}

export interface FinanceLaunchConfig {
  /** ISO date YYYY-MM-DD from which financial operations officially start. */
  launchStartDate: string;
  /** Starting billing cycle month (1–12). Default: 1 (January). */
  startMonth: number;
  /** Starting billing cycle year. Default: 2027. */
  startYear: number;
  /** Optional Annual Charges collection schedule (INACTIVE by default). */
  annualCharges: ScheduledChargeConfig;
  /** Optional Other / Additional Charges collection schedule (INACTIVE by default). */
  otherCharges: ScheduledChargeConfig;
}

export const DEFAULT_FINANCE_LAUNCH_CONFIG: FinanceLaunchConfig = {
  launchStartDate: '2027-01-01',
  startMonth: 1,
  startYear: 2027,
  annualCharges: {
    enabled: false,
    collectionMonth: null,
    collectionYear: 2027,
  },
  otherCharges: {
    enabled: false,
    collectionMonth: null,
    collectionYear: 2027,
    label: 'Other Charges',
  },
};

function clampMonth(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  return rounded >= 1 && rounded <= 12 ? rounded : fallback;
}

function clampNullableMonth(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || value === 'all') {
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  return rounded >= 1 && rounded <= 12 ? rounded : null;
}

function clampYear(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  return rounded >= 2020 && rounded <= 2100 ? rounded : fallback;
}

/**
 * Resolves a month name ("January", "Jan", "feb") or 1-based number (1..12)
 * into a 1-based month number, or null if unrecognized.
 */
export function resolveMonthNumber(month: string | number | null | undefined): number | null {
  if (typeof month === 'number') {
    return Number.isFinite(month) && month >= 1 && month <= 12 ? Math.round(month) : null;
  }
  const raw = String(month || '').trim().toLowerCase();
  if (!raw) return null;
  const asNum = Number(raw);
  if (Number.isFinite(asNum) && asNum >= 1 && asNum <= 12 && /^\d+$/.test(raw)) {
    return Math.round(asNum);
  }
  const aliases: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };
  if (aliases[raw]) return aliases[raw];
  const prefix = raw.slice(0, 3);
  return aliases[prefix] || null;
}

export function getMonthNameFromNumber(month: number | null | undefined): string {
  if (!month || month < 1 || month > 12) return 'January';
  return BILLING_MONTH_NAMES[Math.round(month) - 1] || 'January';
}

export function normalizeFinanceLaunchConfig(raw: unknown): FinanceLaunchConfig {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const startYear = clampYear(obj.startYear, DEFAULT_FINANCE_LAUNCH_CONFIG.startYear);
  const startMonth = clampMonth(obj.startMonth, DEFAULT_FINANCE_LAUNCH_CONFIG.startMonth);
  const rawDate = typeof obj.launchStartDate === 'string' ? obj.launchStartDate.trim() : '';
  const launchStartDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate
    : `${startYear}-${String(startMonth).padStart(2, '0')}-01`;

  const rawAnnual =
    obj.annualCharges && typeof obj.annualCharges === 'object'
      ? (obj.annualCharges as Record<string, unknown>)
      : {};
  const rawOther =
    obj.otherCharges && typeof obj.otherCharges === 'object'
      ? (obj.otherCharges as Record<string, unknown>)
      : {};

  return {
    launchStartDate,
    startMonth,
    startYear,
    annualCharges: {
      enabled: rawAnnual.enabled === true,
      collectionMonth: clampNullableMonth(rawAnnual.collectionMonth),
      collectionYear: clampYear(rawAnnual.collectionYear, startYear),
      updatedAt: typeof rawAnnual.updatedAt === 'string' ? rawAnnual.updatedAt : undefined,
      updatedBy: typeof rawAnnual.updatedBy === 'string' ? rawAnnual.updatedBy : undefined,
    },
    otherCharges: {
      enabled: rawOther.enabled === true,
      collectionMonth: clampNullableMonth(rawOther.collectionMonth),
      collectionYear: clampYear(rawOther.collectionYear, startYear),
      label:
        typeof rawOther.label === 'string' && rawOther.label.trim()
          ? rawOther.label.trim()
          : 'Other Charges',
      updatedAt: typeof rawOther.updatedAt === 'string' ? rawOther.updatedAt : undefined,
      updatedBy: typeof rawOther.updatedBy === 'string' ? rawOther.updatedBy : undefined,
    },
  };
}

/**
 * Extracts the tenant's official financial launch & charge schedule configuration.
 * Always falls back safely to January 2027 with Annual & Other charges INACTIVE.
 */
export function getFinanceLaunchConfig(
  tenant?: Pick<SaaSTenant, 'metadata'> | null
): FinanceLaunchConfig {
  const meta = tenant?.metadata;
  const raw =
    meta && typeof meta === 'object'
      ? (meta as Record<string, unknown>).financeLaunch
      : undefined;
  return normalizeFinanceLaunchConfig(raw);
}

/**
 * Returns the active default billing cycle (`{ month: 'January', monthIndex: 0, year: '2027' }`).
 * If the system clock is earlier than the configured launch month (e.g. Dec 2026),
 * it automatically clamps forward to the launch starting month (January 2027).
 */
export function getEffectiveBillingCycle(
  tenant?: Pick<SaaSTenant, 'metadata'> | null,
  now: Date = new Date()
): { month: string; monthNumber: number; monthIndex: number; year: string; yearNumber: number } {
  const config = getFinanceLaunchConfig(tenant);
  const nowYear = now.getFullYear();
  const nowMonth = now.getMonth() + 1;
  const nowKey = nowYear * 100 + nowMonth;
  const launchKey = config.startYear * 100 + config.startMonth;

  if (nowKey < launchKey) {
    return {
      month: getMonthNameFromNumber(config.startMonth),
      monthNumber: config.startMonth,
      monthIndex: config.startMonth - 1,
      year: String(config.startYear),
      yearNumber: config.startYear,
    };
  }
  return {
    month: getMonthNameFromNumber(nowMonth),
    monthNumber: nowMonth,
    monthIndex: nowMonth - 1,
    year: String(nowYear),
    yearNumber: nowYear,
  };
}

/**
 * Returns the suggested default billing cycle for challan generation/printing,
 * applying the 25th-of-month advance window rule:
 *   - If `now >= launchStartDate` and `now.getDate() >= 25`, advances 1 calendar month
 *     (e.g., Jan 25 2027 -> Feb 2027, Dec 25 2027 -> Jan 2028) with `isAdvanceWindow: true`.
 *   - If `now < launchStartDate` (e.g., Dec 30 2026), clamps to the launch month (Jan 2027)
 *     and reports `isAdvanceWindow: now.getDate() >= 25`.
 */
export function getSuggestedChallanCycle(
  tenant?: Pick<SaaSTenant, 'metadata'> | null,
  now: Date = new Date()
): {
  month: string;
  monthNumber: number;
  monthIndex: number;
  year: string;
  yearNumber: number;
  isAdvanceWindow: boolean;
} {
  const config = getFinanceLaunchConfig(tenant);
  const effective = getEffectiveBillingCycle(tenant, now);
  const isAdvanceWindow = now.getDate() >= 25;
  const nowYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  if (nowYmd >= config.launchStartDate && isAdvanceWindow) {
    const nextMonthIndex = (effective.monthIndex + 1) % 12;
    const nextMonthNumber = nextMonthIndex + 1;
    const nextYearNumber = effective.yearNumber + (effective.monthIndex === 11 ? 1 : 0);
    return {
      month: getMonthNameFromNumber(nextMonthNumber),
      monthNumber: nextMonthNumber,
      monthIndex: nextMonthIndex,
      year: String(nextYearNumber),
      yearNumber: nextYearNumber,
      isAdvanceWindow: true,
    };
  }

  return {
    ...effective,
    isAdvanceWindow,
  };
}

/**
 * Returns the next `count` upcoming billing cycles starting from `getEffectiveBillingCycle`
 * (e.g., on Dec 30 2026 -> `['Jan 2027', 'Feb 2027', 'Mar 2027']`).
 */
export function getUpcomingChallanCycles(
  tenant?: Pick<SaaSTenant, 'metadata'> | null,
  count: number = 3,
  now: Date = new Date()
): Array<{
  month: string;
  monthNumber: number;
  monthIndex: number;
  year: string;
  yearNumber: number;
  label: string;
}> {
  const safeCount = Math.max(0, Math.floor(count));
  const start = getEffectiveBillingCycle(tenant, now);
  const cycles: Array<{
    month: string;
    monthNumber: number;
    monthIndex: number;
    year: string;
    yearNumber: number;
    label: string;
  }> = [];

  for (let i = 0; i < safeCount; i += 1) {
    const absoluteMonth = start.monthIndex + i;
    const monthIndex = absoluteMonth % 12;
    const monthNumber = monthIndex + 1;
    const yearNumber = start.yearNumber + Math.floor(absoluteMonth / 12);
    const month = getMonthNameFromNumber(monthNumber);
    const year = String(yearNumber);
    cycles.push({
      month,
      monthNumber,
      monthIndex,
      year,
      yearNumber,
      label: `${month.slice(0, 3)} ${year}`,
    });
  }

  return cycles;
}

/**
 * Returns true when a YYYY-MM-DD or ISO timestamp string is on or after launchStartDate.
 */
export function isDateOnOrAfterLaunch(
  dateStr: string | null | undefined,
  config: FinanceLaunchConfig = DEFAULT_FINANCE_LAUNCH_CONFIG
): boolean {
  const raw = String(dateStr || '').trim();
  if (!raw) return false;
  const ymd = raw.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return ymd >= config.launchStartDate;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return false;
  const formatted = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
  return formatted >= config.launchStartDate;
}

const DESCRIPTION_MONTH_YEAR_RE =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/i;

const ADVANCE_DESCRIPTION_CYCLE_RE =
  /\bAdvance\s+(?:Fee|Wallet\s+Credit|Credit)\s+for\s+([A-Za-z]+|\d{1,2})\s+(\d{4})\b/i;

/**
 * Checks whether a fee record looks like an advance deposit / Advance Credit entry.
 */
export function isAdvanceRecordLike(record: Partial<FeeRecord> | null | undefined): boolean {
  if (!record) return false;
  const monthLower = String(record.month || '').trim().toLowerCase();
  const voucherUpper = String(record.voucherNo || '').trim().toUpperCase();
  const descLower = String(record.description || '').trim().toLowerCase();
  return (
    monthLower.includes('advance') ||
    voucherUpper.startsWith('BLS-ADV') ||
    descLower.includes('advance wallet credit') ||
    descLower.includes('advance fee for ') ||
    descLower.includes('advance credit')
  );
}

/**
 * Resolves the target billing cycle (`{ month, year }`) for advance / Advance Credit records
 * using `targetMonth`/`targetYear`, description cycle tags, or `year` fallback.
 */
export function resolveAdvanceTargetCycle(
  record: Partial<FeeRecord> | null | undefined
): { month: number | null; year: number } | null {
  if (!record) return null;

  const rawTargetYear = (record as { targetYear?: string | number | null }).targetYear;
  const rawTargetMonth = (record as { targetMonth?: string | number | null }).targetMonth;
  const directTargetYear = Number(rawTargetYear);
  if (Number.isFinite(directTargetYear) && directTargetYear >= 2000 && directTargetYear <= 2100) {
    return {
      month: resolveMonthNumber(rawTargetMonth),
      year: Math.round(directTargetYear),
    };
  }

  const desc = String(record.description || '').trim();
  const explicitMatch = desc.match(ADVANCE_DESCRIPTION_CYCLE_RE);
  if (explicitMatch && explicitMatch[1] && explicitMatch[2]) {
    const parsedYear = Number(explicitMatch[2]);
    if (Number.isFinite(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100) {
      return {
        month: resolveMonthNumber(explicitMatch[1]),
        year: Math.round(parsedYear),
      };
    }
  }

  if (isAdvanceRecordLike(record)) {
    const descCycleMatch = desc.match(DESCRIPTION_MONTH_YEAR_RE);
    if (descCycleMatch && descCycleMatch[1] && descCycleMatch[2]) {
      const parsedMonth = resolveMonthNumber(descCycleMatch[1]);
      const parsedYear = Number(descCycleMatch[2]);
      if (parsedMonth !== null && Number.isFinite(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100) {
        return {
          month: parsedMonth,
          year: Math.round(parsedYear),
        };
      }
    }

    const yearNum = Number(record.year);
    if (Number.isFinite(yearNum) && yearNum >= 2000 && yearNum <= 2100) {
      return {
        month: resolveMonthNumber(rawTargetMonth),
        year: Math.round(yearNum),
      };
    }
  }

  return null;
}

/**
 * Returns true strictly for fee records belonging to the official launch cycle or later
 * (e.g., January 2027 onward). Pre-2027 dummy/historical records return false.
 *
 * Advance / Advance Credit records whose target billing cycle (`targetMonth`/`targetYear`
 * or description scope or year >= launch) is on or after the launch cycle stay visible
 * even when collected (`createdAt`) before `launchStartDate` (e.g., Dec 2026 for Jan/Feb 2027).
 */
export function isFeeRecordOnOrAfterLaunch(
  record: Partial<FeeRecord> | null | undefined,
  config: FinanceLaunchConfig = DEFAULT_FINANCE_LAUNCH_CONFIG
): boolean {
  if (!record) return false;
  const launchKey = config.startYear * 100 + config.startMonth;

  const advanceTarget = resolveAdvanceTargetCycle(record);
  if (advanceTarget) {
    if (advanceTarget.month !== null) {
      return advanceTarget.year * 100 + advanceTarget.month >= launchKey;
    }
    if (advanceTarget.year < config.startYear) return false;
    if (advanceTarget.year > config.startYear) return true;
    // Same year as launch with no explicit month: keep for Jan launch, else fall back to createdAt
    if (config.startMonth === 1) return true;
    if (record.createdAt) return isDateOnOrAfterLaunch(record.createdAt, config);
    return true;
  }

  const yearNum = Number(record.year);
  if (Number.isFinite(yearNum) && yearNum >= 2000 && yearNum <= 2100) {
    if (yearNum < config.startYear) return false;
    const monthNum = resolveMonthNumber(record.month);
    if (monthNum !== null) {
      return yearNum * 100 + monthNum >= launchKey;
    }
    // Special non-advance records (e.g. "Exit Settlement"): check year + date
    if (record.createdAt) {
      return isDateOnOrAfterLaunch(record.createdAt, config);
    }
    return yearNum >= config.startYear;
  }

  if (record.dueDate) return isDateOnOrAfterLaunch(record.dueDate, config);
  if (record.createdAt) return isDateOnOrAfterLaunch(record.createdAt, config);
  return false;
}

/**
 * Returns true strictly for expense entries recorded on or after launchStartDate.
 */
export function isExpenseOnOrAfterLaunch(
  expense: Partial<Expense> | null | undefined,
  config: FinanceLaunchConfig = DEFAULT_FINANCE_LAUNCH_CONFIG
): boolean {
  if (!expense) return false;
  if (expense.date) return isDateOnOrAfterLaunch(expense.date, config);
  if (expense.createdAt) return isDateOnOrAfterLaunch(expense.createdAt, config);
  return false;
}

type LaunchConfigOrTenant =
  | FinanceLaunchConfig
  | Pick<SaaSTenant, 'metadata'>
  | null
  | undefined;

function isFinanceLaunchConfig(value: unknown): value is FinanceLaunchConfig {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.launchStartDate === 'string' &&
    typeof obj.startMonth === 'number' &&
    typeof obj.startYear === 'number' &&
    Boolean(obj.annualCharges && typeof obj.annualCharges === 'object') &&
    Boolean(obj.otherCharges && typeof obj.otherCharges === 'object')
  );
}

function resolveLaunchConfig(configOrTenant: LaunchConfigOrTenant): FinanceLaunchConfig {
  if (!configOrTenant) return DEFAULT_FINANCE_LAUNCH_CONFIG;
  if (isFinanceLaunchConfig(configOrTenant)) {
    return configOrTenant;
  }
  return getFinanceLaunchConfig(configOrTenant);
}

/**
 * Filters fee records to strictly those on or after the configured financial launch cycle
 * (default: January 2027), preserving Dec-2026-created Advance Credits targeting 2027+.
 */
export function filterFeeRecordsByLaunch<T extends Partial<FeeRecord>>(
  records: readonly T[] | null | undefined,
  configOrTenant?: LaunchConfigOrTenant
): T[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  const config = resolveLaunchConfig(configOrTenant);
  return records.filter((record) => isFeeRecordOnOrAfterLaunch(record, config));
}

/**
 * Filters expense records to strictly those on or after the configured financial launch date
 * (default: 2027-01-01).
 */
export function filterExpensesByLaunch<T extends Partial<Expense>>(
  records: readonly T[] | null | undefined,
  configOrTenant?: LaunchConfigOrTenant
): T[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  const config = resolveLaunchConfig(configOrTenant);
  return records.filter((record) => isExpenseOnOrAfterLaunch(record, config));
}

/**
 * Returns true only if Admin has activated Annual Charges AND (no specific month
 * restriction is set OR the given month/year matches the scheduled collection month).
 */
export function isChargeActiveForCycle(
  charge: ScheduledChargeConfig,
  month: string | number,
  year: string | number
): boolean {
  if (!charge.enabled) return false;
  const y = Number(year);
  if (!Number.isFinite(y) || y !== charge.collectionYear) return false;
  if (charge.collectionMonth === null) return true;
  const m = resolveMonthNumber(month);
  return m === charge.collectionMonth;
}

export function isAnnualChargeActiveForCycle(
  config: FinanceLaunchConfig,
  month: string | number,
  year: string | number
): boolean {
  return isChargeActiveForCycle(config.annualCharges, month, year);
}

export function isOtherChargeActiveForCycle(
  config: FinanceLaunchConfig,
  month: string | number,
  year: string | number
): boolean {
  return isChargeActiveForCycle(config.otherCharges, month, year);
}

/**
 * Returns a short, crisp status badge string for a scheduled charge.
 * Example: "Inactive" | "Scheduled: Feb 2027" | "Active (2027)"
 */
export function formatScheduledChargeStatus(charge: ScheduledChargeConfig): string {
  if (!charge.enabled) return 'Inactive';
  if (charge.collectionMonth === null) {
    return `Active (${charge.collectionYear})`;
  }
  const shortMonth = getMonthNameFromNumber(charge.collectionMonth).slice(0, 3);
  return `Scheduled: ${shortMonth} ${charge.collectionYear}`;
}

export const PRE_LAUNCH_PURGE_MARKER_PREFIX = 'bls_finance_launch_purged_v2027_01_';

/**
 * One-time safe client cache & outbox cleanup per tenant for the January 2027 launch.
 * Removes ONLY pre-2027 financial data (`feeRecords`, `expenses`, `dailyClosings`,
 * fee notifications, stale ERP cache, and queued pre-2027 financial outbox mutations).
 * NEVER touches `users`, `classes`, `attendance`, credentials, sessions, or settings.
 */
export function purgePreLaunchFinancialCachesOnce(
  tenantId: string,
  config: FinanceLaunchConfig = DEFAULT_FINANCE_LAUNCH_CONFIG
): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  const safeTenantId = String(tenantId || '').trim();
  if (!safeTenantId || safeTenantId === 'platform-superadmin') return false;

  const markerKey = `${PRE_LAUNCH_PURGE_MARKER_PREFIX}${safeTenantId}`;
  try {
    if (window.localStorage.getItem(markerKey) === '1') return false;

    const filterKey = (key: string, keepFn: (row: Record<string, unknown>) => boolean) => {
      const raw = window.localStorage.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const kept = parsed.filter(
        (item) => item && typeof item === 'object' && keepFn(item as Record<string, unknown>)
      );
      window.localStorage.setItem(key, JSON.stringify(kept));
    };

    // 1. Operational financial collections (keep 2027+ rows only)
    for (const key of [
      `bls_device_${safeTenantId}_feeRecords`,
      'bls_device_feeRecords',
    ]) {
      filterKey(key, (row) => isFeeRecordOnOrAfterLaunch(row as Partial<FeeRecord>, config));
    }

    for (const key of [
      `bls_device_${safeTenantId}_expenses`,
      'bls_device_expenses',
    ]) {
      filterKey(key, (row) => isExpenseOnOrAfterLaunch(row as Partial<Expense>, config));
    }

    for (const key of [
      `bls_device_${safeTenantId}_dailyClosings`,
      'bls_device_dailyClosings',
    ]) {
      filterKey(key, (row) =>
        isDateOnOrAfterLaunch(String(row.date || row.createdAt || ''), config)
      );
    }

    // 2. Old fee reminders (preserve general / attendance notifications)
    for (const key of [
      `bls_device_${safeTenantId}_parentNotifications`,
      'bls_device_parentNotifications',
    ]) {
      filterKey(key, (row) => {
        if (row.type !== 'fee') return true;
        return isDateOnOrAfterLaunch(String(row.createdAt || ''), config);
      });
    }

    // 3. Stale ERP local cache bundle (will re-fetch cleanly from Supabase)
    window.localStorage.removeItem(`bls_erp_cache_${safeTenantId}`);

    // 4. Queued Supabase outbox mutations for pre-2027 financial rows (prevents resurrection!)
    for (const outboxKey of [
      `bls_supabase_outbox_v1_${safeTenantId}`,
      'bls_supabase_outbox_v1',
    ]) {
      const rawOutbox = window.localStorage.getItem(outboxKey);
      if (!rawOutbox) continue;
      const entries = JSON.parse(rawOutbox);
      if (!Array.isArray(entries)) continue;
      const keptEntries = entries.filter((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const e = entry as {
          resource?: string;
          item?: Record<string, unknown>;
          payload?: Record<string, unknown>;
        };
        const res = String(e.resource || '').toLowerCase();
        // OutboxEntry stores the record under `item`; keep `payload` fallback for legacy queues
        const record = e.item ?? e.payload ?? {};
        if (res === 'feerecords' || res === 'fee_records') {
          return isFeeRecordOnOrAfterLaunch(record as Partial<FeeRecord>, config);
        }
        if (res === 'expenses') {
          return isExpenseOnOrAfterLaunch(record as Partial<Expense>, config);
        }
        return true;
      });
      window.localStorage.setItem(outboxKey, JSON.stringify(keptEntries));
    }

    window.localStorage.setItem(markerKey, '1');
    return true;
  } catch {
    return false;
  }
}
