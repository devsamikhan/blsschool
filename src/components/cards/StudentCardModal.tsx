import React, { useEffect, useMemo, useState } from 'react';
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
  Loader2,
  Pencil,
  Phone,
  Printer,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  CardPrintLayoutMode,
  DEFAULT_CARD_PRINT_LAYOUT_MODE,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  ID_CARD_ROLE_THEMES,
  getCardInitials,
  resolveCardRoleTheme,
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
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { shareA4PdfViaWhatsApp } from '@/lib/pdf/pythonPrintClient';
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
  printedByName?: string;
  printedByRole?: string;
}

export interface StudentAvatarProps {
  name: string;
  src?: string;
  className?: string;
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
    />
  ) : (
    <div
      className={cn(
        'flex items-center justify-center font-extrabold shrink-0 select-none',
        className,
        fallbackClassName
      )}
      style={fallbackStyle}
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
        className="absolute -bottom-1 -right-1 h-4 w-4 rounded-full bg-amber-100 dark:bg-amber-950 border border-amber-300 dark:border-amber-700 flex items-center justify-center shadow-xs"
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
}

/**
 * Minimalist Physical CR80 Front Side (`aspect-[85.6/53.98]`, always `#FFFFFF`, zero QR on front).
 */
export function StudentIdCardFront({
  card,
  schoolName,
  schoolLogoUrl,
  validityLabel,
  compact = false,
  onCopyRegNo,
  copiedRegNo,
}: StudentIdCardSideProps) {
  const roleKey = String(card.role || 'student').toLowerCase();
  const theme = ID_CARD_ROLE_THEMES[roleKey] ?? resolveCardRoleTheme(roleKey);
  const regNo = (card.regNo || card.schoolId || card.id || 'N/A').trim();
  const classOrDesig =
    card.classLabel || card.designation || (roleKey === 'student' ? 'Assigned Class' : theme.label);
  const contact = formatPkPhone(card.emergencyPhone) || card.emergencyPhone || 'N/A';
  const fatherNameValue = card.fatherName?.trim() || '—';
  const secondaryLabel =
    roleKey === 'student' || card.fatherName ? 'Father Name' : 'Designation';
  const secondaryValue =
    roleKey === 'student' || card.fatherName ? fatherNameValue : classOrDesig;
  const isCopied = copiedRegNo === regNo;

  return (
    <article
      className={cn(
        'w-full min-w-0 aspect-[85.6/53.98] rounded-xl border border-slate-200 bg-white text-slate-900 shadow-md overflow-hidden flex flex-col justify-between select-none',
        compact ? 'text-[10.5px]' : 'text-xs'
      )}
    >
      {/* Slim Top Header */}
      <header
        className={cn(
          'flex items-center justify-between gap-2 shrink-0 text-white',
          compact ? 'px-2.5 py-1.5' : 'px-3 sm:px-3.5 py-2'
        )}
        style={{ backgroundColor: theme.accent }}
      >
        <span
          className={cn(
            'font-extrabold tracking-wide text-white truncate',
            compact ? 'text-[10.5px]' : 'text-[11px] sm:text-xs'
          )}
        >
          {classOrDesig}
        </span>
        <span
          className="shrink-0 rounded-full bg-white px-2 sm:px-2.5 py-0.5 text-[9px] sm:text-[10px] font-extrabold tracking-wider shadow-xs"
          style={{ color: theme.accent }}
        >
          {theme.label}
        </span>
      </header>

      {/* Spacious Center Body (Zero QR on Front) */}
      <div
        className={cn(
          'flex-1 min-h-0 flex items-center bg-white',
          compact ? 'px-2.5 py-2 gap-2.5' : 'px-3 sm:px-3.5 py-2 sm:py-2.5 gap-2.5 sm:gap-3.5'
        )}
      >
        <StudentAvatar
          name={card.name}
          src={card.profilePic}
          className={cn(
            'rounded-xl border-2 border-slate-200 shadow-xs',
            compact
              ? 'w-12 h-[60px] text-xs'
              : 'w-[54px] h-[68px] sm:w-[66px] sm:h-[82px] text-sm sm:text-base'
          )}
          fallbackStyle={{ backgroundColor: theme.soft, color: theme.accent }}
        />

        <div className="min-w-0 flex-1 flex flex-col justify-center gap-1">
          <div className="flex items-start justify-between gap-1.5 min-w-0">
            <h4
              className={cn(
                'font-extrabold text-slate-900 leading-tight line-clamp-2 break-words min-w-0',
                compact ? 'text-xs' : 'text-[13px] sm:text-[15px]'
              )}
            >
              {card.name}
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onCopyRegNo ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopyRegNo(regNo);
                }}
                title={`Copy ${regNo}`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] sm:text-[11px] font-extrabold tracking-tight hover:opacity-85 transition-opacity max-w-full"
                style={{ backgroundColor: theme.soft, color: theme.accent }}
              >
                <span className="truncate">{regNo}</span>
                {isCopied ? (
                  <Check className="h-2.5 w-2.5 shrink-0 text-emerald-600" />
                ) : (
                  <Copy className="h-2.5 w-2.5 shrink-0 opacity-65" />
                )}
              </button>
            ) : (
              <span
                className="inline-flex items-center rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] sm:text-[11px] font-extrabold tracking-tight max-w-full truncate"
                style={{ backgroundColor: theme.soft, color: theme.accent }}
              >
                {regNo}
              </span>
            )}
          </div>

          <div className="text-[11px] sm:text-xs text-slate-700 truncate leading-tight">
            <span className="font-semibold text-slate-500">{secondaryLabel}: </span>
            <span className="font-bold text-slate-800">{secondaryValue}</span>
          </div>

          <div className="flex items-center gap-1.5 text-[10.5px] sm:text-[11px] font-mono font-bold text-slate-800 truncate leading-tight">
            <Phone className="h-3 w-3 shrink-0 text-emerald-600" />
            <span className="truncate">{contact}</span>
          </div>

          <div className="pt-0.5">
            <span
              className="inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[9.5px] sm:text-[10px] font-bold"
              style={{ backgroundColor: theme.soft, color: theme.accent }}
            >
              <CalendarCheck2 className="h-2.5 w-2.5 sm:h-3 sm:w-3 shrink-0" />
              <span className="truncate">{validityLabel}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Prominent Bottom Brand Footer */}
      <footer
        className={cn(
          'border-t border-slate-200 flex items-center justify-between gap-2 shrink-0',
          compact ? 'px-2.5 py-1.5' : 'px-3 sm:px-3.5 py-1.5 sm:py-2'
        )}
        style={{ backgroundColor: theme.soft }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <SchoolBrandLogo
            src={schoolLogoUrl}
            schoolName={schoolName}
            className={compact ? 'h-7 w-7' : 'h-8 w-8 sm:h-9 sm:w-9'}
          />
          <span
            className={cn(
              'font-black uppercase tracking-tight text-slate-900 truncate',
              compact ? 'text-[11px]' : 'text-xs sm:text-[14px]'
            )}
          >
            {schoolName}
          </span>
        </div>

        <span
          className="inline-flex items-center gap-1 text-[9.5px] sm:text-[10px] font-extrabold shrink-0"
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
  const regNo = (card.regNo || card.schoolId || card.id || 'BLS').trim();

  return (
    <article
      className="w-full min-w-0 aspect-[85.6/53.98] rounded-xl border border-slate-200 bg-white shadow-md overflow-hidden flex items-center justify-center p-3 select-none"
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
        className="h-[72%] w-auto max-w-[72%] aspect-square block"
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
  const [activeSheet, setActiveSheet] = useState(1);
  const [copiedRegNo, setCopiedRegNo] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isSharingWa, setIsSharingWa] = useState(false);

  const resolvedSchoolName = (schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const resolvedSchoolSubtitle = (schoolSubtitle || '').trim() || DEFAULT_SCHOOL_SUBTITLE;
  const resolvedLogoUrl = (schoolLogoUrl || '').trim() || BUNDLED_DEFAULT_LOGO_PATH;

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
      setActiveSheet(1);
      setCopiedRegNo(null);
    }
  }, [isOpen, initialValidityLabel, students.length]);

  const effectiveValidity = validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL;

  const cards = useMemo(
    () => mapUsersToIdCards(students, classes, effectiveValidity),
    [students, classes, effectiveValidity]
  );

  const isSingle = cards.length === 1;
  const primaryStudent = students[0];
  const primaryCard = cards[0];

  const missingRegNoCount = useMemo(
    () => cards.filter((c) => !c.regNo?.trim()).length,
    [cards]
  );

  const filteredBatchCards = useMemo(() => {
    if (isSingle) return cards;
    const q = batchSearch.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.regNo || '').toLowerCase().includes(q) ||
        (c.schoolId || '').toLowerCase().includes(q) ||
        (c.classLabel || '').toLowerCase().includes(q)
    );
  }, [cards, isSingle, batchSearch]);

  const totalSheets = Math.max(1, Math.ceil(filteredBatchCards.length / CARDS_PER_SHEET));
  const clampedSheet = Math.min(Math.max(1, activeSheet), totalSheets);

  const sheetCards = useMemo(() => {
    if (isSingle) return cards;
    const start = (clampedSheet - 1) * CARDS_PER_SHEET;
    return filteredBatchCards.slice(start, start + CARDS_PER_SHEET);
  }, [cards, filteredBatchCards, isSingle, clampedSheet]);

  useEffect(() => {
    setActiveSheet(1);
  }, [batchSearch]);

  const validityPresets = useMemo(() => {
    const cleanYear = academicYear.trim();
    const sessionPreset = cleanYear ? `Session ${cleanYear}` : null;
    return Array.from(
      new Set(
        [
          DEFAULT_CARD_VALIDITY_LABEL,
          'Valid from 2026 - 2027',
          sessionPreset,
        ].filter((v): v is string => Boolean(v))
      )
    );
  }, [academicYear]);

  const safeSlug = useMemo(() => {
    if (isSingle && primaryCard) {
      return (primaryCard.regNo || primaryCard.name || 'student')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    }
    return `class_cards_${cards.length}`;
  }, [isSingle, primaryCard, cards.length]);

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
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(regNo);
      }
      setCopiedRegNo(regNo);
      toast.success(`Copied Reg No: ${regNo}`);
      setTimeout(() => setCopiedRegNo((prev) => (prev === regNo ? null : prev)), 2000);
    } catch {
      toast.info(`Reg No: ${regNo}`);
    }
  };

  const handlePrint = async () => {
    if (cards.length === 0 || isPrinting) {
      if (cards.length === 0) toast.info('No student cards selected to print.');
      return;
    }
    setIsPrinting(true);
    try {
      const html = await prepareIdCardPrintHtml(cards, printOptions);
      const result = printHtmlContentSafely(html, {
        title: isSingle ? `${primaryCard?.name || 'Student'} ID Card` : 'BLS Student ID Cards',
        preferPopup: true,
        downloadFallbackFilename: pdfFilename.replace(/\.pdf$/i, '.html'),
      });

      if (result.ok) {
        toast.success(
          isSingle
            ? `Print preview opened for ${primaryCard?.name || 'student'}.`
            : `Print preview opened (${cards.length} cards).`
        );
      } else {
        toast.error('Print popup was blocked. Try A4 PDF instead.');
      }
    } catch {
      toast.error('Failed to prepare ID card print preview.');
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (students.length === 0 || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const res = await downloadSmartIdCardsPdf(students, classes, printOptions);
      if (res.ok) {
        toast.success(
          res.mode === 'python_pdf'
            ? `Downloaded crisp Python A4 PDF (${cards.length} card${cards.length > 1 ? 's' : ''}).`
            : `Downloaded A4 ID Card PDF (${cards.length} card${cards.length > 1 ? 's' : ''}).`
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
    if (cards.length === 0 || isSharingWa) return;
    setIsSharingWa(true);
    try {
      const resolved = await resolveIdCardAssetsAsync(cards, printOptions);
      const payload = buildIdCardsPayload(resolved.cards, {
        ...printOptions,
        logoDataUrl: resolved.logoDataUrl,
      });
      const targetPhone =
        isSingle && primaryStudent
          ? formatPkPhone(primaryStudent.whatsappPhone || primaryStudent.phone)
          : undefined;
      const shareText =
        isSingle && primaryCard
          ? `${resolvedSchoolName} - Student ID Card for ${primaryCard.name} (Reg: ${primaryCard.regNo || primaryCard.schoolId}, ${effectiveValidity})`
          : `${resolvedSchoolName} - Student ID Cards Sheet (${cards.length} students, ${effectiveValidity})`;

      const res = await shareA4PdfViaWhatsApp('id-cards', payload, pdfFilename, {
        title: isSingle ? `ID Card - ${primaryCard?.name || 'Student'}` : 'Student ID Cards A4 PDF',
        text: shareText,
        phone: targetPhone || undefined,
      });

      if (res.ok) {
        toast.success(
          targetPhone
            ? `ID Card PDF ready for WhatsApp (${targetPhone}).`
            : `ID Cards A4 PDF ready to share (${cards.length} cards).`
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
      ? `Reg No: ${primaryCard.regNo || primaryCard.schoolId} • Both-Sided CR80 + ISO-18004 QR`
      : `Both-Sided CR80 Studio • ${printLayoutMode === 'fold_pair' ? 'Fold & Cut Pairs (4/page)' : 'Duplex 2-Sided (8/page)'}`;

  const modalFooter = (
    <div className="grid grid-cols-3 gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={handlePrint}
        disabled={cards.length === 0 || isPrinting}
        className="min-h-[44px] w-full font-semibold gap-1.5 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isPrinting ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Printer className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">Print</span>
        <span className="hidden sm:inline truncate">
          {isSingle ? 'Print Card' : `Print (${cards.length})`}
        </span>
      </Button>

      <Button
        type="button"
        onClick={handleDownloadPdf}
        disabled={cards.length === 0 || isDownloadingPdf}
        className="min-h-[44px] w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isDownloadingPdf ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Download className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">A4 PDF</span>
        <span className="hidden sm:inline truncate">Download A4 PDF</span>
      </Button>

      <Button
        type="button"
        onClick={handleWhatsAppShare}
        disabled={cards.length === 0 || isSharingWa}
        className="min-h-[44px] w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold gap-1.5 px-2 sm:px-3 text-xs sm:text-sm"
      >
        {isSharingWa ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        ) : (
          <Share2 className="h-4 w-4 shrink-0" />
        )}
        <span className="sm:hidden">Share</span>
        <span className="hidden sm:inline truncate">WhatsApp / Share</span>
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
          <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              {isSingle
                ? 'Missing Reg No on this profile — QR encodes fallback ID until Reg No is assigned.'
                : `${missingRegNoCount} student${missingRegNoCount > 1 ? 's are' : ' is'} missing Reg No — QR encodes fallback ID.`}
            </span>
          </div>
        )}

        {/* Collapsible 1-Line Validity Bar + Print Layout Mode Control */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-2.5 sm:p-3 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            {/* 1-Line Validity Summary + Edit */}
            <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0 text-xs">
                <Sparkles className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                <span className="text-slate-500 dark:text-slate-400 font-semibold shrink-0">
                  Validity:
                </span>
                <span className="font-bold text-slate-900 dark:text-white truncate">
                  {effectiveValidity}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsEditingValidity((v) => !v)}
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:border-indigo-300 transition-colors shrink-0"
              >
                <Pencil className="h-3 w-3 shrink-0" />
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
                onClick={() => setPrintLayoutMode('fold_pair')}
                className={cn(
                  'min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold transition-colors text-center truncate',
                  printLayoutMode === 'fold_pair'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                Fold &amp; Cut Pairs (4/page)
              </button>
              <button
                type="button"
                onClick={() => setPrintLayoutMode('duplex_sheet')}
                className={cn(
                  'min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold transition-colors text-center truncate',
                  printLayoutMode === 'duplex_sheet'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                Duplex 2-Sided (8/page)
              </button>
            </div>
          </div>

          {/* Expanded Validity Editor */}
          {isEditingValidity && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
              <Input
                id="card-validity-input"
                value={validityLabel}
                onChange={(e) => setValidityLabel(e.target.value)}
                placeholder={DEFAULT_CARD_VALIDITY_LABEL}
                className="h-10 min-h-[40px] bg-white dark:bg-slate-900 text-sm font-medium"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {validityPresets.map((preset) => {
                  const isSelected = validityLabel.trim() === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setValidityLabel(preset)}
                      className={cn(
                        'min-h-[32px] rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition-colors',
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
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
                      'min-h-[38px] rounded-lg text-xs font-bold transition-colors',
                      mobileSideTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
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
                      'min-h-[34px] px-3 rounded-lg text-xs font-bold transition-colors',
                      desktopSideTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                CR80 ISO-7810 (85.6 × 53.98 mm)
              </span>
            </div>

            {/* Mobile (<md) Studio Mat View */}
            <div className="md:hidden bg-slate-100/90 dark:bg-slate-950/60 p-2 sm:p-3 rounded-2xl space-y-2.5">
              {mobileSideTab === 'flip' ? (
                <>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setIsCardFlipped((f) => !f)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setIsCardFlipped((f) => !f);
                      }
                    }}
                    aria-label="Interactive 3D ID card. Tap to flip between Front and Back."
                    className="w-full max-w-[400px] mx-auto cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xl [perspective:1200px]"
                  >
                    <div
                      className={cn(
                        'relative w-full aspect-[85.6/53.98] transition-transform duration-500 motion-reduce:transition-none [transform-style:preserve-3d]',
                        isCardFlipped && '[transform:rotateY(180deg)]'
                      )}
                    >
                      <div
                        className={cn(
                          'absolute inset-0 [backface-visibility:hidden] motion-reduce:transition-opacity motion-reduce:duration-150',
                          isCardFlipped ? 'motion-reduce:opacity-0 pointer-events-none' : 'motion-reduce:opacity-100'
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
                        />
                      </div>

                      <div
                        className={cn(
                          'absolute inset-0 [backface-visibility:hidden] [transform:rotateY(180deg)] motion-reduce:transition-opacity motion-reduce:duration-150',
                          isCardFlipped ? 'motion-reduce:opacity-100' : 'motion-reduce:opacity-0 pointer-events-none'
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
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 shadow-xs hover:border-indigo-300 transition-colors"
                    >
                      <FlipHorizontal2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span>
                        Tap card to flip Front ↔ Back ({isCardFlipped ? 'Showing Back QR' : 'Showing Front'})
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
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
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
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
                      Back Side (ISO-18004 QR)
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
                      'min-h-[36px] sm:min-h-[34px] px-3 rounded-lg text-xs font-bold transition-colors',
                      batchViewTab === tab.id
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {cards.length > 8 && (
                <div className="relative flex-1 sm:max-w-xs min-w-0">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    value={batchSearch}
                    onChange={(e) => setBatchSearch(e.target.value)}
                    placeholder="Filter batch by name / Reg No..."
                    className="pl-8 pr-8 h-9 min-h-[38px] text-xs bg-white dark:bg-slate-900"
                  />
                  {batchSearch && (
                    <button
                      type="button"
                      onClick={() => setBatchSearch('')}
                      aria-label="Clear batch filter"
                      className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Batch Sheet Paginator when filtered cards > 8 */}
            {totalSheets > 1 && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs">
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  Sheet {clampedSheet} of {totalSheets}{' '}
                  <span className="text-slate-500 dark:text-slate-400 font-normal">
                    (Cards {(clampedSheet - 1) * CARDS_PER_SHEET + 1}–
                    {Math.min(clampedSheet * CARDS_PER_SHEET, filteredBatchCards.length)} of{' '}
                    {filteredBatchCards.length})
                  </span>
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setActiveSheet((s) => Math.max(1, s - 1))}
                    disabled={clampedSheet <= 1}
                    aria-label="Previous sheet"
                    className="min-h-[36px] min-w-[36px] px-2"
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
                    className="min-h-[36px] min-w-[36px] px-2"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}

            {/* Studio Mat Grid */}
            {sheetCards.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No cards in this batch matched "{batchSearch}".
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
                        <div className="px-1 text-center truncate text-[10px] font-bold text-slate-600 dark:text-slate-300">
                          {card.name} •{' '}
                          <span className="font-mono">
                            {card.regNo || card.schoolId || card.id}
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
