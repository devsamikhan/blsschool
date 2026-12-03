import { User } from '@/types';
import { Button } from '@/components/ui/button';
import { AppModal } from '@/components/common/AppModal';
import { Printer, Award, CheckCircle2, AlertTriangle } from 'lucide-react';
import { convertNumberToWords } from '@/lib/financeEngine';
import { toast } from 'sonner';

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

export function SchoolLeavingCertificateModal({
  isOpen,
  onClose,
  student,
  classNameLabel,
  pendingBalance,
  exitReason,
}: SchoolLeavingCertificateModalProps) {
  if (!student) return null;

  const handlePrint = () => {
    const el = document.getElementById('slc-print-area');
    if (!el) return;

    let win: Window | null = null;
    try {
      win = window.open('', '_blank');
    } catch {
      win = null;
    }

    if (!win || !win.document) {
      toast.error(
        'Print popup could not be opened on this device/WebView. Please allow popups or open on desktop/browser to print or save as PDF.',
        { duration: 6000 }
      );
      return;
    }

    const safeTitle = escapeHtml(student.name || 'Student');

    try {
      win.document.open();
      win.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>School Leaving Certificate - ${safeTitle}</title>
          <script src="https://cdn.tailwindcss.com"></script>
          <style>
            @media print { body { margin: 0; padding: 24px; } }
          </style>
        </head>
        <body>${el.innerHTML}<script>setTimeout(function () { window.print(); window.close(); }, 450);</script></body>
      </html>
    `);
      win.document.close();
    } catch {
      toast.error(
        'Unable to render print preview in this WebView/browser. Please try from a desktop browser to print or save as PDF.',
        { duration: 6000 }
      );
    }
  };

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Exit Settlement & School Leaving Certificate (SLC)"
      subtitle="Official student clearance & leaving certificate"
      maxWidth="lg"
    >
      <div className="space-y-4 min-w-0">
        {pendingBalance > 0 ? (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start sm:items-center gap-3 text-xs text-rose-700 dark:text-rose-300 font-semibold min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
            <span className="min-w-0 break-words">
              Outstanding dues of Rs. {pendingBalance.toLocaleString()} ({convertNumberToWords(pendingBalance)}) must be settled before issuing final clearance.
            </span>
          </div>
        ) : (
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-start sm:items-center gap-3 text-xs text-emerald-700 dark:text-emerald-300 font-semibold min-w-0">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
            <span className="min-w-0 break-words">
              All institutional fee accounts are 100% cleared (Zero Dues). Ready for SLC issuance.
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
              <h2 className="text-lg sm:text-2xl font-black tracking-tight uppercase break-words">BLS School System</h2>
            </div>
            <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest text-slate-500 break-words">
              School Leaving &amp; Character Certificate
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-xs min-w-0">
            <div className="min-w-0">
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
            <p>During their stay at BLS School System, their conduct and character were found satisfactory.</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-6 pt-6 sm:pt-8 text-center text-[10px] font-bold uppercase text-slate-600">
            <div className="border-t border-slate-400 pt-2">Prepared By (Admin)</div>
            <div className="border-t border-slate-400 pt-2">Accounts Clearance</div>
            <div className="border-t border-slate-400 pt-2">Principal Signature &amp; Stamp</div>
          </div>
        </div>

        <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2">
          <Button variant="outline" onClick={onClose} className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl">
            Close
          </Button>
          <Button onClick={handlePrint} className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl bg-slate-900 text-white hover:bg-slate-800 whitespace-normal text-center leading-tight">
            <Printer className="h-4 w-4 shrink-0" /> Print Official SLC
          </Button>
        </div>
      </div>
    </AppModal>
  );
}
