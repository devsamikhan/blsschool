import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, Homework, Submission, Announcement, FeeRecord } from '../../types';
import { 
  getClassById, getHomeworkByClass, getSubmissionsByStudent, 
  getAllAnnouncements, getAttendanceByClass, getFeeRecordsByStudent 
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { isAdvanceFeeRecord } from '../../lib/financeEngine';
import { 
  BookOpen, CheckCircle2, Clock, Calendar, 
  AlertTriangle, FileText, ArrowRight, ShieldCheck, 
  GraduationCap, Bell, Receipt, Award, Check 
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';

export function StudentDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [cls, setCls] = useState<Class | null>(null);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [attendancePercent, setAttendancePercent] = useState(100);
  const [pendingFees, setPendingFees] = useState(0);
  const [isLoading, setIsLoading] = useState(true);

  const fetchData = useCallback(async () => {
    if (!user || user.role !== 'student') {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const [c, h, s, a, att, f] = await Promise.all([
        user.classId ? getClassById(user.classId) : Promise.resolve(null),
        user.classId ? getHomeworkByClass(user.classId) : Promise.resolve([]),
        getSubmissionsByStudent(user.id),
        getAllAnnouncements(),
        user.classId ? getAttendanceByClass(user.classId) : Promise.resolve([]),
        getFeeRecordsByStudent(user.id),
      ]);

      setCls(c);
      setHomeworks(
        h.filter(
          (hw) =>
            !hw.approvalStatus ||
            hw.approvalStatus === 'approved' ||
            hw.publishedToParents === true
        )
      );
      setSubmissions(s);

      const now = Date.now();
      setAnnouncements(
        a
          .filter((ann) => {
            if (ann.isActive === false) return false;
            if (ann.expiresAt) {
              const expTime = new Date(ann.expiresAt).getTime();
              if (!Number.isNaN(expTime) && expTime < now) return false;
            }
            const roles = ann.targetRoles || [];
            const classes = ann.targetClasses || [];
            const roleAllowed =
              roles.length === 0 || roles.includes('all') || roles.includes('student');
            if (classes.length > 0 && !classes.includes('all')) {
              return Boolean(user.classId) && classes.includes(user.classId!) && roleAllowed;
            }
            return roles.includes('all') || roles.includes('student') || classes.includes('all');
          })
          .sort((x, y) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime())
      );

      let totalDays = 0;
      let presentDays = 0;
      att.forEach((record) => {
        if (record.classId === '__TEACHER_ATTENDANCE__') return;
        const myRecord = record.records.find((r) => r.studentId === user.id);
        if (myRecord) {
          totalDays++;
          if (myRecord.status === 'present' || myRecord.status === 'late') {
            presentDays++;
          }
        }
      });
      setAttendancePercent(totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 100);

      const pdFees = f.filter((fee) => {
        if (fee.isDeleted || isAdvanceFeeRecord(fee)) return false;
        const bal = fee.balance ?? Math.max(0, (fee.totalFee || 0) - (fee.paid || 0));
        return fee.status !== 'paid' && bal > 0;
      });
      const totalPending = pdFees.reduce(
        (sum, fee) => sum + (fee.balance ?? Math.max(0, (fee.totalFee || 0) - (fee.paid || 0))),
        0
      );
      setPendingFees(totalPending);
    } catch {
      toast.error('Failed to load student dashboard.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.SUBMISSION_CHANGE, fetchData);
  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, fetchData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchData);
  useEventListener(EVENTS.FEE_CHANGE, fetchData);

  const activeHomeworks = useMemo(() => homeworks.filter((h) => h.status === 'active'), [homeworks]);
  const pendingHomeworks = useMemo(
    () => activeHomeworks.filter((h) => !submissions.some((s) => s.homeworkId === h.id)),
    [activeHomeworks, submissions]
  );
  const recentChecked = useMemo(
    () =>
      submissions
        .filter((s) => s.status === 'checked' || s.status === 'returned')
        .sort((a, b) => new Date(b.checkedAt || b.submittedAt).getTime() - new Date(a.checkedAt || a.submittedAt).getTime())
        .slice(0, 4),
    [submissions]
  );

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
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
      {/* Clean Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 md:p-8 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4 sm:gap-6">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
              Class {cls?.name || '—'}{cls?.section ? ` (${cls.section})` : ''}
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Student Dashboard
          </h1>
          <p className="text-slate-600 dark:text-slate-400 font-medium text-xs sm:text-sm break-words">
            Welcome, <span className="font-bold text-slate-800 dark:text-slate-200">{user?.name}</span> ({user?.schoolId || 'STU-ID'}).
          </p>
        </div>

        {/* Quick Action Navigation Buttons */}
        <div className="flex flex-wrap gap-2 w-full md:w-auto">
          <Button
            asChild
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm"
          >
            <Link to="/student/homework">
              <BookOpen className="h-4 w-4 mr-1.5" /> Homework
            </Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-800"
          >
            <Link to="/student/fees">
              <Receipt className="h-4 w-4 mr-1.5" /> Fees
            </Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-800"
          >
            <Link to="/student/announcements">
              <Bell className="h-4 w-4 mr-1.5" /> Notices
            </Link>
          </Button>
        </div>
      </div>

      {/* 4 Summary Student Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className={cn(
          'p-3.5 sm:p-5 rounded-2xl border shadow-sm transition-all min-w-0',
          pendingHomeworks.length > 0
            ? 'bg-rose-50/30 border-rose-200 dark:bg-rose-950/20 dark:border-rose-900/40'
            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
        )}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Pending</span>
            <BookOpen className={cn('h-4 w-4 shrink-0', pendingHomeworks.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400')} />
          </div>
          <h3 className={cn('text-xl sm:text-2xl font-bold mt-2 tabular-nums', pendingHomeworks.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white')}>
            {pendingHomeworks.length}
          </h3>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Submitted</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-2 tabular-nums">{submissions.length}</h3>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Attendance</span>
            <Calendar className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          </div>
          <h3 className={cn('text-xl sm:text-2xl font-bold mt-2 tabular-nums', attendancePercent >= 75 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
            {attendancePercent}%
          </h3>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Fee Due</span>
            <Receipt className={cn('h-4 w-4 shrink-0', pendingFees > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')} />
          </div>
          <h3 className={cn('text-lg sm:text-2xl font-bold mt-2 tabular-nums truncate', pendingFees > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white')}>
            Rs {pendingFees.toLocaleString()}
          </h3>
        </div>
      </div>

      {/* Main 2-Column Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left Column: Pending Homework List */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/50 dark:bg-slate-800/40">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Active Homework Tasks</h2>
              <p className="text-xs text-slate-400 mt-0.5">Assignments requiring your submission</p>
            </div>
            <Button variant="outline" size="sm" asChild className="h-8 px-3 rounded-lg text-xs font-semibold">
              <Link to="/student/homework">View All</Link>
            </Button>
          </div>

          <div className="p-5 space-y-3 flex-1 lg:overflow-y-auto lg:max-h-[460px]">
            {pendingHomeworks.length === 0 ? (
              <div className="py-16 text-center">
                <Check className="h-10 w-10 text-emerald-500 mx-auto mb-2 bg-emerald-50 dark:bg-emerald-950/40 p-2 rounded-full" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">All Caught Up!</h3>
                <p className="text-xs text-slate-400 mt-1">You have submitted all assigned homework tasks.</p>
              </div>
            ) : (
              pendingHomeworks.map((hw) => {
                const isOverdue = new Date(hw.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);

                return (
                  <div
                    key={hw.id}
                    className={cn(
                      'p-4 rounded-xl border transition-all flex flex-col justify-between gap-3',
                      isOverdue
                        ? 'border-rose-200 bg-rose-50/20 dark:border-rose-900/40'
                        : 'border-slate-200 dark:border-slate-800 hover:border-indigo-500/40'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 inline-block mb-1">
                          {hw.subject}
                        </span>
                        <h4 className="text-sm font-bold text-slate-900 dark:text-white">{hw.title}</h4>
                        <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                          {hw.description}
                        </p>
                      </div>

                      <span
                        className={cn(
                          'px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0',
                          isOverdue
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                        )}
                      >
                        {isOverdue ? 'Overdue' : 'Pending'}
                      </span>
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                      <span className="text-[11px] text-slate-400 font-mono flex items-center gap-1">
                        <Calendar className="h-3 w-3" /> Due: {new Date(hw.dueDate).toLocaleDateString()}
                      </span>
                      <Button
                        size="sm"
                        onClick={() => navigate(`/student/homework/${hw.id}`)}
                        className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs"
                      >
                        Submit
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Graded Tasks & Notices */}
        <div className="space-y-6">
          {/* Recent Graded Assignments */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Graded Submissions</h2>
              <p className="text-xs text-slate-400 mt-0.5">Recently checked assignments by your faculty</p>
            </div>

            <div className="p-5 space-y-3">
              {recentChecked.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No graded submissions recorded yet.</p>
              ) : (
                recentChecked.map((sub) => {
                  const hw = homeworks.find((h) => h.id === sub.homeworkId);
                  return (
                    <div
                      key={sub.id}
                      className="p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center justify-between hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                          <CheckCircle2 className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 dark:text-white">{hw?.title || 'Homework'}</p>
                          <p className="text-[11px] text-slate-400">{hw?.subject || 'Subject'}</p>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-xs font-bold text-slate-900 dark:text-white font-mono">
                          {sub.marks ?? '—'} / {hw?.totalMarks || 10} Marks
                        </div>
                        <span className="text-[10px] text-emerald-600 font-bold uppercase">Evaluated</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* School Announcements */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/50 dark:bg-slate-800/40">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Classroom Circulars</h2>
                <p className="text-xs text-slate-400 mt-0.5">Important notices for your section</p>
              </div>
              <Button variant="outline" size="sm" asChild className="h-8 px-3 rounded-lg text-xs font-semibold">
                <Link to="/student/announcements">View Board</Link>
              </Button>
            </div>

            <div className="p-5 space-y-3">
              {announcements.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No active circulars at this moment.</p>
              ) : (
                announcements.slice(0, 3).map((ann) => (
                  <div key={ann.id} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-700/60 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">{ann.title}</span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {new Date(ann.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                      {ann.message}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
