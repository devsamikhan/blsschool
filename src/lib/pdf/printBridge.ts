import { Capacitor } from '@capacitor/core';
import { printHtmlNativeAndroid } from './nativePdfShare';

export type PrintBridgeMethod = 'iframe' | 'popup' | 'download' | 'blocked';

export interface PrintBridgeResult {
  ok: boolean;
  method: PrintBridgeMethod;
}

export interface PrintHtmlOptions {
  title?: string;
  downloadFallbackFilename?: string;
  preferPopup?: boolean;
}

const IFRAME_CLEANUP_TIMEOUT_MS = 120_000;
const BLOB_REVOKE_DELAY_MS = 30_000;

/**
 * Strips legacy `window.close()` calls so print windows/tabs do not close
 * prematurely before Chromium/Edge/WebView2 finishes spooling.
 */
export function stripUnsafePrintCloseScripts(html: string): string {
  return html.replace(/\bwindow\.close\s*\(\s*\)\s*;?/gi, '');
}

function stripAutoPrintScriptsForIframe(html: string): string {
  return html.replace(
    /<script\b[^>]*>[\s\S]*?(?:window\.print|window\.close)[\s\S]*?<\/script>/gi,
    ''
  );
}

function isCapacitorNativePlatform(): boolean {
  try {
    return typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function sanitizeHtmlFilename(filename?: string, title?: string): string {
  const raw = (filename || title || 'bls_print_document')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = raw || 'bls_print_document';
  return base.toLowerCase().endsWith('.html') ? base : `${base}.html`;
}

function triggerHtmlDownload(html: string, filename: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
    }
    return true;
  } catch {
    return false;
  }
}

function tryPrintViaHiddenIframe(html: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  let iframe: HTMLIFrameElement | null = null;
  try {
    iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText =
      'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
    document.body.appendChild(iframe);

    const frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc) {
      iframe.remove();
      return false;
    }

    const cleanHtml = stripAutoPrintScriptsForIframe(stripUnsafePrintCloseScripts(html));
    frameDoc.open();
    frameDoc.write(cleanHtml);
    frameDoc.close();

    // In JSDOM, `frameWin.print` is typically undefined unless explicitly mocked;
    // yield to popup/download fallback when print() is unsupported on the iframe window.
    if (typeof frameWin.print !== 'function') {
      iframe.remove();
      return false;
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        iframe?.remove();
      } catch {
        /* ignore detached node */
      }
    };

    try {
      frameWin.addEventListener?.('afterprint', cleanup, { once: true });
    } catch {
      /* ignore */
    }
    setTimeout(cleanup, IFRAME_CLEANUP_TIMEOUT_MS);

    setTimeout(() => {
      try {
        frameWin.focus?.();
        frameWin.print();
      } catch {
        cleanup();
      }
    }, 150);

    return true;
  } catch {
    try {
      iframe?.remove();
    } catch {
      /* ignore */
    }
    return false;
  }
}

function tryPrintViaPopup(html: string): boolean {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return false;
  try {
    const printWindow = window.open('', '_blank');
    if (!printWindow || !printWindow.document) return false;

    const safeHtml = stripUnsafePrintCloseScripts(html);
    printWindow.document.open();
    printWindow.document.write(safeHtml);
    printWindow.document.close();

    if (typeof printWindow.print === 'function' && !/<script\b/i.test(safeHtml)) {
      setTimeout(() => {
        try {
          printWindow.focus?.();
          printWindow.print();
        } catch {
          /* ignore */
        }
      }, 180);
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Safely prints HTML across Desktop Tauri WebView2, Android Capacitor APK, Web PWAs,
 * and JSDOM test environments without premature `window.close()` or popup-blocker failures.
 */
export function printHtmlContentSafely(
  html: string,
  options: PrintHtmlOptions = {}
): PrintBridgeResult {
  if (typeof document === 'undefined' || !html || !html.trim()) {
    return { ok: false, method: 'blocked' };
  }

  const downloadFilename = sanitizeHtmlFilename(options.downloadFallbackFilename, options.title);

  if (isCapacitorNativePlatform()) {
    void printHtmlNativeAndroid(stripUnsafePrintCloseScripts(html), options.title || downloadFilename).then(
      (printed) => {
        if (!printed) {
          if (!tryPrintViaHiddenIframe(html)) {
            triggerHtmlDownload(stripUnsafePrintCloseScripts(html), downloadFilename);
          }
        }
      }
    );
    return { ok: true, method: 'iframe' };
  }

  if (options.preferPopup) {
    if (tryPrintViaPopup(html)) {
      return { ok: true, method: 'popup' };
    }
    if (tryPrintViaHiddenIframe(html)) {
      return { ok: true, method: 'iframe' };
    }
  } else {
    if (tryPrintViaHiddenIframe(html)) {
      return { ok: true, method: 'iframe' };
    }
    if (tryPrintViaPopup(html)) {
      return { ok: true, method: 'popup' };
    }
  }

  if (triggerHtmlDownload(stripUnsafePrintCloseScripts(html), downloadFilename)) {
    return { ok: true, method: 'download' };
  }

  return { ok: false, method: 'blocked' };
}
