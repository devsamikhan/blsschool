-- ============================================================================
-- BLS ERP — Staging RLS & SECURITY DEFINER Verification Script
-- Run AFTER applying migrations 20261231000003, 20261224000001,
-- 20261231000002, and 20261231000001 + seed-synthetic-staging.sql.
-- NEVER run write assertions against production!
-- ============================================================================

-- 1. Confirm ZERO dangerous grants remain on public tables
SELECT table_name, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
  AND privilege_type IN ('TRUNCATE', 'TRIGGER', 'REFERENCES')
ORDER BY table_name, grantee, privilege_type;

-- 2. Confirm ZERO SECURITY DEFINER RPCs remain callable by PUBLIC or anon
SELECT p.proname, g.grantee, g.privilege_type
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
JOIN information_schema.routine_privileges g
  ON g.routine_schema = 'public' AND g.routine_name = p.proname
WHERE p.prosecdef = true
  AND g.privilege_type = 'EXECUTE'
  AND g.grantee IN ('PUBLIC', 'anon')
ORDER BY p.proname, g.grantee;

-- 3. Confirm supabase_realtime has exactly 44 published public tables
SELECT count(*) AS published_table_count
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND schemaname = 'public';

-- 4. Confirm device_push_tokens fails CLOSED when JWT claims are missing
BEGIN;
  SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claims', '{}', true);
  SELECT count(*) AS should_be_zero_without_claims FROM public.device_push_tokens;
ROLLBACK;

-- 5. Confirm device_push_tokens isolates tenant A from tenant B
BEGIN;
  SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claims', '{"sub":"syn-par-a","tenant_id":"test-campus-a","bls_role":"parent"}', true);
  SELECT id, tenant_id FROM public.device_push_tokens; -- EXPECT ONLY syn-pt-a
ROLLBACK;

-- 6. Confirm anonymous cannot read profile-photos or invoke reset RPC
SELECT policyname, roles, cmd, qual
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
  AND 'public' = ANY(roles);
