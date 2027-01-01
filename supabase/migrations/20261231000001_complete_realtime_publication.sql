-- ============================================================================
-- BLS ERP — Complete Additive Supabase Realtime Publication Blueprint
-- Target Project: fudwnaokrqdjjuaiarjb
-- Safety: 100% ADDITIVE (ZERO DROP, ZERO DELETE, ZERO DATA MUTATION)
-- Status: PREPARED — Apply after owner approval during maintenance check.
--
-- Fixes verified live gaps in `supabase_realtime` publication:
--   1. Missing 4 LMS tables already subscribed by `bls-lms-sync-*`:
--      admissions, contact_inquiries, news_items, inventory_items
--   2. Missing Accounting ERP tables for live multi-user sync:
--      income_entries, refunds, vendors, vendor_payments, bank_transactions,
--      bank_reconciliations, assets, depreciation_entries, budgets,
--      budget_lines, fee_structures, payroll_items, accounting_audit_logs
--
-- Rollback (if ever needed):
--   ALTER PUBLICATION supabase_realtime DROP TABLE public.<table_name>;
-- ============================================================================

DO $$
DECLARE
  t text;
  missing_tables text[] := ARRAY[
    -- Missing 4 synced LMS tables
    'admissions',
    'contact_inquiries',
    'news_items',
    'inventory_items',
    -- Missing Accounting ERP tables
    'income_entries',
    'refunds',
    'vendors',
    'vendor_payments',
    'bank_transactions',
    'bank_reconciliations',
    'assets',
    'depreciation_entries',
    'budgets',
    'budget_lines',
    'fee_structures',
    'payroll_items',
    'accounting_audit_logs'
  ];
BEGIN
  FOREACH t IN ARRAY missing_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) THEN
      -- Enable FULL replica identity so DELETE events include tenant_id
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', t);

      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', t);
      END IF;
    END IF;
  END LOOP;
END $$;
