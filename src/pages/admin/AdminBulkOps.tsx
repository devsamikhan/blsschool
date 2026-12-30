import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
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
import {
  getEffectiveBillingCycle,
  getSuggestedChallanCycle,
  getUpcomingChallanCycles,
  getFinanceLaunchConfig,
  isAnnualChargeActiveForCycle,
  isOtherChargeActiveForCycle,
  isFeeRecordOnOrAfterLaunch,
  formatScheduledChargeStatus,
} from '@/lib/finance/launchConfig';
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
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const loadSeqRef = useRef(0);

  const students = useMemo(
    () => allUsers.filter((u) => u.role === 'student' && u.status === 'active' && !u.isArchived),
    [allUsers]
  );

  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    [activeTenant]
  );

  const suggestedCycle = useMemo(
    () => getSuggestedChallanCycle(activeTenant),
    [activeTenant]
  );
  const upcomingCycles = useMemo(
    () => getUpcomingChallanCycles(activeTenant, 3),
    [activeTenant]
  );

  const [month, setMonth] = useState(() => suggestedCycle.month);
  const [year, setYear] = useState(() => suggestedCycle.year);
  const cycleTouchedRef = useRef(false);

  useEffect(() => {
    if (cycleTouchedRef.current) return;
    setMonth(suggestedCycle.month);
    setYear(suggestedCycle.year);
  }, [suggestedCycle.month, suggestedCycle.year]);
  const [dueDayInput, setDueDayInput] = useState('8');
  const [customDueDate, setCustomDueDate] = useState('');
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
    const seq = ++loadSeqRef.current;
    try {
      const [allClasses, fetchedUsers, allFees] = await Promise.all([
        getAllClasses(),
        getAllUsers(),
        getAllFeeRecords(),
      ]);
      if (seq !== loadSeqRef.current) return;
      setClasses(allClasses);
      const activeUsers = fetchedUsers.filter((u) => !u.isArchived);
      setAllUsers(activeUsers);
      setFees(allFees);
    } catch {
      if (seq === loadSeqRef.current) {
        toast.error('Failed to load classes and student fee data.');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (activeTab === 'whatsapp') {
      void loadData();
    }
  }, [activeTab, loadData]);

  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.FEE_CHANGE, loadData);

  const resolvedYear = year.trim() || getEffectiveBillingCycle(activeTenant).year;
  const monthYearLabel = `${month} ${resolvedYear}`;

  const annualActiveForCycle = useMemo(
    () => isAnnualChargeActiveForCycle(launchConfig, month, resolvedYear),
    [launchConfig, month, resolvedYear]
  );
  const otherActiveForCycle = useMemo(
    () => isOtherChargeActiveForCycle(launchConfig, month, resolvedYear),
    [launchConfig, month, resolvedYear]
  );
  const effectiveIncludeAnnual = annualActiveForCycle && includeAnnualCharges;
  const effectiveIncludeOther = otherActiveForCycle && includeOtherCharges;

  const launchFees = useMemo(
    () => fees.filter((f) => isFeeRecordOnOrAfterLaunch(f, launchConfig)),
    [fees, launchConfig]
  );

  const classCards = useMemo(() => {
    const monthIdx = Math.max(
      0,
      BILLING_MONTHS.findIndex((m) => m.toLowerCase() === month.trim().toLowerCase())
    );
    const parsedYear = parseInt(resolvedYear, 10) || getEffectiveBillingCycle(activeTenant).yearNumber;
    const billingRefDate = new Date(parsedYear, monthIdx, 1);

    const studentsByClass = new Map<string, User[]>();
    for (const s of students) {
      if (!s.classId) continue;
      const list = studentsByClass.get(s.classId);
      if (list) list.push(s);
      else studentsByClass.set(s.classId, [s]);
    }

    const feesByStudent = new Map<string, FeeRecord[]>();
    for (const f of launchFees) {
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
          includeAnnualCharges: effectiveIncludeAnnual,
          includeOtherCharges: effectiveIncludeOther,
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
  }, [classes, students, launchFees, effectiveIncludeAnnual, effectiveIncludeOther, skipAlreadyPaid, month, resolvedYear, activeTenant, lateFine]);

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
    const resolvedCustomDueDate = /^\d{4}-\d{2}-\d{2}$/.test(customDueDate.trim())
      ? customDueDate.trim()
      : undefined;
    const customDueDay = resolvedCustomDueDate
      ? parseInt(resolvedCustomDueDate.slice(8, 10), 10) || undefined
      : undefined;
    const opts: BulkChallanPrintOptions & {
      includeAnnualCharges?: boolean;
      includeOtherCharges?: boolean;
      dueDateOverride?: string;
    } = {
      monthYear: monthYearLabel,
      ...(resolvedCustomDueDate
        ? {
            dueDateOverride: resolvedCustomDueDate,
            ...(customDueDay ? { dueDayOfMonth: customDueDay } : {}),
            lateFine: singleCls ? (singleCls.defaultLateFine ?? lateFine) : lateFine,
          }
        : singleCls
          ? {
              dueDayOfMonth: singleCls.dueDayOfMonth ?? dueDayOfMonth,
              lateFine: singleCls.defaultLateFine ?? lateFine,
            }
          : {
              dueDayOfMonth,
              lateFine,
            }),
      includeAnnualCharges: effectiveIncludeAnnual,
      includeOtherCharges: effectiveIncludeOther,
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
      <div className="space-y-4 sm:space-y-5 animate-pulse pb-12 min-w-0">
        <Skeleton className="h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-20 col-span-2 lg:col-span-1 rounded-2xl" />
        </div>
        <Skeleton className="h-32 w-full rounded-2xl" />
        <div className="space-y-2.5">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-16 min-w-0">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
              Bulk Operations
            </h1>

            <div className="grid grid-cols-2 sm:inline-flex gap-1 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl w-full sm:w-auto shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('challans')}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
                  activeTab === 'challans'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                <Printer className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Challans</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('whatsapp')}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
                  activeTab === 'whatsapp'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                <span>WhatsApp</span>
              </button>
            </div>
          </div>

          {activeTab === 'challans' && (
            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
              <Link
                to="/admin/fees"
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border border-indigo-200 dark:border-indigo-800 bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100/80 dark:hover:bg-indigo-950/70 transition-colors whitespace-nowrap w-full sm:w-auto"
              >
                Generate &amp; Single Challans →
              </Link>
              <Button
                type="button"
                variant="outline"
                disabled={allSchoolItems.length === 0}
                onClick={() => void handleDownloadPythonClassChallans('All School Classes', allSchoolItems)}
                className="min-h-[44px] flex-1 sm:flex-none px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 justify-center whitespace-nowrap tabular-nums"
              >
                <FileDown className="h-4 w-4 shrink-0" />
                <span>A4 PDF ({allSchoolItems.length})</span>
              </Button>
              <Button
                type="button"
                disabled={allSchoolItems.length === 0}
                onClick={() => handlePrintClassChallans('All School Classes', allSchoolItems)}
                className="min-h-[44px] flex-1 sm:flex-none px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm inline-flex items-center gap-1.5 justify-center whitespace-nowrap tabular-nums"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Print All ({allSchoolItems.length})</span>
              </Button>
            </div>
          )}
        </div>
      </div>

      {activeTab === 'challans' ? (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide truncate">
                Ready
              </p>
              <p className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight">
                {allSchoolItems.length}
              </p>
            </div>
            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide truncate">
                Classes
              </p>
              <p className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight">
                {classCards.length}
              </p>
            </div>
            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 col-span-2 lg:col-span-1">
              <p className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wide truncate">
                Est. Payable
              </p>
              <p className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight truncate">
                Rs. {totalEstimatedPayable.toLocaleString()}
              </p>
            </div>
          </div>

          {/* Challan Batch Settings Strip */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mr-1">
                  Quick Cycle
                </span>
                {upcomingCycles.map((cycle) => {
                  const isSelected =
                    month.toLowerCase() === cycle.month.toLowerCase() &&
                    resolvedYear === cycle.year;
                  return (
                    <button
                      key={cycle.label}
                      type="button"
                      onClick={() => {
                        cycleTouchedRef.current = true;
                        setMonth(cycle.month);
                        setYear(cycle.year);
                      }}
                      className={cn(
                        'min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap',
                        isSelected
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                      )}
                    >
                      {cycle.label}
                    </button>
                  );
                })}
              </div>
              {suggestedCycle.isAdvanceWindow && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 whitespace-nowrap">
                  25th+ Advance Window
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div className="min-w-0">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" /> Month
                </label>
                <select
                  value={month}
                  onChange={(e) => {
                    cycleTouchedRef.current = true;
                    setMonth(e.target.value);
                  }}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                >
                  {BILLING_MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Year
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={year}
                  onChange={(e) => {
                    cycleTouchedRef.current = true;
                    setYear(e.target.value.replace(/\D/g, '').slice(0, 4));
                  }}
                  onBlur={() => {
                    if (year.trim().length !== 4) {
                      setYear(getEffectiveBillingCycle(activeTenant).year);
                    }
                  }}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white tabular-nums focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="min-w-0">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Due Day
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
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white tabular-nums focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 truncate">
                    Custom Due Date
                  </label>
                  {customDueDate && (
                    <button
                      type="button"
                      onClick={() => setCustomDueDate('')}
                      className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <input
                  type="date"
                  value={customDueDate}
                  onChange={(e) => setCustomDueDate(e.target.value)}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white tabular-nums focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="min-w-0">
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
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white tabular-nums focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="col-span-2 lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 gap-2 pt-0.5">
                <label
                  className={cn(
                    'flex items-center justify-between gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 select-none transition-colors',
                    annualActiveForCycle
                      ? 'hover:border-slate-300 dark:hover:border-slate-600 cursor-pointer'
                      : 'opacity-65 cursor-not-allowed'
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={annualActiveForCycle ? includeAnnualCharges : false}
                      disabled={!annualActiveForCycle}
                      onChange={(e) => setIncludeAnnualCharges(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0 disabled:cursor-not-allowed"
                    />
                    <span className="truncate">Annual Charges</span>
                  </span>
                  {!annualActiveForCycle && (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                      {formatScheduledChargeStatus(launchConfig.annualCharges)}
                    </span>
                  )}
                </label>
                <label
                  className={cn(
                    'flex items-center justify-between gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 select-none transition-colors',
                    otherActiveForCycle
                      ? 'hover:border-slate-300 dark:hover:border-slate-600 cursor-pointer'
                      : 'opacity-65 cursor-not-allowed'
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={otherActiveForCycle ? includeOtherCharges : false}
                      disabled={!otherActiveForCycle}
                      onChange={(e) => setIncludeOtherCharges(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0 disabled:cursor-not-allowed"
                    />
                    <span className="truncate">Other Charges</span>
                  </span>
                  {!otherActiveForCycle && (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                      {formatScheduledChargeStatus(launchConfig.otherCharges)}
                    </span>
                  )}
                </label>
                <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 hover:border-emerald-300 dark:hover:border-emerald-700 text-xs font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer select-none transition-colors">
                  <input
                    type="checkbox"
                    checked={skipAlreadyPaid}
                    onChange={(e) => setSkipAlreadyPaid(e.target.checked)}
                    className="h-4 w-4 rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                  />
                  <span>Skip Paid ({month.slice(0, 3)})</span>
                </label>
              </div>
            </div>

            {(totalAnnualSkipped > 0 || totalOtherSkipped > 0) && (
              <div className="flex items-start gap-2 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <p className="min-w-0">
                  Already billed — skipped:{' '}
                  {totalAnnualSkipped > 0 && (
                    <strong>
                      {totalAnnualSkipped} annual ({resolvedYear})
                    </strong>
                  )}
                  {totalAnnualSkipped > 0 && totalOtherSkipped > 0 ? ' · ' : ''}
                  {totalOtherSkipped > 0 && (
                    <strong>
                      {totalOtherSkipped} other ({monthYearLabel})
                    </strong>
                  )}
                </p>
              </div>
            )}

            {customDueDayClasses.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                <Info className="h-4 w-4 shrink-0 mt-0.5" />
                <p className="min-w-0">
                  Custom due day:{' '}
                  <strong>
                    {customDueDayClasses
                      .map((c) => `${c.name}${c.section ? ` (${c.section})` : ''}: Day ${c.dueDayOfMonth}`)
                      .join(' · ')}
                  </strong>
                </p>
              </div>
            )}
          </div>

          {/* Class Challan List */}
          {classCards.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
              <EmptyState
                icon={Landmark}
                topic="fees"
                title="No Classes"
                description="Create classes and admit students first."
              />
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden min-w-0">
              <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    Classes ({classCards.length})
                  </h2>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0 whitespace-nowrap">
                  {monthYearLabel}
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {classCards.map(({ cls, studentCount, skippedPaidCount, estimatedTotal, challanItems }) => {
                  const clsName = `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
                  const displayClassTitle = /^class\b/i.test(cls.name.trim()) ? clsName : `Class ${clsName}`;
                  const hasCustomDueDay = Boolean(cls.dueDayOfMonth && cls.dueDayOfMonth !== dueDayOfMonth);
                  return (
                    <div
                      key={cls.id}
                      className="p-3.5 sm:p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors min-w-0"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-bold text-xs border border-emerald-200/80 dark:border-emerald-800 shrink-0">
                          {cls.name.slice(0, 3).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {displayClassTitle}
                            </h3>
                            {hasCustomDueDay && (
                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800 whitespace-nowrap">
                                Due day {cls.dueDayOfMonth}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                            <span className="inline-flex items-center gap-1 font-medium whitespace-nowrap">
                              <Users className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
                              {studentCount} ready
                              {skippedPaidCount > 0 && (
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  ({skippedPaidCount} paid)
                                </span>
                              )}
                            </span>
                            <span aria-hidden="true">&middot;</span>
                            <span className="font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              Rs. {estimatedTotal.toLocaleString()}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={studentCount === 0}
                          onClick={() => void handleDownloadPythonClassChallans(displayClassTitle, challanItems, cls)}
                          className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold gap-1.5 shrink-0 disabled:opacity-40 justify-center whitespace-nowrap"
                        >
                          <FileDown className="h-4 w-4 shrink-0" /> <span>A4 PDF</span>
                        </Button>
                        <Button
                          type="button"
                          disabled={studentCount === 0}
                          onClick={() => handlePrintClassChallans(displayClassTitle, challanItems, cls)}
                          className="min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold gap-1.5 shrink-0 disabled:opacity-40 justify-center whitespace-nowrap tabular-nums"
                        >
                          <Printer className="h-4 w-4 shrink-0" /> <span>Print ({studentCount})</span>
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
