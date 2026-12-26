/**
 * updateService.ts
 * ============================================================
 * Cross-Platform OTA Auto-Updater Core for BLS School Ecosystem
 * Supports:
 *  - Windows Native Desktop (Tauri v2 signed updater + SHA-256 NSIS EXE installer)
 *  - Android Native App (Capacitor 8 + custom ApkUpdaterPlugin with FileProvider + SHA-256)
 *  - Web / PWA (VitePWA Service Worker refresh hook)
 *  - Supabase `app_releases` manifest catalog & SuperAdmin release publishing
 * ============================================================
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { assertSuperAdminSessionOrHeadless } from '@/lib/saas/tenantManager';

export const CURRENT_APP_VERSION = '2.2.10';
export const CURRENT_BUILD_NUMBER = 20210;

export type AppPlatform = 'windows' | 'android' | 'pwa';
export type ReleasePlatform = AppPlatform | 'all';
export type UpdateChannel = 'stable' | 'beta';

export interface AppReleaseRecord {
  id: string;
  platform: ReleasePlatform;
  channel: UpdateChannel;
  version: string;
  build_number: number;
  min_supported_version: string;
  is_mandatory: boolean;
  is_active: boolean;
  download_url: string;
  updater_manifest_url?: string | null;
  updater_signature?: string | null;
  sha256?: string | null;
  file_size_bytes: number;
  release_notes: string;
  published_by?: string | null;
  published_at: string;
  created_at?: string;
  updated_at?: string;
}

export interface InstalledRuntimeInfo {
  platform: AppPlatform;
  version: string;
  buildNumber: number;
  packageName?: string;
  isNative: boolean;
}

export interface UpdateCheckResult {
  platform: AppPlatform;
  channel: UpdateChannel;
  currentVersion: string;
  currentBuildNumber: number;
  isUpdateAvailable: boolean;
  isMandatory: boolean;
  pwaUpdateReady: boolean;
  latestRelease: AppReleaseRecord | null;
  checkedAt: string;
  source: 'supabase' | 'tauri-updater' | 'pwa-sw' | 'offline';
  error?: string;
}

export type UpdateInstallStage =
  | 'idle'
  | 'checking'
  | 'connecting'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'launching'
  | 'restarting'
  | 'permission_required'
  | 'completed'
  | 'error';

export interface UpdateInstallProgress {
  stage: UpdateInstallStage;
  percent: number;
  downloadedBytes: number;
  totalBytes?: number;
  message: string;
  sha256Verified?: boolean;
}

export interface UpdateInstallResult {
  success: boolean;
  status: 'installed' | 'launching' | 'restarting' | 'permission_required' | 'browser_fallback' | 'failed';
  message: string;
  filePath?: string;
  sha256?: string;
  verified?: boolean;
}

export interface PublishAppReleaseInput {
  platform: ReleasePlatform;
  channel: UpdateChannel;
  version: string;
  build_number?: number;
  min_supported_version?: string;
  is_mandatory?: boolean;
  is_active?: boolean;
  download_url?: string;
  updater_manifest_url?: string;
  updater_signature?: string;
  sha256?: string;
  file_size_bytes?: number;
  release_notes?: string;
  published_by?: string;
}

interface ApkUpdaterNativePlugin {
  getInstalledAppInfo(): Promise<{
    versionName: string;
    versionCode: number;
    packageName: string;
  }>;
  downloadAndInstallApk(options: {
    url: string;
    expectedSha256?: string;
    version?: string;
  }): Promise<{
    status: string;
    filePath?: string;
    sha256?: string;
    verified?: boolean;
    message?: string;
  }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (data: {
      downloadedBytes: number;
      totalBytes: number;
      percent: number;
      stage: string;
    }) => void
  ): Promise<PluginListenerHandle>;
}

const ApkUpdater = registerPlugin<ApkUpdaterNativePlugin>('ApkUpdater');

const CHANNEL_STORAGE_KEY = 'bls_app_update_channel';
const LAST_CHECK_STORAGE_KEY = 'bls_last_update_check';

let pwaApplyUpdateHook: ((reloadPage?: boolean) => Promise<void> | void) | null = null;
let pwaUpdatePending = false;

/**
 * Registers the VitePWA service worker refresh handler from `src/main.tsx`.
 */
export function capturePwaUpdateHook(
  applyUpdateFn: (reloadPage?: boolean) => Promise<void> | void
): void {
  pwaApplyUpdateHook = applyUpdateFn;
  pwaUpdatePending = true;
}

/**
 * Marks whether a PWA update is pending (e.g., on `pwa-update-available` event).
 */
export function setPwaUpdatePending(pending: boolean): void {
  pwaUpdatePending = pending;
}

export function hasPendingPwaUpdate(): boolean {
  return pwaUpdatePending;
}

/**
 * Detects the active runtime platform cleanly across Tauri Desktop, Capacitor Android, and Web/PWA.
 */
export function detectRuntimePlatform(): AppPlatform {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    return 'windows';
  }
  try {
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      return 'android';
    }
  } catch {
    // Ignore when Capacitor runtime isn't present
  }
  return 'pwa';
}

export function getUpdateChannel(): UpdateChannel {
  if (typeof window === 'undefined') return 'stable';
  try {
    const stored = window.localStorage.getItem(CHANNEL_STORAGE_KEY);
    return stored === 'beta' ? 'beta' : 'stable';
  } catch {
    return 'stable';
  }
}

export function setUpdateChannel(channel: UpdateChannel): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHANNEL_STORAGE_KEY, channel);
    window.dispatchEvent(new CustomEvent('bls-update-channel-changed', { detail: { channel } }));
  } catch {
    // Ignore storage errors in restricted webviews
  }
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = String(raw || '0.0.0').trim().replace(/^v/i, '');
  const [corePart, prePart] = cleaned.split('-', 2);
  const parts = corePart.split('.').map((n) => {
    const parsed = parseInt(n.replace(/[^\d]/g, ''), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });

  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0,
    prerelease: prePart ? prePart.split('.').filter(Boolean) : [],
  };
}

/**
 * Compares two semver strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const segA = pa.prerelease[i];
    const segB = pb.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;

    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;

    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA > numB ? 1 : -1;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else if (segA !== segB) {
      return segA > segB ? 1 : -1;
    }
  }
  return 0;
}

export function versionToBuildNumber(version: string): number {
  const { major, minor, patch } = parseSemver(version);
  return major * 10000 + minor * 100 + patch;
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

/**
 * Enforces HTTPS-only release URLs, rejecting http://, file://, javascript:, data:, etc.
 */
export function assertHttpsReleaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('Release URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid release URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(`Insecure release URL rejected (https:// required): "${trimmed}"`);
  }

  return parsed.toString();
}

function normalizeAndValidateSha256(raw?: string | null): string {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!SHA256_HEX_REGEX.test(normalized)) {
    throw new Error('A valid 64-character hex SHA-256 checksum is required.');
  }
  return normalized;
}

function sanitizeVersionForFilename(version: string): string {
  return version.trim().replace(/[^a-zA-Z0-9._-]/g, '') || 'latest';
}

/**
 * Computes lowercase hex SHA-256 digest in browser / WebView using WebCrypto.
 */
export async function computeFileSha256(file: File | Blob | ArrayBuffer): Promise<string> {
  const buffer = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

/**
 * Queries native Windows/Android version info when available, falling back to bundled version constants.
 */
export async function getInstalledRuntimeInfo(): Promise<InstalledRuntimeInfo> {
  const platform = detectRuntimePlatform();

  if (platform === 'windows') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const info = await invoke<{ version?: string }>('get_system_info');
      const v = info?.version || CURRENT_APP_VERSION;
      return {
        platform,
        version: v,
        buildNumber: Math.max(versionToBuildNumber(v), CURRENT_BUILD_NUMBER),
        isNative: true,
      };
    } catch {
      return {
        platform,
        version: CURRENT_APP_VERSION,
        buildNumber: CURRENT_BUILD_NUMBER,
        isNative: true,
      };
    }
  }

  if (platform === 'android') {
    try {
      const info = await ApkUpdater.getInstalledAppInfo();
      return {
        platform,
        version: info.versionName || CURRENT_APP_VERSION,
        buildNumber: Number(info.versionCode) || CURRENT_BUILD_NUMBER,
        packageName: info.packageName,
        isNative: true,
      };
    } catch {
      return {
        platform,
        version: CURRENT_APP_VERSION,
        buildNumber: CURRENT_BUILD_NUMBER,
        packageName: 'com.bls.school.management',
        isNative: true,
      };
    }
  }

  return {
    platform: 'pwa',
    version: CURRENT_APP_VERSION,
    buildNumber: CURRENT_BUILD_NUMBER,
    isNative: false,
  };
}

/**
 * Fetches releases from Supabase `app_releases` table for SuperAdmin Release Manager or update checks.
 */
export async function fetchReleasesCatalog(options?: {
  platform?: ReleasePlatform;
  channel?: UpdateChannel | 'all';
  includeInactive?: boolean;
}): Promise<AppReleaseRecord[]> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return [];
  }

  let query = client
    .from('app_releases')
    .select('*')
    .order('build_number', { ascending: false })
    .order('published_at', { ascending: false });

  if (!options?.includeInactive) {
    query = query.eq('is_active', true);
  }

  if (options?.platform && options.platform !== 'all') {
    query = query.in('platform', [options.platform, 'all']);
  }

  if (options?.channel && options.channel !== 'all') {
    if (options.channel === 'stable') {
      query = query.eq('channel', 'stable');
    } else {
      query = query.in('channel', ['stable', 'beta']);
    }
  }

  const { data, error } = await query.limit(50);
  if (error) {
    console.warn('[Updater] Failed to fetch app_releases:', error.message);
    return [];
  }

  return (data ?? []) as AppReleaseRecord[];
}

/**
 * Publishes a new cross-platform release entry to Supabase `app_releases` (SuperAdmin Release Publisher).
 */
export async function publishAppRelease(
  input: PublishAppReleaseInput
): Promise<{ success: boolean; release?: AppReleaseRecord; error?: string }> {
  assertSuperAdminSessionOrHeadless('publish app release');
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return {
      success: false,
      error: 'Supabase is not configured. Connect cloud database to publish releases.',
    };
  }

  const cleanVersion = input.version.trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(cleanVersion)) {
    return {
      success: false,
      error: 'Version must follow semantic versioning (e.g. 2.1.0 or 2.2.0-beta.1).',
    };
  }

  const isPwaRelease = input.platform === 'pwa';
  let downloadUrl = '/';
  if (isPwaRelease) {
    const rawUrl = (input.download_url ?? '').trim();
    if (rawUrl && rawUrl !== '/') {
      try {
        downloadUrl = assertHttpsReleaseUrl(rawUrl);
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Download URL must use https://.',
        };
      }
    }
  } else {
    try {
      downloadUrl = assertHttpsReleaseUrl(input.download_url ?? '');
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Download URL must use https://.',
      };
    }
  }

  let updaterManifestUrl = '';
  if (input.updater_manifest_url?.trim()) {
    try {
      updaterManifestUrl = assertHttpsReleaseUrl(input.updater_manifest_url);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Updater manifest URL must use https://.',
      };
    }
  }

  let sha256 = '';
  if (isPwaRelease) {
    if (input.sha256?.trim()) {
      try {
        sha256 = normalizeAndValidateSha256(input.sha256);
      } catch (err) {
        return {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : 'Valid 64-character hex SHA-256 checksum is required.',
        };
      }
    }
  } else {
    try {
      sha256 = normalizeAndValidateSha256(input.sha256);
    } catch (err) {
      return {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : 'Valid 64-character hex SHA-256 checksum is required.',
      };
    }
  }

  const buildNumber =
    input.build_number && Number.isFinite(input.build_number)
      ? Math.round(input.build_number)
      : versionToBuildNumber(cleanVersion);

  const safeSlug = cleanVersion.replace(/[^a-zA-Z0-9]+/g, '-');
  const id = `rel-${input.platform}-${safeSlug}-${Date.now().toString(36)}`;
  const nowIso = new Date().toISOString();

  const record: AppReleaseRecord = {
    id,
    platform: input.platform,
    channel: input.channel,
    version: cleanVersion,
    build_number: buildNumber,
    min_supported_version: (input.min_supported_version || '1.0.0').trim(),
    is_mandatory: Boolean(input.is_mandatory),
    is_active: input.is_active !== false,
    download_url: downloadUrl,
    updater_manifest_url: updaterManifestUrl,
    updater_signature: input.updater_signature?.trim() || '',
    sha256,
    file_size_bytes: Math.max(0, Math.round(input.file_size_bytes || 0)),
    release_notes: input.release_notes?.trim() || '',
    published_by: input.published_by || 'SUP001',
    published_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const { data, error } = await client
    .from('app_releases')
    .insert(record)
    .select()
    .single();

  if (error) {
    return { success: false, error: error.message };
  }

  return { success: true, release: data as AppReleaseRecord };
}

/**
 * Checks for updates across Supabase `app_releases`, Tauri v2 signed updater, and PWA Service Worker.
 */
export async function checkForAppUpdate(options?: {
  channel?: UpdateChannel;
  force?: boolean;
}): Promise<UpdateCheckResult> {
  const runtime = await getInstalledRuntimeInfo();
  const channel = options?.channel ?? getUpdateChannel();
  const checkedAt = new Date().toISOString();

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LAST_CHECK_STORAGE_KEY, checkedAt);
    } catch {
      // Ignore storage error
    }
  }

  let latestRelease: AppReleaseRecord | null = null;
  let source: UpdateCheckResult['source'] = 'supabase';
  let checkError: string | undefined;

  // 1. Check Supabase `app_releases` manifest
  try {
    const releases = await fetchReleasesCatalog({
      platform: runtime.platform,
      channel,
      includeInactive: false,
    });

    if (releases.length > 0) {
      // Prefer highest semver, then highest build_number
      const sorted = [...releases].sort((a, b) => {
        const cmp = compareSemver(b.version, a.version);
        if (cmp !== 0) return cmp;
        return (b.build_number || 0) - (a.build_number || 0);
      });
      latestRelease = sorted[0];
    } else if (!isSupabaseConfigured()) {
      source = 'offline';
    }
  } catch (err) {
    checkError = err instanceof Error ? err.message : String(err);
  }

  // 2. On Tauri Windows desktop, also probe native `tauri-plugin-updater` if no newer Supabase record found
  if (runtime.platform === 'windows' && !latestRelease) {
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const nativeUpdate = await check();
      if (nativeUpdate?.available) {
        source = 'tauri-updater';
        latestRelease = {
          id: `tauri-${nativeUpdate.version}`,
          platform: 'windows',
          channel,
          version: nativeUpdate.version,
          build_number: versionToBuildNumber(nativeUpdate.version),
          min_supported_version: '1.0.0',
          is_mandatory: false,
          is_active: true,
          download_url: '',
          updater_manifest_url: 'tauri-builtin',
          release_notes: nativeUpdate.body || 'Signed Windows desktop update ready.',
          file_size_bytes: 0,
          published_at: nativeUpdate.date || checkedAt,
        };
      }
    } catch {
      // Built-in endpoint may not be reachable offline or before first GitHub release
    }
  }

  const pwaUpdateReady = runtime.platform === 'pwa' && pwaUpdatePending;
  if (pwaUpdateReady && !latestRelease) {
    source = 'pwa-sw';
  }

  const semverNewer = latestRelease
    ? compareSemver(latestRelease.version, runtime.version) > 0
    : false;
  const buildNewer = latestRelease
    ? latestRelease.build_number > runtime.buildNumber &&
      compareSemver(latestRelease.version, runtime.version) >= 0
    : false;

  const isUpdateAvailable = Boolean(semverNewer || buildNewer || pwaUpdateReady);
  const belowMinVersion = latestRelease?.min_supported_version
    ? compareSemver(runtime.version, latestRelease.min_supported_version) < 0
    : false;
  const isMandatory = Boolean(isUpdateAvailable && (latestRelease?.is_mandatory || belowMinVersion));

  return {
    platform: runtime.platform,
    channel,
    currentVersion: runtime.version,
    currentBuildNumber: runtime.buildNumber,
    isUpdateAvailable,
    isMandatory,
    pwaUpdateReady,
    latestRelease,
    checkedAt,
    source,
    error: checkError,
  };
}

/**
 * Installs an update natively on Windows (Tauri updater or SHA-256 NSIS EXE installer),
 * Android (Capacitor ApkUpdaterPlugin with FileProvider + SHA-256), or Web/PWA.
 */
export async function installAppUpdate(
  release: AppReleaseRecord | null,
  onProgress?: (progress: UpdateInstallProgress) => void
): Promise<UpdateInstallResult> {
  const platform = detectRuntimePlatform();
  const emit = (p: UpdateInstallProgress) => {
    onProgress?.(p);
  };

  // Enforce version downgrade protection whenever a target release is provided
  if (release) {
    const runtime = await getInstalledRuntimeInfo();
    const semverCmp = compareSemver(release.version, runtime.version);
    if (
      semverCmp < 0 ||
      (semverCmp === 0 && (release.build_number || 0) <= runtime.buildNumber)
    ) {
      const msg = `Update blocked: release v${release.version} (build ${release.build_number}) is not newer than installed v${runtime.version} (build ${runtime.buildNumber}).`;
      emit({
        stage: 'error',
        percent: 0,
        downloadedBytes: 0,
        message: msg,
      });
      return {
        success: false,
        status: 'failed',
        message: msg,
      };
    }
  }

  // --- WINDOWS DESKTOP (TAURI v2) ---
  if (platform === 'windows') {
    // Path A: Try Tauri v2 signed updater if manifest/built-in endpoint is active
    if (!release?.download_url || release.updater_manifest_url) {
      try {
        emit({
          stage: 'checking',
          percent: 5,
          downloadedBytes: 0,
          message: 'Checking signed Windows updater manifest...',
        });
        const { check } = await import('@tauri-apps/plugin-updater');
        const { relaunch } = await import('@tauri-apps/plugin-process');
        const update = await check();

        if (update?.available) {
          let downloaded = 0;
          let total: number | undefined;

          await update.downloadAndInstall((event) => {
            if (event.event === 'Started') {
              total = event.data.contentLength;
              emit({
                stage: 'downloading',
                percent: 5,
                downloadedBytes: 0,
                totalBytes: total,
                message: 'Downloading verified Windows update package...',
              });
            } else if (event.event === 'Progress') {
              downloaded += event.data.chunkLength;
              const pct = total && total > 0 ? Math.min(98, Math.round((downloaded / total) * 100)) : 50;
              emit({
                stage: 'downloading',
                percent: pct,
                downloadedBytes: downloaded,
                totalBytes: total,
                message: `Downloading update... ${pct}%`,
              });
            } else if (event.event === 'Finished') {
              emit({
                stage: 'restarting',
                percent: 100,
                downloadedBytes: downloaded,
                totalBytes: total,
                sha256Verified: true,
                message: 'Update installed. Restarting BLS School...',
              });
            }
          });

          await relaunch();
          return {
            success: true,
            status: 'restarting',
            message: 'Signed Windows update installed and relaunching.',
            verified: true,
          };
        }
      } catch (tauriErr) {
        console.warn('[Updater] Signed Tauri endpoint fallback to direct NSIS installer:', tauriErr);
      }
    }

    // Path B: Direct NSIS .exe download + SHA-256 verification + launch in Rust
    if (release?.download_url) {
      let unlisten: (() => void) | undefined;
      try {
        const verifiedUrl = assertHttpsReleaseUrl(release.download_url);
        const verifiedSha256 = normalizeAndValidateSha256(release.sha256);

        const { invoke } = await import('@tauri-apps/api/core');
        const { listen } = await import('@tauri-apps/api/event');

        unlisten = await listen<{
          downloaded_bytes: number;
          total_bytes: number | null;
          percent: number;
          stage: string;
        }>('updater-download-progress', (evt) => {
          const d = evt.payload;
          emit({
            stage: d.stage === 'launching' ? 'launching' : 'downloading',
            percent: d.percent,
            downloadedBytes: d.downloaded_bytes,
            totalBytes: d.total_bytes ?? undefined,
            message:
              d.stage === 'launching'
                ? 'SHA-256 verified. Launching Windows Setup...'
                : `Downloading setup (${d.percent}%)...`,
          });
        });

        emit({
          stage: 'connecting',
          percent: 2,
          downloadedBytes: 0,
          message: 'Connecting to release server...',
        });

        const safeVersion = sanitizeVersionForFilename(release.version);
        const filename = `BLS-School-Setup-${safeVersion}.exe`;
        const res = await invoke<{
          file_path: string;
          sha256: string;
          verified: boolean;
          launched: boolean;
        }>('download_and_launch_installer', {
          url: verifiedUrl,
          expectedSha256: verifiedSha256,
          filename,
        });

        emit({
          stage: 'completed',
          percent: 100,
          downloadedBytes: release.file_size_bytes || 0,
          totalBytes: release.file_size_bytes || undefined,
          sha256Verified: res.verified,
          message: res.verified
            ? 'Installer verified (SHA-256) and launched!'
            : 'Installer downloaded and launched!',
        });

        return {
          success: true,
          status: 'launching',
          message: 'Windows installer launched.',
          filePath: res.file_path,
          sha256: res.sha256,
          verified: res.verified,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emit({
          stage: 'error',
          percent: 0,
          downloadedBytes: 0,
          message: msg,
        });
        return {
          success: false,
          status: 'failed',
          message: msg,
        };
      } finally {
        unlisten?.();
      }
    }
  }

  // --- ANDROID NATIVE (CAPACITOR + ApkUpdaterPlugin) ---
  if (platform === 'android') {
    if (!release?.download_url) {
      return {
        success: false,
        status: 'failed',
        message: 'No APK download URL available for this release.',
      };
    }

    let listener: PluginListenerHandle | undefined;
    try {
      const verifiedUrl = assertHttpsReleaseUrl(release.download_url);
      const verifiedSha256 = normalizeAndValidateSha256(release.sha256);

      listener = await ApkUpdater.addListener('downloadProgress', (data) => {
        const stageMap: Record<string, UpdateInstallStage> = {
          connecting: 'connecting',
          downloading: 'downloading',
          verifying: 'verifying',
          installing: 'installing',
        };
        const stage = stageMap[data.stage] || 'downloading';
        emit({
          stage,
          percent: data.percent,
          downloadedBytes: data.downloadedBytes,
          totalBytes: data.totalBytes > 0 ? data.totalBytes : undefined,
          message:
            stage === 'verifying'
              ? 'Verifying APK SHA-256 checksum...'
              : stage === 'installing'
                ? 'Opening Android package installer...'
                : `Downloading APK (${data.percent}%)...`,
        });
      });

      emit({
        stage: 'connecting',
        percent: 2,
        downloadedBytes: 0,
        message: 'Preparing Android APK download...',
      });

      const res = await ApkUpdater.downloadAndInstallApk({
        url: verifiedUrl,
        expectedSha256: verifiedSha256,
        version: release.version,
      });

      if (res.status === 'permission_required') {
        emit({
          stage: 'permission_required',
          percent: 100,
          downloadedBytes: release.file_size_bytes || 0,
          sha256Verified: res.verified,
          message:
            res.message ||
            'Please enable "Allow from this source" in Android Settings, then tap Install Update again.',
        });
        return {
          success: false,
          status: 'permission_required',
          message:
            res.message ||
            'Unknown app sources permission required. Enable it in Settings and retry.',
          filePath: res.filePath,
          sha256: res.sha256,
          verified: res.verified,
        };
      }

      emit({
        stage: 'completed',
        percent: 100,
        downloadedBytes: release.file_size_bytes || 0,
        sha256Verified: res.verified,
        message: 'Android installer opened. Confirm installation to finish updating.',
      });

      return {
        success: true,
        status: 'installing' === res.status ? 'launching' : 'installed',
        message: 'Android package installer launched.',
        filePath: res.filePath,
        sha256: res.sha256,
        verified: res.verified,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit({
        stage: 'error',
        percent: 0,
        downloadedBytes: 0,
        message: msg,
      });
      return {
        success: false,
        status: 'failed',
        message: msg,
      };
    } finally {
      await listener?.remove();
    }
  }

  // --- WEB / PWA ---
  try {
    emit({
      stage: 'installing',
      percent: 60,
      downloadedBytes: 0,
      message: 'Applying latest PWA bundle...',
    });

    if (pwaApplyUpdateHook) {
      await pwaApplyUpdateHook(true);
      pwaUpdatePending = false;
      emit({
        stage: 'restarting',
        percent: 100,
        downloadedBytes: 0,
        message: 'Reloading updated web app...',
      });
      return {
        success: true,
        status: 'restarting',
        message: 'PWA Service Worker updated and reloading.',
      };
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    }

    if (release?.download_url && release.download_url !== '/') {
      const verifiedUrl = assertHttpsReleaseUrl(release.download_url);
      window.open(verifiedUrl, '_blank', 'noopener,noreferrer');
      return {
        success: true,
        status: 'browser_fallback',
        message: 'Opened release download in browser.',
      };
    }

    window.location.reload();
    return {
      success: true,
      status: 'restarting',
      message: 'Reloading application.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({ stage: 'error', percent: 0, downloadedBytes: 0, message: msg });
    return { success: false, status: 'failed', message: msg };
  }
}
