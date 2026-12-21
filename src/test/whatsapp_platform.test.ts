import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  shellOpen: vi.fn(async () => undefined),
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-shell', () => ({
  open: mocks.shellOpen,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: mocks.isNativePlatform,
    getPlatform: mocks.getPlatform,
  },
}));

vi.mock('sonner', () => ({
  toast: {
    warning: mocks.toastWarning,
    error: mocks.toastError,
    success: mocks.toastSuccess,
  },
}));

import {
  buildWhatsAppUrls,
  detectWhatsAppPlatform,
  getWhatsAppActionLabel,
  isAllowedWhatsAppUrl,
  normalizeWhatsAppPhone,
  openWhatsApp,
} from '@/lib/whatsapp';
import {
  buildWhatsAppReminderMessage,
  buildWhatsAppReminderUrl,
} from '@/lib/financeEngine';

describe('Cross-Platform WhatsApp Architecture (whatsapp.ts)', () => {
  const originalUserAgent = navigator.userAgent;
  const originalClipboard = navigator.clipboard;

  function setUserAgent(ua: string) {
    Object.defineProperty(navigator, 'userAgent', {
      value: ua,
      configurable: true,
    });
  }

  function clearTauriGlobals() {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete (window as unknown as Record<string, unknown>).__TAURI__;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearTauriGlobals();
    mocks.isNativePlatform.mockReturnValue(false);
    mocks.getPlatform.mockReturnValue('web');
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0');
  });

  afterEach(() => {
    clearTauriGlobals();
    setUserAgent(originalUserAgent);
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  describe('normalizeWhatsAppPhone', () => {
    it('normalizes Pakistani mobile variants into 923xxxxxxxxx digits', () => {
      expect(normalizeWhatsAppPhone('0300-1234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('03001234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('+92 300 1234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('00923001234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('3001234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('+9203001234567')).toBe('923001234567');
      expect(normalizeWhatsAppPhone('(0321) 555-6677')).toBe('923215556677');
    });

    it('rejects empty, malformed, truncated, or overlong inputs', () => {
      expect(normalizeWhatsAppPhone('')).toBe('');
      expect(normalizeWhatsAppPhone(undefined)).toBe('');
      expect(normalizeWhatsAppPhone(null)).toBe('');
      expect(normalizeWhatsAppPhone('12345')).toBe('');
      expect(normalizeWhatsAppPhone('0300123')).toBe('');
      expect(normalizeWhatsAppPhone('not-a-phone')).toBe('');
      expect(normalizeWhatsAppPhone('+12345678901234567890')).toBe('');
    });
  });

  describe('detectWhatsAppPlatform', () => {
    it('detects desktop-tauri on Windows EXE WebView2', () => {
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
      expect(detectWhatsAppPlatform()).toBe('desktop-tauri');
    });

    it('detects android-tauri when Capacitor reports native Android', () => {
      mocks.isNativePlatform.mockReturnValue(true);
      mocks.getPlatform.mockReturnValue('android');
      expect(detectWhatsAppPlatform()).toBe('android-tauri');
    });

    it('detects mobile-web on Android/iOS browser user agents', () => {
      setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0.0.0 Mobile');
      expect(detectWhatsAppPlatform()).toBe('mobile-web');
    });

    it('detects desktop-web on normal desktop browser', () => {
      expect(detectWhatsAppPlatform()).toBe('desktop-web');
    });
  });

  describe('isAllowedWhatsAppUrl security allowlist', () => {
    it('allows legitimate WhatsApp HTTPS endpoints and whatsapp://send', () => {
      expect(isAllowedWhatsAppUrl('https://web.whatsapp.com/send?phone=923001234567&text=Hi')).toBe(true);
      expect(isAllowedWhatsAppUrl('https://api.whatsapp.com/send?phone=923001234567&text=Hi')).toBe(true);
      expect(isAllowedWhatsAppUrl('https://wa.me/923001234567?text=Hi')).toBe(true);
      expect(isAllowedWhatsAppUrl('whatsapp://send?phone=923001234567&text=Hi')).toBe(true);
    });

    it('rejects unsafe schemes, open redirects, credentials, and lookalike hosts', () => {
      expect(isAllowedWhatsAppUrl('javascript:alert(1)')).toBe(false);
      expect(isAllowedWhatsAppUrl('file:///C:/Windows/System32/cmd.exe')).toBe(false);
      expect(isAllowedWhatsAppUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
      expect(isAllowedWhatsAppUrl('http://web.whatsapp.com/send?phone=923001234567')).toBe(false);
      expect(isAllowedWhatsAppUrl('https://web.whatsapp.com.evil.example/send')).toBe(false);
      expect(isAllowedWhatsAppUrl('https://evil.example/?redirect=https://web.whatsapp.com')).toBe(false);
      expect(isAllowedWhatsAppUrl('https://user:pass@web.whatsapp.com/send')).toBe(false);
      expect(isAllowedWhatsAppUrl('whatsapp://call?number=923001234567')).toBe(false);
      expect(isAllowedWhatsAppUrl('')).toBe(false);
    });
  });

  describe('buildWhatsAppUrls', () => {
    it('routes desktop-tauri & desktop-web to https://web.whatsapp.com/send?...', () => {
      const msg = 'Assalam-o-Alaikum & Fee Rs. 5,000\nJazakAllah!';
      const desktopTauri = buildWhatsAppUrls({
        phone: '0300-1234567',
        message: msg,
        platform: 'desktop-tauri',
      });

      expect(desktopTauri.phoneDigits).toBe('923001234567');
      expect(desktopTauri.primaryUrl).toBe(
        `https://web.whatsapp.com/send?phone=923001234567&text=${encodeURIComponent(msg)}`
      );
      expect(desktopTauri.webUrl).toBe(desktopTauri.primaryUrl);

      const desktopWeb = buildWhatsAppUrls({
        phone: '+92 300 1234567',
        message: 'Hello',
        platform: 'desktop-web',
      });
      expect(desktopWeb.primaryUrl).toBe('https://web.whatsapp.com/send?phone=923001234567&text=Hello');
    });

    it('routes android-tauri & mobile-web to api.whatsapp.com with native whatsapp:// scheme exposed', () => {
      const android = buildWhatsAppUrls({
        phone: '0300-1234567',
        message: 'Hello Parent',
        platform: 'android-tauri',
      });
      expect(android.primaryUrl).toBe('https://api.whatsapp.com/send?phone=923001234567&text=Hello%20Parent');
      expect(android.nativeSchemeUrl).toBe('whatsapp://send?phone=923001234567&text=Hello%20Parent');
      expect(android.webUrl).toBe('https://web.whatsapp.com/send?phone=923001234567&text=Hello%20Parent');
    });

    it('supports message-only URLs when phone is missing', () => {
      const desktop = buildWhatsAppUrls({
        phone: '',
        message: 'Share this notice',
        platform: 'desktop-tauri',
      });
      expect(desktop.isPhoneValid).toBe(false);
      expect(desktop.hasInputPhone).toBe(false);
      expect(desktop.primaryUrl).toBe('https://web.whatsapp.com/send?text=Share%20this%20notice');

      const mobile = buildWhatsAppUrls({
        phone: '',
        message: 'Share this notice',
        platform: 'android-tauri',
      });
      expect(mobile.primaryUrl).toBe('https://api.whatsapp.com/send?text=Share%20this%20notice');
    });

    it('honors preferWeb override on mobile platforms', () => {
      const res = buildWhatsAppUrls({
        phone: '03001234567',
        message: 'Test',
        platform: 'android-tauri',
        preferWeb: true,
      });
      expect(res.primaryUrl).toBe('https://web.whatsapp.com/send?phone=923001234567&text=Test');
    });
  });

  describe('openWhatsApp execution flows', () => {
    it('uses @tauri-apps/plugin-shell to open WhatsApp Web on desktop-tauri', async () => {
      const windowOpenSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

      const result = await openWhatsApp({
        phone: '0300-1234567',
        message: 'Login ID: STD-01',
        recipientName: 'Ali',
      });

      expect(result.opened).toBe(true);
      expect(result.method).toBe('tauri-shell');
      expect(result.platform).toBe('desktop-tauri');
      expect(result.url).toBe('https://web.whatsapp.com/send?phone=923001234567&text=Login%20ID%3A%20STD-01');
      expect(mocks.shellOpen).toHaveBeenCalledTimes(1);
      expect(mocks.shellOpen).toHaveBeenCalledWith(result.url);
      expect(windowOpenSpy).not.toHaveBeenCalled();
    });

    it('falls back to window.open if Tauri shell plugin fails', async () => {
      mocks.shellOpen.mockRejectedValueOnce(new Error('shell denied'));
      const windowOpenSpy = vi.spyOn(window, 'open').mockReturnValue({ opener: {} } as unknown as Window);

      const result = await openWhatsApp({
        phone: '0300-1234567',
        message: 'Fallback Test',
        platformOverride: 'desktop-tauri',
      });

      expect(result.opened).toBe(true);
      expect(result.method).toBe('window-open');
      expect(windowOpenSpy).toHaveBeenCalledWith(
        'https://web.whatsapp.com/send?phone=923001234567&text=Fallback%20Test',
        '_blank',
        'noopener,noreferrer'
      );
    });

    it('opens api.whatsapp.com intent on android-tauri', async () => {
      const windowOpenSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
      mocks.isNativePlatform.mockReturnValue(true);
      mocks.getPlatform.mockReturnValue('android');

      const result = await openWhatsApp({
        phone: '0321-7778899',
        message: 'Fee Reminder',
      });

      expect(result.opened).toBe(true);
      expect(result.method).toBe('android-intent');
      expect(result.platform).toBe('android-tauri');
      expect(result.url).toBe('https://api.whatsapp.com/send?phone=923217778899&text=Fee%20Reminder');
      expect(windowOpenSpy).toHaveBeenCalledWith(result.url, '_blank', 'noopener,noreferrer');
      expect(mocks.shellOpen).not.toHaveBeenCalled();
    });

    it('copies message to clipboard when popup is blocked on desktop-web', async () => {
      vi.spyOn(window, 'open').mockReturnValue(null);
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const result = await openWhatsApp({
        phone: '03001234567',
        message: 'Important Notice',
        platformOverride: 'desktop-web',
      });

      expect(result.opened).toBe(false);
      expect(result.method).toBe('clipboard-fallback');
      expect(result.copiedFallback).toBe(true);
      expect(writeText).toHaveBeenCalledWith('Important Notice');
      expect(mocks.toastWarning).toHaveBeenCalled();
    });

    it('blocks launch and copies message when requirePhone is true and phone is invalid', async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const result = await openWhatsApp({
        phone: '1234',
        message: 'Secret Reset Code',
        recipientName: 'Ahmed',
        requirePhone: true,
        platformOverride: 'desktop-tauri',
      });

      expect(result.opened).toBe(false);
      expect(result.method).toBe('blocked-invalid-phone');
      expect(result.copiedFallback).toBe(true);
      expect(result.reason).toBe('invalid_phone');
      expect(writeText).toHaveBeenCalledWith('Secret Reset Code');
      expect(mocks.shellOpen).not.toHaveBeenCalled();
      expect(mocks.toastWarning).toHaveBeenCalled();
    });

    it('warns and opens message-only picker when phone is invalid and requirePhone is false', async () => {
      const result = await openWhatsApp({
        phone: '0300',
        message: 'Pick contact manually',
        recipientName: 'Sara',
        platformOverride: 'desktop-tauri',
      });

      expect(result.opened).toBe(true);
      expect(result.method).toBe('tauri-shell');
      expect(result.url).toBe('https://web.whatsapp.com/send?text=Pick%20contact%20manually');
      expect(mocks.toastWarning).toHaveBeenCalled();
    });
  });

  describe('financeEngine & label helpers', () => {
    it('routes buildWhatsAppReminderUrl through canonical WhatsApp Web URL on desktop', () => {
      const url = buildWhatsAppReminderUrl('0300-1234567', 'Zain', 'Tariq', 4500, 'April 2026');
      const expectedMsg = buildWhatsAppReminderMessage('Zain', 'Tariq', 4500, 'April 2026');
      expect(url).toBe(`https://web.whatsapp.com/send?phone=923001234567&text=${encodeURIComponent(expectedMsg)}`);
    });

    it('returns platform-aware button tooltips', () => {
      expect(getWhatsAppActionLabel('Send via', 'desktop-tauri')).toBe('Send via WhatsApp Web');
      expect(getWhatsAppActionLabel('Open in', 'android-tauri')).toBe('Open in WhatsApp App');
    });
  });
});
