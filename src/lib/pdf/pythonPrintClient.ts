import { Cookies } from '@/lib/CookieManager';

export const PYTHON_PDF_ENGINE_URL = 'http://127.0.0.1:8787';
export const PYTHON_PDF_TIMEOUT_MS = 1500;

export type PythonPdfEndpoint = 'challan' | 'receipt' | 'report';

export interface PrintActor {
  name: string;
  role: string;
  roleLabel: string;
  schoolId: string;
  label: string;
}

export interface A4ReportSection {
  heading?: string;
  headers?: string[];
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

function sanitizePdfFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = cleaned || 'bls_document';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function triggerPdfBlobDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const pdfBlob =
    blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  const url = URL.createObjectURL(pdfBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = sanitizePdfFilename(filename);
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Attempts to generate and download an A4 PDF via the local Python PDF engine
 * (`http://127.0.0.1:8787`) within a 1500ms timeout.
 * Returns `true` if Python generated and downloaded the PDF, or `false` to fall
 * back seamlessly to standardized browser A4 Print Preview.
 */
export async function tryDownloadPythonA4Pdf(
  endpoint: PythonPdfEndpoint,
  payload: Record<string, unknown>,
  filename: string
): Promise<boolean> {
  if (typeof fetch !== 'function') return false;

  const actor = resolveCurrentPrintActor();
  const enrichedPayload: Record<string, unknown> = {
    printedAt: new Date().toLocaleString('en-GB'),
    printedBy: actor.label,
    printedByName: actor.name,
    printedByRole: actor.roleLabel,
    printedBySchoolId: actor.schoolId,
    paperSize: 'A4',
    ...payload,
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PYTHON_PDF_TIMEOUT_MS);

  const candidatePaths = [
    `/${endpoint}`,
    `/pdf/${endpoint}`,
    `/api/pdf/${endpoint}`,
  ];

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
        return false;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        return false;
      }

      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        return false;
      }

      triggerPdfBlobDownload(blob, filename);
      return true;
    }

    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Tries the Python A4 PDF engine for a structured report payload, and seamlessly
 * falls back to the caller's browser A4 print preview function if offline/unavailable.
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
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const generated = await tryDownloadPythonA4Pdf(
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

  if (!generated) {
    fallbackPrintFn();
  }
  return generated;
}
