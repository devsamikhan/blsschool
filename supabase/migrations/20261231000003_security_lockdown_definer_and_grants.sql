-- ============================================================================
-- BLS ERP — Phase 3 SQL Privileges, SECURITY DEFINER & Fail-Closed RLS Blueprint
-- Target Project: fudwnaokrqdjjuaiarjb
-- Status: PREPARED BLUEPRINT ONLY — DO NOT APPLY TO LIVE PRODUCTION UNTIL
--         STAGING VERIFICATION & `bls-auth` SERVER JWT CUTOVER ARE COMPLETE!
--
-- CLOSES VERIFIED PHASE 3 LIVE FINDINGS (2026-12-31):
--   1. ALL 11 SECURITY DEFINER functions grant EXECUTE to PUBLIC (9 also to
--      anon, authenticated) and NONE check auth.jwt() / request.jwt.claims.
--      Specifically `reset_tenant_data_keep_users` is callable by anon!
--   2. 3 SECURITY DEFINER functions still use `search_path=public` instead of `''`:
--      `hard_delete_zero_history_user`, `next_campus_identifier`,
--      `reset_tenant_data_keep_users`.
--   3. 48 of 51 public base tables grant TRUNCATE, TRIGGER, REFERENCES + full
--      DML to BOTH `anon` and `authenticated`.
--   4. `device_push_tokens_manage_own` uses `COALESCE(claim, tenant_id)` and
--      `COALESCE(claim, user_id)` which FAIL OPEN to TRUE when claims are absent!
--   5. `public.app_jwt_*()` helper functions and `public.auth_rate_limits` are
--      NOT yet deployed on live `public`.
--
-- ROLLBACK:
--   Restore grants/policies from encrypted backup `20261231T030455Z` or
--   individual prior migration files in `supabase/migrations/`.
-- ============================================================================

-- 1. Deploy trusted JWT helper functions (matches bls-auth HS256 claims)
CREATE OR REPLACE FUNCTION public.app_jwt_tenant_id()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(auth.jwt() ->> 'tenant_id', '');
$$;

CREATE OR REPLACE FUNCTION public.app_jwt_role()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(lower(auth.jwt() ->> 'bls_role'), '');
$$;

CREATE OR REPLACE FUNCTION public.app_jwt_user_id()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(auth.jwt() ->> 'sub', '');
$$;

-- 2. Persistent cross-isolate auth rate-limit table (service_role only)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  rate_key text PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 0,
  window_reset_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_rate_limits FROM PUBLIC, anon, authenticated;

-- 3. Strip dangerous DDL/maintenance grants (TRUNCATE, TRIGGER, REFERENCES)
--    from `anon` and `authenticated` across ALL public base tables.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format(
      'REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.%I FROM PUBLIC, anon, authenticated;',
      r.tablename
    );
  END LOOP;
END $$;

-- 4. Lock down `device_push_tokens` fail-open COALESCE policy -> FAIL CLOSED
DROP POLICY IF EXISTS "device_push_tokens_manage_own" ON public.device_push_tokens;
DROP POLICY IF EXISTS "device_push_tokens_manage_own_strict" ON public.device_push_tokens;
CREATE POLICY "device_push_tokens_manage_own_strict"
  ON public.device_push_tokens
  FOR ALL
  TO authenticated
  USING (
    public.app_jwt_tenant_id() IS NOT NULL
    AND public.app_jwt_user_id() IS NOT NULL
    AND tenant_id = public.app_jwt_tenant_id()
    AND user_id = public.app_jwt_user_id()
  )
  WITH CHECK (
    public.app_jwt_tenant_id() IS NOT NULL
    AND public.app_jwt_user_id() IS NOT NULL
    AND tenant_id = public.app_jwt_tenant_id()
    AND user_id = public.app_jwt_user_id()
  );

-- 5. Revoke PUBLIC and anon EXECUTE from ALL 11 SECURITY DEFINER RPCs.
--    `service_role` retains EXECUTE; grant `authenticated` ONLY after adding
--    in-function `public.app_jwt_*()` tenant & role guards!
REVOKE EXECUTE ON FUNCTION public.reset_tenant_data_keep_users(text, boolean, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hard_delete_zero_history_user(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.next_campus_identifier(text, text, text, integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.authenticate_campus_user(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.collect_fee_payment_atomic(text, text, text, date, numeric, text, text, jsonb, text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.post_journal_entry_atomic(text, date, text, text, text, text, text, jsonb, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reverse_journal_entry_atomic(text, text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_financial_statements(text, date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_student_fee_history(text, text, date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.seed_tenant_accounting_defaults(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.increment_tenant_ai_usage(text) FROM PUBLIC, anon;

-- 6. Pin immutable empty search_path on the 3 functions still using `search_path=public`
--    (Verify fully-qualified schema references in staging before applying!)
-- ALTER FUNCTION public.hard_delete_zero_history_user(text, text) SET search_path = '';
-- ALTER FUNCTION public.next_campus_identifier(text, text, text, integer) SET search_path = '';
-- ALTER FUNCTION public.reset_tenant_data_keep_users(text, boolean, boolean, boolean, text) SET search_path = '';
--
-- NOTE: Stage 2 (strict tenant/role RLS on all 48 remaining public tables and
--       REVOKE ALL FROM anon) is documented in `20261224000001_strict_rls_and_remove_header_trust.sql`.
--       Apply ONLY after `bls-auth` JWTs are live and verified across all clients in staging.
