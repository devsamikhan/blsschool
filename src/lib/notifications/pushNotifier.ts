import { toast } from 'sonner';

const PUSH_PREF_KEY = 'bls_parent_push_enabled_v1';

/**
 * Check whether browser/OS Notification API is available in the current runtime.
 */
export function isPushSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/**
 * Read persisted push preference for Parent/App alerts.
 */
export function getPushEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  const saved = window.localStorage.getItem(PUSH_PREF_KEY);
  return saved === null ? true : saved === 'true';
}

/**
 * Persist push preference toggle.
 */
export function setPushEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(PUSH_PREF_KEY, String(enabled));
}

/**
 * Request Web/OS notification permission safely across web, Tauri WebView2, and Android.
 */
export async function requestPushPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (!isPushSupported()) return 'unsupported';
  try {
    if (window.Notification.permission === 'granted') return 'granted';
    const result = await window.Notification.requestPermission();
    return result;
  } catch {
    return 'unsupported';
  }
}

let cachedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!cachedAudioCtx || cachedAudioCtx.state === 'closed') {
    cachedAudioCtx = new AudioCtx();
  }
  if (cachedAudioCtx.state === 'suspended') {
    cachedAudioCtx.resume().catch(() => {
      // Ignore audio context restrictions prior to user gesture
    });
  }
  return cachedAudioCtx;
}

/**
 * Play a subtle dual-tone alert chime using Web Audio API without external assets.
 */
export function playNotificationChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.11);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.33);
  } catch {
    // Ignore audio context restrictions prior to user gesture
  }
}

export interface ParentPushPayload {
  title: string;
  message: string;
  type?: 'absent' | 'fee' | 'homework' | 'result' | 'general';
}

/**
 * Fire an immediate push notification: native OS/browser Notification (when granted)
 * + high-priority interactive Sonner toast + alert chime.
 */
export function triggerParentPushNotification(payload: ParentPushPayload): void {
  if (!getPushEnabled()) return;

  const isUrgent = payload.type === 'absent' || payload.type === 'fee';
  if (isUrgent) {
    toast.warning(payload.title, {
      description: payload.message,
      duration: 8000,
    });
  } else {
    toast.info(payload.title, {
      description: payload.message,
      duration: 6000,
    });
  }

  playNotificationChime();

  if (isPushSupported() && window.Notification.permission === 'granted') {
    const tag = `bls-${payload.type || 'general'}-${Date.now()}`;
    const options: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
      body: payload.message,
      icon: '/android-chrome-192x192.png',
      badge: '/android-chrome-192x192.png',
      tag,
      renotify: true,
      requireInteraction: isUrgent,
      vibrate: isUrgent ? [250, 120, 250] : [150, 80, 150],
      data: { url: '/parent/dashboard' },
    };
    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.ready) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(payload.title, options))
        .catch(() => {
          try {
            new window.Notification(payload.title, options);
          } catch {
            // Fallback toast already shown above
          }
        });
    } else {
      try {
        new window.Notification(payload.title, options);
      } catch {
        // Fallback toast already shown above
      }
    }
  }
}
