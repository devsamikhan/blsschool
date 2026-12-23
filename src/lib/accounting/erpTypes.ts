import type { UserRole } from '@/types';

// ============================================================================
// 1. Accounting Permissions & RBAC
// ============================================================================

export const ACCOUNTING_PERMISSIONS = [
  'accounting.dashboard.view',
  'accounting.accounts.manage',
  'accounting.fees.create',
  'accounting.fees.collect',
  'accounting.expenses.create',
  'accounting.expenses.approve',
  'accounting.payroll.process',
  'accounting.journals.create',
  'accounting.journals.post',
  'accounting.reports.view',
  'accounting.periods.close',
  'accounting.transactions.reverse',
  'accounting.audit.view',
] as const;

export type AccountingPermissionKey = (typeof ACCOUNTING_PERMISSIONS)[number];

const ACCOUNTANT_DEFAULT_PERMISSIONS = new Set<AccountingPermissionKey>([
  'accounting.dashboard.view',
  'accounting.accounts.manage',
  'accounting.fees.create',
  'accounting.fees.collect',
  'accounting.expenses.create',
  'accounting.payroll.process',
  'accounting.journals.create',
  'accounting.journals.post',
  'accounting.reports.view',
]);

const VICE_PRINCIPAL_DEFAULT_PERMISSIONS = new Set<AccountingPermissionKey>([
  'accounting.dashboard.view',
  'accounting.fees.create',
  'accounting.fees.collect',
  'accounting.reports.view',
]);

/**
 * Checks whether a user role (with optional tenant-level custom permission overrides)
 * is authorized for a given accounting permission key.
 */
export function hasAccountingPermission(
  role: UserRole | string | undefined | null,
  permissionKey: AccountingPermissionKey | string,
  customPermissions?: readonly string[] | Record<string, boolean> | null
): boolean {
  if (!permissionKey) return false;

  if (customPermissions && !Array.isArray(customPermissions)) {
    if (Object.prototype.hasOwnProperty.call(customPermissions, permissionKey)) {
      return Boolean(customPermissions[permissionKey]);
    }
  } else if (Array.isArray(customPermissions) && customPermissions.includes(permissionKey)) {
    return true;
  }

  const normalizedRole = (role ?? '').toLowerCase();
  if (normalizedRole === 'superadmin' || normalizedRole === 'admin' || normalizedRole === 'principal') {
    return (ACCOUNTING_PERMISSIONS as readonly string[]).includes(permissionKey);
  }

  if (normalizedRole === 'accountant') {
    return ACCOUNTANT_DEFAULT_PERMISSIONS.has(permissionKey as AccountingPermissionKey);
  }

  if (normalizedRole === 'vice_principal') {
    return VICE_PRINCIPAL_DEFAULT_PERMISSIONS.has(permissionKey as AccountingPermissionKey);
  }

  return false;
}

// ============================================================================
// 2. Supabase ERP Schema Interfaces
// ============================================================================

export type AccountingBasis = 'accrual' | 'cash';
export type PeriodStatus = 'open' | 'closed';
export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export type NormalBalance = 'debit' | 'credit';
export type JournalStatus = 'draft' | 'posted' | 'reversed';
export type FeeFrequency = 'monthly' | 'quarterly' | 'annual' | 'one_time';
export type FeeInvoiceStatus = 'draft' | 'issued' | 'partial' | 'paid' | 'cancelled';
export type PaymentMethod = 'cash' | 'bank' | 'online' | 'cheque';
export type PaymentStatus = 'posted' | 'reversed';
export type VendorBillStatus = 'unpaid' | 'partial' | 'paid' | 'cancelled';
export type ExpensePaymentMethod = 'cash' | 'bank' | 'payable';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type BankTransactionType =
  | 'deposit'
  | 'withdrawal'
  | 'transfer_in'
  | 'transfer_out'
  | 'fee_receipt'
  | 'expense_payment'
  | 'salary_payment';
export type ReconciliationStatus = 'draft' | 'completed';
export type PayrollRunStatus = 'draft' | 'approved' | 'posted' | 'paid';
export type DepreciationMethod = 'straight_line';
export type AssetStatus = 'active' | 'disposed';
export type BudgetStatus = 'draft' | 'active' | 'closed';

export interface AccountingSettings {
  id: string;
  tenant_id: string;
  base_currency: string;
  accounting_basis: AccountingBasis;
  fiscal_year_start_month: number;
  invoice_prefix: string;
  receipt_prefix: string;
  journal_prefix: string;
  expense_approval_threshold: number;
  require_journal_approval: boolean;
  created_at: string;
  updated_at: string;
}

export interface FiscalYear {
  id: string;
  tenant_id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccountingPeriod {
  id: string;
  tenant_id: string;
  fiscal_year_id: string;
  name: string;
  period_number: number;
  start_date: string;
  end_date: string;
  status: PeriodStatus;
  closed_by: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChartOfAccount {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  account_type: AccountType;
  normal_balance: NormalBalance;
  parent_id: string | null;
  description: string;
  is_system: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface JournalEntry {
  id: string;
  tenant_id: string;
  entry_no: string;
  entry_date: string;
  period_id: string | null;
  source_type: string;
  source_id: string | null;
  description: string;
  reference: string;
  status: JournalStatus;
  reversal_of_id: string | null;
  reversed_by: string | null;
  reversed_at: string | null;
  idempotency_key: string | null;
  created_by: string;
  posted_by: string | null;
  posted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface JournalLine {
  id: string;
  tenant_id: string;
  journal_entry_id: string;
  account_id: string;
  debit: number;
  credit: number;
  description: string;
  student_id: string | null;
  vendor_id: string | null;
  employee_id: string | null;
  created_at: string;
}

export interface FeeStructure {
  id: string;
  tenant_id: string;
  name: string;
  class_id: string | null;
  frequency: FeeFrequency;
  tuition_amount: number;
  admission_amount: number;
  exam_amount: number;
  other_amount: number;
  income_account_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FeeInvoice {
  id: string;
  tenant_id: string;
  student_id: string;
  student_name: string;
  class_id: string;
  invoice_no: string;
  billing_month: string;
  issue_date: string;
  due_date: string;
  subtotal: number;
  discount_amount: number;
  late_fine: number;
  total_amount: number;
  paid_amount: number;
  balance_amount: number;
  status: FeeInvoiceStatus;
  journal_entry_id: string | null;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface FeeInvoiceItem {
  id: string;
  tenant_id: string;
  invoice_id: string;
  description: string;
  amount: number;
  account_id: string;
  created_at: string;
}

export interface Payment {
  id: string;
  tenant_id: string;
  student_id: string;
  student_name: string;
  receipt_no: string;
  payment_date: string;
  amount: number;
  allocated_amount: number;
  unallocated_amount: number;
  payment_method: PaymentMethod;
  bank_account_id: string | null;
  reference: string;
  notes: string;
  status: PaymentStatus;
  journal_entry_id: string | null;
  idempotency_key: string | null;
  received_by: string;
  created_at: string;
  updated_at: string;
}

export interface PaymentAllocation {
  id: string;
  tenant_id: string;
  payment_id: string;
  invoice_id: string;
  allocated_amount: number;
  created_at: string;
}

export interface Refund {
  id: string;
  tenant_id: string;
  student_id: string;
  payment_id: string | null;
  refund_no: string;
  refund_date: string;
  amount: number;
  payment_method: 'cash' | 'bank';
  reason: string;
  journal_entry_id: string | null;
  approved_by: string | null;
  created_by: string;
  created_at: string;
}

export interface Vendor {
  id: string;
  tenant_id: string;
  vendor_code: string;
  name: string;
  category: string;
  phone: string;
  email: string;
  address: string;
  ntn_cnic: string;
  opening_balance: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VendorBill {
  id: string;
  tenant_id: string;
  vendor_id: string;
  bill_no: string;
  bill_date: string;
  due_date: string;
  expense_account_id: string;
  description: string;
  total_amount: number;
  paid_amount: number;
  balance_amount: number;
  status: VendorBillStatus;
  journal_entry_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface VendorPayment {
  id: string;
  tenant_id: string;
  vendor_id: string;
  bill_id: string | null;
  payment_no: string;
  payment_date: string;
  amount: number;
  payment_method: 'cash' | 'bank';
  bank_account_id: string | null;
  reference: string;
  journal_entry_id: string | null;
  created_by: string;
  created_at: string;
}

export interface IncomeEntry {
  id: string;
  tenant_id: string;
  income_no: string;
  income_date: string;
  income_account_id: string;
  amount: number;
  payment_method: 'cash' | 'bank';
  bank_account_id: string | null;
  payer_name: string;
  description: string;
  journal_entry_id: string | null;
  created_by: string;
  created_at: string;
}

export interface ExpenseEntry {
  id: string;
  tenant_id: string;
  expense_no: string;
  expense_date: string;
  expense_account_id: string;
  vendor_id: string | null;
  amount: number;
  payment_method: ExpensePaymentMethod;
  bank_account_id: string | null;
  title: string;
  description: string;
  attachment_url: string;
  approval_status: ApprovalStatus;
  approved_by: string | null;
  approved_at: string | null;
  journal_entry_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface BankAccount {
  id: string;
  tenant_id: string;
  account_name: string;
  bank_name: string;
  account_number: string;
  iban: string;
  coa_account_id: string;
  opening_balance: number;
  is_default: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface BankTransaction {
  id: string;
  tenant_id: string;
  bank_account_id: string;
  tx_date: string;
  tx_type: BankTransactionType;
  amount: number;
  reference: string;
  description: string;
  is_reconciled: boolean;
  reconciliation_id: string | null;
  journal_entry_id: string | null;
  created_at: string;
}

export interface BankReconciliation {
  id: string;
  tenant_id: string;
  bank_account_id: string;
  statement_date: string;
  statement_ending_balance: number;
  book_balance: number;
  difference: number;
  status: ReconciliationStatus;
  reconciled_by: string;
  created_at: string;
}

export interface PayrollRun {
  id: string;
  tenant_id: string;
  run_no: string;
  payroll_month: string;
  run_date: string;
  total_gross: number;
  total_deductions: number;
  total_net: number;
  status: PayrollRunStatus;
  payment_method: 'cash' | 'bank' | null;
  journal_entry_id: string | null;
  payment_journal_entry_id: string | null;
  approved_by: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface PayrollItem {
  id: string;
  tenant_id: string;
  payroll_run_id: string;
  employee_id: string;
  employee_name: string;
  employee_role: string;
  basic_salary: number;
  allowances: number;
  deductions: number;
  advance_recovery: number;
  net_salary: number;
  created_at: string;
}

export interface FixedAsset {
  id: string;
  tenant_id: string;
  asset_code: string;
  name: string;
  category: string;
  purchase_date: string;
  purchase_cost: number;
  salvage_value: number;
  useful_life_months: number;
  depreciation_method: DepreciationMethod;
  accumulated_depreciation: number;
  asset_account_id: string;
  status: AssetStatus;
  created_at: string;
  updated_at: string;
}

export type Asset = FixedAsset;

export interface DepreciationEntry {
  id: string;
  tenant_id: string;
  asset_id: string;
  period_month: string;
  amount: number;
  journal_entry_id: string | null;
  created_at: string;
}

export interface Budget {
  id: string;
  tenant_id: string;
  fiscal_year_id: string;
  name: string;
  status: BudgetStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface BudgetLine {
  id: string;
  tenant_id: string;
  budget_id: string;
  account_id: string;
  planned_amount: number;
  notes: string;
}

export interface AccountingAuditLog {
  id: string;
  tenant_id: string;
  user_id: string;
  user_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  created_at: string;
}

// ============================================================================
// 3. Computed Report & RPC Response Interfaces
// ============================================================================

export interface StudentFeeHistoryPayment extends Payment {
  allocations: Array<{
    invoice_id: string;
    allocated_amount: number;
  }>;
}

export interface StudentFeeHistoryResponse {
  ok: boolean;
  student_id: string;
  summary: {
    total_invoiced: number;
    total_paid: number;
    outstanding_balance: number;
    advance_credit: number;
  };
  invoices: FeeInvoice[];
  payments: StudentFeeHistoryPayment[];
}

export interface TrialBalanceRow {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  normal_balance: NormalBalance;
  period_debit: number;
  period_credit: number;
  cum_debit: number;
  cum_credit: number;
  net_balance: number;
}

export interface FinancialStatementsResponse {
  ok: boolean;
  from_date: string;
  to_date: string;
  accounts: TrialBalanceRow[];
  trial_balance: {
    total_debit: number;
    total_credit: number;
    is_balanced: boolean;
  };
  income_statement: {
    total_income: number;
    total_expense: number;
    net_surplus: number;
  };
  balance_sheet: {
    total_assets: number;
    total_liabilities: number;
    total_equity_and_surplus: number;
    is_balanced: boolean;
  };
}

export interface AccountLedgerEntry {
  entry_id: string;
  entry_no: string;
  entry_date: string;
  source_type: string;
  status: JournalStatus;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  running_balance: number;
  student_id: string | null;
  vendor_id: string | null;
  employee_id: string | null;
}

export type AgingBucketLabel = '0-30' | '31-60' | '61-90' | '90+';

export interface AgingBucketRow {
  entity_id: string;
  entity_name: string;
  reference_no: string;
  due_date: string;
  days_past_due: number;
  bucket: AgingBucketLabel;
  balance_amount: number;
}

export interface AgingSummary {
  rows: AgingBucketRow[];
  buckets: Record<AgingBucketLabel, number>;
  total: number;
}

export interface BudgetVarianceRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: AccountType;
  planned_amount: number;
  actual_amount: number;
  variance: number;
  variance_pct: number;
  status: 'favorable' | 'unfavorable' | 'on_track';
}

export interface CashFlowSummary {
  from_date: string;
  to_date: string;
  operating_inflows: number;
  operating_outflows: number;
  net_operating: number;
  investing_inflows: number;
  investing_outflows: number;
  net_investing: number;
  financing_inflows: number;
  financing_outflows: number;
  net_financing: number;
  net_cash_change: number;
  opening_cash_balance: number;
  closing_cash_balance: number;
}
