-- Phase 2A Security & Relational Integrity Hardening Migration
-- Safe, additive, and backwards-compatible with existing BLS SaaS client sync.

-- 1. Close DELETE bypass on permanently locked attendance records
CREATE OR REPLACE FUNCTION public.prevent_locked_attendance_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.is_locked IS TRUE THEN
    RAISE EXCEPTION 'Attendance record % is permanently locked and cannot be deleted.', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

DO $$
BEGIN
  CREATE TRIGGER trg_prevent_locked_attendance_delete
  BEFORE DELETE ON public.attendance_records
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_locked_attendance_delete();
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- 2. Make activity_logs append-only (tamper-evident audit trail)
CREATE OR REPLACE FUNCTION public.prevent_activity_log_tamper()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Audit log record % is immutable and cannot be modified or deleted.', OLD.id;
END;
$$;

DO $$
BEGIN
  CREATE TRIGGER trg_prevent_activity_log_tamper
  BEFORE UPDATE OR DELETE ON public.activity_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_activity_log_tamper();
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- 3. Automatic updated_at maintenance trigger across core tables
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

DO $$
DECLARE
  tbl text;
  ts_tables text[] := ARRAY[
    'users','classes','teacher_classes','homework','submissions',
    'attendance_records','fee_records','expenses','daily_closings',
    'announcements','parent_notifications','exam_results','admissions',
    'contact_inquiries','news_items','inventory_items',
    'saas_plans','saas_tenants','saas_invoices','app_releases'
  ];
BEGIN
  FOREACH tbl IN ARRAY ts_tables LOOP
    BEGIN
      EXECUTE format(
        'CREATE TRIGGER trg_set_updated_at_%I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_timestamp();',
        tbl, tbl
      );
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;

-- 4. Financial non-negative CHECK constraints (NOT VALID -> VALIDATE safe)
DO $$
BEGIN
  ALTER TABLE public.fee_records
    ADD CONSTRAINT chk_fee_records_non_negative
    CHECK (total_fee >= 0 AND paid >= 0 AND balance >= 0) NOT VALID;
  ALTER TABLE public.fee_records VALIDATE CONSTRAINT chk_fee_records_non_negative;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.expenses
    ADD CONSTRAINT chk_expenses_amount_non_negative
    CHECK (amount >= 0) NOT VALID;
  ALTER TABLE public.expenses VALIDATE CONSTRAINT chk_expenses_amount_non_negative;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

-- 5. Enable REPLICA IDENTITY FULL on domain tables so Realtime DELETE payloads preserve tenant_id
DO $$
DECLARE
  tbl text;
  rt_tables text[] := ARRAY[
    'users','classes','teacher_classes','homework','submissions',
    'attendance_records','fee_records','expenses','daily_closings',
    'announcements','parent_notifications','exam_results','admissions',
    'contact_inquiries','news_items','inventory_items','activity_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY rt_tables LOOP
    EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', tbl);
  END LOOP;
END $$;

-- 6. Server-side sanitized authentication helper RPC (omits password/pin/parent_access_password in response)
CREATE OR REPLACE FUNCTION public.authenticate_campus_user(
  p_tenant_id text,
  p_identifier text,
  p_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_id text := upper(trim(coalesce(p_identifier, '')));
  v_clean_secret text := trim(coalesce(p_secret, ''));
  v_user record;
  v_tenant_status text;
BEGIN
  IF v_clean_id = '' OR v_clean_secret = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_credentials');
  END IF;

  IF p_tenant_id IS NOT NULL AND p_tenant_id <> 'platform-superadmin' THEN
    SELECT status INTO v_tenant_status FROM public.saas_tenants WHERE id = p_tenant_id;
    IF v_tenant_status IN ('suspended', 'archived') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'tenant_' || v_tenant_status);
    END IF;
  END IF;

  SELECT id, school_id, reg_no, name, email, role, phone, whatsapp_phone, class_id, student_ids, status, tenant_id, data
  INTO v_user
  FROM public.users
  WHERE (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
    AND (
      upper(coalesce(school_id, '')) = v_clean_id
      OR upper(coalesce(reg_no, '')) = v_clean_id
      OR upper(coalesce(email, '')) = v_clean_id
    )
    AND (
      coalesce(password, '') = v_clean_secret
      OR (coalesce(pin, '') <> '' AND pin = v_clean_secret)
      OR (coalesce(parent_access_password, '') <> '' AND parent_access_password = v_clean_secret)
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_credentials');
  END IF;

  IF v_user.status = 'inactive' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'account_inactive');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'user', (coalesce(v_user.data, '{}'::jsonb) - 'password' - 'pin' - 'parentAccessPassword') || jsonb_build_object(
      'id', v_user.id,
      'schoolId', v_user.school_id,
      'regNo', v_user.reg_no,
      'name', v_user.name,
      'email', v_user.email,
      'role', v_user.role,
      'phone', v_user.phone,
      'whatsappPhone', v_user.whatsapp_phone,
      'classId', v_user.class_id,
      'studentIds', v_user.student_ids,
      'status', v_user.status,
      'tenantId', v_user.tenant_id
    )
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.authenticate_campus_user(text, text, text) TO anon, authenticated, service_role;
