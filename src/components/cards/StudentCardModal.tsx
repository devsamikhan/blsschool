import React, { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CalendarCheck2,
  Download,
  Loader2,
  Phone,
  Printer,
  Share2,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  DEFAULT_CARD_VALIDITY_LABEL,
  IdCardData,
  buildIdCardPrintHtml,
  buildIdCardsPayload,
  downloadSmartIdCardsPdf,
  mapUsersToIdCards,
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
  academicYear?: string;
  initialValidityLabel?: string;
  printedByName?: string;
  printedByRole?: string;
}

const ROLE_CARD_STYLES: Record<string, { headerBg: string; softBg: string; accentText: string; badge: string }> = {
  student: {
    headerBg: 'bg-[#0D47A1]',
    softBg: 'bg-blue-50/90 dark:bg-blue-950/30',
    accentText: 'text-[#0D47A1] dark:text-blue-300',
    badge: 'STUDENT',
  },
  teacher: {
    headerBg: 'bg-[#047857]',
    softBg: 'bg-emerald-50/90 dark:bg-emerald-950/30',
    accentText: 'text-[#047857] dark:text-emerald-300',
    badge: 'TEACHER',
  },
  principal: {
    headerBg: 'bg-[#6D28D9]',
    softBg: 'bg-violet-50/90 dark:bg-violet-950/30',
    accentText: 'text-[#6D28D9] dark:text-violet-300',
    badge: 'PRINCIPAL',
  },
  accountant: {
    headerBg: 'bg-[#B45309]',
    softBg: 'bg-amber-50/90 dark:bg-amber-950/30',
    accentText: 'text-[#B45309] dark:text-amber-300',
    badge: 'ACCOUNTANT',
  },
  admin: {
    headerBg: 'bg-slate-900',
    softBg: 'bg-slate-100 dark:bg-slate-800/60',
    accentText: 'text-slate-900 dark:text-slate-200',
    badge: 'ADMIN',
  },
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'BL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function LiveStudentIdCardPreview({
  card,
  schoolName,
  schoolSubtitle,
  validityLabel,
  compact = false,
}: {
  card: IdCardData;
  schoolName: string;
  schoolSubtitle: string;
  validityLabel: string;
  compact?: boolean;
}) {
  const roleKey = String(card.role || 'student').toLowerCase();
  const style = ROLE_CARD_STYLES[roleKey] || ROLE_CARD_STYLES.student;
  const regNo = (card.regNo || card.schoolId || card.id || 'N/A').trim();
  const qrValue = (card.regNo || card.schoolId || card.id || 'BLS').trim();
  const classOrDesig =
    card.classLabel || card.designation || (roleKey === 'student' ? 'Assigned Class' : style.badge);
  const contact = formatPkPhone(card.emergencyPhone) || card.emergencyPhone || 'N/A';
  const fatherOrDesigLabel =
    roleKey === 'student' || card.fatherName ? 'Father Name' : 'Designation';
  const fatherOrDesigVal =
    roleKey === 'student' || card.fatherName ? card.fatherName || 'Guardian' : classOrDesig;

  return (
    <article
      className={cn(
        'w-full min-w-0 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-md overflow-hidden flex flex-col justify-between select-none',
        compact ? 'text-[11px]' : 'text-xs'
      )}
    >
      {/* Top Header Strip */}
      <div className={cn('px-3.5 py-2.5 text-white flex items-center justify-between gap-2', style.headerBg)}>
        <div className="min-w-0 flex-1">
          <div className="font-extrabold tracking-wide text-xs sm:text-sm truncate">
            {classOrDesig}
          </div>
          <div className="text-[10px] text-white/85 truncate">{schoolSubtitle}</div>
        </div>
        <span className="shrink-0 rounded-full bg-white/95 px-2.5 py-0.5 text-[10px] font-extrabold tracking-wider text-slate-900">
          {style.badge}
        </span>
      </div>

      {/* Main Card Body: Left Details | Right Scannable QR + RegNo */}
      <div className={cn('p-3 sm:p-4 flex items-center justify-between gap-3 bg-white dark:bg-slate-900', compact && 'p-3 gap-2.5')}>
        {/* Left: Avatar + Student Details */}
        <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
          {card.profilePic ? (
            <img
              src={card.profilePic}
              alt={card.name}
              className={cn(
                'rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0',
                compact ? 'w-12 h-14' : 'w-14 h-[72px] sm:w-16 sm:h-20'
              )}
            />
          ) : (
            <div
              className={cn(
                'rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center font-extrabold shrink-0',
                style.softBg,
                style.accentText,
                compact ? 'w-12 h-14 text-sm' : 'w-14 h-[72px] sm:w-16 sm:h-20 text-base sm:text-lg'
              )}
            >
              {getInitials(card.name)}
            </div>
          )}

          <div className="min-w-0 flex-1 space-y-1">
            <h4 className={cn('font-extrabold text-slate-900 dark:text-white truncate', compact ? 'text-xs' : 'text-sm sm:text-[15px]')}>
              {card.name}
            </h4>

            <div className="leading-tight">
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                {fatherOrDesigLabel}
              </div>
              <div className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                {fatherOrDesigVal}
              </div>
            </div>

            <div className="leading-tight">
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                Contact
              </div>
              <div className="font-mono font-bold text-slate-800 dark:text-slate-100 truncate">
                {contact}
              </div>
            </div>

            <div className="leading-tight pt-0.5">
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold',
                  style.softBg,
                  style.accentText
                )}
              >
                <CalendarCheck2 className="h-3 w-3 shrink-0" />
                <span className="truncate">{validityLabel}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Right: Real ISO-18004 QR Code + RegNo */}
        <div className="shrink-0 flex flex-col items-center gap-1">
          <div className="p-1.5 rounded-xl border border-slate-200 bg-white shadow-xs">
            <QRCodeSVG
              value={qrValue}
              size={compact ? 68 : 88}
              level="M"
              marginSize={2}
              bgColor="#FFFFFF"
              fgColor="#0F172A"
              title={`Student Reg No ${regNo}`}
            />
          </div>
          <span
            className={cn(
              'font-mono font-extrabold tracking-tight text-center max-w-[96px] truncate',
              style.accentText,
              compact ? 'text-[9px]' : 'text-[10px]'
            )}
            title={regNo}
          >
            {regNo}
          </span>
        </div>
      </div>

      {/* Bottom Bar: School Name */}
      <div className={cn('px-3.5 py-2 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2', style.softBg)}>
        <span className="font-extrabold text-[10px] sm:text-[11px] text-slate-900 dark:text-slate-100 truncate">
          {schoolName}
        </span>
        <span className={cn('inline-flex items-center gap-1 text-[10px] font-bold shrink-0', style.accentText)}>
          <ShieldCheck className="h-3 w-3 shrink-0" />
          Official ID
        </span>
      </div>
    </article>
  );
}

export function StudentCardModal({
  isOpen,
  onClose,
  students,
  classes,
  schoolName = 'BISMILLAH LOGICAL SCHOOL (BLS)',
  schoolSubtitle = 'Official Student Identity Card',
  academicYear = '2026-2027',
  initialValidityLabel = DEFAULT_CARD_VALIDITY_LABEL,
  printedByName,
  printedByRole,
}: StudentCardModalProps) {
  const [validityLabel, setValidityLabel] = useState(
    initialValidityLabel || DEFAULT_CARD_VALIDITY_LABEL
  );
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isSharingWa, setIsSharingWa] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setValidityLabel(initialValidityLabel || DEFAULT_CARD_VALIDITY_LABEL);
    }
  }, [isOpen, initialValidityLabel]);

  const effectiveValidity = validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL;

  const cards = useMemo(
    () => mapUsersToIdCards(students, classes, effectiveValidity),
    [students, classes, effectiveValidity]
  );

  const isSingle = cards.length === 1;
  const primaryStudent = students[0];
  const primaryCard = cards[0];
  const totalSheets = Math.max(1, Math.ceil(cards.length / 8));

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
      schoolName,
      schoolSubtitle,
      academicYear,
      validityLabel: effectiveValidity,
      printedByName,
      printedByRole,
      filename: pdfFilename,
      classes,
    }),
    [
      schoolName,
      schoolSubtitle,
      academicYear,
      effectiveValidity,
      printedByName,
      printedByRole,
      pdfFilename,
      classes,
    ]
  );

  const handlePrint = () => {
    if (cards.length === 0) {
      toast.info('No student cards selected to print.');
      return;
    }
    const html = buildIdCardPrintHtml(cards, printOptions);
    const result = printHtmlContentSafely(html, {
      title: isSingle ? `${primaryCard?.name || 'Student'} ID Card` : 'BLS Student ID Cards',
      preferPopup: true,
      downloadFallbackFilename: pdfFilename.replace(/\.pdf$/i, '.html'),
    });

    if (result.ok) {
      toast.success(
        isSingle
          ? `Print preview opened for ${primaryCard?.name || 'student'}.`
          : `Print preview opened (${cards.length} cards, ${totalSheets} A4 sheet${totalSheets > 1 ? 's' : ''}).`
      );
    } else {
      toast.error('Print popup was blocked. Try Download A4 PDF instead.');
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
      const payload = buildIdCardsPayload(cards, printOptions);
      const targetPhone =
        isSingle && primaryStudent
          ? formatPkPhone(primaryStudent.whatsappPhone || primaryStudent.phone)
          : undefined;
      const shareText =
        isSingle && primaryCard
          ? `${schoolName} - Student ID Card for ${primaryCard.name} (Reg: ${primaryCard.regNo || primaryCard.schoolId}, ${effectiveValidity})`
          : `${schoolName} - Student ID Cards Sheet (${cards.length} students, ${effectiveValidity})`;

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

  const modalTitle = isSingle && primaryCard
    ? `Student ID Card — ${primaryCard.name}`
    : `Class ID Cards Sheet (${cards.length} Student${cards.length === 1 ? '' : 's'})`;

  const modalSubtitle = isSingle && primaryCard
    ? `Reg No: ${primaryCard.regNo || primaryCard.schoolId} • Scannable ISO-18004 QR`
    : `Portrait A4 CR80 Layout • 8 Cards/Sheet (${totalSheets} Sheet${totalSheets > 1 ? 's' : ''})`;

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title={modalTitle}
      subtitle={modalSubtitle}
      maxWidth="2xl"
    >
      <div className="space-y-4 min-w-0">
        {/* Validity Editor + Live Meta Strip */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex-1 min-w-0">
            <label
              htmlFor="card-validity-input"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1"
            >
              Card Validity Period
            </label>
            <Input
              id="card-validity-input"
              value={validityLabel}
              onChange={(e) => setValidityLabel(e.target.value)}
              placeholder={DEFAULT_CARD_VALIDITY_LABEL}
              className="h-11 min-h-[44px] bg-white dark:bg-slate-900 text-sm font-medium"
            />
          </div>

          {isSingle && primaryCard ? (
            <div className="flex flex-wrap items-center gap-2 sm:justify-end text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200">
                <UserIcon className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                {primaryCard.regNo || primaryCard.schoolId}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200">
                <Phone className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                {formatPkPhone(primaryCard.emergencyPhone) || primaryCard.emergencyPhone || 'N/A'}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/70 dark:border-indigo-800 px-3 py-2 font-bold text-indigo-700 dark:text-indigo-300">
                {cards.length} Cards • {totalSheets} A4 Page{totalSheets > 1 ? 's' : ''}
              </span>
            </div>
          )}
        </div>

        {/* Live Card Preview Area */}
        {cards.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No students selected for ID card preview.
          </div>
        ) : isSingle ? (
          <div className="py-2 flex justify-center">
            <div className="w-full max-w-[430px]">
              <LiveStudentIdCardPreview
                card={primaryCard}
                schoolName={schoolName}
                schoolSubtitle={schoolSubtitle}
                validityLabel={effectiveValidity}
              />
            </div>
          </div>
        ) : (
          <div className="max-h-[46vh] overflow-y-auto pr-1 grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {cards.map((card) => (
              <LiveStudentIdCardPreview
                key={card.id}
                card={card}
                schoolName={schoolName}
                schoolSubtitle={schoolSubtitle}
                validityLabel={effectiveValidity}
                compact
              />
            ))}
          </div>
        )}

        {/* Action Toolbar: Print, Download A4 PDF, WhatsApp Share */}
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <Button
            type="button"
            variant="outline"
            onClick={handlePrint}
            disabled={cards.length === 0}
            className="min-h-[44px] w-full font-semibold gap-2"
          >
            <Printer className="h-4 w-4 shrink-0" />
            <span>{isSingle ? 'Print Card' : `Print Sheet (${cards.length})`}</span>
          </Button>

          <Button
            type="button"
            onClick={handleDownloadPdf}
            disabled={cards.length === 0 || isDownloadingPdf}
            className="min-h-[44px] w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2"
          >
            {isDownloadingPdf ? (
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            ) : (
              <Download className="h-4 w-4 shrink-0" />
            )}
            <span>Download A4 PDF</span>
          </Button>

          <Button
            type="button"
            onClick={handleWhatsAppShare}
            disabled={cards.length === 0 || isSharingWa}
            className="min-h-[44px] w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold gap-2"
          >
            {isSharingWa ? (
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            ) : (
              <Share2 className="h-4 w-4 shrink-0" />
            )}
            <span>WhatsApp / Share PDF</span>
          </Button>
        </div>
      </div>
    </AppModal>
  );
}
