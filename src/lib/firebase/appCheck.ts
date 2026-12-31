/**
 * Firebase App Check initialization helper (Option C foundation).
 *
 * Safely no-ops when:
 * - Running in Vitest/Node
 * - `VITE_FIREBASE_APP_CHECK_SITE_KEY` is unset
 * - Running inside Tauri Desktop WebView2 (reCAPTCHA v3 attestation is web-origin scoped;
 *   desktop uses Ed25519 device-bound activation headers instead — see Risk R-10).
 */

import { initializeAppCheck, ReCaptchaV3Provider, type AppCheck } from 'firebase/app-check';
import { getFirebaseFoundationApp } from './app';
import { isTestRuntime } from './config';

let cachedAppCheck: AppCheck | null = null;

function isTauriDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

export function getFirebaseFoundationAppCheck(): AppCheck | null {
  if (typeof window === 'undefined' || isTestRuntime() || isTauriDesktop()) {
    return null;
  }
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const siteKey = env?.VITE_FIREBASE_APP_CHECK_SITE_KEY?.trim() || '';
  if (!siteKey) {
    return null;
  }
  const app = getFirebaseFoundationApp();
  if (!app) return null;

  if (!cachedAppCheck) {
    cachedAppCheck = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }
  return cachedAppCheck;
}
