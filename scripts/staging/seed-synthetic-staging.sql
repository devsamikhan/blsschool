-- ============================================================================
-- BLS ERP — Synthetic Two-Tenant Staging Seed (ZERO PRODUCTION DATA)
-- Purpose: Populate an ISOLATED staging Supabase project/branch for the
--          8-role RLS matrix and 9-scenario live two-browser Realtime tests.
-- NEVER run this script against production (`fudwnaokrqdjjuaiarjb`)!
-- ============================================================================

INSERT INTO public.saas_tenants (id, school_code, school_name, status, plan_id)
VALUES
  ('test-campus-a', 'TEST-A', 'Synthetic Staging Campus A', 'active', 'finance_pro'),
  ('test-campus-b', 'TEST-B', 'Synthetic Staging Campus B', 'active', 'finance_pro')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.users (id, school_id, name, role, status, tenant_id, data)
VALUES
  ('syn-sup-1', 'SUP-SYN', 'Synthetic SuperAdmin', 'superadmin', 'active', 'platform-superadmin', '{"id":"syn-sup-1","role":"superadmin","tenantId":"platform-superadmin","status":"active"}'::jsonb),
  ('syn-adm-a', 'ADM-A1', 'Synthetic Admin A', 'admin', 'active', 'test-campus-a', '{"id":"syn-adm-a","role":"admin","tenantId":"test-campus-a","status":"active"}'::jsonb),
  ('syn-prn-a', 'PRN-A1', 'Synthetic Principal A', 'principal', 'active', 'test-campus-a', '{"id":"syn-prn-a","role":"principal","tenantId":"test-campus-a","status":"active"}'::jsonb),
  ('syn-acc-a', 'ACC-A1', 'Synthetic Accountant A', 'accountant', 'active', 'test-campus-a', '{"id":"syn-acc-a","role":"accountant","tenantId":"test-campus-a","status":"active"}'::jsonb),
  ('syn-tch-a', 'TCH-A1', 'Synthetic Teacher A', 'teacher', 'active', 'test-campus-a', '{"id":"syn-tch-a","role":"teacher","tenantId":"test-campus-a","status":"active"}'::jsonb),
  ('syn-par-a', 'PAR-A1', 'Synthetic Parent A', 'parent', 'active', 'test-campus-a', '{"id":"syn-par-a","role":"parent","tenantId":"test-campus-a","status":"active","studentIds":["syn-stu-a"]}'::jsonb),
  ('syn-stu-a', 'STU-A1', 'Synthetic Student A', 'student', 'active', 'test-campus-a', '{"id":"syn-stu-a","role":"student","tenantId":"test-campus-a","status":"active"}'::jsonb),
  ('syn-adm-b', 'ADM-B1', 'Synthetic Admin B', 'admin', 'active', 'test-campus-b', '{"id":"syn-adm-b","role":"admin","tenantId":"test-campus-b","status":"active"}'::jsonb),
  ('syn-stu-b', 'STU-B1', 'Synthetic Student B', 'student', 'active', 'test-campus-b', '{"id":"syn-stu-b","role":"student","tenantId":"test-campus-b","status":"active"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.device_push_tokens (id, tenant_id, user_id, user_role, platform, token, is_active)
VALUES
  ('syn-pt-a', 'test-campus-a', 'syn-par-a', 'parent', 'web', 'synthetic-token-campus-a-000001', true),
  ('syn-pt-b', 'test-campus-b', 'syn-stu-b', 'student', 'web', 'synthetic-token-campus-b-000002', true)
ON CONFLICT (id) DO NOTHING;
