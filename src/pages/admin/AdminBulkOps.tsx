import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import {
  Printer,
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
import {
  BulkChallanStudentInput,
  openBulk3PartChallanPrintWindow,
} from '@/lib/pdf/bulkChallanPrinter';
import { Skeleton } from '@/components/ui/SkeletonLoader';

export function AdminBulkOps() {
  const [classes, setClasses] = useState<Class[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [month, setMonth] = useState(() =>
    new Date().toLocaleString('en-US', { month: 'long' })
  );
  const [year, setYear] = useState(() => String(new Date().getFullYear()));
  const [dueDayOfMonth, setDueDayOfMonth] = useState(8);
  const [lateFine, setLateFine] = useState(300);
  const [includeAnnualAndOther, setIncludeAnnualAndOther] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [allClasses, allUsers, allFees] = await Promise.all([
        getAllClasses(),
        getAllUsers(),
        getAllFeeRecords(),
      ]);
      setClasses(allClasses);
      setStudents(
        allUsers.filter((u) => u.role === 'student' && u.status === 'active')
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

  const monthYearLabel = `${month.trim()} ${year.trim()}`;

  const classCards = useMemo(() => {
    const targetMonthLower = month.trim().toLowerCase();
    const targetYearStr = year.trim();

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
  }, [classes, students, fees, includeAnnualAndOther, month, year]);

  const allSchoolItems = useMemo(
    () => classCards.flatMap((c) => c.challanItems),
    [classCards]
  );

  const handlePrintClassChallans = (
    classLabel: string,
    items: BulkChallanStudentInput[],
    singleCls?: Class
  ) => {
    if (items.length === 0) {
      toast.error(`No active students enrolled in ${classLabel}.`);
      return;
    }
    const schoolName = localStorage.getItem('bls_school_name') || undefined;
    const opened = openBulk3PartChallanPrintWindow(items, {
      monthYear: monthYearLabel,
      dueDayOfMonth: singleCls?.dueDayOfMonth ?? dueDayOfMonth,
      lateFine: singleCls?.defaultLateFine ?? lateFine,
      includeAnnualAndOther,
      schoolName,
    });
    if (opened) {
      toast.success(
        `Opened 3-Part Challan batch (${items.length} students) for ${classLabel}!`
      );
    } else {
      toast.error('Please allow popups in your browser to print 3-Part Challans.');
    }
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <div className="flex items-center gap-2">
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
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-0.5">
            Print 3-Part Fee Challans (with arrears, discounts, 08th due date &amp; late fine) for any class or all school students.
          </p>
        </div>

        <Button
          type="button"
          disabled={allSchoolItems.length === 0}
          onClick={() => handlePrintClassChallans('All School Classes', allSchoolItems)}
          className="h-11 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm flex items-center gap-2 shrink-0"
        >
          <Printer className="h-4 w-4" />
          Print All School Challans ({allSchoolItems.length} Students)
        </Button>
      </div>

      {/* Challan Batch Settings Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 items-end">
        <div>
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1 flex items-center gap-1">
            <Calendar className="h-3.5 w-3.5 text-slate-400" /> Billing Month
          </label>
          <input
            type="text"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">
            Billing Year
          </label>
          <input
            type="text"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">
            Due Cutoff Day
          </label>
          <input
            type="number"
            min={1}
            max={28}
            value={dueDayOfMonth}
            onChange={(e) => setDueDayOfMonth(parseInt(e.target.value, 10) || 8)}
            className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold"
          />
        </div>
        <div>
          <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">
            Late Fine (Rs)
          </label>
          <input
            type="number"
            min={0}
            value={lateFine}
            onChange={(e) => setLateFine(parseInt(e.target.value, 10) || 0)}
            className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold"
          />
        </div>
        <label className="flex items-center gap-2 h-10 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer">
          <input
            type="checkbox"
            checked={includeAnnualAndOther}
            onChange={(e) => setIncludeAnnualAndOther(e.target.checked)}
          />
          Include Annual / Other
        </label>
      </div>

      {/* Every Class with 1-Click Print Challan Button */}
      {classCards.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center">
          <Landmark className="h-10 w-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            No Classes Created Yet
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Create classes and admit students to print class-wise 3-Part Fee Challans here.
          </p>
        </div>
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-800/40">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-emerald-600" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                All School Classes ({classCards.length}) — {monthYearLabel}
              </h2>
            </div>
            <span className="text-xs text-slate-500 font-semibold flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Ready for 3-Part Print
            </span>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {classCards.map(({ cls, studentCount, estimatedTotal, challanItems }) => {
              const clsName = `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
              return (
                <div
                  key={cls.id}
                  className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex items-center gap-4">
                    <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-extrabold text-sm border border-emerald-200/80 dark:border-emerald-800">
                      {cls.name.slice(0, 3).toUpperCase()}
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                        Class {clsName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-0.5">
                        <span className="inline-flex items-center gap-1 font-semibold">
                          <Users className="h-3.5 w-3.5 text-indigo-500" /> {studentCount} Active Students
                        </span>
                        <span>&bull;</span>
                        <span>
                          Est. Payable (incl. Arrears &amp; Discounts):{' '}
                          <strong className="text-slate-800 dark:text-slate-200">
                            Rs {estimatedTotal.toLocaleString()}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={studentCount === 0}
                    onClick={() => handlePrintClassChallans(`Class ${clsName}`, challanItems, cls)}
                    className="h-10 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-bold gap-2 shrink-0 disabled:opacity-40"
                  >
                    <Printer className="h-4 w-4" /> Print Class Challans ({studentCount})
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
