import { formatPkPhone, isValidPkPhone } from '@/lib/phoneUtils';

export type CardPrintLayoutMode = 'fold_pair' | 'duplex_sheet';

export const DEFAULT_CARD_PRINT_LAYOUT_MODE: CardPrintLayoutMode = 'fold_pair';

export const CARD_DIMENSIONS_MM = {
  width: 85.6,
  height: 53.98,
  radius: 2.5,
} as const;

export const DEFAULT_SCHOOL_NAME = 'BISMILLAH LOGICAL SCHOOL (BLS)';
export const DEFAULT_SCHOOL_SUBTITLE = 'Official Identity Card';
export const DEFAULT_CLASS_FALLBACK = 'Assigned Class';
export const DEFAULT_CARD_VALIDITY_LABEL = 'Valid from 2026 - 2028';
export const BUNDLED_DEFAULT_LOGO_PATH = '/assets/logo.png';

export const MM_TO_PT = 72 / 25.4;

export interface CardRoleTheme {
  accent: string;
  soft: string;
  label: string;
}

export const ID_CARD_ROLE_THEMES: Record<string, CardRoleTheme> = {
  student: { accent: '#0D47A1', soft: '#EFF6FF', label: 'STUDENT' },
  teacher: { accent: '#047857', soft: '#ECFDF5', label: 'TEACHER' },
  principal: { accent: '#6D28D9', soft: '#F5F3FF', label: 'PRINCIPAL' },
  vice_principal: { accent: '#0F766E', soft: '#F0FDFA', label: 'VICE PRINCIPAL' },
  accountant: { accent: '#B45309', soft: '#FFFBEB', label: 'ACCOUNTANT' },
  admin: { accent: '#0F172A', soft: '#F1F5F9', label: 'ADMIN' },
  superadmin: { accent: '#0F172A', soft: '#F1F5F9', label: 'SUPER ADMIN' },
  parent: { accent: '#0E7490', soft: '#ECFEFF', label: 'PARENT' },
};

export function resolveCardRoleTheme(role?: string): CardRoleTheme {
  const key = String(role ?? '').trim().toLowerCase();
  if (key && Object.prototype.hasOwnProperty.call(ID_CARD_ROLE_THEMES, key)) {
    return ID_CARD_ROLE_THEMES[key];
  }
  if (key) {
    return {
      accent: ID_CARD_ROLE_THEMES.student.accent,
      soft: ID_CARD_ROLE_THEMES.student.soft,
      label: key.toUpperCase(),
    };
  }
  return ID_CARD_ROLE_THEMES.student;
}

export const resolveIdCardRoleTheme = resolveCardRoleTheme;

export function resolveCanonicalCardRegNo(
  card: { regNo?: string; schoolId?: string; id?: string },
  fallback = 'BLS'
): string {
  return card.regNo?.trim() || card.schoolId?.trim() || card.id?.trim() || fallback;
}

export function resolveCanonicalCardContact(
  whatsappPhone?: string,
  phone?: string
): { formatted: string; isValid: boolean } {
  if (isValidPkPhone(whatsappPhone)) {
    return { formatted: formatPkPhone(whatsappPhone), isValid: true };
  }
  if (isValidPkPhone(phone)) {
    return { formatted: formatPkPhone(phone), isValid: true };
  }
  const fallback =
    formatPkPhone(whatsappPhone) ||
    formatPkPhone(phone) ||
    (whatsappPhone || '').trim() ||
    (phone || '').trim();
  return {
    formatted: fallback || 'N/A',
    isValid: false,
  };
}

export function getCardInitials(name?: string): string {
  const parts = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'BL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function getTenantInitials(schoolName?: string): string {
  const cleaned = String(schoolName ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'ID';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words
    .slice(0, 3)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

export function resolveCardPrintLayoutMode(mode?: unknown): CardPrintLayoutMode {
  return String(mode ?? '').trim().toLowerCase() === 'duplex_sheet'
    ? 'duplex_sheet'
    : DEFAULT_CARD_PRINT_LAYOUT_MODE;
}

const ASSET_DATA_URL_CACHE = new Map<string, string>();
const MAX_ASSET_CACHE_SIZE = 300;
const MAX_COMPACT_RASTER_CHARS = 25_000;
const MAX_ACCEPTED_DATA_URI_CHARS = 2_500_000;
export const STANDARD_RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg);base64,/i;
const COMPACT_JPEG_DATA_URI_RE = /^data:image\/(jpeg|jpg);base64,/i;
const SAFE_RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Sanitizes an ID card asset URI (avatar or school logo).
 * Allowlists https:// URLs, local /assets/... paths (without traversal),
 * and base64 raster data URIs (png, jpeg, jpg, webp). Rejects SVG, http:, file:, javascript:, etc.
 */
export function sanitizeCardAssetUri(uri?: string | null): string {
  if (typeof uri !== 'string') return '';
  const cleaned = uri.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned) return '';

  if (SAFE_RASTER_DATA_URI_RE.test(cleaned)) {
    const compact = cleaned.replace(/\s+/g, '');
    return compact.length <= MAX_ACCEPTED_DATA_URI_CHARS ? compact : '';
  }

  if (cleaned.startsWith('/assets/')) {
    if (cleaned.includes('..') || cleaned.includes('//') || cleaned.includes('\\')) {
      return '';
    }
    return /^\/assets\/[A-Za-z0-9._/-]+$/.test(cleaned) ? cleaned : '';
  }

  if (/^https:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'https:') return '';
      if (parsed.username || parsed.password) return '';
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host === '[::1]' ||
        host.endsWith('.local') ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        return '';
      }
      return cleaned;
    } catch {
      return '';
    }
  }

  return '';
}

function encodeCanvasToBoundedDataUrl(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  drawW: number,
  drawH: number,
  targetW: number,
  targetH: number,
  preferredMime: 'image/png' | 'image/jpeg'
): string | undefined {
  if (preferredMime === 'image/png') {
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, dx, dy, drawW, drawH);
    const pngUrl = canvas.toDataURL('image/png');
    if (pngUrl && pngUrl.startsWith('data:image/png') && pngUrl.length <= MAX_COMPACT_RASTER_CHARS) {
      return pngUrl;
    }
  }

  // Paint white backdrop for JPEG (prevents transparent PNG alpha turning black)
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, dx, dy, drawW, drawH);

  for (const quality of [0.82, 0.72, 0.62]) {
    const jpegUrl = canvas.toDataURL('image/jpeg', quality);
    if (jpegUrl && jpegUrl.startsWith('data:image/jpeg') && jpegUrl.length <= MAX_COMPACT_RASTER_CHARS) {
      return jpegUrl;
    }
  }

  const finalJpeg = canvas.toDataURL('image/jpeg', 0.55);
  return finalJpeg && finalJpeg.startsWith('data:image/') ? finalJpeg : undefined;
}

export async function rasterizeImageToDataUrlAsync(
  rawSrc: unknown,
  opts: {
    size?: number;
    width?: number;
    height?: number;
    mime?: 'image/png' | 'image/jpeg';
    cover?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<string | undefined> {
  if (typeof rawSrc !== 'string') return undefined;
  const trimmed = sanitizeCardAssetUri(rawSrc);
  if (!trimmed) return undefined;

  const isStandardDataUri = STANDARD_RASTER_DATA_URI_RE.test(trimmed);
  const isCompactJpeg = COMPACT_JPEG_DATA_URI_RE.test(trimmed) && trimmed.length <= MAX_COMPACT_RASTER_CHARS;

  if (isCompactJpeg) {
    return trimmed;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return isStandardDataUri && trimmed.length <= 350_000 ? trimmed : undefined;
  }
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    return isStandardDataUri && trimmed.length <= 350_000 ? trimmed : undefined;
  }

  const targetW = Math.max(32, Math.min(512, Math.round(opts.width ?? opts.size ?? 128)));
  const targetH = Math.max(32, Math.min(512, Math.round(opts.height ?? opts.size ?? 128)));
  const mime = opts.mime ?? 'image/png';
  const cover = Boolean(opts.cover);
  const timeoutMs = opts.timeoutMs ?? 3500;
  const cacheKey = `${mime}|${targetW}x${targetH}|${cover ? '1' : '0'}|${trimmed}`;

  const cached = ASSET_DATA_URL_CACHE.get(cacheKey);
  if (cached) return cached;

  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    ctx = null;
  }

  if (!ctx) {
    return isStandardDataUri && trimmed.length <= 350_000 ? trimmed : undefined;
  }

  // Attempt CORS fetch -> Blob object URL first for remote https:// images so
  // cached non-CORS responses don't taint the canvas.
  let loadSrc = trimmed;
  let objectUrlToRevoke: string | null = null;
  if (
    /^https:\/\//i.test(trimmed) &&
    typeof fetch === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const fetchController = new AbortController();
    const fetchTimer = setTimeout(() => fetchController.abort(), timeoutMs);
    try {
      const resp = await fetch(trimmed, { mode: 'cors', signal: fetchController.signal });
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob && blob.size > 0 && blob.size <= MAX_ACCEPTED_DATA_URI_CHARS) {
          objectUrlToRevoke = URL.createObjectURL(blob);
          loadSrc = objectUrlToRevoke;
        }
      }
    } catch {
      // Fall back to direct Image load below
    } finally {
      clearTimeout(fetchTimer);
    }
  }

  const loaded = await new Promise<string | undefined>((resolve) => {
    let settled = false;
    const finish = (val: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (objectUrlToRevoke && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(objectUrlToRevoke);
        } catch {
          /* ignore */
        }
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(undefined), timeoutMs);

    try {
      const img = new Image();
      if (/^https?:\/\//i.test(loadSrc)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width || targetW;
          const nh = img.naturalHeight || img.height || targetH;
          if (nw <= 0 || nh <= 0) {
            finish(undefined);
            return;
          }
          const scale = cover
            ? Math.max(targetW / nw, targetH / nh)
            : Math.min(targetW / nw, targetH / nh);
          const drawW = nw * scale;
          const drawH = nh * scale;
          const dx = (targetW - drawW) / 2;
          const dy = (targetH - drawH) / 2;

          const dataUrl = encodeCanvasToBoundedDataUrl(
            canvas,
            ctx!,
            img,
            dx,
            dy,
            drawW,
            drawH,
            targetW,
            targetH,
            mime
          );
          if (dataUrl) {
            if (ASSET_DATA_URL_CACHE.size >= MAX_ASSET_CACHE_SIZE) {
              const firstKey = ASSET_DATA_URL_CACHE.keys().next().value;
              if (firstKey !== undefined) ASSET_DATA_URL_CACHE.delete(firstKey);
            }
            ASSET_DATA_URL_CACHE.set(cacheKey, dataUrl);
            finish(dataUrl);
          } else {
            finish(undefined);
          }
        } catch {
          finish(undefined);
        }
      };
      img.onerror = () => finish(undefined);
      img.src = loadSrc;
    } catch {
      finish(undefined);
    }
  });

  return loaded ?? (isStandardDataUri && trimmed.length <= 350_000 ? trimmed : undefined);
}
