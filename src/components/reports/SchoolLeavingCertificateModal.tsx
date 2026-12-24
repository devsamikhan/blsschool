import { useContext, useEffect, useState } from 'react';
import { User } from '@/types';
import { Button } from '@/components/ui/button';
import { AppModal } from '@/components/common/AppModal';
import { Printer, FileDown, Award, CheckCircle2, AlertTriangle, Share2 } from 'lucide-react';
import { convertNumberToWords } from '@/lib/financeEngine';
import { toast } from 'sonner';
import { AuthContext } from '@/contexts/AuthContext/AuthContext';
import { getActiveTenantRecord } from '@/lib/saas/tenantManager';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { formatPkPhone } from '@/lib/phoneUtils';

interface SchoolLeavingCertificateModalProps {
  isOpen: boolean;
  onClose: () => void;
  student: User | null;
  classNameLabel: string;
  pendingBalance: number;
  exitReason: 'Left' | 'Alumni' | 'Struck Off';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function computeDeterministicSlcSerial(student: User, tenantId?: string): string {
  const year = new Date().getFullYear();
  const seed = `${tenantId || 'default'}|${student.id}|${student.regNo || student.schoolId || ''}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const code = (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6);
  return `SLC-${year}-${code}`;
}

function maskCnic(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return 'N/A';
  if (digits.length === 13) {
    return `*****-*******-${digits.slice(-1)}`;
  }
  return 'Redacted';
}

export function SchoolLeavingCertificateModal({
  isOpen,
  onClose,
  student,
  classNameLabel,
  pendingBalance,
  exitReason,
}: SchoolLeavingCertificateModalProps) {
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  useEffect(() => {
    setOverrideConfirmed(false);
  }, [isOpen, student?.id]);
  const printActor = resolveCurrentPrintActor();
  const authContext = useContext(AuthContext);
  const tenantId = authContext?.activeTenant?.id || getActiveTenantRecord()?.id;
  const schoolName =
    authContext?.activeTenant?.schoolName ||
    getActiveTenantRecord()?.schoolName ||
    (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
    'BLS School System';

  if (!student) return null;

  const isStudentActive =
    !student.isArchived &&
    student.status !== 'inactive' &&
    (!student.studentLifecycleStatus || student.studentLifecycleStatus === 'Active');
  const requiresOverride = isStudentActive || pendingBalance > 0;
  const canIssue = !requiresOverride || overrideConfirmed;
  const certificateSerial = computeDeterministicSlcSerial(student, tenantId);

  const printedTimestamp = new Date().toLocaleString('en-GB');

  const handlePrint = () => {
    if (!canIssue) {
      toast.error('Please confirm the override checkbox before printing an SLC with active status or unpaid dues.');
      return;
    }
    const el = document.getElementById('slc-print-area');
    if (!el) return;

    const safeTitle = escapeHtml(student.name || 'Student');
    const regOrId = student.regNo || student.schoolId || student.id;
    const safeSlug = `${student.name || 'student'}_${regOrId}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    const fullHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>School Leaving Certificate - ${safeTitle}</title>
          <style>
            @page { size: A4 portrait; margin: 12mm; }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: 8mm;
              font-family: Georgia, "Times New Roman", Arial, sans-serif;
              color: #0f172a;
              background: #ffffff;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            #slc-print-area, .slc-card {
              background: #ffffff;
              color: #0f172a;
              padding: 28px;
              border: 4px double #1e293b;
              border-radius: 12px;
            }
            .text-center { text-align: center; }
            .text-right, .sm\\:text-right { text-align: right; }
            .text-left { text-align: left; }
            .uppercase { text-transform: uppercase; }
            .font-bold { font-weight: 700; }
            .font-black { font-weight: 900; }
            .font-semibold { font-weight: 600; }
            .font-mono { font-family: "Courier New", Courier, monospace; }
            .border-b-2 { border-bottom: 2px solid #e2e8f0; }
            .border-y { border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; }
            .border-t { border-top: 1px solid #94a3b8; }
            .border-dashed { border-top-style: dashed; }
            .pb-4 { padding-bottom: 16px; }
            .pt-2 { padding-top: 8px; }
            .pt-3 { padding-top: 12px; }
            .pt-6, .sm\\:pt-8 { padding-top: 28px; }
            .py-4, .sm\\:py-5 { padding-top: 18px; padding-bottom: 18px; }
            .mb-1 { margin-bottom: 4px; }
            .mt-4 { margin-top: 16px; }
            .space-y-2 > * + * { margin-top: 8px; }
            .space-y-4 > * + *, .sm\\:space-y-6 > * + * { margin-top: 20px; }
            .flex { display: flex; }
            .flex-wrap { flex-wrap: wrap; }
            .items-center { align-items: center; }
            .justify-center { justify-content: center; }
            .justify-between { justify-content: space-between; }
            .gap-2 { gap: 8px; }
            .gap-3, .sm\\:gap-4 { gap: 16px; }
            .gap-6 { gap: 24px; }
            .grid { display: grid; }
            .grid-cols-1.sm\\:grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .grid-cols-1.sm\\:grid-cols-3, .print\\:grid-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
            .text-xs, .sm\\:text-sm { font-size: 13px; line-height: 1.6; }
            .text-sm { font-size: 14px; }
            .text-lg, .sm\\:text-2xl { font-size: 22px; }
            .text-\\[10px\\] { font-size: 10px; }
            .text-\\[11px\\] { font-size: 11px; }
            .text-slate-500 { color: #64748b; }
            .text-slate-600 { color: #475569; }
            .text-emerald-700 { color: #047857; }
            h2, p { margin: 0; }
            svg { width: 22px; height: 22px; vertical-align: middle; }
            @media print {
              body { margin: 0; padding: 0; }
            }
          </style>
        </head>
        <body><div class="slc-card">${el.innerHTML}</div></body>
      </html>
    `;

    const res = printHtmlContentSafely(fullHtml, {
      title: `School Leaving Certificate - ${student.name || 'Student'}`,
      downloadFallbackFilename: `SLC_${safeSlug || 'student'}.html`,
    });

    if (res.method === 'download') {
      toast.info('Direct print unavailable on this device — downloaded printable SLC instead.');
    } else if (!res.ok || res.method === 'blocked') {
      toast.error(
        'Unable to start printing on this device. Please use Download A4 PDF instead.',
        { duration: 6000 }
      );
    }
  };

  const buildSlcReportPayload = (options?: { maskSensitive?: boolean }) => {
    const el = document.getElementById('slc-print-area');
    const regOrId = student.regNo || student.schoolId || student.id;
    const filename = `${certificateSerial}_${student.name}_${regOrId}.pdf`;
    const cnicValue = options?.maskSensitive
      ? maskCnic(student.bFormNumber)
      : student.bFormNumber || 'N/A';
    return {
      regOrId,
      filename,
      payload: {
        title: 'School Leaving & Character Certificate (SLC)',
        subtitle: `${student.name} (${regOrId}) • Serial: ${certificateSerial}`,
        docRef: certificateSerial,
        schoolName,
        filename,
        printedBy: printActor.label,
        printedByName: printActor.name,
        printedByRole: printActor.roleLabel,
        printedAt: printedTimestamp,
        headers: ['Field', 'Particulars'],
        rows: [
          ['Certificate Serial No.', certificateSerial],
          ['Student Name', student.name],
          ['Father / Guardian', student.fatherName || 'Guardian on Record'],
          ['Registration / School ID', regOrId],
          ['B-Form / CNIC', cnicValue],
          ['Class', classNameLabel],
          ['Admission Date', new Date(student.admissionDate || student.createdAt).toLocaleDateString()],
          ['Exit Reason', exitReason],
          [
            'Fee Clearance Status',
            pendingBalance > 0 ? `Rs. ${pendingBalance.toLocaleString()} Pending` : 'Cleared (Zero Dues)',
          ],
          ['Date of Issue', new Date().toLocaleDateString()],
        ],
        htmlContent: options?.maskSensitive ? undefined : el?.innerHTML,
      },
    };
  };

  const handleDownloadPythonPdf = async () => {
    if (!canIssue) {
      toast.error('Please confirm the override checkbox before downloading an SLC with active status or unpaid dues.');
      return;
    }
    setIsDownloadingPdf(true);
    try {
      const { payload } = buildSlcReportPayload({ maskSensitive: false });
      const downloaded = await downloadA4ReportViaPythonOrPrint(
        payload,
        () => {
          toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
          handlePrint();
        }
      );

      if (downloaded) {
        toast.success('Official SLC A4 PDF saved.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleShareSlcWhatsApp = async () => {
    if (!canIssue) {
      toast.error('Please confirm the override checkbox before sharing an SLC with active status or unpaid dues.');
      return;
    }
    setIsDownloadingPdf(true);
    try {
      const { payload, filename, regOrId } = buildSlcReportPayload({ maskSensitive: true });
      const phone = formatPkPhone(student.whatsappPhone || student.phone || '');
      const res = await shareA4PdfViaWhatsApp('report', payload, filename, {
        title: `SLC ${certificateSerial} - ${student.name} (${regOrId})`,
        text: `School Leaving & Character Certificate (${certificateSerial}) for ${student.name} (${regOrId}). CNIC/B-Form omitted for privacy.`,
        phone,
      });
      if (res.ok) {
        toast.success('SLC PDF ready for WhatsApp / Native Share (CNIC masked for privacy).');
      } else {
        toast.error('Unable to generate SLC PDF for sharing.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const modalFooter = (
    <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2.5">
      <Button
        variant="outline"
        onClick={onClose}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl whitespace-normal text-center leading-tight"
      >
        Close
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={isDownloadingPdf || !canIssue}
        onClick={() => void handleDownloadPythonPdf()}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl whitespace-normal text-center leading-tight disabled:opacity-50"
      >
        <FileDown className="h-4 w-4 shrink-0" />
        <span>{isDownloadingPdf ? 'Saving PDF...' : 'Save & Open PDF'}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={isDownloadingPdf || !canIssue}
        onClick={() => void handleShareSlcWhatsApp()}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 whitespace-normal text-center leading-tight disabled:opacity-50"
      >
        <Share2 className="h-4 w-4 shrink-0" />
        <span>WhatsApp / Share</span>
      </Button>
      <Button
        disabled={!canIssue}
        onClick={handlePrint}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100 whitespace-normal text-center leading-tight disabled:opacity-50"
      >
        <Printer className="h-4 w-4 shrink-0" />
        <span>Print Official SLC</span>
      </Button>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Exit Settlement & School Leaving Certificate (SLC)"
      subtitle="Official student clearance & leaving certificate"
      maxWidth="2xl"
      footer={modalFooter}
    >
      <div className="space-y-4 min-w-0">
        {requiresOverride ? (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 space-y-2.5 text-xs text-rose-800 dark:text-rose-200">
            {isStudentActive && (
              <div className="flex items-start gap-2.5 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                <span className="min-w-0 break-words">
                  Warning: This student is still marked <strong>Active</strong> in the enrollment roster. Soft-archive the student as Left/Alumni/Struck Off when finalizing withdrawal.
                </span>
              </div>
            )}
            {pendingBalance > 0 && (
              <div className="flex items-start gap-2.5 font-semibold">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                <span className="min-w-0 break-words">
                  Outstanding dues of Rs. {pendingBalance.toLocaleString()} ({convertNumberToWords(pendingBalance)}) must be settled before issuing final clearance.
                </span>
              </div>
            )}
            <label className="flex items-start gap-2 pt-1.5 border-t border-rose-200 dark:border-rose-800/80 cursor-pointer select-none font-bold">
              <input
                type="checkbox"
                checked={overrideConfirmed}
                onChange={(e) => setOverrideConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-rose-400 text-rose-600 focus:ring-rose-500 shrink-0"
              />
              <span className="min-w-0 break-words">
                I acknowledge the warning(s) above and authorize issuing this SLC ({certificateSerial}) anyway.
              </span>
            </label>
          </div>
        ) : (
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-start sm:items-center gap-3 text-xs text-emerald-700 dark:text-emerald-300 font-semibold min-w-0">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
            <span className="min-w-0 break-words">
              Student is archived and all institutional fee accounts are 100% cleared (Zero Dues). Ready for SLC issuance.
            </span>
          </div>
        )}

        <div
          id="slc-print-area"
          className="bg-white text-slate-900 p-4 sm:p-8 rounded-2xl border-4 border-double border-slate-800 space-y-4 sm:space-y-6 min-w-0"
        >
          <div className="text-center border-b-2 border-slate-200 pb-4 min-w-0">
            <div className="flex items-center justify-center gap-2 mb-1">
              <Award className="h-5 w-5 sm:h-6 sm:w-6 text-emerald-700 shrink-0" />
              <h2 className="text-lg sm:text-2xl font-black tracking-tight uppercase break-words">{schoolName}</h2>
            </div>
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest text-slate-500 break-words">
              School Leaving &amp; Character Certificate
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 text-xs min-w-0">
            <div className="min-w-0">
              <span className="text-slate-500 font-semibold">Certificate Serial No.:</span>
              <p className="font-bold font-mono text-sm break-all">{certificateSerial}</p>
            </div>
            <div className="min-w-0 sm:text-center">
              <span className="text-slate-500 font-semibold">Registration / School ID:</span>
              <p className="font-bold font-mono text-sm break-all">{student.regNo || student.schoolId}</p>
            </div>
            <div className="text-left sm:text-right min-w-0">
              <span className="text-slate-500 font-semibold">Date of Issue:</span>
              <p className="font-bold text-sm">{new Date().toLocaleDateString()}</p>
            </div>
          </div>

          <div className="text-xs sm:text-sm leading-relaxed space-y-2 border-y border-slate-200 py-4 sm:py-5 break-words">
            <p>
              This is to certify that <strong className="uppercase">{student.name}</strong>, Son/Daughter of{' '}
              <strong className="uppercase">{student.fatherName || 'Guardian on Record'}</strong>, bearing B-Form / ID{' '}
              <strong className="font-mono break-all">{student.bFormNumber || 'N/A'}</strong>, remained a bonafide student of this
              institution in Class <strong>{classNameLabel}</strong>.
            </p>
            <p>
              Admission Date: <strong>{new Date(student.admissionDate || student.createdAt).toLocaleDateString()}</strong>{' '}
              &bull; Exit Classification: <strong>{exitReason}</strong> &bull; Dues Status:{' '}
              <strong>{pendingBalance > 0 ? `Rs. ${pendingBalance.toLocaleString()} Pending` : 'Cleared (Zero Dues)'}</strong>.
            </p>
            <p>During their stay at {schoolName}, their conduct and character were found satisfactory.</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-6 pt-6 sm:pt-8 text-center text-[10px] font-bold uppercase text-slate-600">
            <div className="border-t border-slate-400 pt-2">Prepared By ({printActor.roleLabel})</div>
            <div className="border-t border-slate-400 pt-2">Accounts Clearance</div>
            <div className="border-t border-slate-400 pt-2">Principal Signature &amp; Stamp</div>
          </div>

          <div className="pt-3 mt-4 border-t border-dashed border-slate-300 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600">
            <span>
              <strong>Printed By:</strong> {printActor.label}
            </span>
            <span className="font-mono text-slate-500">Printed: {printedTimestamp}</span>
          </div>
        </div>
      </div>
    </AppModal>
  );
}
