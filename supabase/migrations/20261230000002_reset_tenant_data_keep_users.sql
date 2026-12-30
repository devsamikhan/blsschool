-- ============================================================================
-- Migration: 20261230000002_reset_tenant_data_keep_users.sql
-- Purpose: Safe, tenant-scoped "Reset Data (Keep Users)" RPC for /admin/settings
--          Backups module. Preserves 100% of users, login credentials, classes,
--          tenant settings, chart of accounts, fiscal years, accounting periods,
--          and append-only audit logs.
-- ============================================================================

-- 1. Allow transaction-local reset bypass ONLY when invoked by a privileged
--    SECURITY DEFINER function (current_user NOT IN ('anon', 'authenticated')).
CREATE OR REPLACE FUNCTION public.prevent_posted_journal_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('bls.allow_tenant_reset', true) = '1'
       AND current_user NOT IN ('anon', 'authenticated') THEN
      RETURN OLD;
    END IF;
    IF OLD.status IN ('posted', 'reversed') THEN
      RAISE EXCEPTION 'Posted journal entry % cannot be deleted. Create a reversal entry instead.', OLD.entry_no;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.prevent_posted_journal_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('bls.allow_tenant_reset', true) = '1'
     AND current_user NOT IN ('anon', 'authenticated') THEN
    RETURN OLD;
  END IF;
  SELECT status INTO v_status FROM public.journal_entries WHERE id = COALESCE(OLD.journal_entry_id, NEW.journal_entry_id);
  IF v_status IN ('posted', 'reversed') THEN
    RAISE EXCEPTION 'Lines of posted/reversed journal entry cannot be modified or deleted.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- 2. Tenant-scoped reset RPC preserving users, classes, configs & audit logs.
CREATE OR REPLACE FUNCTION public.reset_tenant_data_keep_users(
  p_tenant_id text,
  p_include_accounting boolean DEFAULT true,
  p_include_operations boolean DEFAULT true,
  p_include_fee_records boolean DEFAULT false,
  p_actor_id text DEFAULT 'admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_tenant text := btrim(COALESCE(p_tenant_id, ''));
  v_actor text := btrim(COALESCE(p_actor_id, 'admin'));
  v_counts jsonb := '{}'::jsonb;
  v_total bigint := 0;
  v_n bigint := 0;
BEGIN
  IF v_tenant = '' OR v_tenant = 'platform-superadmin' THEN
    RAISE EXCEPTION 'Invalid tenant_id for reset.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.saas_tenants WHERE id = v_tenant) THEN
    RAISE EXCEPTION 'Tenant % does not exist.', v_tenant;
  END IF;

  IF p_include_accounting THEN
    -- Enable transaction-local reset bypass for posted journals (auto-cleared on commit/rollback)
    PERFORM set_config('bls.allow_tenant_reset', '1', true);

    DELETE FROM public.payment_allocations WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('payment_allocations', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.fee_invoice_items WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('fee_invoice_items', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.refunds WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('refunds', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.payments WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('payments', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.fee_invoices WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('fee_invoices', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.vendor_payments WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('vendor_payments', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.vendor_bills WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('vendor_bills', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.income_entries WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('income_entries', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.expense_entries WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('expense_entries', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.expenses WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('expenses', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.bank_reconciliations WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('bank_reconciliations', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.bank_transactions WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('bank_transactions', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.payroll_items WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('payroll_items', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.payroll_runs WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('payroll_runs', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.depreciation_entries WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('depreciation_entries', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.assets WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('assets', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.budget_lines WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('budget_lines', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.budgets WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('budgets', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.vendors WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('vendors', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.journal_lines WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('journal_lines', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.journal_entries WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('journal_entries', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.daily_closings WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('daily_closings', v_n);
    v_total := v_total + v_n;

    UPDATE public.bank_accounts SET opening_balance = 0 WHERE tenant_id = v_tenant;

    -- Explicitly turn bypass back off
    PERFORM set_config('bls.allow_tenant_reset', '0', true);
  END IF;

  IF p_include_operations THEN
    DELETE FROM public.submissions WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('submissions', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.homework WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('homework', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.exam_results WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('exam_results', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.attendance_records WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('attendance_records', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.announcements WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('announcements', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.news_items WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('news_items', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.parent_notifications WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('parent_notifications', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.admissions WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('admissions', v_n);
    v_total := v_total + v_n;

    DELETE FROM public.inventory_items WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('inventory_items', v_n);
    v_total := v_total + v_n;
  END IF;

  IF p_include_fee_records THEN
    DELETE FROM public.fee_records WHERE tenant_id = v_tenant;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('fee_records', v_n);
    v_total := v_total + v_n;
  END IF;

  -- Append immutable audit trail record describing this reset
  INSERT INTO public.accounting_audit_logs (
    id,
    tenant_id,
    user_id,
    action,
    entity_type,
    entity_id,
    new_values
  ) VALUES (
    'aud-reset-' || replace(gen_random_uuid()::text, '-', ''),
    v_tenant,
    v_actor,
    'tenant_data_reset_keep_users',
    'tenant',
    v_tenant,
    jsonb_build_object(
      'include_accounting', p_include_accounting,
      'include_operations', p_include_operations,
      'include_fee_records', p_include_fee_records,
      'total_deleted', v_total,
      'counts', v_counts
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'tenant_id', v_tenant,
    'total_deleted', v_total,
    'counts', v_counts,
    'preserved', jsonb_build_array(
      'users',
      'classes',
      'saas_tenants',
      'chart_of_accounts',
      'fiscal_years',
      'accounting_periods',
      'accounting_settings'
    )
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.reset_tenant_data_keep_users(text, boolean, boolean, boolean, text) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
