-- Multi-Tenant SaaS Control Plane, SuperAdmin Governance & Cross-Platform Release Manifest
-- Canonical default tenant: 'bls-esakhel-main' (school_code: 'BLS-ESAKHEL-01')

-- 1. SaaS Subscription Plans
CREATE TABLE IF NOT EXISTS public.saas_plans (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text DEFAULT '',
  monthly_price_pkr numeric NOT NULL DEFAULT 0,
  annual_price_pkr numeric NOT NULL DEFAULT 0,
  max_students integer NOT NULL DEFAULT 500,
  max_teachers integer NOT NULL DEFAULT 50,
  max_lan_peers integer NOT NULL DEFAULT 25,
  ai_monthly_call_quota integer NOT NULL DEFAULT 200,
  default_modules jsonb NOT NULL DEFAULT '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":true,"ai_agents":true,"pro_print":true}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.saas_plans (id, name, description, monthly_price_pkr, annual_price_pkr, max_students, max_teachers, max_lan_peers, ai_monthly_call_quota, default_modules, is_active)
VALUES
  (
    'campus_offline',
    'Campus Offline Core',
    'Local-first offline & LAN mesh plan for single-campus schools (up to 500 students).',
    0,
    0,
    500,
    40,
    25,
    200,
    '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":false,"ai_agents":true,"pro_print":true}'::jsonb,
    true
  ),
  (
    'finance_pro',
    'Finance & Print Pro',
    'Cloud-synced campus plan with bulk 3-part challan printing, accounting & multi-device sync.',
    4500,
    45000,
    2500,
    180,
    100,
    5000,
    '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":true,"ai_agents":true,"pro_print":true}'::jsonb,
    true
  ),
  (
    'ai_enterprise',
    'AI-Governed Enterprise SaaS',
    'Full multi-campus cloud orchestration, 32 AI governance agents, OTA releases & unlimited priority support.',
    9500,
    95000,
    15000,
    1000,
    500,
    50000,
    '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":true,"ai_agents":true,"pro_print":true}'::jsonb,
    true
  )
ON CONFLICT (id) DO NOTHING;

-- 2. SaaS Tenants (Schools / Campuses)
CREATE TABLE IF NOT EXISTS public.saas_tenants (
  id text PRIMARY KEY,
  school_code text UNIQUE NOT NULL,
  school_name text NOT NULL,
  address text DEFAULT '',
  phone text DEFAULT '',
  email text DEFAULT '',
  logo_url text DEFAULT '',
  academic_year text NOT NULL DEFAULT '2026-2027',
  plan_id text NOT NULL REFERENCES public.saas_plans(id) DEFAULT 'ai_enterprise',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trial', 'grace_period', 'suspended', 'archived')),
  trial_ends_at timestamptz,
  grace_ends_at timestamptz,
  subscription_expires_at timestamptz,
  quota_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled_modules jsonb NOT NULL DEFAULT '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":true,"ai_agents":true,"pro_print":true}'::jsonb,
  ai_calls_this_month integer NOT NULL DEFAULT 0,
  ai_quota_reset_month text NOT NULL DEFAULT to_char(now(), 'YYYY-MM'),
  cloud_sync_mode text NOT NULL DEFAULT 'saas_postgres_gateway',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_saas_tenants_status ON public.saas_tenants (status);
CREATE INDEX IF NOT EXISTS idx_saas_tenants_code ON public.saas_tenants (lower(school_code));

INSERT INTO public.saas_tenants (
  id, school_code, school_name, address, phone, email, academic_year, plan_id, status, cloud_sync_mode, enabled_modules
)
VALUES (
  'bls-esakhel-main',
  'BLS-ESAKHEL-01',
  'BLS School System (Esakhel Campus)',
  'Esakhel, District Mianwali',
  '+92 300 0000000',
  'admin@blsschool.edu.pk',
  '2026-2027',
  'ai_enterprise',
  'active',
  'saas_postgres_gateway',
  '{"fees":true,"diaries":true,"attendance":true,"inventory":true,"p2p_mesh":true,"cloud_sync":true,"ai_agents":true,"pro_print":true}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

-- 3. SaaS Invoices / Subscription Billing Ledger
CREATE TABLE IF NOT EXISTS public.saas_invoices (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.saas_tenants(id) ON DELETE CASCADE,
  plan_id text NOT NULL REFERENCES public.saas_plans(id),
  billing_period text NOT NULL DEFAULT '',
  amount_pkr numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'overdue', 'waived')),
  due_date text NOT NULL DEFAULT '',
  paid_at timestamptz,
  payment_method text DEFAULT '',
  reference_no text DEFAULT '',
  notes text DEFAULT '',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_saas_invoices_tenant_status ON public.saas_invoices (tenant_id, status);

-- 4. Cross-Platform App Releases (Windows EXE / Android APK / PWA OTA Manifest)
CREATE TABLE IF NOT EXISTS public.app_releases (
  id text PRIMARY KEY,
  platform text NOT NULL DEFAULT 'windows' CHECK (platform IN ('windows', 'android', 'pwa', 'all')),
  channel text NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable', 'beta')),
  version text NOT NULL DEFAULT '2.1.0',
  build_number integer NOT NULL DEFAULT 20100,
  min_supported_version text NOT NULL DEFAULT '1.0.0',
  is_mandatory boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  download_url text NOT NULL DEFAULT '',
  updater_manifest_url text DEFAULT '',
  updater_signature text DEFAULT '',
  sha256 text DEFAULT '',
  file_size_bytes bigint NOT NULL DEFAULT 0,
  release_notes text DEFAULT '',
  published_by text DEFAULT 'SUP001',
  published_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_app_releases_platform_channel ON public.app_releases (platform, channel, is_active, build_number DESC);

INSERT INTO public.app_releases (
  id, platform, channel, version, build_number, min_supported_version, is_mandatory, is_active, download_url, release_notes, published_by
)
VALUES
  (
    'rel-windows-2-1-0',
    'windows',
    'stable',
    '2.1.0',
    20100,
    '1.0.0',
    false,
    true,
    'https://github.com/devsamikhan/blsschool/releases/latest/download/BLS-School-Setup-x64.exe',
    'Multi-Tenant SaaS control plane, SuperAdmin campus portal, mobile-first responsive UI, and Windows native OTA auto-updater.',
    'SUP001'
  ),
  (
    'rel-android-2-1-0',
    'android',
    'stable',
    '2.1.0',
    20100,
    '1.0.0',
    false,
    true,
    'https://github.com/devsamikhan/blsschool/releases/latest/download/bls-school-mobile.apk',
    'Mobile-first bottom navigation, responsive card tables, Parent & Teacher quick workflows, and in-app APK updater.',
    'SUP001'
  ),
  (
    'rel-pwa-2-1-0',
    'pwa',
    'stable',
    '2.1.0',
    20100,
    '1.0.0',
    false,
    true,
    '/',
    'Progressive Web App offline bundle with multi-tenant Supabase real-time sync.',
    'SUP001'
  )
ON CONFLICT (id) DO NOTHING;

-- 5. Platform SuperAdmin Bootstrap Account (Scoped outside single-school purges)
INSERT INTO public.users (
  id, school_id, reg_no, name, email, role, phone, whatsapp_phone, parent_access_password, pin, password, class_id, student_ids, status, student_lifecycle_status, tenant_id, data
)
VALUES (
  'user-superadmin',
  'SUP001',
  '',
  'Platform Super Admin',
  'superadmin@blsschool.edu.pk',
  'superadmin',
  '+92 300 0000001',
  '',
  '',
  '0001',
  'superadmin123',
  '',
  '[]'::jsonb,
  'active',
  'active',
  'platform-superadmin',
  '{"id":"user-superadmin","schoolId":"SUP001","name":"Platform Super Admin","email":"superadmin@blsschool.edu.pk","role":"superadmin","phone":"+92 300 0000001","address":"SaaS Platform Control Plane","status":"active","classId":"","subjects":[],"profilePic":"","tenantId":"platform-superadmin","pin":"0001"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

-- 6. Normalize Legacy Default Tenant Alias ('BLS-ESAKHEL-01' / empty -> 'bls-esakhel-main')
DO $$
DECLARE
  tbl text;
  domain_tables text[] := ARRAY[
    'users','classes','teacher_classes','homework','submissions',
    'attendance_records','fee_records','expenses','daily_closings',
    'announcements','parent_notifications','exam_results','admissions',
    'contact_inquiries','news_items','inventory_items','activity_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY domain_tables LOOP
    EXECUTE format(
      'UPDATE public.%I SET tenant_id = ''bls-esakhel-main'' WHERE tenant_id IS NULL OR tenant_id = '''' OR tenant_id = ''BLS-ESAKHEL-01'';',
      tbl
    );
  END LOOP;
END $$;

-- 7. Composite Multi-Tenant Indexes Across All 17 Domain Tables
CREATE INDEX IF NOT EXISTS idx_users_tenant_role ON public.users (tenant_id, role);
CREATE INDEX IF NOT EXISTS idx_users_tenant_school_id ON public.users (tenant_id, school_id);
CREATE INDEX IF NOT EXISTS idx_users_tenant_reg_no ON public.users (tenant_id, reg_no);
CREATE INDEX IF NOT EXISTS idx_users_tenant_email ON public.users (tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_classes_tenant_teacher ON public.classes (tenant_id, teacher_id);
CREATE INDEX IF NOT EXISTS idx_teacher_classes_tenant ON public.teacher_classes (tenant_id, teacher_id, class_id);
CREATE INDEX IF NOT EXISTS idx_homework_tenant_class ON public.homework (tenant_id, class_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_tenant_hw ON public.submissions (tenant_id, homework_id, student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_tenant_class_date ON public.attendance_records (tenant_id, class_id, date);
CREATE INDEX IF NOT EXISTS idx_fee_records_tenant_student ON public.fee_records (tenant_id, student_id, status);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_active ON public.expenses (tenant_id, is_deleted, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_daily_closings_tenant_date ON public.daily_closings (tenant_id, date_string);
CREATE INDEX IF NOT EXISTS idx_announcements_tenant_active ON public.announcements (tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_parent_notifications_tenant_student ON public.parent_notifications (tenant_id, student_id, is_read);
CREATE INDEX IF NOT EXISTS idx_exam_results_tenant_student ON public.exam_results (tenant_id, student_id, class_id);
CREATE INDEX IF NOT EXISTS idx_admissions_tenant_created ON public.admissions (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contact_inquiries_tenant_created ON public.contact_inquiries (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_items_tenant_created ON public.news_items (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_items_tenant_created ON public.inventory_items (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_tenant_ts ON public.activity_logs (tenant_id, timestamp DESC);

-- 8. Atomic Monthly AI Quota Increment RPC
CREATE OR REPLACE FUNCTION public.increment_tenant_ai_usage(p_tenant_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_month text := to_char(now(), 'YYYY-MM');
  v_used integer;
  v_quota integer;
  v_status text;
BEGIN
  SELECT
    CASE WHEN t.ai_quota_reset_month = v_month THEN t.ai_calls_this_month ELSE 0 END,
    COALESCE((t.quota_overrides->>'aiMonthlyCallQuota')::integer, p.ai_monthly_call_quota, 200),
    t.status
  INTO v_used, v_quota, v_status
  FROM public.saas_tenants t
  JOIN public.saas_plans p ON p.id = t.plan_id
  WHERE t.id = p_tenant_id
  FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'used', 0, 'quota', 0, 'reason', 'tenant_not_found');
  END IF;

  IF v_status IN ('suspended', 'archived') THEN
    RETURN jsonb_build_object('allowed', false, 'used', v_used, 'quota', v_quota, 'reason', 'tenant_suspended');
  END IF;

  IF v_used >= v_quota THEN
    RETURN jsonb_build_object('allowed', false, 'used', v_used, 'quota', v_quota, 'reason', 'quota_exceeded');
  END IF;

  UPDATE public.saas_tenants
  SET
    ai_calls_this_month = v_used + 1,
    ai_quota_reset_month = v_month,
    updated_at = now()
  WHERE id = p_tenant_id;

  RETURN jsonb_build_object('allowed', true, 'used', v_used + 1, 'quota', v_quota);
END;
$$;

-- 9. Grants & Realtime Publication
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.saas_plans, public.saas_tenants, public.saas_invoices, public.app_releases TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_tenant_ai_usage(text) TO anon, authenticated, service_role;

DO $$
DECLARE
  rt_tbl text;
  rt_tables text[] := ARRAY['saas_plans','saas_tenants','saas_invoices','app_releases'];
BEGIN
  FOREACH rt_tbl IN ARRAY rt_tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', rt_tbl);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;
END $$;
