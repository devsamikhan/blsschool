-- ============================================================================
-- BLS School LMS — Identity, Atomic Unique IDs, Lifecycle Columns & Tombstones
-- Migration: 20261225000002_identity_lifecycle_and_atomic_ids.sql
-- Safe, additive, zero data loss (257 live users preserved).
-- ============================================================================

-- 1. Top-level lifecycle & tombstone columns on public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS session_revoked_before bigint,
  ADD COLUMN IF NOT EXISTS lifecycle_version bigint NOT NULL DEFAULT 1;

-- Backfill from existing data JSONB without losing any info
UPDATE public.users
SET
  is_archived = COALESCE((data->>'isArchived')::boolean, is_archived, false),
  archived_at = CASE
    WHEN archived_at IS NOT NULL THEN archived_at
    WHEN NULLIF(data->>'archivedAt', '') IS NOT NULL THEN (data->>'archivedAt')::timestamptz
    ELSE NULL
  END,
  deleted_at = CASE
    WHEN deleted_at IS NOT NULL THEN deleted_at
    WHEN NULLIF(data->>'deletedAt', '') IS NOT NULL THEN (data->>'deletedAt')::timestamptz
    ELSE NULL
  END,
  session_revoked_before = CASE
    WHEN NULLIF(data->>'sessionRevokedBefore', '') IS NOT NULL
      AND (data->>'sessionRevokedBefore') ~ '^\d+$'
    THEN GREATEST(COALESCE(session_revoked_before, 0), (data->>'sessionRevokedBefore')::bigint)
    ELSE session_revoked_before
  END;

-- 2. Trigger: keep top-level lifecycle columns & data JSONB in sync + block resurrection
CREATE OR REPLACE FUNCTION public.sync_user_lifecycle_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_json_archived boolean;
  v_json_revoked bigint;
  v_json_archived_at timestamptz;
  v_json_deleted_at timestamptz;
BEGIN
  -- Prevent stale client upserts from resurrecting a tombstoned user
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL THEN
    IF NEW.deleted_at IS NULL AND COALESCE((NEW.data->>'forceRestoreFromTombstone')::boolean, false) = false THEN
      RAISE EXCEPTION 'USER_TOMBSTONED: User % was deleted and cannot be overwritten by a stale update.', OLD.id
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Sync JSONB -> top-level columns (preferring explicit non-null JSON values when changed)
  IF NEW.data IS NOT NULL THEN
    IF NEW.data ? 'isArchived' THEN
      v_json_archived := COALESCE((NEW.data->>'isArchived')::boolean, false);
      NEW.is_archived := v_json_archived;
    END IF;

    IF NEW.data ? 'archivedAt' AND NULLIF(NEW.data->>'archivedAt', '') IS NOT NULL THEN
      BEGIN
        v_json_archived_at := (NEW.data->>'archivedAt')::timestamptz;
        NEW.archived_at := v_json_archived_at;
      EXCEPTION WHEN others THEN
        -- ignore malformed timestamp
      END;
    ELSIF NEW.is_archived = false AND NEW.data ? 'isArchived' THEN
      NEW.archived_at := NULL;
    END IF;

    IF NEW.data ? 'deletedAt' AND NULLIF(NEW.data->>'deletedAt', '') IS NOT NULL THEN
      BEGIN
        v_json_deleted_at := (NEW.data->>'deletedAt')::timestamptz;
        NEW.deleted_at := v_json_deleted_at;
      EXCEPTION WHEN others THEN
        -- ignore malformed timestamp
      END;
    END IF;

    IF NEW.data ? 'sessionRevokedBefore' AND (NEW.data->>'sessionRevokedBefore') ~ '^\d+$' THEN
      v_json_revoked := (NEW.data->>'sessionRevokedBefore')::bigint;
      NEW.session_revoked_before := GREATEST(COALESCE(NEW.session_revoked_before, 0), v_json_revoked);
    END IF;
  END IF;

  -- Mirror top-level columns back into data JSONB for older clients
  NEW.data := COALESCE(NEW.data, '{}'::jsonb)
    || jsonb_build_object(
         'isArchived', NEW.is_archived,
         'lifecycleVersion', CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.lifecycle_version, 1) + 1 ELSE 1 END
       );

  IF NEW.session_revoked_before IS NOT NULL THEN
    NEW.data := NEW.data || jsonb_build_object('sessionRevokedBefore', NEW.session_revoked_before);
  END IF;

  IF NEW.deleted_at IS NOT NULL THEN
    NEW.data := NEW.data || jsonb_build_object('deletedAt', NEW.deleted_at);
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.lifecycle_version := COALESCE(OLD.lifecycle_version, 1) + 1;
  ELSE
    NEW.lifecycle_version := GREATEST(COALESCE(NEW.lifecycle_version, 1), 1);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_user_lifecycle_columns ON public.users;
CREATE TRIGGER trg_sync_user_lifecycle_columns
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_user_lifecycle_columns();

-- 3. Case-insensitive partial UNIQUE indexes per tenant (zero duplicate IDs forever!)
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_tenant_school_id
  ON public.users (tenant_id, upper(school_id))
  WHERE deleted_at IS NULL AND school_id IS NOT NULL AND btrim(school_id) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_tenant_reg_no
  ON public.users (tenant_id, upper(reg_no))
  WHERE deleted_at IS NULL AND reg_no IS NOT NULL AND btrim(reg_no) <> '';

-- 4. Atomic multi-device ID counter table + RPC
CREATE TABLE IF NOT EXISTS public.campus_id_counters (
  tenant_id text NOT NULL,
  kind text NOT NULL,
  last_seq integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, kind)
);

ALTER TABLE public.campus_id_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campus_id_counters FROM PUBLIC, anon;

-- Seed student_reg counters strictly above current max canonical sequence per tenant
INSERT INTO public.campus_id_counters (tenant_id, kind, last_seq)
SELECT
  tenant_id,
  'student_reg',
  GREATEST(
    COALESCE(MAX(CASE WHEN reg_no ~ '^BLS-\d{2}-(\d{4,})$' THEN substring(reg_no FROM '^BLS-\d{2}-(\d{4,})$')::int ELSE 0 END), 0),
    COUNT(*) FILTER (WHERE role = 'student')
  )
FROM public.users
GROUP BY tenant_id
ON CONFLICT (tenant_id, kind)
DO UPDATE SET last_seq = GREATEST(public.campus_id_counters.last_seq, EXCLUDED.last_seq),
              updated_at = NOW();

-- Atomic identifier generator RPC
CREATE OR REPLACE FUNCTION public.next_campus_identifier(
  p_tenant_id text,
  p_kind text,
  p_prefix text,
  p_pad integer DEFAULT 4
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq integer;
  v_safe_pad integer := GREATEST(2, LEAST(COALESCE(p_pad, 4), 8));
BEGIN
  IF p_tenant_id IS NULL OR btrim(p_tenant_id) = '' THEN
    RAISE EXCEPTION 'tenant_id is required';
  END IF;
  IF p_kind IS NULL OR btrim(p_kind) = '' THEN
    RAISE EXCEPTION 'kind is required';
  END IF;

  INSERT INTO public.campus_id_counters (tenant_id, kind, last_seq, updated_at)
  VALUES (btrim(p_tenant_id), btrim(p_kind), 1, NOW())
  ON CONFLICT (tenant_id, kind)
  DO UPDATE SET
    last_seq = public.campus_id_counters.last_seq + 1,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  RETURN COALESCE(btrim(p_prefix), '') || lpad(v_seq::text, v_safe_pad, '0');
END;
$$;

GRANT EXECUTE ON FUNCTION public.next_campus_identifier(text, text, text, integer) TO authenticated, service_role;

-- 5. Remote device session tracking table
CREATE TABLE IF NOT EXISTS public.user_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  device_label text,
  platform text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  last_seen_at timestamptz NOT NULL DEFAULT NOW(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_tenant_user
  ON public.user_sessions (tenant_id, user_id, revoked_at);

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_sessions FROM PUBLIC, anon;

-- 6. Zero-history safe hard delete RPC (blocks permanent delete whenever history exists!)
CREATE OR REPLACE FUNCTION public.hard_delete_zero_history_user(
  p_tenant_id text,
  p_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user record;
  v_count bigint;
  v_reasons text[] := ARRAY[]::text[];
BEGIN
  SELECT id, role, tenant_id, school_id INTO v_user
  FROM public.users
  WHERE id = p_user_id AND tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'User not found');
  END IF;

  IF v_user.role IN ('admin', 'superadmin') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'Root Admin and SuperAdmin cannot be deleted');
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.fee_records WHERE tenant_id = p_tenant_id AND student_id = p_user_id;
  IF v_count > 0 THEN v_reasons := array_append(v_reasons, v_count || ' fee record(s)'); END IF;

  SELECT COUNT(*) INTO v_count FROM public.payments WHERE tenant_id = p_tenant_id AND student_id = p_user_id;
  IF v_count > 0 THEN v_reasons := array_append(v_reasons, v_count || ' payment(s)'); END IF;

  SELECT COUNT(*) INTO v_count FROM public.exam_results WHERE tenant_id = p_tenant_id AND student_id = p_user_id;
  IF v_count > 0 THEN v_reasons := array_append(v_reasons, v_count || ' exam result(s)'); END IF;

  SELECT COUNT(*) INTO v_count FROM public.submissions WHERE tenant_id = p_tenant_id AND student_id = p_user_id;
  IF v_count > 0 THEN v_reasons := array_append(v_reasons, v_count || ' submission(s)'); END IF;

  SELECT COUNT(*) INTO v_count FROM public.parent_notifications WHERE tenant_id = p_tenant_id AND student_id = p_user_id;
  IF v_count > 0 THEN v_reasons := array_append(v_reasons, v_count || ' notification(s)'); END IF;

  IF array_length(v_reasons, 1) > 0 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'Cannot permanently delete: linked to ' || array_to_string(v_reasons, ', ') || '. Archive instead.'
    );
  END IF;

  DELETE FROM public.teacher_classes WHERE tenant_id = p_tenant_id AND teacher_id = p_user_id;
  DELETE FROM public.users WHERE tenant_id = p_tenant_id AND id = p_user_id;

  RETURN jsonb_build_object('allowed', true, 'deletedId', p_user_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.hard_delete_zero_history_user(text, text) TO service_role;
