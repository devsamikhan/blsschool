-- Restore missing PostgreSQL table privileges on all 27 ERP/Accounting tables
-- Root cause: `bls_erp_all` RLS policies existed, but `anon` and `authenticated` lacked
-- SELECT/INSERT/UPDATE/DELETE grants, causing `42501 permission denied for table income_entries`
-- and `expense_entries` (plus blocking vendors, bank, payroll, assets, and budgets).
-- Strictly non-destructive: zero rows modified or deleted.

DO $$
DECLARE
  v_erp_tables text[] := ARRAY[
    'accounting_settings','fiscal_years','accounting_periods','chart_of_accounts',
    'journal_entries','journal_lines','fee_structures','fee_invoices','fee_invoice_items',
    'payments','payment_allocations','refunds','vendors','vendor_bills','vendor_payments',
    'income_entries','expense_entries','bank_accounts','bank_transactions','bank_reconciliations',
    'payroll_runs','payroll_items','assets','depreciation_entries','budgets','budget_lines',
    'accounting_audit_logs'
  ];
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY v_erp_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO anon, authenticated;', tbl);
    END IF;
  END LOOP;
END $$;

-- Ensure PostgREST reloads schema/privilege cache immediately
NOTIFY pgrst, 'reload schema';
