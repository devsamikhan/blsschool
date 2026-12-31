import type { RealtimeChannel } from '@supabase/supabase-js';
import { roundMoney, sanitizeMoney, todayLocalYmd } from '@/lib/financeEngine';
import {
  getFinanceLaunchConfig,
  isDateOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
  resolveMonthNumber,
  type FinanceLaunchConfig,
} from '@/lib/finance/launchConfig';
import { getSupabaseClient } from '@/lib/supabase/client';
import {
  getEffectiveTenantStatus,
  getTenantRecordById,
  SUPERADMIN_TENANT_ID,
} from '@/lib/saas/tenantManager';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  assertActivePermission,
  assertActiveRoleOrHeadless,
  hasUserPermission,
} from '@/lib/security/rbacEngine';
import type { Expense, FeeRecord, User } from '@/types';
import {
  hasAccountingPermission,
  type AccountingAuditLog,
  type AccountingPeriod,
  type AccountingSettings,
  type BankAccount,
  type BankReconciliation,
  type BankTransaction,
  type Budget,
  type BudgetLine,
  type ChartOfAccount,
  type DepreciationEntry,
  type ExpenseEntry,
  type ExpensePaymentMethod,
  type FeeInvoice,
  type FeeInvoiceItem,
  type FeeStructure,
  type FinancialStatementsResponse,
  type FiscalYear,
  type FixedAsset,
  type IncomeEntry,
  type JournalEntry,
  type JournalLine,
  type Payment,
  type PaymentAllocation,
  type PaymentMethod,
  type PayrollItem,
  type PayrollRun,
  type PeriodStatus,
  type Refund,
  type StudentFeeHistoryPayment,
  type StudentFeeHistoryResponse,
  type Vendor,
  type VendorBill,
  type VendorPayment,
} from './erpTypes';
import {
  buildDefaultCoa,
  computeFinancialStatementsFromLedger,
  type JournalLineInput,
  validateJournalLines,
} from './ledgerEngine';

// ============================================================================
// 1. Bundle & Cache Types
// ============================================================================

export interface ErpAccountingBundle {
  settings: AccountingSettings | null;
  fiscalYears: FiscalYear[];
  periods: AccountingPeriod[];
  accounts: ChartOfAccount[];
  journalEntries: JournalEntry[];
  journalLines: JournalLine[];
  feeStructures: FeeStructure[];
  feeInvoices: FeeInvoice[];
  feeInvoiceItems?: FeeInvoiceItem[];
  payments: Payment[];
  paymentAllocations?: PaymentAllocation[];
  refunds: Refund[];
  vendors: Vendor[];
  vendorBills: VendorBill[];
  vendorPayments: VendorPayment[];
  incomeEntries: IncomeEntry[];
  expenseEntries: ExpenseEntry[];
  bankAccounts: BankAccount[];
  bankTransactions: BankTransaction[];
  bankReconciliations: BankReconciliation[];
  payrollRuns: PayrollRun[];
  payrollItems: PayrollItem[];
  assets: FixedAsset[];
  depreciationEntries: DepreciationEntry[];
  budgets: Budget[];
  budgetLines: BudgetLine[];
  auditLogs: AccountingAuditLog[];
}

const CACHE_KEY_PREFIX = 'bls_erp_cache_';

function getCacheKey(tenantId: string): string {
  return `${CACHE_KEY_PREFIX}${tenantId}`;
}

function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function todayIso(): string {
  return todayLocalYmd();
}

function nowIso(): string {
  return new Date().toISOString();
}

function getActiveAuthUserFromStorage(): Partial<User> | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('bls_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Partial<User>) : null;
  } catch {
    return null;
  }
}

function assertErpTenantWritable(tenantId: string): void {
  if (!tenantId || tenantId === SUPERADMIN_TENANT_ID) return;
  const tenant = getTenantRecordById(tenantId);
  const effectiveStatus = getEffectiveTenantStatus(tenant);
  if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
    throw new Error(
      `Tenant "${tenantId}" is ${effectiveStatus}. Accounting write mutations are blocked.`
    );
  }
}

const EXPENSE_APPROVER_ROLES = new Set<string>(['admin', 'principal', 'superadmin']);

function isHeadlessTestRuntime(): boolean {
  try {
    if (typeof process !== 'undefined' && process.env) {
      if (process.env.VITEST || process.env.NODE_ENV === 'test') return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function hasSealedSessionToken(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return Boolean(localStorage.getItem('bls_session'));
  } catch {
    return false;
  }
}

function assertExpenseReviewerAuthorized(
  tenantId: string,
  createdBy: string | null | undefined,
  reviewerId: string
): void {
  const cleanReviewer = String(reviewerId || '').trim();
  if (!cleanReviewer) {
    throw new Error('Approver/reviewer identity is required.');
  }
  const cleanCreator = String(createdBy || '').trim().toLowerCase();
  const cleanReviewerLower = cleanReviewer.toLowerCase();
  if (cleanCreator && cleanCreator === cleanReviewerLower) {
    throw new Error('Maker-Checker violation: Expense creator cannot approve or reject their own entry.');
  }

  const users = reactiveStore.getCollection<User>('users', tenantId);
  const matchesIdentity = (u: Partial<User>, targetLower: string): boolean =>
    [u.id, u.schoolId, u.name]
      .filter(Boolean)
      .some((v) => String(v).trim().toLowerCase() === targetLower);

  const activeUser = getActiveAuthUserFromStorage();
  if (activeUser) {
    if (activeUser.status === 'inactive' || activeUser.isArchived) {
      throw new Error('Access denied: Active reviewer account is inactive or archived.');
    }
    if (!activeUser.role || !EXPENSE_APPROVER_ROLES.has(String(activeUser.role).toLowerCase())) {
      throw new Error('Access denied: Only Admin, Principal, or SuperAdmin can approve or reject expenses.');
    }
    if (cleanCreator && matchesIdentity(activeUser, cleanCreator)) {
      throw new Error('Maker-Checker violation: Active reviewer cannot approve or reject their own expense.');
    }

    const reviewerRecord = users.find(
      (u) => matchesIdentity(u, cleanReviewerLower) || (activeUser.id && u.id === activeUser.id)
    );
    if (!reviewerRecord) {
      if (hasSealedSessionToken() || !isHeadlessTestRuntime()) {
        throw new Error('Access denied: Reviewer account record not found for active session.');
      }
      return;
    }
    if (reviewerRecord.status === 'inactive' || reviewerRecord.isArchived) {
      throw new Error('Access denied: Reviewer account is inactive or archived.');
    }
    if (!EXPENSE_APPROVER_ROLES.has(String(reviewerRecord.role || '').toLowerCase())) {
      throw new Error('Access denied: Only Admin, Principal, or SuperAdmin can approve or reject expenses.');
    }
    if (cleanCreator && matchesIdentity(reviewerRecord, cleanCreator)) {
      throw new Error('Maker-Checker violation: Expense creator cannot approve or reject their own entry.');
    }
    return;
  }

  // Headless verification when reviewerId matches a stored user record
  const reviewerRecord = users.find((u) => matchesIdentity(u, cleanReviewerLower));
  if (reviewerRecord) {
    if (reviewerRecord.status === 'inactive' || reviewerRecord.isArchived) {
      throw new Error('Access denied: Reviewer account is inactive or archived.');
    }
    if (!EXPENSE_APPROVER_ROLES.has(String(reviewerRecord.role || '').toLowerCase())) {
      throw new Error('Access denied: Only Admin, Principal, or SuperAdmin can approve or reject expenses.');
    }
    if (cleanCreator && matchesIdentity(reviewerRecord, cleanCreator)) {
      throw new Error('Maker-Checker violation: Expense creator cannot approve or reject their own entry.');
    }
  }
}

function buildDefaultSettings(tenantId: string): AccountingSettings {
  const now = nowIso();
  return {
    id: `set-${tenantId}`,
    tenant_id: tenantId,
    base_currency: 'PKR',
    accounting_basis: 'accrual',
    fiscal_year_start_month: 7,
    invoice_prefix: 'INV',
    receipt_prefix: 'RCP',
    journal_prefix: 'JE',
    expense_approval_threshold: 25000,
    require_journal_approval: false,
    created_at: now,
    updated_at: now,
  };
}

function buildDefaultFiscalAndPeriods(tenantId: string): {
  fiscalYears: FiscalYear[];
  periods: AccountingPeriod[];
} {
  const now = nowIso();
  const year = new Date().getFullYear();
  const fyId = `fy-${tenantId}-${year}`;
  const fiscalYears: FiscalYear[] = [
    {
      id: fyId,
      tenant_id: tenantId,
      name: `FY ${year}`,
      start_date: `${year}-01-01`,
      end_date: `${year}-12-31`,
      status: 'open',
      closed_by: null,
      closed_at: null,
      created_at: now,
      updated_at: now,
    },
  ];

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const periods: AccountingPeriod[] = monthNames.map((m, idx) => {
    const monthNum = idx + 1;
    const mm = String(monthNum).padStart(2, '0');
    const lastDay = new Date(year, monthNum, 0).getDate();
    return {
      id: `per-${tenantId}-${year}-${mm}`,
      tenant_id: tenantId,
      fiscal_year_id: fyId,
      name: `${m} ${year}`,
      period_number: monthNum,
      start_date: `${year}-${mm}-01`,
      end_date: `${year}-${mm}-${String(lastDay).padStart(2, '0')}`,
      status: 'open',
      closed_by: null,
      closed_at: null,
      created_at: now,
      updated_at: now,
    };
  });

  return { fiscalYears, periods };
}

function createEmptyBundle(tenantId: string): ErpAccountingBundle {
  const { fiscalYears, periods } = buildDefaultFiscalAndPeriods(tenantId);
  return {
    settings: buildDefaultSettings(tenantId),
    fiscalYears,
    periods,
    accounts: buildDefaultCoa(tenantId),
    journalEntries: [],
    journalLines: [],
    feeStructures: [],
    feeInvoices: [],
    feeInvoiceItems: [],
    payments: [],
    paymentAllocations: [],
    refunds: [],
    vendors: [],
    vendorBills: [],
    vendorPayments: [],
    incomeEntries: [],
    expenseEntries: [],
    bankAccounts: [],
    bankTransactions: [],
    bankReconciliations: [],
    payrollRuns: [],
    payrollItems: [],
    assets: [],
    depreciationEntries: [],
    budgets: [],
    budgetLines: [],
    auditLogs: [],
  };
}

function readCachedBundle(tenantId: string): ErpAccountingBundle | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(getCacheKey(tenantId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ErpAccountingBundle>;
    if (!parsed || typeof parsed !== 'object') return null;
    const base = createEmptyBundle(tenantId);
    return {
      ...base,
      ...parsed,
      accounts: Array.isArray(parsed.accounts) && parsed.accounts.length > 0 ? parsed.accounts : base.accounts,
    };
  } catch {
    return null;
  }
}

function writeCachedBundle(tenantId: string, bundle: ErpAccountingBundle): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(getCacheKey(tenantId), JSON.stringify(bundle));
  } catch {
    // Ignore quota exceeded errors in browser storage
  }
}

const ERP_MONTH_YEAR_RE =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/gi;
const ERP_ISO_YM_RE = /\b(20\d{2})-(0[1-9]|1[0-2])\b/g;
const ERP_ADVANCE_YEAR_RE = /\bAdvance(?:\s+Credit|\s+Fee)?\s+(\d{4})\b/gi;

function textHasCycleOnOrAfterLaunch(
  text: string | null | undefined,
  config: FinanceLaunchConfig
): boolean {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const launchKey = config.startYear * 100 + config.startMonth;

  for (const match of raw.matchAll(ERP_MONTH_YEAR_RE)) {
    const m = resolveMonthNumber(match[1]);
    const y = Number(match[2]);
    if (m !== null && Number.isFinite(y) && y * 100 + m >= launchKey) {
      return true;
    }
  }
  for (const match of raw.matchAll(ERP_ISO_YM_RE)) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    if (Number.isFinite(y) && Number.isFinite(m) && y * 100 + m >= launchKey) {
      return true;
    }
  }
  for (const match of raw.matchAll(ERP_ADVANCE_YEAR_RE)) {
    const y = Number(match[1]);
    if (Number.isFinite(y) && y >= 2000 && y <= 2100) {
      if (y > config.startYear) return true;
      if (y === config.startYear && config.startMonth === 1) return true;
    }
  }
  return false;
}

export function filterBundleByLaunch(
  tenantId: string,
  bundle: ErpAccountingBundle
): ErpAccountingBundle {
  const launchConfig = getFinanceLaunchConfig(getTenantRecordById(tenantId));

  // Index ALL operational fee records (monthly, annual, admission, other, AND advance)
  // whose billing or target cycle is on or after the official launch cycle, so payments
  // collected before launchStartDate (e.g. Dec 2026 for Jan 2027) remain visible in GL.
  const operationalFees = reactiveStore.getCollection<FeeRecord>('feeRecords', tenantId);
  const keptOpFeeIds = new Set<string>();
  const keptOpFeeVouchers = new Set<string>();
  const keptOpFeePaymentKeys = new Set<string>();
  for (const f of operationalFees) {
    if (!f || f.isDeleted) continue;
    if (!isFeeRecordOnOrAfterLaunch(f, launchConfig)) continue;
    if (f.id) keptOpFeeIds.add(f.id);
    if (f.voucherNo) keptOpFeeVouchers.add(String(f.voucherNo).trim().toUpperCase());
    for (const p of f.payments ?? []) {
      if (p.receiptNo) keptOpFeeVouchers.add(String(p.receiptNo).trim().toUpperCase());
      if (f.id) {
        if (p.id) {
          keptOpFeePaymentKeys.add(`op-fee-${p.id}-${f.id}`);
          keptOpFeePaymentKeys.add(`op-fee-apply-adv-${p.id}-${f.id}`);
        }
        if (p.receiptNo) {
          keptOpFeePaymentKeys.add(`op-fee-${p.receiptNo}-${f.id}`);
          keptOpFeePaymentKeys.add(`op-fam-${p.receiptNo}-${f.id}`);
          keptOpFeePaymentKeys.add(`op-fam-adv-${p.receiptNo}-${f.id}`);
          keptOpFeePaymentKeys.add(`op-fee-adv-${p.receiptNo}-${f.id}`);
          keptOpFeePaymentKeys.add(`op-fee-apply-adv-${p.receiptNo}-${f.id}`);
        }
      }
    }
  }

  const advanceCoaIds = new Set(
    bundle.accounts.filter((a) => a.code === '2120').map((a) => a.id)
  );
  const linesByJeId = new Map<string, JournalLine[]>();
  for (const jl of bundle.journalLines) {
    const bucket = linesByJeId.get(jl.journal_entry_id);
    if (bucket) bucket.push(jl);
    else linesByJeId.set(jl.journal_entry_id, [jl]);
  }

  const keptInvoices = bundle.feeInvoices.filter((inv) =>
    isDateOnOrAfterLaunch(inv.issue_date || inv.created_at, launchConfig)
  );
  const keptInvoiceIds = new Set(keptInvoices.map((inv) => inv.id));
  const paymentIdsLinkedToKeptInvoices = new Set(
    (bundle.paymentAllocations ?? [])
      .filter((a) => keptInvoiceIds.has(a.invoice_id))
      .map((a) => a.payment_id)
  );

  const isKeptLaunchFeeJournalEntry = (je: JournalEntry): boolean => {
    if (je.source_id && keptOpFeeIds.has(je.source_id)) return true;
    if (je.idempotency_key && keptOpFeePaymentKeys.has(je.idempotency_key)) return true;
    const refUpper = String(je.reference || '').trim().toUpperCase();
    if (refUpper && keptOpFeeVouchers.has(refUpper)) return true;

    const jeLines = linesByJeId.get(je.id) ?? [];
    const isFeeOrAdvanceJe =
      je.source_type === 'fee_payment' ||
      je.source_type === 'fee_advance' ||
      je.source_type === 'fee_advance_applied' ||
      refUpper.startsWith('BLS-ADV') ||
      String(je.description || '').toLowerCase().includes('advance') ||
      jeLines.some((jl) => advanceCoaIds.has(jl.account_id));

    if (!isFeeOrAdvanceJe) return false;
    return (
      textHasCycleOnOrAfterLaunch(je.description, launchConfig) ||
      textHasCycleOnOrAfterLaunch(je.reference, launchConfig) ||
      jeLines.some((jl) => textHasCycleOnOrAfterLaunch(jl.description, launchConfig))
    );
  };

  const keptJeIds = new Set<string>();
  for (const je of bundle.journalEntries) {
    if (
      isDateOnOrAfterLaunch(je.entry_date || je.created_at, launchConfig) ||
      isKeptLaunchFeeJournalEntry(je)
    ) {
      keptJeIds.add(je.id);
    }
  }

  // Keep reversals tied to retained journal entries so balances remain accurate
  for (const je of bundle.journalEntries) {
    if (keptJeIds.has(je.id)) continue;
    if (
      je.source_type === 'reversal' &&
      ((je.reversal_of_id && keptJeIds.has(je.reversal_of_id)) ||
        (je.source_id && keptJeIds.has(je.source_id)))
    ) {
      keptJeIds.add(je.id);
    }
  }

  const keptPayments = bundle.payments.filter((p) => {
    if (isDateOnOrAfterLaunch(p.payment_date || p.created_at, launchConfig)) return true;
    if (p.journal_entry_id && keptJeIds.has(p.journal_entry_id)) return true;
    if (paymentIdsLinkedToKeptInvoices.has(p.id)) return true;
    const refUpper = String(p.reference || '').trim().toUpperCase();
    if (refUpper && keptOpFeeVouchers.has(refUpper)) return true;
    if (p.unallocated_amount > 0) {
      return (
        textHasCycleOnOrAfterLaunch(p.reference, launchConfig) ||
        textHasCycleOnOrAfterLaunch(p.notes, launchConfig)
      );
    }
    return false;
  });

  // Ensure any JE referenced by a kept payment is also retained
  for (const p of keptPayments) {
    if (p.journal_entry_id) keptJeIds.add(p.journal_entry_id);
  }

  const keptJournalEntries = bundle.journalEntries.filter((je) => keptJeIds.has(je.id));
  const keptPaymentIds = new Set(keptPayments.map((p) => p.id));
  const keptPayrollRuns = bundle.payrollRuns.filter((run) =>
    isDateOnOrAfterLaunch(run.run_date || run.created_at, launchConfig)
  );
  const keptPayrollRunIds = new Set(keptPayrollRuns.map((run) => run.id));

  return {
    ...bundle,
    journalEntries: keptJournalEntries,
    journalLines: bundle.journalLines.filter((jl) => keptJeIds.has(jl.journal_entry_id)),
    feeInvoices: keptInvoices,
    feeInvoiceItems: (bundle.feeInvoiceItems ?? []).filter((item) =>
      keptInvoiceIds.has(item.invoice_id)
    ),
    payments: keptPayments,
    paymentAllocations: (bundle.paymentAllocations ?? []).filter((a) =>
      keptPaymentIds.has(a.payment_id)
    ),
    refunds: bundle.refunds.filter((r) =>
      isDateOnOrAfterLaunch(r.refund_date || r.created_at, launchConfig)
    ),
    vendorBills: bundle.vendorBills.filter((b) =>
      isDateOnOrAfterLaunch(b.bill_date || b.created_at, launchConfig)
    ),
    vendorPayments: bundle.vendorPayments.filter((vp) =>
      isDateOnOrAfterLaunch(vp.payment_date || vp.created_at, launchConfig)
    ),
    incomeEntries: bundle.incomeEntries.filter((inc) =>
      isDateOnOrAfterLaunch(inc.income_date || inc.created_at, launchConfig)
    ),
    expenseEntries: bundle.expenseEntries.filter((exp) =>
      isDateOnOrAfterLaunch(exp.expense_date || exp.created_at, launchConfig)
    ),
    bankTransactions: bundle.bankTransactions.filter(
      (tx) =>
        isDateOnOrAfterLaunch(tx.tx_date || tx.created_at, launchConfig) ||
        Boolean(tx.journal_entry_id && keptJeIds.has(tx.journal_entry_id))
    ),
    bankReconciliations: bundle.bankReconciliations.filter((rec) =>
      isDateOnOrAfterLaunch(rec.statement_date || rec.created_at, launchConfig)
    ),
    payrollRuns: keptPayrollRuns,
    payrollItems: bundle.payrollItems.filter((item) => keptPayrollRunIds.has(item.payroll_run_id)),
    auditLogs: bundle.auditLogs.filter((log) =>
      isDateOnOrAfterLaunch(log.created_at, launchConfig)
    ),
  };
}

function getOrInitLocalBundle(tenantId: string): ErpAccountingBundle {
  const existing = readCachedBundle(tenantId);
  if (existing) return existing;
  const fresh = createEmptyBundle(tenantId);
  writeCachedBundle(tenantId, fresh);
  return fresh;
}

function updateLocalBundle(
  tenantId: string,
  updater: (bundle: ErpAccountingBundle) => ErpAccountingBundle
): ErpAccountingBundle {
  const current = getOrInitLocalBundle(tenantId);
  const next = updater(current);
  writeCachedBundle(tenantId, next);
  return next;
}

async function resolveCoaAccountId(
  tenantId: string,
  code: string,
  fallbackId?: string | null
): Promise<string> {
  if (fallbackId) return fallbackId;
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data } = await supabase
      .from('chart_of_accounts')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('code', code)
      .limit(1)
      .maybeSingle();
    if (data?.id) return String(data.id);
  }
  const bundle = getOrInitLocalBundle(tenantId);
  const found = bundle.accounts.find((a) => a.code === code);
  if (found) return found.id;
  throw new Error(`Chart of Accounts head ${code} not found for tenant ${tenantId}.`);
}

async function resolveCashOrBankCoaId(
  tenantId: string,
  paymentMethod: 'cash' | 'bank' | 'online' | 'cheque' | 'payable',
  bankAccountId?: string | null
): Promise<string> {
  if (paymentMethod === 'payable') {
    return resolveCoaAccountId(tenantId, '2130');
  }
  if (paymentMethod === 'cash') {
    return resolveCoaAccountId(tenantId, '1110');
  }
  if (bankAccountId) {
    const supabase = getSupabaseClient();
    if (supabase) {
      const { data } = await supabase
        .from('bank_accounts')
        .select('coa_account_id')
        .eq('tenant_id', tenantId)
        .eq('id', bankAccountId)
        .maybeSingle();
      if (data?.coa_account_id) return String(data.coa_account_id);
    } else {
      const bundle = getOrInitLocalBundle(tenantId);
      const bank = bundle.bankAccounts.find((b) => b.id === bankAccountId);
      if (bank?.coa_account_id) return bank.coa_account_id;
    }
  }
  return resolveCoaAccountId(tenantId, '1120');
}

async function resolveOptionalCoaAccountId(
  tenantId: string,
  codes: readonly string[]
): Promise<string | null> {
  if (codes.length === 0) return null;
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data } = await supabase
      .from('chart_of_accounts')
      .select('id, code, is_active')
      .eq('tenant_id', tenantId)
      .in('code', [...codes]);
    if (Array.isArray(data)) {
      for (const code of codes) {
        const hit = data.find(
          (row) => row.code === code && row.is_active !== false && row.id
        );
        if (hit?.id) return String(hit.id);
      }
    }
    return null;
  }
  const bundle = getOrInitLocalBundle(tenantId);
  for (const code of codes) {
    const found = bundle.accounts.find((a) => a.code === code && a.is_active !== false);
    if (found) return found.id;
  }
  return null;
}

function nextSequenceNo(
  prefix: string,
  existingCount: number,
  existingDocs?: readonly (string | null | undefined)[]
): string {
  let maxSeq = Math.max(0, existingCount);
  if (existingDocs && existingDocs.length > 0) {
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escapedPrefix}-(\\d+)$`, 'i');
    for (const doc of existingDocs) {
      if (!doc) continue;
      const m = String(doc).trim().match(regex);
      if (m?.[1]) {
        const parsed = Number.parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }
  }
  const seq = String(maxSeq + 1).padStart(5, '0');
  return `${prefix}-${seq}`;
}

// ============================================================================
// 2. Parallel Bundle Loader + Realtime Sync
// ============================================================================

/**
 * Loads the complete ERP accounting bundle for a tenant in parallel,
 * seeding default Chart of Accounts & fiscal periods when empty, caching in
 * localStorage, and falling back to local cache when offline or in tests.
 */
export async function fetchAccountingBundle(tenantId: string): Promise<ErpAccountingBundle> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return getOrInitLocalBundle(tenantId);
  }

  try {
    const { data: coaProbe, error: probeError } = await supabase
      .from('chart_of_accounts')
      .select('id')
      .eq('tenant_id', tenantId)
      .limit(1);

    if (probeError) {
      throw probeError;
    }

    if (!coaProbe || coaProbe.length === 0) {
      const { error: seedError } = await supabase.rpc('seed_tenant_accounting_defaults', {
        p_tenant_id: tenantId,
      });
      if (seedError) {
        throw seedError;
      }
    }

    const [
      settingsRes,
      fiscalYearsRes,
      periodsRes,
      accountsRes,
      journalEntriesRes,
      journalLinesRes,
      feeStructuresRes,
      feeInvoicesRes,
      feeInvoiceItemsRes,
      paymentsRes,
      paymentAllocationsRes,
      refundsRes,
      vendorsRes,
      vendorBillsRes,
      vendorPaymentsRes,
      incomeEntriesRes,
      expenseEntriesRes,
      bankAccountsRes,
      bankTransactionsRes,
      bankReconciliationsRes,
      payrollRunsRes,
      payrollItemsRes,
      assetsRes,
      depreciationEntriesRes,
      budgetsRes,
      budgetLinesRes,
      auditLogsRes,
    ] = await Promise.all([
      supabase.from('accounting_settings').select('*').eq('tenant_id', tenantId).maybeSingle(),
      supabase.from('fiscal_years').select('*').eq('tenant_id', tenantId).order('start_date', { ascending: false }),
      supabase.from('accounting_periods').select('*').eq('tenant_id', tenantId).order('period_number', { ascending: true }),
      supabase.from('chart_of_accounts').select('*').eq('tenant_id', tenantId).order('code', { ascending: true }),
      supabase.from('journal_entries').select('*').eq('tenant_id', tenantId).order('entry_date', { ascending: false }),
      supabase.from('journal_lines').select('*').eq('tenant_id', tenantId),
      supabase.from('fee_structures').select('*').eq('tenant_id', tenantId).order('name', { ascending: true }),
      supabase.from('fee_invoices').select('*').eq('tenant_id', tenantId).order('issue_date', { ascending: false }),
      supabase.from('fee_invoice_items').select('*').eq('tenant_id', tenantId),
      supabase.from('payments').select('*').eq('tenant_id', tenantId).order('payment_date', { ascending: false }),
      supabase.from('payment_allocations').select('*').eq('tenant_id', tenantId),
      supabase.from('refunds').select('*').eq('tenant_id', tenantId).order('refund_date', { ascending: false }),
      supabase.from('vendors').select('*').eq('tenant_id', tenantId).order('name', { ascending: true }),
      supabase.from('vendor_bills').select('*').eq('tenant_id', tenantId).order('bill_date', { ascending: false }),
      supabase.from('vendor_payments').select('*').eq('tenant_id', tenantId).order('payment_date', { ascending: false }),
      supabase.from('income_entries').select('*').eq('tenant_id', tenantId).order('income_date', { ascending: false }),
      supabase.from('expense_entries').select('*').eq('tenant_id', tenantId).order('expense_date', { ascending: false }),
      supabase.from('bank_accounts').select('*').eq('tenant_id', tenantId).order('account_name', { ascending: true }),
      supabase.from('bank_transactions').select('*').eq('tenant_id', tenantId).order('tx_date', { ascending: false }),
      supabase.from('bank_reconciliations').select('*').eq('tenant_id', tenantId).order('statement_date', { ascending: false }),
      supabase.from('payroll_runs').select('*').eq('tenant_id', tenantId).order('run_date', { ascending: false }),
      supabase.from('payroll_items').select('*').eq('tenant_id', tenantId),
      supabase.from('assets').select('*').eq('tenant_id', tenantId).order('purchase_date', { ascending: false }),
      supabase.from('depreciation_entries').select('*').eq('tenant_id', tenantId).order('period_month', { ascending: false }),
      supabase.from('budgets').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }),
      supabase.from('budget_lines').select('*').eq('tenant_id', tenantId),
      supabase.from('accounting_audit_logs').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(200),
    ]);

    const accounts = (accountsRes.data as ChartOfAccount[] | null) ?? [];
    const bundle: ErpAccountingBundle = {
      settings: (settingsRes.data as AccountingSettings | null) ?? buildDefaultSettings(tenantId),
      fiscalYears: (fiscalYearsRes.data as FiscalYear[] | null) ?? [],
      periods: (periodsRes.data as AccountingPeriod[] | null) ?? [],
      accounts: accounts.length > 0 ? accounts : buildDefaultCoa(tenantId),
      journalEntries: (journalEntriesRes.data as JournalEntry[] | null) ?? [],
      journalLines: (journalLinesRes.data as JournalLine[] | null) ?? [],
      feeStructures: (feeStructuresRes.data as FeeStructure[] | null) ?? [],
      feeInvoices: (feeInvoicesRes.data as FeeInvoice[] | null) ?? [],
      feeInvoiceItems: (feeInvoiceItemsRes.data as FeeInvoiceItem[] | null) ?? [],
      payments: (paymentsRes.data as Payment[] | null) ?? [],
      paymentAllocations: (paymentAllocationsRes.data as PaymentAllocation[] | null) ?? [],
      refunds: (refundsRes.data as Refund[] | null) ?? [],
      vendors: (vendorsRes.data as Vendor[] | null) ?? [],
      vendorBills: (vendorBillsRes.data as VendorBill[] | null) ?? [],
      vendorPayments: (vendorPaymentsRes.data as VendorPayment[] | null) ?? [],
      incomeEntries: (incomeEntriesRes.data as IncomeEntry[] | null) ?? [],
      expenseEntries: (expenseEntriesRes.data as ExpenseEntry[] | null) ?? [],
      bankAccounts: (bankAccountsRes.data as BankAccount[] | null) ?? [],
      bankTransactions: (bankTransactionsRes.data as BankTransaction[] | null) ?? [],
      bankReconciliations: (bankReconciliationsRes.data as BankReconciliation[] | null) ?? [],
      payrollRuns: (payrollRunsRes.data as PayrollRun[] | null) ?? [],
      payrollItems: (payrollItemsRes.data as PayrollItem[] | null) ?? [],
      assets: (assetsRes.data as FixedAsset[] | null) ?? [],
      depreciationEntries: (depreciationEntriesRes.data as DepreciationEntry[] | null) ?? [],
      budgets: (budgetsRes.data as Budget[] | null) ?? [],
      budgetLines: (budgetLinesRes.data as BudgetLine[] | null) ?? [],
      auditLogs: (auditLogsRes.data as AccountingAuditLog[] | null) ?? [],
    };

    writeCachedBundle(tenantId, bundle);
    return bundle;
  } catch {
    return getOrInitLocalBundle(tenantId);
  }
}

const REALTIME_TABLES = [
  'chart_of_accounts',
  'journal_entries',
  'journal_lines',
  'fee_invoices',
  'payments',
  'expense_entries',
  'bank_accounts',
  'vendor_bills',
  'payroll_runs',
  'accounting_periods',
] as const;

/**
 * Subscribes to real-time Postgres changes across core ERP accounting tables
 * for a tenant with exponential-backoff reconnect and tab visibility refresh,
 * and returns an unsubscribe cleanup callback.
 */
let realtimeChannelSeq = 0;
const ERP_RECONNECT_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000] as const;

export function subscribeToAccountingRealtime(tenantId: string, onUpdate: () => void): () => void {
  const supabase = getSupabaseClient();
  if (!supabase) return () => {};

  let isDisposed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let hasSubscribedOnce = false;
  let isChannelConnected = false;
  let activeChannel: RealtimeChannel | null = null;
  const filter = `tenant_id=eq.${tenantId}`;

  const scheduleUpdate = () => {
    if (isDisposed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (!isDisposed) onUpdate();
    }, 200);
  };

  const scheduleReconnect = () => {
    if (isDisposed || reconnectTimer) return;
    const delay =
      ERP_RECONNECT_BACKOFF_MS[Math.min(reconnectAttempt, ERP_RECONNECT_BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!isDisposed) {
        connectChannel(true);
      }
    }, delay);
  };

  const connectChannel = (isReconnect: boolean) => {
    if (isDisposed) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const previousChannel = activeChannel;
    activeChannel = null;
    isChannelConnected = false;
    if (previousChannel) {
      void supabase.removeChannel(previousChannel).catch(() => {});
    }

    const channelName = `bls-erp-sync-${tenantId}-${++realtimeChannelSeq}`;
    const channel = supabase.channel(channelName);
    activeChannel = channel;

    try {
      for (const table of REALTIME_TABLES) {
        channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table, filter },
          scheduleUpdate
        );
      }

      channel.subscribe((status) => {
        if (isDisposed || channel !== activeChannel) return;
        if (status === 'SUBSCRIBED') {
          const recovered = isReconnect || hasSubscribedOnce;
          hasSubscribedOnce = true;
          isChannelConnected = true;
          reconnectAttempt = 0;
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          if (recovered) {
            scheduleUpdate();
          }
        } else if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT' ||
          status === 'CLOSED'
        ) {
          isChannelConnected = false;
          console.warn(`[ERP Realtime] Channel ${channelName} status: ${status}`);
          scheduleReconnect();
        } else {
          isChannelConnected = false;
        }
      });
    } catch (err) {
      isChannelConnected = false;
      console.warn('[ERP Realtime] Subscription fallback to manual refresh:', err);
      scheduleReconnect();
    }
  };

  const handleVisibilityChange = () => {
    if (isDisposed || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      scheduleUpdate();
      if (!isChannelConnected || reconnectTimer) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        reconnectAttempt = 0;
        connectChannel(true);
      }
    }
  };

  const handleOnline = () => {
    if (isDisposed) return;
    scheduleUpdate();
    if (!isChannelConnected || reconnectTimer) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      connectChannel(true);
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }

  connectChannel(false);

  return () => {
    isDisposed = true;
    isChannelConnected = false;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
    }
    const channelToRemove = activeChannel;
    activeChannel = null;
    if (channelToRemove) {
      void supabase.removeChannel(channelToRemove).catch(() => {});
    }
  };
}

// ============================================================================
// 3. Double-Entry Journal Posting & Reversal
// ============================================================================

export interface PostJournalEntryParams {
  entryDate: string;
  sourceType: string;
  sourceId?: string | null;
  description: string;
  reference?: string;
  createdBy: string;
  lines: JournalLineInput[];
  idempotencyKey?: string | null;
}

export interface PostJournalEntryResult {
  ok: boolean;
  id: string;
  entry_no: string;
  deduplicated?: boolean;
}

/**
 * Posts a balanced double-entry journal atomically via Supabase RPC (or local ledger fallback).
 */
export async function postJournalEntry(
  tenantId: string,
  params: PostJournalEntryParams
): Promise<PostJournalEntryResult> {
  assertErpTenantWritable(tenantId);
  const validation = validateJournalLines(params.lines);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid journal entry lines.');
  }

  const normalizedLines = params.lines.map((line) => ({
    account_id: line.account_id,
    debit: roundMoney(sanitizeMoney(line.debit ?? 0)),
    credit: roundMoney(sanitizeMoney(line.credit ?? 0)),
    description: line.description ?? '',
    student_id: line.student_id ?? null,
    vendor_id: line.vendor_id ?? null,
    employee_id: line.employee_id ?? null,
  }));

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('post_journal_entry_atomic', {
      p_tenant_id: tenantId,
      p_entry_date: params.entryDate,
      p_source_type: params.sourceType,
      p_source_id: params.sourceId ?? null,
      p_description: params.description,
      p_reference: params.reference ?? '',
      p_created_by: params.createdBy,
      p_lines: normalizedLines,
      p_idempotency_key: params.idempotencyKey ?? null,
    });
    if (error) throw new Error(error.message);
    return data as PostJournalEntryResult;
  }

  let result: PostJournalEntryResult | null = null;
  updateLocalBundle(tenantId, (bundle) => {
    if (params.idempotencyKey) {
      const existing = bundle.journalEntries.find((je) => je.idempotency_key === params.idempotencyKey);
      if (existing) {
        result = { ok: true, id: existing.id, entry_no: existing.entry_no, deduplicated: true };
        return bundle;
      }
    }

    const matchingPeriod = bundle.periods.find(
      (p) => params.entryDate >= p.start_date && params.entryDate <= p.end_date
    );
    const matchingFiscalYear = bundle.fiscalYears.find(
      (fy) =>
        (matchingPeriod && fy.id === matchingPeriod.fiscal_year_id) ||
        (params.entryDate >= fy.start_date && params.entryDate <= fy.end_date)
    );
    const fyStatus = String(matchingFiscalYear?.status || '').trim().toLowerCase();
    const periodStatus = String(matchingPeriod?.status || '').trim().toLowerCase();
    if (fyStatus === 'closed' || fyStatus === 'locked') {
      throw new Error(`Fiscal year "${matchingFiscalYear!.name}" is closed.`);
    }
    if (periodStatus === 'closed' || periodStatus === 'locked') {
      throw new Error(`Accounting period "${matchingPeriod!.name}" is closed.`);
    }

    const now = nowIso();
    const entryId = createId('je');
    const prefix = bundle.settings?.journal_prefix || 'JE';
    const entryNo = nextSequenceNo(
      prefix,
      bundle.journalEntries.length,
      bundle.journalEntries.map((je) => je.entry_no)
    );

    const newEntry: JournalEntry = {
      id: entryId,
      tenant_id: tenantId,
      entry_no: entryNo,
      entry_date: params.entryDate,
      period_id: matchingPeriod?.id ?? null,
      source_type: params.sourceType,
      source_id: params.sourceId ?? null,
      description: params.description,
      reference: params.reference ?? '',
      status: 'posted',
      reversal_of_id: null,
      reversed_by: null,
      reversed_at: null,
      idempotency_key: params.idempotencyKey ?? null,
      created_by: params.createdBy,
      posted_by: params.createdBy,
      posted_at: now,
      created_at: now,
      updated_at: now,
    };

    const newLines: JournalLine[] = normalizedLines.map((l) => ({
      id: createId('jl'),
      tenant_id: tenantId,
      journal_entry_id: entryId,
      account_id: l.account_id,
      debit: l.debit,
      credit: l.credit,
      description: l.description,
      student_id: l.student_id,
      vendor_id: l.vendor_id,
      employee_id: l.employee_id,
      created_at: now,
    }));

    result = { ok: true, id: entryId, entry_no: entryNo };
    return {
      ...bundle,
      journalEntries: [newEntry, ...bundle.journalEntries],
      journalLines: [...bundle.journalLines, ...newLines],
    };
  });

  if (!result) {
    throw new Error('Failed to post journal entry.');
  }
  return result;
}

/**
 * Reverses a posted journal entry by generating a mirror contra-journal.
 */
export async function reverseJournalEntry(
  tenantId: string,
  journalId: string,
  reversedBy: string,
  reason: string = 'Correction reversal'
): Promise<PostJournalEntryResult> {
  assertErpTenantWritable(tenantId);
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('reverse_journal_entry_atomic', {
      p_tenant_id: tenantId,
      p_journal_id: journalId,
      p_reversed_by: reversedBy,
      p_reason: reason,
    });
    if (error) throw new Error(error.message);
    return data as PostJournalEntryResult;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const original = bundle.journalEntries.find((je) => je.id === journalId);
  if (!original) {
    throw new Error('Journal entry not found for tenant.');
  }
  if (original.status !== 'posted') {
    throw new Error(`Only posted journal entries can be reversed (current status: ${original.status}).`);
  }

  const origLines = bundle.journalLines.filter((l) => l.journal_entry_id === journalId);
  const revLines: JournalLineInput[] = origLines.map((l) => ({
    account_id: l.account_id,
    debit: l.credit,
    credit: l.debit,
    description: `Reversal: ${l.description || original.description}`,
    student_id: l.student_id,
    vendor_id: l.vendor_id,
    employee_id: l.employee_id,
  }));

  const revResult = await postJournalEntry(tenantId, {
    entryDate: todayIso(),
    sourceType: 'reversal',
    sourceId: journalId,
    description: `Reversal of ${original.entry_no}: ${reason}`,
    reference: original.entry_no,
    createdBy: reversedBy,
    lines: revLines,
  });

  const now = nowIso();
  updateLocalBundle(tenantId, (current) => ({
    ...current,
    journalEntries: current.journalEntries.map((je) => {
      if (je.id === journalId) {
        return { ...je, status: 'reversed', reversed_by: reversedBy, reversed_at: now, updated_at: now };
      }
      if (je.id === revResult.id) {
        return { ...je, reversal_of_id: journalId, updated_at: now };
      }
      return je;
    }),
  }));

  return revResult;
}

// ============================================================================
// 4. Student Fee Invoicing, Collection, History & Refunds
// ============================================================================

export interface FeeInvoiceItemInput {
  description: string;
  amount: number;
  accountId?: string;
}

export interface IssueFeeInvoiceParams {
  studentId: string;
  studentName: string;
  classId: string;
  billingMonth: string;
  issueDate: string;
  dueDate: string;
  discountAmount?: number;
  lateFine?: number;
  notes?: string;
  createdBy: string;
  items: FeeInvoiceItemInput[];
}

/**
 * Issues a student fee invoice with line items and posts a balanced accrual journal:
 * Debit 1130 Student Accounts Receivable, Credit 4100/4200/4300 Income heads.
 */
export async function issueFeeInvoice(
  tenantId: string,
  params: IssueFeeInvoiceParams
): Promise<FeeInvoice> {
  assertErpTenantWritable(tenantId);
  if (!params.items || params.items.length === 0) {
    throw new Error('At least one fee invoice item is required.');
  }

  const subtotal = roundMoney(
    params.items.reduce((sum, item) => sum + roundMoney(sanitizeMoney(item.amount)), 0)
  );
  const discount = roundMoney(Math.min(subtotal, sanitizeMoney(params.discountAmount ?? 0)));
  const lateFine = roundMoney(sanitizeMoney(params.lateFine ?? 0));
  const totalAmount = roundMoney(Math.max(0, subtotal - discount) + lateFine);

  if (totalAmount <= 0) {
    throw new Error('Invoice total amount must be greater than zero.');
  }

  const arAccountId = await resolveCoaAccountId(tenantId, '1130');
  const defaultTuitionId = await resolveCoaAccountId(tenantId, '4100');
  const fineIncomeId = lateFine > 0 ? await resolveCoaAccountId(tenantId, '4300') : defaultTuitionId;

  const resolvedItems = params.items.map((item) => ({
    description: item.description,
    amount: roundMoney(sanitizeMoney(item.amount)),
    account_id: item.accountId || defaultTuitionId,
  }));

  const incomeByAccount = new Map<string, number>();
  let remainingDiscount = discount;
  for (const item of resolvedItems) {
    let netItem = item.amount;
    if (remainingDiscount > 0) {
      const applied = Math.min(netItem, remainingDiscount);
      netItem = roundMoney(netItem - applied);
      remainingDiscount = roundMoney(remainingDiscount - applied);
    }
    if (netItem > 0) {
      incomeByAccount.set(item.account_id, roundMoney((incomeByAccount.get(item.account_id) ?? 0) + netItem));
    }
  }
  if (lateFine > 0) {
    incomeByAccount.set(fineIncomeId, roundMoney((incomeByAccount.get(fineIncomeId) ?? 0) + lateFine));
  }

  const journalLines: JournalLineInput[] = [
    {
      account_id: arAccountId,
      debit: totalAmount,
      credit: 0,
      description: `Fee invoice for ${params.studentName} (${params.billingMonth})`,
      student_id: params.studentId,
    },
    ...Array.from(incomeByAccount.entries()).map(([accountId, amt]) => ({
      account_id: accountId,
      debit: 0,
      credit: amt,
      description: `Fee revenue - ${params.studentName} (${params.billingMonth})`,
      student_id: params.studentId,
    })),
  ];

  const supabase = getSupabaseClient();
  const invoiceId = createId('inv');
  const now = nowIso();

  if (supabase) {
    const [{ count }, { data: recentInvNos }] = await Promise.all([
      supabase
        .from('fee_invoices')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('fee_invoices')
        .select('invoice_no')
        .eq('tenant_id', tenantId)
        .order('invoice_no', { ascending: false })
        .limit(50),
    ]);
    const cachedPrefix = readCachedBundle(tenantId)?.settings?.invoice_prefix;
    const invoiceNo = nextSequenceNo(
      cachedPrefix || 'INV',
      count ?? 0,
      (recentInvNos ?? []).map((r) => r.invoice_no as string | null)
    );

    const { data: inserted, error: invErr } = await supabase
      .from('fee_invoices')
      .insert({
        id: invoiceId,
        tenant_id: tenantId,
        student_id: params.studentId,
        student_name: params.studentName,
        class_id: params.classId,
        invoice_no: invoiceNo,
        billing_month: params.billingMonth,
        issue_date: params.issueDate,
        due_date: params.dueDate,
        subtotal,
        discount_amount: discount,
        late_fine: lateFine,
        total_amount: totalAmount,
        paid_amount: 0,
        balance_amount: totalAmount,
        status: 'issued',
        notes: params.notes ?? '',
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (invErr || !inserted) {
      throw new Error(invErr?.message || 'Failed to create fee invoice.');
    }

    const itemRows = resolvedItems.map((it) => ({
      id: createId('invi'),
      tenant_id: tenantId,
      invoice_id: invoiceId,
      description: it.description,
      amount: it.amount,
      account_id: it.account_id,
    }));
    const { error: itemsErr } = await supabase.from('fee_invoice_items').insert(itemRows);
    if (itemsErr) {
      await supabase.from('fee_invoices').delete().eq('id', invoiceId).eq('tenant_id', tenantId);
      throw new Error(itemsErr.message || 'Failed to create fee invoice items.');
    }

    let je: PostJournalEntryResult;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: params.issueDate,
        sourceType: 'fee_invoice',
        sourceId: invoiceId,
        description: `Fee Invoice ${invoiceNo} - ${params.studentName}`,
        reference: invoiceNo,
        createdBy: params.createdBy,
        lines: journalLines,
      });
    } catch (jeErr) {
      await supabase.from('fee_invoice_items').delete().eq('invoice_id', invoiceId).eq('tenant_id', tenantId);
      await supabase.from('fee_invoices').delete().eq('id', invoiceId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updated } = await supabase
      .from('fee_invoices')
      .update({ journal_entry_id: je.id })
      .eq('id', invoiceId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    return (updated as FeeInvoice) ?? { ...(inserted as FeeInvoice), journal_entry_id: je.id };
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const prefix = bundle.settings?.invoice_prefix || 'INV';
  const invoiceNo = nextSequenceNo(
    prefix,
    bundle.feeInvoices.length,
    bundle.feeInvoices.map((inv) => inv.invoice_no)
  );

  const je = await postJournalEntry(tenantId, {
    entryDate: params.issueDate,
    sourceType: 'fee_invoice',
    sourceId: invoiceId,
    description: `Fee Invoice ${invoiceNo} - ${params.studentName}`,
    reference: invoiceNo,
    createdBy: params.createdBy,
    lines: journalLines,
  });

  const newInvoice: FeeInvoice = {
    id: invoiceId,
    tenant_id: tenantId,
    student_id: params.studentId,
    student_name: params.studentName,
    class_id: params.classId,
    invoice_no: invoiceNo,
    billing_month: params.billingMonth,
    issue_date: params.issueDate,
    due_date: params.dueDate,
    subtotal,
    discount_amount: discount,
    late_fine: lateFine,
    total_amount: totalAmount,
    paid_amount: 0,
    balance_amount: totalAmount,
    status: 'issued',
    journal_entry_id: je.id,
    notes: params.notes ?? '',
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  const newItems: FeeInvoiceItem[] = resolvedItems.map((it) => ({
    id: createId('invi'),
    tenant_id: tenantId,
    invoice_id: invoiceId,
    description: it.description,
    amount: it.amount,
    account_id: it.account_id,
    created_at: now,
  }));

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    feeInvoices: [newInvoice, ...cur.feeInvoices],
    feeInvoiceItems: [...(cur.feeInvoiceItems ?? []), ...newItems],
  }));

  return newInvoice;
}

export interface CollectFeePaymentParams {
  studentId: string;
  studentName: string;
  paymentDate: string;
  amount: number;
  paymentMethod: PaymentMethod;
  bankAccountId?: string | null;
  allocations: Array<{ invoice_id: string; amount: number }>;
  reference?: string;
  receivedBy: string;
  idempotencyKey?: string | null;
}

export interface CollectFeePaymentResult {
  ok: boolean;
  payment_id: string;
  receipt_no: string;
  journal_entry_id: string;
  allocated_amount: number;
  unallocated_amount: number;
  deduplicated?: boolean;
}

/**
 * Collects a student fee payment atomically via RPC (or local fallback),
 * updating invoice balances and posting Cash/Bank vs Receivable/Advance lines.
 */
export async function collectFeePayment(
  tenantId: string,
  params: CollectFeePaymentParams
): Promise<CollectFeePaymentResult> {
  assertErpTenantWritable(tenantId);
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  const normalizedAllocs = (params.allocations ?? []).map((a) => ({
    invoice_id: a.invoice_id,
    amount: roundMoney(sanitizeMoney(a.amount)),
  }));

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('collect_fee_payment_atomic', {
      p_tenant_id: tenantId,
      p_student_id: params.studentId,
      p_student_name: params.studentName,
      p_payment_date: params.paymentDate,
      p_amount: amount,
      p_payment_method: params.paymentMethod,
      p_bank_account_id: params.bankAccountId ?? null,
      p_allocations: normalizedAllocs,
      p_reference: params.reference ?? '',
      p_received_by: params.receivedBy,
      p_idempotency_key: params.idempotencyKey ?? null,
    });
    if (error) throw new Error(error.message);
    const rpcRes = (data ?? {}) as CollectFeePaymentResult & { unallocated_advance?: number };
    return {
      ...rpcRes,
      allocated_amount: roundMoney(sanitizeMoney(rpcRes.allocated_amount ?? 0)),
      unallocated_amount: roundMoney(
        sanitizeMoney(rpcRes.unallocated_amount ?? rpcRes.unallocated_advance ?? 0)
      ),
    };
  }

  const bundle = getOrInitLocalBundle(tenantId);
  if (params.idempotencyKey) {
    const existing = bundle.payments.find((p) => p.idempotency_key === params.idempotencyKey);
    if (existing) {
      return {
        ok: true,
        payment_id: existing.id,
        receipt_no: existing.receipt_no,
        journal_entry_id: existing.journal_entry_id ?? '',
        allocated_amount: existing.allocated_amount,
        unallocated_amount: existing.unallocated_amount,
        deduplicated: true,
      };
    }
  }

  const invoiceById = new Map<string, FeeInvoice>();
  for (const inv of bundle.feeInvoices) {
    invoiceById.set(inv.id, inv);
  }
  const allocByInvoiceId = new Map<string, number>();

  let allocatedTotal = 0;
  for (const alloc of normalizedAllocs) {
    if (alloc.amount <= 0) continue;
    const inv = invoiceById.get(alloc.invoice_id);
    if (!inv || inv.student_id !== params.studentId) {
      throw new Error(`Invoice ${alloc.invoice_id} not found for student.`);
    }
    const nextInvAlloc = roundMoney((allocByInvoiceId.get(alloc.invoice_id) ?? 0) + alloc.amount);
    if (nextInvAlloc > inv.balance_amount) {
      throw new Error(`Allocation (${nextInvAlloc}) exceeds invoice ${inv.invoice_no} balance (${inv.balance_amount}).`);
    }
    allocByInvoiceId.set(alloc.invoice_id, nextInvAlloc);
    allocatedTotal = roundMoney(allocatedTotal + alloc.amount);
  }

  if (allocatedTotal > amount) {
    throw new Error('Total allocated amount cannot exceed payment amount.');
  }

  const unallocated = roundMoney(amount - allocatedTotal);
  const debitCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);
  const arCoaId = await resolveCoaAccountId(tenantId, '1130');
  const advCoaId = await resolveCoaAccountId(tenantId, '2120');

  const lines: JournalLineInput[] = [
    {
      account_id: debitCoaId,
      debit: amount,
      credit: 0,
      description: `Fee receipt - ${params.studentName}`,
      student_id: params.studentId,
    },
  ];
  if (allocatedTotal > 0) {
    lines.push({
      account_id: arCoaId,
      debit: 0,
      credit: allocatedTotal,
      description: `Fee receivable settled - ${params.studentName}`,
      student_id: params.studentId,
    });
  }
  if (unallocated > 0) {
    lines.push({
      account_id: advCoaId,
      debit: 0,
      credit: unallocated,
      description: `Student advance credit - ${params.studentName}`,
      student_id: params.studentId,
    });
  }

  const payId = createId('pay');
  const prefix = bundle.settings?.receipt_prefix || 'RCP';
  const receiptNo = nextSequenceNo(
    prefix,
    bundle.payments.length,
    bundle.payments.map((p) => p.receipt_no)
  );

  const je = await postJournalEntry(tenantId, {
    entryDate: params.paymentDate,
    sourceType: 'fee_payment',
    sourceId: payId,
    description: `Fee Payment ${receiptNo} - ${params.studentName}`,
    reference: params.reference || receiptNo,
    createdBy: params.receivedBy,
    lines,
  });

  const now = nowIso();
  const newPayment: Payment = {
    id: payId,
    tenant_id: tenantId,
    student_id: params.studentId,
    student_name: params.studentName,
    receipt_no: receiptNo,
    payment_date: params.paymentDate,
    amount,
    allocated_amount: allocatedTotal,
    unallocated_amount: unallocated,
    payment_method: params.paymentMethod,
    bank_account_id: params.bankAccountId ?? null,
    reference: params.reference ?? '',
    notes: '',
    status: 'posted',
    journal_entry_id: je.id,
    idempotency_key: params.idempotencyKey ?? null,
    received_by: params.receivedBy,
    created_at: now,
    updated_at: now,
  };

  const newAllocs: PaymentAllocation[] = normalizedAllocs
    .filter((a) => a.amount > 0)
    .map((a) => ({
      id: createId('pa'),
      tenant_id: tenantId,
      payment_id: payId,
      invoice_id: a.invoice_id,
      allocated_amount: a.amount,
      created_at: now,
    }));

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    payments: [newPayment, ...cur.payments],
    paymentAllocations: [...(cur.paymentAllocations ?? []), ...newAllocs],
    feeInvoices: cur.feeInvoices.map((inv) => {
      const allocAmt = allocByInvoiceId.get(inv.id) ?? 0;
      if (allocAmt <= 0) return inv;
      const nextPaid = roundMoney(inv.paid_amount + allocAmt);
      const nextBalance = roundMoney(Math.max(0, inv.balance_amount - allocAmt));
      return {
        ...inv,
        paid_amount: nextPaid,
        balance_amount: nextBalance,
        status: nextBalance <= 0 ? 'paid' : 'partial',
        updated_at: now,
      };
    }),
  }));

  return {
    ok: true,
    payment_id: payId,
    receipt_no: receiptNo,
    journal_entry_id: je.id,
    allocated_amount: allocatedTotal,
    unallocated_amount: unallocated,
  };
}

/**
 * Fetches full fee history for a student (invoices, payments, allocations, and summary)
 * via RPC with local fallback filtering.
 */
export async function getStudentFeeHistory(
  tenantId: string,
  studentId: string,
  fromDate?: string,
  toDate?: string
): Promise<StudentFeeHistoryResponse> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('get_student_fee_history', {
      p_tenant_id: tenantId,
      p_student_id: studentId,
      p_from_date: fromDate ?? null,
      p_to_date: toDate ?? null,
    });
    if (error) throw new Error(error.message);
    return data as StudentFeeHistoryResponse;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const allInvoices = bundle.feeInvoices.filter((i) => i.student_id === studentId);
  const allPayments = bundle.payments.filter((p) => p.student_id === studentId);

  const invoices = allInvoices.filter((i) => {
    if (fromDate && i.issue_date < fromDate) return false;
    if (toDate && i.issue_date > toDate) return false;
    return true;
  });

  const allocsByPaymentId = new Map<
    string,
    Array<{ invoice_id: string; allocated_amount: number }>
  >();
  for (const a of bundle.paymentAllocations ?? []) {
    const arr = allocsByPaymentId.get(a.payment_id);
    const item = { invoice_id: a.invoice_id, allocated_amount: a.allocated_amount };
    if (arr) arr.push(item);
    else allocsByPaymentId.set(a.payment_id, [item]);
  }
  const payments: StudentFeeHistoryPayment[] = allPayments
    .filter((p) => {
      if (fromDate && p.payment_date < fromDate) return false;
      if (toDate && p.payment_date > toDate) return false;
      return true;
    })
    .map((p) => ({
      ...p,
      allocations: allocsByPaymentId.get(p.id) ?? [],
    }));

  const totalInvoiced = roundMoney(
    allInvoices.filter((i) => i.status !== 'cancelled').reduce((s, i) => s + i.total_amount, 0)
  );
  const totalPaid = roundMoney(
    allPayments.filter((p) => p.status === 'posted').reduce((s, p) => s + p.amount, 0)
  );
  const outstandingBalance = roundMoney(
    allInvoices
      .filter((i) => i.status === 'issued' || i.status === 'partial')
      .reduce((s, i) => s + i.balance_amount, 0)
  );
  const advanceCredit = roundMoney(
    allPayments.filter((p) => p.status === 'posted').reduce((s, p) => s + p.unallocated_amount, 0)
  );

  return {
    ok: true,
    student_id: studentId,
    summary: {
      total_invoiced: totalInvoiced,
      total_paid: totalPaid,
      outstanding_balance: outstandingBalance,
      advance_credit: advanceCredit,
    },
    invoices,
    payments,
  };
}

export interface IssueFeeRefundParams {
  studentId: string;
  paymentId?: string | null;
  refundDate: string;
  amount: number;
  paymentMethod: 'cash' | 'bank';
  bankAccountId?: string | null;
  refundFromAdvance?: boolean;
  reason: string;
  approvedBy?: string | null;
  createdBy: string;
  idempotencyKey?: string | null;
}

/**
 * Issues a student fee refund and posts a balanced journal:
 * Debit 2120 Student Advances (or 4100 Tuition Fee Income), Credit 1110/1120 Cash/Bank.
 */
export async function issueFeeRefund(
  tenantId: string,
  params: IssueFeeRefundParams
): Promise<Refund> {
  assertErpTenantWritable(tenantId);
  const activeUser = getActiveAuthUserFromStorage();
  if (activeUser) {
    const canRefund =
      hasUserPermission(activeUser as User, 'fees.waive') ||
      hasUserPermission(activeUser as User, 'approvals.review') ||
      hasAccountingPermission(activeUser.role, 'accounting.transactions.reverse', activeUser.permissions);
    if (!canRefund) {
      throw new Error('Permission denied: Fee refund requires waiver or transaction reversal approval permission.');
    }
  }
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Refund amount must be greater than zero.');
  }
  const todayYmd = todayLocalYmd();
  const normalizedRefundDate = String(params.refundDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalizedRefundDate)) {
    throw new Error('Refund rejected: Invalid refund date (expected YYYY-MM-DD).');
  }
  if (normalizedRefundDate > todayYmd) {
    throw new Error('Refund rejected: Refund date cannot be in the future.');
  }
  const normalizedReason = String(params.reason || '').trim();
  if (!normalizedReason) {
    throw new Error('Refund rejected: A refund reason is required.');
  }
  const explicitKey = String(params.idempotencyKey || '').trim();
  const deterministicKey = explicitKey
    ? `fee-refund-${explicitKey}`
    : `fee-refund-${tenantId}-${params.studentId}-${params.paymentId || 'unlinked'}-${normalizedRefundDate}-${amount.toFixed(2)}-${params.refundFromAdvance ? 'adv' : 'fee'}-${normalizedReason.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`;

  const debitCoaId = params.refundFromAdvance
    ? await resolveCoaAccountId(tenantId, '2120')
    : await resolveCoaAccountId(tenantId, '4100');
  const creditCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);

  const refundId = createId('ref');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    // Idempotency / duplicate refund guard via journal_entries.idempotency_key
    const { data: existingJe } = await supabase
      .from('journal_entries')
      .select('id, source_id')
      .eq('tenant_id', tenantId)
      .eq('source_type', 'fee_refund')
      .eq('idempotency_key', deterministicKey)
      .maybeSingle();
    if (existingJe?.source_id) {
      if (explicitKey) {
        const { data: existingRef } = await supabase
          .from('refunds')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('id', existingJe.source_id as string)
          .maybeSingle();
        if (existingRef) return existingRef as Refund;
      }
      throw new Error('Duplicate refund blocked: An identical refund has already been processed.');
    }

    // Validate payment ownership & refundable balance
    let targetPaymentRow: Payment | null = null;
    const { data: priorRefundRows } = await supabase
      .from('refunds')
      .select('amount, payment_id')
      .eq('tenant_id', tenantId)
      .eq('student_id', params.studentId);
    const priorRefunds = (priorRefundRows ?? []) as Array<{ amount: number; payment_id: string | null }>;

    if (params.paymentId) {
      const { data: payRow, error: payErr } = await supabase
        .from('payments')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', params.paymentId)
        .maybeSingle();
      if (payErr || !payRow) {
        throw new Error('Linked payment not found for this tenant.');
      }
      targetPaymentRow = payRow as Payment;
      if (targetPaymentRow.student_id !== params.studentId) {
        throw new Error('Refund rejected: Linked payment does not belong to this student.');
      }
      if (String(targetPaymentRow.status || '').toLowerCase() !== 'posted') {
        throw new Error('Refund rejected: Only posted payments can be refunded.');
      }
      const origMethod: 'cash' | 'bank' =
        targetPaymentRow.payment_method === 'cash' ? 'cash' : 'bank';
      if (params.paymentMethod !== origMethod) {
        throw new Error(
          `Refund rejected: Refund method (${params.paymentMethod}) must match original payment method (${origMethod}).`
        );
      }
      const alreadyRefunded = roundMoney(
        priorRefunds
          .filter((r) => r.payment_id === targetPaymentRow!.id)
          .reduce((s, r) => s + sanitizeMoney(r.amount), 0)
      );
      const refundable = params.refundFromAdvance
        ? roundMoney(sanitizeMoney(targetPaymentRow.unallocated_amount))
        : roundMoney(Math.max(0, sanitizeMoney(targetPaymentRow.amount) - alreadyRefunded));
      if (amount > refundable + 0.005) {
        throw new Error(
          `Refund amount (${amount.toFixed(2)}) exceeds refundable balance (${refundable.toFixed(2)}).`
        );
      }
    } else if (params.refundFromAdvance) {
      const { data: stuPayments } = await supabase
        .from('payments')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('student_id', params.studentId)
        .eq('status', 'posted');
      const totalAdvance = roundMoney(
        ((stuPayments ?? []) as Payment[]).reduce(
          (s, p) => s + sanitizeMoney(p.unallocated_amount),
          0
        )
      );
      if (amount > totalAdvance + 0.005) {
        throw new Error(
          `Refund amount (${amount.toFixed(2)}) exceeds available advance credit (${totalAdvance.toFixed(2)}).`
        );
      }
    } else {
      // Unlinked non-advance refund: strictly cap against student's net paid non-refunded balance
      const { data: stuPayments } = await supabase
        .from('payments')
        .select('amount, status')
        .eq('tenant_id', tenantId)
        .eq('student_id', params.studentId)
        .eq('status', 'posted');
      const totalPaid = roundMoney(
        ((stuPayments ?? []) as Array<{ amount: number }>).reduce(
          (s, p) => s + sanitizeMoney(p.amount),
          0
        )
      );
      const totalPriorRefunded = roundMoney(
        priorRefunds.reduce((s, r) => s + sanitizeMoney(r.amount), 0)
      );
      const netRefundable = roundMoney(Math.max(0, totalPaid - totalPriorRefunded));
      if (netRefundable <= 0.005) {
        throw new Error('Refund rejected: Student has no net paid non-refunded balance.');
      }
      if (amount > netRefundable + 0.005) {
        throw new Error(
          `Refund amount (${amount.toFixed(2)}) exceeds student net paid non-refunded balance (${netRefundable.toFixed(2)}).`
        );
      }
    }

    const [{ count }, { data: recentRefundNos }] = await Promise.all([
      supabase
        .from('refunds')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('refunds')
        .select('refund_no')
        .eq('tenant_id', tenantId)
        .order('refund_no', { ascending: false })
        .limit(50),
    ]);
    const refundNo = nextSequenceNo(
      'RFD',
      count ?? 0,
      (recentRefundNos ?? []).map((r) => r.refund_no as string | null)
    );

    const je = await postJournalEntry(tenantId, {
      entryDate: normalizedRefundDate,
      sourceType: 'fee_refund',
      sourceId: refundId,
      description: `Fee Refund ${refundNo}: ${normalizedReason}`,
      reference: refundNo,
      createdBy: params.createdBy,
      idempotencyKey: deterministicKey,
      lines: [
        { account_id: debitCoaId, debit: amount, credit: 0, description: normalizedReason, student_id: params.studentId },
        { account_id: creditCoaId, debit: 0, credit: amount, description: normalizedReason, student_id: params.studentId },
      ],
    });

    const { data, error } = await supabase
      .from('refunds')
      .insert({
        id: refundId,
        tenant_id: tenantId,
        student_id: params.studentId,
        payment_id: params.paymentId ?? null,
        refund_no: refundNo,
        refund_date: normalizedRefundDate,
        amount,
        payment_method: params.paymentMethod,
        reason: normalizedReason,
        journal_entry_id: je.id,
        approved_by: params.approvedBy ?? null,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to record refund.');

    if (params.refundFromAdvance) {
      if (targetPaymentRow) {
        const nextUnalloc = roundMoney(
          Math.max(0, sanitizeMoney(targetPaymentRow.unallocated_amount) - amount)
        );
        await supabase
          .from('payments')
          .update({ unallocated_amount: nextUnalloc })
          .eq('tenant_id', tenantId)
          .eq('id', targetPaymentRow.id);
      } else {
        const { data: advPayments } = await supabase
          .from('payments')
          .select('id, unallocated_amount, payment_date')
          .eq('tenant_id', tenantId)
          .eq('student_id', params.studentId)
          .eq('status', 'posted')
          .gt('unallocated_amount', 0)
          .order('payment_date', { ascending: true });
        let rem = amount;
        for (const p of (advPayments ?? []) as Array<{ id: string; unallocated_amount: number }>) {
          if (rem <= 0.005) break;
          const avail = roundMoney(sanitizeMoney(p.unallocated_amount));
          const deduct = roundMoney(Math.min(rem, avail));
          rem = roundMoney(rem - deduct);
          await supabase
            .from('payments')
            .update({ unallocated_amount: roundMoney(Math.max(0, avail - deduct)) })
            .eq('tenant_id', tenantId)
            .eq('id', p.id);
        }
      }
    }

    return data as Refund;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  // Idempotency / duplicate refund guard via journalEntries.idempotency_key
  const existingLocalJe = bundle.journalEntries.find(
    (j) => j.source_type === 'fee_refund' && j.idempotency_key === deterministicKey
  );
  if (existingLocalJe) {
    if (explicitKey) {
      const existingRef = bundle.refunds.find(
        (r) => r.id === existingLocalJe.source_id || r.journal_entry_id === existingLocalJe.id
      );
      if (existingRef) return existingRef;
    }
    throw new Error('Duplicate refund blocked: An identical refund has already been processed.');
  }

  if (params.paymentId) {
    const targetPay = bundle.payments.find((p) => p.id === params.paymentId);
    if (!targetPay) {
      throw new Error('Linked payment not found for this tenant.');
    }
    if (targetPay.student_id !== params.studentId) {
      throw new Error('Refund rejected: Linked payment does not belong to this student.');
    }
    if (String(targetPay.status || '').toLowerCase() !== 'posted') {
      throw new Error('Refund rejected: Only posted payments can be refunded.');
    }
    const origMethod: 'cash' | 'bank' =
      targetPay.payment_method === 'cash' ? 'cash' : 'bank';
    if (params.paymentMethod !== origMethod) {
      throw new Error(
        `Refund rejected: Refund method (${params.paymentMethod}) must match original payment method (${origMethod}).`
      );
    }
    const alreadyRefunded = roundMoney(
      bundle.refunds
        .filter((r) => r.payment_id === targetPay.id)
        .reduce((s, r) => s + sanitizeMoney(r.amount), 0)
    );
    const refundable = params.refundFromAdvance
      ? roundMoney(sanitizeMoney(targetPay.unallocated_amount))
      : roundMoney(Math.max(0, sanitizeMoney(targetPay.amount) - alreadyRefunded));
    if (amount > refundable + 0.005) {
      throw new Error(
        `Refund amount (${amount.toFixed(2)}) exceeds refundable balance (${refundable.toFixed(2)}).`
      );
    }
  } else if (params.refundFromAdvance) {
    const totalAdvance = roundMoney(
      bundle.payments
        .filter((p) => p.student_id === params.studentId && String(p.status || '').toLowerCase() === 'posted')
        .reduce((s, p) => s + sanitizeMoney(p.unallocated_amount), 0)
    );
    if (amount > totalAdvance + 0.005) {
      throw new Error(
        `Refund amount (${amount.toFixed(2)}) exceeds available advance credit (${totalAdvance.toFixed(2)}).`
      );
    }
  } else {
    // Unlinked non-advance refund: strictly cap against student's net paid non-refunded balance
    const totalPaid = roundMoney(
      bundle.payments
        .filter((p) => p.student_id === params.studentId && String(p.status || '').toLowerCase() === 'posted')
        .reduce((s, p) => s + sanitizeMoney(p.amount), 0)
    );
    const totalPriorRefunded = roundMoney(
      bundle.refunds
        .filter((r) => r.student_id === params.studentId)
        .reduce((s, r) => s + sanitizeMoney(r.amount), 0)
    );
    const netRefundable = roundMoney(Math.max(0, totalPaid - totalPriorRefunded));
    if (netRefundable <= 0.005) {
      throw new Error('Refund rejected: Student has no net paid non-refunded balance.');
    }
    if (amount > netRefundable + 0.005) {
      throw new Error(
        `Refund amount (${amount.toFixed(2)}) exceeds student net paid non-refunded balance (${netRefundable.toFixed(2)}).`
      );
    }
  }

  const refundNo = nextSequenceNo(
    'RFD',
    bundle.refunds.length,
    bundle.refunds.map((r) => r.refund_no)
  );
  const je = await postJournalEntry(tenantId, {
    entryDate: normalizedRefundDate,
    sourceType: 'fee_refund',
    sourceId: refundId,
    description: `Fee Refund ${refundNo}: ${normalizedReason}`,
    reference: refundNo,
    createdBy: params.createdBy,
    idempotencyKey: deterministicKey,
    lines: [
      { account_id: debitCoaId, debit: amount, credit: 0, description: normalizedReason, student_id: params.studentId },
      { account_id: creditCoaId, debit: 0, credit: amount, description: normalizedReason, student_id: params.studentId },
    ],
  });

  const newRefund: Refund = {
    id: refundId,
    tenant_id: tenantId,
    student_id: params.studentId,
    payment_id: params.paymentId ?? null,
    refund_no: refundNo,
    refund_date: normalizedRefundDate,
    amount,
    payment_method: params.paymentMethod,
    reason: normalizedReason,
    journal_entry_id: je.id,
    approved_by: params.approvedBy ?? null,
    created_by: params.createdBy,
    created_at: now,
  };

  updateLocalBundle(tenantId, (cur) => {
    let nextPayments = cur.payments;
    if (params.refundFromAdvance) {
      if (params.paymentId) {
        nextPayments = cur.payments.map((p) =>
          p.id === params.paymentId
            ? {
                ...p,
                unallocated_amount: roundMoney(
                  Math.max(0, sanitizeMoney(p.unallocated_amount) - amount)
                ),
                updated_at: now,
              }
            : p
        );
      } else {
        let rem = amount;
        nextPayments = cur.payments.map((p) => {
          if (
            rem <= 0.005 ||
            p.student_id !== params.studentId ||
            String(p.status || '').toLowerCase() !== 'posted' ||
            sanitizeMoney(p.unallocated_amount) <= 0
          ) {
            return p;
          }
          const avail = roundMoney(sanitizeMoney(p.unallocated_amount));
          const deduct = roundMoney(Math.min(rem, avail));
          rem = roundMoney(rem - deduct);
          return {
            ...p,
            unallocated_amount: roundMoney(Math.max(0, avail - deduct)),
            updated_at: now,
          };
        });
      }
    }
    return {
      ...cur,
      payments: nextPayments,
      refunds: [newRefund, ...cur.refunds],
    };
  });

  return newRefund;
}

// ============================================================================
// 5. Other Income & Expense Management (with Approval Workflow)
// ============================================================================

export interface RecordOtherIncomeParams {
  incomeDate: string;
  incomeAccountId: string;
  amount: number;
  paymentMethod: 'cash' | 'bank';
  bankAccountId?: string | null;
  payerName: string;
  description: string;
  createdBy: string;
}

/**
 * Records non-fee income and posts Debit Cash/Bank, Credit selected Income head.
 */
export async function recordOtherIncome(
  tenantId: string,
  params: RecordOtherIncomeParams
): Promise<IncomeEntry> {
  assertErpTenantWritable(tenantId);
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Income amount must be greater than zero.');
  }

  const debitCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);
  const incomeId = createId('inc');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const [{ count }, { data: recentIncNos }] = await Promise.all([
      supabase
        .from('income_entries')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('income_entries')
        .select('income_no')
        .eq('tenant_id', tenantId)
        .order('income_no', { ascending: false })
        .limit(50),
    ]);
    const incomeNo = nextSequenceNo(
      'INC',
      count ?? 0,
      (recentIncNos ?? []).map((r) => r.income_no as string | null)
    );

    // Insert income_entries FIRST so a failed write/permission check can never leave an orphaned Journal Entry
    const { data: insertedRow, error } = await supabase
      .from('income_entries')
      .insert({
        id: incomeId,
        tenant_id: tenantId,
        income_no: incomeNo,
        income_date: params.incomeDate,
        income_account_id: params.incomeAccountId,
        amount,
        payment_method: params.paymentMethod,
        bank_account_id: params.bankAccountId ?? null,
        payer_name: params.payerName,
        description: params.description,
        journal_entry_id: null,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (error || !insertedRow) throw new Error(error?.message || 'Failed to record income entry.');

    let je: JournalEntry;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: params.incomeDate,
        sourceType: 'other_income',
        sourceId: incomeId,
        description: `Other Income ${incomeNo} - ${params.payerName}`,
        reference: incomeNo,
        createdBy: params.createdBy,
        lines: [
          { account_id: debitCoaId, debit: amount, credit: 0, description: params.description },
          { account_id: params.incomeAccountId, debit: 0, credit: amount, description: params.description },
        ],
      });
    } catch (jeErr) {
      await supabase.from('income_entries').delete().eq('id', incomeId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updatedRow } = await supabase
      .from('income_entries')
      .update({ journal_entry_id: je.id })
      .eq('id', incomeId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();
    const data = updatedRow || { ...insertedRow, journal_entry_id: je.id };
    return data as IncomeEntry;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const incomeNo = nextSequenceNo(
    'INC',
    bundle.incomeEntries.length,
    bundle.incomeEntries.map((i) => i.income_no)
  );

  const je = await postJournalEntry(tenantId, {
    entryDate: params.incomeDate,
    sourceType: 'other_income',
    sourceId: incomeId,
    description: `Other Income ${incomeNo} - ${params.payerName}`,
    reference: incomeNo,
    createdBy: params.createdBy,
    lines: [
      { account_id: debitCoaId, debit: amount, credit: 0, description: params.description },
      { account_id: params.incomeAccountId, debit: 0, credit: amount, description: params.description },
    ],
  });

  const entry: IncomeEntry = {
    id: incomeId,
    tenant_id: tenantId,
    income_no: incomeNo,
    income_date: params.incomeDate,
    income_account_id: params.incomeAccountId,
    amount,
    payment_method: params.paymentMethod,
    bank_account_id: params.bankAccountId ?? null,
    payer_name: params.payerName,
    description: params.description,
    journal_entry_id: je.id,
    created_by: params.createdBy,
    created_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    incomeEntries: [entry, ...cur.incomeEntries],
  }));

  return entry;
}

export interface RecordExpenseParams {
  expenseDate: string;
  expenseAccountId: string;
  vendorId?: string | null;
  amount: number;
  paymentMethod: ExpensePaymentMethod;
  bankAccountId?: string | null;
  title: string;
  description?: string;
  attachmentUrl?: string;
  createdBy: string;
  isAdmin?: boolean;
  forcePending?: boolean;
}

/**
 * Records an expense entry. If amount exceeds tenant approval threshold and caller
 * is not an admin, marks it `'pending'` without posting to the general ledger until approved.
 */
export async function recordExpenseWithJournal(
  tenantId: string,
  params: RecordExpenseParams
): Promise<ExpenseEntry> {
  assertErpTenantWritable(tenantId);
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Expense amount must be greater than zero.');
  }

  const bundle = getOrInitLocalBundle(tenantId);
  let threshold = bundle.settings?.expense_approval_threshold ?? 25000;

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data: settingsRow } = await supabase
      .from('accounting_settings')
      .select('expense_approval_threshold')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (settingsRow?.expense_approval_threshold != null) {
      threshold = Number(settingsRow.expense_approval_threshold);
    }
  }

  const requiresApproval = Boolean(params.forcePending) || (amount > threshold && !params.isAdmin);
  const approvalStatus = requiresApproval ? 'pending' : 'approved';
  const expenseId = createId('exp');
  const now = nowIso();

  if (supabase) {
    const [{ count }, { data: recentExpNos }] = await Promise.all([
      supabase
        .from('expense_entries')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('expense_entries')
        .select('expense_no')
        .eq('tenant_id', tenantId)
        .order('expense_no', { ascending: false })
        .limit(50),
    ]);
    const expenseNo = nextSequenceNo(
      'EXP',
      count ?? 0,
      (recentExpNos ?? []).map((r) => r.expense_no as string | null)
    );

    // Insert expense_entries FIRST so a failed write/permission check can never leave an orphaned Journal Entry
    const { data: insertedExp, error } = await supabase
      .from('expense_entries')
      .insert({
        id: expenseId,
        tenant_id: tenantId,
        expense_no: expenseNo,
        expense_date: params.expenseDate,
        expense_account_id: params.expenseAccountId,
        vendor_id: params.vendorId ?? null,
        amount,
        payment_method: params.paymentMethod,
        bank_account_id: params.bankAccountId ?? null,
        title: params.title,
        description: params.description ?? '',
        attachment_url: params.attachmentUrl ?? '',
        approval_status: approvalStatus,
        approved_by: approvalStatus === 'approved' ? params.createdBy : null,
        approved_at: approvalStatus === 'approved' ? now : null,
        journal_entry_id: null,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (error || !insertedExp) throw new Error(error?.message || 'Failed to record expense.');

    let journalEntryId: string | null = null;
    if (approvalStatus === 'approved') {
      try {
        const creditCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);
        const je = await postJournalEntry(tenantId, {
          entryDate: params.expenseDate,
          sourceType: 'expense',
          sourceId: expenseId,
          description: `Expense ${expenseNo}: ${params.title}`,
          reference: expenseNo,
          createdBy: params.createdBy,
          lines: [
            {
              account_id: params.expenseAccountId,
              debit: amount,
              credit: 0,
              description: params.title,
              vendor_id: params.vendorId ?? null,
            },
            {
              account_id: creditCoaId,
              debit: 0,
              credit: amount,
              description: params.title,
              vendor_id: params.vendorId ?? null,
            },
          ],
        });
        journalEntryId = je.id;
      } catch (jeErr) {
        await supabase.from('expense_entries').delete().eq('id', expenseId).eq('tenant_id', tenantId);
        throw jeErr;
      }
      const { data: updatedExp } = await supabase
        .from('expense_entries')
        .update({ journal_entry_id: journalEntryId })
        .eq('id', expenseId)
        .eq('tenant_id', tenantId)
        .select('*')
        .single();
      return (updatedExp || { ...insertedExp, journal_entry_id: journalEntryId }) as ExpenseEntry;
    }

    return insertedExp as ExpenseEntry;
  }

  const expenseNo = nextSequenceNo(
    'EXP',
    bundle.expenseEntries.length,
    bundle.expenseEntries.map((e) => e.expense_no)
  );
  let journalEntryId: string | null = null;

  if (approvalStatus === 'approved') {
    const creditCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);
    const je = await postJournalEntry(tenantId, {
      entryDate: params.expenseDate,
      sourceType: 'expense',
      sourceId: expenseId,
      description: `Expense ${expenseNo}: ${params.title}`,
      reference: expenseNo,
      createdBy: params.createdBy,
      lines: [
        {
          account_id: params.expenseAccountId,
          debit: amount,
          credit: 0,
          description: params.title,
          vendor_id: params.vendorId ?? null,
        },
        {
          account_id: creditCoaId,
          debit: 0,
          credit: amount,
          description: params.title,
          vendor_id: params.vendorId ?? null,
        },
      ],
    });
    journalEntryId = je.id;
  }

  const newExpense: ExpenseEntry = {
    id: expenseId,
    tenant_id: tenantId,
    expense_no: expenseNo,
    expense_date: params.expenseDate,
    expense_account_id: params.expenseAccountId,
    vendor_id: params.vendorId ?? null,
    amount,
    payment_method: params.paymentMethod,
    bank_account_id: params.bankAccountId ?? null,
    title: params.title,
    description: params.description ?? '',
    attachment_url: params.attachmentUrl ?? '',
    approval_status: approvalStatus,
    approved_by: approvalStatus === 'approved' ? params.createdBy : null,
    approved_at: approvalStatus === 'approved' ? now : null,
    journal_entry_id: journalEntryId,
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    expenseEntries: [newExpense, ...cur.expenseEntries],
  }));

  return newExpense;
}

/**
 * Approves a pending expense entry and posts its balanced double-entry journal.
 */
export async function approveExpenseEntry(
  tenantId: string,
  expenseId: string,
  approverId: string
): Promise<ExpenseEntry> {
  assertErpTenantWritable(tenantId);
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: existing, error: fetchErr } = await supabase
      .from('expense_entries')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', expenseId)
      .single();

    if (fetchErr || !existing) throw new Error(fetchErr?.message || 'Expense entry not found.');
    const exp = existing as ExpenseEntry;
    const expStatus = String(exp.approval_status || '').trim().toLowerCase();
    if (expStatus === 'rejected') {
      throw new Error('Rejected expense entries cannot be approved.');
    }
    assertExpenseReviewerAuthorized(tenantId, exp.created_by, approverId);
    if (expStatus === 'approved' && exp.journal_entry_id) {
      return exp;
    }

    const creditCoaId = await resolveCashOrBankCoaId(tenantId, exp.payment_method, exp.bank_account_id);
    const je = await postJournalEntry(tenantId, {
      entryDate: exp.expense_date,
      sourceType: 'expense',
      sourceId: exp.id,
      description: `Approved Expense ${exp.expense_no}: ${exp.title}`,
      reference: exp.expense_no,
      createdBy: approverId,
      lines: [
        {
          account_id: exp.expense_account_id,
          debit: exp.amount,
          credit: 0,
          description: exp.title,
          vendor_id: exp.vendor_id,
        },
        {
          account_id: creditCoaId,
          debit: 0,
          credit: exp.amount,
          description: exp.title,
          vendor_id: exp.vendor_id,
        },
      ],
    });

    const { data: updated, error: updErr } = await supabase
      .from('expense_entries')
      .update({
        approval_status: 'approved',
        approved_by: approverId,
        approved_at: now,
        journal_entry_id: je.id,
      })
      .eq('id', expenseId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updErr || !updated) throw new Error(updErr?.message || 'Failed to approve expense.');
    return updated as ExpenseEntry;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const exp = bundle.expenseEntries.find((e) => e.id === expenseId);
  if (!exp) throw new Error('Expense entry not found.');
  const expStatus = String(exp.approval_status || '').trim().toLowerCase();
  if (expStatus === 'rejected') {
    throw new Error('Rejected expense entries cannot be approved.');
  }
  assertExpenseReviewerAuthorized(tenantId, exp.created_by, approverId);
  if (expStatus === 'approved' && exp.journal_entry_id) return exp;

  const creditCoaId = await resolveCashOrBankCoaId(tenantId, exp.payment_method, exp.bank_account_id);
  const je = await postJournalEntry(tenantId, {
    entryDate: exp.expense_date,
    sourceType: 'expense',
    sourceId: exp.id,
    description: `Approved Expense ${exp.expense_no}: ${exp.title}`,
    reference: exp.expense_no,
    createdBy: approverId,
    lines: [
      {
        account_id: exp.expense_account_id,
        debit: exp.amount,
        credit: 0,
        description: exp.title,
        vendor_id: exp.vendor_id,
      },
      {
        account_id: creditCoaId,
        debit: 0,
        credit: exp.amount,
        description: exp.title,
        vendor_id: exp.vendor_id,
      },
    ],
  });

  const updatedExp: ExpenseEntry = {
    ...exp,
    approval_status: 'approved',
    approved_by: approverId,
    approved_at: now,
    journal_entry_id: je.id,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    expenseEntries: cur.expenseEntries.map((e) => (e.id === expenseId ? updatedExp : e)),
  }));

  return updatedExp;
}

/**
 * Rejects a pending expense entry without posting any general ledger journal.
 */
export async function rejectExpenseEntry(
  tenantId: string,
  expenseId: string,
  reviewerId: string,
  reason: string = 'Rejected by reviewer'
): Promise<ExpenseEntry> {
  assertErpTenantWritable(tenantId);
  const now = nowIso();
  const cleanReason = String(reason || '').trim();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: existing, error: fetchErr } = await supabase
      .from('expense_entries')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', expenseId)
      .single();

    if (fetchErr || !existing) throw new Error(fetchErr?.message || 'Expense entry not found.');
    const exp = existing as ExpenseEntry;
    const expStatus = String(exp.approval_status || '').trim().toLowerCase();
    assertExpenseReviewerAuthorized(tenantId, exp.created_by, reviewerId);
    if (expStatus === 'approved') {
      throw new Error('Approved expense entries cannot be rejected (reverse the journal instead).');
    }
    if (expStatus === 'rejected') return exp;

    const nextDesc = cleanReason
      ? `${exp.description ? `${exp.description} ` : ''}[Rejected: ${cleanReason}]`
      : exp.description;

    const { data: updated, error: updErr } = await supabase
      .from('expense_entries')
      .update({
        approval_status: 'rejected',
        approved_by: reviewerId,
        approved_at: now,
        description: nextDesc,
      })
      .eq('id', expenseId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updErr || !updated) throw new Error(updErr?.message || 'Failed to reject expense.');
    return updated as ExpenseEntry;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const exp = bundle.expenseEntries.find((e) => e.id === expenseId);
  if (!exp) throw new Error('Expense entry not found.');
  const expStatus = String(exp.approval_status || '').trim().toLowerCase();
  assertExpenseReviewerAuthorized(tenantId, exp.created_by, reviewerId);
  if (expStatus === 'approved') {
    throw new Error('Approved expense entries cannot be rejected (reverse the journal instead).');
  }
  if (expStatus === 'rejected') return exp;

  const nextDesc = cleanReason
    ? `${exp.description ? `${exp.description} ` : ''}[Rejected: ${cleanReason}]`
    : exp.description;

  const updatedExp: ExpenseEntry = {
    ...exp,
    approval_status: 'rejected',
    approved_by: reviewerId,
    approved_at: now,
    description: nextDesc,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    expenseEntries: cur.expenseEntries.map((e) => (e.id === expenseId ? updatedExp : e)),
    auditLogs: [
      {
        id: createId('aud-rej'),
        tenant_id: tenantId,
        user_id: reviewerId,
        user_name: reviewerId,
        action: 'expense_rejected',
        entity_type: 'expense_entry',
        entity_id: expenseId,
        old_values: { approval_status: exp.approval_status },
        new_values: { approval_status: 'rejected', reason: cleanReason },
        created_at: now,
      },
      ...(cur.auditLogs ?? []),
    ],
  }));

  return updatedExp;
}

// ============================================================================
// 6. Vendors, Vendor Bills & Vendor Payments (Accounts Payable)
// ============================================================================

export interface CreateVendorParams {
  vendorCode?: string;
  name: string;
  category?: string;
  phone?: string;
  email?: string;
  address?: string;
  ntnCnic?: string;
  openingBalance?: number;
}

export async function createVendor(tenantId: string, params: CreateVendorParams): Promise<Vendor> {
  assertErpTenantWritable(tenantId);
  const vendorId = createId('vnd');
  const now = nowIso();
  const openingBalance = roundMoney(sanitizeMoney(params.openingBalance ?? 0));
  const supabase = getSupabaseClient();

  if (supabase) {
    const [{ count }, { data: recentCodes }] = await Promise.all([
      supabase
        .from('vendors')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('vendors')
        .select('vendor_code')
        .eq('tenant_id', tenantId)
        .order('vendor_code', { ascending: false })
        .limit(50),
    ]);
    const vendorCode =
      params.vendorCode ||
      nextSequenceNo(
        'VND',
        count ?? 0,
        (recentCodes ?? []).map((r) => r.vendor_code as string | null)
      );

    const { data, error } = await supabase
      .from('vendors')
      .insert({
        id: vendorId,
        tenant_id: tenantId,
        vendor_code: vendorCode,
        name: params.name,
        category: params.category ?? 'General',
        phone: params.phone ?? '',
        email: params.email ?? '',
        address: params.address ?? '',
        ntn_cnic: params.ntnCnic ?? '',
        opening_balance: openingBalance,
        is_active: true,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to create vendor.');
    return data as Vendor;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const vendorCode =
    params.vendorCode ||
    nextSequenceNo(
      'VND',
      bundle.vendors.length,
      bundle.vendors.map((v) => v.vendor_code)
    );
  const newVendor: Vendor = {
    id: vendorId,
    tenant_id: tenantId,
    vendor_code: vendorCode,
    name: params.name,
    category: params.category ?? 'General',
    phone: params.phone ?? '',
    email: params.email ?? '',
    address: params.address ?? '',
    ntn_cnic: params.ntnCnic ?? '',
    opening_balance: openingBalance,
    is_active: true,
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    vendors: [...cur.vendors, newVendor],
  }));
  return newVendor;
}

export interface CreateVendorBillParams {
  vendorId: string;
  billDate: string;
  dueDate: string;
  expenseAccountId: string;
  description: string;
  totalAmount: number;
  createdBy: string;
}

/**
 * Creates a vendor bill and posts Debit Expense head, Credit 2130 Accounts Payable.
 */
export async function createVendorBill(
  tenantId: string,
  params: CreateVendorBillParams
): Promise<VendorBill> {
  assertErpTenantWritable(tenantId);
  const totalAmount = roundMoney(sanitizeMoney(params.totalAmount));
  if (totalAmount <= 0) {
    throw new Error('Vendor bill amount must be greater than zero.');
  }

  const apCoaId = await resolveCoaAccountId(tenantId, '2130');
  const billId = createId('bill');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const [{ count }, { data: recentBills }] = await Promise.all([
      supabase
        .from('vendor_bills')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('vendor_bills')
        .select('bill_no')
        .eq('tenant_id', tenantId)
        .order('bill_no', { ascending: false })
        .limit(50),
    ]);
    const billNo = nextSequenceNo(
      'BILL',
      count ?? 0,
      (recentBills ?? []).map((r) => r.bill_no as string | null)
    );

    // Insert vendor_bills FIRST so a failed JE post can never leave an orphaned Journal Entry
    const { data: insertedBill, error } = await supabase
      .from('vendor_bills')
      .insert({
        id: billId,
        tenant_id: tenantId,
        vendor_id: params.vendorId,
        bill_no: billNo,
        bill_date: params.billDate,
        due_date: params.dueDate,
        expense_account_id: params.expenseAccountId,
        description: params.description,
        total_amount: totalAmount,
        paid_amount: 0,
        balance_amount: totalAmount,
        status: 'unpaid',
        journal_entry_id: null,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (error || !insertedBill) throw new Error(error?.message || 'Failed to create vendor bill.');

    let je: PostJournalEntryResult;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: params.billDate,
        sourceType: 'vendor_bill',
        sourceId: billId,
        description: `Vendor Bill ${billNo}: ${params.description}`,
        reference: billNo,
        createdBy: params.createdBy,
        lines: [
          { account_id: params.expenseAccountId, debit: totalAmount, credit: 0, description: params.description, vendor_id: params.vendorId },
          { account_id: apCoaId, debit: 0, credit: totalAmount, description: params.description, vendor_id: params.vendorId },
        ],
      });
    } catch (jeErr) {
      await supabase.from('vendor_bills').delete().eq('id', billId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updatedBill } = await supabase
      .from('vendor_bills')
      .update({ journal_entry_id: je.id })
      .eq('id', billId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    return (updatedBill || { ...insertedBill, journal_entry_id: je.id }) as VendorBill;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const billNo = nextSequenceNo(
    'BILL',
    bundle.vendorBills.length,
    bundle.vendorBills.map((b) => b.bill_no)
  );
  const je = await postJournalEntry(tenantId, {
    entryDate: params.billDate,
    sourceType: 'vendor_bill',
    sourceId: billId,
    description: `Vendor Bill ${billNo}: ${params.description}`,
    reference: billNo,
    createdBy: params.createdBy,
    lines: [
      { account_id: params.expenseAccountId, debit: totalAmount, credit: 0, description: params.description, vendor_id: params.vendorId },
      { account_id: apCoaId, debit: 0, credit: totalAmount, description: params.description, vendor_id: params.vendorId },
    ],
  });

  const bill: VendorBill = {
    id: billId,
    tenant_id: tenantId,
    vendor_id: params.vendorId,
    bill_no: billNo,
    bill_date: params.billDate,
    due_date: params.dueDate,
    expense_account_id: params.expenseAccountId,
    description: params.description,
    total_amount: totalAmount,
    paid_amount: 0,
    balance_amount: totalAmount,
    status: 'unpaid',
    journal_entry_id: je.id,
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    vendorBills: [bill, ...cur.vendorBills],
  }));

  return bill;
}

export interface PayVendorBillParams {
  vendorId: string;
  billId: string;
  paymentDate: string;
  amount: number;
  paymentMethod: 'cash' | 'bank';
  bankAccountId?: string | null;
  reference?: string;
  createdBy: string;
}

/**
 * Pays a vendor bill, posts Debit 2130 Accounts Payable, Credit Cash/Bank,
 * and updates the bill's paid_amount, balance_amount, and status.
 */
export async function payVendorBill(
  tenantId: string,
  params: PayVendorBillParams
): Promise<VendorPayment> {
  assertErpTenantWritable(tenantId);
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Vendor payment amount must be greater than zero.');
  }

  const apCoaId = await resolveCoaAccountId(tenantId, '2130');
  const creditCoaId = await resolveCashOrBankCoaId(tenantId, params.paymentMethod, params.bankAccountId);
  const payId = createId('vpay');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: billRow, error: billErr } = await supabase
      .from('vendor_bills')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', params.billId)
      .single();

    if (billErr || !billRow) throw new Error(billErr?.message || 'Vendor bill not found.');
    const bill = billRow as VendorBill;
    if (amount > bill.balance_amount) {
      throw new Error(`Payment (${amount}) exceeds bill balance (${bill.balance_amount}).`);
    }

    const [{ count }, { data: recentVpays }] = await Promise.all([
      supabase
        .from('vendor_payments')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('vendor_payments')
        .select('payment_no')
        .eq('tenant_id', tenantId)
        .order('payment_no', { ascending: false })
        .limit(50),
    ]);
    const paymentNo = nextSequenceNo(
      'VPAY',
      count ?? 0,
      (recentVpays ?? []).map((r) => r.payment_no as string | null)
    );

    // Insert vendor_payments FIRST so a failed JE post can never leave an orphaned Journal Entry
    const { data: insertedPay, error: payErr } = await supabase
      .from('vendor_payments')
      .insert({
        id: payId,
        tenant_id: tenantId,
        vendor_id: params.vendorId,
        bill_id: params.billId,
        payment_no: paymentNo,
        payment_date: params.paymentDate,
        amount,
        payment_method: params.paymentMethod,
        bank_account_id: params.bankAccountId ?? null,
        reference: params.reference ?? '',
        journal_entry_id: null,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (payErr || !insertedPay) throw new Error(payErr?.message || 'Failed to record vendor payment.');

    let je: PostJournalEntryResult;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: params.paymentDate,
        sourceType: 'vendor_payment',
        sourceId: payId,
        description: `Vendor Payment ${paymentNo} for ${bill.bill_no}`,
        reference: params.reference || paymentNo,
        createdBy: params.createdBy,
        lines: [
          { account_id: apCoaId, debit: amount, credit: 0, description: `Payment for ${bill.bill_no}`, vendor_id: params.vendorId },
          { account_id: creditCoaId, debit: 0, credit: amount, description: `Payment for ${bill.bill_no}`, vendor_id: params.vendorId },
        ],
      });
    } catch (jeErr) {
      await supabase.from('vendor_payments').delete().eq('id', payId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updatedPay } = await supabase
      .from('vendor_payments')
      .update({ journal_entry_id: je.id })
      .eq('id', payId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    const nextPaid = roundMoney(bill.paid_amount + amount);
    const nextBalance = roundMoney(Math.max(0, bill.balance_amount - amount));
    await supabase
      .from('vendor_bills')
      .update({
        paid_amount: nextPaid,
        balance_amount: nextBalance,
        status: nextBalance <= 0 ? 'paid' : 'partial',
      })
      .eq('id', params.billId)
      .eq('tenant_id', tenantId);

    return (updatedPay || { ...insertedPay, journal_entry_id: je.id }) as VendorPayment;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const bill = bundle.vendorBills.find((b) => b.id === params.billId);
  if (!bill) throw new Error('Vendor bill not found.');
  if (amount > bill.balance_amount) {
    throw new Error(`Payment (${amount}) exceeds bill balance (${bill.balance_amount}).`);
  }

  const paymentNo = nextSequenceNo(
    'VPAY',
    bundle.vendorPayments.length,
    bundle.vendorPayments.map((p) => p.payment_no)
  );
  const je = await postJournalEntry(tenantId, {
    entryDate: params.paymentDate,
    sourceType: 'vendor_payment',
    sourceId: payId,
    description: `Vendor Payment ${paymentNo} for ${bill.bill_no}`,
    reference: params.reference || paymentNo,
    createdBy: params.createdBy,
    lines: [
      { account_id: apCoaId, debit: amount, credit: 0, description: `Payment for ${bill.bill_no}`, vendor_id: params.vendorId },
      { account_id: creditCoaId, debit: 0, credit: amount, description: `Payment for ${bill.bill_no}`, vendor_id: params.vendorId },
    ],
  });

  const payment: VendorPayment = {
    id: payId,
    tenant_id: tenantId,
    vendor_id: params.vendorId,
    bill_id: params.billId,
    payment_no: paymentNo,
    payment_date: params.paymentDate,
    amount,
    payment_method: params.paymentMethod,
    bank_account_id: params.bankAccountId ?? null,
    reference: params.reference ?? '',
    journal_entry_id: je.id,
    created_by: params.createdBy,
    created_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    vendorPayments: [payment, ...cur.vendorPayments],
    vendorBills: cur.vendorBills.map((b) => {
      if (b.id !== params.billId) return b;
      const nextPaid = roundMoney(b.paid_amount + amount);
      const nextBalance = roundMoney(Math.max(0, b.balance_amount - amount));
      return {
        ...b,
        paid_amount: nextPaid,
        balance_amount: nextBalance,
        status: nextBalance <= 0 ? 'paid' : 'partial',
        updated_at: now,
      };
    }),
  }));

  return payment;
}

// ============================================================================
// 7. Banking, Contra Transfers & Bank Reconciliation
// ============================================================================

export interface CreateBankAccountParams {
  accountName: string;
  bankName: string;
  accountNumber: string;
  iban?: string;
  coaAccountId?: string;
  openingBalance?: number;
  isDefault?: boolean;
}

export async function createBankAccount(
  tenantId: string,
  params: CreateBankAccountParams
): Promise<BankAccount> {
  assertErpTenantWritable(tenantId);
  const coaAccountId = await resolveCoaAccountId(tenantId, '1120', params.coaAccountId);
  const openingBalance = roundMoney(sanitizeMoney(params.openingBalance ?? 0));
  const bankId = createId('bnk');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data, error } = await supabase
      .from('bank_accounts')
      .insert({
        id: bankId,
        tenant_id: tenantId,
        account_name: params.accountName,
        bank_name: params.bankName,
        account_number: params.accountNumber,
        iban: params.iban ?? '',
        coa_account_id: coaAccountId,
        opening_balance: openingBalance,
        is_default: Boolean(params.isDefault),
        is_active: true,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to create bank account.');
    return data as BankAccount;
  }

  const bank: BankAccount = {
    id: bankId,
    tenant_id: tenantId,
    account_name: params.accountName,
    bank_name: params.bankName,
    account_number: params.accountNumber,
    iban: params.iban ?? '',
    coa_account_id: coaAccountId,
    opening_balance: openingBalance,
    is_default: Boolean(params.isDefault),
    is_active: true,
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    bankAccounts: [...cur.bankAccounts, bank],
  }));

  return bank;
}

export interface RecordBankContraTransferParams {
  bankAccountId: string;
  txDate: string;
  direction: 'cash_to_bank' | 'bank_to_cash';
  amount: number;
  reference?: string;
  description?: string;
  createdBy: string;
}

/**
 * Records a Cash <-> Bank contra transfer, posting a balanced journal and creating
 * the corresponding bank_transactions row.
 */
export async function recordBankContraTransfer(
  tenantId: string,
  params: RecordBankContraTransferParams
): Promise<BankTransaction> {
  assertErpTenantWritable(tenantId);
  const amount = roundMoney(sanitizeMoney(params.amount));
  if (amount <= 0) {
    throw new Error('Transfer amount must be greater than zero.');
  }

  const cashCoaId = await resolveCoaAccountId(tenantId, '1110');
  const bankCoaId = await resolveCashOrBankCoaId(tenantId, 'bank', params.bankAccountId);
  const isDeposit = params.direction === 'cash_to_bank';

  const debitCoaId = isDeposit ? bankCoaId : cashCoaId;
  const creditCoaId = isDeposit ? cashCoaId : bankCoaId;
  const desc = params.description || (isDeposit ? 'Cash deposited to Bank' : 'Cash withdrawn from Bank');

  const txId = createId('btx');
  const je = await postJournalEntry(tenantId, {
    entryDate: params.txDate,
    sourceType: 'contra_transfer',
    sourceId: txId,
    description: desc,
    reference: params.reference ?? '',
    createdBy: params.createdBy,
    lines: [
      { account_id: debitCoaId, debit: amount, credit: 0, description: desc },
      { account_id: creditCoaId, debit: 0, credit: amount, description: desc },
    ],
  });

  const txType = isDeposit ? 'deposit' : 'withdrawal';
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data, error } = await supabase
      .from('bank_transactions')
      .insert({
        id: txId,
        tenant_id: tenantId,
        bank_account_id: params.bankAccountId,
        tx_date: params.txDate,
        tx_type: txType,
        amount,
        reference: params.reference ?? '',
        description: desc,
        is_reconciled: false,
        reconciliation_id: null,
        journal_entry_id: je.id,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to record bank transaction.');
    return data as BankTransaction;
  }

  const tx: BankTransaction = {
    id: txId,
    tenant_id: tenantId,
    bank_account_id: params.bankAccountId,
    tx_date: params.txDate,
    tx_type: txType,
    amount,
    reference: params.reference ?? '',
    description: desc,
    is_reconciled: false,
    reconciliation_id: null,
    journal_entry_id: je.id,
    created_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    bankTransactions: [tx, ...cur.bankTransactions],
  }));

  return tx;
}

export interface CompleteBankReconciliationParams {
  bankAccountId: string;
  statementDate: string;
  statementEndingBalance: number;
  bookBalance: number;
  reconciledTransactionIds: string[];
  reconciledBy: string;
}

export async function completeBankReconciliation(
  tenantId: string,
  params: CompleteBankReconciliationParams
): Promise<BankReconciliation> {
  assertErpTenantWritable(tenantId);
  const recId = createId('brec');
  const stmtBal = Number.isFinite(params.statementEndingBalance)
    ? roundMoney(params.statementEndingBalance)
    : 0;
  const bookBal = Number.isFinite(params.bookBalance) ? roundMoney(params.bookBalance) : 0;
  const diff = roundMoney(stmtBal - bookBal);
  const isDiscrepancy = Math.abs(diff) >= 0.01;
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    // Live Postgres CHECK constraint allows ('draft', 'completed'); use 'draft' on discrepancy
    const supabaseStatus: BankReconciliation['status'] = isDiscrepancy ? 'draft' : 'completed';
    const { data, error } = await supabase
      .from('bank_reconciliations')
      .insert({
        id: recId,
        tenant_id: tenantId,
        bank_account_id: params.bankAccountId,
        statement_date: params.statementDate,
        statement_ending_balance: stmtBal,
        book_balance: bookBal,
        difference: diff,
        status: supabaseStatus,
        reconciled_by: params.reconciledBy,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to save bank reconciliation.');

    if (params.reconciledTransactionIds.length > 0) {
      await supabase
        .from('bank_transactions')
        .update({ is_reconciled: true, reconciliation_id: recId })
        .eq('tenant_id', tenantId)
        .in('id', params.reconciledTransactionIds);
    }

    return data as BankReconciliation;
  }

  const localStatus: BankReconciliation['status'] = isDiscrepancy ? 'draft' : 'completed';
  const rec: BankReconciliation = {
    id: recId,
    tenant_id: tenantId,
    bank_account_id: params.bankAccountId,
    statement_date: params.statementDate,
    statement_ending_balance: stmtBal,
    book_balance: bookBal,
    difference: diff,
    status: localStatus,
    reconciled_by: params.reconciledBy,
    created_at: now,
  };

  const txSet = new Set(params.reconciledTransactionIds);
  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    bankReconciliations: [rec, ...cur.bankReconciliations],
    bankTransactions: cur.bankTransactions.map((tx) =>
      txSet.has(tx.id) ? { ...tx, is_reconciled: true, reconciliation_id: recId } : tx
    ),
  }));

  return rec;
}

// ============================================================================
// 8. Payroll Processing & Disbursement
// ============================================================================

export interface PayrollItemInput {
  employeeId: string;
  employeeName: string;
  employeeRole: string;
  basicSalary: number;
  allowances?: number;
  deductions?: number;
  advanceRecovery?: number;
}

export interface RunMonthlyPayrollParams {
  payrollMonth: string;
  runDate: string;
  items: PayrollItemInput[];
  createdBy: string;
}

/**
 * Generates a monthly payroll run + items and posts accrual journal:
 * Debit 5100 Staff & Teachers Salary Expense, Credit 2110 Salaries Payable.
 */
export async function runMonthlyPayroll(
  tenantId: string,
  params: RunMonthlyPayrollParams
): Promise<PayrollRun> {
  assertErpTenantWritable(tenantId);
  assertActivePermission('salary.disburse', 'runMonthlyPayroll');
  const normalizedMonth = String(params.payrollMonth || '').trim();
  if (!normalizedMonth) {
    throw new Error('Payroll month is required.');
  }
  if (!params.items || params.items.length === 0) {
    throw new Error('At least one employee payroll item is required.');
  }

  const seenEmployeeIds = new Set<string>();
  for (const item of params.items) {
    const empKey = String(item.employeeId || '').trim().toLowerCase();
    if (!empKey) {
      throw new Error('Each payroll item requires a valid employeeId.');
    }
    if (seenEmployeeIds.has(empKey)) {
      throw new Error(`Duplicate employee "${item.employeeName || item.employeeId}" in payroll run.`);
    }
    seenEmployeeIds.add(empKey);
  }

  const computedItems = params.items.map((item) => {
    const basic = roundMoney(sanitizeMoney(item.basicSalary));
    const allowances = roundMoney(sanitizeMoney(item.allowances ?? 0));
    const rawDeductions = roundMoney(sanitizeMoney(item.deductions ?? 0));
    const rawAdvanceRecovery = roundMoney(sanitizeMoney(item.advanceRecovery ?? 0));
    const gross = roundMoney(basic + allowances);
    const deductions = roundMoney(Math.min(gross, rawDeductions));
    const advanceRecovery = roundMoney(Math.min(roundMoney(gross - deductions), rawAdvanceRecovery));
    const totalDed = roundMoney(deductions + advanceRecovery);
    const net = roundMoney(Math.max(0, gross - totalDed));
    return {
      employee_id: item.employeeId,
      employee_name: item.employeeName,
      employee_role: item.employeeRole,
      basic_salary: basic,
      allowances,
      deductions,
      advance_recovery: advanceRecovery,
      net_salary: net,
      gross,
      totalDed,
    };
  });

  const totalGross = roundMoney(computedItems.reduce((s, i) => s + i.gross, 0));
  const totalOtherDeductions = roundMoney(computedItems.reduce((s, i) => s + i.deductions, 0));
  const totalAdvanceRecovery = roundMoney(computedItems.reduce((s, i) => s + i.advance_recovery, 0));
  const totalDeductions = roundMoney(totalOtherDeductions + totalAdvanceRecovery);
  const totalNet = roundMoney(computedItems.reduce((s, i) => s + i.net_salary, 0));

  if (totalNet <= 0) {
    throw new Error('Total net payroll must be greater than zero.');
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data: existingRuns } = await supabase
      .from('payroll_runs')
      .select('id, payroll_month')
      .eq('tenant_id', tenantId)
      .ilike('payroll_month', normalizedMonth)
      .limit(1);
    if (existingRuns && existingRuns.length > 0) {
      throw new Error(`Payroll run for "${normalizedMonth}" already exists.`);
    }
  } else {
    const bundleCheck = getOrInitLocalBundle(tenantId);
    const duplicate = bundleCheck.payrollRuns.some(
      (r) => r.payroll_month.trim().toLowerCase() === normalizedMonth.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`Payroll run for "${normalizedMonth}" already exists.`);
    }
  }

  const salaryExpCoaId = await resolveCoaAccountId(tenantId, '5100');
  const salaryPayableCoaId = await resolveCoaAccountId(tenantId, '2110');
  const advanceReceivableCoaId =
    totalAdvanceRecovery > 0
      ? (await resolveOptionalCoaAccountId(tenantId, ['1150', '1200'])) ?? salaryPayableCoaId
      : null;
  const deductionsPayableCoaId =
    totalOtherDeductions > 0
      ? (await resolveOptionalCoaAccountId(tenantId, ['2140', '2150', '2130'])) ?? salaryPayableCoaId
      : null;

  const creditTotal = roundMoney(totalNet + totalAdvanceRecovery + totalOtherDeductions);
  const balancedGross = roundMoney(totalGross === creditTotal ? totalGross : creditTotal);
  const payrollLines: JournalLineInput[] = [
    {
      account_id: salaryExpCoaId,
      debit: balancedGross,
      credit: 0,
      description: `Gross salaries for ${params.payrollMonth}`,
    },
    {
      account_id: salaryPayableCoaId,
      debit: 0,
      credit: totalNet,
      description: `Net salaries payable for ${params.payrollMonth}`,
    },
  ];
  if (totalAdvanceRecovery > 0 && advanceReceivableCoaId) {
    payrollLines.push({
      account_id: advanceReceivableCoaId,
      debit: 0,
      credit: totalAdvanceRecovery,
      description: `Staff advance recovery for ${params.payrollMonth}`,
    });
  }
  if (totalOtherDeductions > 0 && deductionsPayableCoaId) {
    payrollLines.push({
      account_id: deductionsPayableCoaId,
      debit: 0,
      credit: totalOtherDeductions,
      description: `Payroll deductions for ${params.payrollMonth}`,
    });
  }

  const runId = createId('pr');
  const now = nowIso();

  if (supabase) {
    const [{ count }, { data: recentRunNos }] = await Promise.all([
      supabase
        .from('payroll_runs')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('payroll_runs')
        .select('run_no')
        .eq('tenant_id', tenantId)
        .order('run_no', { ascending: false })
        .limit(50),
    ]);
    const runNo = nextSequenceNo(
      'PAY',
      count ?? 0,
      (recentRunNos ?? []).map((r) => r.run_no as string | null)
    );

    // Insert payroll_runs + payroll_items FIRST so a failed JE post can never leave an orphaned Journal Entry
    const { data: runRow, error: runErr } = await supabase
      .from('payroll_runs')
      .insert({
        id: runId,
        tenant_id: tenantId,
        run_no: runNo,
        payroll_month: params.payrollMonth,
        run_date: params.runDate,
        total_gross: totalGross,
        total_deductions: totalDeductions,
        total_net: totalNet,
        status: 'draft',
        payment_method: null,
        journal_entry_id: null,
        payment_journal_entry_id: null,
        approved_by: params.createdBy,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (runErr || !runRow) throw new Error(runErr?.message || 'Failed to create payroll run.');

    const itemRows = computedItems.map((it) => ({
      id: createId('pri'),
      tenant_id: tenantId,
      payroll_run_id: runId,
      employee_id: it.employee_id,
      employee_name: it.employee_name,
      employee_role: it.employee_role,
      basic_salary: it.basic_salary,
      allowances: it.allowances,
      deductions: it.deductions,
      advance_recovery: it.advance_recovery,
      net_salary: it.net_salary,
    }));
    const { error: itemsErr } = await supabase.from('payroll_items').insert(itemRows);
    if (itemsErr) {
      await supabase.from('payroll_runs').delete().eq('id', runId).eq('tenant_id', tenantId);
      throw new Error(itemsErr.message || 'Failed to create payroll items.');
    }

    let je: PostJournalEntryResult;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: params.runDate,
        sourceType: 'payroll_accrual',
        sourceId: runId,
        description: `Payroll Accrual ${runNo} (${params.payrollMonth})`,
        reference: runNo,
        createdBy: params.createdBy,
        lines: payrollLines,
      });
    } catch (jeErr) {
      await supabase.from('payroll_items').delete().eq('payroll_run_id', runId).eq('tenant_id', tenantId);
      await supabase.from('payroll_runs').delete().eq('id', runId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updatedRun } = await supabase
      .from('payroll_runs')
      .update({ journal_entry_id: je.id, status: 'posted' })
      .eq('id', runId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    return (updatedRun || { ...runRow, journal_entry_id: je.id, status: 'posted' }) as PayrollRun;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const runNo = nextSequenceNo(
    'PAY',
    bundle.payrollRuns.length,
    bundle.payrollRuns.map((r) => r.run_no)
  );

  const je = await postJournalEntry(tenantId, {
    entryDate: params.runDate,
    sourceType: 'payroll_accrual',
    sourceId: runId,
    description: `Payroll Accrual ${runNo} (${params.payrollMonth})`,
    reference: runNo,
    createdBy: params.createdBy,
    lines: payrollLines,
  });

  const run: PayrollRun = {
    id: runId,
    tenant_id: tenantId,
    run_no: runNo,
    payroll_month: params.payrollMonth,
    run_date: params.runDate,
    total_gross: totalGross,
    total_deductions: totalDeductions,
    total_net: totalNet,
    status: 'posted',
    payment_method: null,
    journal_entry_id: je.id,
    payment_journal_entry_id: null,
    approved_by: params.createdBy,
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  const items: PayrollItem[] = computedItems.map((it) => ({
    id: createId('pri'),
    tenant_id: tenantId,
    payroll_run_id: runId,
    employee_id: it.employee_id,
    employee_name: it.employee_name,
    employee_role: it.employee_role,
    basic_salary: it.basic_salary,
    allowances: it.allowances,
    deductions: it.deductions,
    advance_recovery: it.advance_recovery,
    net_salary: it.net_salary,
    created_at: now,
  }));

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    payrollRuns: [run, ...cur.payrollRuns],
    payrollItems: [...cur.payrollItems, ...items],
  }));

  return run;
}

/**
 * Disburses a posted payroll run: Debit 2110 Salaries Payable, Credit Cash/Bank.
 */
export async function payPayrollRun(
  tenantId: string,
  runId: string,
  paymentMethod: 'cash' | 'bank',
  bankAccountId: string | null,
  paidBy: string
): Promise<PayrollRun> {
  assertErpTenantWritable(tenantId);
  assertActivePermission('salary.disburse', 'payPayrollRun');
  const salaryPayableCoaId = await resolveCoaAccountId(tenantId, '2110');
  const creditCoaId = await resolveCashOrBankCoaId(tenantId, paymentMethod, bankAccountId);
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: runRow, error: fetchErr } = await supabase
      .from('payroll_runs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', runId)
      .single();

    if (fetchErr || !runRow) throw new Error(fetchErr?.message || 'Payroll run not found.');
    const run = runRow as PayrollRun;
    if (run.status === 'paid') return run;
    if (run.status !== 'posted') {
      throw new Error(`Payroll run ${run.run_no} must be in 'posted' status before disbursement (current: ${run.status}).`);
    }

    const je = await postJournalEntry(tenantId, {
      entryDate: todayIso(),
      sourceType: 'payroll_payment',
      sourceId: run.id,
      description: `Payroll Disbursement ${run.run_no} (${run.payroll_month})`,
      reference: run.run_no,
      createdBy: paidBy,
      lines: [
        { account_id: salaryPayableCoaId, debit: run.total_net, credit: 0, description: `Disbursement ${run.run_no}` },
        { account_id: creditCoaId, debit: 0, credit: run.total_net, description: `Disbursement ${run.run_no}` },
      ],
    });

    const { data: updated, error: updErr } = await supabase
      .from('payroll_runs')
      .update({
        status: 'paid',
        payment_method: paymentMethod,
        payment_journal_entry_id: je.id,
      })
      .eq('id', runId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updErr || !updated) throw new Error(updErr?.message || 'Failed to update payroll run.');
    return updated as PayrollRun;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const run = bundle.payrollRuns.find((r) => r.id === runId);
  if (!run) throw new Error('Payroll run not found.');
  if (run.status === 'paid') return run;
  if (run.status !== 'posted') {
    throw new Error(`Payroll run ${run.run_no} must be in 'posted' status before disbursement (current: ${run.status}).`);
  }

  const je = await postJournalEntry(tenantId, {
    entryDate: todayIso(),
    sourceType: 'payroll_payment',
    sourceId: run.id,
    description: `Payroll Disbursement ${run.run_no} (${run.payroll_month})`,
    reference: run.run_no,
    createdBy: paidBy,
    lines: [
      { account_id: salaryPayableCoaId, debit: run.total_net, credit: 0, description: `Disbursement ${run.run_no}` },
      { account_id: creditCoaId, debit: 0, credit: run.total_net, description: `Disbursement ${run.run_no}` },
    ],
  });

  const updatedRun: PayrollRun = {
    ...run,
    status: 'paid',
    payment_method: paymentMethod,
    payment_journal_entry_id: je.id,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    payrollRuns: cur.payrollRuns.map((r) => (r.id === runId ? updatedRun : r)),
  }));

  return updatedRun;
}

// ============================================================================
// 9. Fixed Assets & Depreciation
// ============================================================================

export interface RegisterFixedAssetParams {
  assetCode?: string;
  name: string;
  category: string;
  purchaseDate: string;
  purchaseCost: number;
  salvageValue?: number;
  usefulLifeMonths: number;
  assetAccountId?: string;
}

export async function registerFixedAsset(
  tenantId: string,
  params: RegisterFixedAssetParams
): Promise<FixedAsset> {
  assertErpTenantWritable(tenantId);
  if (!Number.isFinite(params.purchaseCost) || params.purchaseCost <= 0) {
    throw new Error('Asset purchase cost must be greater than zero.');
  }
  const purchaseCost = roundMoney(sanitizeMoney(params.purchaseCost));
  const salvageValue = roundMoney(sanitizeMoney(params.salvageValue ?? 0));
  if (salvageValue > purchaseCost) {
    throw new Error('Asset salvage value cannot exceed purchase cost.');
  }
  const assetAccountId = await resolveCoaAccountId(tenantId, '1210', params.assetAccountId);
  const usefulLifeMonths = Math.max(1, Math.round(params.usefulLifeMonths));
  const assetId = createId('ast');
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const [{ count }, { data: recentAssetCodes }] = await Promise.all([
      supabase
        .from('assets')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId),
      supabase
        .from('assets')
        .select('asset_code')
        .eq('tenant_id', tenantId)
        .order('asset_code', { ascending: false })
        .limit(50),
    ]);
    const assetCode =
      params.assetCode ||
      nextSequenceNo(
        'AST',
        count ?? 0,
        (recentAssetCodes ?? []).map((r) => r.asset_code as string | null)
      );

    const { data, error } = await supabase
      .from('assets')
      .insert({
        id: assetId,
        tenant_id: tenantId,
        asset_code: assetCode,
        name: params.name,
        category: params.category,
        purchase_date: params.purchaseDate,
        purchase_cost: purchaseCost,
        salvage_value: salvageValue,
        useful_life_months: usefulLifeMonths,
        depreciation_method: 'straight_line',
        accumulated_depreciation: 0,
        asset_account_id: assetAccountId,
        status: 'active',
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to register fixed asset.');
    return data as FixedAsset;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const assetCode =
    params.assetCode ||
    nextSequenceNo(
      'AST',
      bundle.assets.length,
      bundle.assets.map((a) => a.asset_code)
    );
  const asset: FixedAsset = {
    id: assetId,
    tenant_id: tenantId,
    asset_code: assetCode,
    name: params.name,
    category: params.category,
    purchase_date: params.purchaseDate,
    purchase_cost: purchaseCost,
    salvage_value: salvageValue,
    useful_life_months: usefulLifeMonths,
    depreciation_method: 'straight_line',
    accumulated_depreciation: 0,
    asset_account_id: assetAccountId,
    status: 'active',
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    assets: [asset, ...cur.assets],
  }));

  return asset;
}

/**
 * Posts straight-line monthly depreciation for a fixed asset:
 * Debit 5800 Depreciation Expense, Credit 1219 Accumulated Depreciation.
 */
export async function postAssetDepreciation(
  tenantId: string,
  assetId: string,
  periodMonth: string,
  postedBy: string
): Promise<DepreciationEntry> {
  assertErpTenantWritable(tenantId);
  const cleanPeriod = String(periodMonth || '').trim();
  if (!/^\d{4}-\d{2}$/.test(cleanPeriod)) {
    throw new Error('periodMonth must be formatted as YYYY-MM.');
  }
  const depExpCoaId = await resolveCoaAccountId(tenantId, '5800');
  const accumDepCoaId = await resolveCoaAccountId(tenantId, '1219');
  const depId = createId('dep');
  const now = nowIso();
  const supabase = getSupabaseClient();

  const computeMonthlyAmount = (asset: FixedAsset): number => {
    if (asset.status === 'disposed') {
      throw new Error(`Disposed asset ${asset.name} cannot be depreciated.`);
    }
    const depreciable = roundMoney(Math.max(0, asset.purchase_cost - asset.salvage_value));
    const remaining = roundMoney(Math.max(0, depreciable - asset.accumulated_depreciation));
    if (remaining <= 0) {
      throw new Error(`Asset ${asset.name} is already fully depreciated.`);
    }
    const monthly = roundMoney(depreciable / Math.max(1, asset.useful_life_months));
    return Math.min(monthly, remaining);
  };

  if (supabase) {
    const { data: assetRow, error: fetchErr } = await supabase
      .from('assets')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', assetId)
      .single();

    if (fetchErr || !assetRow) throw new Error(fetchErr?.message || 'Fixed asset not found.');
    const asset = assetRow as FixedAsset;

    const { data: dupDep } = await supabase
      .from('depreciation_entries')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('asset_id', assetId)
      .eq('period_month', cleanPeriod)
      .limit(1);
    if (dupDep && dupDep.length > 0) {
      throw new Error(`Depreciation for ${asset.name} in ${cleanPeriod} has already been posted.`);
    }

    const depAmount = computeMonthlyAmount(asset);

    // Insert depreciation_entries FIRST so a failed JE post can never leave an orphaned Journal Entry
    const { data: depRow, error: depErr } = await supabase
      .from('depreciation_entries')
      .insert({
        id: depId,
        tenant_id: tenantId,
        asset_id: assetId,
        period_month: cleanPeriod,
        amount: depAmount,
        journal_entry_id: null,
      })
      .select('*')
      .single();

    if (depErr || !depRow) throw new Error(depErr?.message || 'Failed to record depreciation entry.');

    let je: PostJournalEntryResult;
    try {
      je = await postJournalEntry(tenantId, {
        entryDate: `${cleanPeriod}-28`,
        sourceType: 'depreciation',
        sourceId: depId,
        description: `Depreciation (${cleanPeriod}) - ${asset.name}`,
        reference: asset.asset_code,
        createdBy: postedBy,
        lines: [
          { account_id: depExpCoaId, debit: depAmount, credit: 0, description: `Depreciation ${asset.name}` },
          { account_id: accumDepCoaId, debit: 0, credit: depAmount, description: `Accumulated dep ${asset.name}` },
        ],
      });
    } catch (jeErr) {
      await supabase.from('depreciation_entries').delete().eq('id', depId).eq('tenant_id', tenantId);
      throw jeErr;
    }

    const { data: updatedDep } = await supabase
      .from('depreciation_entries')
      .update({ journal_entry_id: je.id })
      .eq('id', depId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    await supabase
      .from('assets')
      .update({
        accumulated_depreciation: roundMoney(asset.accumulated_depreciation + depAmount),
      })
      .eq('id', assetId)
      .eq('tenant_id', tenantId);

    return (updatedDep || { ...depRow, journal_entry_id: je.id }) as DepreciationEntry;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  const asset = bundle.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error('Fixed asset not found.');
  if (bundle.depreciationEntries.some((d) => d.asset_id === assetId && d.period_month === cleanPeriod)) {
    throw new Error(`Depreciation for ${asset.name} in ${cleanPeriod} has already been posted.`);
  }
  const depAmount = computeMonthlyAmount(asset);

  const je = await postJournalEntry(tenantId, {
    entryDate: `${cleanPeriod}-28`,
    sourceType: 'depreciation',
    sourceId: depId,
    description: `Depreciation (${cleanPeriod}) - ${asset.name}`,
    reference: asset.asset_code,
    createdBy: postedBy,
    lines: [
      { account_id: depExpCoaId, debit: depAmount, credit: 0, description: `Depreciation ${asset.name}` },
      { account_id: accumDepCoaId, debit: 0, credit: depAmount, description: `Accumulated dep ${asset.name}` },
    ],
  });

  const depEntry: DepreciationEntry = {
    id: depId,
    tenant_id: tenantId,
    asset_id: assetId,
    period_month: cleanPeriod,
    amount: depAmount,
    journal_entry_id: je.id,
    created_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    depreciationEntries: [depEntry, ...cur.depreciationEntries],
    assets: cur.assets.map((a) =>
      a.id === assetId
        ? { ...a, accumulated_depreciation: roundMoney(a.accumulated_depreciation + depAmount), updated_at: now }
        : a
    ),
  }));

  return depEntry;
}

// ============================================================================
// 10. Budgets, Accounting Periods, COA, Settings & Financial Statements
// ============================================================================

export interface SaveBudgetParams {
  id?: string;
  fiscalYearId: string;
  name: string;
  status?: 'draft' | 'active' | 'closed';
  createdBy: string;
  lines: Array<{ accountId: string; plannedAmount: number; notes?: string }>;
}

export async function saveBudget(tenantId: string, params: SaveBudgetParams): Promise<Budget> {
  assertErpTenantWritable(tenantId);
  const budgetId = params.id || createId('bdg');
  const now = nowIso();
  const status = params.status ?? 'active';
  const supabase = getSupabaseClient();

  const normalizedLines: BudgetLine[] = params.lines.map((l) => ({
    id: createId('bdgl'),
    tenant_id: tenantId,
    budget_id: budgetId,
    account_id: l.accountId,
    planned_amount: roundMoney(sanitizeMoney(l.plannedAmount)),
    notes: l.notes ?? '',
  }));

  if (supabase) {
    const { data, error } = await supabase
      .from('budgets')
      .upsert({
        id: budgetId,
        tenant_id: tenantId,
        fiscal_year_id: params.fiscalYearId,
        name: params.name,
        status,
        created_by: params.createdBy,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to save budget.');

    await supabase.from('budget_lines').delete().eq('tenant_id', tenantId).eq('budget_id', budgetId);
    if (normalizedLines.length > 0) {
      await supabase.from('budget_lines').insert(normalizedLines);
    }

    return data as Budget;
  }

  const budget: Budget = {
    id: budgetId,
    tenant_id: tenantId,
    fiscal_year_id: params.fiscalYearId,
    name: params.name,
    status,
    created_by: params.createdBy,
    created_at: now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    budgets: [budget, ...cur.budgets.filter((b) => b.id !== budgetId)],
    budgetLines: [...cur.budgetLines.filter((bl) => bl.budget_id !== budgetId), ...normalizedLines],
  }));

  return budget;
}

export async function toggleAccountingPeriodStatus(
  tenantId: string,
  periodId: string,
  status: PeriodStatus,
  userId: string
): Promise<AccountingPeriod> {
  assertErpTenantWritable(tenantId);
  const now = nowIso();
  const closedBy = status === 'closed' ? userId : null;
  const closedAt = status === 'closed' ? now : null;
  const supabase = getSupabaseClient();

  if (supabase) {
    if (status === 'open') {
      const { data: perRow } = await supabase
        .from('accounting_periods')
        .select('fiscal_year_id, name')
        .eq('tenant_id', tenantId)
        .eq('id', periodId)
        .maybeSingle();
      if (perRow?.fiscal_year_id) {
        const { data: fyRow } = await supabase
          .from('fiscal_years')
          .select('status, name')
          .eq('tenant_id', tenantId)
          .eq('id', perRow.fiscal_year_id)
          .maybeSingle();
        if (fyRow?.status === 'closed') {
          throw new Error(
            `Cannot reopen period "${perRow.name}" because fiscal year "${fyRow.name}" is closed.`
          );
        }
      }
    }

    const { data, error } = await supabase
      .from('accounting_periods')
      .update({
        status,
        closed_by: closedBy,
        closed_at: closedAt,
      })
      .eq('tenant_id', tenantId)
      .eq('id', periodId)
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to update accounting period status.');
    return data as AccountingPeriod;
  }

  let updatedPeriod: AccountingPeriod | null = null;
  updateLocalBundle(tenantId, (cur) => {
    const targetPeriod = cur.periods.find((p) => p.id === periodId);
    if (!targetPeriod) return cur;
    if (status === 'open') {
      const fy = cur.fiscalYears.find((f) => f.id === targetPeriod.fiscal_year_id);
      if (fy?.status === 'closed') {
        throw new Error(
          `Cannot reopen period "${targetPeriod.name}" because fiscal year "${fy.name}" is closed.`
        );
      }
    }
    return {
      ...cur,
      periods: cur.periods.map((p) => {
        if (p.id !== periodId) return p;
        updatedPeriod = { ...p, status, closed_by: closedBy, closed_at: closedAt, updated_at: now };
        return updatedPeriod;
      }),
    };
  });

  if (!updatedPeriod) throw new Error('Accounting period not found.');
  return updatedPeriod;
}

export interface UpsertChartOfAccountInput {
  id?: string;
  code: string;
  name: string;
  account_type: ChartOfAccount['account_type'];
  normal_balance: ChartOfAccount['normal_balance'];
  parent_id?: string | null;
  description?: string;
  is_system?: boolean;
  is_active?: boolean;
}

export async function upsertChartOfAccount(
  tenantId: string,
  account: UpsertChartOfAccountInput
): Promise<ChartOfAccount> {
  assertErpTenantWritable(tenantId);
  const id = account.id || `coa-${tenantId}-${account.code}`;
  const now = nowIso();
  const supabase = getSupabaseClient();

  if (supabase) {
    const { data: existingRow } = await supabase
      .from('chart_of_accounts')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('id', id)
      .maybeSingle();
    const existing = existingRow as ChartOfAccount | null;
    if (existing?.is_system) {
      if (account.account_type !== existing.account_type) {
        throw new Error(`System account "${existing.code}" account_type cannot be changed.`);
      }
      if (account.normal_balance !== existing.normal_balance) {
        throw new Error(`System account "${existing.code}" normal_balance cannot be changed.`);
      }
      if (account.is_active === false) {
        throw new Error(`System account "${existing.code}" cannot be deactivated.`);
      }
    }

    const { data, error } = await supabase
      .from('chart_of_accounts')
      .upsert({
        id,
        tenant_id: tenantId,
        code: existing?.is_system ? existing.code : account.code,
        name: account.name,
        account_type: existing?.is_system ? existing.account_type : account.account_type,
        normal_balance: existing?.is_system ? existing.normal_balance : account.normal_balance,
        parent_id: account.parent_id ?? null,
        description: account.description ?? '',
        is_system: existing?.is_system ? true : (account.is_system ?? false),
        is_active: existing?.is_system ? true : (account.is_active ?? true),
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to save Chart of Account.');
    return data as ChartOfAccount;
  }

  const localBundle = getOrInitLocalBundle(tenantId);
  const existingLocal = localBundle.accounts.find((a) => a.id === id);
  if (existingLocal?.is_system) {
    if (account.account_type !== existingLocal.account_type) {
      throw new Error(`System account "${existingLocal.code}" account_type cannot be changed.`);
    }
    if (account.normal_balance !== existingLocal.normal_balance) {
      throw new Error(`System account "${existingLocal.code}" normal_balance cannot be changed.`);
    }
    if (account.is_active === false) {
      throw new Error(`System account "${existingLocal.code}" cannot be deactivated.`);
    }
  }

  const saved: ChartOfAccount = {
    id,
    tenant_id: tenantId,
    code: existingLocal?.is_system ? existingLocal.code : account.code,
    name: account.name,
    account_type: existingLocal?.is_system ? existingLocal.account_type : account.account_type,
    normal_balance: existingLocal?.is_system ? existingLocal.normal_balance : account.normal_balance,
    parent_id: account.parent_id ?? null,
    description: account.description ?? '',
    is_system: existingLocal?.is_system ? true : (account.is_system ?? false),
    is_active: existingLocal?.is_system ? true : (account.is_active ?? true),
    created_at: existingLocal?.created_at ?? now,
    updated_at: now,
  };

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    accounts: [...cur.accounts.filter((a) => a.id !== id), saved].sort((a, b) => a.code.localeCompare(b.code)),
  }));

  return saved;
}

export async function updateAccountingSettings(
  tenantId: string,
  settings: Partial<Omit<AccountingSettings, 'id' | 'tenant_id' | 'created_at' | 'updated_at'>>
): Promise<AccountingSettings> {
  assertErpTenantWritable(tenantId);
  assertActiveRoleOrHeadless(['admin', 'superadmin', 'principal'], 'updateAccountingSettings');
  const now = nowIso();
  const currentLocal = getOrInitLocalBundle(tenantId).settings ?? buildDefaultSettings(tenantId);
  const merged: AccountingSettings = {
    ...currentLocal,
    ...settings,
    tenant_id: tenantId,
    updated_at: now,
  };

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase
      .from('accounting_settings')
      .upsert({
        id: merged.id,
        tenant_id: tenantId,
        base_currency: merged.base_currency,
        accounting_basis: merged.accounting_basis,
        fiscal_year_start_month: merged.fiscal_year_start_month,
        invoice_prefix: merged.invoice_prefix,
        receipt_prefix: merged.receipt_prefix,
        journal_prefix: merged.journal_prefix,
        expense_approval_threshold: merged.expense_approval_threshold,
        require_journal_approval: merged.require_journal_approval,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message || 'Failed to update accounting settings.');
    return data as AccountingSettings;
  }

  updateLocalBundle(tenantId, (cur) => ({
    ...cur,
    settings: merged,
  }));

  return merged;
}

/**
 * Fetches Trial Balance, Income Statement, and Balance Sheet from Supabase RPC
 * or computes them directly from the local general ledger cache.
 */
export async function fetchFinancialStatements(
  tenantId: string,
  fromDate: string,
  toDate: string
): Promise<FinancialStatementsResponse> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('get_financial_statements', {
      p_tenant_id: tenantId,
      p_from_date: fromDate,
      p_to_date: toDate,
    });
    if (error) throw new Error(error.message);
    return data as FinancialStatementsResponse;
  }

  const bundle = getOrInitLocalBundle(tenantId);
  return computeFinancialStatementsFromLedger(
    bundle.accounts,
    bundle.journalEntries,
    bundle.journalLines,
    fromDate,
    toDate
  );
}

// ============================================================================
// 11. Operational <-> ERP GL Lifecycle Sync & Reversal Helpers
// ============================================================================

function resolveOperationalExpenseCoaCode(category?: string): string {
  switch ((category || '').trim().toLowerCase()) {
    case 'salary':
    case 'teachers_pay':
      return '5100';
    case 'building_rent':
      return '5200';
    case 'electricity':
    case 'water':
    case 'utilities':
      return '5300';
    case 'maintenance':
      return '5400';
    case 'entertainment':
    case 'events':
      return '5500';
    case 'supplies':
      return '5600';
    case 'transport':
      return '5700';
    default:
      return '5500';
  }
}

function toOpEntryYmd(rawDate?: string): string {
  if (!rawDate) return todayIso();
  const trimmed = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? todayIso() : todayLocalYmd(parsed);
}

export async function hasActivePostedJournalForSource(
  tenantId: string,
  sourceId: string
): Promise<boolean> {
  if (!sourceId) return false;
  const bundle = await fetchAccountingBundle(tenantId);
  return bundle.journalEntries.some(
    (je) =>
      je.source_id === sourceId &&
      je.status === 'posted' &&
      je.source_type !== 'reversal'
  );
}

export async function reverseOperationalSourceJournals(
  tenantId: string,
  sourceId: string,
  reversedBy: string,
  reason: string
): Promise<number> {
  if (!sourceId) return 0;
  const bundle = await fetchAccountingBundle(tenantId);
  const targets = bundle.journalEntries.filter(
    (je) =>
      je.source_id === sourceId &&
      je.status === 'posted' &&
      je.source_type !== 'reversal'
  );

  let reversedCount = 0;
  for (const je of targets) {
    await reverseJournalEntry(tenantId, je.id, reversedBy, reason);
    reversedCount += 1;
  }

  // Cancel any unposted pending expense_entries linked to this operational expense
  const pendingOpEntries = bundle.expenseEntries.filter(
    (ee) =>
      String(ee.approval_status || '').trim().toLowerCase() === 'pending' &&
      ee.description?.includes(`[op:${sourceId}]`)
  );
  if (pendingOpEntries.length > 0) {
    const supabase = getSupabaseClient();
    const now = nowIso();
    for (const pe of pendingOpEntries) {
      const nextDesc = `${pe.description} [Cancelled: ${reason}]`;
      if (supabase) {
        await supabase
          .from('expense_entries')
          .update({
            approval_status: 'rejected',
            approved_by: reversedBy,
            approved_at: now,
            description: nextDesc,
          })
          .eq('tenant_id', tenantId)
          .eq('id', pe.id);
      } else {
        updateLocalBundle(tenantId, (cur) => ({
          ...cur,
          expenseEntries: cur.expenseEntries.map((entry) =>
            entry.id === pe.id
              ? {
                  ...entry,
                  approval_status: 'rejected',
                  approved_by: reversedBy,
                  approved_at: now,
                  description: nextDesc,
                  updated_at: now,
                }
              : entry
          ),
        }));
      }
    }
  }

  return reversedCount;
}

async function postApprovedOperationalExpenseJournal(
  tenantId: string,
  expense: Expense,
  actorName: string,
  idempotencyKey: string
): Promise<void> {
  const amt = roundMoney(sanitizeMoney(expense.amount));
  if (amt <= 0) return;

  const bundle = await fetchAccountingBundle(tenantId);
  const entryDate = toOpEntryYmd(expense.date);
  const expCode = resolveOperationalExpenseCoaCode(expense.category);
  const expAcc =
    bundle.accounts.find((a) => a.code === expCode && a.is_active) ||
    bundle.accounts.find((a) => a.account_type === 'expense' && a.is_active);
  const creditCode = expense.paymentMethod === 'cash' ? '1110' : '1120';
  const creditAcc =
    bundle.accounts.find((a) => a.code === creditCode && a.is_active) ||
    bundle.accounts.find((a) => a.account_type === 'asset' && a.is_active);
  if (!expAcc || !creditAcc) return;

  await postJournalEntry(tenantId, {
    entryDate,
    sourceType: 'expense',
    sourceId: expense.id,
    description: `Expense ${expense.receiptNo || ''}: ${expense.description}`.trim(),
    reference: expense.receiptNo || '',
    createdBy: actorName || expense.recordedBy || 'Accountant',
    idempotencyKey,
    lines: [
      {
        account_id: expAcc.id,
        debit: amt,
        credit: 0,
        description: `${expense.paidTo || 'Payee'} - ${expense.description}`,
      },
      {
        account_id: creditAcc.id,
        debit: 0,
        credit: amt,
        description: `Paid via ${expense.paymentMethod}`,
      },
    ],
  });
}

export async function approveOperationalExpenseInErp(
  tenantId: string,
  expense: Expense,
  approverId: string,
  approverName: string
): Promise<void> {
  if (!expense || expense.isDeleted) return;
  const bundle = await fetchAccountingBundle(tenantId);
  const pendingEntry = bundle.expenseEntries.find(
    (ee) =>
      String(ee.approval_status || '').trim().toLowerCase() === 'pending' &&
      ee.description?.includes(`[op:${expense.id}]`)
  );

  if (pendingEntry) {
    await approveExpenseEntry(tenantId, pendingEntry.id, approverId || approverName);
    return;
  }

  const alreadyPosted = await hasActivePostedJournalForSource(tenantId, expense.id);
  if (!alreadyPosted) {
    await postApprovedOperationalExpenseJournal(
      tenantId,
      expense,
      approverName,
      `op-exp-app-${expense.id}-${expense.receiptNo || 'v1'}`
    );
  }
}

export async function syncUpdatedOperationalExpenseToErp(
  tenantId: string,
  oldExpense: Expense,
  updatedExpense: Expense,
  actorId: string,
  actorName: string
): Promise<void> {
  await reverseOperationalSourceJournals(
    tenantId,
    oldExpense.id,
    actorName,
    `Updated operational expense ${oldExpense.receiptNo || oldExpense.id}`
  );

  if (updatedExpense.isDeleted) return;
  const approvedLower = (updatedExpense.approvedBy || '').trim().toLowerCase();
  if (approvedLower === 'rejected') return;

  if (approvedLower === 'pending approval' || approvedLower === 'pending') {
    const bundle = await fetchAccountingBundle(tenantId);
    const expCode = resolveOperationalExpenseCoaCode(updatedExpense.category);
    const expAcc =
      bundle.accounts.find((a) => a.code === expCode && a.is_active) ||
      bundle.accounts.find((a) => a.account_type === 'expense' && a.is_active);
    if (!expAcc) return;
    await recordExpenseWithJournal(tenantId, {
      expenseDate: toOpEntryYmd(updatedExpense.date),
      expenseAccountId: expAcc.id,
      amount: roundMoney(sanitizeMoney(updatedExpense.amount)),
      paymentMethod: updatedExpense.paymentMethod === 'cash' ? 'cash' : 'bank',
      title: `${updatedExpense.paidTo || updatedExpense.category}: ${updatedExpense.description}`.slice(0, 120),
      description: `${updatedExpense.description} [op:${updatedExpense.id}]`,
      createdBy: actorId || updatedExpense.recordedBy || 'Accountant',
      isAdmin: false,
      forcePending: true,
    });
    return;
  }

  const bundleForRev = await fetchAccountingBundle(tenantId);
  const revSeq = bundleForRev.journalEntries.filter(
    (je) => je.source_id === updatedExpense.id && je.source_type === 'expense'
  ).length;
  const revFingerprint = `${toOpEntryYmd(updatedExpense.date)}-${roundMoney(sanitizeMoney(updatedExpense.amount))}-${updatedExpense.category || 'other'}-${updatedExpense.paymentMethod || 'cash'}-r${revSeq}`;
  await postApprovedOperationalExpenseJournal(
    tenantId,
    updatedExpense,
    actorName,
    `op-exp-edit-${updatedExpense.id}-${revFingerprint}`
  );
}

export async function restoreOperationalExpenseToErp(
  tenantId: string,
  expense: Expense,
  actorId: string,
  actorName: string
): Promise<void> {
  if (!expense) return;
  const approvedLower = (expense.approvedBy || '').trim().toLowerCase();
  if (approvedLower === 'rejected') return;

  if (approvedLower === 'pending approval' || approvedLower === 'pending') {
    const bundle = await fetchAccountingBundle(tenantId);
    const hasPending = bundle.expenseEntries.some(
      (ee) =>
        String(ee.approval_status || '').trim().toLowerCase() === 'pending' &&
        ee.description?.includes(`[op:${expense.id}]`)
    );
    if (!hasPending) {
      const expCode = resolveOperationalExpenseCoaCode(expense.category);
      const expAcc =
        bundle.accounts.find((a) => a.code === expCode && a.is_active) ||
        bundle.accounts.find((a) => a.account_type === 'expense' && a.is_active);
      if (expAcc) {
        await recordExpenseWithJournal(tenantId, {
          expenseDate: toOpEntryYmd(expense.date),
          expenseAccountId: expAcc.id,
          amount: roundMoney(sanitizeMoney(expense.amount)),
          paymentMethod: expense.paymentMethod === 'cash' ? 'cash' : 'bank',
          title: `${expense.paidTo || expense.category}: ${expense.description}`.slice(0, 120),
          description: `${expense.description} [op:${expense.id}]`,
          createdBy: actorId || expense.recordedBy || 'Accountant',
          isAdmin: false,
          forcePending: true,
        });
      }
    }
    return;
  }

  const alreadyPosted = await hasActivePostedJournalForSource(tenantId, expense.id);
  if (!alreadyPosted) {
    const bundleForSeq = await fetchAccountingBundle(tenantId);
    const restoreSeq = bundleForSeq.journalEntries.filter(
      (je) =>
        je.source_id === expense.id &&
        je.source_type === 'expense' &&
        je.status === 'reversed'
    ).length;
    await postApprovedOperationalExpenseJournal(
      tenantId,
      expense,
      actorName,
      `op-exp-restore-${expense.id}-r${restoreSeq}`
    );
  }
}
