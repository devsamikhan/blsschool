-- ============================================================================
-- BLS ERP — Hardened Storage RLS Blueprint for `profile-photos`
-- Target Project: fudwnaokrqdjjuaiarjb
-- Status: PREPARED BLUEPRINT ONLY — DO NOT APPLY TO LIVE PRODUCTION UNTIL
--         PREREQUISITES BELOW ARE VERIFIED!
--
-- CURRENT LIVE RISK (Verified 2026-12-31):
--   - Bucket `profile-photos`: public = true, object_count = 0, limit = 512 KB,
--     MIME whitelist = image/jpeg, image/png, image/webp.
--   - ALL 4 policies on storage.objects (`profile_photos_public_read`,
--     `profile_photos_insert`, `profile_photos_update`, `profile_photos_delete`)
--     are PERMISSIVE grants to `{public}` with NO tenant or role check!
--   - Any unauthenticated caller with the anon key can SELECT, INSERT, UPDATE,
--     or DELETE objects across any tenant path.
--
-- MANDATORY PREREQUISITES BEFORE APPLYING:
--   1. Enable `VITE_ENABLE_SERVER_AUTH=true` in production clients so every
--      logged-in user holds a signed JWT containing `tenant_id`, `bls_role`,
--      and `sub` claims matching the Supabase JWT secret.
--   2. Confirm `storage.objects` bucket `object_count` or migrate any existing
--      objects to `<tenant_id>/<role>/<entity_key>-<ts>.(jpg|png|webp)`.
--   3. If switching bucket `public = false` (recommended for minor students'
--      photos), first update `src/lib/storage/profilePhotoStorage.ts` to use
--      short-lived signed URLs (`createSignedUrl`) instead of `getPublicUrl`.
--   4. Test in a staging branch/project with Admin, Accountant, Teacher,
--      Parent, Student, and unauthenticated anon sessions.
--
-- ROLLBACK (if needed after testing):
--   Restore prior definitions from
--   `supabase/migrations/20261225000004_profile_photos_storage_bucket.sql`.
-- ============================================================================

-- Step 1: Drop overly permissive `{public}` policies on `profile-photos`
DROP POLICY IF EXISTS "profile_photos_public_read" ON storage.objects;
DROP POLICY IF EXISTS "profile_photos_tenant_read" ON storage.objects;
CREATE POLICY "profile_photos_tenant_read"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (
      lower(coalesce(auth.jwt() ->> 'bls_role', '')) = 'superadmin'
      OR (
        nullif(auth.jwt() ->> 'tenant_id', '') IS NOT NULL
        AND (storage.foldername(name))[1] = (auth.jwt() ->> 'tenant_id')
      )
    )
  );

-- Step 3: Restrict INSERT to authorized staff roles within their own tenant
-- path prefix (`<tenant_id>/<role>/<entity_key>-<ts>.(jpg|jpeg|png|webp)`).
DROP POLICY IF EXISTS "profile_photos_insert" ON storage.objects;
DROP POLICY IF EXISTS "profile_photos_tenant_staff_insert" ON storage.objects;
CREATE POLICY "profile_photos_tenant_staff_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND name ~ '^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
    AND (
      lower(coalesce(auth.jwt() ->> 'bls_role', '')) = 'superadmin'
      OR (
        lower(coalesce(auth.jwt() ->> 'bls_role', '')) IN ('admin', 'principal', 'vice_principal', 'accountant')
        AND nullif(auth.jwt() ->> 'tenant_id', '') IS NOT NULL
        AND (storage.foldername(name))[1] = (auth.jwt() ->> 'tenant_id')
      )
    )
  );

-- Step 4: Restrict UPDATE to authorized staff roles within their own tenant.
DROP POLICY IF EXISTS "profile_photos_update" ON storage.objects;
DROP POLICY IF EXISTS "profile_photos_tenant_staff_update" ON storage.objects;
CREATE POLICY "profile_photos_tenant_staff_update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (
      lower(coalesce(auth.jwt() ->> 'bls_role', '')) = 'superadmin'
      OR (
        lower(coalesce(auth.jwt() ->> 'bls_role', '')) IN ('admin', 'principal', 'vice_principal', 'accountant')
        AND nullif(auth.jwt() ->> 'tenant_id', '') IS NOT NULL
        AND (storage.foldername(name))[1] = (auth.jwt() ->> 'tenant_id')
      )
    )
  )
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND name ~ '^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
    AND (
      lower(coalesce(auth.jwt() ->> 'bls_role', '')) = 'superadmin'
      OR (
        lower(coalesce(auth.jwt() ->> 'bls_role', '')) IN ('admin', 'principal', 'vice_principal', 'accountant')
        AND nullif(auth.jwt() ->> 'tenant_id', '') IS NOT NULL
        AND (storage.foldername(name))[1] = (auth.jwt() ->> 'tenant_id')
      )
    )
  );

-- Step 5: Restrict DELETE to admin/principal/superadmin within their own tenant.
DROP POLICY IF EXISTS "profile_photos_delete" ON storage.objects;
DROP POLICY IF EXISTS "profile_photos_tenant_admin_delete" ON storage.objects;
CREATE POLICY "profile_photos_tenant_admin_delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'profile-photos'
    AND (
      lower(coalesce(auth.jwt() ->> 'bls_role', '')) = 'superadmin'
      OR (
        lower(coalesce(auth.jwt() ->> 'bls_role', '')) IN ('admin', 'principal')
        AND nullif(auth.jwt() ->> 'tenant_id', '') IS NOT NULL
        AND (storage.foldername(name))[1] = (auth.jwt() ->> 'tenant_id')
      )
    )
  );
