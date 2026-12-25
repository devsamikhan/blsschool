import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as supabaseClientModule from '@/lib/supabase/client';
import {
  PROFILE_PHOTOS_BUCKET,
  dataUrlToBlob,
  uploadProfilePhotoDataUrl,
} from '@/lib/storage/profilePhotoStorage';
import { DEFAULT_TENANT_ID } from '@/lib/saas/tenantManager';

// Valid tiny 1x1 JPEG data URL
const TINY_JPEG_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

describe('profilePhotoStorage', () => {
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalOnLineDescriptor) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLineDescriptor);
    }
  });

  it('converts valid raster image data URLs to Blob and rejects SVG payloads', () => {
    const jpegBlob = dataUrlToBlob(TINY_JPEG_DATA_URL);
    expect(jpegBlob).not.toBeNull();
    expect(jpegBlob?.type).toBe('image/jpeg');
    expect((jpegBlob?.size || 0) > 0).toBe(true);

    expect(dataUrlToBlob('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull();
    expect(dataUrlToBlob('https://example.com/photo.jpg')).toBeNull();
    expect(dataUrlToBlob('')).toBeNull();
  });

  it('returns existing HTTPS URLs untouched without re-uploading', async () => {
    const clientSpy = vi.spyOn(supabaseClientModule, 'getSupabaseClient');
    const url = 'https://fudwnaokrqdjjuaiarjb.supabase.co/storage/v1/object/public/profile-photos/a.jpg';
    const result = await uploadProfilePhotoDataUrl(url, {
      tenantId: DEFAULT_TENANT_ID,
      role: 'student',
      entityKey: 'BLS-27-0144',
    });

    expect(result).toEqual({ url, storedInCloud: true });
    expect(clientSpy).not.toHaveBeenCalled();
  });

  it('falls back cleanly to compressed data URL when offline', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    const clientSpy = vi.spyOn(supabaseClientModule, 'getSupabaseClient');

    const result = await uploadProfilePhotoDataUrl(TINY_JPEG_DATA_URL, {
      tenantId: DEFAULT_TENANT_ID,
      role: 'student',
      entityKey: 'BLS-27-0144',
    });

    expect(result.url).toBe(TINY_JPEG_DATA_URL);
    expect(result.storedInCloud).toBe(false);
    expect(clientSpy).not.toHaveBeenCalled();
  });

  it('uploads compressed image to profile-photos bucket and returns public URL', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    const expectedUrl =
      'https://fudwnaokrqdjjuaiarjb.supabase.co/storage/v1/object/public/profile-photos/bls-esakhel-main/student/BLS-27-0144-123.jpg';
    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    const getPublicUrlMock = vi.fn().mockReturnValue({ data: { publicUrl: expectedUrl } });
    const fromMock = vi.fn().mockReturnValue({
      upload: uploadMock,
      getPublicUrl: getPublicUrlMock,
    });

    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      storage: { from: fromMock },
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);

    const result = await uploadProfilePhotoDataUrl(TINY_JPEG_DATA_URL, {
      tenantId: DEFAULT_TENANT_ID,
      role: 'student',
      entityKey: '../BLS-27-0144!!',
    });

    expect(fromMock).toHaveBeenCalledWith(PROFILE_PHOTOS_BUCKET);
    const uploadedPath = uploadMock.mock.calls[0][0] as string;
    expect(uploadedPath).toMatch(/^bls-esakhel-main\/student\/BLS-27-0144-\d+\.jpg$/);
    expect(uploadMock.mock.calls[0][2]).toMatchObject({
      contentType: 'image/jpeg',
      upsert: true,
    });
    expect(result.url).toBe(expectedUrl);
    expect(result.storedInCloud).toBe(true);
  });

  it('falls back safely to compressed data URL when Storage upload fails', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      storage: {
        from: vi.fn().mockReturnValue({
          upload: vi.fn().mockResolvedValue({ error: { message: 'bucket busy' } }),
          getPublicUrl: vi.fn(),
        }),
      },
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);

    const result = await uploadProfilePhotoDataUrl(TINY_JPEG_DATA_URL, {
      tenantId: DEFAULT_TENANT_ID,
      role: 'student',
      entityKey: 'BLS-27-0144',
    });

    expect(result.url).toBe(TINY_JPEG_DATA_URL);
    expect(result.storedInCloud).toBe(false);
  });
});
