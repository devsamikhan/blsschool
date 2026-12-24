import { Cookies } from '@/lib/CookieManager';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  STANDARD_RASTER_DATA_URI_RE,
  rasterizeImageToDataUrlAsync,
  resolveCardPrintLayoutMode,
} from './idCardSpec';
import {
  generateClientA4ChallanPdfBytes,
  generateClientA4IdCardsPdfBytes,
  generateClientA4ReceiptPdfBytes,
  generateClientA4ReportPdfBytes,
} from './clientA4PdfEngine';
import {
  deliverPdfOnWeb,
  detectNativePdfPlatform,
  saveOrSharePdfNative,
  type NativePdfSaveShareResult,
} from './nativePdfShare';

export const PYTHON_PDF_ENGINE_URL = 'http://127.0.0.1:8787';
export const PYTHON_PDF_TIMEOUT_MS = 1500;
export const PYTHON_HEALTH_PROBE_TIMEOUT_MS = 800;
export const PYTHON_PDF_GENERATION_TIMEOUT_MS = 15_000;

export type PythonPdfEndpoint = 'challan' | 'challans' | 'receipt' | 'report' | 'id-cards';
export type PdfGenerationMode = 'python_pdf' | 'client_pdf' | 'failed';

export interface SmartPdfResult {
  ok: boolean;
  mode: PdfGenerationMode;
  filename: string;
}

export interface PrintActor {
  name: string;
  role: string;
  roleLabel: string;
  schoolId: string;
  label: string;
}

export interface A4ReportSection {
  heading?: string;
  title?: string;
  headers?: string[];
  columns?: string[];
  rows?: Array<Array<string | number>>;
  summary?: Array<{ label: string; value: string | number }>;
}

export interface A4ReportPayload {
  title: string;
  subtitle?: string;
  docRef?: string;
  schoolName?: string;
  filename?: string;
  printedBy?: string;
  printedByName?: string;
  printedByRole?: string;
  printedAt?: string;
  receivedBy?: string;
  receivedByName?: string;
  receivedByRole?: string;
  headers?: string[];
  columns?: string[];
  rows?: Array<Array<string | number>>;
  sections?: A4ReportSection[];
  summary?: Array<{ label: string; value: string | number }>;
  htmlContent?: string;
  orientation?: 'portrait' | 'landscape';
  metadata?: Record<string, unknown>;
}

interface RawSessionRecord {
  name?: unknown;
  role?: unknown;
  schoolId?: unknown;
  id?: unknown;
}

const ROLE_LABELS: Record<string, string> = {
  superadmin: 'Super Admin',
  admin: 'Admin',
  principal: 'Principal',
  vice_principal: 'Vice Principal',
  accountant: 'Accountant',
  teacher: 'Teacher',
  student: 'Student',
  parent: 'Parent',
  staff: 'Staff',
};

/**
 * Formats an internal role identifier into a clean display label (e.g. 'accountant' -> 'Accountant').
 */
export function formatRoleLabel(role?: string | null): string {
  const cleaned = (role ?? '').trim();
  if (!cleaned) return 'Staff';
  const mapped = ROLE_LABELS[cleaned.toLowerCase()];
  if (mapped) return mapped;
  return cleaned
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Formats a display stamp `"<Name> (<Role>)"` without duplicating an existing role suffix.
 */
export function formatActorLabel(
  name?: string | null,
  role?: string | null,
  fallbackActor?: PrintActor
): string {
  const actor = fallbackActor ?? resolveCurrentPrintActor();
  const cleanName = (name ?? '').trim() || actor.name;
  if (/\([^)]+\)$/.test(cleanName)) {
    return cleanName;
  }
  const roleLabel = formatRoleLabel(role ?? (cleanName === actor.name ? actor.role : 'staff'));
  return `${cleanName} (${roleLabel})`;
}

function tryDecodeJsonRecord(raw: string | null): RawSessionRecord | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const parseJson = (text: string): RawSessionRecord | null => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as RawSessionRecord;
      }
    } catch {
      return null;
    }
    return null;
  };

  if (trimmed.startsWith('{')) {
    return parseJson(trimmed);
  }

  try {
    const decoded = decodeURIComponent(escape(atob(trimmed)));
    if (decoded.trim().startsWith('{')) {
      return parseJson(decoded);
    }
  } catch {
    try {
      const decoded = atob(trimmed);
      if (decoded.trim().startsWith('{')) {
        return parseJson(decoded);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function readStorageItem(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      const val = localStorage.getItem(key);
      if (val) return val;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  try {
    return Cookies.get(key);
  } catch {
    return null;
  }
}

/**
 * Resolves the current logged-in user from `bls_session` (and `bls_user` fallback)
 * in `localStorage`, returning `{ name, role, roleLabel, schoolId, label }`.
 */
export function resolveCurrentPrintActor(): PrintActor {
  const sessionRecord = tryDecodeJsonRecord(readStorageItem('bls_session'));
  const userRecord = tryDecodeJsonRecord(readStorageItem('bls_user'));

  const rawName =
    (typeof sessionRecord?.name === 'string' && sessionRecord.name.trim()) ||
    (typeof userRecord?.name === 'string' && userRecord.name.trim()) ||
    'BLS Staff';

  const rawRole =
    (typeof sessionRecord?.role === 'string' && sessionRecord.role.trim()) ||
    (typeof userRecord?.role === 'string' && userRecord.role.trim()) ||
    'staff';

  const rawSchoolId =
    (typeof sessionRecord?.schoolId === 'string' && sessionRecord.schoolId.trim()) ||
    (typeof userRecord?.schoolId === 'string' && userRecord.schoolId.trim()) ||
    (typeof sessionRecord?.id === 'string' && sessionRecord.id.trim()) ||
    '';

  const roleLabel = formatRoleLabel(rawRole);
  return {
    name: rawName,
    role: rawRole,
    roleLabel,
    schoolId: rawSchoolId,
    label: `${rawName} (${roleLabel})`,
  };
}

export function sanitizePdfFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = cleaned || 'bls_document';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

/**
 * Cross-platform PDF delivery bridge:
 * - Windows Desktop EXE (Tauri): saves to Downloads/BLS-Reports and opens directly in external browser.
 * - Android APK (Capacitor): directly downloads to Downloads/BLS School with toast confirmation.
 * - Web Browser / PWA: opens cleanly in a new `_blank` tab (with 60s blob revoke delay) or falls back
 *   to direct download when popup-blocked.
 */
export function triggerPdfBlobDownload(
  blobOrBytes: Blob | Uint8Array,
  filename: string,
  mode: 'open' | 'save' = 'open'
): boolean {
  const safeName = sanitizePdfFilename(filename);
  const platform = detectNativePdfPlatform();
  if (platform === 'tauri') {
    void saveOrSharePdfNative(blobOrBytes, {
      filename: safeName,
      title: safeName,
      openAfterSave: true,
      openInBrowser: true,
      action: 'open',
    });
    return true;
  }
  if (platform === 'android') {
    void saveOrSharePdfNative(blobOrBytes, {
      filename: safeName,
      title: safeName,
      openAfterSave: false,
      action: 'save',
    });
    return true;
  }

  return deliverPdfOnWeb(blobOrBytes, safeName, mode).handled;
}

/**
 * Fast 800ms health probe against the local Python A4 PDF microservice.
 * Immediately returns `false` when offline so packaged `.exe` / `.apk` / Web PWA
 * clients fail over to the built-in client A4 PDF engine without hanging.
 */
export async function checkPythonPdfEngineHealth(
  timeoutMs: number = PYTHON_HEALTH_PROBE_TIMEOUT_MS
): Promise<boolean> {
  if (typeof fetch !== 'function') return false;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${PYTHON_PDF_ENGINE_URL}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      return false;
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const data = (await response.json().catch(() => null)) as { ok?: unknown } | null;
      return data ? data.ok !== false : true;
    }
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildEnrichedPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const actor = resolveCurrentPrintActor();
  return {
    printedAt: new Date().toLocaleString('en-GB'),
    printedBy: actor.label,
    printedByName: actor.name,
    printedByRole: actor.roleLabel,
    printedBySchoolId: actor.schoolId,
    paperSize: 'A4',
    ...payload,
  };
}

async function resolvePayloadLogoDataUrl(payload: Record<string, unknown>): Promise<string | undefined> {
  const explicit =
    typeof payload.logoDataUrl === 'string' && payload.logoDataUrl.trim()
      ? payload.logoDataUrl.trim()
      : typeof payload.schoolLogoDataUrl === 'string' && payload.schoolLogoDataUrl.trim()
        ? payload.schoolLogoDataUrl.trim()
        : undefined;
  if (explicit) return explicit;

  const logoCandidates = [
    typeof payload.schoolLogoUrl === 'string' ? payload.schoolLogoUrl : undefined,
    BUNDLED_DEFAULT_LOGO_PATH,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  for (const candidate of logoCandidates) {
    const rasterized = await rasterizeImageToDataUrlAsync(candidate, {
      size: 128,
      mime: 'image/png',
      cover: false,
    });
    if (rasterized) {
      return rasterized;
    }
  }
  return undefined;
}

async function resolveIdCardPayloadAssetsIfNeeded(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (endpoint === 'challan' || endpoint === 'challans') {
    const logoDataUrl = await resolvePayloadLogoDataUrl(payload);
    return {
      ...payload,
      schoolName:
        typeof payload.schoolName === 'string' && payload.schoolName.trim()
          ? payload.schoolName
          : DEFAULT_SCHOOL_NAME,
      ...(logoDataUrl ? { logoDataUrl, schoolLogoDataUrl: logoDataUrl } : {}),
    };
  }

  if (endpoint !== 'id-cards') return payload;

  const logoDataUrl = await resolvePayloadLogoDataUrl(payload);

  let cards = payload.cards;
  if (Array.isArray(cards) && cards.length > 0) {
    cards = await Promise.all(
      cards.map(async (raw) => {
        if (!raw || typeof raw !== 'object') return raw;
        const card = raw as Record<string, unknown>;
        const pic = typeof card.profilePic === 'string' ? card.profilePic.trim() : '';
        if (!pic || (STANDARD_RASTER_DATA_URI_RE.test(pic) && pic.length <= 350_000)) {
          return card;
        }
        const rasterizedPic = await rasterizeImageToDataUrlAsync(pic, {
          size: 128,
          mime: 'image/jpeg',
          cover: true,
        });
        return rasterizedPic ? { ...card, profilePic: rasterizedPic } : card;
      })
    );
  }

  return {
    ...payload,
    schoolName:
      typeof payload.schoolName === 'string' && payload.schoolName.trim()
        ? payload.schoolName
        : DEFAULT_SCHOOL_NAME,
    printLayoutMode: resolveCardPrintLayoutMode(payload.printLayoutMode),
    ...(logoDataUrl ? { logoDataUrl } : {}),
    ...(Array.isArray(cards) ? { cards } : {}),
  };
}

/**
 * Generates pure client-side `%PDF-1.4` bytes for any supported A4 PDF endpoint.
 */
export function generateClientA4PdfByEndpoint(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>
): Uint8Array {
  const enriched = buildEnrichedPayload(payload);
  switch (endpoint) {
    case 'challan':
    case 'challans':
      return generateClientA4ChallanPdfBytes(enriched);
    case 'receipt':
      return generateClientA4ReceiptPdfBytes(enriched);
    case 'id-cards':
      return generateClientA4IdCardsPdfBytes(enriched);
    case 'report':
    default:
      return generateClientA4ReportPdfBytes(enriched);
  }
}

export async function fetchPythonA4PdfBlobOnly(
  endpoint: PythonPdfEndpoint,
  enrichedPayload: Record<string, unknown>
): Promise<Blob | null> {
  if (typeof fetch !== 'function') return null;

  const healthy = await checkPythonPdfEngineHealth();
  if (!healthy) {
    return null;
  }

  const normalizedEndpoint = endpoint === 'challans' ? 'challan' : endpoint;
  const candidatePaths = [
    `/api/pdf/${normalizedEndpoint}`,
    `/pdf/${normalizedEndpoint}`,
    `/${normalizedEndpoint}`,
  ];

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PYTHON_PDF_GENERATION_TIMEOUT_MS);

  try {
    for (const path of candidatePaths) {
      const response = await fetch(`${PYTHON_PDF_ENGINE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enrichedPayload),
        signal: controller.signal,
      });

      if (response.status === 404 || response.status === 405) {
        continue;
      }

      if (!response.ok) {
        return null;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        return null;
      }

      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        return null;
      }

      return blob;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function tryPythonPdfEngineOnly(
  endpoint: PythonPdfEndpoint,
  enrichedPayload: Record<string, unknown>,
  filename: string
): Promise<boolean> {
  const blob = await fetchPythonA4PdfBlobOnly(endpoint, enrichedPayload);
  if (!blob) return false;
  triggerPdfBlobDownload(blob, filename);
  return true;
}

/**
 * Generates an A4 PDF (Python engine when online, built-in client PDF offline) and shares it
 * natively via WhatsApp / Android Share Sheet / Tauri Saved Folder + WhatsApp Desktop.
 */
export async function shareA4PdfViaWhatsApp(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>,
  filename: string,
  shareMeta?: { title?: string; text?: string; phone?: string }
): Promise<SmartPdfResult & { nativeResult?: NativePdfSaveShareResult }> {
  const safeFilename = sanitizePdfFilename(filename);
  const resolvedPayload = await resolveIdCardPayloadAssetsIfNeeded(endpoint, payload);
  const enrichedPayload = buildEnrichedPayload(resolvedPayload);

  const pythonBlob = await fetchPythonA4PdfBlobOnly(endpoint, enrichedPayload);
  let mode: PdfGenerationMode = pythonBlob ? 'python_pdf' : 'client_pdf';
  let data: Blob | Uint8Array | null = pythonBlob;

  if (!data) {
    try {
      const bytes = generateClientA4PdfByEndpoint(endpoint, enrichedPayload);
      if (bytes && bytes.byteLength > 0) {
        data = bytes;
      }
    } catch {
      data = null;
      mode = 'failed';
    }
  }

  if (!data) {
    return { ok: false, mode: 'failed', filename: safeFilename };
  }

  const nativeResult = await saveOrSharePdfNative(data, {
    filename: safeFilename,
    title: shareMeta?.title || safeFilename,
    text: shareMeta?.text,
    phone: shareMeta?.phone,
    shareToWhatsApp: true,
    action: 'share',
  });

  if (!nativeResult.handled) {
    triggerPdfBlobDownload(data, safeFilename, 'save');
  }

  return {
    ok: true,
    mode,
    filename: safeFilename,
    nativeResult,
  };
}

/**
 * Smart A4 PDF downloader:
 * 1. Probes Python A4 PDF engine (`/health` in <= 800ms); if online, posts with a 15s timeout
 *    so large class batches never abort prematurely.
 * 2. When Python is offline (`.exe`, `.apk`, Web PWA), automatically generates a crisp,
 *    zero-dependency `%PDF-1.4` A4 file via `clientA4PdfEngine` and downloads it cleanly.
 */
export async function downloadSmartA4Pdf(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>,
  filename: string
): Promise<SmartPdfResult> {
  const safeFilename = sanitizePdfFilename(filename);
  const resolvedPayload = await resolveIdCardPayloadAssetsIfNeeded(endpoint, payload);
  const enrichedPayload = buildEnrichedPayload(resolvedPayload);

  const pythonOk = await tryPythonPdfEngineOnly(endpoint, enrichedPayload, safeFilename);
  if (pythonOk) {
    return { ok: true, mode: 'python_pdf', filename: safeFilename };
  }

  try {
    const pdfBytes = generateClientA4PdfByEndpoint(endpoint, enrichedPayload);
    if (!pdfBytes || pdfBytes.byteLength === 0) {
      return { ok: false, mode: 'failed', filename: safeFilename };
    }
    triggerPdfBlobDownload(pdfBytes, safeFilename);
    return { ok: true, mode: 'client_pdf', filename: safeFilename };
  } catch {
    return { ok: false, mode: 'failed', filename: safeFilename };
  }
}

/**
 * Generates and downloads an A4 PDF via the local Python PDF engine when online,
 * or automatically via the built-in client-side A4 PDF engine when offline
 * (unless `options.enableClientPdfFallback === false`).
 */
export async function tryDownloadPythonA4Pdf(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>,
  filename: string,
  options?: { enableClientPdfFallback?: boolean }
): Promise<boolean> {
  if (options?.enableClientPdfFallback === false) {
    const enrichedPayload = buildEnrichedPayload(payload);
    return tryPythonPdfEngineOnly(endpoint, enrichedPayload, sanitizePdfFilename(filename));
  }
  const result = await downloadSmartA4Pdf(endpoint, payload, filename);
  return result.ok;
}

/**
 * Downloads an A4 PDF for a structured report payload using Python when online,
 * seamlessly falling back to the client-side A4 PDF generator when offline, and
 * invoking `fallbackPrintFn` only if PDF binary generation itself fails.
 */
export async function downloadA4ReportViaPythonOrPrint(
  reportPayload: A4ReportPayload,
  fallbackPrintFn: () => void
): Promise<boolean> {
  const actor = resolveCurrentPrintActor();
  const printedByName = reportPayload.printedByName || actor.name;
  const printedByRole = formatRoleLabel(reportPayload.printedByRole || actor.role);
  const printedBy = reportPayload.printedBy || `${printedByName} (${printedByRole})`;
  const printedAt = reportPayload.printedAt || new Date().toLocaleString('en-GB');

  const safeTitleSlug = (reportPayload.filename || reportPayload.title || 'bls_report')
    .toLowerCase()
    .replace(/\.pdf$/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const result = await downloadSmartA4Pdf(
    'report',
    {
      ...reportPayload,
      printedBy,
      printedByName,
      printedByRole,
      printedAt,
      orientation: reportPayload.orientation || 'portrait',
    },
    `${safeTitleSlug || 'bls_report'}.pdf`
  );

  if (!result.ok) {
    fallbackPrintFn();
    return false;
  }
  return true;
}
