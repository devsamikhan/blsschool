-- Disk-only patch migration (DO NOT auto-apply to live Supabase DB).
-- Aligns public.collect_fee_payment_atomic JSON return shape with frontend CollectFeePaymentResult:
--   1. Returns both `unallocated_amount` (canonical) and `unallocated_advance` (legacy alias).
--   2. Returns `allocated_amount`, `unallocated_amount`, `unallocated_advance`, and `journal_entry_id`
--      when returning a deduplicated idempotency hit.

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
    SELECT id, receipt_no, journal_entry_id, allocated_amount, unallocated_amount
    INTO v_existing_pay
    FROM public.payments
    WHERE tenant_id = p_tenant_id AND idempotency_key = p_idempotency_key
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'payment_id', v_existing_pay.id,
        'receipt_no', v_existing_pay.receipt_no,
        'journal_entry_id', v_existing_pay.journal_entry_id,
        'allocated_amount', coalesce(v_existing_pay.allocated_amount, 0),
        'unallocated_amount', coalesce(v_existing_pay.unallocated_amount, 0),
        'unallocated_advance', coalesce(v_existing_pay.unallocated_amount, 0),
        'deduplicated', true
      );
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
    'unallocated_amount', v_unallocated,
    'unallocated_advance', v_unallocated,
    'journal_entry_id', v_je_res->>'id',
    'deduplicated', false
  );
END;
$$;
