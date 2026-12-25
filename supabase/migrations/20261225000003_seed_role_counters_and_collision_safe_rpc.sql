-- Migration: 20261225000003_seed_role_counters_and_collision_safe_rpc.sql
-- Purpose:
--   1. Seed public.campus_id_counters for all campus role school_id prefixes
--      (monotonic GREATEST against existing non-deleted public.users rows).
--   2. Upgrade public.next_campus_identifier() so it atomically skips any
--      already-assigned school_id or reg_no (case-insensitive) within the tenant.
--   Zero rows deleted or modified in public.users.

INSERT INTO public.campus_id_counters (tenant_id, kind, last_seq, updated_at)
SELECT
  t.tenant_id,
  r.kind,
  COALESCE(
    (
      SELECT max(
        CASE
          WHEN u.school_id ~ ('^' || r.prefix || '-?[0-9]+$')
          THEN (regexp_match(u.school_id, '([0-9]+)$'))[1]::integer
          ELSE 0
        END
      )
      FROM public.users u
      WHERE u.tenant_id = t.tenant_id
        AND u.deleted_at IS NULL
        AND u.school_id IS NOT NULL
    ),
    0
  ),
  NOW()
FROM (
  SELECT DISTINCT id AS tenant_id FROM public.saas_tenants
  UNION
  SELECT DISTINCT tenant_id FROM public.users WHERE tenant_id IS NOT NULL
) t
CROSS JOIN (
  VALUES
    ('school_id_student', 'STU'),
    ('school_id_parent', 'PAR'),
    ('school_id_teacher', 'TCH'),
    ('school_id_accountant', 'ACC'),
    ('school_id_principal', 'PRN'),
    ('school_id_vice_principal', 'VPR')
) AS r(kind, prefix)
ON CONFLICT (tenant_id, kind)
DO UPDATE SET
  last_seq = GREATEST(public.campus_id_counters.last_seq, EXCLUDED.last_seq),
  updated_at = NOW();

-- Ensure student_reg counter is at least the highest canonical sequence in public.users
INSERT INTO public.campus_id_counters (tenant_id, kind, last_seq, updated_at)
SELECT
  t.tenant_id,
  'student_reg',
  COALESCE(
    (
      SELECT max(
        CASE
          WHEN u.reg_no ~ '^BLS-[0-9]{2}-[0-9]+$'
          THEN (regexp_match(u.reg_no, '([0-9]+)$'))[1]::integer
          WHEN u.reg_no ~ '^BLS-[A-Za-z0-9]+-[0-9]+$'
          THEN (regexp_match(u.reg_no, '([0-9]+)$'))[1]::integer
          ELSE 0
        END
      )
      FROM public.users u
      WHERE u.tenant_id = t.tenant_id
        AND u.deleted_at IS NULL
        AND u.reg_no IS NOT NULL
    ),
    0
  ),
  NOW()
FROM (
  SELECT DISTINCT id AS tenant_id FROM public.saas_tenants
  UNION
  SELECT DISTINCT tenant_id FROM public.users WHERE tenant_id IS NOT NULL
) t
ON CONFLICT (tenant_id, kind)
DO UPDATE SET
  last_seq = GREATEST(public.campus_id_counters.last_seq, EXCLUDED.last_seq),
  updated_at = NOW();

CREATE OR REPLACE FUNCTION public.next_campus_identifier(
  p_tenant_id text,
  p_kind text,
  p_prefix text,
  p_pad integer DEFAULT 4
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_tenant text := btrim(COALESCE(p_tenant_id, ''));
  v_kind text := btrim(COALESCE(p_kind, ''));
  v_prefix text := COALESCE(btrim(p_prefix), '');
  v_safe_pad integer := GREATEST(2, LEAST(COALESCE(p_pad, 4), 8));
  v_seq integer;
  v_candidate text;
  v_attempts integer := 0;
BEGIN
  IF v_tenant = '' THEN
    RAISE EXCEPTION 'tenant_id is required';
  END IF;
  IF v_kind = '' THEN
    RAISE EXCEPTION 'kind is required';
  END IF;

  -- Serialize allocations per (tenant_id, kind) via row lock and skip any ID already in use.
  LOOP
    v_attempts := v_attempts + 1;
    IF v_attempts > 10000 THEN
      RAISE EXCEPTION 'Unable to allocate unique identifier for % / % after 10000 attempts', v_tenant, v_kind;
    END IF;

    INSERT INTO public.campus_id_counters (tenant_id, kind, last_seq, updated_at)
    VALUES (v_tenant, v_kind, 1, NOW())
    ON CONFLICT (tenant_id, kind)
    DO UPDATE SET
      last_seq = public.campus_id_counters.last_seq + 1,
      updated_at = NOW()
    RETURNING last_seq INTO v_seq;

    v_candidate := v_prefix || lpad(v_seq::text, v_safe_pad, '0');

    EXIT WHEN NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.tenant_id = v_tenant
        AND u.deleted_at IS NULL
        AND (
          upper(COALESCE(u.reg_no, '')) = upper(v_candidate)
          OR upper(COALESCE(u.school_id, '')) = upper(v_candidate)
        )
    );
  END LOOP;

  RETURN v_candidate;
END;
$function$;
