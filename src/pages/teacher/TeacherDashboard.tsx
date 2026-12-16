import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Homework } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getHomeworkByTeacher,
  getAllUsers,
  getAllAttendance,
} from '../../lib/api';
import {
  AssignedTeacherClass,
  resolveTeacherClassesAndActiveStudents,
  todayLocalYmd,
} from '../../lib/teacher/teacherScope';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Users,
  Calendar,
  Lock,
  ChevronRight,
  AlertTriangle,
  QrCode,
} from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { EVENTS, useEventListener } from '../../lib/events';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';

function getDiaryEntryDate(hw: Homework): string {
  if (hw.diaryDate?.trim()) return hw.diaryDate.trim();
  if (hw.createdAt) {
    const parsed = new Date(hw.createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      return todayLocalYmd(parsed);
    }
  }
  return '';
}

export function TeacherDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [todayDate, setTodayDate] = useState(() => todayLocalYmd());
  const [assignedClasses, setAssignedClasses] = useState<AssignedTeacherClass[]>([]);
  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [todayAttendanceIds, setTodayAttendanceIds] = useState<Set<string>>(new Set());
  const [liveQrTodayIds, setLiveQrTodayIds] = useState<Set<string>>(new Set());
  const [unlockedTodayIds, setUnlockedTodayIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [isDiaryPopupOpen, setIsDiaryPopupOpen] = useState(false);

  const fetchData = useCallback(async (silent = false) => {
    if (!user) return;
    if (!silent) setIsLoading(true);
    try {
      const todayStr = todayLocalYmd();
      if (todayStr !== todayDate) {
        setTodayDate(todayStr);
      }
      const [tClasses, allClasses, myDiaries, allUsers, allAtt] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getHomeworkByTeacher(user.id),
        getAllUsers(),
        getAllAttendance(),
      ]);

      const { assignedClasses: resolvedClasses } =
        resolveTeacherClassesAndActiveStudents(user, allClasses, tClasses, allUsers);

      const assignedIdSet = new Set(resolvedClasses.map((c) => c.classId));
      const todayClassAtt = allAtt.filter(
        (a) => a.date === todayStr && assignedIdSet.has(a.classId)
      );
      const lockedToday = new Set(
        todayClassAtt.filter((a) => a.isLocked !== false).map((a) => a.classId)
      );
      const liveQrToday = new Set(
        todayClassAtt
          .filter(
            (a) =>
              a.isLocked === false &&
              (a.records || []).some((r) => r.scanMethod === 'qr' || r.scanMethod === 'usb')
          )
          .map((a) => a.classId)
      );
      const unlockedToday = new Set(
        todayClassAtt
          .filter(
            (a) =>
              a.isLocked === false &&
              !(a.records || []).some((r) => r.scanMethod === 'qr' || r.scanMethod === 'usb')
          )
          .map((a) => a.classId)
      );

      setTodayAttendanceIds(lockedToday);
      setLiveQrTodayIds(liveQrToday);
      setUnlockedTodayIds(unlockedToday);
      setAssignedClasses(resolvedClasses);
      setDiaries(myDiaries);
    } catch {
      toast.error('Failed to sync teacher dashboard.');
    } finally {
      setIsLoading(false);
    }
  }, [user, todayDate]);

  useEffect(() => {
    fetchData(false);
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.CLASS_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.USER_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.ATTENDANCE_CHANGE, () => fetchData(true));

  // Midnight date-rollover listener on visibility/focus
  useEffect(() => {
    const checkRollover = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextToday = todayLocalYmd();
      if (nextToday !== todayDate) {
        setTodayDate(nextToday);
        fetchData(true);
      }
    };
    window.addEventListener('focus', checkRollover);
    document.addEventListener('visibilitychange', checkRollover);
    return () => {
      window.removeEventListener('focus', checkRollover);
      document.removeEventListener('visibilitychange', checkRollover);
    };
  }, [todayDate, fetchData]);

  const uniqueClasses = useMemo(
    () => Array.from(new Map(assignedClasses.map((c) => [c.classId || c.id, c])).values()),
    [assignedClasses]
  );

  const pendingPrincipalCount = useMemo(
    () =>
      diaries.filter(
        (d) => !d.publishedToParents && d.approvalStatus !== 'approved' && d.approvalStatus !== 'rejected'
      ).length,
    [diaries]
  );
  const rejectedDiaries = useMemo(
    () =>
      diaries
        .filter((d) => d.approvalStatus === 'rejected')
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [diaries]
  );
  const rejectedCount = rejectedDiaries.length;
  const approvedCount = useMemo(
    () => diaries.filter((d) => d.approvalStatus === 'approved' || d.publishedToParents).length,
    [diaries]
  );
  const recentDiaries = useMemo(
    () => [...diaries].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 6),
    [diaries]
  );

  const todayDiaryCountByClass = useMemo(() => {
    const counts = new Map<string, number>();
    diaries.forEach((d) => {
      if (d.approvalStatus === 'rejected') return;
      const entryDate = getDiaryEntryDate(d);
      if (entryDate === todayDate && d.classId) {
        counts.set(d.classId, (counts.get(d.classId) || 0) + 1);
      }
    });
    return counts;
  }, [diaries, todayDate]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-24 lg:pb-8">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="lg:col-span-2 h-80 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 lg:pb-8">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                Faculty Portal
              </span>
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                {uniqueClasses.length} Assigned {uniqueClasses.length === 1 ? 'Class' : 'Classes'}
              </span>
              {rejectedCount > 0 && (
                <span className="px-2.5 py-0.5 bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 text-xs font-semibold rounded-md border border-rose-200 dark:border-rose-800 inline-flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  {rejectedCount} Needs Revision
                </span>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
              Teacher Classroom Hub
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm break-words">
              Welcome back, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Mark daily class attendance and submit Class Diary entries to the Principal.
            </p>
          </div>

          {/* ONLY 2 Core Actions: Attendance + Class Diary */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full md:w-auto">
            <Button
              asChild
              className="min-h-[44px] px-3 sm:px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 text-center whitespace-normal leading-tight active:scale-[0.98]"
            >
              <Link to="/teacher/attendance">
                <Calendar className="h-4 w-4 shrink-0" /> Mark Attendance
              </Link>
            </Button>
            <Button
              type="button"
              onClick={() => setIsDiaryPopupOpen(true)}
              className="min-h-[44px] px-3 sm:px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm text-center whitespace-normal leading-tight active:scale-[0.98]"
            >
              <BookOpen className="h-4 w-4 shrink-0" /> Write Class Diary
            </Button>
          </div>
        </div>
      </div>

      {/* Action Required Banner for Principal-Returned Diaries */}
      {rejectedCount > 0 && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 dark:border-rose-800/80 bg-gradient-to-r from-rose-50 via-rose-50/90 to-amber-50/60 dark:from-rose-950/40 dark:via-rose-950/30 dark:to-amber-950/20 p-4 sm:p-5 shadow-sm space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-rose-800 dark:text-rose-200">
                    Action Required &bull; {rejectedCount} {rejectedCount === 1 ? 'Diary Returned' : 'Diaries Returned'}
                  </span>
                </div>
                <p className="text-xs text-rose-700 dark:text-rose-300 break-words">
                  Principal requested revisions before publishing to Parents. Review the note below and resubmit.
                </p>
              </div>
            </div>
            {rejectedDiaries[0] && (
              <Button
                asChild
                className="min-h-[44px] px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-sm shrink-0 w-full sm:w-auto active:scale-[0.98]"
              >
                <Link
                  to={`/teacher/diary?classId=${encodeURIComponent(rejectedDiaries[0].classId)}&editId=${encodeURIComponent(rejectedDiaries[0].id)}`}
                >
                  Revise Now &rarr;
                </Link>
              </Button>
            )}
          </div>

          <div className="space-y-2">
            {rejectedDiaries.slice(0, 3).map((item) => {
              const itemExtra = item as Homework & { rejectionReason?: string; reviewNote?: string };
              const note =
                (itemExtra.rejectionReason || itemExtra.reviewNote || '').trim() ||
                'Returned by Principal — please edit and resubmit.';
              const clsName = item.className
                ? item.className.startsWith('Class ')
                  ? item.className
                  : `Class ${item.className}`
                : 'Class';
              return (
                <div
                  key={item.id}
                  className="p-3 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-rose-200/80 dark:border-rose-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
                        {item.subject}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        {clsName}
                      </span>
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        &bull; {item.title}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-rose-800 dark:text-rose-200 break-words">
                      Principal Note: {note}
                    </p>
                  </div>
                  <Link
                    to={`/teacher/diary?classId=${encodeURIComponent(item.classId)}&editId=${encodeURIComponent(item.id)}`}
                    className="min-h-[44px] px-3.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-200 inline-flex items-center justify-center shrink-0 transition-colors"
                  >
                    Revise Now &rarr;
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4 Focused Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider leading-tight">My Classes</p>
            <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{uniqueClasses.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Assigned classroom sections</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold shrink-0">
            <Users className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider leading-tight">Today Attendance</p>
            <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
              {todayAttendanceIds.size} / {uniqueClasses.length}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
              {liveQrTodayIds.size > 0
                ? `${liveQrTodayIds.size} Live QR session active`
                : unlockedTodayIds.size > 0
                ? `${unlockedTodayIds.size} register unlocked`
                : 'Classes marked today'}
            </p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold shrink-0">
            <Calendar className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider leading-tight">Pending Principal</p>
            <h3 className="text-xl sm:text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{pendingPrincipalCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Awaiting Principal approval</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold shrink-0">
            <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider leading-tight">Published Diaries</p>
            <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{approvedCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">Approved &amp; sent to Parents</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold shrink-0">
            <CheckCircle2 className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>
      </div>

      {/* My Classrooms (Direct Attendance & Class Diary actions) + Recent Class Diaries */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">My Classes</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Quick Attendance &amp; Class Diary per class</p>
          </div>

          <div className="space-y-2.5">
            {uniqueClasses.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No teaching classes currently assigned.
              </div>
            ) : (
              uniqueClasses.map((cls, idx) => {
                const cid = cls.classId || cls.id;
                const isAttLocked = todayAttendanceIds.has(cid);
                const isLiveQr = !isAttLocked && liveQrTodayIds.has(cid);
                const isUnlocked = !isAttLocked && !isLiveQr && unlockedTodayIds.has(cid);
                const todayDiaryCount = todayDiaryCountByClass.get(cid) || 0;
                const totalSubjectsCount =
                  (cls.assignedSubjects?.length ? cls.assignedSubjects.length : cls.subjects?.length) || 0;
                return (
                  <div
                    key={`${cid}-${idx}`}
                    className="p-3.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white break-words">
                          Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3 w-3 shrink-0" /> {cls.studentCount || 0} students
                          </span>
                          <span
                            className={
                              todayDiaryCount > 0
                                ? 'inline-flex items-center gap-1 font-semibold text-indigo-700 dark:text-indigo-300'
                                : 'inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400'
                            }
                          >
                            <BookOpen className="h-3 w-3 shrink-0" />
                            {totalSubjectsCount > 0
                              ? `${todayDiaryCount} / ${totalSubjectsCount} subjects logged`
                              : `Logged today: ${todayDiaryCount}`}
                          </span>
                        </div>
                      </div>
                      {isAttLocked ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 shrink-0">
                          <Lock className="h-2.5 w-2.5" /> Marked
                        </span>
                      ) : isLiveQr ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800 shrink-0">
                          <QrCode className="h-2.5 w-2.5" /> Live QR
                        </span>
                      ) : isUnlocked ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800 shrink-0">
                          <Clock className="h-2.5 w-2.5" /> Unlocked
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild size="sm" variant="outline" className="flex-1 min-h-[44px] text-xs font-semibold rounded-xl">
                        <Link to={`/teacher/attendance?classId=${encodeURIComponent(cid)}`}>Attendance</Link>
                      </Button>
                      <Button asChild size="sm" className="flex-1 min-h-[44px] text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white">
                        <Link to={`/teacher/diary?classId=${encodeURIComponent(cid)}`}>Add Diary</Link>
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Submitted Class Diaries</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Daily subject entries sent to Principal for Parent release</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setIsDiaryPopupOpen(true)}
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold shrink-0"
            >
              + New Entry
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {recentDiaries.length === 0 ? (
              <div className="col-span-full py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                No Class Diary entries submitted yet. Click &quot;Write Class Diary&quot; to begin.
              </div>
            ) : (
              recentDiaries.map((hw) => {
                const isApproved = hw.approvalStatus === 'approved' || hw.publishedToParents;
                const isRejected = hw.approvalStatus === 'rejected';
                const hwExtra = hw as Homework & { rejectionReason?: string; reviewNote?: string };
                const rejectionReason = (hwExtra.rejectionReason || hwExtra.reviewNote || '').trim();
                const formattedClassLabel = hw.className
                  ? hw.className.startsWith('Class ')
                    ? hw.className
                    : `Class ${hw.className}`
                  : 'Class';
                return (
                  <div
                    key={hw.id}
                    className={
                      isRejected
                        ? 'p-4 rounded-xl bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800/70 flex flex-col justify-between gap-2.5 min-w-0'
                        : 'p-4 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 flex flex-col justify-between gap-2.5 min-w-0'
                    }
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 max-w-full truncate">
                          {hw.subject}
                        </span>
                        <span
                          className={
                            isApproved
                              ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 shrink-0'
                              : isRejected
                              ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800 shrink-0'
                              : 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 shrink-0'
                          }
                        >
                          {isApproved
                            ? 'Sent to Parents'
                            : isRejected
                            ? 'Rejected / Needs Revision'
                            : 'Pending Principal'}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1 break-words">{hw.title}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-1 break-words">{hw.aiSummary || hw.description}</p>
                      {isRejected && (
                        <div className="mt-2 p-2 rounded-lg bg-rose-100/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-rose-800 dark:text-rose-200 break-words">
                            {rejectionReason
                              ? `Note: ${rejectionReason}`
                              : 'Returned by Principal — please edit and resubmit.'}
                          </span>
                          <Link
                            to={`/teacher/diary?classId=${encodeURIComponent(hw.classId)}&editId=${encodeURIComponent(hw.id)}`}
                            className="text-[11px] font-bold text-rose-700 dark:text-rose-300 underline shrink-0"
                          >
                            Revise &rarr;
                          </Link>
                        </div>
                      )}
                    </div>
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="truncate">{formattedClassLabel}</span>
                      <span className="font-mono shrink-0">{getDiaryEntryDate(hw) || '—'}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Class Diary Class Picker Popup */}
      <AppModal
        isOpen={isDiaryPopupOpen}
        onClose={() => setIsDiaryPopupOpen(false)}
        title="Select Class for Class Diary"
        subtitle="Click a class to enter Subject, Title, Details, File & Picture (Gemini AI Summary)"
        maxWidth="lg"
      >
        <div className="space-y-3">
          {uniqueClasses.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No classes found yet. Ask Admin to create classes first.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {uniqueClasses.map((cls) => {
                const cid = cls.classId || cls.id;
                const isAttLocked = todayAttendanceIds.has(cid);
                const isLiveQr = !isAttLocked && liveQrTodayIds.has(cid);
                const isUnlocked = !isAttLocked && !isLiveQr && unlockedTodayIds.has(cid);
                const todayDiaryCount = todayDiaryCountByClass.get(cid) || 0;
                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => {
                      setIsDiaryPopupOpen(false);
                      navigate(`/teacher/diary?classId=${encodeURIComponent(cid)}`);
                    }}
                    className="min-h-[44px] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-emerald-400 dark:hover:border-emerald-600 bg-slate-50/70 dark:bg-slate-800/40 text-left transition-all flex items-center justify-between gap-3 group"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <p className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 break-words">
                        Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span>{cls.studentCount || 0} Students</span>
                        <span
                          className={
                            todayDiaryCount > 0
                              ? 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800 font-semibold'
                              : 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 font-medium'
                          }
                        >
                          <BookOpen className="h-3 w-3" /> {todayDiaryCount} {todayDiaryCount === 1 ? 'diary' : 'diaries'} today
                        </span>
                        {isAttLocked ? (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                            <Lock className="h-3 w-3" /> Attendance Done
                          </span>
                        ) : isLiveQr ? (
                          <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-semibold">
                            <QrCode className="h-3 w-3" /> Live QR
                          </span>
                        ) : isUnlocked ? (
                          <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 font-semibold">
                            <Clock className="h-3 w-3" /> Unlocked
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-slate-400 dark:text-slate-500 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </AppModal>
    </div>
  );
}
