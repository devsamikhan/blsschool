/**
 * Firebase Cloud Storage client module (Option C foundation).
 *
 * Mirrors existing Supabase `profile-photos` bucket rules:
 * - Path: `profile-photos/{tenantId}/{role}/{fileName}`
 * - Max size: 512 KB (`524_288` bytes)
 * - Allowed MIME types: `image/jpeg`, `image/png`, `image/webp`
 */

import { getStorage, ref, type FirebaseStorage, type StorageReference } from 'firebase/storage';
import { getFirebaseFoundationApp } from './app';

export const PROFILE_PHOTOS_MAX_BYTES = 512 * 1024;
export const PROFILE_PHOTOS_ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

let cachedStorage: FirebaseStorage | null = null;

function safePathSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw new Error(`Invalid storage path segment: "${raw}"`);
  }
  return cleaned;
}

export function buildProfilePhotoStoragePath(
  tenantId: string,
  role: string,
  fileName: string
): string {
  return `profile-photos/${safePathSegment(tenantId)}/${safePathSegment(role)}/${safePathSegment(fileName)}`;
}

export function validateProfilePhotoFile(sizeBytes: number, mimeType: string): {
  valid: boolean;
  reason?: string;
} {
  if (!PROFILE_PHOTOS_ALLOWED_MIME.has(mimeType.toLowerCase())) {
    return { valid: false, reason: 'Only JPEG, PNG, and WebP images are permitted.' };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { valid: false, reason: 'Image file is empty or invalid.' };
  }
  if (sizeBytes > PROFILE_PHOTOS_MAX_BYTES) {
    return { valid: false, reason: 'Image exceeds 512 KB limit.' };
  }
  return { valid: true };
}

export function getFirebaseFoundationStorage(): FirebaseStorage | null {
  const app = getFirebaseFoundationApp();
  if (!app || !app.options.storageBucket) return null;
  if (!cachedStorage || cachedStorage.app.name !== app.name) {
    cachedStorage = getStorage(app);
  }
  return cachedStorage;
}

export function getProfilePhotoRef(
  tenantId: string,
  role: string,
  fileName: string
): StorageReference | null {
  const storage = getFirebaseFoundationStorage();
  if (!storage) return null;
  return ref(storage, buildProfilePhotoStoragePath(tenantId, role, fileName));
}
