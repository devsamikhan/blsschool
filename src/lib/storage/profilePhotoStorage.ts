/**
 * profilePhotoStorage.ts
 * ============================================================
 * Compresses student & staff profile photos client-side (~20-35 KB)
 * and uploads them to the Supabase Storage bucket `profile-photos`
 * so `public.users` and browser `localStorage` store only a short
 * HTTPS URL (~100 bytes) instead of large Base64 blobs.
 *
 * When offline, unconfigured, or if Storage upload fails, cleanly
 * falls back to the compressed data URL so admissions & edits never block.
 * ============================================================
 */

import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { normalizeTenantId } from '@/lib/saas/tenantManager';
import { compressImageFileToDataUrl } from '@/lib/teacher/teacherScope';

export const PROFILE_PHOTOS_BUCKET = 'profile-photos';
export const PROFILE_PHOTO_MAX_DIM = 400;
export const PROFILE_PHOTO_QUALITY = 0.8;
export const PROFILE_PHOTO_MAX_BYTES = 524_288; // 512 KB (matches Supabase bucket limit)

const ALLOWED_UPLOAD_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function sanitizePathSegment(raw: string | undefined, fallback: string): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function extFromMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
  if (/^data:image\/svg/i.test(dataUrl)) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64$/i);
  if (!mimeMatch) return null;
  const rawMime = mimeMatch[1].toLowerCase();
  const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_UPLOAD_MIMES.has(normalizedMime)) return null;

  try {
    const binaryStr = atob(base64);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: normalizedMime });
  } catch {
    return null;
  }
}

export interface UploadProfilePhotoOptions {
  tenantId?: string;
  role?: string;
  entityKey?: string;
}

export interface UploadProfilePhotoResult {
  url: string;
  path?: string;
  storedInCloud: boolean;
  isPrivate?: boolean;
  sizeBytes?: number;
}

const isPrivatePhotosBucket = (): boolean =>
  typeof import.meta !== 'undefined' &&
  import.meta.env?.VITE_PROFILE_PHOTOS_PRIVATE === 'true';

/**
 * Generates a short-lived signed URL for a private `profile-photos` object path.
 * Returns empty string if offline, unconfigured, or unauthorized.
 */
export async function resolveProfilePhotoSignedUrl(
  objectPath: string,
  expiresInSeconds = 3600
): Promise<string> {
  const cleaned = (objectPath || '').trim().replace(/^\/+/, '');
  if (!cleaned) return '';
  if (/^data:image\//i.test(cleaned)) return cleaned;
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return '';
  try {
    const { data, error } = await client.storage
      .from(PROFILE_PHOTOS_BUCKET)
      .createSignedUrl(cleaned, Math.max(60, Math.min(86_400, expiresInSeconds)));
    if (error || !data?.signedUrl) return '';
    return data.signedUrl;
  } catch {
    return '';
  }
}

/**
 * Compresses an uploaded image file to a lightweight ~20-35 KB JPEG data URL
 * suitable for immediate form preview without bloating React state or storage.
 */
export async function compressProfilePhotoFile(
  file: File,
  maxDim: number = PROFILE_PHOTO_MAX_DIM,
  quality: number = PROFILE_PHOTO_QUALITY
): Promise<string> {
  return compressImageFileToDataUrl(file, maxDim, quality);
}

/**
 * Uploads an already-compressed `data:image/...` string to Supabase Storage
 * (`profile-photos` bucket). Returns the short public HTTPS URL when online
 * and upload succeeds; otherwise returns the original compressed data URL.
 * Existing `http(s)://` URLs are returned unchanged.
 */
export async function uploadProfilePhotoDataUrl(
  dataUrl: string,
  options: UploadProfilePhotoOptions = {}
): Promise<UploadProfilePhotoResult> {
  const cleaned = (dataUrl || '').trim();
  if (!cleaned) {
    return { url: '', storedInCloud: false };
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return { url: cleaned, storedInCloud: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { url: cleaned, storedInCloud: false };
  }
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return { url: cleaned, storedInCloud: false };
  }

  const blob = dataUrlToBlob(cleaned);
  if (!blob || blob.size === 0 || blob.size > PROFILE_PHOTO_MAX_BYTES) {
    return { url: cleaned, storedInCloud: false, sizeBytes: blob?.size };
  }

  const tenantSegment = sanitizePathSegment(normalizeTenantId(options.tenantId), 'bls-esakhel-main');
  const roleSegment = sanitizePathSegment(options.role, 'user');
  const entitySegment = sanitizePathSegment(options.entityKey, 'photo');
  const ext = extFromMime(blob.type);
  const path = `${tenantSegment}/${roleSegment}/${entitySegment}-${Date.now()}.${ext}`;

  try {
    const { error } = await client.storage.from(PROFILE_PHOTOS_BUCKET).upload(path, blob, {
      contentType: blob.type,
      cacheControl: '31536000',
      upsert: true,
    });
    if (error) {
      return { url: cleaned, storedInCloud: false, sizeBytes: blob.size };
    }
    if (isPrivatePhotosBucket()) {
      const signedUrl = await resolveProfilePhotoSignedUrl(path, 3600);
      if (!signedUrl) {
        return { url: cleaned, path, storedInCloud: false, isPrivate: true, sizeBytes: blob.size };
      }
      return { url: signedUrl, path, storedInCloud: true, isPrivate: true, sizeBytes: blob.size };
    }
    const { data } = client.storage.from(PROFILE_PHOTOS_BUCKET).getPublicUrl(path);
    const publicUrl = data?.publicUrl?.trim();
    if (!publicUrl || !/^https?:\/\//i.test(publicUrl)) {
      return { url: cleaned, path, storedInCloud: false, sizeBytes: blob.size };
    }
    return { url: publicUrl, path, storedInCloud: true, isPrivate: false, sizeBytes: blob.size };
  } catch {
    return { url: cleaned, storedInCloud: false, sizeBytes: blob.size };
  }
}

/**
 * Convenience helper: compresses a File and uploads it directly to Supabase Storage,
 * falling back seamlessly to the compressed data URL if offline or unreachable.
 */
export async function compressAndUploadProfilePhoto(
  file: File,
  options: UploadProfilePhotoOptions = {}
): Promise<UploadProfilePhotoResult> {
  const compressed = await compressProfilePhotoFile(file);
  return uploadProfilePhotoDataUrl(compressed, options);
}
