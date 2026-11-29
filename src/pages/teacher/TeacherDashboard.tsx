import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, TeacherClass, Homework } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getHomeworkByTeacher,
  getAllUsers,
  getAllAttendance,
} from '../../lib/api';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Users,
  Calendar,
  Lock,
  ChevronRight,
} from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { EVENTS, useEventListener } from '../../lib/events';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';

export function TeacherDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [assignedClasses, setAssignedClasses] = useState<(Class & Partial<TeacherClass> & { studentCount?: number })[]>([]);
  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [todayAttendanceIds, setTodayAttendanceIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [isDiaryPopupOpen, setIsDiaryPopupOpen] = useState(false);

  const fetchData = useCallback(async () => {
    if (!user) return;
    setIsLoading(true);
    try {
      const todayStr = new Date().toLocaleDateString('en-CA');
      const [tClasses, allClasses, myDiaries, allUsers, allAtt] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getHomeworkByTeacher(user.id),
        getAllUsers(),
        getAllAttendance(),
      ]);

      let mappedClasses = tClasses
        .map((tc) => {
          const c = allClasses.find((cls) => cls.id === tc.classId);
          const studentCount = allUsers.filter((u) => u.role === 'student' && u.classId === tc.classId).length;
          return { ...c, ...tc, studentCount } as Class & Partial<TeacherClass> & { studentCount: number };
        })
        .filter((c) => c.name);

      if (mappedClasses.length === 0 && allClasses.length > 0) {
        mappedClasses = allClasses.map((cls) => ({
          ...cls,
          classId: cls.id,
          subject: user.subjects?.[0] || 'General',
          studentCount: allUsers.filter((u) => u.role === 'student' && u.classId === cls.id).length,
        }));
      }

      const markedToday = new Set(
        allAtt.filter((a) => a.date === todayStr).map((a) => a.classId)
      );

      setTodayAttendanceIds(markedToday);
      setAssignedClasses(mappedClasses);
      setDiaries(myDiaries);
    } catch {
      toast.error('Failed to sync teacher dashboard.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchData);

  const uniqueClasses = useMemo(
    () => Array.from(new Map(assignedClasses.map((c) => [c.classId || c.id, c])).values()),
    [assignedClasses]
  );

  const pendingPrincipalCount = useMemo(
    () => diaries.filter((d) => d.approvalStatus === 'pending_principal').length,
    [diaries]
  );
  const approvedCount = useMemo(
    () => diaries.filter((d) => d.approvalStatus === 'approved' || d.publishedToParents).length,
    [diaries]
  );
  const recentDiaries = useMemo(
    () => [...diaries].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 6),
    [diaries]
  );

  const todayDiaryCountByClass = useMemo(() => {
    const todayStr = new Date().toLocaleDateString('en-CA');
    const counts = new Map<string, number>();
    diaries.forEach((d) => {
      const entryDate = d.diaryDate || (d.createdAt ? d.createdAt.split('T')[0] : '');
      if (entryDate === todayStr && d.classId) {
        counts.set(d.classId, (counts.get(d.classId) || 0) + 1);
      }
    });
    return counts;
  }, [diaries]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                Faculty Portal
              </span>
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                {uniqueClasses.length} Assigned Classes
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Teacher Classroom Hub
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm">
              Welcome back, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Mark daily class attendance and submit Class Diary entries to the Principal.
            </p>
          </div>

          {/* ONLY 2 Core Actions: Attendance + Class Diary */}
          <div className="flex flex-wrap gap-2 w-full md:w-auto">
            <Button
              asChild
              className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center gap-1.5"
            >
              <Link to="/teacher/attendance">
                <Calendar className="h-4 w-4" /> Mark Attendance
              </Link>
            </Button>
            <Button
              type="button"
              onClick={() => setIsDiaryPopupOpen(true)}
              className="h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm"
            >
              <BookOpen className="h-4 w-4" /> Class Diary
            </Button>
          </div>
        </div>
      </div>

      {/* 4 Focused Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">My Classes</p>
            <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{uniqueClasses.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Assigned classroom sections</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold">
            <Users className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Today Attendance</p>
            <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
              {todayAttendanceIds.size} / {uniqueClasses.length}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Classes marked today</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold">
            <Calendar className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Pending Principal</p>
            <h3 className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{pendingPrincipalCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Awaiting Principal approval</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold">
            <Clock className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Published Diaries</p>
            <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{approvedCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Approved &amp; sent to Parents</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* My Classrooms (Direct Attendance & Class Diary actions) + Recent Class Diaries */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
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
                return (
                  <div
                    key={`${cid}-${idx}`}
                    className="p-3.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                          <Users className="h-3 w-3" /> {cls.studentCount || 0} students
                        </div>
                      </div>
                      {isAttLocked && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 shrink-0">
                          <Lock className="h-2.5 w-2.5" /> Marked
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button asChild size="sm" variant="outline" className="flex-1 min-h-[40px] text-xs font-semibold rounded-xl">
                        <Link to={`/teacher/attendance?classId=${encodeURIComponent(cid)}`}>Attendance</Link>
                      </Button>
                      <Button asChild size="sm" className="flex-1 min-h-[40px] text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white">
                        <Link to={`/teacher/diary?classId=${encodeURIComponent(cid)}`}>Add Diary</Link>
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Submitted Class Diaries</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Daily subject entries sent to Principal for Parent release</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setIsDiaryPopupOpen(true)}
              className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold shrink-0"
            >
              + New Entry
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {recentDiaries.length === 0 ? (
              <div className="col-span-full py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                No Class Diary entries submitted yet. Click &quot;Class Diary&quot; to begin.
              </div>
            ) : (
              recentDiaries.map((hw) => {
                const isApproved = hw.approvalStatus === 'approved' || hw.publishedToParents;
                const formattedClassLabel = hw.className
                  ? hw.className.startsWith('Class ')
                    ? hw.className
                    : `Class ${hw.className}`
                  : 'Class';
                return (
                  <div
                    key={hw.id}
                    className="p-4 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                          {hw.subject}
                        </span>
                        <span
                          className={
                            isApproved
                              ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                              : 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          }
                        >
                          {isApproved ? 'Sent to Parents' : 'Pending Principal'}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white line-clamp-1">{hw.title}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-1">{hw.aiSummary || hw.description}</p>
                    </div>
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{formattedClassLabel}</span>
                      <span className="font-mono">{hw.diaryDate || new Date(hw.createdAt).toLocaleDateString()}</span>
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
                    <div className="space-y-1.5">
                      <p className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400">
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
                        {isAttLocked && (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                            <Lock className="h-3 w-3" /> Attendance Done
                          </span>
                        )}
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
