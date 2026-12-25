import { Capacitor } from '@capacitor/core';
import { printHtmlNativeAndroid } from './nativePdfShare';

export type PrintBridgeMethod = 'iframe' | 'inline' | 'popup' | 'download' | 'blocked';

export interface PrintBridgeResult {
  ok: boolean;
  method: PrintBridgeMethod;
  reason?: string;
}

export interface PrintHtmlOptions {
  title?: string;
  downloadFallbackFilename?: string;
  /**
   * @deprecated Zero-popup iframe / inline printing is now always preferred so
   * browsers, Tauri WebView2, and Android WebView never trigger popup-blocked errors.
   * Popup printing is kept only as a late fallback when iframe and inline print fail.
   */
  preferPopup?: boolean;
}

const IFRAME_CLEANUP_TIMEOUT_MS = 120_000;
const BLOB_REVOKE_DELAY_MS = 30_000;
const DEFAULT_PRINT_DELAY_MS = 150;
const MAX_ASSET_WAIT_MS = 800;
const PRINT_IFRAME_ID = 'bls-print-iframe';
const INLINE_PRINT_HOST_ID = 'bls-inline-print-host';
const INLINE_PRINT_STYLE_ID = 'bls-inline-print-style';

/**
 * Strips legacy `window.close()` calls so print windows/tabs do not close
 * prematurely before Chromium/Edge/WebView2 finishes spooling.
 */
export function stripUnsafePrintCloseScripts(html: string): string {
  return html.replace(/\bwindow\.close\s*\(\s*\)\s*;?/gi, '');
}

function decodeHtmlEntitiesMinimal(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&');
}

function normalizeUrlForSchemeCheck(rawUrl: string): string {
  return decodeHtmlEntitiesMinimal(rawUrl)
    // Remove ASCII control characters and whitespace used in scheme obfuscation
    .replace(/[\u0000-\u0020\u007f]+/g, '')
    .trim();
}

/**
 * Validates URLs allowed inside printable HTML documents.
 * Strictly permits:
 *   - `http:` and `https:` URLs
 *   - `data:image/png|jpeg|webp;base64,...` image URIs (rejects SVG / HTML data URIs)
 *   - Single-slash relative paths starting with `/` (rejects protocol-relative `//` or `/\`)
 */
export function isSafePrintUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = decodeHtmlEntitiesMinimal(rawUrl).trim();
  if (!trimmed) return false;

  const compact = normalizeUrlForSchemeCheck(rawUrl);
  if (!compact) return false;

  // Allow strictly single-leading-slash relative paths (never protocol-relative `//` or `/\`)
  if (compact.startsWith('/') && !compact.startsWith('//') && !compact.startsWith('/\\')) {
    return true;
  }

  // Strictly allow raster PNG/JPEG/WEBP base64 data URIs only
  if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(compact)) {
    return true;
  }

  // Allow strictly http: and https: absolute URLs
  if (/^https?:\/\//i.test(compact)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Removes scripts, unsafe embedded elements, inline event handlers, and
 * unsafe/obfuscated URLs strictly inside HTML markup while preserving
 * CSS rules, layout, safe raster data URIs, and plain text.
 */
export function sanitizePrintHtml(html: string): string {
  let cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<iframe\b[^>]*\/?>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<object\b[^>]*\/?>/gi, '')
    .replace(/<embed\b[^>]*\/?>/gi, '')
    .replace(/<applet\b[^>]*>[\s\S]*?<\/applet>/gi, '')
    .replace(/<foreignobject\b[^>]*>[\s\S]*?<\/foreignobject>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/\bwindow\.close\s*\(\s*\)\s*;?/gi, '');

  // Neutralize dangerous CSS expressions / javascript: / vbscript: inside <style> blocks
  cleaned = cleaned.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    const decodedCheck = decodeHtmlEntitiesMinimal(String(css));
    const safeCss = decodedCheck
      .replace(/expression\s*\(/gi, 'invalid-expr(')
      .replace(/url\s*\(\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*image\/svg)[^)]*\)/gi, 'none');
    return `<style${attrs}>${safeCss}</style>`;
  });

  // Strip invalid opaque <base href="null/..."> or non-http(s) base tags that break assets
  cleaned = cleaned.replace(/<base\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi, (match, q1, q2, q3) => {
    const href = String(q1 ?? q2 ?? q3 ?? '').trim();
    if (/^https?:\/\//i.test(normalizeUrlForSchemeCheck(href)) && isSafePrintUrl(href)) {
      return match;
    }
    return '';
  });

  // Strip inline event handlers (including slash-delimited `<img/onerror=...>`)
  // and validate URL-bearing attributes strictly using a single-pass attribute tokenizer
  // so values inside quoted attributes (e.g. URLs containing `/on...=`) are never corrupted.
  const ATTR_RE =
    /([\s/]+)([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`|([^\s"'=<>`]+)))?/g;

  cleaned = cleaned.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)((?:[\s/][^<>]*?)?)(\s*\/?)>/g, (full, tag, attrs, close) => {
    if (!attrs || /^[\s/]+$/.test(attrs)) return full;
    const rebuilt: string[] = [];
    let match: RegExpExecArray | null;
    ATTR_RE.lastIndex = 0;
    while ((match = ATTR_RE.exec(String(attrs))) !== null) {
      const [rawMatch, sep, attrNameRaw, dq, sq, bt, bare] = match;
      const attrName = attrNameRaw.toLowerCase();
      const rawVal = dq ?? sq ?? bt ?? bare ?? '';
      const hasValue = dq !== undefined || sq !== undefined || bt !== undefined || bare !== undefined;
      const outSep = sep.includes('/') ? ' ' : sep;

      // Drop all event handler attributes (`on*`) and `srcdoc`
      if (/^on[a-z0-9_-]*$/.test(attrName) || attrName === 'srcdoc') {
        continue;
      }

      // Sanitize inline `style` attributes
      if (attrName === 'style' && hasValue) {
        const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
        const neutralized = decodeHtmlEntitiesMinimal(rawVal)
          .replace(/expression\s*\(/gi, 'invalid-expr(')
          .replace(
            /url\s*\(\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*image\/svg)[^)]*\)/gi,
            'none'
          );
        rebuilt.push(`${outSep}${attrNameRaw}=${quote}${neutralized}${quote}`);
        continue;
      }

      // Strictly validate URL-bearing attributes (handles entity & control-char obfuscation)
      if (
        hasValue &&
        (attrName === 'href' ||
          attrName === 'xlink:href' ||
          attrName === 'src' ||
          attrName === 'action' ||
          attrName === 'formaction' ||
          attrName === 'poster' ||
          attrName === 'data' ||
          attrName === 'background')
      ) {
        if (
          isSafePrintUrl(rawVal) ||
          (attrName === 'href' && /^#[A-Za-z0-9_.:-]*$/.test(rawVal.trim()))
        ) {
          rebuilt.push(rawMatch.replace(/^[\s/]+/, outSep));
        }
        continue;
      }

      // Strip `srcset` completely if any candidate URL fails validation
      if (attrName === 'srcset' && hasValue) {
        const candidates = rawVal
          .split(',')
          .map((part) => part.trim().split(/\s+/)[0])
          .filter(Boolean);
        if (candidates.length > 0 && candidates.every((u) => isSafePrintUrl(u))) {
          rebuilt.push(rawMatch.replace(/^[\s/]+/, outSep));
        }
        continue;
      }

      rebuilt.push(rawMatch.replace(/^[\s/]+/, outSep));
    }

    return `<${tag}${rebuilt.join('')}${close || ''}>`;
  });

  return cleaned;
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

/**
 * Replaces broken `<img>` tags carrying `data-fallback` with their fallback text
 * programmatically (zero inline JS / 100% CSP-safe).
 */
function attachProgrammaticImageFallbacks(doc: Document): void {
  try {
    const imgs = doc.querySelectorAll?.('img[data-fallback]');
    if (!imgs || imgs.length === 0) return;
    imgs.forEach((node) => {
      const img = node as HTMLImageElement;
      const applyFallback = () => {
        const text = img.getAttribute('data-fallback') || '';
        const parent = img.parentElement;
        if (parent && text) {
          parent.textContent = text;
        }
      };
      if (img.complete && typeof img.naturalWidth === 'number' && img.naturalWidth === 0) {
        applyFallback();
      } else {
        img.addEventListener?.('error', applyFallback, { once: true });
      }
    });
  } catch {
    /* ignore in minimal DOM implementations */
  }
}

/**
 * Schedules the print invocation once pending images (and web fonts when supported)
 * settle, bounded by `MAX_ASSET_WAIT_MS` so offline/unreachable assets never stall printing.
 */
function schedulePrintWhenAssetsReady(
  targetDoc: Document,
  runPrint: () => void
): void {
  let triggered = false;
  const invokeOnce = () => {
    if (triggered) return;
    triggered = true;
    runPrint();
  };

  let pendingImages = 0;
  try {
    const imgs = targetDoc.images;
    if (imgs && imgs.length > 0) {
      for (let i = 0; i < imgs.length; i += 1) {
        const img = imgs[i];
        if (img && img.complete === false) {
          pendingImages += 1;
          const onDone = () => {
            pendingImages -= 1;
            if (pendingImages <= 0) {
              setTimeout(invokeOnce, 60);
            }
          };
          img.addEventListener?.('load', onDone, { once: true });
          img.addEventListener?.('error', onDone, { once: true });
        }
      }
    }
  } catch {
    pendingImages = 0;
  }

  if (pendingImages === 0) {
    // Wait briefly so CSS layout & cached images paint cleanly before print spooling
    setTimeout(invokeOnce, DEFAULT_PRINT_DELAY_MS);
    return;
  }

  try {
    const fontsReady = (targetDoc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
    if (fontsReady && typeof fontsReady.then === 'function') {
      void fontsReady.then(() => {
        if (pendingImages <= 0) {
          setTimeout(invokeOnce, 40);
        }
      });
    }
  } catch {
    /* ignore fonts API absence */
  }

  setTimeout(invokeOnce, MAX_ASSET_WAIT_MS);
}

function isRealPrintFunction(fn: unknown): fn is () => void {
  if (typeof fn !== 'function') return false;
  const ua =
    (typeof window !== 'undefined' && window.navigator?.userAgent) ||
    (typeof navigator !== 'undefined' && navigator.userAgent) ||
    '';
  if (/\bjsdom\b/i.test(ua)) {
    // JSDOM implements window.print as a "notImplementedMethod" stub (often bound by Vitest's vm globals).
    // Treat unmocked native JSDOM print stubs as unsupported while allowing explicit vi.fn() mocks.
    const isMockFn = Boolean((fn as { mock?: unknown; _isMockFunction?: boolean }).mock || (fn as { _isMockFunction?: boolean })._isMockFunction);
    if (!isMockFn) {
      try {
        const fnSrc = Function.prototype.toString.call(fn);
        if (/notImplemented|not implemented/i.test(fnSrc)) return false;
        if (fnSrc === 'function () { [native code] }') return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

function removeExistingElementById(id: string): void {
  try {
    const existing = document.getElementById(id);
    existing?.remove();
  } catch {
    /* ignore */
  }
}

function tryPrintViaHiddenIframe(
  html: string,
  options: { useSandbox: boolean; onAsyncPrintError?: () => void }
): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  let iframe: HTMLIFrameElement | null = null;
  try {
    removeExistingElementById(PRINT_IFRAME_ID);
    iframe = document.createElement('iframe');
    iframe.id = PRINT_IFRAME_ID;
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('title', 'BLS Print Frame');
    if (options.useSandbox) {
      iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
    }
    // Position offscreen at real A4 dimensions (avoid `visibility:hidden` and 0x0 collapse
    // which cause blank pages or broken flex/grid layouts in WebKit/WebView2).
    iframe.style.cssText =
      'position:fixed;top:-10000px;left:-10000px;width:210mm;height:297mm;border:0;pointer-events:none;background:#ffffff;';
    document.body.appendChild(iframe);

    const frameWin = iframe.contentWindow;
    const frameDoc = iframe.contentDocument || frameWin?.document;
    if (!frameWin || !frameDoc) {
      iframe.remove();
      return false;
    }

    const cleanHtml = sanitizePrintHtml(html);
    frameDoc.open();
    frameDoc.write(cleanHtml);
    frameDoc.close();
    attachProgrammaticImageFallbacks(frameDoc);

    // In JSDOM, `frameWin.print` is typically undefined or a "notImplemented" stub;
    // yield to inline/popup/download fallback when print() is unsupported on the iframe window.
    if (!isRealPrintFunction(frameWin.print)) {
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

    schedulePrintWhenAssetsReady(frameDoc, () => {
      try {
        frameWin.focus?.();
        frameWin.print();
      } catch {
        cleanup();
        options.onAsyncPrintError?.();
      }
    });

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

/**
 * Extracts `<style>` CSS and `<body>` markup from a full HTML document string
 * so it can be printed inline via `@media print` with ZERO popups and ZERO iframes.
 */
function extractStylesAndBody(cleanHtml: string): { styles: string; bodyHtml: string } {
  const styleMatches: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = styleRe.exec(cleanHtml)) !== null) {
    styleMatches.push(match[1] || '');
  }

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(cleanHtml);
  const bodyHtml = bodyMatch ? bodyMatch[1] : cleanHtml;

  // Scope html/body selectors so the host app's screen styles are never polluted
  const scopedStyles = styleMatches
    .join('\n')
    .replace(/(^|[},;{\s])(?:html|body)(?=[\s,{:.#\[])/gi, `$1#${INLINE_PRINT_HOST_ID}`);

  return { styles: scopedStyles, bodyHtml };
}

/**
 * Zero-popup, zero-iframe fallback that mounts the sanitized document in a hidden
 * `@media print`-only container in the current page and invokes `window.print()`.
 */
function tryPrintViaInlineHost(html: string): boolean {
  if (
    typeof window === 'undefined' ||
    !isRealPrintFunction(window.print) ||
    typeof document === 'undefined' ||
    !document.body ||
    !document.head
  ) {
    return false;
  }

  let host: HTMLDivElement | null = null;
  let styleEl: HTMLStyleElement | null = null;

  try {
    removeExistingElementById(INLINE_PRINT_HOST_ID);
    removeExistingElementById(INLINE_PRINT_STYLE_ID);

    const cleanHtml = sanitizePrintHtml(html);
    const { styles, bodyHtml } = extractStylesAndBody(cleanHtml);

    styleEl = document.createElement('style');
    styleEl.id = INLINE_PRINT_STYLE_ID;
    styleEl.textContent = `
@media screen {
  #${INLINE_PRINT_HOST_ID} { display: none !important; }
}
@media print {
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  body > *:not(#${INLINE_PRINT_HOST_ID}) {
    display: none !important;
  }
  #${INLINE_PRINT_HOST_ID} {
    display: block !important;
    position: static !important;
    width: 100% !important;
    background: #ffffff !important;
    color: #0f172a !important;
    visibility: visible !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  #${INLINE_PRINT_HOST_ID} * {
    visibility: visible !important;
  }
}
${styles}`;

    host = document.createElement('div');
    host.id = INLINE_PRINT_HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    host.innerHTML = bodyHtml;

    document.head.appendChild(styleEl);
    document.body.appendChild(host);
    attachProgrammaticImageFallbacks(document);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        host?.remove();
        styleEl?.remove();
      } catch {
        /* ignore */
      }
    };

    try {
      window.addEventListener?.('afterprint', cleanup, { once: true });
    } catch {
      /* ignore */
    }
    setTimeout(cleanup, IFRAME_CLEANUP_TIMEOUT_MS);

    schedulePrintWhenAssetsReady(document, () => {
      try {
        window.print();
      } catch {
        cleanup();
      }
    });

    return true;
  } catch {
    try {
      host?.remove();
      styleEl?.remove();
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

    const safeHtml = sanitizePrintHtml(html);
    printWindow.document.open();
    printWindow.document.write(safeHtml);
    printWindow.document.close();
    attachProgrammaticImageFallbacks(printWindow.document);

    if (typeof printWindow.print === 'function' && !/<script\b/i.test(safeHtml)) {
      schedulePrintWhenAssetsReady(printWindow.document, () => {
        try {
          printWindow.focus?.();
          printWindow.print();
        } catch {
          /* ignore */
        }
      });
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * Safely prints HTML across Desktop Tauri WebView2, Android Capacitor APK, Web PWAs,
 * and JSDOM test environments using a zero-popup priority chain:
 *   1. Android Capacitor Native `PrintManager`
 *   2. Hidden Offscreen A4 Iframe (sandboxed first, automatic unsandboxed retry)
 *   3. In-DOM `@media print` Host (`window.print()` with zero popups/iframes)
 *   4. Popup Window (only when zero-popup methods are unavailable)
 *   5. Standalone printable `.html` Blob download
 */
export function printHtmlContentSafely(
  html: string,
  options: PrintHtmlOptions = {}
): PrintBridgeResult {
  if (typeof document === 'undefined' || !html || !html.trim()) {
    return { ok: false, method: 'blocked', reason: 'empty_or_no_document' };
  }

  const downloadFilename = sanitizeHtmlFilename(options.downloadFallbackFilename, options.title);
  const asyncFallback = () => {
    if (!tryPrintViaInlineHost(html)) {
      triggerHtmlDownload(stripUnsafePrintCloseScripts(html), downloadFilename);
    }
  };

  if (isCapacitorNativePlatform()) {
    void printHtmlNativeAndroid(stripUnsafePrintCloseScripts(html), options.title || downloadFilename).then(
      (printed) => {
        if (!printed) {
          if (!tryPrintViaHiddenIframe(html, { useSandbox: true, onAsyncPrintError: asyncFallback })) {
            if (!tryPrintViaHiddenIframe(html, { useSandbox: false, onAsyncPrintError: asyncFallback })) {
              asyncFallback();
            }
          }
        }
      }
    );
    return { ok: true, method: 'iframe' };
  }

  // Primary: Zero-popup hidden offscreen A4 iframe (try sandboxed first, then unsandboxed
  // if a WebView/browser policy rejects sandboxed document.write or print()).
  if (tryPrintViaHiddenIframe(html, { useSandbox: true, onAsyncPrintError: asyncFallback })) {
    return { ok: true, method: 'iframe' };
  }
  if (tryPrintViaHiddenIframe(html, { useSandbox: false, onAsyncPrintError: asyncFallback })) {
    return { ok: true, method: 'iframe' };
  }

  // Secondary: Zero-popup in-DOM @media print container calling window.print()
  if (tryPrintViaInlineHost(html)) {
    return { ok: true, method: 'inline' };
  }

  // Tertiary: Popup fallback (kept late so popup blockers never break printing)
  if (tryPrintViaPopup(html)) {
    return { ok: true, method: 'popup' };
  }

  // Final graceful fallback: downloadable standalone printable HTML document
  if (triggerHtmlDownload(stripUnsafePrintCloseScripts(html), downloadFilename)) {
    return { ok: true, method: 'download' };
  }

  return { ok: false, method: 'blocked', reason: 'all_print_methods_unavailable' };
}
