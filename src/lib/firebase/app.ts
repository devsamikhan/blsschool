/**
 * Lazy singleton Firebase App initializer for the centralized Option C SDK layer.
 *
 * Uses a dedicated app name (`bls-erp-foundation`) by default when initialized alongside
 * legacy `p2p/firebaseConfig.ts` so coexistence never triggers duplicate-app collisions.
 */

import { initializeApp, getApps, deleteApp, type FirebaseApp } from 'firebase/app';
import {
  resolveFirebaseClientConfig,
  isTestRuntime,
  type FirebaseClientConfig,
} from './config';

export const BLS_FIREBASE_APP_NAME = 'bls-erp-foundation';

let cachedApp: FirebaseApp | null = null;

export function isFirebaseSdkConfigured(): boolean {
  if (isTestRuntime()) return false;
  return resolveFirebaseClientConfig() !== null;
}

export function getFirebaseFoundationApp(
  configOverride?: FirebaseClientConfig,
  appName: string = BLS_FIREBASE_APP_NAME
): FirebaseApp | null {
  if (!configOverride && isTestRuntime()) {
    return null;
  }

  const config = configOverride ?? resolveFirebaseClientConfig();
  if (!config) {
    return null;
  }

  const existing = getApps().find((a) => a.name === appName);
  if (existing) {
    cachedApp = existing;
    return existing;
  }

  cachedApp = initializeApp(config, appName);
  return cachedApp;
}

export async function resetFirebaseFoundationApp(
  appName: string = BLS_FIREBASE_APP_NAME
): Promise<void> {
  const existing = getApps().find((a) => a.name === appName);
  const clearCache = existing !== undefined && cachedApp === existing;
  if (existing) {
    await deleteApp(existing);
  }
  if (clearCache) {
    cachedApp = null;
  }
}
