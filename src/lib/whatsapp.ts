/**
 * Canonical Cross-Platform WhatsApp Launcher & URL Builder.
 *
 * Routing matrix:
 * - `desktop-tauri` (Windows EXE / Tauri v2):
 *     ALWAYS routes to WhatsApp Web (`https://web.whatsapp.com/send?...`) in the user's
 *     default external browser via `@tauri-apps/plugin-shell` `open()`.
 *     Never relies on WebView2 `window.open('https://wa.me/...')` which is blocked or blank.
 * - `android-tauri` (Capacitor Android APK):
 *     Routes to `https://api.whatsapp.com/send?...` so Android App Links open the native
 *     WhatsApp / WhatsApp Business app directly without blank error pages if uninstalled.
 *     Exposes `nativeSchemeUrl` (`whatsapp://send?...`) for callers that explicitly need it.
 * - `mobile-web`:
 *     Routes to `https://api.whatsapp.com/send?...` (opens native WhatsApp app or web fallback).
 * - `desktop-web`:
 *     Routes to `https://web.whatsapp.com/send?...` directly in a new tab.
 *
 * Security:
 * - Strictly allowlists schemes/hosts (`https://web.whatsapp.com`, `https://api.whatsapp.com`,
 *   `https://wa.me`, `whatsapp://send`). Rejects `javascript:`, `file:`, `data:`, `http://`,
 *   embedded credentials, and arbitrary external hosts to prevent open redirects.
 * - Strictly URL-encodes message text with `encodeURIComponent`.
 * - Never logs message bodies or credentials.
 */

import type { MouseEvent as ReactMouseEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import { toast } from 'sonner';
import { normalizeWaDigits } from '@/lib/phoneUtils';

export type WhatsAppPlatform =
  | 'desktop-tauri'
  | 'android-tauri'
  | 'mobile-web'
  | 'desktop-web';

export interface BuildWhatsAppUrlsOptions {
  phone?: string | null;
  message?: string;
  preferWeb?: boolean;
  platform?: WhatsAppPlatform;
}

export interface WhatsAppUrlSet {
  platform: WhatsAppPlatform;
  phoneDigits: string;
  isPhoneValid: boolean;
  hasInputPhone: boolean;
  primaryUrl: string;
  webUrl: string;
  apiUrl: string;
  waMeUrl: string;
  nativeSchemeUrl: string;
}

export interface OpenWhatsAppOptions {
  phone?: string | null;
  message?: string;
  recipientName?: string;
  preferWeb?: boolean;
  fallbackCopy?: boolean;
  requirePhone?: boolean;
  silent?: boolean;
  platformOverride?: WhatsAppPlatform;
}

export type OpenWhatsAppMethod =
  | 'tauri-shell'
  | 'android-intent'
  | 'window-open'
  | 'clipboard-fallback'
  | 'blocked-invalid-phone'
  | 'failed';

export interface OpenWhatsAppResult {
  opened: boolean;
  method: OpenWhatsAppMethod;
  url: string;
  platform: WhatsAppPlatform;
  phoneDigits: string;
  copiedFallback: boolean;
  reason?: string;
}

const ALLOWED_HTTPS_HOSTS = new Set([
  'web.whatsapp.com',
  'api.whatsapp.com',
  'wa.me',
]);

const MOBILE_UA_RE = /android|iphone|ipad|ipod|windows phone|mobile/i;
const ANDROID_UA_RE = /android/i;

/**
 * Detects the active runtime platform for WhatsApp routing.
 */
export function detectWhatsAppPlatform(): WhatsAppPlatform {
  const hasTauri =
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

  if (hasTauri) {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    return ANDROID_UA_RE.test(ua) ? 'android-tauri' : 'desktop-tauri';
  }

  try {
    if (
      typeof Capacitor?.isNativePlatform === 'function' &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android'
    ) {
      return 'android-tauri';
    }
  } catch {
    /* ignore non-Capacitor runtimes */
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (MOBILE_UA_RE.test(ua)) {
    return 'mobile-web';
  }

  return 'desktop-web';
}

export function isDesktopWhatsAppPlatform(
  platform: WhatsAppPlatform = detectWhatsAppPlatform()
): boolean {
  return platform === 'desktop-tauri' || platform === 'desktop-web';
}

/**
 * Normalizes a phone number into digits-only international WhatsApp format (`923xxxxxxxxx`).
 * Enforces E.164 length bounds (10–15 digits) so truncated or junk numbers are rejected cleanly.
 */
export function normalizeWhatsAppPhone(raw?: string | null): string {
  const digits = normalizeWaDigits(raw);
  if (!digits) return '';
  if (digits.length < 10 || digits.length > 15) return '';
  if (!/^\d+$/.test(digits)) return '';
  return digits;
}

/**
 * Strictly validates that a URL targets an approved WhatsApp endpoint.
 * Prevents open redirects and blocks dangerous schemes (`javascript:`, `file:`, `data:`, etc.).
 */
export function isAllowedWhatsAppUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) {
    return false;
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  if (protocol === 'whatsapp:') {
    // Only allow `whatsapp://send`
    return hostname === 'send';
  }

  if (protocol === 'https:') {
    return ALLOWED_HTTPS_HOSTS.has(hostname);
  }

  return false;
}

/**
 * Builds canonical WhatsApp URLs for every target runtime and returns the platform-optimal `primaryUrl`.
 */
export function buildWhatsAppUrls(options: BuildWhatsAppUrlsOptions = {}): WhatsAppUrlSet {
  const platform = options.platform ?? detectWhatsAppPlatform();
  const rawPhone = typeof options.phone === 'string' ? options.phone.trim() : '';
  const hasInputPhone = rawPhone.length > 0;
  const phoneDigits = normalizeWhatsAppPhone(rawPhone);
  const isPhoneValid = phoneDigits.length > 0;
  const rawMessage = typeof options.message === 'string' ? options.message : '';
  const hasMessage = rawMessage.length > 0;
  const encodedText = hasMessage ? encodeURIComponent(rawMessage) : '';

  const queryParts: string[] = [];
  if (isPhoneValid) {
    queryParts.push(`phone=${phoneDigits}`);
  }
  if (hasMessage) {
    queryParts.push(`text=${encodedText}`);
  }
  const queryString = queryParts.length > 0 ? `?${queryParts.join('&')}` : '';

  const webUrl = queryString
    ? `https://web.whatsapp.com/send${queryString}`
    : 'https://web.whatsapp.com/';

  const apiUrl = queryString
    ? `https://api.whatsapp.com/send${queryString}`
    : 'https://api.whatsapp.com/';

  const waMeUrl = isPhoneValid
    ? hasMessage
      ? `https://wa.me/${phoneDigits}?text=${encodedText}`
      : `https://wa.me/${phoneDigits}`
    : hasMessage
      ? `https://wa.me/?text=${encodedText}`
      : 'https://wa.me/';

  const nativeSchemeUrl = queryString
    ? `whatsapp://send${queryString}`
    : 'whatsapp://send';

  const useWeb = Boolean(options.preferWeb) || isDesktopWhatsAppPlatform(platform);
  const primaryUrl = useWeb ? webUrl : apiUrl;

  return {
    platform,
    phoneDigits,
    isPhoneValid,
    hasInputPhone,
    primaryUrl,
    webUrl,
    apiUrl,
    waMeUrl,
    nativeSchemeUrl,
  };
}

/**
 * Returns a concise, platform-accurate tooltip/action label for WhatsApp buttons.
 */
export function getWhatsAppActionLabel(
  action = 'Open in',
  platform: WhatsAppPlatform = detectWhatsAppPlatform()
): string {
  const target = isDesktopWhatsAppPlatform(platform) ? 'WhatsApp Web' : 'WhatsApp App';
  return `${action} ${target}`.trim();
}

async function copyMessageFallback(message: string): Promise<boolean> {
  if (!message) return false;
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(message);
    return true;
  } catch {
    return false;
  }
}

async function openViaTauriShell(url: string): Promise<boolean> {
  if (!isAllowedWhatsAppUrl(url)) {
    return false;
  }
  try {
    const shell = await import('@tauri-apps/plugin-shell');
    if (typeof shell?.open !== 'function') {
      return false;
    }
    await shell.open(url);
    return true;
  } catch (err) {
    console.warn('[WhatsApp] Tauri shell open failed:', err instanceof Error ? err.message : 'unknown');
    return false;
  }
}

function openViaWindowOpen(url: string): boolean {
  if (!isAllowedWhatsAppUrl(url)) {
    return false;
  }
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }
  try {
    // Per HTML Living Standard, passing `noopener` in windowFeatures forces browsers to return `null`
    // even when the tab opened — breaking popup-blocker detection. Sever `opener` immediately instead.
    const win = window.open(url, '_blank');
    if (win) {
      try {
        win.opener = null;
      } catch {
        /* cross-origin opener assignment may throw in some browsers */
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Cross-platform WhatsApp launcher with:
 * - External default browser launch to WhatsApp Web on Windows EXE (`desktop-tauri`)
 * - Native WhatsApp app link launch on Android APK (`android-tauri`) & mobile web
 * - Safe popup-blocked / error clipboard fallback
 * - Clear non-destructive toast feedback for missing/invalid phone numbers
 * - Strict URL allowlist check before launching
 */
export async function openWhatsApp(
  options: OpenWhatsAppOptions = {}
): Promise<OpenWhatsAppResult> {
  const {
    phone,
    message = '',
    recipientName,
    preferWeb,
    fallbackCopy = true,
    requirePhone = false,
    silent = false,
    platformOverride,
  } = options;

  const urls = buildWhatsAppUrls({
    phone,
    message,
    preferWeb,
    platform: platformOverride,
  });

  const who = recipientName?.trim() ? ` for ${recipientName.trim()}` : '';

  // Block cleanly if phone is explicitly required and missing/invalid
  if (requirePhone && !urls.isPhoneValid) {
    const copiedFallback = fallbackCopy && message ? await copyMessageFallback(message) : false;
    if (!silent) {
      const reason = urls.hasInputPhone
        ? `Invalid WhatsApp number${who}.`
        : `No valid WhatsApp number found${who}.`;
      toast.warning(
        copiedFallback ? `${reason} Message copied to clipboard.` : reason
      );
    }
    return {
      opened: false,
      method: 'blocked-invalid-phone',
      url: '',
      platform: urls.platform,
      phoneDigits: '',
      copiedFallback,
      reason: urls.hasInputPhone ? 'invalid_phone' : 'missing_phone',
    };
  }

  // Warn clearly when a phone value was supplied but failed validation, then open message-only picker
  if (urls.hasInputPhone && !urls.isPhoneValid && !silent) {
    const target = isDesktopWhatsAppPlatform(urls.platform) ? 'WhatsApp Web' : 'WhatsApp';
    toast.warning(
      `Invalid WhatsApp number${who}. Opening ${target} so you can select the recipient manually.`
    );
  }

  const targetUrl = urls.primaryUrl;
  if (!isAllowedWhatsAppUrl(targetUrl)) {
    const copiedFallback = fallbackCopy && message ? await copyMessageFallback(message) : false;
    if (!silent) {
      toast.error(
        copiedFallback
          ? 'Blocked unsafe WhatsApp URL. Message copied to clipboard.'
          : 'Blocked unsafe WhatsApp URL.'
      );
    }
    return {
      opened: false,
      method: 'failed',
      url: '',
      platform: urls.platform,
      phoneDigits: urls.phoneDigits,
      copiedFallback,
      reason: 'disallowed_url',
    };
  }

  // 1) Tauri Desktop EXE -> always open WhatsApp Web in default external Windows browser
  if (urls.platform === 'desktop-tauri') {
    const openedShell = await openViaTauriShell(targetUrl);
    if (openedShell) {
      return {
        opened: true,
        method: 'tauri-shell',
        url: targetUrl,
        platform: urls.platform,
        phoneDigits: urls.phoneDigits,
        copiedFallback: false,
      };
    }

    // Fallback to window.open if shell plugin unavailable
    const openedWin = openViaWindowOpen(targetUrl);
    if (openedWin) {
      return {
        opened: true,
        method: 'window-open',
        url: targetUrl,
        platform: urls.platform,
        phoneDigits: urls.phoneDigits,
        copiedFallback: false,
      };
    }

    const copiedFallback = fallbackCopy && message ? await copyMessageFallback(message) : false;
    if (!silent) {
      toast.error(
        copiedFallback
          ? 'Could not launch WhatsApp Web in browser. Message copied to clipboard.'
          : 'Could not launch WhatsApp Web in browser.'
      );
    }
    return {
      opened: false,
      method: copiedFallback ? 'clipboard-fallback' : 'failed',
      url: targetUrl,
      platform: urls.platform,
      phoneDigits: urls.phoneDigits,
      copiedFallback,
      reason: 'desktop_open_failed',
    };
  }

  // 2) Android APK (Capacitor) -> launch api.whatsapp.com App Link to open native WhatsApp app
  if (urls.platform === 'android-tauri') {
    const openedIntent = openViaWindowOpen(targetUrl);
    if (openedIntent) {
      return {
        opened: true,
        method: 'android-intent',
        url: targetUrl,
        platform: urls.platform,
        phoneDigits: urls.phoneDigits,
        copiedFallback: false,
      };
    }

    const copiedFallback = fallbackCopy && message ? await copyMessageFallback(message) : false;
    if (!silent) {
      toast.error(
        copiedFallback
          ? 'Could not open WhatsApp app. Message copied to clipboard.'
          : 'Could not open WhatsApp app.'
      );
    }
    return {
      opened: false,
      method: copiedFallback ? 'clipboard-fallback' : 'failed',
      url: targetUrl,
      platform: urls.platform,
      phoneDigits: urls.phoneDigits,
      copiedFallback,
      reason: 'android_intent_failed',
    };
  }

  // 3) Standard Web / PWA (desktop-web & mobile-web)
  const openedWin = openViaWindowOpen(targetUrl);
  if (openedWin) {
    return {
      opened: true,
      method: 'window-open',
      url: targetUrl,
      platform: urls.platform,
      phoneDigits: urls.phoneDigits,
      copiedFallback: false,
    };
  }

  const copiedFallback = fallbackCopy && message ? await copyMessageFallback(message) : false;
  if (!silent) {
    toast.warning(
      copiedFallback
        ? 'Pop-up blocked — message copied to clipboard. Please allow pop-ups to open WhatsApp.'
        : 'Pop-up blocked by browser. Please allow pop-ups to open WhatsApp.'
    );
  }
  return {
    opened: false,
    method: copiedFallback ? 'clipboard-fallback' : 'failed',
    url: targetUrl,
    platform: urls.platform,
    phoneDigits: urls.phoneDigits,
    copiedFallback,
    reason: 'popup_blocked',
  };
}

/**
 * Convenience click handler for `<a href={urls.primaryUrl}>` elements so that:
 * - Tauri Desktop EXE intercepts the click and opens WhatsApp Web in the external browser
 * - Android/Web still get proper routing + popup-blocked fallback
 * - Accessibility / right-click "Copy link" remain valid.
 */
export function handleWhatsAppLinkClick(
  event: Pick<ReactMouseEvent<HTMLElement>, 'preventDefault' | 'stopPropagation'>,
  options: OpenWhatsAppOptions & { stopPropagation?: boolean }
): void {
  event.preventDefault();
  if (options.stopPropagation) {
    event.stopPropagation();
  }
  void openWhatsApp(options);
}
