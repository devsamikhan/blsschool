-- =============================================================================
-- Security Hardening (25 Dec 2026): ERP SECURITY DEFINER RPCs, Core Table RLS,
-- SaaS / app_releases Supply-Chain Lock, users_public_directory Hash Strip &
-- authenticate_campus_user Lockout
-- Target Project: fudwnaokrqdjjuaiarjb
-- File: supabase/migrations/20261225000001_security_hardening_erp_rpcs_and_views.sql
--
-- IMPORTANT — GATED / NOT AUTO-EXECUTED LIVE:
--   All destructive privilege revocations, RLS enforcement, policy swaps, and
--   view replacements below are guarded behind:
--     SET LOCAL app.confirm_strict_rls_cutover = 'YES_ALL_CLIENTS_ON_JWT';
--   Running this file without that flag is a safe NO-OP (notice only).
--
-- SAFETY GUARANTEES:
--   - ZERO DROP TABLE, ZERO DELETE, ZERO TRUNCATE — 100% existing data kept.
--   - Prerequisite: apply `20261224000001_strict_rls_and_remove_header_trust.sql`
--     first so JWT helpers (`app_jwt_tenant_id`, `app_jwt_role`, `app_jwt_user_id`,
--     `app_is_superadmin`, `app_same_tenant`, `app_is_parent_of`,
--     `app_is_teacher_of_class`) and `trg_prevent_user_self_escalation` exist.
--
-- DISCOVERED `SECURITY DEFINER` RPCs LOCKED DOWN BELOW:
--   From `20261203000002_accounting_erp_rpcs.sql`:
--     - public.seed_tenant_accounting_defaults(text)
--     - public.post_journal_entry_atomic(text, date, text, text, text, text, text, jsonb, text)
--     - public.reverse_journal_entry_atomic(text, text, text, text)
--     - public.collect_fee_payment_atomic(text, text, text, date, numeric, text, text, jsonb, text, text, text)
--     - public.get_student_fee_history(text, text, date, date)
--     - public.get_financial_statements(text, date, date)
--   From `20261222000001_fix_collect_fee_payment_rpc.sql`:
--     - public.collect_fee_payment_atomic(text, text, text, date, numeric, text, text, jsonb, text, text, text)
--   Legacy auth / SaaS helpers:
--     - public.authenticate_campus_user(text, text, text)
--     - public.increment_tenant_ai_usage(text)
--
-- FOLLOW-UP FOR `authenticate_campus_user` (Hash-Only & Rate Limiting):
--   1. Clients MUST authenticate through the `bls-auth` Edge Function (which
--      uses `service_role`, PBKDF2-SHA256 verification, and rate limiting).
--   2. Before any re-enablement of `authenticate_campus_user` for service_role
--      callers, replace plaintext `password = v_clean_secret` comparisons with
--      hash-only verification (`crypt()` / PBKDF2-SHA256) against
--      `password_hash` / `pin_hash` / `parent_access_password_hash`, and
--      enforce persistent brute-force throttling via `public.auth_rate_limits`
--      (e.g., max 8 failed attempts / 10-minute window per tenant+identifier).
--   3. Recommended follow-up: add internal `public.app_same_tenant(p_tenant_id)`
--      and role assertions inside each ERP `SECURITY DEFINER` RPC body so
--      authenticated non-finance callers cannot invoke finance RPCs directly.
--
-- ROLLOUT ORDER:
--   BEGIN;
--   SET LOCAL app.confirm_strict_rls_cutover = 'YES_ALL_CLIENTS_ON_JWT';
--   \i supabase/migrations/20261224000001_strict_rls_and_remove_header_trust.sql
--   \i supabase/migrations/20261225000001_security_hardening_erp_rpcs_and_views.sql
--   COMMIT;
-- =============================================================================

DO $$
DECLARE
  v_confirm text := coalesce(current_setting('app.confirm_strict_rls_cutover', true), '');
  v_rpc_sig text;
  v_erp_rpcs text[] := ARRAY[
    'public.seed_tenant_accounting_defaults(text)',
    'public.post_journal_entry_atomic(text, date, text, text, text, text, text, jsonb, text)',
    'public.reverse_journal_entry_atomic(text, text, text, text)',
    'public.collect_fee_payment_atomic(text, text, text, date, numeric, text, text, jsonb, text, text, text)',
    'public.get_student_fee_history(text, text, date, date)',
    'public.get_financial_statements(text, date, date)'
  ];
  tbl text;
  v_core_tables text[] := ARRAY[
    'fee_records',
    'attendance_records',
    'exam_results',
    'homework',
    'submissions',
    'diaries',
    'announcements',
    'news',
    'news_items',
    'classes',
    'teacher_classes',
    'expenses',
    'daily_closings',
    'parent_notifications',
    'activity_logs',
    'inventory_items'
  ];
  v_saas_tables text[] := ARRAY[
    'saas_plans',
    'saas_tenants',
    'saas_invoices',
    'app_releases'
  ];
BEGIN
  IF v_confirm <> 'YES_ALL_CLIENTS_ON_JWT' THEN
    RAISE NOTICE '[Security 20261225] Hardening migration SKIPPED (set app.confirm_strict_rls_cutover = YES_ALL_CLIENTS_ON_JWT after all clients upgrade to JWT auth).';
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1. Lock Down SECURITY DEFINER ERP / Finance RPCs (Revoke PUBLIC & anon)
  -- ---------------------------------------------------------------------------
  FOREACH v_rpc_sig IN ARRAY v_erp_rpcs LOOP
    IF to_regprocedure(v_rpc_sig) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', v_rpc_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role;', v_rpc_sig);
    END IF;
  END LOOP;

  -- Revoke anon/PUBLIC from legacy plaintext authentication helper RPC.
  -- Only `service_role` (Edge Function `bls-auth`) may invoke it if needed.
  -- Hash-only verification & rate limiting are enforced in `bls-auth` and must
  -- be migrated into the SQL body before any broader use.
  IF to_regprocedure('public.authenticate_campus_user(text, text, text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.authenticate_campus_user(text, text, text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.authenticate_campus_user(text, text, text) TO service_role;
  END IF;

  -- Restrict AI quota increment RPC to authenticated / service_role only
  IF to_regprocedure('public.increment_tenant_ai_usage(text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.increment_tenant_ai_usage(text) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.increment_tenant_ai_usage(text) TO authenticated, service_role;
  END IF;

  -- Lock persistent rate-limit table strictly to service_role
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'auth_rate_limits'
  ) THEN
    ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.auth_rate_limits FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON public.auth_rate_limits FROM PUBLIC, anon, authenticated;
    GRANT ALL ON public.auth_rate_limits TO service_role;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 2. Enable & FORCE RLS with Strict JWT Policies on Remaining Core Tables
  -- ---------------------------------------------------------------------------
  FOREACH tbl IN ARRAY v_core_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_anon_all ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_tenant_anon_policy ON public.%I;', tbl);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon;', tbl);
    END IF;
  END LOOP;

  -- 2A. fee_records (finance/admin roles, student self, parent of linked child)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'fee_records') THEN
    DROP POLICY IF EXISTS bls_fee_records_jwt_read ON public.fee_records;
    CREATE POLICY bls_fee_records_jwt_read ON public.fee_records
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND (
            public.app_jwt_role() IN ('admin', 'principal', 'vice_principal', 'accountant')
            OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
            OR (public.app_jwt_role() = 'parent' AND public.app_is_parent_of(student_id))
          )
        )
      );

    DROP POLICY IF EXISTS bls_fee_records_jwt_write ON public.fee_records;
    CREATE POLICY bls_fee_records_jwt_write ON public.fee_records
      FOR INSERT TO authenticated
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant')
      );

    DROP POLICY IF EXISTS bls_fee_records_jwt_update ON public.fee_records;
    CREATE POLICY bls_fee_records_jwt_update ON public.fee_records
      FOR UPDATE TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant')
      )
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant')
      );

    DROP POLICY IF EXISTS bls_fee_records_jwt_delete ON public.fee_records;
    CREATE POLICY bls_fee_records_jwt_delete ON public.fee_records
      FOR DELETE TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'accountant')
      );
  END IF;

  -- 2B. attendance_records (accountant strictly __TEACHER_ATTENDANCE__; teacher assigned classes)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'attendance_records') THEN
    DROP POLICY IF EXISTS bls_attendance_jwt_read ON public.attendance_records;
    CREATE POLICY bls_attendance_jwt_read ON public.attendance_records
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND (
            public.app_jwt_role() IN ('admin', 'principal', 'vice_principal')
            OR (public.app_jwt_role() = 'accountant' AND class_id = '__TEACHER_ATTENDANCE__')
            OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
          )
        )
      );

    DROP POLICY IF EXISTS bls_attendance_jwt_write ON public.attendance_records;
    CREATE POLICY bls_attendance_jwt_write ON public.attendance_records
      FOR INSERT TO authenticated
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal')
          OR (public.app_jwt_role() = 'accountant' AND class_id = '__TEACHER_ATTENDANCE__')
          OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
        )
      );

    DROP POLICY IF EXISTS bls_attendance_jwt_update ON public.attendance_records;
    CREATE POLICY bls_attendance_jwt_update ON public.attendance_records
      FOR UPDATE TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal')
          OR (public.app_jwt_role() = 'accountant' AND class_id = '__TEACHER_ATTENDANCE__')
          OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
        )
      )
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal')
          OR (public.app_jwt_role() = 'accountant' AND class_id = '__TEACHER_ATTENDANCE__')
          OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
        )
      );
  END IF;

  -- 2C. exam_results (staff, student self, parent of linked child)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_results') THEN
    DROP POLICY IF EXISTS bls_campus_jwt_read ON public.exam_results;
    DROP POLICY IF EXISTS bls_campus_jwt_admin_write ON public.exam_results;
    DROP POLICY IF EXISTS bls_exam_results_jwt_read ON public.exam_results;
    CREATE POLICY bls_exam_results_jwt_read ON public.exam_results
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND (
            public.app_jwt_role() IN ('admin', 'principal', 'vice_principal')
            OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
            OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
            OR (public.app_jwt_role() = 'parent' AND public.app_is_parent_of(student_id))
          )
        )
      );

    DROP POLICY IF EXISTS bls_exam_results_jwt_write ON public.exam_results;
    CREATE POLICY bls_exam_results_jwt_write ON public.exam_results
      FOR ALL TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal')
          OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
        )
      )
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal')
          OR (public.app_jwt_role() = 'teacher' AND public.app_is_teacher_of_class(class_id))
        )
      );
  END IF;

  -- 2D. homework & diaries (same-tenant read; teaching/admin staff write)
  FOREACH tbl IN ARRAY ARRAY['homework', 'diaries'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
      EXECUTE format('DROP POLICY IF EXISTS bls_campus_jwt_read ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_campus_jwt_admin_write ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_academic_jwt_read ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_academic_jwt_read ON public.%I FOR SELECT TO authenticated USING (public.app_same_tenant(tenant_id));',
        tbl
      );
      EXECUTE format('DROP POLICY IF EXISTS bls_academic_jwt_write ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_academic_jwt_write ON public.%I FOR ALL TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''vice_principal'',''teacher'')) WITH CHECK (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''vice_principal'',''teacher''));',
        tbl
      );
    END IF;
  END LOOP;

  -- 2E. submissions (self student, parent of linked student, teaching/admin staff)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'submissions') THEN
    DROP POLICY IF EXISTS bls_campus_jwt_read ON public.submissions;
    DROP POLICY IF EXISTS bls_campus_jwt_admin_write ON public.submissions;
    DROP POLICY IF EXISTS bls_submissions_jwt_read ON public.submissions;
    CREATE POLICY bls_submissions_jwt_read ON public.submissions
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND (
            public.app_jwt_role() IN ('admin', 'principal', 'vice_principal', 'teacher')
            OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
            OR (public.app_jwt_role() = 'parent' AND public.app_is_parent_of(student_id))
          )
        )
      );

    DROP POLICY IF EXISTS bls_submissions_jwt_write ON public.submissions;
    CREATE POLICY bls_submissions_jwt_write ON public.submissions
      FOR INSERT TO authenticated
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'teacher')
          OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
        )
      );

    DROP POLICY IF EXISTS bls_submissions_jwt_update ON public.submissions;
    CREATE POLICY bls_submissions_jwt_update ON public.submissions
      FOR UPDATE TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'teacher')
          OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
        )
      )
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'teacher')
          OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
        )
      );

    DROP POLICY IF EXISTS bls_submissions_jwt_delete ON public.submissions;
    CREATE POLICY bls_submissions_jwt_delete ON public.submissions
      FOR DELETE TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal')
      );
  END IF;

  -- 2F. announcements, news, news_items, classes, teacher_classes, inventory_items
  FOREACH tbl IN ARRAY ARRAY[
    'announcements', 'news', 'news_items', 'classes', 'teacher_classes', 'inventory_items'
  ] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
      EXECUTE format('DROP POLICY IF EXISTS bls_campus_jwt_read ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_campus_jwt_read ON public.%I FOR SELECT TO authenticated USING (public.app_same_tenant(tenant_id));',
        tbl
      );
      EXECUTE format('DROP POLICY IF EXISTS bls_campus_jwt_admin_write ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_campus_jwt_admin_write ON public.%I FOR ALL TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'')) WITH CHECK (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal''));',
        tbl
      );
    END IF;
  END LOOP;

  -- 2G. expenses & daily_closings (strict finance/admin scope)
  FOREACH tbl IN ARRAY ARRAY['expenses', 'daily_closings'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
      EXECUTE format('DROP POLICY IF EXISTS bls_expenses_jwt_all ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_daily_closings_jwt_all ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_finance_jwt_all ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_finance_jwt_all ON public.%I FOR ALL TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''accountant'')) WITH CHECK (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''accountant''));',
        tbl
      );
    END IF;
  END LOOP;

  -- 2H. parent_notifications (linked parent/student read; staff write)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'parent_notifications') THEN
    DROP POLICY IF EXISTS bls_campus_jwt_read ON public.parent_notifications;
    DROP POLICY IF EXISTS bls_campus_jwt_admin_write ON public.parent_notifications;
    DROP POLICY IF EXISTS bls_parent_notifications_jwt_read ON public.parent_notifications;
    CREATE POLICY bls_parent_notifications_jwt_read ON public.parent_notifications
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND (
            public.app_jwt_role() IN ('admin', 'principal', 'vice_principal', 'accountant', 'teacher')
            OR (public.app_jwt_role() = 'student' AND student_id = public.app_jwt_user_id())
            OR (public.app_jwt_role() = 'parent' AND public.app_is_parent_of(student_id))
          )
        )
      );

    DROP POLICY IF EXISTS bls_parent_notifications_jwt_write ON public.parent_notifications;
    CREATE POLICY bls_parent_notifications_jwt_write ON public.parent_notifications
      FOR ALL TO authenticated
      USING (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'teacher')
      )
      WITH CHECK (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'teacher')
      );
  END IF;

  -- 2I. activity_logs (append-only same-tenant insert; admin/principal/superadmin read)
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'activity_logs') THEN
    DROP POLICY IF EXISTS bls_activity_logs_jwt_read ON public.activity_logs;
    CREATE POLICY bls_activity_logs_jwt_read ON public.activity_logs
      FOR SELECT TO authenticated
      USING (
        public.app_is_superadmin()
        OR (
          public.app_same_tenant(tenant_id)
          AND public.app_jwt_role() IN ('admin', 'principal')
        )
      );

    DROP POLICY IF EXISTS bls_activity_logs_jwt_insert ON public.activity_logs;
    CREATE POLICY bls_activity_logs_jwt_insert ON public.activity_logs
      FOR INSERT TO authenticated
      WITH CHECK (public.app_same_tenant(tenant_id));
  END IF;

  -- ---------------------------------------------------------------------------
  -- 3. Lock SaaS Control Plane & app_releases Writes (Updater Supply-Chain Fix)
  -- ---------------------------------------------------------------------------
  FOREACH tbl IN ARRAY v_saas_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_saas_all ON public.%I;', tbl);
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM PUBLIC, anon;', tbl);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'app_releases') THEN
    REVOKE ALL ON public.app_releases FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.app_releases TO anon, authenticated, service_role;
    GRANT INSERT, UPDATE, DELETE ON public.app_releases TO authenticated, service_role;

    DROP POLICY IF EXISTS bls_app_releases_public_read ON public.app_releases;
    CREATE POLICY bls_app_releases_public_read ON public.app_releases
      FOR SELECT TO anon, authenticated
      USING (true);

    DROP POLICY IF EXISTS bls_app_releases_superadmin_write ON public.app_releases;
    CREATE POLICY bls_app_releases_superadmin_write ON public.app_releases
      FOR ALL TO authenticated
      USING (public.app_is_superadmin())
      WITH CHECK (public.app_is_superadmin());
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'saas_tenants') THEN
    REVOKE ALL ON public.saas_tenants FROM PUBLIC, anon;
    GRANT SELECT ON public.saas_tenants TO authenticated, service_role;
    DROP POLICY IF EXISTS bls_saas_tenants_read ON public.saas_tenants;
    CREATE POLICY bls_saas_tenants_read ON public.saas_tenants
      FOR SELECT TO authenticated
      USING (public.app_is_superadmin() OR id = public.app_jwt_tenant_id());
    DROP POLICY IF EXISTS bls_saas_tenants_write ON public.saas_tenants;
    CREATE POLICY bls_saas_tenants_write ON public.saas_tenants
      FOR ALL TO authenticated
      USING (public.app_is_superadmin())
      WITH CHECK (public.app_is_superadmin());
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'saas_invoices') THEN
    REVOKE ALL ON public.saas_invoices FROM PUBLIC, anon;
    GRANT SELECT ON public.saas_invoices TO authenticated, service_role;
    DROP POLICY IF EXISTS bls_saas_invoices_read ON public.saas_invoices;
    CREATE POLICY bls_saas_invoices_read ON public.saas_invoices
      FOR SELECT TO authenticated
      USING (public.app_is_superadmin() OR tenant_id = public.app_jwt_tenant_id());
    DROP POLICY IF EXISTS bls_saas_invoices_write ON public.saas_invoices;
    CREATE POLICY bls_saas_invoices_write ON public.saas_invoices
      FOR ALL TO authenticated
      USING (public.app_is_superadmin())
      WITH CHECK (public.app_is_superadmin());
  END IF;

  -- ---------------------------------------------------------------------------
  -- 4. Recreate users_public_directory Stripping ALL Credential Hashes & Secrets
  -- ---------------------------------------------------------------------------
  CREATE OR REPLACE VIEW public.users_public_directory
  WITH (security_invoker = true) AS
  SELECT
    id,
    school_id,
    reg_no,
    name,
    email,
    role,
    phone,
    whatsapp_phone,
    class_id,
    student_ids,
    status,
    student_lifecycle_status,
    is_archived,
    archived_at,
    household_id,
    permissions,
    must_change_password,
    session_revoked_before,
    last_login_at,
    last_login_device,
    tenant_id,
    (
      coalesce(data, '{}'::jsonb)
      - 'password'
      - 'password_hash'
      - 'passwordHash'
      - 'pin'
      - 'pin_hash'
      - 'pinHash'
      - 'parent_access_password'
      - 'parentAccessPassword'
      - 'parent_access_password_hash'
      - 'parentAccessPasswordHash'
      - 'access_password_hash'
      - 'token'
      - 'refresh_token'
      - 'refreshToken'
      - 'secret'
    ) AS data,
    created_at,
    updated_at
  FROM public.users;

  REVOKE ALL ON public.users_public_directory FROM PUBLIC, anon;
  GRANT SELECT ON public.users_public_directory TO authenticated, service_role;

  RAISE NOTICE '[Security 20261225] ERP RPCs, core RLS, app_releases, users_public_directory, and authenticate_campus_user hardened successfully.';
END
$$;
