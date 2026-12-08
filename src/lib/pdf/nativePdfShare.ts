import { Capacitor, registerPlugin } from '@capacitor/core';
import { invoke } from '@tauri-apps/api/core';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';

export interface SavedPdfIpcResult {
  file_path: string;
  filename: string;
  bytes_written: number;
  opened: boolean;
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
  openFolder?: boolean;
  action?: 'save' | 'open' | 'share';
}

export interface NativePdfSaveShareResult {
  handled: boolean;
  platform: NativePdfPlatform;
  method?: string;
  filePath?: string;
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

function triggerWebBlobDownload(blobOrBytes: Blob | Uint8Array, safeName: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  let pdfBlob: Blob;
  if (blobOrBytes instanceof Uint8Array || ArrayBuffer.isView(blobOrBytes)) {
    const view = blobOrBytes as ArrayBufferView;
    const src =
      blobOrBytes instanceof Uint8Array
        ? blobOrBytes
        : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const copy = new Uint8Array(src.byteLength);
    copy.set(src);
    pdfBlob = new Blob([copy.buffer], { type: 'application/pdf' });
  } else {
    pdfBlob =
      blobOrBytes.type === 'application/pdf'
        ? blobOrBytes
        : new Blob([blobOrBytes], { type: 'application/pdf' });
  }
  const url = URL.createObjectURL(pdfBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (typeof URL.revokeObjectURL === 'function') {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return true;
}

/**
 * Unified One-Tap PDF Save / Open / WhatsApp Share bridge:
 * - Windows Desktop (.exe / Tauri): saves directly into `Downloads/BLS-Reports/` and opens
 *   automatically in the user's default PDF viewer (or selects in Explorer for drag-share).
 * - Android APK (Capacitor): writes FileProvider/Downloads PDF and opens native WhatsApp
 *   or Android Share Sheet / PDF viewer with zero popup blockers.
 * - Web Browser: supports Web Share Level 2 file sharing when `shareToWhatsApp` is requested,
 *   or downloads the PDF + opens WhatsApp Web with prefilled message when a target phone is given.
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

  if (platform === 'tauri') {
    try {
      const base64Data = await pdfPayloadToBase64(blobOrBytes);
      const isShare = options.action === 'share' || Boolean(options.shareToWhatsApp);
      const saved = await invoke<SavedPdfIpcResult>('save_and_open_pdf', {
        filename: safeName,
        base64Data,
        openAfterSave: options.openAfterSave ?? !isShare,
        openFolder: options.openFolder ?? isShare,
      });

      if (options.shareToWhatsApp && waDigits && typeof window !== 'undefined') {
        const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(caption)}`;
        try {
          window.open(waUrl, '_blank', 'noopener,noreferrer');
        } catch {
          /* non-fatal if browser opener skipped */
        }
      }

      return {
        handled: true,
        platform: 'tauri',
        method: isShare ? 'tauri_saved_folder_and_wa' : 'tauri_saved_and_opened',
        filePath: saved.file_path,
      };
    } catch (err) {
      console.warn('[NativePdfShare] Tauri save_and_open_pdf fallback:', err);
      const webOk = triggerWebBlobDownload(blobOrBytes, safeName);
      return {
        handled: webOk,
        platform: 'tauri',
        method: webOk ? 'web_blob_fallback' : 'failed',
      };
    }
  }

  if (platform === 'android') {
    try {
      const base64Data = await pdfPayloadToBase64(blobOrBytes);
      const res = await PdfShare.saveAndSharePdf({
        filename: safeName,
        base64Data,
        title: options.title || safeName,
        text: caption,
        shareToWhatsApp: Boolean(options.shareToWhatsApp),
        targetPhone: waDigits || undefined,
        action:
          options.action ||
          (options.shareToWhatsApp ? 'share' : options.openAfterSave === false ? 'save' : 'save'),
      });
      if (res?.ok) {
        return {
          handled: true,
          platform: 'android',
          method: res.method,
          filePath: res.filePath,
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
    };
  }

  // Web Browser path
  if (options.shareToWhatsApp) {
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
        return { handled: true, platform: 'web', method: 'web_share_api' };
      }
    } catch {
      // User dismissed Web Share or unsupported; continue to download + wa.me
    }

    const downloaded = triggerWebBlobDownload(blobOrBytes, safeName);
    if (waDigits && typeof window !== 'undefined' && typeof window.open === 'function') {
      try {
        window.open(
          `https://wa.me/${waDigits}?text=${encodeURIComponent(caption)}`,
          '_blank',
          'noopener,noreferrer'
        );
      } catch {
        /* ignore popup failure */
      }
    }
    return {
      handled: downloaded,
      platform: 'web',
      method: waDigits ? 'download_and_wa_link' : 'download',
    };
  }

  return { handled: false, platform: 'web' };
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
