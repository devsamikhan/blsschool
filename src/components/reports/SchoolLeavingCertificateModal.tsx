import { User } from '@/types';
import { Button } from '@/components/ui/button';
import { AppModal } from '@/components/common/AppModal';
import { Printer, Award, CheckCircle2, AlertTriangle } from 'lucide-react';
import { convertNumberToWords } from '@/lib/financeEngine';

interface SchoolLeavingCertificateModalProps {
  isOpen: boolean;
  onClose: () => void;
  student: User | null;
  classNameLabel: string;
  pendingBalance: number;
  exitReason: 'Left' | 'Alumni' | 'Struck Off';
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
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.write(`
      <html>
        <head>
          <title>School Leaving Certificate - ${student.name}</title>
          <script src="https://cdn.tailwindcss.com"></script>
          <style>
            @media print { body { margin: 0; padding: 24px; } }
          </style>
        </head>
        <body>${el.innerHTML}<script>setTimeout(() => { window.print(); window.close(); }, 450);</script></body>
      </html>
    `);
    win.document.close();
  };

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Exit Settlement & School Leaving Certificate (SLC)"
      subtitle="Official student clearance & leaving certificate"
      size="lg"
    >
      <div className="space-y-4">
        {pendingBalance > 0 ? (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-center gap-3 text-xs text-rose-700 dark:text-rose-300 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Outstanding dues of Rs. {pendingBalance.toLocaleString()} ({convertNumberToWords(pendingBalance)}) must be settled before issuing final clearance.
          </div>
        ) : (
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-center gap-3 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            All institutional fee accounts are 100% cleared (Zero Dues). Ready for SLC issuance.
          </div>
        )}

        <div
          id="slc-print-area"
          className="bg-white text-slate-900 p-8 rounded-2xl border-4 border-double border-slate-800 space-y-6"
        >
          <div className="text-center border-b-2 border-slate-200 pb-4">
            <div className="flex items-center justify-center gap-2 mb-1">
              <Award className="h-6 w-6 text-emerald-700" />
              <h2 className="text-2xl font-black tracking-tight uppercase">BLS School System</h2>
            </div>
            <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
              School Leaving &amp; Character Certificate
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div>
              <span className="text-slate-500 font-semibold">Registration / School ID:</span>
              <p className="font-bold font-mono text-sm">{student.regNo || student.schoolId}</p>
            </div>
            <div className="text-right">
              <span className="text-slate-500 font-semibold">Date of Issue:</span>
              <p className="font-bold text-sm">{new Date().toLocaleDateString()}</p>
            </div>
          </div>

          <div className="text-sm leading-relaxed space-y-2 border-y border-slate-200 py-5">
            <p>
              This is to certify that <strong className="uppercase">{student.name}</strong>, Son/Daughter of{' '}
              <strong className="uppercase">{student.fatherName || 'Guardian on Record'}</strong>, bearing B-Form / ID{' '}
              <strong className="font-mono">{student.bFormNumber || 'N/A'}</strong>, remained a bonafide student of this
              institution in Class <strong>{classNameLabel}</strong>.
            </p>
            <p>
              Admission Date: <strong>{new Date(student.admissionDate || student.createdAt).toLocaleDateString()}</strong>{' '}
              &bull; Exit Classification: <strong>{exitReason}</strong> &bull; Dues Status:{' '}
              <strong>{pendingBalance > 0 ? `Rs. ${pendingBalance.toLocaleString()} Pending` : 'Cleared (Zero Dues)'}</strong>.
            </p>
            <p>During their stay at BLS School System, their conduct and character were found satisfactory.</p>
          </div>

          <div className="grid grid-cols-3 gap-6 pt-8 text-center text-[10px] font-bold uppercase text-slate-600">
            <div className="border-t border-slate-400 pt-2">Prepared By (Admin)</div>
            <div className="border-t border-slate-400 pt-2">Accounts Clearance</div>
            <div className="border-t border-slate-400 pt-2">Principal Signature &amp; Stamp</div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} className="rounded-xl">
            Close
          </Button>
          <Button onClick={handlePrint} className="rounded-xl bg-slate-900 text-white hover:bg-slate-800 flex items-center gap-2">
            <Printer className="h-4 w-4" /> Print Official SLC
          </Button>
        </div>
      </div>
    </AppModal>
  );
}
