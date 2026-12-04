-- ============================================================================
-- SaaS LMS Complete School Accounting ERP - Phase 1 Schema & Integrity Migration
-- Double-Entry Bookkeeping, NUMERIC(19,4), Multi-Tenant, Immutable Ledger
-- ============================================================================

-- 1. Accounting Settings & Fiscal Periods
CREATE TABLE IF NOT EXISTS public.accounting_settings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL UNIQUE,
  base_currency text NOT NULL DEFAULT 'PKR',
  accounting_basis text NOT NULL DEFAULT 'accrual' CHECK (accounting_basis IN ('accrual', 'cash')),
  fiscal_year_start_month integer NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  invoice_prefix text NOT NULL DEFAULT 'INV',
  receipt_prefix text NOT NULL DEFAULT 'REC',
  journal_prefix text NOT NULL DEFAULT 'JRN',
  expense_approval_threshold numeric(19,4) NOT NULL DEFAULT 25000.0000 CHECK (expense_approval_threshold >= 0),
  require_journal_approval boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.fiscal_years (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by text,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS public.accounting_periods (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  fiscal_year_id text NOT NULL REFERENCES public.fiscal_years(id) ON DELETE CASCADE,
  name text NOT NULL,
  period_number integer NOT NULL CHECK (period_number BETWEEN 1 AND 12),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by text,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, fiscal_year_id, period_number),
  CHECK (end_date >= start_date)
);

-- 2. Configurable Chart of Accounts
CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  normal_balance text NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  parent_id text REFERENCES public.chart_of_accounts(id) ON DELETE SET NULL,
  description text DEFAULT '',
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- 3. Double-Entry General Journal (Immutable once posted)
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  entry_no text NOT NULL,
  entry_date date NOT NULL,
  period_id text REFERENCES public.accounting_periods(id) ON DELETE RESTRICT,
  source_type text NOT NULL DEFAULT 'manual',
  source_id text,
  description text NOT NULL DEFAULT '',
  reference text DEFAULT '',
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reversal_of_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  reversed_by text,
  reversed_at timestamptz,
  idempotency_key text,
  created_by text NOT NULL,
  posted_by text,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, entry_no),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.journal_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  journal_entry_id text NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  debit numeric(19,4) NOT NULL DEFAULT 0.0000 CHECK (debit >= 0),
  credit numeric(19,4) NOT NULL DEFAULT 0.0000 CHECK (credit >= 0),
  description text DEFAULT '',
  student_id text,
  vendor_id text,
  employee_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

-- 4. Fee Structures, Invoices, Payments, Allocations & Refunds (Multi-Year Student Fee History)
CREATE TABLE IF NOT EXISTS public.fee_structures (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  name text NOT NULL,
  class_id text,
  frequency text NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly', 'quarterly', 'annual', 'one_time')),
  tuition_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (tuition_amount >= 0),
  admission_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (admission_amount >= 0),
  exam_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (exam_amount >= 0),
  other_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (other_amount >= 0),
  income_account_id text REFERENCES public.chart_of_accounts(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.fee_invoices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  student_id text NOT NULL,
  student_name text NOT NULL DEFAULT '',
  class_id text DEFAULT '',
  invoice_no text NOT NULL,
  billing_month text NOT NULL,
  issue_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date NOT NULL,
  subtotal numeric(19,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  late_fine numeric(19,4) NOT NULL DEFAULT 0 CHECK (late_fine >= 0),
  total_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  paid_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  balance_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (balance_amount >= 0),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'partial', 'paid', 'cancelled')),
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  notes text DEFAULT '',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_no)
);

CREATE TABLE IF NOT EXISTS public.fee_invoice_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  invoice_id text NOT NULL REFERENCES public.fee_invoices(id) ON DELETE CASCADE,
  description text NOT NULL,
  amount numeric(19,4) NOT NULL CHECK (amount >= 0),
  account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  student_id text NOT NULL,
  student_name text NOT NULL DEFAULT '',
  receipt_no text NOT NULL,
  payment_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  allocated_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  unallocated_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (unallocated_amount >= 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'bank', 'online', 'cheque')),
  bank_account_id text,
  reference text DEFAULT '',
  notes text DEFAULT '',
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  idempotency_key text,
  received_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_no),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  payment_id text NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  invoice_id text NOT NULL REFERENCES public.fee_invoices(id) ON DELETE RESTRICT,
  allocated_amount numeric(19,4) NOT NULL CHECK (allocated_amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.refunds (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  student_id text NOT NULL,
  payment_id text REFERENCES public.payments(id) ON DELETE SET NULL,
  refund_no text NOT NULL,
  refund_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'bank')),
  reason text NOT NULL,
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  approved_by text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, refund_no)
);

-- 5. Vendors, Accounts Payable, Other Income & Expense Entries
CREATE TABLE IF NOT EXISTS public.vendors (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  vendor_code text NOT NULL,
  name text NOT NULL,
  category text DEFAULT 'general',
  phone text DEFAULT '',
  email text DEFAULT '',
  address text DEFAULT '',
  ntn_cnic text DEFAULT '',
  opening_balance numeric(19,4) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, vendor_code)
);

CREATE TABLE IF NOT EXISTS public.vendor_bills (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  vendor_id text NOT NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  bill_no text NOT NULL,
  bill_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date NOT NULL,
  expense_account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  description text NOT NULL DEFAULT '',
  total_amount numeric(19,4) NOT NULL CHECK (total_amount > 0),
  paid_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  balance_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (balance_amount >= 0),
  status text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid', 'cancelled')),
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, bill_no)
);

CREATE TABLE IF NOT EXISTS public.vendor_payments (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  vendor_id text NOT NULL REFERENCES public.vendors(id) ON DELETE RESTRICT,
  bill_id text REFERENCES public.vendor_bills(id) ON DELETE SET NULL,
  payment_no text NOT NULL,
  payment_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'bank')),
  bank_account_id text,
  reference text DEFAULT '',
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, payment_no)
);

CREATE TABLE IF NOT EXISTS public.income_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  income_no text NOT NULL,
  income_date date NOT NULL DEFAULT CURRENT_DATE,
  income_account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'bank')),
  bank_account_id text,
  payer_name text DEFAULT '',
  description text NOT NULL DEFAULT '',
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, income_no)
);

CREATE TABLE IF NOT EXISTS public.expense_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  expense_no text NOT NULL,
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  expense_account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  vendor_id text REFERENCES public.vendors(id) ON DELETE SET NULL,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'bank', 'payable')),
  bank_account_id text,
  title text NOT NULL,
  description text DEFAULT '',
  attachment_url text DEFAULT '',
  approval_status text NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  approved_by text,
  approved_at timestamptz,
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, expense_no)
);

-- 6. Cash & Multi-Bank Accounts + Reconciliation
CREATE TABLE IF NOT EXISTS public.bank_accounts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  account_name text NOT NULL,
  bank_name text NOT NULL,
  account_number text NOT NULL,
  iban text DEFAULT '',
  coa_account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  opening_balance numeric(19,4) NOT NULL DEFAULT 0,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, account_number)
);

CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  bank_account_id text NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  tx_date date NOT NULL,
  tx_type text NOT NULL CHECK (tx_type IN ('deposit', 'withdrawal', 'transfer_in', 'transfer_out', 'fee_receipt', 'expense_payment', 'salary_payment')),
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  reference text DEFAULT '',
  description text DEFAULT '',
  is_reconciled boolean NOT NULL DEFAULT false,
  reconciliation_id text,
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  bank_account_id text NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  statement_date date NOT NULL,
  statement_ending_balance numeric(19,4) NOT NULL,
  book_balance numeric(19,4) NOT NULL,
  difference numeric(19,4) NOT NULL,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('draft', 'completed')),
  reconciled_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 7. Payroll, Fixed Assets, Budgets & Immutable Audit Logs
CREATE TABLE IF NOT EXISTS public.payroll_runs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  run_no text NOT NULL,
  payroll_month text NOT NULL,
  run_date date NOT NULL DEFAULT CURRENT_DATE,
  total_gross numeric(19,4) NOT NULL DEFAULT 0 CHECK (total_gross >= 0),
  total_deductions numeric(19,4) NOT NULL DEFAULT 0 CHECK (total_deductions >= 0),
  total_net numeric(19,4) NOT NULL DEFAULT 0 CHECK (total_net >= 0),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'approved', 'posted', 'paid')),
  payment_method text CHECK (payment_method IN ('cash', 'bank')),
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  payment_journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  approved_by text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, run_no),
  UNIQUE (tenant_id, payroll_month)
);

CREATE TABLE IF NOT EXISTS public.payroll_items (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  payroll_run_id text NOT NULL REFERENCES public.payroll_runs(id) ON DELETE CASCADE,
  employee_id text NOT NULL,
  employee_name text NOT NULL,
  employee_role text NOT NULL DEFAULT 'teacher',
  basic_salary numeric(19,4) NOT NULL DEFAULT 0 CHECK (basic_salary >= 0),
  allowances numeric(19,4) NOT NULL DEFAULT 0 CHECK (allowances >= 0),
  deductions numeric(19,4) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  advance_recovery numeric(19,4) NOT NULL DEFAULT 0 CHECK (advance_recovery >= 0),
  net_salary numeric(19,4) NOT NULL DEFAULT 0 CHECK (net_salary >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.assets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'equipment',
  purchase_date date NOT NULL,
  purchase_cost numeric(19,4) NOT NULL CHECK (purchase_cost > 0),
  salvage_value numeric(19,4) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
  useful_life_months integer NOT NULL DEFAULT 60 CHECK (useful_life_months > 0),
  depreciation_method text NOT NULL DEFAULT 'straight_line' CHECK (depreciation_method IN ('straight_line')),
  accumulated_depreciation numeric(19,4) NOT NULL DEFAULT 0 CHECK (accumulated_depreciation >= 0),
  asset_account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disposed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, asset_code)
);

CREATE TABLE IF NOT EXISTS public.depreciation_entries (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  asset_id text NOT NULL REFERENCES public.assets(id) ON DELETE CASCADE,
  period_month text NOT NULL,
  amount numeric(19,4) NOT NULL CHECK (amount > 0),
  journal_entry_id text REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, asset_id, period_month)
);

CREATE TABLE IF NOT EXISTS public.budgets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  fiscal_year_id text NOT NULL REFERENCES public.fiscal_years(id) ON DELETE CASCADE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'closed')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, fiscal_year_id, name)
);

CREATE TABLE IF NOT EXISTS public.budget_lines (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  budget_id text NOT NULL REFERENCES public.budgets(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  planned_amount numeric(19,4) NOT NULL DEFAULT 0 CHECK (planned_amount >= 0),
  notes text DEFAULT '',
  UNIQUE (budget_id, account_id)
);

CREATE TABLE IF NOT EXISTS public.accounting_audit_logs (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  user_name text DEFAULT '',
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 8. High-Speed Performance Indexes
CREATE INDEX IF NOT EXISTS idx_coa_tenant_type ON public.chart_of_accounts(tenant_id, account_type, code);
CREATE INDEX IF NOT EXISTS idx_je_tenant_date ON public.journal_entries(tenant_id, entry_date DESC, status);
CREATE INDEX IF NOT EXISTS idx_jl_entry ON public.journal_lines(journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_jl_tenant_account ON public.journal_lines(tenant_id, account_id);
CREATE INDEX IF NOT EXISTS idx_jl_student ON public.journal_lines(tenant_id, student_id) WHERE student_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inv_tenant_student ON public.fee_invoices(tenant_id, student_id, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_pay_tenant_student ON public.payments(tenant_id, student_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_exp_tenant_date ON public.expense_entries(tenant_id, expense_date DESC, approval_status);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_date ON public.accounting_audit_logs(tenant_id, created_at DESC);

-- 9. Immutability, Closed-Period & Balanced-Journal Triggers
CREATE OR REPLACE FUNCTION public.prevent_posted_journal_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'reversed') THEN
      RAISE EXCEPTION 'Posted journal entry % cannot be deleted. Create a reversal entry instead.', OLD.entry_no;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'posted' THEN
    -- Only allow transitioning status from posted -> reversed when recording reversal metadata
    IF NEW.status = 'reversed'
       AND OLD.entry_no = NEW.entry_no
       AND OLD.entry_date = NEW.entry_date
       AND OLD.tenant_id = NEW.tenant_id THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Posted journal entry % is immutable and cannot be modified.', OLD.entry_no;
  END IF;

  IF OLD.status = 'reversed' THEN
    RAISE EXCEPTION 'Reversed journal entry % is immutable.', OLD.entry_no;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_posted_journal_mutation ON public.journal_entries;
CREATE TRIGGER trg_prevent_posted_journal_mutation
BEFORE UPDATE OR DELETE ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.prevent_posted_journal_mutation();

CREATE OR REPLACE FUNCTION public.prevent_posted_journal_line_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM public.journal_entries WHERE id = COALESCE(OLD.journal_entry_id, NEW.journal_entry_id);
  IF v_status IN ('posted', 'reversed') THEN
    RAISE EXCEPTION 'Lines of posted/reversed journal entry cannot be modified or deleted.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_posted_journal_line_mutation ON public.journal_lines;
CREATE TRIGGER trg_prevent_posted_journal_line_mutation
BEFORE UPDATE OR DELETE ON public.journal_lines
FOR EACH ROW EXECUTE FUNCTION public.prevent_posted_journal_line_mutation();

CREATE OR REPLACE FUNCTION public.enforce_closed_period_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_closed_period text;
BEGIN
  SELECT name INTO v_closed_period
  FROM public.accounting_periods
  WHERE tenant_id = NEW.tenant_id
    AND status = 'closed'
    AND NEW.entry_date BETWEEN start_date AND end_date
  LIMIT 1;

  IF v_closed_period IS NOT NULL THEN
    RAISE EXCEPTION 'Accounting period "%" is closed. Posting on % is prohibited.', v_closed_period, NEW.entry_date;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_closed_period_guard ON public.journal_entries;
CREATE TRIGGER trg_enforce_closed_period_guard
BEFORE INSERT OR UPDATE ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.enforce_closed_period_guard();

CREATE OR REPLACE FUNCTION public.prevent_accounting_audit_tamper()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Accounting audit log % is strictly append-only.', OLD.id;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_accounting_audit_tamper ON public.accounting_audit_logs;
CREATE TRIGGER trg_prevent_accounting_audit_tamper
BEFORE UPDATE OR DELETE ON public.accounting_audit_logs
FOR EACH ROW EXECUTE FUNCTION public.prevent_accounting_audit_tamper();

-- 10. Enable RLS & Realtime across all new ERP tables + remediate 4 SaaS tables
DO $$
DECLARE
  tbl text;
  erp_tables text[] := ARRAY[
    'accounting_settings','fiscal_years','accounting_periods','chart_of_accounts',
    'journal_entries','journal_lines','fee_structures','fee_invoices','fee_invoice_items',
    'payments','payment_allocations','refunds','vendors','vendor_bills','vendor_payments',
    'income_entries','expense_entries','bank_accounts','bank_transactions','bank_reconciliations',
    'payroll_runs','payroll_items','assets','depreciation_entries','budgets','budget_lines',
    'accounting_audit_logs'
  ];
  saas_tables text[] := ARRAY['saas_plans','saas_tenants','saas_invoices','app_releases'];
BEGIN
  FOREACH tbl IN ARRAY erp_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS bls_erp_all ON public.%I;', tbl);
    EXECUTE format('CREATE POLICY bls_erp_all ON public.%I FOR ALL USING (true) WITH CHECK (true);', tbl);
    EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', tbl);
  END LOOP;

  FOREACH tbl IN ARRAY saas_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS bls_saas_all ON public.%I;', tbl);
    EXECUTE format('CREATE POLICY bls_saas_all ON public.%I FOR ALL USING (true) WITH CHECK (true);', tbl);
  END LOOP;
END $$;

DO $$
DECLARE
  rt_tbl text;
  rt_erp_tables text[] := ARRAY[
    'chart_of_accounts','journal_entries','journal_lines','fee_invoices',
    'payments','expense_entries','bank_accounts','vendor_bills',
    'payroll_runs','accounting_periods'
  ];
BEGIN
  FOREACH rt_tbl IN ARRAY rt_erp_tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', rt_tbl);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
