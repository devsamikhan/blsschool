-- =============================================================================
-- Phase D: Pure Additive Zero-DROP Security Blueprint (RLS + Rate Limit + Guards)
-- Target Project: fudwnaokrqdjjuaiarjb
-- SAFETY: ZERO DROP, ZERO DELETE, ZERO TRUNCATE — 100% existing data preserved!
--
-- IMPORTANT ROLLOUT ORDER (ZERO DOWNTIME / ZERO LOCKOUT):
--   1. Set Edge Function Secrets in Supabase Dashboard:
--        BLS_JWT_SECRET            (>= 32 random chars; match Supabase JWT secret
--                                   if enforcing strict PostgREST auth.jwt() RLS)
--        BLS_ED25519_PRIVATE_KEY_HEX (64-hex Ed25519 private seed)
--   2. Deploy Edge Functions: `bls-auth` and `bls-activation`
--   3. Apply Part 1 below (pure additive helpers + rate-limit table + trigger).
--   4. Release client v2.2.3+ with VITE_ENABLE_SERVER_AUTH=true and verify all
--      school desktops & Android phones have upgraded and obtain server JWTs.
--   5. ONLY THEN review and execute Part 2 (commented Stage 2 strict RLS lockdown).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PART 1: PURE ADDITIVE, SAFE TO APPLY ANYTIME (ZERO BREAKING CHANGE)
-- -----------------------------------------------------------------------------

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

-- Persistent server-side rate-limiting table for bls-auth Edge Function
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  rate_key text PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 0,
  window_reset_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent accidental or malicious cross-tenant reassignment on UPDATE/UPSERT
CREATE OR REPLACE FUNCTION public.prevent_tenant_id_reassignment()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.tenant_id IS NOT NULL
     AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'Cross-tenant reassignment is prohibited (table=%, id=%).', TG_TABLE_NAME, OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

-- Idempotent non-destructive trigger creation helper (no DROP required)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users',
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
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = t
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgname = 'trg_immutable_tenant_id_' || t
    ) THEN
      EXECUTE format(
        'CREATE TRIGGER trg_immutable_tenant_id_%I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_id_reassignment();',
        t, t
      );
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- PART 2: STAGE 2 STRICT LOCKDOWN (UNCOMMENT ONLY AFTER ALL DEVICES UPGRADE!)
-- Do NOT execute Part 2 until every active Windows/Android client sends a
-- valid `Authorization: Bearer <bls-auth JWT>` header.
-- -----------------------------------------------------------------------------
/*
-- Enable strict JWT-backed RLS on core tenant tables (example pattern):
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE POLICY bls_users_jwt_read ON public.users
  FOR SELECT TO authenticated
  USING (
    public.app_jwt_role() = 'superadmin'
    OR tenant_id = public.app_jwt_tenant_id()
  );

CREATE POLICY bls_users_jwt_admin_write ON public.users
  FOR ALL TO authenticated
  USING (
    public.app_jwt_role() IN ('superadmin', 'admin', 'principal')
    AND (public.app_jwt_role() = 'superadmin' OR tenant_id = public.app_jwt_tenant_id())
  )
  WITH CHECK (
    public.app_jwt_role() IN ('superadmin', 'admin', 'principal')
    AND (public.app_jwt_role() = 'superadmin' OR tenant_id = public.app_jwt_tenant_id())
  );

-- Lock down app_releases writes strictly to service_role / superadmin JWT:
CREATE POLICY bls_app_releases_public_read ON public.app_releases
  FOR SELECT TO anon, authenticated
  USING (true);

REVOKE INSERT, UPDATE, DELETE ON public.app_releases FROM anon;
REVOKE EXECUTE ON FUNCTION public.increment_tenant_ai_usage(text) FROM anon;
*/
