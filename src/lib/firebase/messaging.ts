/**
 * Firebase Cloud Messaging (Web Push) client helper (Option C foundation).
 *
 * Existing production push flow in `src/lib/notifications/fcmPushService.ts` remains
 * untouched and active until Phase 12 cutover.
 */

import { isSupported, getMessaging, type Messaging } from 'firebase/messaging';
import { getFirebaseFoundationApp } from './app';
import { getFirebaseRuntimeMeta } from './config';

let cachedMessaging: Messaging | null = null;

export async function getFirebaseFoundationMessaging(): Promise<Messaging | null> {
  if (typeof window === 'undefined') return null;
  const app = getFirebaseFoundationApp();
  if (!app) return null;

  const supported = await isSupported().catch(() => false);
  if (!supported) return null;

  if (!cachedMessaging || cachedMessaging.app.name !== app.name) {
    cachedMessaging = getMessaging(app);
  }
  return cachedMessaging;
}

export function isWebFcmVapidReady(): boolean {
  return getFirebaseRuntimeMeta().vapidKeyConfigured;
}
