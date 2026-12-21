import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import {
  Printer,
  FileDown,
  Users,
  Calendar,
  BookOpen,
  CheckCircle2,
  Landmark,
  MessageSquare,
  Info,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getAllClasses,
  getAllUsers,
  getAllFeeRecords,
} from '@/lib/api';
import { Class, FeeRecord, User } from '@/types';
import { EVENTS, useEventListener } from '@/lib/events';
import { computeChallanChargeBreakdown } from '@/lib/financeEngine';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  BulkChallanPrintOptions,
  BulkChallanStudentInput,
  downloadSmartBulk3PartChallanPdf,
  printBulk3PartChallanSafely,
} from '@/lib/pdf/bulkChallanPrinter';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { WhatsAppBulkBroadcast } from '@/components/admin/WhatsAppBulkBroadcast';
import { cn } from '@/lib/utils';

const BILLING_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function AdminBulkOps() {
  const { user, activeTenant } = useAuth();
  const [activeTab, setActiveTab] = useState<'challans' | 'whatsapp'>('challans');
  const [classes, setClasses] = useState<Class[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [month, setMonth] = useState(() => {
    const current = new Date().toLocaleString('en-US', { month: 'long' });
    return BILLING_MONTHS.includes(current) ? current : BILLING_MONTHS[new Date().getMonth()];
  });
  const [year, setYear] = useState(() => String(new Date().getFullYear()));
  const [dueDayInput, setDueDayInput] = useState('8');
  const [lateFineInput, setLateFineInput] = useState('300');
  const [includeAnnualCharges, setIncludeAnnualCharges] = useState(false);
  const [includeOtherCharges, setIncludeOtherCharges] = useState(false);
  const [skipAlreadyPaid, setSkipAlreadyPaid] = useState(true);

  const dueDayOfMonth = useMemo(() => {
    const parsed = parseInt(dueDayInput, 10);
    if (Number.isNaN(parsed)) return 8;
    return Math.min(28, Math.max(1, parsed));
  }, [dueDayInput]);

  const lateFine = useMemo(() => {
    const parsed = parseInt(lateFineInput, 10);
    if (Number.isNaN(parsed)) return 0;
    return Math.max(0, parsed);
  }, [lateFineInput]);

  const loadData = useCallback(async () => {
    try {
      const [allClasses, allUsers, allFees] = await Promise.all([
        getAllClasses(),
        getAllUsers(),
        getAllFeeRecords(),
      ]);
      setClasses(allClasses);
      const activeUsers = allUsers.filter((u) => !u.isArchived);
      setAllUsers(activeUsers);
      setStudents(
        activeUsers.filter((u) => u.role === 'student' && u.status === 'active')
      );
      setFees(allFees);
    } catch {
      toast.error('Failed to load classes and student fee data.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.FEE_CHANGE, loadData);

  const resolvedYear = year.trim() || String(new Date().getFullYear());
  const monthYearLabel = `${month} ${resolvedYear}`;

  const classCards = useMemo(() => {
    const monthIdx = Math.max(
      0,
      BILLING_MONTHS.findIndex((m) => m.toLowerCase() === month.trim().toLowerCase())
    );
    const parsedYear = parseInt(resolvedYear, 10) || new Date().getFullYear();
    const billingRefDate = new Date(parsedYear, monthIdx, 1);

    const studentsByClass = new Map<string, User[]>();
    for (const s of students) {
      if (!s.classId) continue;
      const list = studentsByClass.get(s.classId);
      if (list) list.push(s);
      else studentsByClass.set(s.classId, [s]);
    }

    const feesByStudent = new Map<string, FeeRecord[]>();
    for (const f of fees) {
      if (f.isDeleted || !f.studentId) continue;
      const list = feesByStudent.get(f.studentId);
      if (list) list.push(f);
      else feesByStudent.set(f.studentId, [f]);
    }

    return classes.map((cls) => {
      const classStudents = studentsByClass.get(cls.id) || [];
      let estimatedTotal = 0;
      let skippedPaidCount = 0;
      let annualSkippedCount = 0;
      let otherSkippedCount = 0;
      const challanItems: BulkChallanStudentInput[] = [];

      for (const stu of classStudents) {
        const stuFees = feesByStudent.get(stu.id) || [];
        const breakdown = computeChallanChargeBreakdown({
          student: stu,
          cls,
          studentFees: stuFees,
          referenceDate: billingRefDate,
          includeAnnualCharges,
          includeOtherCharges,
          defaultLateFine: cls.defaultLateFine ?? lateFine,
          fallbackMonthlyFee: 2500,
        });

        if (skipAlreadyPaid && breakdown.alreadyPaidForCycle) {
          skippedPaidCount += 1;
          continue;
        }

        if (breakdown.annualSkippedReason) annualSkippedCount += 1;
        if (breakdown.otherSkippedReason) otherSkippedCount += 1;

        estimatedTotal += breakdown.balanceDue;

        challanItems.push({
          student: stu,
          cls,
          studentFees: stuFees,
        });
      }

      return {
        cls,
        totalActiveCount: classStudents.length,
        studentCount: challanItems.length,
        skippedPaidCount,
        annualSkippedCount,
        otherSkippedCount,
        estimatedTotal,
        challanItems,
      };
    });
  }, [classes, students, fees, includeAnnualCharges, includeOtherCharges, skipAlreadyPaid, month, resolvedYear, lateFine]);

  const allSchoolItems = useMemo(
    () => classCards.flatMap((c) => c.challanItems),
    [classCards]
  );

  const totalEstimatedPayable = useMemo(
    () => classCards.reduce((sum, c) => sum + c.estimatedTotal, 0),
    [classCards]
  );

  const totalAnnualSkipped = useMemo(
    () => classCards.reduce((sum, c) => sum + c.annualSkippedCount, 0),
    [classCards]
  );

  const totalOtherSkipped = useMemo(
    () => classCards.reduce((sum, c) => sum + c.otherSkippedCount, 0),
    [classCards]
  );

  const customDueDayClasses = useMemo(
    () => classes.filter((c) => c.dueDayOfMonth && c.dueDayOfMonth !== dueDayOfMonth),
    [classes, dueDayOfMonth]
  );

  const buildPrintOpts = (singleCls?: Class): BulkChallanPrintOptions => {
    const schoolName =
      activeTenant?.schoolName ||
      (activeTenant?.id ? localStorage.getItem(`bls_school_name_${activeTenant.id}`) : null) ||
      localStorage.getItem('bls_school_name') ||
      undefined;
    const opts: BulkChallanPrintOptions & {
      includeAnnualCharges?: boolean;
      includeOtherCharges?: boolean;
    } = {
      monthYear: monthYearLabel,
      ...(singleCls
        ? {
            dueDayOfMonth: singleCls.dueDayOfMonth ?? dueDayOfMonth,
            lateFine: singleCls.defaultLateFine ?? lateFine,
          }
        : {
            dueDayOfMonth,
            lateFine,
          }),
      includeAnnualCharges,
      includeOtherCharges,
      includeAnnualAndOther: false,
      schoolName,
      printedByName: user?.name,
      printedByRole: user?.role,
    };
    return opts;
  };

  const handlePrintClassChallans = (
    classLabel: string,
    items: BulkChallanStudentInput[],
    singleCls?: Class
  ) => {
    if (items.length === 0) {
      toast.error(`No active students enrolled in ${classLabel}.`);
      return;
    }
    const printOpts = buildPrintOpts(singleCls);
    const printRes = printBulk3PartChallanSafely(items, printOpts);
    if (printRes.method === 'download') {
      toast.info(
        `Direct print is unavailable on this device — downloaded printable challan sheet (${items.length} students) instead.`
      );
    } else if (printRes.ok) {
      toast.success(
        `Opened 2-Part A5 Challan batch (${items.length} students) for ${classLabel}!`
      );
    } else {
      toast.error(
        'Unable to start printing on this device. Please use Download A4 PDF instead.'
      );
    }
  };

  const handleDownloadPythonClassChallans = async (
    classLabel: string,
    items: BulkChallanStudentInput[],
    singleCls?: Class
  ) => {
    if (items.length === 0) {
      toast.error(`No active students enrolled in ${classLabel}.`);
      return;
    }
    const printOpts = buildPrintOpts(singleCls);
    const safeSlug = classLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const res = await downloadSmartBulk3PartChallanPdf(
      items,
      printOpts,
      `BLS_Challans_${safeSlug}_${month}_${resolvedYear}.pdf`
    );
    if (res.ok && res.mode === 'python_pdf') {
      toast.success(
        `Downloaded Landscape A4 PDF (${items.length} students) for ${classLabel} via Python PDF Engine!`
      );
      return;
    }
    if (res.ok && res.mode === 'client_pdf') {
      toast.success(
        `Downloaded Landscape A4 PDF (${items.length} students) for ${classLabel} (Built-in Offline PDF Engine)!`
      );
      return;
    }
    toast.info('PDF generation unavailable — falling back to browser A4 Print Preview.');
    handlePrintClassChallans(classLabel, items, singleCls);
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-44 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                BLS Cash Record 2×A5 Standard
              </span>
              <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                Landscape A4 • School &amp; Parent (2 × A5)
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1">
              Bulk Operations Hub
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-0.5">
              Print 2-Part A5 Fee Challans (School &amp; Parent Copy on 1 A4 sheet) across classes or dispatch parent WhatsApp broadcasts from one place.
            </p>
          </div>

          {activeTab === 'challans' && (
            <div className="flex flex-col sm:flex-row gap-2 w-full xl:w-auto shrink-0">
              <Button
                type="button"
                variant="outline"
                disabled={allSchoolItems.length === 0}
                onClick={() => void handleDownloadPythonClassChallans('All School Classes', allSchoolItems)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-bold flex items-center gap-2 shrink-0 w-full sm:w-auto justify-center"
              >
                <FileDown className="h-4 w-4 shrink-0" />
                <span>A4 PDF ({allSchoolItems.length})</span>
              </Button>
              <Button
                type="button"
                disabled={allSchoolItems.length === 0}
                onClick={() => handlePrintClassChallans('All School Classes', allSchoolItems)}
                className="min-h-[44px] h-auto py-2.5 px-4 sm:px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm flex items-center gap-2 shrink-0 w-full sm:w-auto justify-center whitespace-normal text-center leading-snug"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Print All School Challans ({allSchoolItems.length} Students)</span>
              </Button>
            </div>
          )}
        </div>

        {/* 2-Tab Switcher */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:inline-flex gap-1.5 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setActiveTab('challans')}
              className={cn(
                'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold transition-all',
                activeTab === 'challans'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Printer className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>2-Part A5 Fee Challans</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('whatsapp')}
              className={cn(
                'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold transition-all',
                activeTab === 'whatsapp'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <MessageSquare className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
              <span>WhatsApp Parent Broadcast</span>
            </button>
          </div>

          {activeTab === 'challans' && (
            <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
              <span className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 font-bold">
                Ready Students: {allSchoolItems.length}
              </span>
              <span className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-300 font-bold">
                Estimated Total: Rs. {totalEstimatedPayable.toLocaleString()}
              </span>
              <span className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold">
                Classes: {classCards.length}
              </span>
            </div>
          )}
        </div>
      </div>

      {activeTab === 'challans' ? (
        <>
          {/* Challan Batch Settings Strip */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-end">
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" /> Billing Month
                </label>
                <select
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                >
                  {BILLING_MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Billing Year
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={year}
                  onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  onBlur={() => {
                    if (year.trim().length !== 4) {
                      setYear(String(new Date().getFullYear()));
                    }
                  }}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Due Cutoff Day (1-28)
                </label>
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={dueDayInput}
                  onChange={(e) => setDueDayInput(e.target.value)}
                  onBlur={() => {
                    const clamped = Math.min(28, Math.max(1, parseInt(dueDayInput, 10) || 8));
                    setDueDayInput(String(clamped));
                  }}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Late Fine (Rs.)
                </label>
                <input
                  type="number"
                  min={0}
                  value={lateFineInput}
                  onChange={(e) => setLateFineInput(e.target.value)}
                  onBlur={() => {
                    const clean = Math.max(0, parseInt(lateFineInput, 10) || 0);
                    setLateFineInput(String(clean));
                  }}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeAnnualCharges}
                    onChange={(e) => setIncludeAnnualCharges(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                  />
                  <span>Include Annual Charges (once/year)</span>
                </label>
                <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeOtherCharges}
                    onChange={(e) => setIncludeOtherCharges(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                  />
                  <span>Include Other Charges (this cycle)</span>
                </label>
                <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/70 text-xs font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipAlreadyPaid}
                    onChange={(e) => setSkipAlreadyPaid(e.target.checked)}
                    className="h-4 w-4 rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                  />
                  <span>Skip Already-Paid ({month.slice(0, 3)})</span>
                </label>
              </div>
            </div>

            {(totalAnnualSkipped > 0 || totalOtherSkipped > 0) && (
              <div className="flex items-start gap-2 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <p>
                  Duplicate-charge guard active:{' '}
                  {totalAnnualSkipped > 0 && (
                    <strong>
                      {totalAnnualSkipped} student(s) auto-skipped for Annual Charges (already billed in {resolvedYear})
                    </strong>
                  )}
                  {totalAnnualSkipped > 0 && totalOtherSkipped > 0 ? ' • ' : ''}
                  {totalOtherSkipped > 0 && (
                    <strong>
                      {totalOtherSkipped} student(s) auto-skipped for Other Charges (already billed for {monthYearLabel})
                    </strong>
                  )}
                  .
                </p>
              </div>
            )}

            {customDueDayClasses.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                <Info className="h-4 w-4 shrink-0 mt-0.5" />
                <p>
                  Per-class <span className="font-mono font-bold">dueDayOfMonth</span> overrides the global cutoff day ({dueDayOfMonth}) for{' '}
                  <strong>{customDueDayClasses.map((c) => `${c.name} (${c.section}): Day ${c.dueDayOfMonth}`).join(', ')}</strong>.
                </p>
              </div>
            )}
          </div>

          {/* Every Class with 1-Click Print Challan Button */}
          {classCards.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
              <EmptyState
                icon={Landmark}
                topic="fees"
                title="No Classes Created Yet"
                description="Create classes and admit students to print class-wise 2-Part A5 Fee Challans here."
              />
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
              <div className="px-4 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="h-4 w-4 text-emerald-600 shrink-0" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white break-words">
                    All School Classes ({classCards.length}) — {monthYearLabel}
                  </h2>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold flex items-center gap-1 shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" /> Ready for 3-Part Print
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {classCards.map(({ cls, studentCount, skippedPaidCount, estimatedTotal, challanItems }) => {
                  const clsName = `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
                  const hasCustomDueDay = Boolean(cls.dueDayOfMonth && cls.dueDayOfMonth !== dueDayOfMonth);
                  return (
                    <div
                      key={cls.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                        <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-extrabold text-sm border border-emerald-200/80 dark:border-emerald-800 shrink-0">
                          {cls.name.slice(0, 3).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                              Class {clsName}
                            </h3>
                            {hasCustomDueDay && (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                Custom Due Day: {cls.dueDayOfMonth}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <Users className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> {studentCount} Ready
                              {skippedPaidCount > 0 && (
                                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                  ({skippedPaidCount} paid skipped)
                                </span>
                              )}
                            </span>
                            <span className="hidden sm:inline">&bull;</span>
                            <span>
                              Est. Payable (incl. Arrears &amp; Discounts):{' '}
                              <strong className="text-slate-800 dark:text-slate-200">
                                Rs. {estimatedTotal.toLocaleString()}
                              </strong>
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={studentCount === 0}
                          onClick={() => void handleDownloadPythonClassChallans(`Class ${clsName}`, challanItems, cls)}
                          className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-bold gap-1.5 shrink-0 disabled:opacity-40 w-full sm:w-auto justify-center"
                        >
                          <FileDown className="h-4 w-4 shrink-0" /> <span>A4 PDF</span>
                        </Button>
                        <Button
                          type="button"
                          disabled={studentCount === 0}
                          onClick={() => handlePrintClassChallans(`Class ${clsName}`, challanItems, cls)}
                          className="min-h-[44px] h-auto py-2.5 px-4 sm:px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-bold gap-2 shrink-0 disabled:opacity-40 w-full sm:w-auto justify-center whitespace-normal text-center leading-snug"
                        >
                          <Printer className="h-4 w-4 shrink-0" /> <span>Print Class Challans ({studentCount})</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      ) : (
        /* Tab 2: Parent WhatsApp Event & Custom Notice Broadcast */
        <WhatsAppBulkBroadcast
          students={students}
          allUsers={allUsers}
          classes={classes}
        />
      )}
    </div>
  );
}
