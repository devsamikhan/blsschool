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

/**
 * Returns true strictly for fee records belonging to the official launch cycle or later
 * (e.g., January 2027 onward). Pre-2027 dummy/historical records return false.
 */
export function isFeeRecordOnOrAfterLaunch(
  record: Partial<FeeRecord> | null | undefined,
  config: FinanceLaunchConfig = DEFAULT_FINANCE_LAUNCH_CONFIG
): boolean {
  if (!record) return false;
  const launchKey = config.startYear * 100 + config.startMonth;

  const yearNum = Number(record.year);
  if (Number.isFinite(yearNum) && yearNum >= 2000 && yearNum <= 2100) {
    if (yearNum < config.startYear) return false;
    const monthNum = resolveMonthNumber(record.month);
    if (monthNum !== null) {
      return yearNum * 100 + monthNum >= launchKey;
    }
    // Special records like "Advance Credit" or "Exit Settlement": check year + date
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
        const e = entry as { resource?: string; payload?: Record<string, unknown> };
        const res = String(e.resource || '').toLowerCase();
        const payload = e.payload || {};
        if (res === 'feerecords' || res === 'fee_records') {
          return isFeeRecordOnOrAfterLaunch(payload as Partial<FeeRecord>, config);
        }
        if (res === 'expenses') {
          return isExpenseOnOrAfterLaunch(payload as Partial<Expense>, config);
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
