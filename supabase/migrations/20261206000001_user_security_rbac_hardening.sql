-- Phase 3: Enterprise RBAC, Salted Credential Hashing, Session Revocation & Supabase Hardening
-- Target Project: fudwnaokrqdjjuaiarjb
-- Idempotent, safe, additive, and backwards-compatible with desktop/Android/Web anon-key sync.

-- 1. Safe helper for tenant-header-aware, anon-compatible RLS
CREATE OR REPLACE FUNCTION public.current_request_tenant_id()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_headers_raw text;
  v_headers jsonb;
  v_tenant text;
BEGIN
  v_headers_raw := nullif(current_setting('request.headers', true), '');
  IF v_headers_raw IS NULL THEN
    RETURN NULL;
  END IF;
  v_headers := v_headers_raw::jsonb;
  v_tenant := nullif(trim(coalesce(v_headers ->> 'x-tenant-id', '')), '');
  RETURN v_tenant;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- Ensure updated_at trigger helper exists
CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 2. Add Phase 1 & Phase 3 security/RBAC columns to public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS household_id text DEFAULT '',
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS password_hash text DEFAULT '',
  ADD COLUMN IF NOT EXISTS pin_hash text DEFAULT '',
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS session_revoked_before bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_login_device text DEFAULT '';

-- 3. Partial & lookup indexes on public.users
CREATE INDEX IF NOT EXISTS idx_users_tenant_id
  ON public.users (tenant_id);

CREATE INDEX IF NOT EXISTS idx_users_is_archived
  ON public.users (tenant_id, is_archived);

CREATE INDEX IF NOT EXISTS idx_users_active_directory
  ON public.users (tenant_id, role, status)
  WHERE is_archived = false;

CREATE INDEX IF NOT EXISTS idx_users_household_id
  ON public.users (household_id)
  WHERE household_id IS NOT NULL AND household_id <> '';

-- 4. Maker-Checker Approval Requests Table
CREATE TABLE IF NOT EXISTS public.user_approval_requests (
  id text PRIMARY KEY,
  action_type text NOT NULL,
  target_user_id text NOT NULL,
  target_user_name text NOT NULL DEFAULT '',
  requested_by text NOT NULL DEFAULT '',
  requested_by_id text DEFAULT '',
  requested_by_role text NOT NULL DEFAULT '',
  requested_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reason text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by text DEFAULT '',
  reviewed_at timestamptz,
  review_note text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_approval_requests_tenant_status
  ON public.user_approval_requests (tenant_id, status, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_approval_requests_target_user
  ON public.user_approval_requests (target_user_id);

DROP TRIGGER IF EXISTS trg_set_updated_at_user_approval_requests ON public.user_approval_requests;
CREATE TRIGGER trg_set_updated_at_user_approval_requests
  BEFORE UPDATE ON public.user_approval_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at_timestamp();

-- 5. Credential-safe directory view (excludes password, password_hash, pin, pin_hash, parent_access_password)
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
    - 'passwordHash'
    - 'pin'
    - 'pinHash'
    - 'parentAccessPassword'
  ) AS data,
  created_at,
  updated_at
FROM public.users;

GRANT SELECT ON public.users_public_directory TO anon, authenticated, service_role;

-- 6. DB-level protection preventing deletion of Root Admin / SuperAdmin accounts
CREATE OR REPLACE FUNCTION public.protect_root_admin_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.id IN ('user-root-admin', 'user-superadmin')
     OR upper(coalesce(OLD.school_id, '')) IN ('ADM001', 'SUP001') THEN
    RAISE EXCEPTION 'Protected root account (% / %) cannot be deleted.', OLD.id, coalesce(OLD.school_id, '');
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_root_admin_delete ON public.users;
CREATE TRIGGER trg_protect_root_admin_delete
  BEFORE DELETE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_root_admin_delete();

-- 7. Tenant-header-aware, anon-safe RLS on public.users & public.user_approval_requests
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bls_users_tenant_anon_policy ON public.users;
CREATE POLICY bls_users_tenant_anon_policy
  ON public.users
  FOR ALL
  USING (
    public.current_request_tenant_id() IS NULL
    OR public.current_request_tenant_id() = 'platform-superadmin'
    OR tenant_id = public.current_request_tenant_id()
  )
  WITH CHECK (
    public.current_request_tenant_id() IS NULL
    OR public.current_request_tenant_id() = 'platform-superadmin'
    OR tenant_id = public.current_request_tenant_id()
  );

ALTER TABLE public.user_approval_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bls_user_approvals_tenant_anon_policy ON public.user_approval_requests;
CREATE POLICY bls_user_approvals_tenant_anon_policy
  ON public.user_approval_requests
  FOR ALL
  USING (
    public.current_request_tenant_id() IS NULL
    OR public.current_request_tenant_id() = 'platform-superadmin'
    OR tenant_id = public.current_request_tenant_id()
  )
  WITH CHECK (
    public.current_request_tenant_id() IS NULL
    OR public.current_request_tenant_id() = 'platform-superadmin'
    OR tenant_id = public.current_request_tenant_id()
  );

ALTER TABLE public.user_approval_requests REPLICA IDENTITY FULL;

GRANT ALL ON public.user_approval_requests TO anon, authenticated, service_role;
