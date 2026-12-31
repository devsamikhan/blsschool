import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { AttendanceRecord, Class, StudentAttendance, User } from '@/types';
import { getAllClasses, getAllUsers, getAttendanceByDate } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { isActiveEnrolledStudent, todayLocalYmd } from '@/lib/teacher/teacherScope';
import {
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  getAttendanceWindowState,
  revertQrAttendanceScan,
} from '@/lib/attendance/qrAttendanceEngine';
import { isTeacherAttendanceRecord } from '@/lib/attendance/teacherAttendanceEngine';
import { QrAttendanceScannerModal } from '@/components/attendance/QrAttendanceScannerModal';
import { AttendanceClosedDialog } from '@/components/attendance/AttendanceClosedDialog';
import { printWholeSchoolDailyAttendanceReport } from '@/lib/pdf/schoolDailyAttendanceReport';
import { Button } from '@/components/ui/button';
import { SearchBar } from '@/components/common/SearchBar';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { matchesSmartSearch } from '@/lib/search/smartSearch';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  Calendar as CalendarIcon,
  CheckCircle2,
  Clock,
  Lock,
  Maximize2,
  QrCode,
  RefreshCw,
  RotateCcw,
  UserCheck,
  Users,
} from 'lucide-react';

interface GateLogRow extends StudentAttendance {
  classId: string;
  classLabel: string;
  isLocked: boolean;
}

function parseCheckInMinutes(timeStr?: string): number {
  if (!timeStr) return -1;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return -1;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[3]?.toUpperCase();
  if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) {
    return -1;
  }
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  if (hours < 0 || hours > 23) return -1;
  return hours * 60 + minutes;
}

export function AdminQrAttendance() {
  const { user, activeTenant } = useAuth();
  const [today, setToday] = useState<string>(() => todayLocalYmd());

  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [dateRecords, setDateRecords] = useState<AttendanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [isModalScannerOpen, setIsModalScannerOpen] = useState(false);
  const [logSearch, setLogSearch] = useState('');
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('all');
  const [revertingKey, setRevertingKey] = useState<string | null>(null);
  const [windowState, setWindowState] = useState(() => getAttendanceWindowState());
  const [isClosedDialogOpen, setIsClosedDialogOpen] = useState(false);
  const hasAutoShownClosedRef = useRef(false);

  useEffect(() => {
    const refreshWindow = () => setWindowState(getAttendanceWindowState());
    refreshWindow();
    const timer = window.setInterval(refreshWindow, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isLoading && !windowState.isOpen && !hasAutoShownClosedRef.current) {
      hasAutoShownClosedRef.current = true;
      setIsClosedDialogOpen(true);
    }
  }, [isLoading, windowState.isOpen]);

  const ensureWindowOpen = useCallback(() => {
    const current = getAttendanceWindowState();
    setWindowState(current);
    if (!current.isOpen) {
      setIsClosedDialogOpen(true);
      return false;
    }
    return true;
  }, []);

  const loadGateData = useCallback(async () => {
    try {
      const [cls, usrs, recs] = await Promise.all([
        getAllClasses(),
        getAllUsers(),
        getAttendanceByDate(today),
      ]);
      setClasses(cls);
      setUsers(usrs);
      setDateRecords(recs.filter((r) => !isTeacherAttendanceRecord(r)));
    } catch (error) {
      console.error('Failed to load gate QR attendance data:', error);
      toast.error('Failed to load today’s gate attendance data.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [today]);

  useEffect(() => {
    void loadGateData();
  }, [loadGateData]);

  useEffect(() => {
    const checkDateRollover = () => {
      const current = todayLocalYmd();
      setToday((prev) => (prev === current ? prev : current));
    };
    const timer = window.setInterval(checkDateRollover, 30000);
    window.addEventListener('focus', checkDateRollover);
    document.addEventListener('visibilitychange', checkDateRollover);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', checkDateRollover);
      document.removeEventListener('visibilitychange', checkDateRollover);
    };
  }, []);

  useEventListener(EVENTS.ATTENDANCE_CHANGE, loadGateData);
  useEventListener(EVENTS.CLASS_CHANGE, loadGateData);
  useEventListener(EVENTS.USER_CHANGE, loadGateData);

  const activeStudents = useMemo(
    () => users.filter(isActiveEnrolledStudent),
    [users]
  );

  const studentById = useMemo(() => {
    const map = new Map<string, User>();
    users.forEach((u) => map.set(u.id, u));
    return map;
  }, [users]);

  const classMap = useMemo(() => {
    const map = new Map<string, Class>();
    classes.forEach((c) => map.set(c.id, c));
    return map;
  }, [classes]);

  const recordByClassId = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    dateRecords.forEach((rec) => {
      if (!map.has(rec.classId)) map.set(rec.classId, rec);
    });
    return map;
  }, [dateRecords]);

  const classProgressList = useMemo(() => {
    return classes.map((cls) => {
      const enrolled = activeStudents.filter((s) => s.classId === cls.id).length;
      const rec = recordByClassId.get(cls.id);
      const present = rec
        ? (rec.records || []).filter((r) => r.status === 'present').length
        : 0;
      const late = rec
        ? (rec.records || []).filter((r) => r.status === 'late').length
        : 0;
      const leave = rec
        ? (rec.records || []).filter((r) => r.status === 'leave').length
        : 0;
      const absent = rec
        ? (rec.records || []).filter((r) => r.status === 'absent').length
        : 0;
      const qrCount = rec
        ? (rec.records || []).filter(
            (r) =>
              (r.status === 'present' || r.status === 'late') &&
              (r.scanMethod === 'qr' || r.scanMethod === 'usb')
          ).length
        : 0;
      const pct =
        enrolled > 0 ? Math.min(100, Math.round(((present + late) / enrolled) * 100)) : 0;
      const status: 'locked' | 'live' | 'pending' = rec
        ? rec.isLocked === false
          ? 'live'
          : 'locked'
        : 'pending';

      return {
        cls,
        label: `${cls.name}${cls.section ? ` (${cls.section})` : ''}`,
        enrolled,
        present,
        late,
        leave,
        absent,
        qrCount,
        pct,
        status,
        approvalStatus: rec?.approvalStatus,
      };
    });
  }, [classes, activeStudents, recordByClassId]);

  const gateTotals = useMemo(() => {
    const totalEnrolled = activeStudents.length;
    let totalPresent = 0;
    let totalLate = 0;
    let totalLeave = 0;
    let totalQrScans = 0;
    let liveClasses = 0;
    let lockedClasses = 0;

    classProgressList.forEach((item) => {
      totalPresent += item.present;
      totalLate += item.late;
      totalLeave += item.leave;
      totalQrScans += item.qrCount;
      if (item.status === 'live') liveClasses += 1;
      if (item.status === 'locked') lockedClasses += 1;
    });

    const remaining = Math.max(0, totalEnrolled - totalPresent - totalLate - totalLeave);
    const arrivalRate =
      totalEnrolled > 0
        ? Math.min(100, Math.round(((totalPresent + totalLate) / totalEnrolled) * 100))
        : 0;

    return {
      totalEnrolled,
      totalPresent,
      totalQrScans,
      remaining,
      arrivalRate,
      liveClasses,
      lockedClasses,
    };
  }, [activeStudents.length, classProgressList]);

  const checkInLogs = useMemo<GateLogRow[]>(() => {
    const rows: GateLogRow[] = [];
    dateRecords.forEach((rec) => {
      const cls = classMap.get(rec.classId);
      const classLabel = cls
        ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
        : rec.className || 'Class';
      const locked = rec.isLocked !== false;

      (rec.records || []).forEach((entry) => {
        if (entry.status !== 'present' && entry.status !== 'late') return;
        rows.push({
          ...entry,
          classId: rec.classId,
          classLabel,
          isLocked: locked,
        });
      });
    });

    rows.sort((a, b) => {
      const aQr = a.scanMethod === 'qr' || a.scanMethod === 'usb' ? 1 : 0;
      const bQr = b.scanMethod === 'qr' || b.scanMethod === 'usb' ? 1 : 0;
      if (bQr !== aQr) return bQr - aQr;
      const aMins = parseCheckInMinutes(a.checkInTime);
      const bMins = parseCheckInMinutes(b.checkInTime);
      if (bMins !== aMins) return bMins - aMins;
      if (a.checkInTime && b.checkInTime && a.checkInTime !== b.checkInTime) {
        return b.checkInTime.localeCompare(a.checkInTime);
      }
      return a.studentName.localeCompare(b.studentName);
    });

    return rows;
  }, [dateRecords, classMap]);

  const filteredLogs = useMemo(() => {
    return checkInLogs.filter((row) => {
      if (selectedClassFilter !== 'all' && row.classId !== selectedClassFilter) {
        return false;
      }
      if (!logSearch.trim()) return true;
      const stu = studentById.get(row.studentId);
      return matchesSmartSearch(
        [
          { value: row.studentName, weight: 1.35 },
          { value: row.regNo || stu?.regNo, weight: 1.5, isId: true },
          { value: stu?.schoolId, weight: 1.4, isId: true },
          row.classLabel,
          { value: stu?.phone, weight: 1.25, isPhone: true },
          { value: stu?.whatsappPhone, weight: 1.25, isPhone: true },
          stu?.fatherName,
        ],
        logSearch
      );
    });
  }, [checkInLogs, selectedClassFilter, logSearch, studentById]);

  const handleUndoRow = async (row: GateLogRow) => {
    if (!user || row.isLocked) return;
    if (!ensureWindowOpen()) return;
    const key = `${row.classId}-${row.studentId}`;
    try {
      setRevertingKey(key);
      const res = await revertQrAttendanceScan({
        studentId: row.studentId,
        classId: row.classId,
        date: today,
        existingAttendance: dateRecords,
        actor: { id: user.id, name: user.name, role: user.role },
      });
      if (res.ok) {
        toast.info(`Reverted ${row.studentName} from today’s check-in log.`);
        await loadGateData();
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to undo scan.');
    } finally {
      setRevertingKey(null);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4 sm:space-y-5 animate-pulse pb-16 min-w-0">
        <Skeleton className="h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20 sm:h-24 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-80 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-16 lg:pb-8 min-w-0">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              Gate QR Attendance
            </h1>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap',
                windowState.isAfterCutoff
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                  : windowState.isOpen
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
              )}
            >
              <Clock className="h-3 w-3 shrink-0" />
              <span>
                {ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span>
                {windowState.isAfterCutoff
                  ? 'Cutoff reached'
                  : windowState.isOpen
                  ? `${windowState.minutesRemaining}m left`
                  : 'Closed'}
              </span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full lg:w-auto shrink-0">
          <div className="min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 flex-1 sm:flex-initial whitespace-nowrap">
            <CalendarIcon className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-mono">{today}</span>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setIsRefreshing(true);
              void loadGateData();
            }}
            disabled={isRefreshing}
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold flex-1 sm:flex-initial justify-center whitespace-nowrap"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5 shrink-0', isRefreshing && 'animate-spin')} />
            Refresh
          </Button>

          <Button
            type="button"
            onClick={() => {
              if (!ensureWindowOpen()) return;
              setIsModalScannerOpen(true);
            }}
            className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm inline-flex items-center gap-1.5 w-full sm:w-auto justify-center whitespace-nowrap"
          >
            <Maximize2 className="h-3.5 w-3.5 shrink-0" />
            <span>Fullscreen Scan</span>
          </Button>
        </div>
      </div>

      {/* Closed Hours Banner */}
      {!windowState.isOpen && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800/80 bg-rose-50/90 dark:bg-rose-950/30 p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0">
              <Lock className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-rose-900 dark:text-rose-200">
                Window Closed ({ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL})
              </p>
              <p className="text-xs text-rose-800 dark:text-rose-300">
                {windowState.phase === 'before_open'
                  ? `Opens at ${ATTENDANCE_WINDOW_START_LABEL}.`
                  : `Locked until ${ATTENDANCE_WINDOW_START_LABEL}.`}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsClosedDialogOpen(true)}
            className="min-h-[44px] px-4 rounded-xl border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-xs font-semibold shrink-0 w-full sm:w-auto justify-center whitespace-nowrap"
          >
            View Hours
          </Button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide truncate">
              Enrolled
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight">
              {gateTotals.totalEnrolled}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
              {classes.length} classes
            </p>
          </div>
          <div className="h-8 w-8 sm:h-10 sm:w-10 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center">
            <Users className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide truncate">
              Present
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5 leading-tight">
              {gateTotals.totalPresent}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
              {gateTotals.totalQrScans} QR/USB
            </p>
          </div>
          <div className="h-8 w-8 sm:h-10 sm:w-10 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <CheckCircle2 className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wide truncate">
              Remaining
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400 mt-0.5 leading-tight">
              {gateTotals.remaining}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
              {Math.max(0, 100 - gateTotals.arrivalRate)}% left
            </p>
          </div>
          <div className="h-8 w-8 sm:h-10 sm:w-10 shrink-0 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center">
            <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wide truncate">
              Arrival
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-0.5 leading-tight">
              {gateTotals.arrivalRate}%
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
              {gateTotals.liveClasses} live &middot; {gateTotals.lockedClasses} locked
            </p>
          </div>
          <div className="h-8 w-8 sm:h-10 sm:w-10 shrink-0 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <UserCheck className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>
      </div>

      {/* Embedded Live Scanner Panel (kept mounted to preserve state; camera paused when Fullscreen Modal is open) */}
      {user && (
        <div className={cn('min-w-0', isModalScannerOpen && 'hidden')}>
          <QrAttendanceScannerModal
            embedded
            isOpen={!isModalScannerOpen}
            classes={classes}
            students={users}
            attendanceRecords={dateRecords}
            actor={{ id: user.id, name: user.name, role: user.role }}
            date={today}
            onAttendanceUpdated={loadGateData}
          />
        </div>
      )}

      {/* Class Progress */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Class Progress
          </h2>
          {selectedClassFilter !== 'all' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelectedClassFilter('all')}
              className="min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold"
            >
              Show All
            </Button>
          )}
        </div>

        {classProgressList.length === 0 ? (
          <EmptyState
            topic="classes"
            title="No Classes"
            description="Create classes before scanning attendance."
            className="py-8"
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-3">
            {classProgressList.map((item) => {
              const isSelected = selectedClassFilter === item.cls.id;
              return (
                <button
                  key={item.cls.id}
                  type="button"
                  onClick={() =>
                    setSelectedClassFilter((prev) =>
                      prev === item.cls.id ? 'all' : item.cls.id
                    )
                  }
                  className={cn(
                    'text-left p-3.5 rounded-xl border transition-all space-y-2 min-h-[44px] min-w-0',
                    isSelected
                      ? 'border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/25 ring-2 ring-indigo-500/20'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 hover:border-slate-300 dark:hover:border-slate-700'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {item.label}
                    </span>
                    {item.status === 'locked' ? (
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[10px] font-bold inline-flex items-center gap-1 shrink-0 whitespace-nowrap',
                          item.approvalStatus === 'approved'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                        )}
                      >
                        <Lock className="h-3 w-3 shrink-0" />
                        {item.approvalStatus === 'approved' ? 'Approved' : 'Approval'}
                      </span>
                    ) : item.status === 'live' ? (
                      <span className="px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold shrink-0 whitespace-nowrap">
                        Live
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-[10px] font-bold shrink-0 whitespace-nowrap">
                        Pending
                      </span>
                    )}
                  </div>

                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-300',
                        item.pct >= 80
                          ? 'bg-emerald-500'
                          : item.pct > 0
                          ? 'bg-indigo-500'
                          : 'bg-slate-300 dark:bg-slate-700'
                      )}
                      style={{ width: `${item.pct}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                    <span>
                      {item.present}/{item.enrolled} present
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400">{item.pct}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Check-In Log */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5 min-w-0">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Check-In Log
            </h2>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
              {filteredLogs.length}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto min-w-0">
            <select
              aria-label="Filter log by class"
              value={selectedClassFilter}
              onChange={(e) => setSelectedClassFilter(e.target.value)}
              className="min-h-[44px] w-full sm:w-44 min-w-0 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="all">All Classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} {c.section ? `(${c.section})` : ''}
                </option>
              ))}
            </select>

            <SearchBar
              value={logSearch}
              onChange={setLogSearch}
              placeholder="Search student, ID, class..."
              ariaLabel="Search today's check-in log"
              accentColor="emerald"
              enableShortcut
              showResultCount
              resultCount={filteredLogs.length}
              totalCount={checkInLogs.length}
              className="w-full sm:w-64 md:w-72 min-w-0"
            />
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <EmptyState
            topic="attendance"
            icon={QrCode}
            title="No Check-Ins"
            description="Scan a QR card or enter a RegNo to log arrivals."
            className="py-8"
          />
        ) : (
          <>
            {/* Mobile Card View (<768px) */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {filteredLogs.map((row) => {
                const key = `${row.classId}-${row.studentId}`;
                return (
                  <div key={key} className="py-3 flex items-center justify-between gap-2.5 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {row.studentName}
                        </p>
                        {row.status === 'late' && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 text-[10px] font-bold uppercase shrink-0">
                            Late
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        <span className="font-mono">{row.regNo || 'STU'}</span>
                        <span aria-hidden="true">&middot;</span>
                        <span className="truncate max-w-[140px]">{row.classLabel}</span>
                        {row.checkInTime && (
                          <>
                            <span aria-hidden="true">&middot;</span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold whitespace-nowrap">
                              {row.checkInTime}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold uppercase">
                        {row.scanMethod || 'manual'}
                      </span>
                      {!row.isLocked ? (
                        <button
                          type="button"
                          disabled={revertingKey === key}
                          onClick={() => void handleUndoRow(row)}
                          className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-300 dark:hover:border-rose-800 inline-flex items-center justify-center gap-1"
                        >
                          <RotateCcw className={cn('h-3.5 w-3.5 shrink-0', revertingKey === key && 'animate-spin')} />
                          <span>Undo</span>
                        </button>
                      ) : (
                        <span
                          aria-label="Locked"
                          title="Locked"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-emerald-600 dark:text-emerald-400"
                        >
                          <Lock className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table (>=768px) */}
            <div className="hidden md:block overflow-x-auto overscroll-x-contain -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full text-xs text-left min-w-[640px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 uppercase text-[10px] tracking-wide">
                    <th className="py-2.5 pr-3 whitespace-nowrap">Student</th>
                    <th className="py-2.5 pr-3 whitespace-nowrap">RegNo</th>
                    <th className="py-2.5 pr-3 whitespace-nowrap">Class</th>
                    <th className="py-2.5 pr-3 whitespace-nowrap">Check-In</th>
                    <th className="py-2.5 pr-3 whitespace-nowrap">Method</th>
                    <th className="py-2.5 pr-3 whitespace-nowrap">Status</th>
                    <th className="py-2.5 text-right whitespace-nowrap">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredLogs.map((row) => {
                    const key = `${row.classId}-${row.studentId}`;
                    return (
                      <tr key={key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 pr-3 font-semibold text-slate-900 dark:text-white">
                          {row.studentName}
                        </td>
                        <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {row.regNo || '—'}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {row.classLabel}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {row.checkInTime || '—'}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold uppercase">
                            {row.scanMethod || 'manual'}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase',
                              row.status === 'present'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                            )}
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          {!row.isLocked ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={revertingKey === key}
                              onClick={() => void handleUndoRow(row)}
                              className="h-9 px-3 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1"
                            >
                              <RotateCcw className={cn('h-3 w-3 shrink-0', revertingKey === key && 'animate-spin')} /> Undo
                            </Button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                              <Lock className="h-3 w-3 shrink-0" /> Locked
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Fullscreen Modal Scanner */}
      {user && (
        <QrAttendanceScannerModal
          isOpen={isModalScannerOpen}
          onClose={() => setIsModalScannerOpen(false)}
          classes={classes}
          students={users}
          attendanceRecords={dateRecords}
          actor={{ id: user.id, name: user.name, role: user.role }}
          date={today}
          onAttendanceUpdated={loadGateData}
          title="Gate QR Scanner"
          subtitle={today}
        />
      )}

      <AttendanceClosedDialog
        isOpen={isClosedDialogOpen}
        onClose={() => setIsClosedDialogOpen(false)}
        windowState={windowState}
        onViewReport={() => {
          setIsClosedDialogOpen(false);
          const res = printWholeSchoolDailyAttendanceReport({
            schoolName: activeTenant?.schoolName?.trim() || 'BLS School',
            schoolLogoUrl: activeTenant?.logoUrl?.trim() || undefined,
            date: today,
            classes,
            students: users,
            attendanceRecords: dateRecords,
            printedByName: user?.name,
            printedByRole: user?.role,
          });
          if (res.method === 'download') {
            toast.info(
              'Downloaded Daily A4 Attendance Report HTML (open to print). Absent parent WhatsApp/SMS actions are on Principal / Vice Principal Attendance.'
            );
          } else if (res.ok) {
            toast.success(
              'Opened Daily A4 Attendance Report. For absent parent WhatsApp/SMS actions, open Principal or Vice Principal Attendance.'
            );
          } else {
            toast.error(
              'Unable to open or download Daily A4 Attendance Report on this device.'
            );
          }
        }}
      />
    </div>
  );
}

export default AdminQrAttendance;
