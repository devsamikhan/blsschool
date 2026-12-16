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
  accountant: { accent: '#B45309', soft: '#FFFBEB', label: 'ACCOUNTANT' },
  admin: { accent: '#0F172A', soft: '#F1F5F9', label: 'ADMIN' },
  superadmin: { accent: '#0F172A', soft: '#F1F5F9', label: 'SUPER ADMIN' },
  parent: { accent: '#0E7490', soft: '#ECFEFF', label: 'PARENT' },
};

export function resolveCardRoleTheme(role?: string): CardRoleTheme {
  const key = String(role ?? '').trim().toLowerCase();
  if (key && ID_CARD_ROLE_THEMES[key]) {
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

export function getCardInitials(name?: string): string {
  const parts = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'BL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function resolveCardPrintLayoutMode(mode?: unknown): CardPrintLayoutMode {
  return String(mode ?? '').trim().toLowerCase() === 'duplex_sheet'
    ? 'duplex_sheet'
    : DEFAULT_CARD_PRINT_LAYOUT_MODE;
}

const ASSET_DATA_URL_CACHE = new Map<string, string>();
const MAX_ASSET_CACHE_SIZE = 300;
export const STANDARD_RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg);base64,/i;

export async function rasterizeImageToDataUrlAsync(
  rawSrc: unknown,
  opts: {
    size?: number;
    mime?: 'image/png' | 'image/jpeg';
    cover?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<string | undefined> {
  if (typeof rawSrc !== 'string') return undefined;
  const trimmed = rawSrc.trim();
  if (!trimmed) return undefined;

  const isStandardDataUri = STANDARD_RASTER_DATA_URI_RE.test(trimmed);
  if (isStandardDataUri && trimmed.length <= 350_000) {
    return trimmed;
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return isStandardDataUri ? trimmed : undefined;
  }
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    return isStandardDataUri ? trimmed : undefined;
  }

  const size = Math.max(32, Math.min(512, Math.round(opts.size ?? 128)));
  const mime = opts.mime ?? 'image/png';
  const cover = Boolean(opts.cover);
  const cacheKey = `${mime}|${size}|${cover ? '1' : '0'}|${trimmed}`;

  const cached = ASSET_DATA_URL_CACHE.get(cacheKey);
  if (cached) return cached;

  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    ctx = null;
  }

  if (!ctx) {
    return isStandardDataUri ? trimmed : undefined;
  }

  const loaded = await new Promise<string | undefined>((resolve) => {
    let settled = false;
    const finish = (val: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const timer = setTimeout(() => finish(undefined), opts.timeoutMs ?? 3500);

    try {
      const img = new Image();
      if (/^https?:\/\//i.test(trimmed)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width || size;
          const nh = img.naturalHeight || img.height || size;
          if (nw <= 0 || nh <= 0) {
            finish(undefined);
            return;
          }
          if (mime === 'image/jpeg') {
            ctx!.fillStyle = '#FFFFFF';
            ctx!.fillRect(0, 0, size, size);
          } else {
            ctx!.clearRect(0, 0, size, size);
          }
          const scale = cover
            ? Math.max(size / nw, size / nh)
            : Math.min(size / nw, size / nh);
          const drawW = nw * scale;
          const drawH = nh * scale;
          const dx = (size - drawW) / 2;
          const dy = (size - drawH) / 2;
          ctx!.drawImage(img, dx, dy, drawW, drawH);

          const dataUrl =
            mime === 'image/jpeg'
              ? canvas.toDataURL('image/jpeg', 0.86)
              : canvas.toDataURL('image/png');
          if (dataUrl && dataUrl.startsWith('data:image/')) {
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
      img.src = trimmed;
    } catch {
      finish(undefined);
    }
  });

  return loaded ?? (isStandardDataUri ? trimmed : undefined);
}
