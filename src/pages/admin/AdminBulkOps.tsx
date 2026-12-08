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
} from 'lucide-react';
import { toast } from 'sonner';
import {
  getAllClasses,
  getAllUsers,
  getAllFeeRecords,
} from '@/lib/api';
import { Class, FeeRecord, User } from '@/types';
import { EVENTS, useEventListener } from '@/lib/events';
import { calculateDiscountedFee, calculateMultiMonthArrears } from '@/lib/financeEngine';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  BulkChallanPrintOptions,
  BulkChallanStudentInput,
  buildBulk3PartChallanHtml,
  downloadSmartBulk3PartChallanPdf,
  openBulk3PartChallanPrintWindow,
} from '@/lib/pdf/bulkChallanPrinter';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { WhatsAppBulkBroadcast } from '@/components/admin/WhatsAppBulkBroadcast';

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
  const [includeAnnualAndOther, setIncludeAnnualAndOther] = useState(false);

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
    const targetMonthLower = month.trim().toLowerCase();
    const targetYearStr = resolvedYear;

    return classes.map((cls) => {
      const classStudents = students.filter((s) => s.classId === cls.id);
      let estimatedTotal = 0;

      const challanItems: BulkChallanStudentInput[] = classStudents.map((stu) => {
        const stuFees = fees.filter((f) => f.studentId === stu.id && !f.isDeleted);
        const gross = Number(stu.monthlyFee ?? cls.defaultMonthlyFee ?? 2500) || 0;
        const disc = calculateDiscountedFee(gross, stu.discountType);
        const arrears = calculateMultiMonthArrears(
          stu.admissionDate || stu.createdAt,
          disc,
          stuFees
        ).arrearsAmount;

        // Avoid double-counting if the billing month's monthly challan already has an invoice/payment
        const currentMonthInvoices = stuFees.filter(
          (f) =>
            (f.month || '').trim().toLowerCase().includes(targetMonthLower) &&
            String(f.year || '').trim() === targetYearStr &&
            (f.feeType === 'monthly' || !f.feeType)
        );
        const currentMonthDue =
          currentMonthInvoices.length > 0
            ? currentMonthInvoices.reduce(
                (sum, inv) =>
                  sum + Math.max(0, (Number(inv.totalFee) || 0) - (Number(inv.paid) || 0)),
                0
              )
            : disc;

        const annualOther = includeAnnualAndOther
          ? (Number(stu.annualCharges ?? cls.defaultAnnualCharges ?? 0) || 0) +
            (Number(stu.otherCharges ?? cls.defaultOtherCharges ?? 0) || 0)
          : 0;
        estimatedTotal += currentMonthDue + arrears + annualOther;

        return {
          student: stu,
          cls,
          studentFees: stuFees,
        };
      });

      return {
        cls,
        studentCount: classStudents.length,
        estimatedTotal,
        challanItems,
      };
    });
  }, [classes, students, fees, includeAnnualAndOther, month, resolvedYear]);

  const allSchoolItems = useMemo(
    () => classCards.flatMap((c) => c.challanItems),
    [classCards]
  );

  const buildPrintOpts = (singleCls?: Class): BulkChallanPrintOptions => {
    const schoolName = activeTenant?.schoolName || localStorage.getItem('bls_school_name') || undefined;
    return {
      monthYear: monthYearLabel,
      dueDayOfMonth: singleCls?.dueDayOfMonth ?? dueDayOfMonth,
      lateFine: singleCls?.defaultLateFine ?? lateFine,
      includeAnnualAndOther,
      schoolName,
      printedByName: user?.name,
      printedByRole: user?.role,
    };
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
    const opened = openBulk3PartChallanPrintWindow(items, printOpts);
    if (opened) {
      toast.success(
        `Opened 3-Part Challan batch (${items.length} students) for ${classLabel}!`
      );
    } else {
      // Android WebView / mobile popup-blocked fallback: download printable HTML challan sheet
      try {
        const html = buildBulk3PartChallanHtml(items, printOpts);
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const safeSlug = classLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        a.href = url;
        a.download = `BLS_Challans_${safeSlug}_${month}_${resolvedYear}.html`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        toast.info(
          `Print popup was blocked on this device — downloaded printable challan sheet (${items.length} students) instead.`
        );
      } catch {
        toast.error('Unable to open print preview. Please allow popups in your browser settings.');
      }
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              BLS Cash Record 3-Part Standard
            </span>
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Landscape A4 • School | Accounts | Parent
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1">
            Bulk Operations — Class Fee Challan Printing
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-0.5">
            Print 3-Part Fee Challans (with arrears, discounts, 08th due date &amp; late fine) for any class or all school students.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto shrink-0">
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
      </div>

      {/* Challan Batch Settings Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 items-end">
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
            Late Fine (Rs)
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
        <label className="flex items-center gap-2 min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={includeAnnualAndOther}
            onChange={(e) => setIncludeAnnualAndOther(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
          />
          <span>Include Annual / Other</span>
        </label>
      </div>

      {/* Every Class with 1-Click Print Challan Button */}
      {classCards.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 sm:p-12 text-center">
          <Landmark className="h-10 w-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            No Classes Created Yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Create classes and admit students to print class-wise 3-Part Fee Challans here.
          </p>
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
            {classCards.map(({ cls, studentCount, estimatedTotal, challanItems }) => {
              const clsName = `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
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
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Class {clsName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        <span className="inline-flex items-center gap-1 font-semibold">
                          <Users className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> {studentCount} Active Students
                        </span>
                        <span className="hidden sm:inline">&bull;</span>
                        <span>
                          Est. Payable (incl. Arrears &amp; Discounts):{' '}
                          <strong className="text-slate-800 dark:text-slate-200">
                            Rs {estimatedTotal.toLocaleString()}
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

      {/* Parent WhatsApp Event & Custom Notice Broadcast */}
      {!isLoading && (
        <WhatsAppBulkBroadcast
          students={students}
          allUsers={allUsers}
          classes={classes}
        />
      )}
    </div>
  );
}
