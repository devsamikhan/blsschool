import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, MessageCircle, Printer, X } from 'lucide-react';
import { toast } from 'sonner';
import { AppModal } from '@/components/common/AppModal';
import {
  TeacherPaySlipBreakdown,
  formatMoneyExact,
  formatPayrollMonthLabel,
} from '@/lib/accounting/teacherPayrollEngine';
import { convertNumberToWords } from '@/lib/financeEngine';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  getTenantInitials,
} from '@/lib/pdf/idCardSpec';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { formatRoleLabel, resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';
import {
  TeacherPaySlipPrintMeta,
  buildTeacherPaySlipHtml,
  buildTeacherPaySlipWhatsAppMessage,
} from '@/lib/pdf/teacherPaySlipPrinter';
import { formatPkPhone } from '@/lib/phoneUtils';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { cn } from '@/lib/utils';

export interface TeacherPaySlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  slip: TeacherPaySlipBreakdown | null;
  schoolName?: string;
  schoolLogoUrl?: string;
  printedByName?: string;
  printedByRole?: string;
}

function getStatusBadgeClasses(status: TeacherPaySlipBreakdown['status']): string {
  switch (status) {
    case 'paid':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
    case 'posted':
      return 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800';
    case 'draft':
    default:
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800';
  }
}

export function TeacherPaySlipModal({
  isOpen,
  onClose,
  slip,
  schoolName,
  schoolLogoUrl,
  printedByName,
  printedByRole,
}: TeacherPaySlipModalProps) {
  const [logoError, setLogoError] = useState(false);

  const resolvedSchoolName = (schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const resolvedSubtitle = 'Quality Education · Character · Excellence';
  const resolvedLogoSrc = (schoolLogoUrl || '').trim() || BUNDLED_DEFAULT_LOGO_PATH;
  const schoolInitials = useMemo(() => getTenantInitials(resolvedSchoolName) || 'BLS', [resolvedSchoolName]);

  useEffect(() => {
    setLogoError(false);
  }, [resolvedLogoSrc]);

  const actor = useMemo(() => resolveCurrentPrintActor(), [isOpen]);
  const displayIssueDate = useMemo(
    () =>
      new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
    [isOpen]
  );
  const displayTimestamp = useMemo(() => new Date().toLocaleString('en-GB'), [isOpen]);

  if (!isOpen || !slip) return null;

  const monthLabel = formatPayrollMonthLabel(slip.month) || slip.month;
  const formattedPhone = formatPkPhone(slip.phone) || slip.phone || '—';
  const employeeCode =
    slip.schoolId && slip.regNo && slip.schoolId !== slip.regNo && slip.regNo !== 'N/A'
      ? `${slip.schoolId} / ${slip.regNo}`
      : slip.schoolId || slip.regNo || 'N/A';
  const amountInWords = convertNumberToWords(Math.round(slip.netBalance));
  const paymentMethodLabel =
    slip.paymentMethod === 'bank'
      ? 'Bank Transfer'
      : slip.paymentMethod === 'cash'
        ? 'Cash'
        : '';
  const resolvedPrintedByName = (printedByName || '').trim() || actor.name;
  const resolvedPrintedByRole = formatRoleLabel(printedByRole || actor.role);
  const preparedByDisplay = resolvedPrintedByName;

  const printMeta: TeacherPaySlipPrintMeta = {
    schoolName: resolvedSchoolName,
    schoolSubtitle: resolvedSubtitle,
    schoolLogoUrl: resolvedLogoSrc,
    issueDate: displayIssueDate,
    printedAt: displayTimestamp,
    printedByName: resolvedPrintedByName,
    printedByRole: resolvedPrintedByRole,
    preparedByName: preparedByDisplay,
  };

  const handlePrint = () => {
    const html = buildTeacherPaySlipHtml(slip, printMeta);
    const slug = `${slip.slipNo || slip.teacherName}_${slip.month}`.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const result = printHtmlContentSafely(html, {
      title: `Teacher Pay Slip - ${slip.teacherName} - ${monthLabel}`,
      downloadFallbackFilename: `teacher_pay_slip_${slug}.html`,
    });
    if (result.ok) {
      if (result.method === 'download') {
        toast.info('Printable pay slip downloaded. Open it to print on A4 paper.');
      }
    } else {
      toast.error('Could not launch print dialog. Please try again.');
    }
  };

  const handleWhatsAppShare = () => {
    const message = buildTeacherPaySlipWhatsAppMessage(slip, resolvedSchoolName);
    void openWhatsApp({
      phone: slip.phone,
      message,
      recipientName: slip.teacherName,
    });
  };

  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2 w-full">
      <button
        type="button"
        onClick={handlePrint}
        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] rounded-xl text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-colors cursor-pointer flex-1 sm:flex-none"
      >
        <Printer className="h-4 w-4 shrink-0" />
        <span>Print A4 Pay Slip</span>
      </button>
      <button
        type="button"
        onClick={handleWhatsAppShare}
        title={getWhatsAppActionLabel('Share via')}
        className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] rounded-xl text-sm font-bold bg-[#128C7E] hover:bg-[#0E7266] text-white shadow-sm transition-colors cursor-pointer flex-1 sm:flex-none"
      >
        <MessageCircle className="h-4 w-4 shrink-0" />
        <span>Share on WhatsApp</span>
      </button>
      <button
        type="button"
        onClick={onClose}
        className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[42px] rounded-xl text-sm font-semibold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer w-full sm:w-auto"
      >
        <X className="h-4 w-4 shrink-0" />
        <span>Close</span>
      </button>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title={`Teacher Pay Slip · ${monthLabel}`}
      subtitle={`${slip.teacherName} · ${slip.slipNo}`}
      maxWidth="3xl"
      footer={footer}
    >
      {/* Official A4 Slip Preview Card */}
      <div className="w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        {/* Top Accent Bar */}
        <div className="h-1.5 bg-gradient-to-r from-slate-900 via-emerald-700 to-emerald-500" />

        <div className="p-3.5 sm:p-5 space-y-4 min-w-0">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-3.5 border-b border-slate-200 dark:border-slate-700">
            <div className="flex items-start gap-3 min-w-0">
              <div className="h-12 w-12 sm:h-14 sm:w-14 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-900 text-white flex items-center justify-center font-extrabold text-base shrink-0 overflow-hidden">
                {!logoError ? (
                  <img
                    src={resolvedLogoSrc}
                    alt={schoolInitials}
                    onError={() => setLogoError(true)}
                    className="h-full w-full object-contain bg-white p-1"
                  />
                ) : (
                  <span>{schoolInitials}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white leading-tight break-words">
                  {resolvedSchoolName}
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                  {resolvedSubtitle}
                </p>
                <span className="inline-block mt-1.5 px-2 py-0.5 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[10px] font-bold tracking-wider uppercase">
                  Official Teacher Pay Slip
                </span>
              </div>
            </div>

            <div className="flex sm:flex-col items-start sm:items-end justify-between gap-1.5 sm:gap-1 shrink-0 bg-slate-50 dark:bg-slate-800/70 sm:bg-transparent sm:dark:bg-transparent p-2.5 sm:p-0 rounded-lg sm:rounded-none">
              <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-400">
                {monthLabel}
              </div>
              <span
                className={cn(
                  'inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wider uppercase border',
                  getStatusBadgeClasses(slip.status)
                )}
              >
                {slip.status.toUpperCase()}
              </span>
              <div className="w-full sm:w-auto flex flex-col sm:items-end text-[11px] text-slate-500 dark:text-slate-400 gap-0.5">
                <div>
                  Slip #:{' '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 break-all">
                    {slip.slipNo}
                  </span>
                </div>
                <div>
                  Issue Date:{' '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {displayIssueDate}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Teacher Info Bar */}
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Teacher Information
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60">
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Name
                </div>
                <div className="text-xs font-bold text-slate-900 dark:text-white break-words">
                  {slip.teacherName}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Employee ID
                </div>
                <div className="text-xs font-bold font-mono text-slate-900 dark:text-white break-all">
                  {employeeCode}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Designation
                </div>
                <div className="text-xs font-bold text-slate-900 dark:text-white break-words">
                  {slip.designation || 'Teacher'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Contact
                </div>
                <div className="text-xs font-bold font-mono text-slate-900 dark:text-white break-all">
                  {formattedPhone}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  CNIC
                </div>
                <div className="text-xs font-bold font-mono text-slate-900 dark:text-white break-all">
                  {slip.cnic || '—'}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Qualification
                </div>
                <div className="text-xs font-bold text-slate-900 dark:text-white break-words">
                  {slip.qualification || '—'}
                </div>
              </div>
            </div>
          </div>

          {/* Attendance & Leave Policy Strip */}
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Attendance &amp; Leave Policy
            </div>
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 overflow-hidden">
              <div className="grid grid-cols-4 sm:grid-cols-7 divide-x divide-y sm:divide-y-0 divide-emerald-200/80 dark:divide-emerald-900/60">
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {slip.presentDays}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Present
                  </div>
                </div>
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                    {slip.lateDays}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Late
                  </div>
                </div>
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                    {slip.leaveDays}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Leaves
                  </div>
                </div>
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-rose-700 dark:text-rose-400">
                    {slip.absentDays}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Absent
                  </div>
                </div>
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                    {slip.totalLeaves}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Total Leaves
                  </div>
                </div>
                <div className="p-2 text-center">
                  <div className="text-sm font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                    {slip.freeLeaves} / mo
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Free Leave
                  </div>
                </div>
                <div className="p-2 text-center col-span-2 sm:col-span-1">
                  <div
                    className={cn(
                      'text-sm font-extrabold tabular-nums',
                      slip.chargeableLeaves > 0
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    )}
                  >
                    {slip.chargeableLeaves}
                  </div>
                  <div className="text-[9px] font-bold uppercase text-slate-600 dark:text-slate-400">
                    Deducted Days
                  </div>
                </div>
              </div>
              <div className="px-3 py-1.5 border-t border-emerald-200/80 dark:border-emerald-900/60 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-emerald-900 dark:text-emerald-200">
                <span className="break-words">
                  <strong className="font-bold">Rule:</strong> {slip.leaveRuleDescription}
                </span>
                <span className="tabular-nums font-medium">
                  <strong>Per day:</strong> {formatMoneyExact(slip.perDayRate)} (Pay ÷ {slip.divisorDays})
                </span>
              </div>
            </div>
          </div>

          {/* Main Hisab Kitab Table */}
          <div className="rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-slate-900 dark:bg-slate-950 text-white text-[10px] sm:text-[11px] font-extrabold uppercase tracking-wider">
                  <th className="py-2.5 px-3">Particulars (Earnings &amp; Deductions)</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">
                    Amount / Balance (PKR)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700/80 text-xs sm:text-[13px]">
                {/* Gross Pay */}
                <tr className="bg-white dark:bg-slate-900">
                  <td className="py-2.5 px-3 align-top">
                    <div className="font-bold text-slate-900 dark:text-white">Gross Pay</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Monthly Basic Salary
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold tabular-nums text-slate-900 dark:text-white whitespace-nowrap align-top">
                    {formatMoneyExact(slip.grossPay)}
                  </td>
                </tr>

                {/* Best Teacher Allowance */}
                <tr className="bg-white dark:bg-slate-900">
                  <td className="py-2.5 px-3 align-top">
                    <div className="font-bold text-slate-900 dark:text-white">
                      Allowance (Best Teacher)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Monthly performance / appreciation allowance
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap align-top">
                    + {formatMoneyExact(slip.bestTeacherAllowance)}
                  </td>
                </tr>

                {/* Other Allowance (conditional) */}
                {slip.otherAllowance > 0 && (
                  <tr className="bg-white dark:bg-slate-900">
                    <td className="py-2.5 px-3 align-top">
                      <div className="font-bold text-slate-900 dark:text-white">
                        Other Allowance
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Additional monthly allowance
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap align-top">
                      + {formatMoneyExact(slip.otherAllowance)}
                    </td>
                  </tr>
                )}

                {/* Earnings Subtotal */}
                <tr className="bg-slate-100 dark:bg-slate-800/80 border-t border-slate-300 dark:border-slate-600">
                  <td className="py-2 px-3 font-extrabold text-slate-900 dark:text-white">
                    Earnings Subtotal (Total Earnings)
                  </td>
                  <td className="py-2 px-3 text-right font-extrabold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                    {formatMoneyExact(slip.totalEarnings)}
                  </td>
                </tr>

                {/* Deduction Section Header */}
                <tr className="bg-rose-50 dark:bg-rose-950/40">
                  <td
                    colSpan={2}
                    className="py-1.5 px-3 text-[11px] font-extrabold uppercase tracking-wider text-rose-800 dark:text-rose-300"
                  >
                    Deduction
                  </td>
                </tr>

                {/* Leaves Deduct */}
                <tr className="bg-white dark:bg-slate-900">
                  <td className="py-2.5 pl-6 sm:pl-8 pr-3 align-top">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Leaves Deduct
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                      {slip.leaveRuleDescription} · Per day: {formatMoneyExact(slip.perDayRate)}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap align-top">
                    − {formatMoneyExact(slip.leaveDeduction)}
                  </td>
                </tr>

                {/* Insurance Deduct */}
                <tr className="bg-white dark:bg-slate-900">
                  <td className="py-2.5 pl-6 sm:pl-8 pr-3 align-top">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Insurance Deduct
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Monthly staff insurance / contribution
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap align-top">
                    − {formatMoneyExact(slip.insuranceDeduction)}
                  </td>
                </tr>

                {/* Advance Recovery (conditional) */}
                {slip.advanceRecovery > 0 && (
                  <tr className="bg-white dark:bg-slate-900">
                    <td className="py-2.5 pl-6 sm:pl-8 pr-3 align-top">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">
                        Advance Recovery
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Monthly salary advance adjustment
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap align-top">
                      − {formatMoneyExact(slip.advanceRecovery)}
                    </td>
                  </tr>
                )}

                {/* Other Deduction (conditional) */}
                {slip.otherDeduction > 0 && (
                  <tr className="bg-white dark:bg-slate-900">
                    <td className="py-2.5 pl-6 sm:pl-8 pr-3 align-top">
                      <div className="font-semibold text-slate-800 dark:text-slate-100">
                        Other Deduction
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Manual adjustment / recovery
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap align-top">
                      − {formatMoneyExact(slip.otherDeduction)}
                    </td>
                  </tr>
                )}

                {/* Total Deductions */}
                <tr className="bg-rose-50/80 dark:bg-rose-950/30 border-t border-rose-200 dark:border-rose-900/60">
                  <td className="py-2 px-3 font-extrabold text-rose-800 dark:text-rose-300">
                    Total Deductions
                  </td>
                  <td className="py-2 px-3 text-right font-extrabold tabular-nums text-rose-800 dark:text-rose-300 whitespace-nowrap">
                    − {formatMoneyExact(slip.totalDeductions)}
                  </td>
                </tr>

                {/* Final Hisab Kitab & Net Balance Payable */}
                <tr className="bg-gradient-to-r from-slate-900 to-emerald-900 text-white">
                  <td className="py-3 px-3 align-middle">
                    <div className="text-xs sm:text-sm font-extrabold uppercase tracking-wide">
                      Final Hisab Kitab &amp; Net Balance Payable
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-emerald-200 mt-0.5 tabular-nums">
                      Total Earnings ({formatMoneyExact(slip.totalEarnings)}) − Total Deductions (
                      {formatMoneyExact(slip.totalDeductions)})
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right text-base sm:text-xl font-black tabular-nums whitespace-nowrap align-middle">
                    {formatMoneyExact(slip.netBalance)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Excess Deduction Warning */}
          {slip.excessDeduction > 0 && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p className="leading-snug">
                <strong>Notice:</strong> Total deductions exceed total earnings by{' '}
                <strong className="tabular-nums">{formatMoneyExact(slip.excessDeduction)}</strong>.
                Net balance payable is floored at <strong>Rs 0</strong>. Please reconcile the excess
                balance separately.
              </p>
            </div>
          )}

          {/* Amount in Words & Payment Method */}
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Amount in Words
              </div>
              <div className="text-xs font-bold italic text-slate-900 dark:text-slate-100 mt-0.5 break-words">
                {amountInWords}
              </div>
            </div>
            {paymentMethodLabel && (
              <div className="shrink-0 sm:text-right">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Payment Method
                </div>
                <span className="inline-block mt-1 px-2.5 py-0.5 rounded-md bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-slate-100 text-[11px] font-bold">
                  {paymentMethodLabel}
                </span>
              </div>
            )}
          </div>

          {/* Signature Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-5 pt-4 text-center">
            <div>
              <div className="h-6 sm:h-7 flex items-end justify-center text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                {preparedByDisplay}
              </div>
              <div className="border-t border-slate-400 dark:border-slate-500 pt-1 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Prepared / Issued By
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Payroll Desk</div>
            </div>
            <div>
              <div className="h-6 sm:h-7" />
              <div className="border-t border-slate-400 dark:border-slate-500 pt-1 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Received By (Teacher)
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {slip.teacherName}
              </div>
            </div>
            <div>
              <div className="h-6 sm:h-7" />
              <div className="border-t border-slate-400 dark:border-slate-500 pt-1 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Principal / Accountant Approval
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                Authorized Sign &amp; Stamp
              </div>
            </div>
          </div>
        </div>

        {/* Print Footer */}
        <div className="px-3.5 sm:px-5 py-2 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
          <span className="break-words">
            Printed By:{' '}
            <strong className="text-slate-700 dark:text-slate-200">
              {resolvedPrintedByName} ({resolvedPrintedByRole})
            </strong>{' '}
            · {displayTimestamp}
          </span>
          <span className="font-mono break-all">Ref: {slip.slipNo}</span>
        </div>
      </div>
    </AppModal>
  );
}

export default TeacherPaySlipModal;
