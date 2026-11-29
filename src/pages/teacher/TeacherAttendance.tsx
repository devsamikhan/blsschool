import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, User, AttendanceRecord, StudentAttendance } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getAllUsers,
  getAttendanceByDate,
  createAttendance,
  createParentNotification,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import {
  Calendar as CalendarIcon,
  Lock,
  CheckCircle2,
  XCircle,
  Search,
  Printer,
  Users,
  BookOpen,
  ArrowLeft,
  ShieldAlert,
  Send,
  ChevronRight,
  Clock,
} from 'lucide-react';
import { toast } from 'sonner';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';

export function TeacherAttendance() {
  const { user } = useAuth();

  const [classes, setClasses] = useState<Class[]>([]);
  const [usingAllClassesFallback, setUsingAllClassesFallback] = useState(false);
  const [students, setStudents] = useState<User[]>([]);
  const [dateRecords, setDateRecords] = useState<AttendanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Two-step workflow state: '' = Class Selection View, non-empty = Class Register View
  const [selectedClassId, setSelectedClassId] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'interactive' | 'report'>('interactive');

  // Register state
  const [existingRecord, setExistingRecord] = useState<AttendanceRecord | null>(null);
  const [attendanceState, setAttendanceState] = useState<Record<string, StudentAttendance>>({});
  const [isSaving, setIsSaving] = useState(false);

  const fetchBaseData = useCallback(async () => {
    if (!user) return;
    try {
      const [tc, allC, allU] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllUsers(),
      ]);

      const assignedClassIds = new Set(tc.map((t) => t.classId));
      const myClasses = allC.filter(
        (c) =>
          assignedClassIds.has(c.id) ||
          (c as Class & { teacherId?: string }).teacherId === user.id
      );

      if (myClasses.length > 0) {
        setClasses(myClasses);
        setUsingAllClassesFallback(false);
      } else {
        setClasses(allC);
        setUsingAllClassesFallback(true);
      }

      setStudents(
        allU.filter(
          (u) =>
            u.role === 'student' &&
            u.status !== 'inactive' &&
            (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
        )
      );
    } catch {
      toast.error('Failed to load assigned classrooms.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  const fetchDateRecords = useCallback(async () => {
    if (!date) return;
    try {
      const records = await getAttendanceByDate(date);
      setDateRecords(records);
    } catch (error) {
      console.error('Failed to fetch attendance records for date', error);
    }
  }, [date]);

  useEffect(() => {
    fetchBaseData();
  }, [fetchBaseData]);

  useEffect(() => {
    fetchDateRecords();
  }, [fetchDateRecords]);

  useEventListener(EVENTS.USER_CHANGE, fetchBaseData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchBaseData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchDateRecords);

  // Sync register view whenever selectedClassId, date, students, or dateRecords change
  useEffect(() => {
    if (!selectedClassId || !date) {
      setExistingRecord(null);
      setAttendanceState({});
      return;
    }

    const record = dateRecords.find((r) => r.classId === selectedClassId) || null;
    const classStudents = students.filter((s) => s.classId === selectedClassId);
    const nextState: Record<string, StudentAttendance> = {};

    if (record) {
      setExistingRecord(record);
      record.records.forEach((r) => {
        const matchedStudent = classStudents.find((s) => s.id === r.studentId);
        nextState[r.studentId] = {
          ...r,
          regNo: r.regNo || matchedStudent?.regNo || matchedStudent?.schoolId || '',
          phone: r.phone || matchedStudent?.phone || '',
          whatsappPhone: r.whatsappPhone || matchedStudent?.whatsappPhone || matchedStudent?.phone || '',
        };
      });
      classStudents.forEach((s) => {
        if (!nextState[s.id]) {
          nextState[s.id] = {
            studentId: s.id,
            studentName: s.name,
            regNo: s.regNo || s.schoolId || '',
            phone: s.phone || '',
            whatsappPhone: s.whatsappPhone || s.phone || '',
            status: 'present',
          };
        }
      });
    } else {
      setExistingRecord(null);
      // Every student defaults to 'present' (P) when opening a pending class
      classStudents.forEach((s) => {
        nextState[s.id] = {
          studentId: s.id,
          studentName: s.name,
          regNo: s.regNo || s.schoolId || '',
          phone: s.phone || '',
          whatsappPhone: s.whatsappPhone || s.phone || '',
          status: 'present',
        };
      });
    }

    setAttendanceState(nextState);
  }, [selectedClassId, date, students, dateRecords]);

  const isLocked = Boolean(existingRecord?.isLocked || existingRecord);

  const handleStatusChange = (studentId: string, status: 'present' | 'absent') => {
    if (isLocked) return;
    setAttendanceState((prev) => ({
      ...prev,
      [studentId]: { ...prev[studentId], status },
    }));
  };

  const resetAllPresent = () => {
    if (isLocked) return;
    setAttendanceState((prev) => {
      const next: Record<string, StudentAttendance> = {};
      Object.entries(prev).forEach(([id, entry]) => {
        next[id] = { ...entry, status: 'present' };
      });
      return next;
    });
  };

  const currentClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  const currentClassStudents = useMemo(
    () => Object.values(attendanceState),
    [attendanceState]
  );

  const filteredStudents = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return currentClassStudents;
    return currentClassStudents.filter((s) => {
      const u = students.find((st) => st.id === s.studentId);
      const reg = (s.regNo || u?.regNo || u?.schoolId || '').toLowerCase();
      return s.studentName.toLowerCase().includes(query) || reg.includes(query);
    });
  }, [currentClassStudents, students, searchQuery]);

  const presentCount = currentClassStudents.filter((s) => s.status === 'present').length;
  const absentCount = currentClassStudents.filter((s) => s.status === 'absent').length;

  const handleSubmitAttendance = async () => {
    if (!user || !selectedClassId || !date) return;

    if (isLocked) {
      toast.error('Attendance is already submitted and locked for this date.');
      return;
    }

    const recordsToSave = Object.values(attendanceState).map((entry) => {
      const matched = students.find((s) => s.id === entry.studentId);
      return {
        studentId: entry.studentId,
        studentName: entry.studentName,
        regNo: entry.regNo || matched?.regNo || matched?.schoolId || '',
        phone: entry.phone || matched?.phone || '',
        whatsappPhone: entry.whatsappPhone || matched?.whatsappPhone || matched?.phone || '',
        status: entry.status,
      };
    });

    if (recordsToSave.length === 0) {
      toast.error('No active students in this class to mark.');
      return;
    }

    const classLabel = currentClass
      ? `${currentClass.name}${currentClass.section ? ` (${currentClass.section})` : ''}`
      : 'Class';

    try {
      setIsSaving(true);
      const nowIso = new Date().toISOString();

      await createAttendance({
        classId: selectedClassId,
        className: classLabel,
        date,
        records: recordsToSave,
        markedBy: user.id,
        markedByName: user.name,
        isLocked: true,
        submittedAt: nowIso,
        createdAt: nowIso,
      });

      const absentStudents = recordsToSave.filter((r) => r.status === 'absent');
      await Promise.all(
        absentStudents.map((s) =>
          createParentNotification({
            studentId: s.studentId,
            studentName: s.studentName,
            studentRegNo: s.regNo,
            classId: selectedClassId,
            className: classLabel,
            title: 'Absentee Alert',
            message: `${s.studentName} was marked Absent on ${date}.`,
            type: 'absent',
            senderName: user.name,
            senderRole: 'teacher',
            channel: 'push',
            isRead: false,
            createdAt: nowIso,
          })
        )
      );

      await fetchDateRecords();

      toast.success(
        absentStudents.length > 0
          ? `Attendance locked & sent to Principal. ${absentStudents.length} absentee alert(s) dispatched.`
          : 'Attendance locked & sent to Principal successfully.'
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit attendance.';
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  // STEP 1: Class Selection View
  if (!selectedClassId) {
    return (
      <div className="space-y-6 pb-16">
        {/* Header & Date Selector */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Daily Class Attendance
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Select a classroom to take roll call. All students default to Present (P).
            </p>
            {usingAllClassesFallback && classes.length > 0 && (
              <span className="inline-flex items-center gap-1.5 mt-2 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                Showing all school classes (no specific class assigned yet)
              </span>
            )}
          </div>

          <div className="w-full md:w-64">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1.5">
              <CalendarIcon className="h-3.5 w-3.5 text-emerald-600" /> Attendance Date
            </label>
            <input
              type="date"
              value={date}
              max={new Date().toISOString().split('T')[0]}
              onChange={(e) => setDate(e.target.value)}
              className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        </div>

        {/* Class Cards Grid */}
        {classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-12 text-center">
            <BookOpen className="h-10 w-10 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              No classrooms found
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Ask the Admin to create classes before taking attendance.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {classes.map((cls) => {
              const activeCount = students.filter((s) => s.classId === cls.id).length;
              const rec = dateRecords.find((r) => r.classId === cls.id);
              const submitted = Boolean(rec?.isLocked || rec);
              const recPresent = rec ? rec.records.filter((r) => r.status === 'present').length : 0;
              const recAbsent = rec ? rec.records.filter((r) => r.status === 'absent').length : 0;

              return (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setViewMode('interactive');
                    setSelectedClassId(cls.id);
                  }}
                  className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 dark:hover:border-emerald-500/50 rounded-2xl p-5 shadow-sm hover:shadow-md transition-all group flex flex-col justify-between gap-4"
                >
                  <div className="flex items-start justify-between gap-3 w-full">
                    <div className="flex items-center gap-3">
                      <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-extrabold text-sm border border-emerald-100 dark:border-emerald-800 shrink-0">
                        {cls.name.charAt(0)}
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                          Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                        </h3>
                        <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                          <Users className="h-3.5 w-3.5" /> {activeCount} Active Student{activeCount === 1 ? '' : 's'}
                        </p>
                      </div>
                    </div>

                    {submitted ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                        <Lock className="h-3 w-3" /> Locked / Submitted
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                        <Clock className="h-3 w-3" /> Pending Today
                      </span>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between w-full text-xs">
                    {submitted && rec ? (
                      <div className="flex items-center gap-3 font-semibold">
                        <span className="text-emerald-600 dark:text-emerald-400">P: {recPresent}</span>
                        <span className="text-rose-600 dark:text-rose-400">A: {recAbsent}</span>
                      </div>
                    ) : (
                      <span className="text-slate-400 font-medium">Tap to open register</span>
                    )}
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 group-hover:translate-x-0.5 transition-transform">
                      {submitted ? 'View Locked' : 'Take Roll Call'} <ChevronRight className="h-4 w-4" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // STEP 2: Class Register View
  return (
    <div className="space-y-6 pb-16">
      {/* Top Bar with Back to Classes */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4 print:hidden">
        <div className="flex items-start sm:items-center gap-3 flex-col sm:flex-row">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setSelectedClassId('');
              setSearchQuery('');
              setViewMode('interactive');
            }}
            className="h-9 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
          >
            <ArrowLeft className="h-3.5 w-3.5 mr-1.5" /> Back to Classes
          </Button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                Grade {currentClass?.name} {currentClass?.section ? `(${currentClass.section})` : ''}
              </h1>
              {isLocked ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  Pending Submission
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {currentClassStudents.length} active student{currentClassStudents.length === 1 ? '' : 's'} &bull; Session {date}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
          <input
            type="date"
            value={date}
            max={new Date().toISOString().split('T')[0]}
            onChange={(e) => setDate(e.target.value)}
            className="h-9 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
          />

          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode('interactive')}
              className={cn(
                'px-3 py-1 rounded-lg text-xs font-semibold transition-all',
                viewMode === 'interactive'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => setViewMode('report')}
              className={cn(
                'px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 transition-all',
                viewMode === 'report'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
            >
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
          </div>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-4 print:hidden">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Students</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{currentClassStudents.length}</h3>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Present (P)</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{presentCount}</h3>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">Absent (A)</p>
          <h3 className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">{absentCount}</h3>
        </div>
      </div>

      {viewMode === 'interactive' ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden space-y-4 p-6">
          {/* Strict Lock Banner or Lock Notice */}
          {isLocked ? (
            <div className="flex items-start gap-3 p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
              <Lock className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-bold text-emerald-900 dark:text-emerald-200">
                  Read-Only Locked Register
                </p>
                <p className="text-emerald-700 dark:text-emerald-300 mt-0.5">
                  Submitted{' '}
                  {existingRecord?.submittedAt
                    ? `on ${new Date(existingRecord.submittedAt).toLocaleString()}`
                    : `for ${date}`}
                  {existingRecord?.markedByName ? ` by ${existingRecord.markedByName}` : ''}. Editing or resubmitting is permanently blocked.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-bold text-amber-900 dark:text-amber-200">
                  Permanent Submission Notice
                </p>
                <p className="text-amber-700 dark:text-amber-300 mt-0.5">
                  Once submitted, attendance is permanently locked and sent to the Principal. Absent students automatically trigger Parent App alerts.
                </p>
              </div>
            </div>
          )}

          {/* Search & Submit Toolbar */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search student or RegNo..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-9 pl-9 pr-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-wrap gap-2 w-full sm:w-auto justify-end">
              {!isLocked && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={resetAllPresent}
                  disabled={isLocked || isSaving}
                  className="h-9 px-3 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800"
                >
                  All Present (P)
                </Button>
              )}
              <Button
                type="button"
                onClick={handleSubmitAttendance}
                disabled={isLocked || isSaving || currentClassStudents.length === 0}
                className={cn(
                  'h-9 px-4 rounded-xl text-xs font-semibold shadow-sm flex items-center gap-1.5',
                  isLocked
                    ? 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400 cursor-not-allowed'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                )}
              >
                {isLocked ? (
                  <>
                    <Lock className="h-3.5 w-3.5" /> Locked & Submitted
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    {isSaving ? 'Submitting...' : 'Submit Attendance'}
                  </>
                )}
              </Button>
            </div>
          </div>

          {/* Student List */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-400 uppercase text-[10px]">
                  <th className="pb-3 font-semibold w-10">#</th>
                  <th className="pb-3 font-semibold">Student Name &amp; RegNo</th>
                  <th className="pb-3 font-semibold text-right">Status (P / A)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredStudents.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-12 text-center text-slate-400">
                      No active students found in this class.
                    </td>
                  </tr>
                ) : (
                  filteredStudents.map((student, index) => {
                    const u = students.find((s) => s.id === student.studentId);
                    const regDisplay = student.regNo || u?.regNo || u?.schoolId || 'STU-ID';
                    const isPresent = student.status === 'present';
                    const isAbsent = student.status === 'absent';

                    return (
                      <tr
                        key={student.studentId}
                        className={cn(
                          'transition-colors',
                          isAbsent
                            ? 'bg-rose-50/40 dark:bg-rose-950/10'
                            : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/40'
                        )}
                      >
                        <td className="py-3 text-slate-400 font-mono">{index + 1}</td>
                        <td className="py-3 font-semibold text-slate-900 dark:text-white">
                          <div className="flex items-center gap-3">
                            <div
                              className={cn(
                                'h-8 w-8 rounded-lg flex items-center justify-center font-bold text-xs border shrink-0',
                                isAbsent
                                  ? 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800'
                                  : 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-100 dark:border-emerald-800'
                              )}
                            >
                              {student.studentName.charAt(0)}
                            </div>
                            <div>
                              <div className="font-semibold text-slate-900 dark:text-white">
                                {student.studentName}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono font-normal">
                                {regDisplay}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 gap-1">
                            <button
                              type="button"
                              disabled={isLocked}
                              onClick={() => handleStatusChange(student.studentId, 'present')}
                              className={cn(
                                'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all inline-flex items-center gap-1',
                                isPresent
                                  ? 'bg-emerald-600 text-white shadow-xs'
                                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white',
                                isLocked && 'opacity-75 cursor-not-allowed'
                              )}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" /> P
                            </button>
                            <button
                              type="button"
                              disabled={isLocked}
                              onClick={() => handleStatusChange(student.studentId, 'absent')}
                              className={cn(
                                'px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all inline-flex items-center gap-1',
                                isAbsent
                                  ? 'bg-rose-600 text-white shadow-xs'
                                  : 'text-slate-500 hover:text-slate-900 dark:hover:text-white',
                                isLocked && 'opacity-75 cursor-not-allowed'
                              )}
                            >
                              <XCircle className="h-3.5 w-3.5" /> A
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <ReportTemplate
          title="Daily Classroom Attendance Register"
          subtitle={`Grade ${currentClass?.name || 'Class'} (${currentClass?.section || 'A'}) &bull; Session Date: ${new Date(date).toLocaleDateString()}`}
          docRef={`ATT-${selectedClassId.substring(0, 4).toUpperCase()}-${date.replace(/-/g, '')}`}
        >
          <div className="space-y-6 py-4">
            <div className="grid grid-cols-3 gap-4 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
              <div>
                <span className="text-slate-500">Enrolled:</span>{' '}
                <span className="font-bold">{currentClassStudents.length}</span>
              </div>
              <div>
                <span className="text-slate-500">Present:</span>{' '}
                <span className="font-bold text-emerald-700">{presentCount}</span>
              </div>
              <div>
                <span className="text-slate-500">Absent:</span>{' '}
                <span className="font-bold text-rose-700">{absentCount}</span>
              </div>
            </div>

            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                  <th className="py-2">#</th>
                  <th className="py-2">Student Name</th>
                  <th className="py-2">RegNo</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {currentClassStudents.map((s, idx) => {
                  const u = students.find((st) => st.id === s.studentId);
                  return (
                    <tr key={s.studentId}>
                      <td className="py-2 text-slate-400 font-mono">{idx + 1}</td>
                      <td className="py-2 font-semibold text-slate-900">{s.studentName}</td>
                      <td className="py-2 font-mono text-slate-500">
                        {s.regNo || u?.regNo || u?.schoolId || 'STU-ID'}
                      </td>
                      <td className="py-2 text-right">
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-bold uppercase',
                            s.status === 'present' && 'bg-emerald-50 text-emerald-700',
                            s.status === 'absent' && 'bg-rose-50 text-rose-700'
                          )}
                        >
                          {s.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </ReportTemplate>
      )}
    </div>
  );
}
