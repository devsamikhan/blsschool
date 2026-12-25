-- Migration: 20261225000004_profile_photos_storage_bucket.sql
-- Purpose:
--   Create a dedicated public-read Storage bucket `profile-photos` so student
--   and staff profile pictures are stored as small compressed image files
--   (<= 512 KB, JPEG/PNG/WebP only) instead of bloating public.users JSONB
--   and browser localStorage with multi-megabyte Base64 strings.
--
-- Security notes:
--   - Strict 512 KB file size limit and raster-only MIME whitelist (no SVG).
--   - Paths are structured as `<tenant_id>/<role>/<entity_key>-<ts>.jpg`.
--   - Upload/update policies restrict writes strictly to `bucket_id = 'profile-photos'`
--     and valid raster extensions. Tighten to JWT tenant claims once
--     VITE_ENABLE_SERVER_AUTH=true cutover completes.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'profile-photos',
  'profile-photos',
  true,
  524288,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id)
DO UPDATE SET
  public = true,
  file_size_limit = 524288,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[];

DROP POLICY IF EXISTS "profile_photos_public_read" ON storage.objects;
CREATE POLICY "profile_photos_public_read"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'profile-photos');

DROP POLICY IF EXISTS "profile_photos_insert" ON storage.objects;
CREATE POLICY "profile_photos_insert"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND name ~ '^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

DROP POLICY IF EXISTS "profile_photos_update" ON storage.objects;
CREATE POLICY "profile_photos_update"
  ON storage.objects
  FOR UPDATE
  USING (bucket_id = 'profile-photos')
  WITH CHECK (
    bucket_id = 'profile-photos'
    AND name ~ '^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$'
  );

DROP POLICY IF EXISTS "profile_photos_delete" ON storage.objects;
CREATE POLICY "profile_photos_delete"
  ON storage.objects
  FOR DELETE
  USING (bucket_id = 'profile-photos');
