import { useState, useMemo, useContext } from 'react';
import { FeeRecord, User } from '@/types';
import { Button } from './ui/button';
import { FileDown, FileText, MessageCircle, Printer, Receipt, Share2 } from 'lucide-react';
import { convertNumberToWords, isFeeOverdue } from '@/lib/financeEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import { cn } from '@/lib/utils';
import { AppModal } from './common/AppModal';
import { AuthContext } from '@/contexts/AuthContext/AuthContext';
import { toast } from 'sonner';
import {
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';

interface FeeVoucherModalProps {
  isOpen: boolean;
  onClose: () => void;
  fee: FeeRecord | null;
  student?: User | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function FeeVoucherModal({ isOpen, onClose, fee, student }: FeeVoucherModalProps) {
  const authCtx = useContext(AuthContext);
  const activeTenant = authCtx?.activeTenant || null;
  const [printMode, setPrintMode] = useState<'challan3' | 'a4receipt' | 'thermal'>('challan3');
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const schoolDisplayName = useMemo(
    () =>
      activeTenant?.schoolName?.trim() ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')?.trim()) ||
      'BLS School System',
    [activeTenant?.schoolName]
  );

  const accountsPhoneFormatted = useMemo(
    () => formatPkPhone(activeTenant?.phone || '03000136840') || '+923000136840',
    [activeTenant?.phone]
  );
  const accountsWaDigits = useMemo(
    () => normalizeWaDigits(accountsPhoneFormatted) || '923000136840',
    [accountsPhoneFormatted]
  );

  const allUsers = useMemo(
    () => (isOpen ? reactiveStore.getCollection<User>('users') : []),
    [isOpen]
  );

  const resolvedStudent = useMemo(() => {
    if (!fee) return student || null;
    if (student && student.id === fee.studentId) return student;
    return allUsers.find((u) => u.id === fee.studentId) || student || null;
  }, [fee, student, allUsers]);

  const printActor = resolveCurrentPrintActor();

  const paymentsList = useMemo(
    () => (Array.isArray(fee?.payments) ? fee.payments : []),
    [fee?.payments]
  );

  const receivedByInfo = useMemo(() => {
    const latestPayment = paymentsList[paymentsList.length - 1];
    const rawReceiver = (latestPayment?.receivedBy || fee?.recordedBy || '').trim();
    const isPaidOrReceipt =
      Boolean(fee) &&
      (fee!.status === 'paid' ||
        fee!.status === 'partial' ||
        (fee!.paid || 0) > 0 ||
        paymentsList.length > 0 ||
        printMode === 'a4receipt' ||
        printMode === 'thermal');

    if (paymentsList.length === 0 && !rawReceiver) {
      return {
        isPaidOrReceipt,
        name: 'Unpaid / Counter Pending',
        role: 'Pending',
        label: 'Unpaid / Counter Pending',
      };
    }

    const actorIsViewer = ['parent', 'student'].includes(
      (printActor.role || '').toLowerCase()
    );
    const effectiveName = rawReceiver || (actorIsViewer ? 'Accounts Office' : printActor.name);
    const matchedUser = allUsers.find(
      (u) => u.name === effectiveName || u.schoolId === effectiveName || u.id === effectiveName
    );
    const resolvedName = matchedUser?.name || effectiveName;
    const resolvedRole =
      matchedUser?.role ||
      (!actorIsViewer && effectiveName === printActor.name ? printActor.role : 'accountant');
    const roleLabel = formatRoleLabel(resolvedRole);
    return {
      isPaidOrReceipt,
      name: resolvedName,
      role: roleLabel,
      label: formatActorLabel(resolvedName, roleLabel, printActor),
    };
  }, [fee, paymentsList, printMode, printActor, allUsers]);

  const concessionDisplay = Number(fee?.concessionAmount ?? 0) || 0;
  const appliedLateFine = Number(fee?.lateFine ?? 0) || 0;
  const baseDisplayFee = fee
    ? fee.baseFee !== undefined && fee.baseFee !== null
      ? Number(fee.baseFee) || 0
      : Math.max(0, (Number(fee.totalFee) || 0) + concessionDisplay - appliedLateFine)
    : 0;
  const standardLateFine = appliedLateFine > 0 ? appliedLateFine : 300;
  const computedBalance = fee
    ? fee.balance ?? Math.max(0, (fee.totalFee || 0) - (fee.paid || 0))
    : 0;
  const printableAmount = fee ? (computedBalance > 0 ? computedBalance : fee.totalFee) : 0;
  const payableByDueDate = Math.max(0, printableAmount - appliedLateFine);
  const payableAfterDueDate = payableByDueDate + standardLateFine;
  const isAlreadyOverdue = fee
    ? fee.status === 'overdue' || appliedLateFine > 0 || isFeeOverdue(fee)
    : false;
  const primaryPayableAmount = fee
    ? computedBalance > 0
      ? isAlreadyOverdue
        ? printableAmount
        : payableByDueDate
      : printableAmount
    : 0;
  const amountInWords = convertNumberToWords(primaryPayableAmount);
  const regNoLabel = resolvedStudent?.regNo || resolvedStudent?.schoolId || 'N/A';
  const fatherLabel = resolvedStudent?.fatherName || 'Guardian';
  const rawContact = resolvedStudent?.whatsappPhone || resolvedStudent?.phone || '';
  const contactLabel = formatPkPhone(rawContact) || rawContact || '';
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const handlePrint = () => {
    if (!fee) return;
    const printContent = document.getElementById('fee-voucher-print-area');
    if (!printContent) return;

    const safeTitle = escapeHtml(fee.studentName || 'Student');
    const baseHref = typeof window !== 'undefined' ? escapeHtml(window.location.origin) : '';
    const pageRule =
      printMode === 'thermal'
        ? 'size: 80mm auto; margin: 3mm;'
        : printMode === 'challan3'
          ? 'size: A4 landscape; margin: 5mm;'
          : 'size: A4 portrait; margin: 12mm;';

    const fullHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          ${baseHref ? `<base href="${baseHref}/" />` : ''}
          <title>Fee Voucher - ${safeTitle}</title>
          <style>
            @page {
              ${pageRule}
            }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: ${printMode === 'thermal' ? '6px' : printMode === 'challan3' ? '4px' : '8px'};
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
              color: #0f172a;
              background: #ffffff;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .challan3-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 8px;
              width: 100%;
              align-items: stretch;
            }
            .challan3-grid .voucher-part {
              margin-bottom: 0 !important;
              padding: 9px 10px !important;
              border-radius: 8px !important;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              min-height: 186mm;
            }
            @media print {
              .no-print { display: none !important; }
              body { margin: 0; padding: 0; }
              .voucher-part {
                padding: ${printMode === 'challan3' ? '8px 9px' : '16px 20px'} !important;
                margin-bottom: 0 !important;
                border-radius: 8px !important;
              }
              .challan3-grid .voucher-part .mb-4 { margin-bottom: 5px !important; }
              .challan3-grid .voucher-part .py-3 { padding-top: 4px !important; padding-bottom: 4px !important; }
              .challan3-grid .voucher-part .mt-4 { margin-top: 6px !important; }
              .challan3-grid .voucher-part .w-10,
              .challan3-grid .voucher-part .w-12,
              .challan3-grid .voucher-part .sm\\:w-12 { width: 28px !important; height: 28px !important; }
              .challan3-grid .voucher-part .text-xl,
              .challan3-grid .voucher-part .sm\\:text-xl { font-size: 13px !important; }
              .challan3-grid .voucher-part .text-lg,
              .challan3-grid .voucher-part .sm\\:text-lg { font-size: 12px !important; }
              .challan3-grid .voucher-part .text-sm { font-size: 11px !important; }
              .challan3-grid .voucher-part .text-xs { font-size: 9.5px !important; }
            }
            .voucher-part {
              border: 2px dashed #cbd5e1;
              border-radius: 12px;
              padding: 14px 16px;
              margin-bottom: 12px;
              background: #ffffff;
              position: relative;
              page-break-inside: avoid;
              break-inside: avoid;
              color: #0f172a;
            }
            .voucher-part:last-child {
              margin-bottom: 0;
            }
            .thermal-slip {
              width: 74mm;
              max-width: 80mm;
              margin: 0 auto;
              padding: 14px;
              background: #ffffff;
              color: #020617;
              border: 1px solid #cbd5e1;
              border-radius: 8px;
              font-family: "Courier New", Courier, monospace;
              font-size: 11px;
              line-height: 1.4;
            }
            .flex { display: flex; }
            .inline-flex { display: inline-flex; }
            .flex-col { flex-direction: column; }
            .flex-wrap { flex-wrap: wrap; }
            .justify-between { justify-content: space-between; }
            .items-start { align-items: flex-start; }
            .items-center { align-items: center; }
            .items-baseline { align-items: baseline; }
            .min-w-0 { min-width: 0; }
            .shrink-0 { flex-shrink: 0; }
            .grid { display: grid; }
            .grid-cols-1 { grid-template-columns: repeat(1, minmax(0, 1fr)); }
            .grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            @media (min-width: 640px), print {
              .sm\\:grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
              .sm\\:text-right { text-align: right; }
              .sm\\:p-5 { padding: 16px; }
              .sm\\:gap-6 { gap: 24px; }
              .sm\\:text-base { font-size: 16px; }
              .sm\\:text-lg { font-size: 18px; }
              .sm\\:text-xl { font-size: 20px; }
              .sm\\:w-12 { width: 48px; }
              .sm\\:h-12 { height: 48px; }
              .sm\\:mr-0 { margin-right: 0; }
              .sm\\:block { display: block; }
              .sm\\:mb-1 { margin-bottom: 4px; }
              .sm\\:tracking-\\[0\\.2em\\] { letter-spacing: 0.2em; }
            }
            .relative { position: relative; }
            .gap-0 { gap: 0; }
            .gap-2 { gap: 8px; }
            .gap-3 { gap: 12px; }
            .gap-4 { gap: 16px; }
            .gap-6 { gap: 24px; }
            .w-10 { width: 40px; }
            .h-10 { height: 40px; }
            .w-12 { width: 48px; }
            .h-12 { height: 48px; }
            .w-full { width: 100%; }
            .h-full { height: 100%; }
            .h-px { height: 1px; }
            .max-w-xs { max-width: 20rem; }
            .mx-auto { margin-left: auto; margin-right: auto; }
            .p-2 { padding: 8px; }
            .p-2\\.5 { padding: 10px; }
            .p-3 { padding: 12px; }
            .p-3\\.5 { padding: 14px; }
            .p-5 { padding: 16px; }
            .p-6 { padding: 20px; }
            .px-3 { padding-left: 12px; padding-right: 12px; }
            .px-4 { padding-left: 16px; padding-right: 16px; }
            .py-1 { padding-top: 4px; padding-bottom: 4px; }
            .py-3 { padding-top: 12px; padding-bottom: 12px; }
            .pt-1 { padding-top: 4px; }
            .pt-2 { padding-top: 8px; }
            .pb-2 { padding-bottom: 8px; }
            .pb-3 { padding-bottom: 12px; }
            .mb-1 { margin-bottom: 4px; }
            .mb-3 { margin-bottom: 10px; }
            .mb-4 { margin-bottom: 14px; }
            .mb-6 { margin-bottom: 18px; }
            .mr-1\\.5 { margin-right: 6px; }
            .mt-0\\.5 { margin-top: 2px; }
            .mt-1 { margin-top: 4px; }
            .mt-2 { margin-top: 8px; }
            .mt-4 { margin-top: 16px; }
            .last\\:mb-0:last-child { margin-bottom: 0; }
            .space-y-1 > * + * { margin-top: 4px; }
            .space-y-1\\.5 > * + * { margin-top: 6px; }
            .space-y-3 > * + * { margin-top: 10px; }
            .rounded-lg { border-radius: 8px; }
            .rounded-xl { border-radius: 12px; }
            .border { border: 1px solid #e2e8f0; }
            .border-2 { border-width: 2px; border-style: solid; }
            .border-y { border-top: 1px solid #f1f5f9; border-bottom: 1px solid #f1f5f9; }
            .border-t { border-top: 1px solid #cbd5e1; }
            .border-b { border-bottom: 1px solid #cbd5e1; }
            .border-dashed { border-style: dashed !important; }
            .border-slate-100 { border-color: #f1f5f9; }
            .border-slate-200 { border-color: #e2e8f0; }
            .border-slate-300 { border-color: #cbd5e1; }
            .border-slate-400 { border-color: #94a3b8; }
            .bg-white { background-color: #ffffff; }
            .bg-slate-50 { background-color: #f8fafc; }
            .bg-slate-200 { background-color: #e2e8f0; }
            .bg-slate-900 { background-color: #0f172a; }
            .text-white { color: #ffffff; }
            .text-slate-400 { color: #94a3b8; }
            .text-slate-500 { color: #64748b; }
            .text-slate-600 { color: #475569; }
            .text-slate-700 { color: #334155; }
            .text-slate-900 { color: #0f172a; }
            .text-slate-950 { color: #020617; }
            .text-rose-600 { color: #e11d48; }
            .text-emerald-600 { color: #059669; }
            .text-emerald-700 { color: #047857; }
            .opacity-60 { opacity: 0.65; }
            .object-contain { object-fit: contain; }
            .brightness-0.invert { filter: brightness(0) invert(1); }
            .font-mono { font-family: "Courier New", Courier, monospace; }
            .font-semibold { font-weight: 600; }
            .font-bold { font-weight: 700; }
            .font-black { font-weight: 900; }
            .uppercase { text-transform: uppercase; }
            .italic { font-style: italic; }
            .text-left { text-align: left; }
            .text-center { text-align: center; }
            .text-right { text-align: right; }
            .leading-none { line-height: 1; }
            .whitespace-nowrap { white-space: nowrap; }
            .break-words { overflow-wrap: break-word; word-break: break-word; }
            .break-all { word-break: break-all; }
            .tabular-nums { font-variant-numeric: tabular-nums; }
            .tracking-tighter { letter-spacing: -0.04em; }
            .tracking-wider { letter-spacing: 0.05em; }
            .tracking-widest { letter-spacing: 0.1em; }
            .tracking-\\[0\\.12em\\] { letter-spacing: 0.12em; }
            .tracking-\\[0\\.2em\\] { letter-spacing: 0.2em; }
            .text-\\[8px\\] { font-size: 8px; }
            .text-\\[9px\\] { font-size: 9px; }
            .text-\\[10px\\] { font-size: 10px; }
            .text-xs { font-size: 12px; }
            .text-sm { font-size: 14px; }
            .text-base { font-size: 16px; }
            .text-lg { font-size: 18px; }
            .text-xl { font-size: 20px; }
            h4, p { margin: 0; }
          </style>
        </head>
        <body>
          ${printContent.innerHTML}
        </body>
      </html>
    `;

    const safeSlug = (fee.studentName || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const voucherNoSlug = (fee.voucherNo || fee.id.substring(0, 8)).replace(/[^a-zA-Z0-9_-]+/g, '');
    const res = printHtmlContentSafely(fullHtml, {
      title: `Fee Voucher - ${fee.studentName || 'Student'}`,
      downloadFallbackFilename: `Fee_Voucher_${safeSlug}_${voucherNoSlug}.html`,
    });

    if (res.method === 'download') {
      toast.info('Print popup unavailable on this device — downloaded printable voucher instead.');
    } else if (!res.ok || res.method === 'blocked') {
      toast.error(
        'Unable to open print preview on this device/WebView. Please allow popups or use Download A4 PDF.',
        { duration: 6000 }
      );
    }
  };

  const buildVoucherPdfConfig = () => {
    if (!fee) return null;
    const endpoint = printMode === 'challan3' ? ('challan' as const) : ('receipt' as const);
    const schoolName = schoolDisplayName;
    const voucherNo = fee.voucherNo || `#${fee.id.substring(0, 8).toUpperCase()}`;
    const safeSlug = (fee.studentName || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const filename = `BLS_${endpoint}_${safeSlug}_${voucherNo.replace(/[^a-zA-Z0-9_-]+/g, '')}.pdf`;
    const payload = {
      schoolName,
      mode: printMode,
      orientation: printMode === 'challan3' ? 'landscape' : 'portrait',
      voucherNo,
      studentId: fee.studentId,
      studentName: fee.studentName,
      fatherName: fatherLabel,
      regNo: regNoLabel,
      contact: contactLabel || 'N/A',
      className: fee.className,
      month: fee.month,
      year: fee.year,
      dueDate: fee.dueDate,
      status: fee.status,
      feeType: fee.feeType,
      baseFee: baseDisplayFee,
      concessionAmount: concessionDisplay,
      concessionType: fee.concessionType || 'Policy',
      lateFine: appliedLateFine,
      standardLateFine,
      totalFee: fee.totalFee,
      paid: fee.paid || 0,
      balance: computedBalance,
      primaryPayableAmount,
      payableAfterDueDate,
      amountInWords,
      payments: paymentsList,
      printedBy: printActor.label,
      printedByName: printActor.name,
      printedByRole: printActor.roleLabel,
      receivedBy: receivedByInfo.isPaidOrReceipt ? receivedByInfo.label : undefined,
      receivedByName: receivedByInfo.isPaidOrReceipt ? receivedByInfo.name : undefined,
      receivedByRole: receivedByInfo.isPaidOrReceipt ? receivedByInfo.role : undefined,
      printedAt: printedTimestamp,
    };
    return { endpoint, payload, filename, voucherNo };
  };

  const handlePythonA4Pdf = async () => {
    const cfg = buildVoucherPdfConfig();
    if (!cfg) return;
    setIsDownloadingPdf(true);
    try {
      const res = await downloadSmartA4Pdf(cfg.endpoint, cfg.payload, cfg.filename);
      if (res.ok && res.mode === 'python_pdf') {
        toast.success('A4 PDF saved & opened via Python PDF Engine.');
      } else if (res.ok && res.mode === 'client_pdf') {
        toast.success('Official A4 PDF saved (Built-in Offline PDF Engine).');
      } else {
        toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
        handlePrint();
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleSharePdfWhatsApp = async () => {
    const cfg = buildVoucherPdfConfig();
    if (!cfg || !fee) return;
    setIsDownloadingPdf(true);
    try {
      const caption = `Assalam-o-Alaikum, ${fee.studentName} (${regNoLabel}) ka ${fee.month} ${fee.year} ${
        cfg.endpoint === 'challan' ? 'Fee Challan' : 'Fee Receipt'
      } (${cfg.voucherNo}) — Amount: Rs. ${primaryPayableAmount.toLocaleString()}.`;
      const actorRoleLower = (authCtx?.user?.role || printActor.role || '').toLowerCase();
      const isParentOrStudentViewer =
        actorRoleLower === 'parent' || actorRoleLower === 'student';
      const selfWaDigits = normalizeWaDigits(
        authCtx?.user?.whatsappPhone || authCtx?.user?.phone || ''
      );
      const studentWaDigits = normalizeWaDigits(contactLabel);
      const targetPhone = isParentOrStudentViewer
        ? activeTenant?.phone
          ? accountsPhoneFormatted
          : undefined
        : contactLabel && (!selfWaDigits || studentWaDigits !== selfWaDigits)
          ? contactLabel
          : undefined;
      const res = await shareA4PdfViaWhatsApp(cfg.endpoint, cfg.payload, cfg.filename, {
        title: `${fee.studentName} - ${cfg.voucherNo}`,
        text: caption,
        phone: targetPhone,
      });
      if (res.ok) {
        toast.success('PDF prepared for WhatsApp / Native Share!');
      } else {
        toast.error('Unable to generate PDF for sharing.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  if (!fee) {
    return (
      <AppModal
        isOpen={false}
        onClose={onClose}
        title="Financial Challan & Receipt"
        subtitle="Official 3-Part Bank Challan & 80mm POS Thermal Slip"
        maxWidth="2xl"
      >
        {null}
      </AppModal>
    );
  }

  const VoucherPart = ({ title }: { title: string }) => (
    <div className="voucher-part p-3 sm:p-5 bg-white rounded-xl border-2 border-dashed border-slate-200 mb-4 last:mb-0 relative text-slate-900 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100 min-w-0">
        <span className="inline-flex items-center bg-slate-900 text-white px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest">
          {title}
        </span>
        <div className="text-left sm:text-right min-w-0">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mr-1.5 sm:mr-0 sm:block sm:mb-1">
            Voucher No
          </span>
          <span className="text-sm sm:text-base font-black text-slate-900 font-mono break-all">
            {fee.voucherNo || `#${fee.id.substring(0, 8).toUpperCase()}`}
          </span>
        </div>
      </div>

      <div className="flex justify-between items-start gap-3 mb-4 min-w-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 sm:w-12 sm:h-12 bg-slate-900 rounded-xl flex items-center justify-center p-2 shrink-0">
            <img src="/assets/logo.png" className="w-full h-full object-contain brightness-0 invert" alt="Logo" />
          </div>
          <div className="min-w-0">
            <h4 className="text-base sm:text-xl font-black text-slate-900 tracking-tighter leading-none break-words">{schoolDisplayName}</h4>
            <p className="text-[9px] text-slate-500 font-bold uppercase tracking-[0.12em] sm:tracking-[0.2em] mt-1 break-words">
              {printMode === 'a4receipt' ? 'Official Fee Payment Receipt (A4)' : 'Official 3-Part Institutional Challan'}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-6 mb-4 border-y border-slate-100 py-3 min-w-0">
        <div className="min-w-0">
          <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Student &amp; Guardian</p>
          <p className="text-sm font-black text-slate-900 uppercase break-words">{fee.studentName}</p>
          <p className="text-[10px] font-bold text-slate-600 mt-0.5 break-words">
            RegNo: <span className="font-mono break-all">{regNoLabel}</span> | S/D/O: {fatherLabel}
          </p>
          <p className="text-[10px] font-bold text-slate-500 uppercase mt-0.5 break-words">
            Class: {fee.className} | Cycle: {fee.month} {fee.year}
          </p>
          {contactLabel && (
            <p className="text-[10px] font-semibold text-slate-600 font-mono mt-0.5 break-all">
              Contact: {contactLabel}
            </p>
          )}
        </div>
        <div className="text-left sm:text-right min-w-0">
          <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Due Date &amp; Cutoff</p>
          <p className="text-sm font-black text-rose-600 uppercase italic">
            {fee.dueDate ? new Date(fee.dueDate).toLocaleDateString() : '08th of Month'}
          </p>
          <p className="text-[10px] font-bold uppercase text-slate-500 mt-0.5">Status: {fee.status}</p>
          {fee.status !== 'paid' && (
            <p className="text-[9px] font-bold text-slate-500 mt-1 break-words tabular-nums">
              After Due Date (+Rs {standardLateFine}): Rs {payableAfterDueDate.toLocaleString()}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1.5 mb-4 min-w-0">
        <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-slate-600 uppercase">
          <span className="min-w-0 break-words">Gross {fee.feeType} Fee</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {baseDisplayFee.toLocaleString()}</span>
        </div>
        {concessionDisplay > 0 ? (
          <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-emerald-600 uppercase">
            <span className="min-w-0 break-words">Concession ({fee.concessionType || 'Policy'})</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">- Rs {concessionDisplay.toLocaleString()}</span>
          </div>
        ) : null}
        {appliedLateFine > 0 ? (
          <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-rose-600 uppercase">
            <span className="min-w-0 break-words">Applied Late Fee Fine</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">+ Rs {appliedLateFine.toLocaleString()}</span>
          </div>
        ) : null}
        <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-emerald-700 uppercase">
          <span className="min-w-0 break-words">Paid Till Date</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {(fee.paid || 0).toLocaleString()}</span>
        </div>
        <div className="h-px bg-slate-200 mt-2" />
        <div className="flex justify-between items-baseline gap-2 text-base sm:text-lg font-black text-slate-950 pt-1 uppercase">
          <span className="min-w-0 break-words">
            {computedBalance > 0
              ? isAlreadyOverdue
                ? 'Payable Now (Overdue)'
                : 'Payable By Due Date'
              : 'Total Settled'}
          </span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {primaryPayableAmount.toLocaleString()}</span>
        </div>
        {computedBalance > 0 && appliedLateFine === 0 && (
          <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-rose-600 uppercase">
            <span className="min-w-0 break-words">Payable After Due Date (Incl. Rs {standardLateFine} Fine)</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {payableAfterDueDate.toLocaleString()}</span>
          </div>
        )}
        <p className="text-[10px] font-semibold text-slate-500 italic pt-1 break-words">
          In Words: {amountInWords}
        </p>
      </div>

      {paymentsList.length > 0 && (
        <div className="mb-4 p-2.5 rounded-lg bg-slate-50 border border-slate-200 min-w-0">
          <p className="text-[9px] font-black text-slate-500 uppercase tracking-wider mb-1">
            Payment Receipt History ({paymentsList.length})
          </p>
          <div className="space-y-1">
            {paymentsList.map((p, idx) => (
              <div key={p.id || idx} className="flex justify-between items-baseline gap-2 text-[10px] font-mono text-slate-700">
                <span className="min-w-0 break-words">
                  {p.receiptNo || 'REC'} &bull; {new Date(p.date).toLocaleDateString()} &bull; {p.method.toUpperCase()}
                </span>
                <span className="font-bold shrink-0 whitespace-nowrap tabular-nums">Rs {Number(p.amount).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 opacity-60">
        <div className="border-t border-slate-300 mt-4 pt-2 text-center min-w-0">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest break-words">Accounts Signature</p>
        </div>
        <div className="border-t border-slate-300 mt-4 pt-2 text-center min-w-0">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest break-words">Bank / Cashier Stamp</p>
        </div>
      </div>

      <div className="mt-3 pt-2 border-t border-dashed border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[9px] font-medium text-slate-600">
        <span>
          <strong>Printed By:</strong> {printActor.label}
        </span>
        {receivedByInfo.isPaidOrReceipt && (
          <span>
            <strong>Received By:</strong> {receivedByInfo.label}
          </span>
        )}
        <span className="font-mono text-[8px] text-slate-500">Printed: {printedTimestamp}</span>
      </div>
    </div>
  );

  const latestPaymentMode = paymentsList[paymentsList.length - 1]?.method || fee.paymentMode || 'cash';

  const ThermalSlip = () => (
    <div className="thermal-slip p-3.5 sm:p-5 bg-white text-slate-950 border border-slate-300 rounded-xl w-full max-w-xs mx-auto font-mono text-xs space-y-3 min-w-0">
      <div className="text-center border-b border-dashed border-slate-400 pb-3 break-words">
        <h4 className="font-bold text-sm uppercase">{schoolDisplayName}</h4>
        <p className="text-[10px]">80mm Thermal Payment Receipt</p>
        <p className="text-[10px] mt-1 break-all">
          Voucher: {fee.voucherNo || `#${fee.id.substring(0, 8).toUpperCase()}`}
        </p>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Student:</span>
          <span className="font-bold min-w-0 text-right break-words">{fee.studentName}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">RegNo:</span>
          <span className="min-w-0 text-right break-all">{regNoLabel}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Father:</span>
          <span className="min-w-0 text-right break-words">{fatherLabel}</span>
        </div>
        {contactLabel && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="shrink-0">Contact:</span>
            <span className="min-w-0 text-right break-all">{contactLabel}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Class:</span>
          <span className="min-w-0 text-right break-words">{fee.className}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Cycle:</span>
          <span className="min-w-0 text-right break-words">{fee.month} {fee.year}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Mode:</span>
          <span className="uppercase min-w-0 text-right break-words">{latestPaymentMode}</span>
        </div>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between items-baseline gap-2">
          <span className="min-w-0 break-words">Gross Fee:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {baseDisplayFee.toLocaleString()}</span>
        </div>
        {concessionDisplay > 0 && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="min-w-0 break-words">Concession:</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">- Rs {concessionDisplay.toLocaleString()}</span>
          </div>
        )}
        {appliedLateFine > 0 && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="min-w-0 break-words">Late Fine (Incl.):</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">+ Rs {appliedLateFine.toLocaleString()}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline gap-2 font-bold border-t border-dashed border-slate-300 pt-1">
          <span className="min-w-0 break-words">Net Total Fee:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {fee.totalFee.toLocaleString()}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2 font-bold">
          <span className="min-w-0 break-words">Paid Till Date:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {(fee.paid || 0).toLocaleString()}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2 font-bold">
          <span className="min-w-0 break-words">Balance Due:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {computedBalance.toLocaleString()}</span>
        </div>
      </div>
      {paymentsList.length > 0 && (
        <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 text-[10px]">
          <p className="font-bold uppercase">Installments:</p>
          {paymentsList.map((p, idx) => (
            <div key={p.id || idx} className="flex justify-between items-baseline gap-2">
              <span className="min-w-0 break-words">{p.receiptNo || new Date(p.date).toLocaleDateString()}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {Number(p.amount).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <div className="text-[10px] text-center space-y-1 break-words">
        <p className="italic">{amountInWords}</p>
        <p className="pt-1 font-bold">Received By: {receivedByInfo.label}</p>
        <p>Printed By: {printActor.label}</p>
        <p>Printed: {printedTimestamp}</p>
        <p className="font-bold">Thank you for your payment!</p>
      </div>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Financial Challan & Receipt"
      subtitle="Official 3-Part Bank Challan & 80mm POS Thermal Slip"
      maxWidth="2xl"
    >
      <div className="space-y-4 min-w-0">
        {/* Format Switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 min-w-0 break-words">
            Student: <strong className="text-slate-900 dark:text-white">{fee.studentName}</strong> &bull; {fee.month} {fee.year}
          </span>
          <div className="inline-flex w-full sm:w-auto bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
            <button
              type="button"
              onClick={() => setPrintMode('challan3')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] h-10 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all',
                printMode === 'challan3'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              3-Part A4
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('a4receipt')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] h-10 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                printMode === 'a4receipt'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" /> A4 Receipt
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('thermal')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] h-10 px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                printMode === 'thermal'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Receipt className="h-3.5 w-3.5 shrink-0" /> 80mm
            </button>
          </div>
        </div>

        {/* Print Preview Tray (Constrained on mobile so action bar stays immediately visible) */}
        <div className="bg-slate-100 dark:bg-slate-950/60 p-2 sm:p-4 rounded-2xl border border-slate-200 dark:border-slate-800 max-h-[50dvh] sm:max-h-[60dvh] overflow-y-auto scroll-touch custom-scrollbar min-w-0">
          <div id="fee-voucher-print-area" className="flex flex-col gap-0 min-w-0">
            {printMode === 'challan3' ? (
              <div className="challan3-grid grid grid-cols-1 gap-3">
                <VoucherPart title="Bank Copy" />
                <VoucherPart title="School Copy" />
                <VoucherPart title="Student / Parent Copy" />
              </div>
            ) : printMode === 'a4receipt' ? (
              <VoucherPart title="Official Payment Receipt" />
            ) : (
              <ThermalSlip />
            )}
          </div>
        </div>

        {/* Sticky Footer Actions */}
        <div className="sticky bottom-0 z-10 -mx-3.5 sm:-mx-6 px-3.5 sm:px-6 pt-3 pb-1 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-t border-slate-200 dark:border-slate-800 space-y-2.5 no-print">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <span className="truncate">
              Accounts Helpline: <strong className="font-mono">{accountsPhoneFormatted}</strong>
            </span>
            <a
              href={`https://wa.me/${accountsWaDigits}?text=${encodeURIComponent(
                `Assalam-o-Alaikum, I need help regarding fee challan ${fee.voucherNo || fee.id.substring(0, 8).toUpperCase()} for ${fee.studentName} (${regNoLabel}) — ${fee.month} ${fee.year} (Balance: Rs ${computedBalance.toLocaleString()}).`
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 shrink-0"
            >
              <MessageCircle className="h-3.5 w-3.5 shrink-0" />
              WhatsApp Accounts Help
            </a>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 sm:gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={isDownloadingPdf}
              onClick={() => void handleSharePdfWhatsApp()}
              className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3.5 rounded-xl font-bold text-xs uppercase tracking-wider border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            >
              <Share2 className="h-4 w-4 shrink-0" />
              <span>WhatsApp / Share PDF</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isDownloadingPdf}
              onClick={() => void handlePythonA4Pdf()}
              className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3.5 rounded-xl font-bold text-xs uppercase tracking-wider border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100"
            >
              <FileDown className="h-4 w-4 shrink-0" />
              <span>{isDownloadingPdf ? 'Saving A4 PDF...' : 'Save & Open PDF'}</span>
            </Button>
            <Button
              onClick={handlePrint}
              className="w-full sm:flex-1 sm:min-w-[180px] min-h-[44px] h-auto py-2 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider shadow-sm whitespace-normal text-center leading-tight"
            >
              <Printer className="h-4 w-4 shrink-0" />
              <span>
                Print{' '}
                {printMode === 'challan3'
                  ? '3-Part Challan'
                  : printMode === 'a4receipt'
                    ? 'A4 Receipt'
                    : '80mm Slip'}
              </span>
            </Button>
            <Button
              variant="outline"
              onClick={onClose}
              className="hidden sm:inline-flex px-5 min-h-[44px] h-11 rounded-xl font-semibold text-xs border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Close
            </Button>
          </div>
        </div>
      </div>
    </AppModal>
  );
}
