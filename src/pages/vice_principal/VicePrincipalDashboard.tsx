import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { getAllAttendance, getAllClasses, getAllFeeRecords, getAllUsers } from '@/lib/api';
import {
  getAttendanceWindowState,
  type AttendanceWindowState,
} from '@/lib/attendance/qrAttendanceEngine';
import {
  isActiveTeacherUser,
  isTeacherAttendanceRecord,
} from '@/lib/attendance/teacherAttendanceEngine';
import { EVENTS, useEventListener } from '@/lib/events';
import { formatRs, sanitizeMoney } from '@/lib/financeEngine';
import {
  assertTenantIsolation,
  hasModuleEnabled,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';
import { todayLocalYmd } from '@/lib/teacher/teacherScope';
import { cn } from '@/lib/utils';
import type { AttendanceRecord, Class, FeeRecord, User } from '@/types';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/SkeletonLoader';

function isActiveStudent(user: User): boolean {
  if (user.role !== 'student') return false;
  if (user.isArchived) return false;
  if ((user.status || '').toLowerCase() === 'inactive') return false;
  if (user.studentLifecycleStatus && user.studentLifecycleStatus !== 'Active') return false;
  return true;
}

function getWindowBadgeProps(state: AttendanceWindowState): {
  label: string;
  className: string;
  dotClass: string;
} {
  if (state.phase === 'open') {
    return {
      label: `Open • ${state.startLabel} – ${state.endLabel} (${state.minutesRemaining}m left)`,
      className:
        'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70',
      dotClass: 'bg-emerald-500 animate-pulse',
    };
  }
  if (state.phase === 'before_open') {
    return {
      label: `Opens ${state.startLabel} • ${state.startLabel} – ${state.endLabel}`,
      className:
        'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/70',
      dotClass: 'bg-sky-500',
    };
  }
  return {
    label: `Window Closed • ${state.startLabel} – ${state.endLabel}`,
    className:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/70',
    dotClass: 'bg-amber-500',
  };
}

function formatReadableDate(ymd: string): string {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return ymd;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function VicePrincipalDashboard() {
  const { user, activeTenant } = useAuth();
  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );

  const attendanceEnabled = hasModuleEnabled('attendance', activeTenant);
  const feesEnabled = hasModuleEnabled('fees', activeTenant);

  const [users, setUsers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [todayDate, setTodayDate] = useState(() => todayLocalYmd());
  const [nowClock, setNowClock] = useState(() => new Date());

  const fetchData = useCallback(
    async (silent = false) => {
      if (silent) setIsRefreshing(true);
      else setIsLoading(true);
      setLoadError(null);
      try {
        const [u, c, att, fees] = await Promise.all([
          getAllUsers(),
          getAllClasses(),
          attendanceEnabled ? getAllAttendance() : Promise.resolve([] as AttendanceRecord[]),
          feesEnabled ? getAllFeeRecords() : Promise.resolve([] as FeeRecord[]),
        ]);
        setUsers(u.filter((row) => assertTenantIsolation(row.tenantId, targetTenantId)));
        setClasses(c.filter((row) => assertTenantIsolation(row.tenantId, targetTenantId)));
        setAttendanceRecords(
          att.filter((row) => assertTenantIsolation(row.tenantId, targetTenantId))
        );
        setFeeRecords(
          fees.filter(
            (row) => !row.isDeleted && assertTenantIsolation(row.tenantId, targetTenantId)
          )
        );
      } catch (err) {
        console.error('VicePrincipalDashboard load error:', err);
        setLoadError('Unable to load latest campus summary. Please try refreshing.');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [attendanceEnabled, feesEnabled, targetTenantId]
  );

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  // Keep date & attendance window pill fresh every 30 seconds
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = new Date();
      setNowClock(now);
      const nextYmd = todayLocalYmd();
      setTodayDate((prev) => (prev === nextYmd ? prev : nextYmd));
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  // Live reactive refresh on relevant workspace events
  const handleSilentRefresh = useCallback(() => {
    void fetchData(true);
  }, [fetchData]);

  useEventListener(EVENTS.ATTENDANCE_CHANGE, handleSilentRefresh);
  useEventListener(EVENTS.FEE_CHANGE, handleSilentRefresh);
  useEventListener(EVENTS.USER_CHANGE, handleSilentRefresh);
  useEventListener(EVENTS.CLASS_CHANGE, handleSilentRefresh);

  const windowState = useMemo(() => getAttendanceWindowState(nowClock), [nowClock]);
  const windowBadge = useMemo(() => getWindowBadgeProps(windowState), [windowState]);

  // 1. Teacher Attendance (Today)
  const teacherStats = useMemo(() => {
    const activeTeachers = users.filter(isActiveTeacherUser);
    const activeTeacherIds = new Set(activeTeachers.map((t) => t.id));
    const todayTeacherRecord = attendanceRecords.find(
      (rec) => isTeacherAttendanceRecord(rec) && rec.date === todayDate
    );

    let present = 0;
    let late = 0;
    let leave = 0;
    let absent = 0;
    const markedIds = new Set<string>();

    if (todayTeacherRecord && Array.isArray(todayTeacherRecord.records)) {
      for (const entry of todayTeacherRecord.records) {
        if (!activeTeacherIds.has(entry.studentId)) continue;
        if (markedIds.has(entry.studentId)) continue;
        markedIds.add(entry.studentId);
        if (entry.status === 'present') present += 1;
        else if (entry.status === 'late') late += 1;
        else if (entry.status === 'leave') leave += 1;
        else if (entry.status === 'absent') absent += 1;
      }
    }

    const total = activeTeachers.length;
    const marked = markedIds.size;
    const unmarked = Math.max(0, total - marked);
    const coveragePct = total > 0 ? Math.round((marked / total) * 100) : 0;

    return { total, present, late, leave, absent, unmarked, marked, coveragePct };
  }, [attendanceRecords, todayDate, users]);

  // 2. Student Attendance (Today)
  const studentStats = useMemo(() => {
    const activeStudents = users.filter(isActiveStudent);
    const activeStudentIds = new Set(activeStudents.map((s) => s.id));
    const todayClassRecords = attendanceRecords.filter(
      (rec) => !isTeacherAttendanceRecord(rec) && rec.date === todayDate
    );

    let present = 0;
    let absent = 0;
    let late = 0;
    let leave = 0;
    const seenStudents = new Set<string>();
    const markedClassIds = new Set<string>();

    for (const rec of todayClassRecords) {
      if (rec.classId) markedClassIds.add(rec.classId);
      if (!Array.isArray(rec.records)) continue;
      for (const entry of rec.records) {
        if (!activeStudentIds.has(entry.studentId)) continue;
        if (seenStudents.has(entry.studentId)) continue;
        seenStudents.add(entry.studentId);
        if (entry.status === 'present') present += 1;
        else if (entry.status === 'absent') absent += 1;
        else if (entry.status === 'late') late += 1;
        else if (entry.status === 'leave') leave += 1;
      }
    }

    const total = activeStudents.length;
    const marked = seenStudents.size;
    const unmarked = Math.max(0, total - marked);
    const presentRatePct = marked > 0 ? Math.round(((present + late) / marked) * 100) : 0;
    const totalClasses = classes.length;
    const markedClasses = markedClassIds.size;

    return {
      total,
      present,
      absent,
      late,
      leave,
      unmarked,
      marked,
      presentRatePct,
      totalClasses,
      markedClasses,
    };
  }, [attendanceRecords, classes.length, todayDate, users]);

  // 3. Fee Collection Totals
  const feeStats = useMemo(() => {
    let billed = 0;
    let collected = 0;
    let due = 0;
    let overdue = 0;
    let overdueCount = 0;
    let todayCollected = 0;

    for (const f of feeRecords) {
      const amount = sanitizeMoney(f.amount);
      const paid = sanitizeMoney(f.paidAmount);
      const balance = Math.max(0, sanitizeMoney(f.balance));
      billed += amount;
      collected += paid;
      due += balance;

      const isOverdue =
        balance > 0 &&
        (f.status === 'overdue' || (Boolean(f.dueDate) && String(f.dueDate) < todayDate));
      if (isOverdue) {
        overdue += balance;
        overdueCount += 1;
      }

      if (Array.isArray(f.payments)) {
        for (const p of f.payments) {
          const pDate = (p.date || '').slice(0, 10);
          if (pDate === todayDate) {
            todayCollected += sanitizeMoney(p.amount);
          }
        }
      }
    }

    const collectionPct = billed > 0 ? Math.min(100, Math.round((collected / billed) * 100)) : 0;

    return {
      billed,
      collected,
      due,
      overdue,
      overdueCount,
      todayCollected,
      collectionPct,
      totalVouchers: feeRecords.length,
    };
  }, [feeRecords, todayDate]);

  const schoolName = activeTenant?.schoolName || 'BLS Esakhel';

  if (isLoading) {
    return (
      <div className="space-y-6 pb-16 min-w-0">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <Skeleton className="h-72 w-full rounded-2xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Executive Header */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-teal-50 text-teal-700 border border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800">
                <ShieldCheck className="h-3.5 w-3.5" />
                Vice Principal
              </span>
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                {schoolName} • {formatReadableDate(todayDate)}
              </span>
            </div>
            <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Daily Operations Hub
            </h1>
            <p className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">
              Live oversight for teacher attendance, student attendance, and fee collection.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {attendanceEnabled && (
              <span
                className={cn(
                  'inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold tabular-nums',
                  windowBadge.className
                )}
              >
                <span className={cn('h-2 w-2 rounded-full shrink-0', windowBadge.dotClass)} />
                <span>{windowBadge.label}</span>
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRefreshing}
              onClick={() => void fetchData(true)}
              className="min-h-[40px] px-3.5 rounded-xl text-xs font-bold gap-1.5"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
              <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
            </Button>
          </div>
        </div>
      </section>

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* 3-Module Executive Command Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
        {/* Module 1: Teacher Attendance */}
        <article className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-5 min-w-0 hover:border-teal-300 dark:hover:border-teal-700 transition-colors">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                  <ScanLine className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                    Teacher Attendance
                  </h2>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Today&apos;s faculty register
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold tabular-nums px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0">
                {teacherStats.marked}/{teacherStats.total}
              </span>
            </div>

            {attendanceEnabled ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 gap-2.5">
                  <div className="rounded-xl p-2.5 border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 block">
                      Present
                    </span>
                    <span className="text-xl font-black tabular-nums text-emerald-800 dark:text-emerald-200">
                      {teacherStats.present}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 block">
                      Late
                    </span>
                    <span className="text-xl font-black tabular-nums text-amber-800 dark:text-amber-200">
                      {teacherStats.late}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-sky-200/80 dark:border-sky-900/70 bg-sky-50/70 dark:bg-sky-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300 block">
                      Leave
                    </span>
                    <span className="text-xl font-black tabular-nums text-sky-800 dark:text-sky-200">
                      {teacherStats.leave}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-rose-200/80 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300 block">
                      Absent
                    </span>
                    <span className="text-xl font-black tabular-nums text-rose-800 dark:text-rose-200">
                      {teacherStats.absent}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 col-span-2 sm:col-span-2 lg:col-span-2 xl:col-span-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 block">
                      Unmarked
                    </span>
                    <span className="text-xl font-black tabular-nums text-slate-800 dark:text-slate-100">
                      {teacherStats.unmarked}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-slate-500 dark:text-slate-400">Marked Progress</span>
                    <span className="text-teal-700 dark:text-teal-300 tabular-nums">
                      {teacherStats.coveragePct}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-teal-500 transition-all duration-300"
                      style={{ width: `${teacherStats.coveragePct}%` }}
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                Attendance module is currently disabled for this campus.
              </div>
            )}
          </div>

          {attendanceEnabled && (
            <Button
              asChild
              className="w-full min-h-[44px] rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold gap-2"
            >
              <Link to="/vice_principal/teacher-attendance">
                <UserCheck className="h-4 w-4" />
                <span>Open Teacher Attendance</span>
                <ArrowRight className="h-4 w-4 ml-auto" />
              </Link>
            </Button>
          )}
        </article>

        {/* Module 2: Student Attendance */}
        <article className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-5 min-w-0 hover:border-emerald-300 dark:hover:border-emerald-700 transition-colors">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <CalendarCheck2 className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                    Student Attendance
                  </h2>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {studentStats.markedClasses}/{studentStats.totalClasses} classes marked today
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold tabular-nums px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shrink-0">
                {studentStats.marked}/{studentStats.total}
              </span>
            </div>

            {attendanceEnabled ? (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl p-2.5 border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 block">
                      Present
                    </span>
                    <span className="text-xl font-black tabular-nums text-emerald-800 dark:text-emerald-200">
                      {studentStats.present}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-rose-200/80 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300 block">
                      Absent
                    </span>
                    <span className="text-xl font-black tabular-nums text-rose-800 dark:text-rose-200">
                      {studentStats.absent}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 block">
                      Late
                    </span>
                    <span className="text-xl font-black tabular-nums text-amber-800 dark:text-amber-200">
                      {studentStats.late}
                    </span>
                  </div>
                  <div className="rounded-xl p-2.5 border border-sky-200/80 dark:border-sky-900/70 bg-sky-50/70 dark:bg-sky-950/30">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300 block">
                      Leave
                    </span>
                    <span className="text-xl font-black tabular-nums text-sky-800 dark:text-sky-200">
                      {studentStats.leave}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 tabular-nums">
                      <Clock className="h-3.5 w-3.5" />
                      {windowState.startLabel} – {windowState.endLabel}
                    </span>
                    <span className="text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {studentStats.presentRatePct}% Present Rate
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${studentStats.presentRatePct}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    {studentStats.unmarked} student{studentStats.unmarked === 1 ? '' : 's'} not yet marked today
                  </p>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                Attendance module is currently disabled for this campus.
              </div>
            )}
          </div>

          {attendanceEnabled && (
            <Button
              asChild
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-2"
            >
              <Link to="/vice_principal/attendance">
                <Users className="h-4 w-4" />
                <span>Open Student Attendance</span>
                <ArrowRight className="h-4 w-4 ml-auto" />
              </Link>
            </Button>
          )}
        </article>

        {/* Module 3: Fee Collection */}
        <article className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-5 min-w-0 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <CreditCard className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                    Fee Collection
                  </h2>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                    {feeStats.totalVouchers} active vouchers
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold tabular-nums px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/70 shrink-0">
                {feeStats.collectionPct}%
              </span>
            </div>

            {feesEnabled ? (
              <>
                <div className="space-y-2.5">
                  <div className="rounded-xl p-3 border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3 w-3" />
                        Collected
                      </span>
                      <p className="text-lg font-black tabular-nums text-emerald-800 dark:text-emerald-200 truncate">
                        {formatRs(feeStats.collected)}
                      </p>
                    </div>
                    {feeStats.todayCollected > 0 && (
                      <span className="text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                        +{formatRs(feeStats.todayCollected)} today
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl p-2.5 border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 block">
                        Due Balance
                      </span>
                      <span className="text-base font-black tabular-nums text-amber-800 dark:text-amber-200 block truncate">
                        {formatRs(feeStats.due)}
                      </span>
                    </div>
                    <div className="rounded-xl p-2.5 border border-rose-200/80 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300 block">
                        Overdue ({feeStats.overdueCount})
                      </span>
                      <span className="text-base font-black tabular-nums text-rose-800 dark:text-rose-200 block truncate">
                        {formatRs(feeStats.overdue)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                      <TrendingUp className="h-3.5 w-3.5" />
                      Collection Rate
                    </span>
                    <span className="text-indigo-700 dark:text-indigo-300 tabular-nums">
                      {feeStats.collectionPct}% of {formatRs(feeStats.billed)}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-indigo-500 transition-all duration-300"
                      style={{ width: `${feeStats.collectionPct}%` }}
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4 text-xs font-medium text-slate-500 dark:text-slate-400">
                Fee Collection module is currently disabled for this campus.
              </div>
            )}
          </div>

          {feesEnabled && (
            <Button
              asChild
              className="w-full min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-2"
            >
              <Link to="/vice_principal/fees">
                <CreditCard className="h-4 w-4" />
                <span>Open Fee Collection</span>
                <ArrowRight className="h-4 w-4 ml-auto" />
              </Link>
            </Button>
          )}
        </article>
      </div>

      {/* Focused Quick Links Bar (Strictly 3 Permitted Modules) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Quick Links
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {attendanceEnabled && (
              <>
                <Button asChild variant="outline" size="sm" className="min-h-[40px] rounded-xl text-xs font-semibold gap-1.5">
                  <Link to="/vice_principal/teacher-attendance">
                    <ScanLine className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                    Teacher Attendance
                  </Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="min-h-[40px] rounded-xl text-xs font-semibold gap-1.5">
                  <Link to="/vice_principal/attendance">
                    <CalendarCheck2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    Student Attendance
                  </Link>
                </Button>
              </>
            )}
            {feesEnabled && (
              <Button asChild variant="outline" size="sm" className="min-h-[40px] rounded-xl text-xs font-semibold gap-1.5">
                <Link to="/vice_principal/fees">
                  <CreditCard className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Fee Collection
                </Link>
              </Button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default VicePrincipalDashboard;
