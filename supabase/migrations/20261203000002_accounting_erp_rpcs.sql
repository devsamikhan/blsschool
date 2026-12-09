-- ============================================================================
-- SaaS LMS Complete School Accounting ERP - Phase 1 Atomic RPCs & Statement Engine
-- ============================================================================

-- 1. Idempotent Default Chart of Accounts, Settings & Fiscal Year Seeder
CREATE OR REPLACE FUNCTION public.seed_tenant_accounting_defaults(p_tenant_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fy_id text := 'fy-' || p_tenant_id || '-2026-2027';
  v_fy_start date := date '2026-07-01';
  v_m integer;
  v_p_start date;
  v_p_end date;
  v_bank_coa_id text := 'coa-' || p_tenant_id || '-1120';
BEGIN
  IF coalesce(trim(p_tenant_id), '') = '' THEN
    RAISE EXCEPTION 'tenant_id is required';
  END IF;

  INSERT INTO public.accounting_settings (id, tenant_id)
  VALUES ('set-' || p_tenant_id, p_tenant_id)
  ON CONFLICT (tenant_id) DO NOTHING;

  -- Seed Default Chart of Accounts
  INSERT INTO public.chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, is_system, description)
  VALUES
    ('coa-' || p_tenant_id || '-1110', p_tenant_id, '1110', 'Cash in Hand', 'asset', 'debit', true, 'Physical cash counter wallet'),
    ('coa-' || p_tenant_id || '-1120', p_tenant_id, '1120', 'Bank Account (Main)', 'asset', 'debit', true, 'Primary school bank account'),
    ('coa-' || p_tenant_id || '-1130', p_tenant_id, '1130', 'Student Accounts Receivable', 'asset', 'debit', true, 'Outstanding student fee dues'),
    ('coa-' || p_tenant_id || '-1210', p_tenant_id, '1210', 'Fixed Assets & Equipment', 'asset', 'debit', true, 'Computers, furniture, lab & building equipment'),
    ('coa-' || p_tenant_id || '-1219', p_tenant_id, '1219', 'Accumulated Depreciation', 'asset', 'credit', true, 'Contra-asset accumulated depreciation'),
    ('coa-' || p_tenant_id || '-2110', p_tenant_id, '2110', 'Salaries Payable', 'liability', 'credit', true, 'Accrued staff & teacher salaries payable'),
    ('coa-' || p_tenant_id || '-2120', p_tenant_id, '2120', 'Student Advances', 'liability', 'credit', true, 'Unallocated / advance student fee deposits'),
    ('coa-' || p_tenant_id || '-2130', p_tenant_id, '2130', 'Accounts Payable (Vendors)', 'liability', 'credit', true, 'Unpaid supplier bills & payables'),
    ('coa-' || p_tenant_id || '-3100', p_tenant_id, '3100', 'School Capital & Accumulated Surplus', 'equity', 'credit', true, 'Owner/trust capital & retained surplus'),
    ('coa-' || p_tenant_id || '-4100', p_tenant_id, '4100', 'Tuition Fee Income', 'income', 'credit', true, 'Monthly & term tuition fee revenue'),
    ('coa-' || p_tenant_id || '-4200', p_tenant_id, '4200', 'Admission Fee Income', 'income', 'credit', true, 'New student admission & registration fees'),
    ('coa-' || p_tenant_id || '-4300', p_tenant_id, '4300', 'Exam & Late Fine Income', 'income', 'credit', true, 'Exam charges & late payment fines'),
    ('coa-' || p_tenant_id || '-4400', p_tenant_id, '4400', 'Other Income & Donations', 'income', 'credit', true, 'Grants, donations & miscellaneous income'),
    ('coa-' || p_tenant_id || '-5100', p_tenant_id, '5100', 'Staff & Teachers Salary Expense', 'expense', 'debit', true, 'Monthly payroll & teaching staff salaries'),
    ('coa-' || p_tenant_id || '-5200', p_tenant_id, '5200', 'Building Rent', 'expense', 'debit', true, 'Campus building rent'),
    ('coa-' || p_tenant_id || '-5300', p_tenant_id, '5300', 'Utility Bills', 'expense', 'debit', true, 'Electricity, water, gas & internet bills'),
    ('coa-' || p_tenant_id || '-5400', p_tenant_id, '5400', 'Repairing & Maintenance', 'expense', 'debit', true, 'Campus repairs & upkeep'),
    ('coa-' || p_tenant_id || '-5500', p_tenant_id, '5500', 'Entertainment Expenses', 'expense', 'debit', true, 'Hospitality, guests & school events'),
    ('coa-' || p_tenant_id || '-5600', p_tenant_id, '5600', 'Stationery & Exam Papers', 'expense', 'debit', true, 'Printing, stationery & exam supplies'),
    ('coa-' || p_tenant_id || '-5700', p_tenant_id, '5700', 'Transport & Fuel', 'expense', 'debit', true, 'School vans & generator fuel'),
    ('coa-' || p_tenant_id || '-5800', p_tenant_id, '5800', 'Depreciation Expense', 'expense', 'debit', true, 'Scheduled fixed asset depreciation')
  ON CONFLICT (tenant_id, code) DO NOTHING;

  -- Seed Default Bank Account
  INSERT INTO public.bank_accounts (id, tenant_id, account_name, bank_name, account_number, coa_account_id, is_default)
  VALUES ('bank-' || p_tenant_id || '-main', p_tenant_id, 'School Main Account', 'Primary Bank', 'MAIN-' || upper(left(p_tenant_id, 8)), v_bank_coa_id, true)
  ON CONFLICT (tenant_id, account_number) DO NOTHING;

  -- Seed Fiscal Year 2026-2027 + 12 Monthly Accounting Periods
  INSERT INTO public.fiscal_years (id, tenant_id, name, start_date, end_date, status)
  VALUES (v_fy_id, p_tenant_id, 'FY 2026-2027', date '2026-07-01', date '2027-06-30', 'open')
  ON CONFLICT (tenant_id, name) DO NOTHING;

  FOR v_m IN 1..12 LOOP
    v_p_start := (v_fy_start + ((v_m - 1) || ' months')::interval)::date;
    v_p_end := (v_p_start + interval '1 month' - interval '1 day')::date;
    INSERT INTO public.accounting_periods (id, tenant_id, fiscal_year_id, name, period_number, start_date, end_date, status)
    VALUES (
      'per-' || p_tenant_id || '-2627-' || lpad(v_m::text, 2, '0'),
      p_tenant_id,
      v_fy_id,
      to_char(v_p_start, 'Mon YYYY'),
      v_m,
      v_p_start,
      v_p_end,
      'open'
    )
    ON CONFLICT (tenant_id, fiscal_year_id, period_number) DO NOTHING;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'tenant_id', p_tenant_id);
END;
$$;

-- 2. Atomic Double-Entry Journal Posting RPC
CREATE OR REPLACE FUNCTION public.post_journal_entry_atomic(
  p_tenant_id text,
  p_entry_date date,
  p_source_type text,
  p_source_id text,
  p_description text,
  p_reference text,
  p_created_by text,
  p_lines jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_id text;
  v_existing_no text;
  v_entry_id text := 'je-' || replace(gen_random_uuid()::text, '-', '');
  v_entry_no text;
  v_period_id text;
  v_period_status text;
  v_fy_status text;
  v_total_debit numeric(19,4) := 0;
  v_total_credit numeric(19,4) := 0;
  v_line jsonb;
  v_acc_id text;
  v_acc_tenant text;
  v_debit numeric(19,4);
  v_credit numeric(19,4);
  v_line_count integer := 0;
BEGIN
  IF coalesce(trim(p_tenant_id), '') = '' THEN
    RAISE EXCEPTION 'tenant_id is required';
  END IF;

  IF p_idempotency_key IS NOT NULL AND trim(p_idempotency_key) <> '' THEN
    SELECT id, entry_no INTO v_existing_id, v_existing_no
    FROM public.journal_entries
    WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      RETURN jsonb_build_object('ok', true, 'id', v_existing_id, 'entry_no', v_existing_no, 'deduplicated', true);
    END IF;
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'A double-entry journal requires at least 2 lines.';
  END IF;

  SELECT ap.id, ap.status, fy.status
  INTO v_period_id, v_period_status, v_fy_status
  FROM public.accounting_periods ap
  LEFT JOIN public.fiscal_years fy ON fy.id = ap.fiscal_year_id
  WHERE ap.tenant_id = p_tenant_id
    AND p_entry_date BETWEEN ap.start_date AND ap.end_date
  LIMIT 1;

  IF v_fy_status = 'closed' THEN
    RAISE EXCEPTION 'Fiscal year is closed for entry date %.', p_entry_date;
  END IF;

  IF v_period_status = 'closed' THEN
    RAISE EXCEPTION 'Accounting period is closed for entry date %.', p_entry_date;
  END IF;

  v_entry_no := 'JRN-' || to_char(p_entry_date, 'YYYYMM') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO public.journal_entries (
    id, tenant_id, entry_no, entry_date, period_id, source_type, source_id,
    description, reference, status, idempotency_key, created_by, posted_by, posted_at
  ) VALUES (
    v_entry_id, p_tenant_id, v_entry_no, p_entry_date, v_period_id,
    coalesce(nullif(trim(p_source_type), ''), 'manual'), p_source_id,
    coalesce(p_description, ''), coalesce(p_reference, ''), 'posted',
    nullif(trim(coalesce(p_idempotency_key, '')), ''),
    coalesce(nullif(trim(p_created_by), ''), 'system'),
    coalesce(nullif(trim(p_created_by), ''), 'system'),
    now()
  );

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_acc_id := trim(coalesce(v_line->>'account_id', ''));
    v_debit := round(coalesce((v_line->>'debit')::numeric, 0), 4);
    v_credit := round(coalesce((v_line->>'credit')::numeric, 0), 4);

    IF v_debit < 0 OR v_credit < 0 OR NOT ((v_debit > 0 AND v_credit = 0) OR (v_credit > 0 AND v_debit = 0)) THEN
      RAISE EXCEPTION 'Each journal line must have strictly one positive value (debit > 0 XOR credit > 0).';
    END IF;

    SELECT tenant_id INTO v_acc_tenant
    FROM public.chart_of_accounts
    WHERE id = v_acc_id AND is_active = true;

    IF v_acc_tenant IS NULL OR v_acc_tenant <> p_tenant_id THEN
      RAISE EXCEPTION 'Invalid or cross-tenant account_id: %', v_acc_id;
    END IF;

    v_total_debit := v_total_debit + v_debit;
    v_total_credit := v_total_credit + v_credit;
    v_line_count := v_line_count + 1;

    INSERT INTO public.journal_lines (
      id, tenant_id, journal_entry_id, account_id, debit, credit, description,
      student_id, vendor_id, employee_id
    ) VALUES (
      'jl-' || replace(gen_random_uuid()::text, '-', ''),
      p_tenant_id, v_entry_id, v_acc_id, v_debit, v_credit,
      coalesce(v_line->>'description', ''),
      nullif(trim(coalesce(v_line->>'student_id', '')), ''),
      nullif(trim(coalesce(v_line->>'vendor_id', '')), ''),
      nullif(trim(coalesce(v_line->>'employee_id', '')), '')
    );
  END LOOP;

  IF v_line_count < 2 OR v_total_debit <= 0 OR v_total_debit <> v_total_credit THEN
    RAISE EXCEPTION 'Unbalanced journal entry: Total Debit (%) must equal Total Credit (%) and be > 0.', v_total_debit, v_total_credit;
  END IF;

  INSERT INTO public.accounting_audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, new_values)
  VALUES (
    'aud-' || replace(gen_random_uuid()::text, '-', ''),
    p_tenant_id, coalesce(nullif(trim(p_created_by), ''), 'system'),
    'JOURNAL_POSTED', 'journal_entry', v_entry_id,
    jsonb_build_object('entry_no', v_entry_no, 'total', v_total_debit, 'source_type', p_source_type)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_entry_id,
    'entry_no', v_entry_no,
    'total_debit', v_total_debit,
    'total_credit', v_total_credit,
    'deduplicated', false
  );
END;
$$;

-- 3. Atomic Journal Reversal RPC (Preserves original entry)
CREATE OR REPLACE FUNCTION public.reverse_journal_entry_atomic(
  p_tenant_id text,
  p_journal_id text,
  p_reversed_by text,
  p_reason text DEFAULT 'Correction reversal'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orig record;
  v_rev_lines jsonb;
  v_rev_res jsonb;
BEGIN
  SELECT * INTO v_orig
  FROM public.journal_entries
  WHERE id = p_journal_id AND tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry not found for tenant.';
  END IF;

  IF v_orig.status <> 'posted' THEN
    RAISE EXCEPTION 'Only posted journal entries can be reversed (current status: %).', v_orig.status;
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'account_id', account_id,
      'debit', credit,
      'credit', debit,
      'description', 'Reversal: ' || coalesce(description, ''),
      'student_id', student_id,
      'vendor_id', vendor_id,
      'employee_id', employee_id
    )
  )
  INTO v_rev_lines
  FROM public.journal_lines
  WHERE journal_entry_id = p_journal_id;

  v_rev_res := public.post_journal_entry_atomic(
    p_tenant_id,
    CURRENT_DATE,
    'reversal',
    p_journal_id,
    'REVERSAL of ' || v_orig.entry_no || ': ' || coalesce(p_reason, ''),
    v_orig.entry_no,
    p_reversed_by,
    v_rev_lines,
    'rev-' || p_journal_id
  );

  UPDATE public.journal_entries
  SET status = 'reversed',
      reversed_by = p_reversed_by,
      reversed_at = now()
  WHERE id = p_journal_id AND tenant_id = p_tenant_id;

  UPDATE public.journal_entries
  SET reversal_of_id = p_journal_id
  WHERE id = (v_rev_res->>'id') AND tenant_id = p_tenant_id;

  INSERT INTO public.accounting_audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, new_values)
  VALUES (
    'aud-' || replace(gen_random_uuid()::text, '-', ''),
    p_tenant_id, p_reversed_by, 'JOURNAL_REVERSED', 'journal_entry', p_journal_id,
    jsonb_build_object('reversal_entry_id', v_rev_res->>'id', 'reason', p_reason)
  );

  RETURN jsonb_build_object('ok', true, 'reversed_id', p_journal_id, 'reversal_entry', v_rev_res);
END;
$$;

-- 4. Atomic Student Fee Collection RPC (Supports partial, multi-invoice & advance liability)
CREATE OR REPLACE FUNCTION public.collect_fee_payment_atomic(
  p_tenant_id text,
  p_student_id text,
  p_student_name text,
  p_payment_date date,
  p_amount numeric,
  p_payment_method text,
  p_bank_account_id text,
  p_allocations jsonb,
  p_reference text,
  p_received_by text,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_pay record;
  v_pay_id text := 'pay-' || replace(gen_random_uuid()::text, '-', '');
  v_receipt_no text;
  v_amount numeric(19,4) := round(coalesce(p_amount, 0), 4);
  v_alloc_total numeric(19,4) := 0;
  v_unallocated numeric(19,4) := 0;
  v_alloc jsonb;
  v_inv record;
  v_alloc_amt numeric(19,4);
  v_cash_coa text;
  v_bank_coa text;
  v_ar_coa text;
  v_adv_coa text;
  v_debit_coa text;
  v_lines jsonb := '[]'::jsonb;
  v_je_res jsonb;
BEGIN
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.';
  END IF;

  IF p_idempotency_key IS NOT NULL AND trim(p_idempotency_key) <> '' THEN
    SELECT id, receipt_no, journal_entry_id INTO v_existing_pay
    FROM public.payments
    WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'payment_id', v_existing_pay.id, 'receipt_no', v_existing_pay.receipt_no, 'deduplicated', true);
    END IF;
  END IF;

  PERFORM public.seed_tenant_accounting_defaults(p_tenant_id);

  SELECT id INTO v_cash_coa FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND code = '1110';
  SELECT id INTO v_bank_coa FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND code = '1120';
  SELECT id INTO v_ar_coa FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND code = '1130';
  SELECT id INTO v_adv_coa FROM public.chart_of_accounts WHERE tenant_id = p_tenant_id AND code = '2120';

  IF p_payment_method = 'cash' THEN
    v_debit_coa := v_cash_coa;
  ELSE
    SELECT coa_account_id INTO v_debit_coa FROM public.bank_accounts WHERE id = p_bank_account_id AND tenant_id = p_tenant_id;
    IF v_debit_coa IS NULL THEN
      v_debit_coa := v_bank_coa;
    END IF;
  END IF;

  v_receipt_no := 'REC-' || to_char(p_payment_date, 'YYYYMM') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO public.payments (
    id, tenant_id, student_id, student_name, receipt_no, payment_date,
    amount, allocated_amount, unallocated_amount, payment_method, bank_account_id,
    reference, status, idempotency_key, received_by
  ) VALUES (
    v_pay_id, p_tenant_id, p_student_id, coalesce(p_student_name, ''), v_receipt_no, p_payment_date,
    v_amount, 0, v_amount, p_payment_method, nullif(trim(coalesce(p_bank_account_id, '')), ''),
    coalesce(p_reference, ''), 'posted', nullif(trim(coalesce(p_idempotency_key, '')), ''),
    coalesce(nullif(trim(p_received_by), ''), 'Accountant')
  );

  IF p_allocations IS NOT NULL AND jsonb_typeof(p_allocations) = 'array' THEN
    FOR v_alloc IN SELECT * FROM jsonb_array_elements(p_allocations) LOOP
      v_alloc_amt := round(coalesce((v_alloc->>'amount')::numeric, 0), 4);
      IF v_alloc_amt <= 0 THEN CONTINUE; END IF;

      SELECT * INTO v_inv
      FROM public.fee_invoices
      WHERE id = (v_alloc->>'invoice_id') AND tenant_id = p_tenant_id AND student_id = p_student_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice % not found for student %.', (v_alloc->>'invoice_id'), p_student_id;
      END IF;

      IF v_alloc_amt > v_inv.balance_amount THEN
        v_alloc_amt := v_inv.balance_amount;
      END IF;

      IF v_alloc_amt > 0 THEN
        v_alloc_total := v_alloc_total + v_alloc_amt;
        INSERT INTO public.payment_allocations (id, tenant_id, payment_id, invoice_id, allocated_amount)
        VALUES ('pal-' || replace(gen_random_uuid()::text, '-', ''), p_tenant_id, v_pay_id, v_inv.id, v_alloc_amt);

        UPDATE public.fee_invoices
        SET paid_amount = paid_amount + v_alloc_amt,
            balance_amount = balance_amount - v_alloc_amt,
            status = CASE WHEN (balance_amount - v_alloc_amt) <= 0 THEN 'paid' ELSE 'partial' END,
            updated_at = now()
        WHERE id = v_inv.id;
      END IF;
    END LOOP;
  END IF;

  IF v_alloc_total > v_amount THEN
    RAISE EXCEPTION 'Total allocated amount (%) exceeds payment amount (%).', v_alloc_total, v_amount;
  END IF;

  v_unallocated := v_amount - v_alloc_total;

  v_lines := v_lines || jsonb_build_object(
    'account_id', v_debit_coa,
    'debit', v_amount,
    'credit', 0,
    'description', 'Fee receipt ' || v_receipt_no || ' from ' || coalesce(p_student_name, p_student_id),
    'student_id', p_student_id
  );

  IF v_alloc_total > 0 THEN
    v_lines := v_lines || jsonb_build_object(
      'account_id', v_ar_coa,
      'debit', 0,
      'credit', v_alloc_total,
      'description', 'Receivable settled via ' || v_receipt_no,
      'student_id', p_student_id
    );
  END IF;

  IF v_unallocated > 0 THEN
    v_lines := v_lines || jsonb_build_object(
      'account_id', v_adv_coa,
      'debit', 0,
      'credit', v_unallocated,
      'description', 'Advance fee deposit via ' || v_receipt_no,
      'student_id', p_student_id
    );
  END IF;

  v_je_res := public.post_journal_entry_atomic(
    p_tenant_id, p_payment_date, 'fee_payment', v_pay_id,
    'Fee Collection ' || v_receipt_no || ' (' || coalesce(p_student_name, p_student_id) || ')',
    v_receipt_no, p_received_by, v_lines, 'je-pay-' || v_pay_id
  );

  UPDATE public.payments
  SET allocated_amount = v_alloc_total,
      unallocated_amount = v_unallocated,
      journal_entry_id = (v_je_res->>'id'),
      updated_at = now()
  WHERE id = v_pay_id;

  RETURN jsonb_build_object(
    'ok', true,
    'payment_id', v_pay_id,
    'receipt_no', v_receipt_no,
    'allocated_amount', v_alloc_total,
    'unallocated_advance', v_unallocated,
    'journal_entry_id', v_je_res->>'id',
    'deduplicated', false
  );
END;
$$;

-- 5. Complete Multi-Year Student Fees History RPC
CREATE OR REPLACE FUNCTION public.get_student_fee_history(
  p_tenant_id text,
  p_student_id text,
  p_from_date date DEFAULT NULL,
  p_to_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_invoices jsonb;
  v_payments jsonb;
  v_summary jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.issue_date DESC, i.created_at DESC), '[]'::jsonb)
  INTO v_invoices
  FROM public.fee_invoices i
  WHERE i.tenant_id = p_tenant_id
    AND i.student_id = p_student_id
    AND (p_from_date IS NULL OR i.issue_date >= p_from_date)
    AND (p_to_date IS NULL OR i.issue_date <= p_to_date);

  SELECT coalesce(jsonb_agg(
    to_jsonb(p) || jsonb_build_object(
      'allocations', coalesce((
        SELECT jsonb_agg(jsonb_build_object('invoice_id', pa.invoice_id, 'allocated_amount', pa.allocated_amount))
        FROM public.payment_allocations pa
        WHERE pa.payment_id = p.id
      ), '[]'::jsonb)
    )
    ORDER BY p.payment_date DESC, p.created_at DESC
  ), '[]'::jsonb)
  INTO v_payments
  FROM public.payments p
  WHERE p.tenant_id = p_tenant_id
    AND p.student_id = p_student_id
    AND (p_from_date IS NULL OR p.payment_date >= p_from_date)
    AND (p_to_date IS NULL OR p.payment_date <= p_to_date);

  SELECT jsonb_build_object(
    'total_invoiced', coalesce((SELECT sum(total_amount) FROM public.fee_invoices WHERE tenant_id = p_tenant_id AND student_id = p_student_id AND status <> 'cancelled'), 0),
    'total_paid', coalesce((SELECT sum(amount) FROM public.payments WHERE tenant_id = p_tenant_id AND student_id = p_student_id AND status = 'posted'), 0),
    'outstanding_balance', coalesce((SELECT sum(balance_amount) FROM public.fee_invoices WHERE tenant_id = p_tenant_id AND student_id = p_student_id AND status IN ('issued', 'partial')), 0),
    'advance_credit', coalesce((SELECT sum(unallocated_amount) FROM public.payments WHERE tenant_id = p_tenant_id AND student_id = p_student_id AND status = 'posted'), 0)
  ) INTO v_summary;

  RETURN jsonb_build_object(
    'ok', true,
    'student_id', p_student_id,
    'summary', v_summary,
    'invoices', v_invoices,
    'payments', v_payments
  );
END;
$$;

-- 6. Real-Time Ledger-Derived Financial Statements RPC (Trial Balance, P&L, Balance Sheet)
CREATE OR REPLACE FUNCTION public.get_financial_statements(
  p_tenant_id text,
  p_from_date date DEFAULT date '2000-01-01',
  p_to_date date DEFAULT CURRENT_DATE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_accounts jsonb;
  v_income numeric(19,4) := 0;
  v_expense numeric(19,4) := 0;
  v_prior_surplus numeric(19,4) := 0;
  v_assets numeric(19,4) := 0;
  v_liabilities numeric(19,4) := 0;
  v_equity numeric(19,4) := 0;
  v_tb_debit numeric(19,4) := 0;
  v_tb_credit numeric(19,4) := 0;
BEGIN
  WITH agg AS (
    SELECT
      c.id, c.code, c.name, c.account_type, c.normal_balance, c.is_active,
      coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date BETWEEN p_from_date AND p_to_date THEN jl.debit ELSE 0 END), 0) AS period_debit,
      coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date BETWEEN p_from_date AND p_to_date THEN jl.credit ELSE 0 END), 0) AS period_credit,
      coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= p_to_date THEN jl.debit ELSE 0 END), 0) AS cum_debit,
      coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= p_to_date THEN jl.credit ELSE 0 END), 0) AS cum_credit,
      coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date < p_from_date THEN (jl.credit - jl.debit) ELSE 0 END), 0) AS prior_net
    FROM public.chart_of_accounts c
    LEFT JOIN public.journal_lines jl ON jl.account_id = c.id AND jl.tenant_id = p_tenant_id
    LEFT JOIN public.journal_entries je ON je.id = jl.journal_entry_id AND je.tenant_id = p_tenant_id
    WHERE c.tenant_id = p_tenant_id
    GROUP BY c.id, c.code, c.name, c.account_type, c.normal_balance, c.is_active
    HAVING c.is_active = true
       OR coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= p_to_date THEN jl.debit ELSE 0 END), 0) <> 0
       OR coalesce(sum(CASE WHEN je.status IN ('posted', 'reversed') AND je.entry_date <= p_to_date THEN jl.credit ELSE 0 END), 0) <> 0
  )
  SELECT
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', id, 'code', code, 'name', name, 'account_type', account_type, 'normal_balance', normal_balance,
        'period_debit', period_debit, 'period_credit', period_credit,
        'cum_debit', cum_debit, 'cum_credit', cum_credit,
        'net_balance', CASE WHEN normal_balance = 'debit' THEN (cum_debit - cum_credit) ELSE (cum_credit - cum_debit) END
      )
      ORDER BY code
    ), '[]'::jsonb),
    coalesce(sum(CASE WHEN account_type = 'income' THEN (period_credit - period_debit) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN account_type = 'expense' THEN (period_debit - period_credit) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN account_type IN ('income', 'expense') THEN prior_net ELSE 0 END), 0),
    coalesce(sum(CASE WHEN account_type = 'asset' THEN (cum_debit - cum_credit) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN account_type = 'liability' THEN (cum_credit - cum_debit) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN account_type = 'equity' THEN (cum_credit - cum_debit) ELSE 0 END), 0),
    coalesce(sum(cum_debit), 0),
    coalesce(sum(cum_credit), 0)
  INTO v_accounts, v_income, v_expense, v_prior_surplus, v_assets, v_liabilities, v_equity, v_tb_debit, v_tb_credit
  FROM agg;

  RETURN jsonb_build_object(
    'ok', true,
    'from_date', p_from_date,
    'to_date', p_to_date,
    'accounts', v_accounts,
    'trial_balance', jsonb_build_object('total_debit', v_tb_debit, 'total_credit', v_tb_credit, 'is_balanced', v_tb_debit = v_tb_credit),
    'income_statement', jsonb_build_object('total_income', v_income, 'total_expense', v_expense, 'net_surplus', v_income - v_expense),
    'balance_sheet', jsonb_build_object(
      'total_assets', v_assets,
      'total_liabilities', v_liabilities,
      'total_equity_and_surplus', v_equity + v_prior_surplus + (v_income - v_expense),
      'is_balanced', v_assets = (v_liabilities + v_equity + v_prior_surplus + (v_income - v_expense))
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.seed_tenant_accounting_defaults(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_journal_entry_atomic(text, date, text, text, text, text, text, jsonb, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reverse_journal_entry_atomic(text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collect_fee_payment_atomic(text, text, text, date, numeric, text, text, jsonb, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_student_fee_history(text, text, date, date) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_financial_statements(text, date, date) TO anon, authenticated, service_role;
