/**
 * Centralized, environment-aware Firebase configuration resolver.
 *
 * Phase 3 Foundation Rule:
 * - Does NOT switch the live application away from Supabase.
 * - Does NOT fall back to legacy demo project IDs (`bls-school-p2p` / `bls-school`).
 * - Supports explicit `production` (`bls-school-system`) and `staging` (`bls-essakhel-erp`)
 *   modes strictly via `import.meta.env` (never embeds private secrets).
 */

export type FirebaseEnvironment = 'production' | 'staging' | 'unknown';

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  databaseURL?: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export interface FirebaseRuntimeMeta {
  env: FirebaseEnvironment;
  projectId: string;
  vapidKeyConfigured: boolean;
  appCheckSiteKeyConfigured: boolean;
  cloudApiBaseUrl: string;
  stagingSdkEnabled: boolean;
  isConfigured: boolean;
  warnings: string[];
}

export const KNOWN_FIREBASE_PROJECTS = {
  productionLegacy: 'bls-school-system',
  stagingTarget: 'bls-essakhel-erp',
  deprecatedDemoIds: new Set(['bls-school-p2p', 'bls-school']),
} as const;

export const STAGING_PROJECT_IDENTIFIERS = {
  projectId: 'bls-essakhel-erp',
  projectNumber: '84408735923',
  displayName: 'BLS Essakhel ERP',
  webAppId: '1:84408735923:web:45b8c8970e0abb1c33b8c6',
  androidAppId: '1:84408735923:android:de897b0f7ef9d1fe33b8c6',
  androidPackageName: 'com.bls.school.management',
} as const;

function readEnv(key: string): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const val = env?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

export function isTestRuntime(): boolean {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return Boolean(
    env?.VITEST ||
      (typeof process !== 'undefined' && (process.env?.VITEST || process.env?.NODE_ENV === 'test'))
  );
}

/**
 * Resolves the active Firebase client config purely from environment variables.
 * Returns `null` when required fields (`apiKey`, `projectId`, `appId`) are missing.
 */
export function resolveFirebaseClientConfig(): FirebaseClientConfig | null {
  const apiKey = readEnv('VITE_FIREBASE_API_KEY');
  const projectId = readEnv('VITE_FIREBASE_PROJECT_ID');
  const appId = readEnv('VITE_FIREBASE_APP_ID');
  if (!apiKey || !projectId || !appId) {
    return null;
  }

  const authDomain = readEnv('VITE_FIREBASE_AUTH_DOMAIN') || `${projectId}.firebaseapp.com`;
  const databaseURL = readEnv('VITE_FIREBASE_DATABASE_URL') || undefined;
  const storageBucket =
    readEnv('VITE_FIREBASE_STORAGE_BUCKET') || `${projectId}.firebasestorage.app`;
  const messagingSenderId = readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID');
  const measurementId = readEnv('VITE_FIREBASE_MEASUREMENT_ID') || undefined;

  return {
    apiKey,
    authDomain,
    ...(databaseURL ? { databaseURL } : {}),
    projectId,
    storageBucket,
    messagingSenderId,
    appId,
    ...(measurementId ? { measurementId } : {}),
  };
}

export function resolveFirebaseEnvironment(projectId?: string): FirebaseEnvironment {
  const explicit = readEnv('VITE_FIREBASE_ENV').toLowerCase();
  if (explicit === 'staging') return 'staging';
  if (explicit === 'production') return 'production';
  if (projectId === KNOWN_FIREBASE_PROJECTS.stagingTarget) return 'staging';
  if (projectId === KNOWN_FIREBASE_PROJECTS.productionLegacy) return 'production';
  return 'unknown';
}

export function getFirebaseRuntimeMeta(
  configOverride?: FirebaseClientConfig | null
): FirebaseRuntimeMeta {
  const config = configOverride !== undefined ? configOverride : resolveFirebaseClientConfig();
  const projectId = config?.projectId || '';
  const env = resolveFirebaseEnvironment(projectId);
  const warnings: string[] = [];

  if (!config) {
    warnings.push('Firebase client environment variables are incomplete.');
  } else if (KNOWN_FIREBASE_PROJECTS.deprecatedDemoIds.has(projectId)) {
    warnings.push(`Deprecated demo Firebase project ID detected: ${projectId}`);
  }

  const vapidKey = readEnv('VITE_FIREBASE_VAPID_KEY');
  if (!vapidKey) {
    warnings.push('VITE_FIREBASE_VAPID_KEY is not configured; Web Push registration is disabled.');
  }

  const appCheckSiteKey = readEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY');
  const cloudApiBaseUrl = readEnv('VITE_CLOUD_API_BASE_URL');
  const stagingSdkEnabled = readEnv('VITE_ENABLE_FIREBASE_STAGING_SDK').toLowerCase() === 'true';

  return {
    env,
    projectId,
    vapidKeyConfigured: Boolean(vapidKey),
    appCheckSiteKeyConfigured: Boolean(appCheckSiteKey),
    cloudApiBaseUrl,
    stagingSdkEnabled,
    isConfigured: Boolean(config),
    warnings,
  };
}
