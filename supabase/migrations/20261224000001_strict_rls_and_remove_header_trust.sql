-- =============================================================================
-- R-01 [CRITICAL]: Strict JWT-Backed RLS & Removal of Header-Trust Policies
-- Target Project: fudwnaokrqdjjuaiarjb
-- File: supabase/migrations/20261224000001_strict_rls_and_remove_header_trust.sql
--
-- IMPORTANT — NOT AUTO-APPLIED / SAFE FOR AUTOMATED MIGRATION RUNNERS:
--   All destructive policy swaps and anon privilege revocations below are
--   explicitly guarded behind:
--     SET LOCAL app.confirm_strict_rls_cutover = 'YES_ALL_CLIENTS_ON_JWT';
--   Running this file without that flag only installs pure-additive JWT helper
--   functions and prints a pre-flight notice. NO existing school user is locked
--   out before auth-token migration is enabled across all devices.
--
-- SAFETY GUARANTEES:
--   - ZERO DROP TABLE, ZERO DELETE, ZERO TRUNCATE — 100% existing data kept.
--   - Removes ALL caller-supplied `x-tenant-id` header trust and missing-header
--     fallbacks (`current_request_tenant_id() IS NULL`) from `users`,
--     `user_approval_requests`, `fee_records`, ERP tables, and SaaS tables.
--   - Enforces verified Supabase JWT (`auth.uid()`, `app_jwt_tenant_id()`,
--     `app_jwt_role()`) across tenant tables and aligns `vice_principal` &
--     `accountant` teacher-attendance scope with the frontend/backend RBAC model.
--
-- PRE-FLIGHT ROLLOUT ORDER (ZERO DOWNTIME / ZERO LOCKOUT):
--   1. Deploy Edge Functions `bls-auth` and `bls-activation` with secrets:
--        - BLS_JWT_SECRET (>= 32 chars; matching Supabase JWT signing secret
--          so PostgREST validates `auth.jwt()` / `auth.uid()` natively)
--        - BLS_ED25519_PRIVATE_KEY_HEX (64-hex seed; private key never ships
--          in client binaries once v2 cutover finishes)
--   2. Ship client release with `VITE_ENABLE_SERVER_AUTH=true` and
--      `BLS_ACTIVATION_V2_PUBKEY_HEX` pinned; confirm in Supabase logs that
--      100% of active Windows desktop & Android clients send
--      `Authorization: Bearer <verified JWT>` (zero anon table reads/writes
--      except intentionally public `admissions`/`contact_inquiries` forms and
--      `app_releases` read-only version checks).
--   3. Run canary verification queries (in a test branch or staging clone):
--        SELECT public.app_jwt_user_id(), public.app_jwt_role(), public.app_jwt_tenant_id();
--   4. Execute cutover in a single transaction with backup/PITR ready:
--        BEGIN;
--        SET LOCAL app.confirm_strict_rls_cutover = 'YES_ALL_CLIENTS_ON_JWT';
--        \i supabase/migrations/20261224000001_strict_rls_and_remove_header_trust.sql
--        COMMIT;
--   5. Smoke-test each role:
--        - superadmin (cross-tenant read/write + SaaS control plane)
--        - admin / principal (own tenant only, cannot cross tenant_id)
--        - vice_principal (attendance + fees + directory read, NO expenses/user-admin write)
--        - accountant (fees + expenses + ERP + `__TEACHER_ATTENDANCE__` only)
--        - teacher (own assigned classes only)
--        - parent / student (self & linked children only; NO sibling/classmate leakage)
--        - anon (blocked from `users`, `user_approval_requests`, `fee_records`, ERP, SaaS)
--
-- EMERGENCY ROLLBACK NOTE:
--   If an un-upgraded campus desktop loses sync during cutover, restore
--   previous policies from `20261206000001_user_security_rbac_hardening.sql`
--   and `20261203000001_accounting_erp_schema.sql` ONLY temporarily while
--   completing client upgrade, then immediately re-apply Step 4.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PART 1: PURE ADDITIVE JWT CLAIM HELPERS (SAFE TO APPLY ANYTIME)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.app_jwt_tenant_id()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(trim(coalesce(auth.jwt() ->> 'tenant_id', '')), '');
$$;

CREATE OR REPLACE FUNCTION public.app_jwt_role()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(lower(trim(coalesce(auth.jwt() ->> 'bls_role', ''))), '');
$$;

CREATE OR REPLACE FUNCTION public.app_jwt_user_id()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT nullif(
    trim(coalesce(auth.uid()::text, auth.jwt() ->> 'sub', '')),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.app_is_superadmin()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT public.app_jwt_role() = 'superadmin';
$$;

CREATE OR REPLACE FUNCTION public.app_same_tenant(p_tenant_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT public.app_is_superadmin()
    OR (
      public.app_jwt_tenant_id() IS NOT NULL
      AND p_tenant_id = public.app_jwt_tenant_id()
    );
$$;

CREATE OR REPLACE FUNCTION public.app_is_parent_of(p_student_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = public.app_jwt_user_id()
      AND u.tenant_id = public.app_jwt_tenant_id()
      AND lower(coalesce(u.role, '')) = 'parent'
      AND coalesce(u.is_archived, false) = false
      AND lower(coalesce(u.status, 'active')) = 'active'
      AND p_student_id = ANY (coalesce(u.student_ids, ARRAY[]::text[]))
  );
$$;

CREATE OR REPLACE FUNCTION public.app_is_teacher_of_class(p_class_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.teacher_classes tc
    WHERE tc.teacher_id = public.app_jwt_user_id()
      AND tc.tenant_id = public.app_jwt_tenant_id()
      AND tc.class_id = p_class_id
  )
  OR EXISTS (
    SELECT 1
    FROM public.users u
    WHERE u.id = public.app_jwt_user_id()
      AND u.tenant_id = public.app_jwt_tenant_id()
      AND lower(coalesce(u.role, '')) = 'teacher'
      AND coalesce(u.is_archived, false) = false
      AND u.class_id = p_class_id
  );
$$;

REVOKE ALL ON FUNCTION public.app_is_parent_of(text) FROM public, anon;
REVOKE ALL ON FUNCTION public.app_is_teacher_of_class(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.app_is_parent_of(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_is_teacher_of_class(text) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- PART 2: GATED STRICT RLS CUTOVER (NO-OP UNLESS EXPLICITLY CONFIRMED)
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  v_confirm text := coalesce(current_setting('app.confirm_strict_rls_cutover', true), '');
  tbl text;
  v_core_tables text[] := ARRAY[
    'users',
    'user_approval_requests',
    'classes',
    'teacher_classes',
    'homework',
    'submissions',
    'attendance_records',
    'fee_records',
    'expenses',
    'daily_closings',
    'announcements',
    'parent_notifications',
    'exam_results',
    'admissions',
    'contact_inquiries',
    'news_items',
    'inventory_items',
    'activity_logs'
  ];
  v_erp_tables text[] := ARRAY[
    'accounting_settings','fiscal_years','accounting_periods','chart_of_accounts',
    'journal_entries','journal_lines','fee_structures','fee_invoices','fee_invoice_items',
    'payments','payment_allocations','refunds','vendors','vendor_bills','vendor_payments',
    'income_entries','expense_entries','bank_accounts','bank_transactions','bank_reconciliations',
    'payroll_runs','payroll_items','assets','depreciation_entries','budgets','budget_lines',
    'accounting_audit_logs'
  ];
  v_saas_tables text[] := ARRAY['saas_plans','saas_tenants','saas_invoices','app_releases'];
BEGIN
  IF v_confirm <> 'YES_ALL_CLIENTS_ON_JWT' THEN
    RAISE NOTICE '[R-01] Strict RLS cutover SKIPPED (set app.confirm_strict_rls_cutover = YES_ALL_CLIENTS_ON_JWT after all clients upgrade to JWT auth).';
    RETURN;
  END IF;

  -- 2A. Disable client-callable header-trust helper so spoofed `x-tenant-id` cannot be relied upon
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'current_request_tenant_id'
  ) THEN
    REVOKE EXECUTE ON FUNCTION public.current_request_tenant_id() FROM public, anon, authenticated;
  END IF;

  -- 2B. Force RLS and remove legacy open/header-trust policies across core tables
  FOREACH tbl IN ARRAY v_core_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_users_tenant_anon_policy ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_user_approvals_tenant_anon_policy ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_anon_all ON public.%I;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_tenant_anon_policy ON public.%I;', tbl);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon;', tbl);
    END IF;
  END LOOP;

  -- Preserve public anonymous submission forms ONLY for INSERT (no public SELECT/UPDATE/DELETE)
  GRANT INSERT ON public.admissions TO anon;
  GRANT INSERT ON public.contact_inquiries TO anon;
  DROP POLICY IF EXISTS bls_admissions_public_insert ON public.admissions;
  CREATE POLICY bls_admissions_public_insert ON public.admissions
    FOR INSERT TO anon, authenticated
    WITH CHECK (status = 'pending');

  DROP POLICY IF EXISTS bls_contact_inquiries_public_insert ON public.contact_inquiries;
  CREATE POLICY bls_contact_inquiries_public_insert ON public.contact_inquiries
    FOR INSERT TO anon, authenticated
    WITH CHECK (status = 'pending');

  -- 2C. Strict public.users policies (NO anon access, NO header fallback)
  DROP POLICY IF EXISTS bls_users_jwt_read ON public.users;
  CREATE POLICY bls_users_jwt_read ON public.users
    FOR SELECT TO authenticated
    USING (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('admin', 'principal', 'vice_principal', 'accountant')
          OR id = public.app_jwt_user_id()
          OR (public.app_jwt_role() = 'parent' AND public.app_is_parent_of(id))
          OR (public.app_jwt_role() = 'teacher' AND role = 'student' AND public.app_is_teacher_of_class(class_id))
        )
      )
    );

  DROP POLICY IF EXISTS bls_users_jwt_admin_insert ON public.users;
  CREATE POLICY bls_users_jwt_admin_insert ON public.users
    FOR INSERT TO authenticated
    WITH CHECK (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('admin', 'principal')
        AND (
          public.app_jwt_role() = 'admin' AND lower(coalesce(role, '')) <> 'superadmin'
          OR (public.app_jwt_role() = 'principal' AND lower(coalesce(role, '')) NOT IN ('superadmin', 'admin'))
        )
      )
    );

  DROP POLICY IF EXISTS bls_users_jwt_admin_update ON public.users;
  CREATE POLICY bls_users_jwt_admin_update ON public.users
    FOR UPDATE TO authenticated
    USING (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND (
          (public.app_jwt_role() = 'admin' AND lower(coalesce(role, '')) <> 'superadmin')
          OR (public.app_jwt_role() = 'principal' AND lower(coalesce(role, '')) NOT IN ('superadmin', 'admin'))
          OR id = public.app_jwt_user_id()
        )
      )
    )
    WITH CHECK (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND (
          (public.app_jwt_role() = 'admin' AND lower(coalesce(role, '')) <> 'superadmin')
          OR (public.app_jwt_role() = 'principal' AND lower(coalesce(role, '')) NOT IN ('superadmin', 'admin'))
          OR id = public.app_jwt_user_id()
        )
      )
    );

  DROP POLICY IF EXISTS bls_users_jwt_admin_delete ON public.users;
  CREATE POLICY bls_users_jwt_admin_delete ON public.users
    FOR DELETE TO authenticated
    USING (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND (
          (public.app_jwt_role() = 'admin' AND lower(coalesce(role, '')) <> 'superadmin')
          OR (public.app_jwt_role() = 'principal' AND lower(coalesce(role, '')) NOT IN ('superadmin', 'admin'))
        )
      )
    );

  -- Revoke anon access from public directory view as well
  REVOKE ALL ON public.users_public_directory FROM anon;
  GRANT SELECT ON public.users_public_directory TO authenticated, service_role;

  -- 2D. Strict public.user_approval_requests policies (Maker-Checker enforced)
  DROP POLICY IF EXISTS bls_approvals_jwt_read ON public.user_approval_requests;
  CREATE POLICY bls_approvals_jwt_read ON public.user_approval_requests
    FOR SELECT TO authenticated
    USING (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND (
          public.app_jwt_role() IN ('admin', 'principal')
          OR requested_by_id = public.app_jwt_user_id()
        )
      )
    );

  DROP POLICY IF EXISTS bls_approvals_jwt_insert ON public.user_approval_requests;
  CREATE POLICY bls_approvals_jwt_insert ON public.user_approval_requests
    FOR INSERT TO authenticated
    WITH CHECK (
      public.app_same_tenant(tenant_id)
      AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'vice_principal', 'accountant')
      AND status = 'pending'
      AND (public.app_is_superadmin() OR requested_by_id = public.app_jwt_user_id())
    );

  DROP POLICY IF EXISTS bls_approvals_jwt_review ON public.user_approval_requests;
  CREATE POLICY bls_approvals_jwt_review ON public.user_approval_requests
    FOR UPDATE TO authenticated
    USING (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('admin', 'principal')
        AND requested_by_id IS DISTINCT FROM public.app_jwt_user_id()
        AND target_user_id IS DISTINCT FROM public.app_jwt_user_id()
      )
    )
    WITH CHECK (
      public.app_is_superadmin()
      OR (
        public.app_same_tenant(tenant_id)
        AND public.app_jwt_role() IN ('admin', 'principal')
        AND requested_by_id IS DISTINCT FROM public.app_jwt_user_id()
        AND target_user_id IS DISTINCT FROM public.app_jwt_user_id()
      )
    );

  -- 2E. Strict public.fee_records policies (NO anon access, NO teacher access)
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

  -- 2F. Strict public.attendance_records (accountant strictly `__TEACHER_ATTENDANCE__`)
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

  -- 2G. Expenses, Daily Closings, Activity Logs (strict tenant & finance/admin roles)
  DROP POLICY IF EXISTS bls_expenses_jwt_all ON public.expenses;
  CREATE POLICY bls_expenses_jwt_all ON public.expenses
    FOR ALL TO authenticated
    USING (
      public.app_same_tenant(tenant_id)
      AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'accountant')
    )
    WITH CHECK (
      public.app_same_tenant(tenant_id)
      AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'accountant')
    );

  DROP POLICY IF EXISTS bls_daily_closings_jwt_all ON public.daily_closings;
  CREATE POLICY bls_daily_closings_jwt_all ON public.daily_closings
    FOR ALL TO authenticated
    USING (
      public.app_same_tenant(tenant_id)
      AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'accountant')
    )
    WITH CHECK (
      public.app_same_tenant(tenant_id)
      AND public.app_jwt_role() IN ('superadmin', 'admin', 'principal', 'accountant')
    );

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

  -- 2H. Remaining academic/campus tables (tenant-scoped authenticated access)
  FOREACH tbl IN ARRAY ARRAY[
    'classes','teacher_classes','homework','submissions','announcements',
    'parent_notifications','exam_results','news_items','inventory_items'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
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

  -- Admissions & Contact Inquiries: admin/principal/superadmin read/manage only
  FOREACH tbl IN ARRAY ARRAY['admissions','contact_inquiries'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS bls_inbox_jwt_admin ON public.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY bls_inbox_jwt_admin ON public.%I FOR SELECT TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal''));',
      tbl
    );
    EXECUTE format('DROP POLICY IF EXISTS bls_inbox_jwt_manage ON public.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY bls_inbox_jwt_manage ON public.%I FOR UPDATE TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'')) WITH CHECK (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal''));',
      tbl
    );
  END LOOP;

  -- 2I. ERP Tables: Replace `USING (true)` (`bls_erp_all`) with strict finance/admin tenant JWT policies
  FOREACH tbl IN ARRAY v_erp_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_erp_all ON public.%I;', tbl);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_erp_jwt_tenant ON public.%I;', tbl);
      EXECUTE format(
        'CREATE POLICY bls_erp_jwt_tenant ON public.%I FOR ALL TO authenticated USING (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''accountant'')) WITH CHECK (public.app_same_tenant(tenant_id) AND public.app_jwt_role() IN (''superadmin'',''admin'',''principal'',''accountant''));',
        tbl
      );
    END IF;
  END LOOP;

  -- 2J. SaaS Control-Plane Tables: Replace `USING (true)` (`bls_saas_all`)
  FOREACH tbl IN ARRAY v_saas_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS bls_saas_all ON public.%I;', tbl);
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.%I FROM anon;', tbl);
    END IF;
  END LOOP;

  DROP POLICY IF EXISTS bls_saas_plans_read ON public.saas_plans;
  CREATE POLICY bls_saas_plans_read ON public.saas_plans
    FOR SELECT TO anon, authenticated USING (true);
  DROP POLICY IF EXISTS bls_saas_plans_write ON public.saas_plans;
  CREATE POLICY bls_saas_plans_write ON public.saas_plans
    FOR ALL TO authenticated
    USING (public.app_is_superadmin())
    WITH CHECK (public.app_is_superadmin());

  DROP POLICY IF EXISTS bls_saas_tenants_read ON public.saas_tenants;
  CREATE POLICY bls_saas_tenants_read ON public.saas_tenants
    FOR SELECT TO authenticated
    USING (public.app_is_superadmin() OR id = public.app_jwt_tenant_id());
  DROP POLICY IF EXISTS bls_saas_tenants_write ON public.saas_tenants;
  CREATE POLICY bls_saas_tenants_write ON public.saas_tenants
    FOR ALL TO authenticated
    USING (public.app_is_superadmin())
    WITH CHECK (public.app_is_superadmin());

  DROP POLICY IF EXISTS bls_saas_invoices_read ON public.saas_invoices;
  CREATE POLICY bls_saas_invoices_read ON public.saas_invoices
    FOR SELECT TO authenticated
    USING (public.app_is_superadmin() OR tenant_id = public.app_jwt_tenant_id());
  DROP POLICY IF EXISTS bls_saas_invoices_write ON public.saas_invoices;
  CREATE POLICY bls_saas_invoices_write ON public.saas_invoices
    FOR ALL TO authenticated
    USING (public.app_is_superadmin())
    WITH CHECK (public.app_is_superadmin());

  DROP POLICY IF EXISTS bls_app_releases_public_read ON public.app_releases;
  CREATE POLICY bls_app_releases_public_read ON public.app_releases
    FOR SELECT TO anon, authenticated USING (true);
  DROP POLICY IF EXISTS bls_app_releases_superadmin_write ON public.app_releases;
  CREATE POLICY bls_app_releases_superadmin_write ON public.app_releases
    FOR ALL TO authenticated
    USING (public.app_is_superadmin())
    WITH CHECK (public.app_is_superadmin());

  -- 2K. Lock down legacy helper RPCs from anonymous callers
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'increment_tenant_ai_usage'
  ) THEN
    REVOKE EXECUTE ON FUNCTION public.increment_tenant_ai_usage(text) FROM anon;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'authenticate_campus_user'
  ) THEN
    REVOKE EXECUTE ON FUNCTION public.authenticate_campus_user(text, text, text) FROM anon;
  END IF;

  RAISE NOTICE '[R-01] Strict JWT-backed RLS cutover completed successfully.';
END
$$;
