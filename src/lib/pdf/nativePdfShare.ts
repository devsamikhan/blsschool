import { Capacitor, registerPlugin } from '@capacitor/core';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import { openWhatsApp } from '@/lib/whatsapp';

export const WEB_BLOB_REVOKE_DELAY_MS = 60_000;

export interface SavedPdfIpcResult {
  file_path: string;
  filename: string;
  bytes_written: number;
  opened: boolean;
  opened_in_browser?: boolean;
}

export interface PdfSharePlugin {
  saveAndSharePdf(options: {
    filename: string;
    base64Data: string;
    title?: string;
    text?: string;
    shareToWhatsApp?: boolean;
    targetPhone?: string;
    action?: 'save' | 'open' | 'share';
  }): Promise<{
    ok: boolean;
    filename: string;
    method: string;
    filePath?: string;
    displayPath?: string;
  }>;
  printHtml(options: {
    html: string;
    jobName?: string;
  }): Promise<{
    ok: boolean;
    method: string;
  }>;
}

const PdfShare = registerPlugin<PdfSharePlugin>('PdfShare');

export type NativePdfPlatform = 'tauri' | 'android' | 'web';

export interface NativePdfSaveShareOptions {
  filename: string;
  title?: string;
  text?: string;
  shareToWhatsApp?: boolean;
  phone?: string;
  openAfterSave?: boolean;
  openInBrowser?: boolean;
  openFolder?: boolean;
  action?: 'save' | 'open' | 'share';
  silent?: boolean;
}

export interface NativePdfSaveShareResult {
  handled: boolean;
  platform: NativePdfPlatform;
  method?: string;
  filePath?: string;
  filename?: string;
  displayPath?: string;
  whatsAppOpened?: boolean;
  whatsAppReason?: string;
}

export function detectNativePdfPlatform(): NativePdfPlatform {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    return 'tauri';
  }
  try {
    if (
      typeof Capacitor?.isNativePlatform === 'function' &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android'
    ) {
      return 'android';
    }
  } catch {
    /* ignore non-Capacitor runtime */
  }
  return 'web';
}

export function sanitizeNativePdfFilename(filename: string): string {
  const cleaned = String(filename || 'BLS_Document')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  const base = cleaned || 'BLS_Document';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

export async function pdfPayloadToBase64(blobOrBytes: Blob | Uint8Array): Promise<string> {
  if (blobOrBytes instanceof Uint8Array || ArrayBuffer.isView(blobOrBytes)) {
    const view = blobOrBytes as ArrayBufferView;
    const bytes =
      blobOrBytes instanceof Uint8Array
        ? blobOrBytes
        : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    return uint8ArrayToBase64(bytes);
  }
  if (typeof blobOrBytes.arrayBuffer === 'function') {
    const ab = await blobOrBytes.arrayBuffer();
    return uint8ArrayToBase64(new Uint8Array(ab));
  }
  if (typeof FileReader !== 'undefined') {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        resolve(res.includes(',') ? res.split(',')[1] : res);
      };
      reader.onerror = () => reject(reader.error || new Error('Failed to read PDF blob'));
      reader.readAsDataURL(blobOrBytes);
    });
  }
  throw new Error('Unable to serialize PDF payload to base64');
}

function toPdfBlob(blobOrBytes: Blob | Uint8Array): Blob {
  if (blobOrBytes instanceof Uint8Array || ArrayBuffer.isView(blobOrBytes)) {
    const view = blobOrBytes as ArrayBufferView;
    const src =
      blobOrBytes instanceof Uint8Array
        ? blobOrBytes
        : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const copy = new Uint8Array(src.byteLength);
    copy.set(src);
    return new Blob([copy.buffer], { type: 'application/pdf' });
  }
  return blobOrBytes.type === 'application/pdf'
    ? blobOrBytes
    : new Blob([blobOrBytes], { type: 'application/pdf' });
}

function triggerAnchorDownloadForUrl(url: string, safeName: string): boolean {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}

/**
 * Delivers a PDF cleanly in a normal Web Browser / PWA without ever replacing the current app tab:
 * - `mode === 'open'`: opens the PDF Blob URL in a new browser tab (`_blank`, `noopener,noreferrer`)
 *   and delays `URL.revokeObjectURL` for 60s so rendering finishes cleanly; falls back immediately to
 *   direct `<a download>` on the same Blob URL if a popup blocker intervenes.
 * - `mode === 'save'`: triggers a direct `<a download>` with a 60s `URL.revokeObjectURL` delay.
 */
export function deliverPdfOnWeb(
  blobOrBytes: Blob | Uint8Array,
  filename: string,
  mode: 'open' | 'save' = 'open'
): { handled: boolean; method: 'web_new_tab' | 'web_download' | 'web_download_fallback' | 'failed' } {
  const safeName = sanitizeNativePdfFilename(filename);
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { handled: false, method: 'failed' };
  }

  let url = '';
  try {
    const pdfBlob = toPdfBlob(blobOrBytes);
    url = URL.createObjectURL(pdfBlob);

    if (mode === 'open' && typeof window !== 'undefined' && typeof window.open === 'function') {
      let popup: Window | null = null;
      try {
        popup = window.open(url, '_blank', 'noopener,noreferrer');
      } catch {
        popup = null;
      }
      if (popup) {
        if (typeof URL.revokeObjectURL === 'function') {
          setTimeout(() => URL.revokeObjectURL(url), WEB_BLOB_REVOKE_DELAY_MS);
        }
        return { handled: true, method: 'web_new_tab' };
      }

      const downloadedFallback = triggerAnchorDownloadForUrl(url, safeName);
      if (typeof URL.revokeObjectURL === 'function') {
        setTimeout(() => URL.revokeObjectURL(url), WEB_BLOB_REVOKE_DELAY_MS);
      }
      return {
        handled: downloadedFallback,
        method: downloadedFallback ? 'web_download_fallback' : 'failed',
      };
    }

    const downloaded = triggerAnchorDownloadForUrl(url, safeName);
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(url), WEB_BLOB_REVOKE_DELAY_MS);
    }
    return {
      handled: downloaded,
      method: downloaded ? 'web_download' : 'failed',
    };
  } catch {
    if (url && typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(url), WEB_BLOB_REVOKE_DELAY_MS);
    }
    return { handled: false, method: 'failed' };
  }
}

function triggerWebBlobDownload(blobOrBytes: Blob | Uint8Array, safeName: string): boolean {
  return deliverPdfOnWeb(blobOrBytes, safeName, 'save').handled;
}

/**
 * Unified One-Tap PDF Save / Open / WhatsApp Share bridge:
 * - Windows Desktop (.exe / Tauri): saves directly into `Downloads/BLS-Reports/` and opens
 *   directly in the user's external browser (Edge/Chrome/Firefox/Brave) — NEVER inside WebView!
 *   (Or reveals in Explorer + opens WhatsApp Web in browser when sharing.)
 * - Android APK (Capacitor): directly downloads to `Downloads/BLS School/<filename>` via
 *   `MediaStore.Downloads` (no storage permission prompt, no forced viewer popup!) with a toast.
 *   Explicit WhatsApp share still opens native WhatsApp / Share Sheet.
 * - Web Browser / PWA: opens PDF cleanly in a new `_blank` tab (with 60s blob revoke delay and
 *   direct download fallback if popup blocked), never replacing the active app tab.
 */
export async function saveOrSharePdfNative(
  blobOrBytes: Blob | Uint8Array,
  options: NativePdfSaveShareOptions
): Promise<NativePdfSaveShareResult> {
  const safeName = sanitizeNativePdfFilename(options.filename);
  const platform = detectNativePdfPlatform();
  const formattedPhone = options.phone ? formatPkPhone(options.phone) : '';
  const waDigits = formattedPhone ? normalizeWaDigits(formattedPhone) : '';
  const caption = options.text || options.title || `BLS School Document (${safeName})`;
  const isShare = options.action === 'share' || Boolean(options.shareToWhatsApp);

  if (platform === 'tauri') {
    try {
      const base64Data = await pdfPayloadToBase64(blobOrBytes);
      const shouldOpenAfterSave = options.openAfterSave ?? !isShare;
      const shouldOpenInBrowser = options.openInBrowser ?? (shouldOpenAfterSave && !isShare);
      const saved = await invoke<SavedPdfIpcResult>('save_and_open_pdf', {
        filename: safeName,
        base64Data,
        openAfterSave: shouldOpenAfterSave,
        openInBrowser: shouldOpenInBrowser,
        openFolder: options.openFolder ?? isShare,
      });

      let whatsAppOpened: boolean | undefined;
      let whatsAppReason: string | undefined;
      if (options.shareToWhatsApp) {
        if (waDigits) {
          const waRes = await openWhatsApp({
            phone: waDigits,
            message: caption,
            platformOverride: 'desktop-tauri',
            silent: true,
          });
          whatsAppOpened = waRes.opened;
          whatsAppReason = waRes.reason;
        } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(caption).catch(() => {});
        }
      }

      const method = isShare
        ? waDigits && whatsAppOpened === false
          ? 'tauri_saved_folder_wa_failed'
          : 'tauri_saved_folder_and_wa'
        : shouldOpenInBrowser
          ? saved.opened_in_browser === false
            ? 'tauri_saved_and_opened'
            : 'tauri_opened_in_browser'
          : shouldOpenAfterSave
            ? 'tauri_saved_and_opened'
            : 'tauri_saved';

      return {
        handled: true,
        platform: 'tauri',
        method,
        filePath: saved.file_path,
        filename: saved.filename || safeName,
        ...(whatsAppOpened !== undefined ? { whatsAppOpened } : {}),
        ...(whatsAppReason ? { whatsAppReason } : {}),
      };
    } catch (err) {
      console.warn('[NativePdfShare] Tauri save_and_open_pdf fallback:', err);
      const webRes = deliverPdfOnWeb(blobOrBytes, safeName, isShare ? 'save' : 'open');
      return {
        handled: webRes.handled,
        platform: 'tauri',
        method: webRes.handled ? 'web_blob_fallback' : 'failed',
        filename: safeName,
      };
    }
  }

  if (platform === 'android') {
    try {
      const base64Data = await pdfPayloadToBase64(blobOrBytes);
      const androidAction: 'save' | 'share' = isShare ? 'share' : 'save';
      const res = await PdfShare.saveAndSharePdf({
        filename: safeName,
        base64Data,
        title: options.title || safeName,
        text: caption,
        shareToWhatsApp: Boolean(options.shareToWhatsApp),
        targetPhone: waDigits || undefined,
        action: androidAction,
      });
      if (res?.ok) {
        const displayPath = res.displayPath || `Downloads/BLS School/${res.filename || safeName}`;
        if (!isShare && !options.silent && res.method === 'android_direct_download') {
          toast.success(`PDF downloaded to ${displayPath}`);
        }
        return {
          handled: true,
          platform: 'android',
          method: res.method,
          filePath: res.filePath,
          filename: res.filename || safeName,
          displayPath,
        };
      }
    } catch (err) {
      console.warn('[NativePdfShare] Android PdfShare.saveAndSharePdf failed:', err);
    }
    const webOk = triggerWebBlobDownload(blobOrBytes, safeName);
    return {
      handled: webOk,
      platform: 'android',
      method: webOk ? 'web_blob_fallback' : 'failed',
      filename: safeName,
    };
  }

  // Web Browser / PWA path
  if (isShare) {
    try {
      const bytes =
        blobOrBytes instanceof Uint8Array
          ? blobOrBytes
          : ArrayBuffer.isView(blobOrBytes)
            ? new Uint8Array(
                (blobOrBytes as ArrayBufferView).buffer,
                (blobOrBytes as ArrayBufferView).byteOffset,
                (blobOrBytes as ArrayBufferView).byteLength
              )
            : new Uint8Array(await blobOrBytes.arrayBuffer());
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const file =
        typeof File !== 'undefined'
          ? new File([copy.buffer], safeName, { type: 'application/pdf' })
          : null;
      const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & {
        canShare?: (data?: ShareData) => boolean;
        share?: (data?: ShareData) => Promise<void>;
      }) : undefined;

      if (
        file &&
        nav &&
        typeof nav.share === 'function' &&
        (typeof nav.canShare !== 'function' || nav.canShare({ files: [file] }))
      ) {
        await nav.share({
          title: options.title || safeName,
          text: caption,
          files: [file],
        });
        return { handled: true, platform: 'web', method: 'web_share_api', filename: safeName };
      }
    } catch {
      // User dismissed Web Share or unsupported; continue to download + wa.me
    }

    const downloaded = triggerWebBlobDownload(blobOrBytes, safeName);
    let whatsAppOpened: boolean | undefined;
    let whatsAppReason: string | undefined;
    if (waDigits) {
      const waRes = await openWhatsApp({
        phone: waDigits,
        message: caption,
        silent: true,
      });
      whatsAppOpened = waRes.opened;
      whatsAppReason = waRes.reason;
    } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(caption).catch(() => {});
    }
    return {
      handled: downloaded,
      platform: 'web',
      method: waDigits
        ? whatsAppOpened
          ? 'download_and_wa_link'
          : 'download_wa_blocked'
        : 'download',
      filename: safeName,
      ...(whatsAppOpened !== undefined ? { whatsAppOpened } : {}),
      ...(whatsAppReason ? { whatsAppReason } : {}),
    };
  }

  const webMode: 'open' | 'save' =
    options.action === 'save' || options.openAfterSave === false ? 'save' : 'open';
  const webRes = deliverPdfOnWeb(blobOrBytes, safeName, webMode);
  return {
    handled: webRes.handled,
    platform: 'web',
    method: webRes.method,
    filename: safeName,
  };
}

/**
 * Invokes Android's native `PrintManager` WebView print adapter when running
 * inside the Capacitor APK shell so HTML vouchers/reports print without popups.
 */
export async function printHtmlNativeAndroid(html: string, jobName?: string): Promise<boolean> {
  if (detectNativePdfPlatform() !== 'android') return false;
  try {
    const res = await PdfShare.printHtml({
      html,
      jobName: jobName || 'BLS School Document',
    });
    return Boolean(res?.ok);
  } catch (err) {
    console.warn('[NativePdfShare] Android PrintManager failed:', err);
    return false;
  }
}
