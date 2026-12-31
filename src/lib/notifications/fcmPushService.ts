/**
 * fcmPushService.ts
 * ============================================================
 * Real Firebase Cloud Messaging (FCM) background push service
 * for sleeping/killed Android phones (Capacitor) & Web/PWA.
 *
 * Gracefully no-ops when Firebase credentials / google-services.json
 * are not configured yet (never breaks offline mode or Gradle builds).
 * ============================================================
 */

import { Capacitor } from '@capacitor/core';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { getActiveTenantId } from '@/lib/saas/tenantManager';
import { triggerParentPushNotification } from '@/lib/notifications/pushNotifier';
import type { User } from '@/types';

const REGISTERED_TOKEN_KEY = 'bls_fcm_registered_token_v1';
const HIGH_PRIORITY_CHANNEL_ID = 'bls_alerts';

const DEMO_KEY_PATTERNS = ['Placeholder', 'DemoKey', '123456789012', 'abcdef123456'];

/**
 * Returns true only when real non-placeholder Firebase web credentials are configured in `.env`.
 */
export function isRealFirebaseWebConfigured(): boolean {
  const apiKey = String(import.meta.env.VITE_FIREBASE_API_KEY || '').trim();
  const projectId = String(import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  const senderId = String(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
  if (!apiKey || !projectId || !senderId) return false;
  return !DEMO_KEY_PATTERNS.some((pat) => apiKey.includes(pat) || senderId.includes(pat));
}

function getSavedToken(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(REGISTERED_TOKEN_KEY) : null;
  } catch {
    return null;
  }
}

function saveToken(token: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (token) localStorage.setItem(REGISTERED_TOKEN_KEY, token);
    else localStorage.removeItem(REGISTERED_TOKEN_KEY);
  } catch {
    // Ignore storage quota errors
  }
}

async function syncTokenToBackend(params: {
  tenantId: string;
  userId: string;
  userRole: string;
  platform: 'android' | 'web';
  token: string;
}): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  const sb = getSupabaseClient();
  if (!sb) return false;
  try {
    const { data, error } = await sb.functions.invoke('bls-push', {
      body: {
        action: 'register',
        tenantId: params.tenantId,
        userId: params.userId,
        userRole: params.userRole,
        platform: params.platform,
        token: params.token,
        deviceLabel:
          typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 100) : params.platform,
      },
    });
    if (error || !data?.ok) return false;
    saveToken(params.token);
    return true;
  } catch {
    return false;
  }
}

let activeNativeListenersInitialized = false;
let activePushUser: { id: string; role: string; tenantId: string } | null = null;
let webOnMessageUnsubscribe: (() => void) | null = null;

/**
 * Allows only safe same-origin relative redirect paths (blocks `//evil.com`, `/\\evil.com`, javascript:, https://).
 */
export function isSafePushRedirectUrl(url?: string | null): boolean {
  if (typeof url !== 'string') return false;
  return url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
}

/**
 * Registers the current device for high-priority background FCM notifications.
 * Safe to call after login — skips cleanly if Firebase is not yet configured.
 */
export async function registerDevicePushToken(user: Pick<User, 'id' | 'role' | 'tenantId'>): Promise<{
  registered: boolean;
  platform: 'android' | 'web' | 'none';
  reason?: string;
}> {
  if (!user?.id || typeof window === 'undefined') {
    return { registered: false, platform: 'none', reason: 'no_user' };
  }
  const tenantId = user.tenantId || getActiveTenantId();
  activePushUser = { id: user.id, role: user.role || 'parent', tenantId };

  // 1. Native Android (Capacitor Push Notifications + FCM)
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      const { PushNotifications } = await import('@capacitor/push-notifications');

      // High-importance channel wakes sleeping Android screens & plays default alert sound
      await PushNotifications.createChannel({
        id: HIGH_PRIORITY_CHANNEL_ID,
        name: 'BLS School Alerts',
        description: 'Arrival, absent, fee, and urgent school alerts',
        importance: 5,
        visibility: 1,
        sound: 'default',
        vibration: true,
        lights: true,
      }).catch(() => {});

      const permStatus = await PushNotifications.requestPermissions();
      if (permStatus.receive !== 'granted') {
        return { registered: false, platform: 'android', reason: 'permission_denied' };
      }

      if (!activeNativeListenersInitialized) {
        activeNativeListenersInitialized = true;
        await PushNotifications.addListener('registration', (token) => {
          const currentUser = activePushUser;
          if (!currentUser?.id) return;
          void syncTokenToBackend({
            tenantId: currentUser.tenantId,
            userId: currentUser.id,
            userRole: currentUser.role,
            platform: 'android',
            token: token.value,
          });
        });
        await PushNotifications.addListener('registrationError', (err) => {
          console.warn('[FCM] Native registration skipped/unavailable:', err?.error || err);
        });
        await PushNotifications.addListener('pushNotificationReceived', (notification) => {
          triggerParentPushNotification({
            title: notification.title || 'BLS School Notice',
            message: notification.body || 'New update received.',
            type:
              (notification.data?.type as
                | 'absent'
                | 'fee'
                | 'homework'
                | 'result'
                | 'general'
                | undefined) || 'general',
          });
        });
        await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
          const url = action.notification?.data?.url || '/parent/dashboard';
          if (typeof window !== 'undefined' && isSafePushRedirectUrl(url)) {
            window.location.assign(url);
          }
        });
      }

      await PushNotifications.register();
      return { registered: true, platform: 'android' };
    } catch (err) {
      console.warn('[FCM] Native Android push unavailable (check google-services.json):', err);
      return { registered: false, platform: 'android', reason: 'native_not_configured' };
    }
  }

  // 2. Web / PWA (Firebase Messaging Web Push)
  if (!isRealFirebaseWebConfigured()) {
    return { registered: false, platform: 'web', reason: 'firebase_web_not_configured' };
  }
  const vapidKey = String(import.meta.env.VITE_FIREBASE_VAPID_KEY || '').trim();
  if (!vapidKey) {
    return { registered: false, platform: 'web', reason: 'missing_vapid_key' };
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    return { registered: false, platform: 'web', reason: 'unsupported' };
  }

  try {
    const permission =
      window.Notification.permission === 'granted'
        ? 'granted'
        : await window.Notification.requestPermission();
    if (permission !== 'granted') {
      return { registered: false, platform: 'web', reason: 'permission_denied' };
    }

    const { app } = await import('@/lib/p2p/firebaseConfig');
    const { getMessaging, getToken, onMessage, isSupported } = await import('firebase/messaging');
    if (!(await isSupported())) {
      return { registered: false, platform: 'web', reason: 'fcm_web_unsupported' };
    }

    const swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: swReg,
    });
    if (!token) {
      return { registered: false, platform: 'web', reason: 'empty_token' };
    }

    if (webOnMessageUnsubscribe) {
      webOnMessageUnsubscribe();
      webOnMessageUnsubscribe = null;
    }
    webOnMessageUnsubscribe = onMessage(messaging, (payload) => {
      triggerParentPushNotification({
        title: payload.notification?.title || payload.data?.title || 'BLS School Notice',
        message: payload.notification?.body || payload.data?.body || '',
        type:
          (payload.data?.type as
            | 'absent'
            | 'fee'
            | 'homework'
            | 'result'
            | 'general'
            | undefined) || 'general',
      });
    });

    const synced = await syncTokenToBackend({
      tenantId,
      userId: user.id,
      userRole: user.role || 'parent',
      platform: 'web',
      token,
    });
    return { registered: synced, platform: 'web' };
  } catch (err) {
    console.warn('[FCM] Web push registration skipped:', err);
    return { registered: false, platform: 'web', reason: 'web_register_failed' };
  }
}

/**
 * Deactivates the current device's push token on logout so shared phones
 * never leak notifications to the next signed-in user.
 */
export async function unregisterDevicePushToken(tenantId?: string | null): Promise<void> {
  activePushUser = null;
  if (webOnMessageUnsubscribe) {
    webOnMessageUnsubscribe();
    webOnMessageUnsubscribe = null;
  }
  const token = getSavedToken();
  if (!token) return;
  saveToken(null);
  if (!isSupabaseConfigured()) return;
  const sb = getSupabaseClient();
  if (!sb) return;
  try {
    await sb.functions.invoke('bls-push', {
      body: {
        action: 'unregister',
        tenantId: tenantId || getActiveTenantId(),
        token,
      },
    });
  } catch {
    // Non-critical cleanup on logout
  }
}

export interface DispatchBackgroundPushParams {
  tenantId?: string;
  studentId?: string;
  userIds?: string[];
  title: string;
  body: string;
  type?: 'absent' | 'fee' | 'homework' | 'result' | 'general';
  urgent?: boolean;
  url?: string;
}

/**
 * Non-blocking dispatch to Supabase Edge Function `bls-push` (FCM HTTP v1).
 * Never throws or blocks offline writes (attendance scanning / fee receipts).
 */
export function dispatchBackgroundPushNotification(params: DispatchBackgroundPushParams): void {
  if (!isSupabaseConfigured()) return;
  if (!params.studentId && (!params.userIds || params.userIds.length === 0)) return;
  const sb = getSupabaseClient();
  if (!sb) return;

  void sb.functions
    .invoke('bls-push', {
      body: {
        action: 'send',
        tenantId: params.tenantId || getActiveTenantId(),
        studentId: params.studentId,
        userIds: params.userIds,
        title: params.title,
        body: params.body,
        type: params.type || 'general',
        urgent: Boolean(params.urgent || params.type === 'absent' || params.type === 'fee'),
        url: params.url || '/parent/dashboard',
      },
    })
    .catch(() => {
      // Non-critical: in-app Realtime notification is already persisted
    });
}
