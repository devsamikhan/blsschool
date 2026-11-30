import { useState, useMemo } from 'react';
import { FeeRecord, User } from '@/types';
import { Button } from './ui/button';
import { Printer, Receipt } from 'lucide-react';
import { convertNumberToWords } from '@/lib/financeEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import { cn } from '@/lib/utils';
import { AppModal } from './common/AppModal';
import { toast } from 'sonner';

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
  const [printMode, setPrintMode] = useState<'challan3' | 'thermal'>('challan3');

  const resolvedStudent = useMemo(() => {
    if (!fee) return student || null;
    if (student && student.id === fee.studentId) return student;
    const allUsers = reactiveStore.getCollection<User>('users');
    return allUsers.find((u) => u.id === fee.studentId) || student || null;
  }, [fee, student]);

  const concessionDisplay = Number(fee?.concessionAmount ?? 0) || 0;
  const appliedLateFine = Number(fee?.lateFine ?? 0) || 0;
  const baseDisplayFee = fee
    ? fee.baseFee !== undefined && fee.baseFee !== null
      ? Number(fee.baseFee) || 0
      : Math.max(0, (Number(fee.totalFee) || 0) + concessionDisplay - appliedLateFine)
    : 0;
  const standardLateFine = appliedLateFine > 0 ? appliedLateFine : 300;
  const printableAmount = fee ? (fee.balance > 0 ? fee.balance : fee.totalFee) : 0;
  const payableByDueDate = Math.max(0, printableAmount - appliedLateFine);
  const payableAfterDueDate = payableByDueDate + standardLateFine;
  const isAlreadyOverdue = fee
    ? fee.status === 'overdue' ||
      appliedLateFine > 0 ||
      (Boolean(fee.dueDate) && new Date(fee.dueDate) < new Date())
    : false;
  const primaryPayableAmount = fee
    ? fee.balance > 0
      ? isAlreadyOverdue
        ? printableAmount
        : payableByDueDate
      : printableAmount
    : 0;
  const amountInWords = convertNumberToWords(primaryPayableAmount);
  const regNoLabel = resolvedStudent?.regNo || resolvedStudent?.schoolId || 'N/A';
  const fatherLabel = resolvedStudent?.fatherName || 'Guardian';
  const paymentsList = Array.isArray(fee?.payments) ? fee.payments : [];

  const handlePrint = () => {
    if (!fee) return;
    const printContent = document.getElementById('fee-voucher-print-area');
    if (!printContent) return;

    let printWindow: Window | null = null;
    try {
      printWindow = window.open('', '_blank');
    } catch {
      printWindow = null;
    }

    if (!printWindow || !printWindow.document) {
      toast.error(
        'Print popup could not be opened on this device/WebView. Please allow popups or open on desktop/browser to print or save as PDF.',
        { duration: 6000 }
      );
      return;
    }

    const safeTitle = escapeHtml(fee.studentName || 'Student');
    const baseHref = typeof window !== 'undefined' ? escapeHtml(window.location.origin) : '';

    try {
      printWindow.document.open();
      printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          ${baseHref ? `<base href="${baseHref}/" />` : ''}
          <title>Fee Voucher - ${safeTitle}</title>
          <style>
            @page {
              size: ${printMode === 'thermal' ? '80mm auto' : 'A4 portrait'};
              margin: ${printMode === 'thermal' ? '3mm' : '6mm'};
            }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: ${printMode === 'thermal' ? '6px' : '10px'};
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
              color: #0f172a;
              background: #ffffff;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            @media print {
              .no-print { display: none !important; }
              body { margin: 0; padding: 0; }
              .voucher-part {
                padding: 10px 14px !important;
                margin-bottom: 8px !important;
                border-radius: 8px !important;
              }
              .voucher-part:last-child {
                margin-bottom: 0 !important;
              }
              .voucher-part .mb-4 { margin-bottom: 6px !important; }
              .voucher-part .py-3 { padding-top: 5px !important; padding-bottom: 5px !important; }
              .voucher-part .mt-4 { margin-top: 8px !important; }
              .voucher-part .w-12 { width: 36px !important; height: 36px !important; }
              .voucher-part .text-xl { font-size: 16px !important; }
              .voucher-part .text-lg { font-size: 14px !important; }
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
            .grid { display: grid; }
            .grid-cols-1 { grid-template-columns: repeat(1, minmax(0, 1fr)); }
            .grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            @media (min-width: 640px), print {
              .sm\\:grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
              .sm\\:text-right { text-align: right; }
              .sm\\:p-5 { padding: 16px; }
              .sm\\:gap-6 { gap: 24px; }
              .sm\\:text-base { font-size: 16px; }
            }
            .relative { position: relative; }
            .gap-0 { gap: 0; }
            .gap-2 { gap: 8px; }
            .gap-3 { gap: 12px; }
            .gap-4 { gap: 16px; }
            .gap-6 { gap: 24px; }
            .w-12 { width: 48px; }
            .h-12 { height: 48px; }
            .w-full { width: 100%; }
            .h-full { height: 100%; }
            .h-px { height: 1px; }
            .max-w-xs { max-width: 20rem; }
            .mx-auto { margin-left: auto; margin-right: auto; }
            .p-2 { padding: 8px; }
            .p-2\\.5 { padding: 10px; }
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
            .mt-0\\.5 { margin-top: 2px; }
            .mt-1 { margin-top: 4px; }
            .mt-2 { margin-top: 8px; }
            .mt-4 { margin-top: 16px; }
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
            .tracking-tighter { letter-spacing: -0.04em; }
            .tracking-wider { letter-spacing: 0.05em; }
            .tracking-widest { letter-spacing: 0.1em; }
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
          <script>setTimeout(function () { window.print(); window.close(); }, 350);</script>
        </body>
      </html>
    `);
      printWindow.document.close();
    } catch {
      toast.error(
        'Unable to render print preview in this WebView/browser. Please try from a desktop browser to print or save as PDF.',
        { duration: 6000 }
      );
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
    <div className="voucher-part p-3.5 sm:p-5 bg-white rounded-xl border-2 border-dashed border-slate-200 mb-4 last:mb-0 relative text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100">
        <span className="inline-flex items-center bg-slate-900 text-white px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest">
          {title}
        </span>
        <div className="text-left sm:text-right">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mr-1.5 sm:mr-0 sm:block sm:mb-1">
            Voucher No
          </span>
          <span className="text-sm sm:text-base font-black text-slate-900 font-mono">
            {fee.voucherNo || `#${fee.id.substring(0, 8).toUpperCase()}`}
          </span>
        </div>
      </div>

      <div className="flex justify-between items-start gap-3 mb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-12 h-12 bg-slate-900 rounded-xl flex items-center justify-center p-2 shrink-0">
            <img src="/assets/logo.png" className="w-full h-full object-contain brightness-0 invert" alt="Logo" />
          </div>
          <div className="min-w-0">
            <h4 className="text-base sm:text-xl font-black text-slate-900 tracking-tighter leading-none">BLS School System</h4>
            <p className="text-[9px] text-slate-500 font-bold uppercase tracking-[0.2em] mt-1">
              Official 3-Part Institutional Challan
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-6 mb-4 border-y border-slate-100 py-3">
        <div>
          <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Student &amp; Guardian</p>
          <p className="text-sm font-black text-slate-900 uppercase">{fee.studentName}</p>
          <p className="text-[10px] font-bold text-slate-600 mt-0.5">
            RegNo: <span className="font-mono">{regNoLabel}</span> | S/D/O: {fatherLabel}
          </p>
          <p className="text-[10px] font-bold text-slate-500 uppercase mt-0.5">
            Class: {fee.className} | Cycle: {fee.month} {fee.year}
          </p>
        </div>
        <div className="text-left sm:text-right">
          <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Due Date &amp; Cutoff</p>
          <p className="text-sm font-black text-rose-600 uppercase italic">
            {fee.dueDate ? new Date(fee.dueDate).toLocaleDateString() : '08th of Month'}
          </p>
          <p className="text-[10px] font-bold uppercase text-slate-500 mt-0.5">Status: {fee.status}</p>
          {fee.status !== 'paid' && (
            <p className="text-[9px] font-bold text-slate-500 mt-1">
              After Due Date (+Rs {standardLateFine}): Rs {payableAfterDueDate.toLocaleString()}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1.5 mb-4">
        <div className="flex justify-between text-xs font-bold text-slate-600 uppercase">
          <span>Gross {fee.feeType} Fee</span>
          <span>Rs {baseDisplayFee.toLocaleString()}</span>
        </div>
        {concessionDisplay > 0 ? (
          <div className="flex justify-between text-xs font-bold text-emerald-600 uppercase">
            <span>Concession ({fee.concessionType || 'Policy'})</span>
            <span>- Rs {concessionDisplay.toLocaleString()}</span>
          </div>
        ) : null}
        {appliedLateFine > 0 ? (
          <div className="flex justify-between text-xs font-bold text-rose-600 uppercase">
            <span>Applied Late Fee Fine</span>
            <span>+ Rs {appliedLateFine.toLocaleString()}</span>
          </div>
        ) : null}
        <div className="flex justify-between text-xs font-bold text-emerald-700 uppercase">
          <span>Paid Till Date</span>
          <span>Rs {(fee.paid || 0).toLocaleString()}</span>
        </div>
        <div className="h-px bg-slate-200 mt-2" />
        <div className="flex justify-between text-lg font-black text-slate-950 pt-1 uppercase">
          <span>
            {fee.balance > 0
              ? isAlreadyOverdue
                ? 'Payable Now (Overdue)'
                : 'Payable By Due Date'
              : 'Total Settled'}
          </span>
          <span>Rs {primaryPayableAmount.toLocaleString()}</span>
        </div>
        {fee.balance > 0 && appliedLateFine === 0 && (
          <div className="flex justify-between text-xs font-bold text-rose-600 uppercase">
            <span>Payable After Due Date (Incl. Rs {standardLateFine} Fine)</span>
            <span>Rs {payableAfterDueDate.toLocaleString()}</span>
          </div>
        )}
        <p className="text-[10px] font-semibold text-slate-500 italic pt-1">
          In Words: {amountInWords}
        </p>
      </div>

      {paymentsList.length > 0 && (
        <div className="mb-4 p-2.5 rounded-lg bg-slate-50 border border-slate-200">
          <p className="text-[9px] font-black text-slate-500 uppercase tracking-wider mb-1">
            Payment Receipt History ({paymentsList.length})
          </p>
          <div className="space-y-1">
            {paymentsList.map((p, idx) => (
              <div key={p.id || idx} className="flex justify-between text-[10px] font-mono text-slate-700">
                <span>
                  {p.receiptNo || 'REC'} &bull; {new Date(p.date).toLocaleDateString()} &bull; {p.method.toUpperCase()}
                </span>
                <span className="font-bold">Rs {Number(p.amount).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 opacity-60">
        <div className="border-t border-slate-300 mt-4 pt-2 text-center">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest">Accounts Signature</p>
        </div>
        <div className="border-t border-slate-300 mt-4 pt-2 text-center">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest">Bank / Cashier Stamp</p>
        </div>
      </div>
    </div>
  );

  const latestPaymentMode = paymentsList[paymentsList.length - 1]?.method || fee.paymentMode || 'cash';

  const ThermalSlip = () => (
    <div className="thermal-slip p-5 bg-white text-slate-950 border border-slate-300 rounded-xl max-w-xs mx-auto font-mono text-xs space-y-3">
      <div className="text-center border-b border-dashed border-slate-400 pb-3">
        <h4 className="font-bold text-sm uppercase">BLS School System</h4>
        <p className="text-[10px]">80mm Thermal Payment Receipt</p>
        <p className="text-[10px] mt-1">
          Voucher: {fee.voucherNo || `#${fee.id.substring(0, 8).toUpperCase()}`}
        </p>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between">
          <span>Student:</span>
          <span className="font-bold">{fee.studentName}</span>
        </div>
        <div className="flex justify-between">
          <span>RegNo:</span>
          <span>{regNoLabel}</span>
        </div>
        <div className="flex justify-between">
          <span>Father:</span>
          <span>{fatherLabel}</span>
        </div>
        <div className="flex justify-between">
          <span>Class:</span>
          <span>{fee.className}</span>
        </div>
        <div className="flex justify-between">
          <span>Cycle:</span>
          <span>{fee.month} {fee.year}</span>
        </div>
        <div className="flex justify-between">
          <span>Mode:</span>
          <span className="uppercase">{latestPaymentMode}</span>
        </div>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between">
          <span>Gross Fee:</span>
          <span>Rs {baseDisplayFee.toLocaleString()}</span>
        </div>
        {concessionDisplay > 0 && (
          <div className="flex justify-between">
            <span>Concession:</span>
            <span>- Rs {concessionDisplay.toLocaleString()}</span>
          </div>
        )}
        {appliedLateFine > 0 && (
          <div className="flex justify-between">
            <span>Late Fine (Incl.):</span>
            <span>+ Rs {appliedLateFine.toLocaleString()}</span>
          </div>
        )}
        <div className="flex justify-between font-bold border-t border-dashed border-slate-300 pt-1">
          <span>Net Total Fee:</span>
          <span>Rs {fee.totalFee.toLocaleString()}</span>
        </div>
        <div className="flex justify-between font-bold">
          <span>Paid Till Date:</span>
          <span>Rs {(fee.paid || 0).toLocaleString()}</span>
        </div>
        <div className="flex justify-between font-bold">
          <span>Balance Due:</span>
          <span>Rs {fee.balance.toLocaleString()}</span>
        </div>
      </div>
      {paymentsList.length > 0 && (
        <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 text-[10px]">
          <p className="font-bold uppercase">Installments:</p>
          {paymentsList.map((p, idx) => (
            <div key={p.id || idx} className="flex justify-between">
              <span>{p.receiptNo || new Date(p.date).toLocaleDateString()}</span>
              <span>Rs {Number(p.amount).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <div className="text-[10px] text-center space-y-1">
        <p className="italic">{amountInWords}</p>
        <p className="pt-2">Printed: {new Date().toLocaleString()}</p>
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
      <div className="space-y-4">
        {/* Format Switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Student: <strong className="text-slate-900 dark:text-white">{fee.studentName}</strong> &bull; {fee.month} {fee.year}
          </span>
          <div className="inline-flex w-full sm:w-auto bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setPrintMode('challan3')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] h-10 px-3.5 rounded-lg text-xs font-semibold transition-all',
                printMode === 'challan3'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              3-Part Challan
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('thermal')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] h-10 px-3.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                printMode === 'thermal'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Receipt className="h-3.5 w-3.5" /> 80mm Thermal
            </button>
          </div>
        </div>

        {/* Print Preview Tray */}
        <div className="bg-slate-100 dark:bg-slate-950/60 p-2.5 sm:p-4 rounded-2xl border border-slate-200 dark:border-slate-800 max-h-[65dvh] overflow-y-auto scroll-touch custom-scrollbar">
          <div id="fee-voucher-print-area" className="flex flex-col gap-0">
            {printMode === 'challan3' ? (
              <>
                <VoucherPart title="Bank Copy" />
                <VoucherPart title="School Copy" />
                <VoucherPart title="Student / Parent Copy" />
              </>
            ) : (
              <ThermalSlip />
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 sm:gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 no-print">
          <Button
            onClick={handlePrint}
            className="w-full sm:flex-1 sm:min-w-[200px] min-h-[44px] h-11 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider shadow-sm"
          >
            <Printer className="mr-2 h-4 w-4" />
            Print {printMode === 'challan3' ? '3-Part Official Challan' : '80mm Thermal Slip'}
          </Button>
          <Button
            variant="outline"
            onClick={onClose}
            className="w-full sm:w-auto px-6 min-h-[44px] h-11 rounded-xl font-semibold text-xs border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
          >
            Close
          </Button>
        </div>
      </div>
    </AppModal>
  );
}
