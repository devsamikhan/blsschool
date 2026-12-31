import { roundMoney, sanitizeMoney } from '@/lib/financeEngine';
import type {
  AccountLedgerEntry,
  AgingBucketLabel,
  AgingBucketRow,
  AgingSummary,
  BudgetLine,
  BudgetVarianceRow,
  CashFlowSummary,
  ChartOfAccount,
  FeeInvoice,
  FinancialStatementsResponse,
  FixedAsset,
  JournalEntry,
  JournalLine,
  TrialBalanceRow,
  VendorBill,
} from './erpTypes';

// ============================================================================
// 1. Journal Line Validation
// ============================================================================

export interface JournalLineInput {
  account_id: string;
  debit?: number;
  credit?: number;
  description?: string;
  student_id?: string | null;
  vendor_id?: string | null;
  employee_id?: string | null;
}

export interface JournalValidationResult {
  valid: boolean;
  errors: string[];
  totalDebit: number;
  totalCredit: number;
}

/**
 * Validates double-entry journal lines:
 * - At least 2 lines
 * - Each line has a valid account_id and strictly debit > 0 XOR credit > 0
 * - Total debit equals total credit and is strictly > 0
 */
export function validateJournalLines(lines: readonly JournalLineInput[]): JournalValidationResult {
  const errors: string[] = [];

  if (!Array.isArray(lines) || lines.length < 2) {
    return {
      valid: false,
      errors: ['A double-entry journal requires at least 2 lines.'],
      totalDebit: 0,
      totalCredit: 0,
    };
  }

  let totalDebit = 0;
  let totalCredit = 0;

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (!line.account_id || !line.account_id.trim()) {
      errors.push(`Line ${lineNo}: account_id is required.`);
    }

    const rawDebit = Number(line.debit ?? 0);
    const rawCredit = Number(line.credit ?? 0);

    if (!Number.isFinite(rawDebit) || rawDebit < 0 || !Number.isFinite(rawCredit) || rawCredit < 0) {
      errors.push(`Line ${lineNo}: debit and credit must be non-negative finite numbers.`);
      return;
    }

    const debit = roundMoney(sanitizeMoney(rawDebit));
    const credit = roundMoney(sanitizeMoney(rawCredit));

    const hasDebit = debit > 0;
    const hasCredit = credit > 0;

    if (hasDebit === hasCredit) {
      errors.push(`Line ${lineNo}: must have strictly either debit > 0 or credit > 0 (not both or neither).`);
    }

    totalDebit = roundMoney(totalDebit + debit);
    totalCredit = roundMoney(totalCredit + credit);
  });

  if (totalDebit <= 0) {
    errors.push('Total journal amount must be greater than zero.');
  } else if (totalDebit !== totalCredit) {
    errors.push(`Unbalanced journal: Total Debit (${totalDebit.toFixed(2)}) must equal Total Credit (${totalCredit.toFixed(2)}).`);
  }

  return {
    valid: errors.length === 0,
    errors,
    totalDebit,
    totalCredit,
  };
}

// ============================================================================
// 2. Default Chart of Accounts Builder (23 Standard School ERP Accounts)
// ============================================================================

interface DefaultCoaSpec {
  code: string;
  name: string;
  account_type: ChartOfAccount['account_type'];
  normal_balance: ChartOfAccount['normal_balance'];
  description: string;
}

const DEFAULT_COA_SPECS: readonly DefaultCoaSpec[] = [
  { code: '1110', name: 'Cash in Hand', account_type: 'asset', normal_balance: 'debit', description: 'Physical cash counter wallet' },
  { code: '1120', name: 'Bank Account (Main)', account_type: 'asset', normal_balance: 'debit', description: 'Primary school bank account' },
  { code: '1130', name: 'Student Accounts Receivable', account_type: 'asset', normal_balance: 'debit', description: 'Outstanding student fee dues' },
  { code: '1150', name: 'Staff Salary Advances', account_type: 'asset', normal_balance: 'debit', description: 'Recoverable staff & teacher salary advances' },
  { code: '1210', name: 'Fixed Assets & Equipment', account_type: 'asset', normal_balance: 'debit', description: 'Computers, furniture, lab & building equipment' },
  { code: '1219', name: 'Accumulated Depreciation', account_type: 'asset', normal_balance: 'credit', description: 'Contra-asset accumulated depreciation' },
  { code: '2110', name: 'Salaries Payable', account_type: 'liability', normal_balance: 'credit', description: 'Accrued staff & teacher salaries payable' },
  { code: '2120', name: 'Student Advances', account_type: 'liability', normal_balance: 'credit', description: 'Unallocated / advance student fee deposits' },
  { code: '2130', name: 'Accounts Payable (Vendors)', account_type: 'liability', normal_balance: 'credit', description: 'Unpaid supplier bills & payables' },
  { code: '2140', name: 'Payroll Deductions Clearing', account_type: 'liability', normal_balance: 'credit', description: 'Withheld payroll deductions & statutory clearing' },
  { code: '3100', name: 'School Capital & Accumulated Surplus', account_type: 'equity', normal_balance: 'credit', description: 'Owner/trust capital & retained surplus' },
  { code: '4100', name: 'Tuition Fee Income', account_type: 'income', normal_balance: 'credit', description: 'Monthly & term tuition fee revenue' },
  { code: '4200', name: 'Admission Fee Income', account_type: 'income', normal_balance: 'credit', description: 'New student admission & registration fees' },
  { code: '4300', name: 'Exam & Late Fine Income', account_type: 'income', normal_balance: 'credit', description: 'Exam charges & late payment fines' },
  { code: '4400', name: 'Other Income & Donations', account_type: 'income', normal_balance: 'credit', description: 'Grants, donations & miscellaneous income' },
  { code: '5100', name: 'Staff & Teachers Salary Expense', account_type: 'expense', normal_balance: 'debit', description: 'Monthly payroll & teaching staff salaries' },
  { code: '5200', name: 'Building Rent', account_type: 'expense', normal_balance: 'debit', description: 'Campus building rent' },
  { code: '5300', name: 'Utility Bills', account_type: 'expense', normal_balance: 'debit', description: 'Electricity, water, gas & internet bills' },
  { code: '5400', name: 'Repairing & Maintenance', account_type: 'expense', normal_balance: 'debit', description: 'Campus repairs & upkeep' },
  { code: '5500', name: 'Entertainment Expenses', account_type: 'expense', normal_balance: 'debit', description: 'Hospitality, guests & school events' },
  { code: '5600', name: 'Stationery & Exam Papers', account_type: 'expense', normal_balance: 'debit', description: 'Printing, stationery & exam supplies' },
  { code: '5700', name: 'Transport & Fuel', account_type: 'expense', normal_balance: 'debit', description: 'School vans & generator fuel' },
  { code: '5800', name: 'Depreciation Expense', account_type: 'expense', normal_balance: 'debit', description: 'Scheduled fixed asset depreciation' },
];

/**
 * Returns the 23 standard default Chart of Accounts heads for a tenant.
 */
export function buildDefaultCoa(tenantId: string): ChartOfAccount[] {
  const now = new Date().toISOString();
  return DEFAULT_COA_SPECS.map((spec) => ({
    id: `coa-${tenantId}-${spec.code}`,
    tenant_id: tenantId,
    code: spec.code,
    name: spec.name,
    account_type: spec.account_type,
    normal_balance: spec.normal_balance,
    parent_id: null,
    description: spec.description,
    is_system: true,
    is_active: true,
    created_at: now,
    updated_at: now,
  }));
}

// ============================================================================
// 3. Helpers for Ledger & Date Filtering
// ============================================================================

function isActiveLedgerEntry(entry: JournalEntry): boolean {
  return entry.status === 'posted' || entry.status === 'reversed';
}

function isDateInRange(dateStr: string, fromDate?: string, toDate?: string): boolean {
  if (fromDate && dateStr < fromDate) return false;
  if (toDate && dateStr > toDate) return false;
  return true;
}

function compareEntriesChronological(a: JournalEntry, b: JournalEntry): number {
  if (a.entry_date !== b.entry_date) {
    return a.entry_date < b.entry_date ? -1 : 1;
  }
  if (a.created_at !== b.created_at) {
    return a.created_at < b.created_at ? -1 : 1;
  }
  return a.entry_no.localeCompare(b.entry_no);
}

// ============================================================================
// 4. Account Ledger Computation
// ============================================================================

export interface AccountLedgerResult {
  account: ChartOfAccount | null;
  openingBalance: number;
  entries: AccountLedgerEntry[];
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
}

/**
 * Computes opening balance, chronological debit/credit rows, and running balance
 * for a single Chart of Accounts head.
 */
export function computeAccountLedger(
  accountId: string,
  accounts: readonly ChartOfAccount[],
  entries: readonly JournalEntry[],
  lines: readonly JournalLine[],
  fromDate?: string,
  toDate?: string
): AccountLedgerResult {
  const account = accounts.find((a) => a.id === accountId) ?? null;
  if (!account) {
    return {
      account: null,
      openingBalance: 0,
      entries: [],
      totalDebit: 0,
      totalCredit: 0,
      closingBalance: 0,
    };
  }

  const entryMap = new Map<string, JournalEntry>();
  for (const je of entries) {
    if (isActiveLedgerEntry(je)) {
      entryMap.set(je.id, je);
    }
  }

  const joined: Array<{ entry: JournalEntry; line: JournalLine }> = [];
  for (const line of lines) {
    if (line.account_id !== accountId) continue;
    const entry = entryMap.get(line.journal_entry_id);
    if (!entry) continue;
    joined.push({ entry, line });
  }

  joined.sort((a, b) => compareEntriesChronological(a.entry, b.entry));

  const isDebitNormal = account.normal_balance === 'debit';
  let openingBalance = 0;
  let runningBalance = 0;
  let totalDebit = 0;
  let totalCredit = 0;
  const ledgerRows: AccountLedgerEntry[] = [];

  for (const { entry, line } of joined) {
    const debit = roundMoney(sanitizeMoney(line.debit));
    const credit = roundMoney(sanitizeMoney(line.credit));
    const delta = isDebitNormal ? debit - credit : credit - debit;

    if (fromDate && entry.entry_date < fromDate) {
      openingBalance = roundMoney(openingBalance + delta);
      runningBalance = openingBalance;
      continue;
    }

    if (toDate && entry.entry_date > toDate) {
      continue;
    }

    runningBalance = roundMoney(runningBalance + delta);
    totalDebit = roundMoney(totalDebit + debit);
    totalCredit = roundMoney(totalCredit + credit);

    ledgerRows.push({
      entry_id: entry.id,
      entry_no: entry.entry_no,
      entry_date: entry.entry_date,
      source_type: entry.source_type,
      status: entry.status,
      reference: entry.reference,
      description: line.description || entry.description,
      debit,
      credit,
      running_balance: runningBalance,
      student_id: line.student_id,
      vendor_id: line.vendor_id,
      employee_id: line.employee_id,
    });
  }

  return {
    account,
    openingBalance,
    entries: ledgerRows,
    totalDebit,
    totalCredit,
    closingBalance: runningBalance,
  };
}

// ============================================================================
// 5. Financial Statements (Trial Balance, Income Statement, Balance Sheet)
// ============================================================================

/**
 * Derives Trial Balance, Income Statement, and Balance Sheet directly from
 * posted/reversed general ledger entries.
 */
export function computeFinancialStatementsFromLedger(
  accounts: readonly ChartOfAccount[],
  entries: readonly JournalEntry[],
  lines: readonly JournalLine[],
  fromDate: string,
  toDate: string
): FinancialStatementsResponse {
  const entryMap = new Map<string, JournalEntry>();
  for (const je of entries) {
    if (isActiveLedgerEntry(je)) {
      entryMap.set(je.id, je);
    }
  }

  const periodDebitMap = new Map<string, number>();
  const periodCreditMap = new Map<string, number>();
  const cumDebitMap = new Map<string, number>();
  const cumCreditMap = new Map<string, number>();
  const priorIncomeExpenseMap = new Map<string, number>();

  for (const line of lines) {
    const entry = entryMap.get(line.journal_entry_id);
    if (!entry || entry.entry_date > toDate) continue;

    const debit = roundMoney(sanitizeMoney(line.debit));
    const credit = roundMoney(sanitizeMoney(line.credit));

    cumDebitMap.set(line.account_id, roundMoney((cumDebitMap.get(line.account_id) ?? 0) + debit));
    cumCreditMap.set(line.account_id, roundMoney((cumCreditMap.get(line.account_id) ?? 0) + credit));

    if (entry.entry_date >= fromDate) {
      periodDebitMap.set(line.account_id, roundMoney((periodDebitMap.get(line.account_id) ?? 0) + debit));
      periodCreditMap.set(line.account_id, roundMoney((periodCreditMap.get(line.account_id) ?? 0) + credit));
    } else {
      priorIncomeExpenseMap.set(
        line.account_id,
        roundMoney((priorIncomeExpenseMap.get(line.account_id) ?? 0) + (credit - debit))
      );
    }
  }

  const activeAccounts = accounts
    .filter((a) => {
      if (a.is_active !== false) return true;
      return (
        (cumDebitMap.get(a.id) ?? 0) !== 0 ||
        (cumCreditMap.get(a.id) ?? 0) !== 0 ||
        (periodDebitMap.get(a.id) ?? 0) !== 0 ||
        (periodCreditMap.get(a.id) ?? 0) !== 0
      );
    })
    .slice()
    .sort((a, b) => a.code.localeCompare(b.code));

  let totalTbDebit = 0;
  let totalTbCredit = 0;
  let totalIncome = 0;
  let totalExpense = 0;
  let totalAssets = 0;
  let totalLiabilities = 0;
  let totalEquity = 0;
  let priorNetSurplus = 0;

  const rows: TrialBalanceRow[] = activeAccounts.map((acc) => {
    const periodDebit = roundMoney(periodDebitMap.get(acc.id) ?? 0);
    const periodCredit = roundMoney(periodCreditMap.get(acc.id) ?? 0);
    const cumDebit = roundMoney(cumDebitMap.get(acc.id) ?? 0);
    const cumCredit = roundMoney(cumCreditMap.get(acc.id) ?? 0);
    const netBalance =
      acc.normal_balance === 'debit'
        ? roundMoney(cumDebit - cumCredit)
        : roundMoney(cumCredit - cumDebit);

    totalTbDebit = roundMoney(totalTbDebit + cumDebit);
    totalTbCredit = roundMoney(totalTbCredit + cumCredit);

    if (acc.account_type === 'income') {
      totalIncome = roundMoney(totalIncome + (periodCredit - periodDebit));
      priorNetSurplus = roundMoney(priorNetSurplus + (priorIncomeExpenseMap.get(acc.id) ?? 0));
    } else if (acc.account_type === 'expense') {
      totalExpense = roundMoney(totalExpense + (periodDebit - periodCredit));
      priorNetSurplus = roundMoney(priorNetSurplus + (priorIncomeExpenseMap.get(acc.id) ?? 0));
    } else if (acc.account_type === 'asset') {
      totalAssets = roundMoney(totalAssets + (cumDebit - cumCredit));
    } else if (acc.account_type === 'liability') {
      totalLiabilities = roundMoney(totalLiabilities + (cumCredit - cumDebit));
    } else if (acc.account_type === 'equity') {
      totalEquity = roundMoney(totalEquity + (cumCredit - cumDebit));
    }

    return {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      account_type: acc.account_type,
      normal_balance: acc.normal_balance,
      period_debit: periodDebit,
      period_credit: periodCredit,
      cum_debit: cumDebit,
      cum_credit: cumCredit,
      net_balance: netBalance,
    };
  });

  const netSurplus = roundMoney(totalIncome - totalExpense);
  const totalEquityAndSurplus = roundMoney(totalEquity + priorNetSurplus + netSurplus);

  return {
    ok: true,
    from_date: fromDate,
    to_date: toDate,
    accounts: rows,
    trial_balance: {
      total_debit: totalTbDebit,
      total_credit: totalTbCredit,
      is_balanced: totalTbDebit === totalTbCredit,
    },
    income_statement: {
      total_income: totalIncome,
      total_expense: totalExpense,
      net_surplus: netSurplus,
    },
    balance_sheet: {
      total_assets: totalAssets,
      total_liabilities: totalLiabilities,
      total_equity_and_surplus: totalEquityAndSurplus,
      is_balanced: totalAssets === roundMoney(totalLiabilities + totalEquityAndSurplus),
    },
  };
}

// ============================================================================
// 6. Cash Flow Statement
// ============================================================================

function isCashOrBankAccount(account: ChartOfAccount): boolean {
  if (account.code === '1110' || account.code === '1120') return true;
  return account.account_type === 'asset' && /\b(cash|bank)\b/i.test(account.name);
}

function isFixedAssetAccount(account: ChartOfAccount): boolean {
  if (account.code === '1210' || account.code === '1219') return true;
  return account.account_type === 'asset' && /\b(fixed asset|equipment|furniture|building|vehicle)\b/i.test(account.name);
}

/**
 * Classifies cash & bank ledger movements into Operating, Investing (fixed assets),
 * and Financing (equity/capital) cash flows.
 */
export function computeCashFlowStatement(
  accounts: readonly ChartOfAccount[],
  entries: readonly JournalEntry[],
  lines: readonly JournalLine[],
  fromDate: string,
  toDate: string
): CashFlowSummary {
  const accountMap = new Map<string, ChartOfAccount>();
  const cashAccountIds = new Set<string>();

  for (const acc of accounts) {
    accountMap.set(acc.id, acc);
    if (isCashOrBankAccount(acc)) {
      cashAccountIds.add(acc.id);
    }
  }

  const linesByEntry = new Map<string, JournalLine[]>();
  for (const line of lines) {
    const arr = linesByEntry.get(line.journal_entry_id);
    if (arr) {
      arr.push(line);
    } else {
      linesByEntry.set(line.journal_entry_id, [line]);
    }
  }

  let openingCashBalance = 0;
  let operatingInflows = 0;
  let operatingOutflows = 0;
  let investingInflows = 0;
  let investingOutflows = 0;
  let financingInflows = 0;
  let financingOutflows = 0;

  for (const entry of entries) {
    if (!isActiveLedgerEntry(entry) || entry.entry_date > toDate) continue;
    const entryLines = linesByEntry.get(entry.id) ?? [];

    let netCash = 0;
    const counterpartAccounts: ChartOfAccount[] = [];

    for (const line of entryLines) {
      const debit = roundMoney(sanitizeMoney(line.debit));
      const credit = roundMoney(sanitizeMoney(line.credit));

      if (cashAccountIds.has(line.account_id)) {
        netCash = roundMoney(netCash + (debit - credit));
      } else {
        const counterpart = accountMap.get(line.account_id);
        if (counterpart) counterpartAccounts.push(counterpart);
      }
    }

    if (entry.entry_date < fromDate) {
      openingCashBalance = roundMoney(openingCashBalance + netCash);
      continue;
    }

    if (!isDateInRange(entry.entry_date, fromDate, toDate) || netCash === 0) {
      continue;
    }

    const isFinancing = counterpartAccounts.some((acc) => acc.account_type === 'equity');
    const isInvesting = !isFinancing && counterpartAccounts.some((acc) => isFixedAssetAccount(acc));

    const amount = Math.abs(netCash);
    if (isFinancing) {
      if (netCash > 0) financingInflows = roundMoney(financingInflows + amount);
      else financingOutflows = roundMoney(financingOutflows + amount);
    } else if (isInvesting) {
      if (netCash > 0) investingInflows = roundMoney(investingInflows + amount);
      else investingOutflows = roundMoney(investingOutflows + amount);
    } else {
      if (netCash > 0) operatingInflows = roundMoney(operatingInflows + amount);
      else operatingOutflows = roundMoney(operatingOutflows + amount);
    }
  }

  const netOperating = roundMoney(operatingInflows - operatingOutflows);
  const netInvesting = roundMoney(investingInflows - investingOutflows);
  const netFinancing = roundMoney(financingInflows - financingOutflows);
  const netCashChange = roundMoney(netOperating + netInvesting + netFinancing);
  const closingCashBalance = roundMoney(openingCashBalance + netCashChange);

  return {
    from_date: fromDate,
    to_date: toDate,
    operating_inflows: operatingInflows,
    operating_outflows: operatingOutflows,
    net_operating: netOperating,
    investing_inflows: investingInflows,
    investing_outflows: investingOutflows,
    net_investing: netInvesting,
    financing_inflows: financingInflows,
    financing_outflows: financingOutflows,
    net_financing: netFinancing,
    net_cash_change: netCashChange,
    opening_cash_balance: openingCashBalance,
    closing_cash_balance: closingCashBalance,
  };
}

// ============================================================================
// 7. Receivables & Payables Aging (0-30, 31-60, 61-90, 90+ days)
// ============================================================================

function parseYmdUtcMs(dateStr: string): number {
  const trimmed = dateStr.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getAgingBucket(daysPastDue: number): AgingBucketLabel {
  if (daysPastDue <= 30) return '0-30';
  if (daysPastDue <= 60) return '31-60';
  if (daysPastDue <= 90) return '61-90';
  return '90+';
}

function buildAgingSummary(rows: AgingBucketRow[]): AgingSummary {
  const buckets: Record<AgingBucketLabel, number> = {
    '0-30': 0,
    '31-60': 0,
    '61-90': 0,
    '90+': 0,
  };

  let total = 0;
  for (const row of rows) {
    buckets[row.bucket] = roundMoney(buckets[row.bucket] + row.balance_amount);
    total = roundMoney(total + row.balance_amount);
  }

  return { rows, buckets, total };
}

/**
 * Buckets outstanding student fee invoices into 0-30, 31-60, 61-90, and 90+ days.
 */
export function computeReceivablesAging(
  invoices: readonly FeeInvoice[],
  asOfDate: string
): AgingSummary {
  const asOfMs = parseYmdUtcMs(asOfDate);
  const rows: AgingBucketRow[] = [];

  for (const inv of invoices) {
    if (inv.status !== 'issued' && inv.status !== 'partial') continue;
    const balance = roundMoney(sanitizeMoney(inv.balance_amount));
    if (balance <= 0) continue;

    const dueMs = parseYmdUtcMs(inv.due_date);
    const daysPastDue = Math.max(0, Math.floor((asOfMs - dueMs) / 86_400_000));
    rows.push({
      entity_id: inv.student_id,
      entity_name: inv.student_name || inv.student_id,
      reference_no: inv.invoice_no,
      due_date: inv.due_date,
      days_past_due: daysPastDue,
      bucket: getAgingBucket(daysPastDue),
      balance_amount: balance,
    });
  }

  rows.sort((a, b) => b.days_past_due - a.days_past_due);
  return buildAgingSummary(rows);
}

/**
 * Buckets unpaid/partial vendor bills into 0-30, 31-60, 61-90, and 90+ days.
 */
export function computePayablesAging(
  bills: readonly VendorBill[],
  asOfDate: string
): AgingSummary {
  const asOfMs = parseYmdUtcMs(asOfDate);
  const rows: AgingBucketRow[] = [];

  for (const bill of bills) {
    if (bill.status !== 'unpaid' && bill.status !== 'partial') continue;
    const balance = roundMoney(sanitizeMoney(bill.balance_amount));
    if (balance <= 0) continue;

    const dueMs = parseYmdUtcMs(bill.due_date);
    const daysPastDue = Math.max(0, Math.floor((asOfMs - dueMs) / 86_400_000));
    rows.push({
      entity_id: bill.vendor_id,
      entity_name: bill.vendor_id,
      reference_no: bill.bill_no,
      due_date: bill.due_date,
      days_past_due: daysPastDue,
      bucket: getAgingBucket(daysPastDue),
      balance_amount: balance,
    });
  }

  rows.sort((a, b) => b.days_past_due - a.days_past_due);
  return buildAgingSummary(rows);
}

// ============================================================================
// 8. Budget vs Actual Variance
// ============================================================================

/**
 * Compares planned budget amounts against actual posted ledger activity
 * for the specified date range.
 */
export function computeBudgetVariance(
  budgetLines: readonly BudgetLine[],
  accounts: readonly ChartOfAccount[],
  entries: readonly JournalEntry[],
  lines: readonly JournalLine[],
  fromDate: string,
  toDate: string
): BudgetVarianceRow[] {
  const accountMap = new Map<string, ChartOfAccount>();
  for (const acc of accounts) {
    accountMap.set(acc.id, acc);
  }

  const activeEntryIds = new Set<string>();
  for (const je of entries) {
    if (isActiveLedgerEntry(je) && isDateInRange(je.entry_date, fromDate, toDate)) {
      activeEntryIds.add(je.id);
    }
  }

  const periodMovement = new Map<string, { debit: number; credit: number }>();
  for (const line of lines) {
    if (!activeEntryIds.has(line.journal_entry_id)) continue;
    const cur = periodMovement.get(line.account_id) ?? { debit: 0, credit: 0 };
    cur.debit = roundMoney(cur.debit + sanitizeMoney(line.debit));
    cur.credit = roundMoney(cur.credit + sanitizeMoney(line.credit));
    periodMovement.set(line.account_id, cur);
  }

  return budgetLines.map((bl) => {
    const account = accountMap.get(bl.account_id);
    const movement = periodMovement.get(bl.account_id) ?? { debit: 0, credit: 0 };
    const normalBalance = account?.normal_balance ?? 'debit';
    const accountType = account?.account_type ?? 'expense';

    const actualAmount =
      normalBalance === 'debit'
        ? roundMoney(movement.debit - movement.credit)
        : roundMoney(movement.credit - movement.debit);
    const plannedAmount = roundMoney(sanitizeMoney(bl.planned_amount));

    const variance =
      accountType === 'income'
        ? roundMoney(actualAmount - plannedAmount)
        : roundMoney(plannedAmount - actualAmount);

    const variancePct =
      plannedAmount > 0 ? roundMoney((variance / plannedAmount) * 100) : 0;

    const status: BudgetVarianceRow['status'] =
      variance > 0 ? 'favorable' : variance < 0 ? 'unfavorable' : 'on_track';

    return {
      account_id: bl.account_id,
      account_code: account?.code ?? '',
      account_name: account?.name ?? bl.account_id,
      account_type: accountType,
      planned_amount: plannedAmount,
      actual_amount: actualAmount,
      variance,
      variance_pct: variancePct,
      status,
    };
  });
}

// ============================================================================
// 9. Bank Reconciliation & Fixed Asset Depreciation
// ============================================================================

/**
 * Compares bank statement ending balance against ledger book balance.
 */
export function reconcileBankStatement(
  statementEndingBalance: number,
  bookBalance: number
): { difference: number; isReconciled: boolean } {
  const stmt = Number.isFinite(statementEndingBalance) ? roundMoney(statementEndingBalance) : 0;
  const book = Number.isFinite(bookBalance) ? roundMoney(bookBalance) : 0;
  const difference = roundMoney(stmt - book);
  return {
    difference,
    isReconciled: Math.abs(difference) < 0.01,
  };
}

/**
 * Computes straight-line monthly depreciation capped at remaining depreciable value.
 */
export function computeMonthlyDepreciation(
  asset: Pick<
    FixedAsset,
    'purchase_cost' | 'salvage_value' | 'useful_life_months' | 'accumulated_depreciation' | 'status'
  >
): number {
  if (asset.status === 'disposed') return 0;

  const cost = sanitizeMoney(asset.purchase_cost);
  const salvage = sanitizeMoney(asset.salvage_value);
  const accumulated = sanitizeMoney(asset.accumulated_depreciation);
  const lifeMonths = Math.max(
    1,
    Math.floor(Number.isFinite(asset.useful_life_months) ? asset.useful_life_months : 1)
  );

  const depreciableBase = Math.max(0, roundMoney(cost - salvage));
  const remaining = Math.max(0, roundMoney(depreciableBase - accumulated));
  if (remaining <= 0) return 0;

  const monthlyRate = roundMoney(depreciableBase / lifeMonths);
  return roundMoney(Math.min(monthlyRate, remaining));
}
