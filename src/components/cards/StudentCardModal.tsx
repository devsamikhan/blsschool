import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  CalendarCheck2,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FlipHorizontal2,
  ImageDown,
  Loader2,
  Pencil,
  Phone,
  Printer,
  Share2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { SearchBar } from '@/components/common/SearchBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  CardPrintLayoutMode,
  DEFAULT_CARD_PRINT_LAYOUT_MODE,
  DEFAULT_CLASS_FALLBACK,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  getCardInitials,
  resolveCanonicalCardContact,
  resolveCanonicalCardRegNo,
  resolveIdCardRoleTheme,
} from '@/lib/pdf/idCardSpec';
import {
  DEFAULT_CARD_VALIDITY_LABEL,
  IdCardData,
  buildIdCardsPayload,
  downloadSmartIdCardsPdf,
  mapUsersToIdCards,
  prepareIdCardPrintHtml,
  resolveIdCardAssetsAsync,
} from '@/lib/pdf/idCardPrinter';
import { detectNativePdfPlatform } from '@/lib/pdf/nativePdfShare';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { shareA4PdfViaWhatsApp } from '@/lib/pdf/pythonPrintClient';
import { getQrBooleanMatrix } from '@/lib/pdf/qrMatrix';
import { cn } from '@/lib/utils';

export interface StudentCardModalProps {
  isOpen: boolean;
  onClose: () => void;
  students: User[];
  classes: Class[];
  schoolName?: string;
  schoolSubtitle?: string;
  schoolLogoUrl?: string;
  academicYear?: string;
  initialValidityLabel?: string;
  onValidityChange?: (nextValidity: string) => void;
  onPrevStudent?: () => void;
  onNextStudent?: () => void;
  studentPositionLabel?: string;
  printedByName?: string;
  printedByRole?: string;
}

export interface StudentAvatarProps {
  name: string;
  src?: string;
  className?: string;
  style?: React.CSSProperties;
  fallbackClassName?: string;
  fallbackStyle?: React.CSSProperties;
  showMissingPhotoBadge?: boolean;
}

/**
 * Shared student avatar with automatic `onError` monogram fallback and optional tucked missing-photo badge.
 */
export function StudentAvatar({
  name,
  src,
  className,
  style,
  fallbackClassName,
  fallbackStyle,
  showMissingPhotoBadge = false,
}: StudentAvatarProps) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  const cleanSrc = (src || '').trim();
  const hasPhoto = Boolean(cleanSrc) && !imgError;

  const avatarElement = hasPhoto ? (
    <img
      src={cleanSrc}
      alt={name}
      onError={() => setImgError(true)}
      className={cn('object-cover shrink-0', className)}
      style={style}
    />
  ) : (
    <div
      className={cn(
        'flex items-center justify-center font-extrabold shrink-0 select-none',
        className,
        fallbackClassName
      )}
      style={{ ...style, ...fallbackStyle }}
      aria-label={`${name} monogram`}
    >
      {getCardInitials(name)}
    </div>
  );

  if (!showMissingPhotoBadge || hasPhoto) {
    return avatarElement;
  }

  return (
    <div className="relative inline-flex shrink-0">
      {avatarElement}
      <span
        title="No photo — using monogram"
        className="absolute -bottom-1 -right-1 h-4 w-4 rounded-full bg-amber-100 dark:bg-amber-950 border border-amber-300 dark:border-amber-700 flex items-center justify-center shadow-sm"
      >
        <Camera className="h-2.5 w-2.5 text-amber-700 dark:text-amber-300" />
      </span>
    </div>
  );
}

function SchoolBrandLogo({
  src,
  schoolName,
  className,
}: {
  src?: string;
  schoolName: string;
  className?: string;
}) {
  const [stage, setStage] = useState<'primary' | 'bundled' | 'shield'>('primary');

  useEffect(() => {
    setStage('primary');
  }, [src]);

  const primarySrc = (src || '').trim() || BUNDLED_DEFAULT_LOGO_PATH;

  if (stage === 'shield') {
    return (
      <div
        className={cn(
          'rounded-lg bg-white border border-slate-200 p-0.5 flex items-center justify-center text-indigo-700 shrink-0',
          className
        )}
        aria-label={schoolName}
      >
        <ShieldCheck className="h-5 w-5" />
      </div>
    );
  }

  const activeSrc = stage === 'bundled' ? BUNDLED_DEFAULT_LOGO_PATH : primarySrc;

  return (
    <img
      src={activeSrc}
      alt={`${schoolName} Logo`}
      onError={() => {
        if (stage === 'primary' && primarySrc !== BUNDLED_DEFAULT_LOGO_PATH) {
          setStage('bundled');
        } else {
          setStage('shield');
        }
      }}
      className={cn(
        'rounded-lg bg-white border border-slate-200 p-0.5 object-contain shrink-0',
        className
      )}
    />
  );
}

export interface StudentIdCardSideProps {
  card: IdCardData;
  schoolName: string;
  schoolSubtitle?: string;
  schoolLogoUrl?: string;
  validityLabel: string;
  compact?: boolean;
  onCopyRegNo?: (reg: string) => void;
  copiedRegNo?: string | null;
  copyButtonTabIndex?: number;
}

/**
 * Minimalist Physical CR80 Front Side (`aspect-[85.6/53.98]`, always `#FFFFFF`, zero QR on front).
 */
export function StudentIdCardFront({
  card,
  schoolName,
  schoolSubtitle,
  schoolLogoUrl,
  validityLabel,
  compact = false,
  onCopyRegNo,
  copiedRegNo,
  copyButtonTabIndex,
}: StudentIdCardSideProps) {
  const roleKey = String(card.role || 'student').trim().toLowerCase();
  const theme = resolveIdCardRoleTheme(roleKey);
  const regNo = resolveCanonicalCardRegNo(card, 'BLS');
  const classOrDesig =
    card.classLabel?.trim() ||
    card.designation?.trim() ||
    (roleKey === 'student' ? DEFAULT_CLASS_FALLBACK : theme.label);
  const contact = resolveCanonicalCardContact(card.emergencyPhone).formatted;
  const fatherNameValue = card.fatherName?.trim() || '—';
  const secondaryLabel =
    roleKey === 'student' || card.fatherName?.trim() ? 'Father Name' : 'Designation';
  const secondaryValue =
    roleKey === 'student' || card.fatherName?.trim() ? fatherNameValue : classOrDesig;
  const resolvedValidity =
    validityLabel?.trim() || card.validityLabel?.trim() || DEFAULT_CARD_VALIDITY_LABEL;
  const cleanSubtitle = (schoolSubtitle || '').trim();
  const isCopied = copiedRegNo === regNo;

  return (
    <article
      className={cn(
        'w-full min-w-0 aspect-[85.6/53.98] rounded-xl border border-slate-200 bg-white text-slate-900 shadow-md overflow-hidden flex flex-col justify-between select-none',
        compact ? 'text-[10.5px]' : 'text-xs'
      )}
    >
      {/* Prominent Branded Top Header (Logo + Full Bold School Name + Role Pill) */}
      <header
        className={cn(
          'flex items-center justify-between gap-2 shrink-0 text-white',
          compact ? 'px-2.5 py-1.5 min-h-[36px]' : 'px-3 sm:px-3.5 py-1.5 sm:py-2 min-h-[44px] sm:min-h-[50px]'
        )}
        style={{ backgroundColor: theme.accent }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <SchoolBrandLogo
            src={schoolLogoUrl}
            schoolName={schoolName}
            className={compact ? 'h-6 w-6 sm:h-7 sm:w-7' : 'h-8 w-8 sm:h-9 sm:w-9'}
          />
          <div className="min-w-0 flex-1">
            <div
              className={cn(
                'font-black uppercase tracking-tight text-white leading-[1.12] break-words line-clamp-2',
                compact ? 'text-[9.5px] sm:text-[10px]' : 'text-[11px] sm:text-[12px]'
              )}
              title={schoolName}
            >
              {schoolName}
            </div>
            {!compact &&
              Boolean(cleanSubtitle) &&
              cleanSubtitle.length <= 36 &&
              cleanSubtitle.toLowerCase() !== schoolName.trim().toLowerCase() && (
                <div className="text-[8px] sm:text-[8.5px] font-semibold text-white/85 truncate leading-tight">
                  {cleanSubtitle}
                </div>
              )}
          </div>
        </div>
        <span
          className="shrink-0 rounded-full bg-white px-2 sm:px-2.5 py-0.5 text-[8.5px] sm:text-[9.5px] font-extrabold tracking-wider shadow-sm"
          style={{ color: theme.accent }}
        >
          {theme.label}
        </span>
      </header>

      {/* Spacious Center Body (Zero QR on Front) */}
      <div
        className={cn(
          'flex-1 min-h-0 flex items-center bg-white',
          compact ? 'px-2.5 py-1.5 gap-2.5' : 'px-3 sm:px-3.5 py-1.5 sm:py-2 gap-2.5 sm:gap-3.5'
        )}
      >
        <StudentAvatar
          name={card.name}
          src={card.profilePic}
          className={cn(
            'rounded-xl border-2 shadow-sm',
            compact
              ? 'w-11 h-[54px] text-xs'
              : 'w-[54px] h-[66px] sm:w-[66px] sm:h-[82px] text-sm sm:text-base'
          )}
          style={{ borderColor: theme.accent }}
          fallbackStyle={{
            backgroundColor: theme.soft,
            color: theme.accent,
            borderColor: theme.accent,
          }}
        />

        <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5 sm:gap-1">
          <div className="flex items-start justify-between gap-1.5 min-w-0">
            <h4
              className={cn(
                'font-extrabold text-slate-900 leading-tight truncate min-w-0',
                compact ? 'text-xs' : 'text-[13px] sm:text-[15px]'
              )}
              title={card.name}
            >
              {card.name}
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {onCopyRegNo ? (
              <button
                type="button"
                tabIndex={copyButtonTabIndex}
                onClick={(e) => {
                  e.stopPropagation();
                  onCopyRegNo(regNo);
                }}
                title={`Copy ${regNo}`}
                aria-label={`Copy registration number ${regNo}`}
                className="relative z-20 pointer-events-auto inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[9.5px] sm:text-[10.5px] font-extrabold tracking-tight hover:opacity-85 transition-opacity max-w-full after:absolute after:-inset-y-2 after:-inset-x-1 after:content-['']"
                style={{ backgroundColor: theme.soft, color: theme.accent }}
              >
                <span className="truncate">{regNo}</span>
                {isCopied ? (
                  <Check className="h-2.5 w-2.5 shrink-0 text-emerald-700" />
                ) : (
                  <Copy className="h-2.5 w-2.5 shrink-0 opacity-75" />
                )}
              </button>
            ) : (
              <span
                className="inline-flex items-center rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[9.5px] sm:text-[10.5px] font-extrabold tracking-tight max-w-full truncate"
                style={{ backgroundColor: theme.soft, color: theme.accent }}
              >
                {regNo}
              </span>
            )}
            <span
              className={cn(
                'inline-flex items-center rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-bold text-slate-700 max-w-full truncate',
                compact ? 'text-[9px]' : 'text-[9.5px] sm:text-[10px]'
              )}
              title={classOrDesig}
            >
              {classOrDesig}
            </span>
          </div>

          <div className="text-[10px] sm:text-[11.5px] text-slate-700 truncate leading-tight">
            <span className="font-semibold text-slate-600">{secondaryLabel}: </span>
            <span className="font-bold text-slate-800">{secondaryValue}</span>
          </div>

          <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-mono font-bold text-slate-800 truncate leading-tight">
            <Phone className="h-3 w-3 shrink-0 text-emerald-700" />
            <span className="truncate">{contact}</span>
          </div>
        </div>
      </div>

      {/* Slim Bottom Validity Footer */}
      <footer
        className={cn(
          'border-t border-slate-200 flex items-center justify-between gap-2 shrink-0',
          compact ? 'px-2.5 py-1' : 'px-3 sm:px-3.5 py-1.5'
        )}
        style={{ backgroundColor: theme.soft }}
      >
        <span
          className={cn(
            'inline-flex max-w-full items-center gap-1 font-extrabold min-w-0',
            compact ? 'text-[9px]' : 'text-[9.5px] sm:text-[10.5px]'
          )}
          style={{ color: theme.accent }}
        >
          <CalendarCheck2 className="h-3 w-3 shrink-0" />
          <span className="truncate">{resolvedValidity}</span>
        </span>

        <span
          className={cn(
            'inline-flex items-center gap-1 font-extrabold shrink-0',
            compact ? 'text-[8.5px]' : 'text-[9px] sm:text-[10px]'
          )}
          style={{ color: theme.accent }}
        >
          <ShieldCheck className="h-3 w-3 shrink-0" />
          <span>Official ID</span>
        </span>
      </footer>
    </article>
  );
}

/**
 * Minimalist Physical CR80 Back Side (`aspect-[85.6/53.98]`, pure `#FFFFFF`, ONLY centered scannable QR).
 */
export function StudentIdCardBack({ card }: { card: IdCardData }) {
  const regNo = resolveCanonicalCardRegNo(card, 'BLS');

  return (
    <article
      className="w-full min-w-0 aspect-[85.6/53.98] rounded-xl border border-slate-200 bg-white shadow-md overflow-hidden flex items-center justify-center p-1.5 sm:p-2 select-none"
      aria-label={`ID Card Back QR for ${card.name}`}
    >
      <QRCodeSVG
        value={regNo}
        size={220}
        level="M"
        marginSize={4}
        bgColor="#FFFFFF"
        fgColor="#0F172A"
        title={`Student Reg No ${regNo}`}
        className="w-[46%] max-h-[74%] h-auto aspect-square block"
      />
    </article>
  );
}

/**
 * Backward-compatible live card preview wrapper (renders CR80 Front + Back pair).
 */
export function LiveStudentIdCardPreview(props: StudentIdCardSideProps) {
  return (
    <div className="bg-slate-100/90 dark:bg-slate-950/60 p-2 sm:p-3 rounded-2xl grid grid-cols-1 sm:grid-cols-2 gap-3">
      <StudentIdCardFront {...props} />
      <StudentIdCardBack card={props.card} />
    </div>
  );
}

const CARDS_PER_SHEET = 8;

type MobileSideTab = 'flip' | 'front' | 'back';
type DesktopSideTab = 'both' | 'front' | 'back';
type BatchViewTab = 'pairs' | 'fronts' | 'backs';
type BatchExportScope = 'filtered' | 'all';

function sanitizePngFilename(regNo: string): string {
  const cleaned = regNo
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `${cleaned || 'student'}_id_card.png`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const safe = String(text ?? '');
  if (ctx.measureText(safe).width <= maxWidth) return safe;
  const ellipsis = '…';
  let end = safe.length;
  while (end > 1 && ctx.measureText(safe.slice(0, end) + ellipsis).width > maxWidth) {
    end -= 1;
  }
  return safe.slice(0, end) + ellipsis;
}

function loadCanvasImageAsync(src?: string, timeoutMs = 4000): Promise<HTMLImageElement | null> {
  const clean = (src || '').trim();
  if (!clean || typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      const img = new Image();
      if (/^https?:\/\//i.test(clean)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        const nw = img.naturalWidth || img.width;
        const nh = img.naturalHeight || img.height;
        finish(nw > 0 && nh > 0 ? img : null);
      };
      img.onerror = () => finish(null);
      img.src = clean;
    } catch {
      finish(null);
    }
  });
}

/**
 * Renders a 3x CR80 (300 DPI: 1011×638 per side) Side-by-Side Front + Back PNG Blob.
 */
async function renderIdCardPairPngAsync(
  card: IdCardData,
  opts: {
    schoolName: string;
    schoolSubtitle?: string;
    schoolLogoUrl?: string;
    validityLabel: string;
  }
): Promise<Blob> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas PNG export requires a browser environment.');
  }

  const resolved = await resolveIdCardAssetsAsync([card], {
    schoolName: opts.schoolName,
    schoolSubtitle: opts.schoolSubtitle,
    schoolLogoUrl: opts.schoolLogoUrl,
    validityLabel: opts.validityLabel,
  });
  const activeCard = resolved.cards[0] || card;
  const [avatarImg, logoImg] = await Promise.all([
    loadCanvasImageAsync(activeCard.profilePic),
    loadCanvasImageAsync(resolved.logoDataUrl || opts.schoolLogoUrl || BUNDLED_DEFAULT_LOGO_PATH),
  ]);

  const cardW = 1011;
  const cardH = 638;
  const pad = 48;
  const gap = 40;
  const labelH = 44;

  const canvas = document.createElement('canvas');
  canvas.width = pad * 2 + cardW * 2 + gap;
  canvas.height = pad * 2 + labelH + cardH;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const sansFont = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const monoFont = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  // Studio mat background
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle side captions
  ctx.fillStyle = '#475569';
  ctx.font = `800 20px ${sansFont}`;
  ctx.textBaseline = 'middle';
  ctx.fillText('FRONT SIDE', pad + 8, pad + 18);
  ctx.fillText('BACK SIDE (ISO-18004 QR)', pad + cardW + gap + 8, pad + 18);

  const cardY = pad + labelH;
  const frontX = pad;
  const backX = pad + cardW + gap;
  const cardRadius = 28;

  const roleKey = String(activeCard.role || 'student').trim().toLowerCase();
  const theme = resolveIdCardRoleTheme(roleKey);
  const regNo = resolveCanonicalCardRegNo(activeCard, 'BLS');
  const classOrDesig =
    activeCard.classLabel?.trim() ||
    activeCard.designation?.trim() ||
    (roleKey === 'student' ? DEFAULT_CLASS_FALLBACK : theme.label);
  const contact = resolveCanonicalCardContact(activeCard.emergencyPhone).formatted;
  const fatherNameValue = activeCard.fatherName?.trim() || '—';
  const showFatherField = roleKey === 'student' || Boolean(activeCard.fatherName?.trim());
  const secondaryLabel = showFatherField ? 'Father Name:' : 'Designation:';
  const secondaryValue = showFatherField ? fatherNameValue : classOrDesig;
  const resolvedValidity =
    opts.validityLabel.trim() || activeCard.validityLabel?.trim() || DEFAULT_CARD_VALIDITY_LABEL;
  const cleanSubtitle = (opts.schoolSubtitle || '').trim();
  const showSubtitle =
    Boolean(cleanSubtitle) &&
    cleanSubtitle.length <= 42 &&
    cleanSubtitle.toLowerCase() !== opts.schoolName.trim().toLowerCase();

  // ================= FRONT CARD =================
  ctx.save();
  drawRoundedRectPath(ctx, frontX, cardY, cardW, cardH, cardRadius);
  ctx.clip();

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(frontX, cardY, cardW, cardH);

  // Header bar (Prominent Logo + Full Bold Wrapped School Name + Role Badge)
  const headerH = 148;
  ctx.fillStyle = theme.accent;
  ctx.fillRect(frontX, cardY, cardW, headerH);

  // Header logo box
  const logoSize = 98;
  const logoX = frontX + 34;
  const logoY = cardY + (headerH - logoSize) / 2;
  drawRoundedRectPath(ctx, logoX, logoY, logoSize, logoSize, 18);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.stroke();

  if (logoImg) {
    const innerPad = 10;
    const avail = logoSize - innerPad * 2;
    const nw = logoImg.naturalWidth || logoImg.width;
    const nh = logoImg.naturalHeight || logoImg.height;
    const scale = Math.min(avail / nw, avail / nh);
    const dw = nw * scale;
    const dh = nh * scale;
    ctx.drawImage(
      logoImg,
      logoX + (logoSize - dw) / 2,
      logoY + (logoSize - dh) / 2,
      dw,
      dh
    );
  } else {
    ctx.fillStyle = theme.accent;
    ctx.font = `900 26px ${sansFont}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('BLS', logoX + logoSize / 2, logoY + logoSize / 2);
  }

  // Role badge pill
  ctx.font = `800 21px ${sansFont}`;
  const badgeTextW = ctx.measureText(theme.label).width;
  const badgePadX = 22;
  const badgeW = badgeTextW + badgePadX * 2;
  const badgeH = 42;
  const badgeX = frontX + cardW - 34 - badgeW;
  const badgeY = cardY + (headerH - badgeH) / 2;
  drawRoundedRectPath(ctx, badgeX, badgeY, badgeW, badgeH, badgeH / 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.fillStyle = theme.accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(theme.label, badgeX + badgeW / 2, badgeY + badgeH / 2 + 1);

  // Wrapped full bold school name in header (up to 2 lines, zero ugly early ellipsis)
  const schoolTextX = logoX + logoSize + 22;
  const maxSchoolW = badgeX - schoolTextX - 20;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  const upperSchool = opts.schoolName.trim().toUpperCase();
  ctx.font = `900 29px ${sansFont}`;
  const wrapSchoolLines = (text: string, maxW: number): string[] => {
    if (ctx.measureText(text).width <= maxW) return [text];
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (!current || ctx.measureText(candidate).width <= maxW) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
    if (lines.length <= 2) return lines;
    return [lines[0], truncateCanvasText(ctx, lines.slice(1).join(' '), maxW)];
  };
  let schoolLines = wrapSchoolLines(upperSchool, maxSchoolW);
  if (schoolLines.length > 1) {
    ctx.font = `900 26px ${sansFont}`;
    schoolLines = wrapSchoolLines(upperSchool, maxSchoolW);
  }
  const schoolLineH = 31;
  const schoolBlockTop =
    cardY +
    headerH / 2 -
    ((schoolLines.length - 1) * schoolLineH) / 2 -
    (showSubtitle && schoolLines.length === 1 ? 12 : 0);
  schoolLines.forEach((line, idx) => {
    ctx.fillText(line, schoolTextX, schoolBlockTop + idx * schoolLineH);
  });
  if (showSubtitle && schoolLines.length === 1) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `600 18px ${sansFont}`;
    ctx.fillText(
      truncateCanvasText(ctx, cleanSubtitle, maxSchoolW),
      schoolTextX,
      schoolBlockTop + 26
    );
  }

  // Slim Validity Footer bar
  const footerH = 88;
  const footerY = cardY + cardH - footerH;
  ctx.fillStyle = theme.soft;
  ctx.fillRect(frontX, footerY, cardW, footerH);
  ctx.fillStyle = '#CBD5E1';
  ctx.fillRect(frontX, footerY, cardW, 2);

  // Validity text on left of footer
  ctx.font = `800 22px ${sansFont}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.accent;
  const officialText = 'Official ID';
  const officialW = ctx.measureText(officialText).width;
  const maxFooterValW = cardW - 68 - officialW - 24;
  ctx.fillText(
    truncateCanvasText(ctx, resolvedValidity, maxFooterValW),
    frontX + 34,
    footerY + footerH / 2 + 1
  );

  // Official ID tag on right of footer
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.accent;
  ctx.fillText(officialText, frontX + cardW - 34, footerY + footerH / 2 + 1);

  // Body area
  const bodyY = cardY + headerH;
  const bodyH = footerY - bodyY;
  const avatarW = 200;
  const avatarH = 248;
  const avatarX = frontX + 34;
  const avatarY = bodyY + (bodyH - avatarH) / 2;

  ctx.save();
  drawRoundedRectPath(ctx, avatarX, avatarY, avatarW, avatarH, 22);
  ctx.clip();
  if (avatarImg) {
    const nw = avatarImg.naturalWidth || avatarImg.width;
    const nh = avatarImg.naturalHeight || avatarImg.height;
    const scale = Math.max(avatarW / nw, avatarH / nh);
    const dw = nw * scale;
    const dh = nh * scale;
    ctx.drawImage(
      avatarImg,
      avatarX + (avatarW - dw) / 2,
      avatarY + (avatarH - dh) / 2,
      dw,
      dh
    );
  } else {
    ctx.fillStyle = theme.soft;
    ctx.fillRect(avatarX, avatarY, avatarW, avatarH);
    ctx.fillStyle = theme.accent;
    ctx.font = `800 54px ${sansFont}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getCardInitials(activeCard.name), avatarX + avatarW / 2, avatarY + avatarH / 2);
  }
  ctx.restore();

  drawRoundedRectPath(ctx, avatarX, avatarY, avatarW, avatarH, 22);
  ctx.lineWidth = 4;
  ctx.strokeStyle = theme.accent;
  ctx.stroke();

  // Details column
  const detailsX = avatarX + avatarW + 34;
  const maxDetailsW = frontX + cardW - 34 - detailsX;
  let curY = bodyY + 86;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  ctx.font = `800 38px ${sansFont}`;
  ctx.fillText(truncateCanvasText(ctx, activeCard.name, maxDetailsW), detailsX, curY);

  // Reg chip + Class badge side-by-side
  curY += 62;
  ctx.font = `800 23px ${monoFont}`;
  const regText = truncateCanvasText(ctx, regNo, maxDetailsW * 0.62 - 24);
  const regChipW = ctx.measureText(regText).width + 26;
  const chipH = 42;
  drawRoundedRectPath(ctx, detailsX, curY - chipH / 2, regChipW, chipH, 10);
  ctx.fillStyle = theme.soft;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();
  ctx.fillStyle = theme.accent;
  ctx.fillText(regText, detailsX + 13, curY + 1);

  const classX = detailsX + regChipW + 12;
  const availClassW = frontX + cardW - 34 - classX;
  if (availClassW > 90) {
    ctx.font = `700 21px ${sansFont}`;
    const clsText = truncateCanvasText(ctx, classOrDesig, availClassW - 24);
    const clsW = ctx.measureText(clsText).width + 24;
    drawRoundedRectPath(ctx, classX, curY - chipH / 2, clsW, chipH, 10);
    ctx.fillStyle = '#F1F5F9';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();
    ctx.fillStyle = '#334155';
    ctx.fillText(clsText, classX + 12, curY + 1);
  }

  // Secondary row (Father Name / Designation)
  curY += 62;
  ctx.font = `600 23px ${sansFont}`;
  const secLbl = `${secondaryLabel} `;
  const secLblW = ctx.measureText(secLbl).width;
  ctx.fillStyle = '#475569';
  ctx.fillText(secLbl, detailsX, curY);
  ctx.font = `700 24px ${sansFont}`;
  ctx.fillStyle = '#1E293B';
  ctx.fillText(
    truncateCanvasText(ctx, secondaryValue, Math.max(60, maxDetailsW - secLblW)),
    detailsX + secLblW,
    curY
  );

  // Contact row
  curY += 54;
  ctx.font = `700 24px ${monoFont}`;
  ctx.fillStyle = '#047857';
  ctx.fillText('TEL', detailsX, curY);
  const telW = ctx.measureText('TEL ').width;
  ctx.fillStyle = '#1E293B';
  ctx.fillText(
    truncateCanvasText(ctx, contact, Math.max(60, maxDetailsW - telW)),
    detailsX + telW,
    curY
  );

  ctx.restore();

  drawRoundedRectPath(ctx, frontX, cardY, cardW, cardH, cardRadius);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#CBD5E1';
  ctx.stroke();

  // ================= BACK CARD (PURE #FFFFFF + CRISP QR) =================
  ctx.save();
  drawRoundedRectPath(ctx, backX, cardY, cardW, cardH, cardRadius);
  ctx.clip();

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(backX, cardY, cardW, cardH);

  const matrix = getQrBooleanMatrix(regNo);
  const n = matrix.length;
  const quiet = 4;
  const totalModules = n + quiet * 2;
  const maxQrPx = Math.floor(cardH * 0.74);
  const modulePx = Math.max(2, Math.floor(maxQrPx / totalModules));
  const qrSize = modulePx * totalModules;
  const qrX = Math.round(backX + (cardW - qrSize) / 2);
  const qrY = Math.round(cardY + (cardH - qrSize) / 2);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(qrX, qrY, qrSize, qrSize);
  ctx.fillStyle = '#0F172A';
  for (let r = 0; r < n; r += 1) {
    const row = matrix[r];
    for (let c = 0; c < n; c += 1) {
      if (row[c]) {
        ctx.fillRect(
          qrX + (c + quiet) * modulePx,
          qrY + (r + quiet) * modulePx,
          modulePx,
          modulePx
        );
      }
    }
  }
  ctx.restore();

  drawRoundedRectPath(ctx, backX, cardY, cardW, cardH, cardRadius);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#CBD5E1';
  ctx.stroke();

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
        return;
      }
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const base64 = dataUrl.split(',')[1] || '';
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
        resolve(new Blob([bytes], { type: 'image/png' }));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to encode ID card PNG.'));
      }
    }, 'image/png');
  });
}

async function triggerPngDownloadAsync(
  blob: Blob,
  filename: string,
  shareTitle: string
): Promise<'shared' | 'downloaded'> {
  if (
    detectNativePdfPlatform() === 'android' &&
    typeof File !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function'
  ) {
    const file = new File([blob], filename, { type: 'image/png' });
    if (!navigator.canShare || navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: shareTitle });
        return 'shared';
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return 'shared';
        }
      }
    }
  }

  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('File download is unavailable in this environment.');
  }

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
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return 'downloaded';
}

export function StudentCardModal({
  isOpen,
  onClose,
  students,
  classes,
  schoolName = DEFAULT_SCHOOL_NAME,
  schoolSubtitle = DEFAULT_SCHOOL_SUBTITLE,
  schoolLogoUrl = BUNDLED_DEFAULT_LOGO_PATH,
  academicYear = '2026-2027',
  initialValidityLabel = DEFAULT_CARD_VALIDITY_LABEL,
  onValidityChange,
  onPrevStudent,
  onNextStudent,
  studentPositionLabel,
  printedByName,
  printedByRole,
}: StudentCardModalProps) {
  const [validityLabel, setValidityLabel] = useState(
    initialValidityLabel || DEFAULT_CARD_VALIDITY_LABEL
  );
  const [isEditingValidity, setIsEditingValidity] = useState(false);
  const [printLayoutMode, setPrintLayoutMode] = useState<CardPrintLayoutMode>(
    DEFAULT_CARD_PRINT_LAYOUT_MODE
  );
  const [mobileSideTab, setMobileSideTab] = useState<MobileSideTab>('flip');
  const [desktopSideTab, setDesktopSideTab] = useState<DesktopSideTab>('both');
  const [isCardFlipped, setIsCardFlipped] = useState(false);
  const [batchViewTab, setBatchViewTab] = useState<BatchViewTab>('pairs');
  const [batchSearch, setBatchSearch] = useState('');
  const [batchExportScope, setBatchExportScope] = useState<BatchExportScope>('filtered');
  const [activeSheet, setActiveSheet] = useState(1);
  const [copiedRegNo, setCopiedRegNo] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isDownloadingPng, setIsDownloadingPng] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isSharingWa, setIsSharingWa] = useState(false);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frontFaceRef = useRef<HTMLDivElement>(null);
  const backFaceRef = useRef<HTMLDivElement>(null);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearCopyTimer(), [clearCopyTimer]);

  const resolvedSchoolName = (schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const resolvedSchoolSubtitle = (schoolSubtitle || '').trim() || DEFAULT_SCHOOL_SUBTITLE;
  const resolvedLogoUrl = (schoolLogoUrl || '').trim() || BUNDLED_DEFAULT_LOGO_PATH;

  const effectiveValidity = validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL;

  const cards = useMemo(
    () => mapUsersToIdCards(students, classes, effectiveValidity),
    [students, classes, effectiveValidity]
  );

  const isSingle = cards.length === 1;
  const primaryStudent = students[0];
  const primaryCard = cards[0];

  useEffect(() => {
    if (isOpen) {
      setValidityLabel(initialValidityLabel || DEFAULT_CARD_VALIDITY_LABEL);
      setIsEditingValidity(false);
      setPrintLayoutMode(DEFAULT_CARD_PRINT_LAYOUT_MODE);
      setMobileSideTab('flip');
      setDesktopSideTab('both');
      setIsCardFlipped(false);
      setBatchViewTab('pairs');
      setBatchSearch('');
      setBatchExportScope('filtered');
      setActiveSheet(1);
      setCopiedRegNo(null);
    } else {
      clearCopyTimer();
      setCopiedRegNo(null);
    }
  }, [isOpen, initialValidityLabel, students.length, clearCopyTimer]);

  useEffect(() => {
    clearCopyTimer();
    setIsCardFlipped(false);
    setCopiedRegNo(null);
    setActiveSheet(1);
  }, [primaryCard?.id, clearCopyTimer]);

  useEffect(() => {
    if (frontFaceRef.current) {
      frontFaceRef.current.toggleAttribute('inert', isCardFlipped);
    }
    if (backFaceRef.current) {
      backFaceRef.current.toggleAttribute('inert', !isCardFlipped);
    }
  }, [isCardFlipped, isOpen, mobileSideTab, isSingle, primaryCard?.id]);

  const missingRegNoCount = useMemo(
    () => cards.filter((c) => !c.regNo?.trim()).length,
    [cards]
  );

  const filteredBatchCards = useMemo(() => {
    if (isSingle || !batchSearch.trim()) return cards;
    return smartSearchFilter(cards, batchSearch, (c) => [
      { value: c.name, weight: 1.35 },
      { value: resolveCanonicalCardRegNo(c, 'BLS'), weight: 1.5, isId: true },
      { value: c.schoolId, weight: 1.4, isId: true },
      c.classLabel,
      { value: c.fatherName, weight: 1.1 },
      { value: c.emergencyPhone, weight: 1.25, isPhone: true },
    ]);
  }, [cards, isSingle, batchSearch]);

  const isBatchFiltered = !isSingle && batchSearch.trim().length > 0;
  const useFilteredExport = isBatchFiltered && batchExportScope === 'filtered';
  const exportCards = useFilteredExport ? filteredBatchCards : cards;
  const exportStudents = useMemo(() => {
    if (!useFilteredExport) return students;
    const filteredIds = new Set(filteredBatchCards.map((c) => c.id));
    return students.filter((s) => filteredIds.has(s.id));
  }, [useFilteredExport, students, filteredBatchCards]);

  const totalSheets = Math.max(1, Math.ceil(filteredBatchCards.length / CARDS_PER_SHEET));
  const clampedSheet = Math.min(Math.max(1, activeSheet), totalSheets);

  const sheetCards = useMemo(() => {
    if (isSingle) return cards;
    const start = (clampedSheet - 1) * CARDS_PER_SHEET;
    return filteredBatchCards.slice(start, start + CARDS_PER_SHEET);
  }, [cards, filteredBatchCards, isSingle, clampedSheet]);

  useEffect(() => {
    setActiveSheet(1);
    if (!batchSearch.trim()) {
      setBatchExportScope('filtered');
    }
  }, [batchSearch]);

  const validityPresets = useMemo(() => {
    const cleanYear = academicYear.trim();
    const yearMatches = cleanYear.match(/\d{4}/g);
    const startYear = yearMatches?.[0] ? Number(yearMatches[0]) : new Date().getFullYear();
    const endYear = yearMatches?.[1] ? Number(yearMatches[1]) : startYear + 1;
    const rangePreset = `Valid from ${startYear} - ${endYear}`;
    const twoYearPreset = `Valid from ${startYear} - ${startYear + 2}`;
    const sessionPreset = cleanYear ? `Session ${cleanYear}` : `Session ${startYear}-${endYear}`;

    return Array.from(
      new Set(
        [
          DEFAULT_CARD_VALIDITY_LABEL,
          rangePreset,
          twoYearPreset,
          sessionPreset,
        ].filter((v): v is string => Boolean(v && v.trim()))
      )
    );
  }, [academicYear]);

  const applyValidity = useCallback(
    (rawValue: string, closeEditor = true) => {
      const next = rawValue.trim() || DEFAULT_CARD_VALIDITY_LABEL;
      setValidityLabel(next);
      if (closeEditor) {
        setIsEditingValidity(false);
      }
      onValidityChange?.(next);
    },
    [onValidityChange]
  );

  const primaryRegNo = primaryCard ? resolveCanonicalCardRegNo(primaryCard, 'BLS') : 'BLS';

  const safeSlug = useMemo(() => {
    if (isSingle && primaryCard) {
      return (primaryCard.regNo?.trim() || primaryCard.name || 'student')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    }
    return `class_cards_${exportCards.length}`;
  }, [isSingle, primaryCard, exportCards.length]);

  const pdfFilename = `bls_id_card_${safeSlug || 'batch'}.pdf`;

  const printOptions = useMemo(
    () => ({
      schoolName: resolvedSchoolName,
      schoolSubtitle: resolvedSchoolSubtitle,
      schoolLogoUrl: resolvedLogoUrl,
      academicYear,
      validityLabel: effectiveValidity,
      printedByName,
      printedByRole,
      filename: pdfFilename,
      classes,
      printLayoutMode,
    }),
    [
      resolvedSchoolName,
      resolvedSchoolSubtitle,
      resolvedLogoUrl,
      academicYear,
      effectiveValidity,
      printedByName,
      printedByRole,
      pdfFilename,
      classes,
      printLayoutMode,
    ]
  );

  const handleCopyRegNo = async (regNo: string) => {
    clearCopyTimer();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(regNo);
      }
      setCopiedRegNo(regNo);
      toast.success(`Copied Reg No: ${regNo}`);
      copyTimerRef.current = setTimeout(() => {
        setCopiedRegNo((prev) => (prev === regNo ? null : prev));
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      toast.info(`Reg No: ${regNo}`);
    }
  };

  const handlePrint = async () => {
    if (exportCards.length === 0 || isPrinting) {
      if (exportCards.length === 0) toast.info('No student cards selected to print.');
      return;
    }
    setIsPrinting(true);
    try {
      const html = await prepareIdCardPrintHtml(exportCards, printOptions);
      const result = printHtmlContentSafely(html, {
        title: isSingle
          ? `${primaryCard?.name || 'Student'} ID Card`
          : `${resolvedSchoolName} Student ID Cards`,
        downloadFallbackFilename: pdfFilename.replace(/\.pdf$/i, '.html'),
      });

      if (result.method === 'download') {
        toast.info('Direct print is unavailable on this device — downloaded printable ID cards HTML. Open it to print.');
      } else if (result.ok) {
        toast.success(
          isSingle
            ? `Print dialog opened for ${primaryCard?.name || 'student'}.`
            : `Print dialog opened (${exportCards.length} cards).`
        );
      } else {
        toast.error('Unable to start printing on this device. Please use Download A4 PDF instead.');
      }
    } catch {
      toast.error('Failed to prepare ID card print preview.');
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPng = async () => {
    if (!isSingle || !primaryCard || isDownloadingPng) return;
    setIsDownloadingPng(true);
    try {
      const pngBlob = await renderIdCardPairPngAsync(primaryCard, {
        schoolName: resolvedSchoolName,
        schoolSubtitle: resolvedSchoolSubtitle,
        schoolLogoUrl: resolvedLogoUrl,
        validityLabel: effectiveValidity,
      });
      const filename = sanitizePngFilename(primaryRegNo);
      const action = await triggerPngDownloadAsync(
        pngBlob,
        filename,
        `${primaryCard.name} ID Card`
      );
      toast.success(
        action === 'shared'
          ? `ID Card PNG ready (${filename}).`
          : `Downloaded high-DPI ID Card PNG (${filename}).`
      );
    } catch {
      toast.error('Failed to export ID Card PNG.');
    } finally {
      setIsDownloadingPng(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (exportStudents.length === 0 || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const res = await downloadSmartIdCardsPdf(exportStudents, classes, printOptions);
      if (res.ok) {
        toast.success(
          res.mode === 'python_pdf'
            ? `Downloaded crisp Python A4 PDF (${exportCards.length} card${exportCards.length > 1 ? 's' : ''}).`
            : `Downloaded A4 ID Card PDF (${exportCards.length} card${exportCards.length > 1 ? 's' : ''}).`
        );
      } else {
        toast.error('Failed to generate ID Card PDF.');
      }
    } catch {
      toast.error('Unable to generate ID Card PDF.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleWhatsAppShare = async () => {
    if (exportCards.length === 0 || isSharingWa) return;
    setIsSharingWa(true);
    try {
      const resolved = await resolveIdCardAssetsAsync(exportCards, printOptions);
      const payload = buildIdCardsPayload(resolved.cards, {
        ...printOptions,
        logoDataUrl: resolved.logoDataUrl,
      });
      const canonicalPhone =
        isSingle && primaryStudent
          ? resolveCanonicalCardContact(primaryStudent.whatsappPhone, primaryStudent.phone)
          : { formatted: 'N/A', isValid: false };
      const targetPhone =
        canonicalPhone.formatted !== 'N/A' ? canonicalPhone.formatted : undefined;
      const shareText =
        isSingle && primaryCard
          ? `${resolvedSchoolName} - Student ID Card for ${primaryCard.name} (Reg: ${primaryRegNo}, ${effectiveValidity})`
          : `${resolvedSchoolName} - Student ID Cards Sheet (${exportCards.length} students, ${effectiveValidity})`;

      const res = await shareA4PdfViaWhatsApp('id-cards', payload, pdfFilename, {
        title: isSingle
          ? `ID Card - ${primaryCard?.name || 'Student'}`
          : `${resolvedSchoolName} Student ID Cards A4 PDF`,
        text: shareText,
        phone: targetPhone,
      });

      if (res.ok) {
        toast.success(
          targetPhone
            ? `ID Card PDF ready for WhatsApp (${targetPhone}).`
            : `ID Cards A4 PDF ready to share (${exportCards.length} cards).`
        );
      } else {
        toast.error('Could not prepare ID Card PDF for sharing.');
      }
    } catch {
      toast.error('WhatsApp / PDF Share failed.');
    } finally {
      setIsSharingWa(false);
    }
  };

  const modalTitle =
    isSingle && primaryCard
      ? `Student ID Card — ${primaryCard.name}`
      : `Batch ID Cards (${cards.length} Student${cards.length === 1 ? '' : 's'})`;

  const modalSubtitle =
    isSingle && primaryCard
      ? `Reg No: ${primaryRegNo} · CR80 Front & Back`
      : `${printLayoutMode === 'fold_pair' ? 'Fold Pairs (4/page)' : 'Duplex 2-Sided (8/page)'}`;

  const modalFooter = (
    <div
      className={cn(
        'grid gap-2 min-w-0',
        isSingle ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
      )}
    >
      <Button
        type="button"
        variant="outline"
        onClick={handlePrint}
        disabled={exportCards.length === 0 || isPrinting}
        className="h-auto min-h-[44px] w-full min-w-0 whitespace-normal text-center leading-tight font-semibold gap-1.5 py-2 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isPrinting ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Printer className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">
          {isSingle ? 'Print' : `Print (${exportCards.length})`}
        </span>
        <span className="hidden sm:inline">
          {isSingle ? 'Print Card' : `Print (${exportCards.length})`}
        </span>
      </Button>

      {isSingle && (
        <Button
          type="button"
          variant="outline"
          onClick={handleDownloadPng}
          disabled={!primaryCard || isDownloadingPng}
          className="h-auto min-h-[44px] w-full min-w-0 whitespace-normal text-center leading-tight font-semibold gap-1.5 py-2 px-2 sm:px-3 text-xs sm:text-sm border-slate-300 dark:border-slate-700"
        >
          {isDownloadingPng ? (
            <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          ) : (
            <ImageDown className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          )}
          <span className="sm:hidden">PNG</span>
          <span className="hidden sm:inline">Download PNG</span>
        </Button>
      )}

      <Button
        type="button"
        onClick={handleDownloadPdf}
        disabled={exportStudents.length === 0 || isDownloadingPdf}
        className="h-auto min-h-[44px] w-full min-w-0 whitespace-normal text-center leading-tight bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5 py-2 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isDownloadingPdf ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Download className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">A4 PDF</span>
        <span className="hidden sm:inline">Download A4 PDF</span>
      </Button>

      <Button
        type="button"
        onClick={handleWhatsAppShare}
        disabled={exportCards.length === 0 || isSharingWa}
        className="h-auto min-h-[44px] w-full min-w-0 whitespace-normal text-center leading-tight bg-emerald-700 hover:bg-emerald-800 text-white font-semibold gap-1.5 py-2 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isSharingWa ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Share2 className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">Share</span>
        <span className="hidden sm:inline">WhatsApp / Share</span>
      </Button>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title={modalTitle}
      subtitle={modalSubtitle}
      maxWidth="3xl"
      footer={modalFooter}
    >
      <div className="space-y-3.5 min-w-0">
        {/* Missing Reg No Warning Banner */}
        {missingRegNoCount > 0 && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0 break-words tabular-nums">
              {isSingle
                ? 'Missing Reg No — QR uses fallback ID.'
                : `${missingRegNoCount} missing Reg No — QR uses fallback ID.`}
            </span>
          </div>
        )}

        {/* Collapsible 1-Line Validity Bar + Print Layout Mode Control */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-2.5 sm:p-3 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            {/* 1-Line Validity Summary + Edit */}
            <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0 text-xs">
                <Sparkles className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span className="text-slate-600 dark:text-slate-300 font-semibold shrink-0">
                  Validity:
                </span>
                <span className="font-bold text-slate-900 dark:text-white truncate">
                  {effectiveValidity}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isEditingValidity) {
                    applyValidity(validityLabel, true);
                  } else {
                    setIsEditingValidity(true);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:border-indigo-300 transition-colors shrink-0"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>{isEditingValidity ? 'Done' : 'Edit'}</span>
              </button>
            </div>

            {/* Print Layout Mode Selector */}
            <div
              role="group"
              aria-label="A4 Print Layout Mode"
              className="grid grid-cols-2 sm:inline-flex items-center gap-1 rounded-xl bg-slate-200/70 dark:bg-slate-900/80 p-1 border border-slate-200 dark:border-slate-700 shrink-0"
            >
              <button
                type="button"
                title="Fold & Cut Pairs (4 cards/page)"
                aria-pressed={printLayoutMode === 'fold_pair'}
                onClick={() => setPrintLayoutMode('fold_pair')}
                className={cn(
                  'min-h-[44px] px-3 rounded-lg text-xs font-bold transition-colors text-center truncate',
                  printLayoutMode === 'fold_pair'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                Fold Pairs
              </button>
              <button
                type="button"
                title="Duplex 2-Sided Sheet (8 cards/page)"
                aria-pressed={printLayoutMode === 'duplex_sheet'}
                onClick={() => setPrintLayoutMode('duplex_sheet')}
                className={cn(
                  'min-h-[44px] px-3 rounded-lg text-xs font-bold transition-colors text-center truncate',
                  printLayoutMode === 'duplex_sheet'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                Duplex 2-Sided
              </button>
            </div>
          </div>

          {printLayoutMode === 'duplex_sheet' && (
            <div className="flex items-center gap-2 rounded-lg border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/90 dark:bg-indigo-950/50 px-3 py-2 text-xs text-indigo-900 dark:text-indigo-200 min-w-0">
              <Printer className="h-3.5 w-3.5 shrink-0 text-indigo-700 dark:text-indigo-300" />
              <span className="min-w-0 break-words">
                <strong>Flip on Long Edge</strong> — backs auto-mirrored.
              </span>
            </div>
          )}

          {/* Expanded Validity Editor */}
          {isEditingValidity && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <div className="space-y-1">
                <label
                  htmlFor="card-validity-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Card validity label
                </label>
                <Input
                  id="card-validity-input"
                  aria-label="Card validity label"
                  value={validityLabel}
                  onChange={(e) => setValidityLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      applyValidity(validityLabel, true);
                    }
                  }}
                  placeholder={DEFAULT_CARD_VALIDITY_LABEL}
                  className="h-11 min-h-[44px] bg-white dark:bg-slate-900 text-sm font-medium"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {validityPresets.map((preset) => {
                  const isSelected = validityLabel.trim() === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => applyValidity(preset, false)}
                      className={cn(
                        'min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-semibold border transition-colors',
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                      )}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Preview Controls + Studio Mat */}
        {cards.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No students selected for ID card preview.
          </div>
        ) : isSingle ? (
          <div className="space-y-3">
            {/* Optional Single-Student Prev/Next Stepper Header */}
            {(onPrevStudent || onNextStudent) && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onPrevStudent}
                  disabled={!onPrevStudent}
                  aria-label="Previous student"
                  className="min-h-[44px] min-w-[44px] px-2.5 gap-1 text-xs font-bold"
                >
                  <ChevronLeft className="h-4 w-4 shrink-0" />
                  <span className="hidden sm:inline">Prev</span>
                </Button>

                <div className="min-w-0 text-center px-2">
                  <div className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                    {studentPositionLabel || primaryCard.name}
                  </div>
                  {studentPositionLabel && (
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">
                      {primaryCard.name}
                    </div>
                  )}
                </div>

                <Button
                  type="button"
                  variant="outline"
                  onClick={onNextStudent}
                  disabled={!onNextStudent}
                  aria-label="Next student"
                  className="min-h-[44px] min-w-[44px] px-2.5 gap-1 text-xs font-bold"
                >
                  <span className="hidden sm:inline">Next</span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </Button>
              </div>
            )}

            {/* Mobile (<md) Side Segmented Tabs */}
            <div className="flex md:hidden justify-center">
              <div
                role="tablist"
                aria-label="Card preview mode"
                className="grid grid-cols-3 w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1 border border-slate-200 dark:border-slate-700"
              >
                {(
                  [
                    { id: 'flip', label: 'Flip Card' },
                    { id: 'front', label: 'Front' },
                    { id: 'back', label: 'Back' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={mobileSideTab === tab.id}
                    onClick={() => {
                      setMobileSideTab(tab.id);
                      if (tab.id === 'back') setIsCardFlipped(true);
                      if (tab.id === 'front') setIsCardFlipped(false);
                    }}
                    className={cn(
                      'min-h-[44px] rounded-lg text-xs font-bold transition-colors',
                      mobileSideTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-700 dark:text-slate-200'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Tablet/Desktop (md+) Side Segmented Tabs */}
            <div className="hidden md:flex items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Desktop card view mode"
                className="inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1 border border-slate-200 dark:border-slate-700"
              >
                {(
                  [
                    { id: 'both', label: 'Both Sides' },
                    { id: 'front', label: 'Front' },
                    { id: 'back', label: 'Back' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={desktopSideTab === tab.id}
                    onClick={() => setDesktopSideTab(tab.id)}
                    className={cn(
                      'min-h-[44px] px-3.5 rounded-lg text-xs font-bold transition-colors',
                      desktopSideTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                CR80 (85.6 × 53.98 mm)
              </span>
            </div>

            {/* Mobile (<md) Studio Mat View */}
            <div className="md:hidden bg-slate-100/90 dark:bg-slate-950/60 p-2 sm:p-3 rounded-2xl space-y-2.5">
              {mobileSideTab === 'flip' ? (
                <>
                  <div className="relative w-full max-w-[400px] mx-auto rounded-xl [perspective:1200px]">
                    {/* Dedicated sibling flip button prevents nested interactive button inside role="button" */}
                    <button
                      type="button"
                      onClick={() => setIsCardFlipped((f) => !f)}
                      aria-pressed={isCardFlipped}
                      aria-label={`Flip 3D ID card for ${primaryCard.name} to ${
                        isCardFlipped ? 'Front' : 'Back QR'
                      }`}
                      className="absolute inset-0 z-10 rounded-xl cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    />
                    <div
                      className={cn(
                        'relative w-full aspect-[85.6/53.98] pointer-events-none transition-transform duration-500 motion-reduce:transition-none [transform-style:preserve-3d]',
                        isCardFlipped && '[transform:rotateY(180deg)]'
                      )}
                    >
                      <div
                        ref={frontFaceRef}
                        aria-hidden={isCardFlipped}
                        className={cn(
                          'absolute inset-0 [backface-visibility:hidden] [-webkit-backface-visibility:hidden] motion-reduce:transition-opacity motion-reduce:duration-150',
                          isCardFlipped
                            ? 'motion-reduce:opacity-0 pointer-events-none'
                            : 'motion-reduce:opacity-100'
                        )}
                      >
                        <StudentIdCardFront
                          card={primaryCard}
                          schoolName={resolvedSchoolName}
                          schoolSubtitle={resolvedSchoolSubtitle}
                          schoolLogoUrl={resolvedLogoUrl}
                          validityLabel={effectiveValidity}
                          onCopyRegNo={handleCopyRegNo}
                          copiedRegNo={copiedRegNo}
                          copyButtonTabIndex={isCardFlipped ? -1 : undefined}
                        />
                      </div>

                      <div
                        ref={backFaceRef}
                        aria-hidden={!isCardFlipped}
                        className={cn(
                          'absolute inset-0 [backface-visibility:hidden] [-webkit-backface-visibility:hidden] [transform:rotateY(180deg)] motion-reduce:transition-opacity motion-reduce:duration-150',
                          isCardFlipped
                            ? 'motion-reduce:opacity-100'
                            : 'motion-reduce:opacity-0 pointer-events-none'
                        )}
                      >
                        <StudentIdCardBack card={primaryCard} />
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => setIsCardFlipped((f) => !f)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 shadow-sm hover:border-indigo-300 transition-colors"
                    >
                      <FlipHorizontal2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span>
                        Flip to {isCardFlipped ? 'Front' : 'Back QR'}
                      </span>
                    </button>
                  </div>
                </>
              ) : mobileSideTab === 'front' ? (
                <div className="w-full max-w-[400px] mx-auto">
                  <StudentIdCardFront
                    card={primaryCard}
                    schoolName={resolvedSchoolName}
                    schoolSubtitle={resolvedSchoolSubtitle}
                    schoolLogoUrl={resolvedLogoUrl}
                    validityLabel={effectiveValidity}
                    onCopyRegNo={handleCopyRegNo}
                    copiedRegNo={copiedRegNo}
                  />
                </div>
              ) : (
                <div className="w-full max-w-[400px] mx-auto">
                  <StudentIdCardBack card={primaryCard} />
                </div>
              )}
            </div>

            {/* Tablet/Desktop (md+) Studio Mat View */}
            <div className="hidden md:block bg-slate-100/90 dark:bg-slate-950/60 p-3 rounded-2xl">
              {desktopSideTab === 'both' ? (
                <div className="grid grid-cols-2 gap-4 items-start">
                  <div className="space-y-1.5 min-w-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 px-1">
                      Front Side
                    </div>
                    <StudentIdCardFront
                      card={primaryCard}
                      schoolName={resolvedSchoolName}
                      schoolSubtitle={resolvedSchoolSubtitle}
                      schoolLogoUrl={resolvedLogoUrl}
                      validityLabel={effectiveValidity}
                      onCopyRegNo={handleCopyRegNo}
                      copiedRegNo={copiedRegNo}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 px-1">
                      Back Side (QR)
                    </div>
                    <StudentIdCardBack card={primaryCard} />
                  </div>
                </div>
              ) : desktopSideTab === 'front' ? (
                <div className="w-full max-w-[420px] mx-auto">
                  <StudentIdCardFront
                    card={primaryCard}
                    schoolName={resolvedSchoolName}
                    schoolSubtitle={resolvedSchoolSubtitle}
                    schoolLogoUrl={resolvedLogoUrl}
                    validityLabel={effectiveValidity}
                    onCopyRegNo={handleCopyRegNo}
                    copiedRegNo={copiedRegNo}
                  />
                </div>
              ) : (
                <div className="w-full max-w-[420px] mx-auto">
                  <StudentIdCardBack card={primaryCard} />
                </div>
              )}
            </div>
          </div>
        ) : (
          /* ================= BATCH MODE (cards.length > 1) ================= */
          <div className="space-y-3">
            {/* Batch View Tabs + Optional Batch Filter (> 8 cards) */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Batch card view mode"
                className="grid grid-cols-3 sm:inline-flex items-center gap-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1 border border-slate-200 dark:border-slate-700 shrink-0"
              >
                {(
                  [
                    { id: 'pairs', label: 'Pairs' },
                    { id: 'fronts', label: 'Fronts' },
                    { id: 'backs', label: 'Back QRs' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={batchViewTab === tab.id}
                    onClick={() => setBatchViewTab(tab.id)}
                    className={cn(
                      'min-h-[44px] px-3 rounded-lg text-xs font-bold transition-colors',
                      batchViewTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                        : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {cards.length > 8 && (
                <SearchBar
                  value={batchSearch}
                  onChange={setBatchSearch}
                  placeholder="Filter name, Reg No, phone..."
                  ariaLabel="Filter batch cards by name, Reg No, or phone"
                  clearOnEscape
                  showResultCount
                  resultCount={filteredBatchCards.length}
                  totalCount={cards.length}
                  className="flex-1 sm:max-w-xs min-w-0"
                />
              )}
            </div>

            {/* Filtered Count & Print/Download Scope Selector */}
            {isBatchFiltered && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/35 px-3 py-2 text-xs min-w-0">
                <span className="font-semibold text-indigo-950 dark:text-indigo-100 tabular-nums">
                  <strong>{filteredBatchCards.length}</strong> of{' '}
                  <strong>{cards.length}</strong> cards
                </span>
                <div
                  role="group"
                  aria-label="Batch export scope"
                  className="grid grid-cols-2 sm:inline-flex items-center gap-1 rounded-lg bg-white/80 dark:bg-slate-900/80 p-1 border border-indigo-200/80 dark:border-indigo-800"
                >
                  <button
                    type="button"
                    onClick={() => setBatchExportScope('filtered')}
                    disabled={filteredBatchCards.length === 0}
                    aria-pressed={batchExportScope === 'filtered'}
                    className={cn(
                      'min-h-[44px] px-2.5 rounded-md text-xs font-bold transition-colors disabled:opacity-50 tabular-nums',
                      batchExportScope === 'filtered'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    Filtered ({filteredBatchCards.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchExportScope('all')}
                    aria-pressed={batchExportScope === 'all'}
                    className={cn(
                      'min-h-[44px] px-2.5 rounded-md text-xs font-bold transition-colors tabular-nums',
                      batchExportScope === 'all'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    All ({cards.length})
                  </button>
                </div>
              </div>
            )}

            {/* Batch Sheet Paginator when filtered cards > 8 */}
            {totalSheets > 1 && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs min-w-0">
                <span className="font-bold text-slate-700 dark:text-slate-200 min-w-0 truncate tabular-nums">
                  Sheet {clampedSheet}/{totalSheets}
                  <span className="hidden sm:inline text-slate-500 dark:text-slate-400 font-normal">
                    {' '}
                    ({(clampedSheet - 1) * CARDS_PER_SHEET + 1}–
                    {Math.min(clampedSheet * CARDS_PER_SHEET, filteredBatchCards.length)} of{' '}
                    {filteredBatchCards.length})
                  </span>
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveSheet((s) => Math.max(1, s - 1))}
                    disabled={clampedSheet <= 1}
                    aria-label="Previous sheet"
                    className="min-h-[44px] min-w-[44px] px-2"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveSheet((s) => Math.min(totalSheets, s + 1))}
                    disabled={clampedSheet >= totalSheets}
                    aria-label="Next sheet"
                    className="min-h-[44px] min-w-[44px] px-2"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}

            {/* Studio Mat Grid */}
            {sheetCards.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-600 dark:text-slate-300 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No cards match &ldquo;{batchSearch}&rdquo;.
              </div>
            ) : (
              <div className="bg-slate-100/90 dark:bg-slate-950/60 p-2 sm:p-3 rounded-2xl space-y-3">
                {batchViewTab === 'pairs' &&
                  sheetCards.map((card) => (
                    <div
                      key={card.id}
                      className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-200/40 dark:bg-slate-900/40 p-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                    >
                      <StudentIdCardFront
                        card={card}
                        schoolName={resolvedSchoolName}
                        schoolSubtitle={resolvedSchoolSubtitle}
                        schoolLogoUrl={resolvedLogoUrl}
                        validityLabel={effectiveValidity}
                        compact
                        onCopyRegNo={handleCopyRegNo}
                        copiedRegNo={copiedRegNo}
                      />
                      <StudentIdCardBack card={card} />
                    </div>
                  ))}

                {batchViewTab === 'fronts' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {sheetCards.map((card) => (
                      <StudentIdCardFront
                        key={card.id}
                        card={card}
                        schoolName={resolvedSchoolName}
                        schoolSubtitle={resolvedSchoolSubtitle}
                        schoolLogoUrl={resolvedLogoUrl}
                        validityLabel={effectiveValidity}
                        compact
                        onCopyRegNo={handleCopyRegNo}
                        copiedRegNo={copiedRegNo}
                      />
                    ))}
                  </div>
                )}

                {batchViewTab === 'backs' && (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {sheetCards.map((card) => (
                      <div key={card.id} className="space-y-1 min-w-0">
                        <StudentIdCardBack card={card} />
                        <div className="px-1 text-center truncate text-[10px] font-bold text-slate-700 dark:text-slate-200">
                          {card.name} •{' '}
                          <span className="font-mono">
                            {resolveCanonicalCardRegNo(card, 'BLS')}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </AppModal>
  );
}
