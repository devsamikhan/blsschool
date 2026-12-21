import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  getAllUsers,
  getAllClasses,
  getAllExamResults,
  getAllAttendance,
  getAllHomework,
  getAllFeeRecords,
  getAllTeacherClasses,
} from '../../lib/api';
import { User, Class, ExamResult, AttendanceRecord, Homework, FeeRecord, TeacherClass } from '../../types';
import { EVENTS, useEventListener } from '../../lib/events';
import { AppModal } from '../../components/common/AppModal';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';
import { hasModuleEnabled } from '@/lib/saas/tenantManager';
import { listApprovalRequests } from '@/lib/security/rbacEngine';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, Cell,
} from 'recharts';
import {
  Users, GraduationCap, Award, BookOpen,
  TrendingUp, FileText, CheckCircle2, ArrowRight, ShieldCheck,
  Calendar, Lock, Clock, XCircle, ChevronRight, Megaphone, AlertTriangle, BookCheck,
  MessageCircle, UserX,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
} from '@/lib/whatsapp';
import { todayLocalYmd } from '@/lib/teacher/teacherScope';

function AcademicChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ value?: number; payload?: { students?: number; evaluated?: number } }>;
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0];
  return (
    <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 shadow-lg text-xs">
      <p className="font-bold text-slate-900 dark:text-white">{label}</p>
      <p className="text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
        Exam Avg: {item.value ?? 0}%
      </p>
      {typeof item.payload?.evaluated === 'number' && (
        <p className="text-slate-600 dark:text-slate-300 mt-0.5">
          {item.payload.evaluated} candidate{item.payload.evaluated === 1 ? '' : 's'} evaluated
        </p>
      )}
      {typeof item.payload?.students === 'number' && (
        <p className="text-slate-500 dark:text-slate-400 mt-0.5">
          {item.payload.students} enrolled student{item.payload.students === 1 ? '' : 's'}
        </p>
      )}
    </div>
  );
}

export function PrincipalDashboard() {
  const { user, activeTenant } = useAuth();
  const navigate = useNavigate();
  const feesEnabled = hasModuleEnabled('fees', activeTenant);
  const [users, setUsers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [examResults, setExamResults] = useState<ExamResult[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [selectedTerm, setSelectedTerm] = useState<string>('ALL');
  const [isAttendanceModalOpen, setIsAttendanceModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [todayDate, setTodayDate] = useState(() => todayLocalYmd());
  const [approvalTick, setApprovalTick] = useState(0);

  const fetchData = useCallback(async (silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      const [u, c, r, att, hw, fees, tcs] = await Promise.all([
        getAllUsers(),
        getAllClasses(),
        getAllExamResults(),
        getAllAttendance(),
        getAllHomework(),
        feesEnabled ? getAllFeeRecords() : Promise.resolve([] as FeeRecord[]),
        getAllTeacherClasses(),
      ]);
      setUsers(u);
      setClasses(c);
      setExamResults(r);
      setAttendanceRecords(att);
      setHomeworks(hw);
      setFeeRecords(fees);
      setTeacherClasses(tcs);
      setApprovalTick((t) => t + 1);
    } catch (error) {
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  }, [feesEnabled]);

  const fetchAttendanceOnly = useCallback(async () => {
    try {
      const att = await getAllAttendance();
      setAttendanceRecords(att);
    } catch (error) {
      console.error(error);
    }
  }, []);

  useEffect(() => {
    fetchData(false);
  }, [fetchData]);

  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchAttendanceOnly);
  useEventListener(EVENTS.HOMEWORK_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.FEE_CHANGE, () => {
    if (feesEnabled) fetchData(true);
  });
  useEventListener(EVENTS.EXAM_RESULT_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.USER_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.CLASS_CHANGE, () => fetchData(true));
  useEventListener(EVENTS.ACTIVITY_LOG_CHANGE, () => setApprovalTick((t) => t + 1));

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

  const pendingApprovalsCount = useMemo(() => {
    void approvalTick;
    return listApprovalRequests(activeTenant?.id ?? user?.tenantId).filter(
      (r) => r.status === 'pending'
    ).length;
  }, [activeTenant?.id, user?.tenantId, approvalTick]);

  const activeStudents = useMemo(
    () =>
      users.filter(
        (u) =>
          u.role === 'student' &&
          !u.isArchived &&
          u.status !== 'inactive' &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      ),
    [users]
  );

  const activeTeachers = useMemo(
    () => users.filter((u) => u.role === 'teacher' && !u.isArchived && u.status !== 'inactive'),
    [users]
  );

  const todayAttendanceSummary = useMemo(() => {
    const todayRecords = attendanceRecords.filter((a) => a.date === todayDate);
    const byClass = new Map<string, AttendanceRecord>();
    todayRecords.forEach((rec) => {
      if (!byClass.has(rec.classId)) {
        byClass.set(rec.classId, rec);
      }
    });

    let submittedCount = 0;
    let inProgressCount = 0;
    let totalPresent = 0;
    let totalLate = 0;
    let totalLeave = 0;
    let totalAbsent = 0;
    let rateDenominator = 0;

    const classRows = classes.map((cls) => {
      const rec = byClass.get(cls.id) || null;
      const recs = rec?.records || [];
      const present = recs.filter((r) => r.status === 'present').length;
      const late = recs.filter((r) => r.status === 'late').length;
      const leave = recs.filter((r) => r.status === 'leave').length;
      const absent = recs.filter((r) => r.status === 'absent').length;
      const enrolledCount = activeStudents.filter((s) => s.classId === cls.id).length;

      if (rec) {
        if (rec.isLocked !== false) {
          submittedCount += 1;
        } else {
          inProgressCount += 1;
        }
        totalPresent += present;
        totalLate += late;
        totalLeave += leave;
        totalAbsent += absent;
        rateDenominator += Math.max(enrolledCount, present + late + leave + absent);
      }
      return {
        cls,
        rec,
        present,
        late,
        leave,
        absent,
      };
    });

    const rate =
      rateDenominator > 0
        ? Math.round(((totalPresent + totalLate) / rateDenominator) * 100)
        : 0;
    const unsubmittedCount = Math.max(0, classes.length - submittedCount);

    return {
      submittedCount,
      inProgressCount,
      unsubmittedCount,
      totalPresent,
      totalLate,
      totalLeave,
      totalAbsent,
      rate,
      classRows,
    };
  }, [attendanceRecords, classes, activeStudents, todayDate]);

  // Diaries Readiness for Today (aligned with PrincipalDiaries allSubjectsCollected check)
  const diariesSummary = useMemo(() => {
    const unwrapId = (val: unknown, key: 'classId' | 'teacherId'): string => {
      if (typeof val === 'object' && val !== null) {
        const obj = val as Record<string, unknown>;
        return String(obj[key] ?? obj.id ?? '');
      }
      return typeof val === 'string' ? val : '';
    };

    const getRequiredSubjectsForClass = (cls: Class): string[] => {
      if (cls.subjects && cls.subjects.length > 0) {
        return cls.subjects;
      }
      const assignedSubs = teacherClasses
        .filter((tc) => unwrapId(tc.classId, 'classId') === cls.id && tc.subject && tc.subject !== 'All Subjects')
        .map((tc) => tc.subject);
      if (assignedSubs.length > 0) {
        return Array.from(new Set(assignedSubs));
      }
      return [...BLS_OFFICIAL_SUBJECTS];
    };

    let approvedAndSentClasses = 0;
    let pendingReviewClasses = 0;
    let missingDiaryClasses = 0;
    let pendingEntries = 0;

    classes.forEach((cls) => {
      const requiredSubjects = getRequiredSubjectsForClass(cls);
      const entries = homeworks.filter((hw) => {
        if (hw.classId !== cls.id || hw.approvalStatus === 'rejected') return false;
        const hwDate =
          hw.diaryDate ||
          (hw.createdAt && !Number.isNaN(Date.parse(hw.createdAt))
            ? todayLocalYmd(new Date(hw.createdAt))
            : hw.createdAt?.split('T')[0]);
        return hwDate === todayDate;
      });
      if (entries.length === 0) {
        missingDiaryClasses += 1;
        return;
      }
      const collectedSet = new Set(entries.map((hw) => hw.subject.trim().toLowerCase()));
      const missingCount = requiredSubjects.filter(
        (subj) => !collectedSet.has(subj.trim().toLowerCase())
      ).length;
      const allSubjectsCollected =
        requiredSubjects.length > 0 && missingCount === 0 && entries.length > 0;
      const unapproved = entries.filter(
        (hw) => hw.approvalStatus !== 'approved' || !hw.publishedToParents
      );
      if (allSubjectsCollected && unapproved.length === 0) {
        approvedAndSentClasses += 1;
      } else {
        pendingReviewClasses += 1;
        pendingEntries += unapproved.length;
      }
    });

    return {
      approvedAndSentClasses,
      pendingReviewClasses,
      missingDiaryClasses,
      unreadyClasses: Math.max(0, classes.length - approvedAndSentClasses),
      pendingEntries,
      totalClasses: classes.length,
    };
  }, [classes, homeworks, teacherClasses, todayDate]);

  // Attention Required Today: Unsubmitted Attendance (with teacher & WA), Pending Diaries, Repeat Absences (>= 3)
  const attentionFlags = useMemo(() => {
    const unwrapId = (val: unknown, key: 'classId' | 'teacherId'): string => {
      if (typeof val === 'object' && val !== null) {
        const obj = val as Record<string, unknown>;
        return String(obj[key] ?? obj.id ?? '');
      }
      return typeof val === 'string' ? val : '';
    };

    const unsubmittedClasses = todayAttendanceSummary.classRows
      .filter((row) => !row.rec || row.rec.isLocked === false)
      .map(({ cls }) => {
        const assignedTeacherIds = new Set<string>();
        teacherClasses.forEach((tc) => {
          if (unwrapId(tc.classId, 'classId') === cls.id) {
            const tid = unwrapId(tc.teacherId, 'teacherId');
            if (tid) assignedTeacherIds.add(tid);
          }
        });
        if (cls.teacherId) assignedTeacherIds.add(cls.teacherId);
        activeTeachers.forEach((t) => {
          if (t.classId === cls.id) assignedTeacherIds.add(t.id);
        });
        const matchedTeachers = activeTeachers.filter((t) => assignedTeacherIds.has(t.id));
        const teacherName =
          matchedTeachers.length > 0
            ? matchedTeachers.map((t) => t.name).join(', ')
            : 'Unassigned';
        let waDigits = '';
        for (const teacher of matchedTeachers) {
          for (const candidate of [teacher.whatsappPhone, teacher.phone]) {
            const digits = normalizeWaDigits(formatPkPhone(candidate) || candidate);
            if (digits) {
              waDigits = digits;
              break;
            }
          }
          if (waDigits) break;
        }
        return {
          cls,
          teacherName,
          waDigits,
        };
      });

    const activeStudentIds = new Set(activeStudents.map((s) => s.id));
    const [y, m, d] = todayDate.split('-').map(Number);
    const cutoffYmd = todayLocalYmd(new Date(y, m - 1, d - 29));
    const absentDatesByStudent = new Map<string, Set<string>>();
    attendanceRecords.forEach((rec) => {
      if (!rec.date || rec.date < cutoffYmd || rec.date > todayDate) return;
      (rec.records || []).forEach((st) => {
        if (st.status === 'absent' && activeStudentIds.has(st.studentId)) {
          let dates = absentDatesByStudent.get(st.studentId);
          if (!dates) {
            dates = new Set<string>();
            absentDatesByStudent.set(st.studentId, dates);
          }
          dates.add(rec.date);
        }
      });
    });

    const repeatAbsentees = activeStudents
      .filter((s) => (absentDatesByStudent.get(s.id)?.size || 0) >= 3)
      .map((s) => ({
        student: s,
        absences: absentDatesByStudent.get(s.id)?.size || 0,
      }))
      .sort((a, b) => b.absences - a.absences);

    return {
      unsubmittedClasses,
      repeatAbsentees,
      pendingDiaryClasses: diariesSummary.unreadyClasses,
      hasAnyFlag:
        unsubmittedClasses.length > 0 ||
        diariesSummary.unreadyClasses > 0 ||
        repeatAbsentees.length > 0,
    };
  }, [todayAttendanceSummary.classRows, teacherClasses, activeTeachers, activeStudents, attendanceRecords, diariesSummary.unreadyClasses, todayDate]);

  // Fee Defaulter Risk Summary
  const feeRiskSummary = useMemo(() => {
    const activeIds = new Set(activeStudents.map((s) => s.id));
    const defaulterBalances = new Map<string, number>();
    let totalBalance = 0;

    feeRecords.forEach((f) => {
      if (f.isDeleted) return;
      const bal = Number(f.balance) || 0;
      if (bal <= 0) return;
      if (activeIds.size > 0 && !activeIds.has(f.studentId)) return;
      totalBalance += bal;
      defaulterBalances.set(f.studentId, (defaulterBalances.get(f.studentId) || 0) + bal);
    });

    return {
      defaulterCount: defaulterBalances.size,
      totalBalance,
    };
  }, [feeRecords, activeStudents]);

  const studentsCount = activeStudents.length;
  const teachersCount = activeTeachers.length;

  const activeStudentClassMap = useMemo(() => {
    const map = new Map<string, string>();
    activeStudents.forEach((s) => map.set(s.id, s.classId));
    return map;
  }, [activeStudents]);

  const activeExamResults = useMemo(
    () =>
      examResults.filter((r) => {
        if (!activeStudentClassMap.has(r.studentId)) return false;
        const currentClassId = activeStudentClassMap.get(r.studentId);
        return !r.classId || !currentClassId || r.classId === currentClassId;
      }),
    [examResults, activeStudentClassMap]
  );

  const availableTerms = useMemo(() => {
    const set = new Set<string>();
    activeExamResults.forEach((r) => {
      if (r.session?.trim()) set.add(r.session.trim());
    });
    return Array.from(set);
  }, [activeExamResults]);

  const termFilteredResults = useMemo(() => {
    if (selectedTerm === 'ALL') return activeExamResults;
    return activeExamResults.filter((r) => (r.session || '').trim() === selectedTerm);
  }, [activeExamResults, selectedTerm]);

  const getExamResultPercentage = useCallback((r: ExamResult): number | null => {
    const exams = r.exams || [];
    const total = exams.reduce((acc, ex) => acc + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.totalMarks) : 0), 0);
    if (total <= 0) return null;
    const obtained = exams.reduce((acc, ex) => acc + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.obtainedMarks) || 0 : 0), 0);
    return (obtained / total) * 100;
  }, []);

  // Class Academic Averages (exclude classes without exam entries so they never appear as 0% failure)
  const { performanceData, classesWithoutExamData } = useMemo(() => {
    const chartRows: Array<{ name: string; score: number; students: number; evaluated: number }> = [];
    const missingNames: string[] = [];

    classes.forEach((cls) => {
      const clsPercentages = termFilteredResults
        .filter((r) => r.classId === cls.id)
        .map(getExamResultPercentage)
        .filter((pct): pct is number => pct !== null);

      const enrolledCount = activeStudents.filter((u) => u.classId === cls.id).length;
      if (clsPercentages.length === 0) {
        missingNames.push(`${cls.name} (${cls.section})`);
      } else {
        const avg = Math.round(clsPercentages.reduce((s, pct) => s + pct, 0) / clsPercentages.length);
        chartRows.push({
          name: `${cls.name} (${cls.section})`,
          score: avg,
          students: enrolledCount,
          evaluated: clsPercentages.length,
        });
      }
    });

    return { performanceData: chartRows, classesWithoutExamData: missingNames };
  }, [classes, termFilteredResults, activeStudents, getExamResultPercentage]);

  // Overall School Average
  const schoolAverage = useMemo(() => {
    const validPercentages = termFilteredResults
      .map(getExamResultPercentage)
      .filter((pct): pct is number => pct !== null);
    if (validPercentages.length === 0) return null;
    const totalPct = validPercentages.reduce((sum, pct) => sum + pct, 0);
    return Math.round(totalPct / validPercentages.length);
  }, [termFilteredResults, getExamResultPercentage]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col gap-4">
          <div className="space-y-1 min-w-0 w-full">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                Academic Leadership
              </span>
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" /> Principal Portal
              </span>
            </div>
            <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Principal Executive Desk
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm">
              Welcome, Principal <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Academic oversight, examination standings, and daily campus pulse.
            </p>
          </div>

          {/* Quick Actions Bar */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full">
            <Button
              type="button"
              onClick={() => setIsAttendanceModalOpen(true)}
              className="col-span-2 lg:col-span-1 min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm w-full lg:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              <Calendar className="h-4 w-4 mr-1.5 shrink-0" /> Today&apos;s Attendance ({todayAttendanceSummary.submittedCount}/{classes.length})
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-3 sm:px-4 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 w-full lg:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/principal/announcements">
                <Megaphone className="h-4 w-4 mr-1.5 shrink-0" /> Publish Announcement
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 w-full lg:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/principal/exam-results">
                <Award className="h-4 w-4 mr-1.5 text-slate-500 shrink-0" /> Exam Results
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 w-full lg:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/principal/classes">
                <BookOpen className="h-4 w-4 mr-1.5 text-slate-500 shrink-0" /> Class Roster
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 w-full lg:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/principal/reports">
                <FileText className="h-4 w-4 mr-1.5 text-slate-500 shrink-0" /> Academic Reports
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* 4 Core Academic Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Total Enrollment</p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{studentsCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Active scholars</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
            <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Teaching Faculty</p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-1">{teachersCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Active teachers</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold">
            <Users className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Active Classrooms</p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400 mt-1">{classes.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Class sections</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold">
            <BookOpen className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">School Exam Avg</p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
              {schoolAverage !== null ? `${schoolAverage}%` : '—'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {schoolAverage !== null ? 'Evaluated average' : 'No exam data yet'}
            </p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold">
            <Award className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>
      </div>

      {/* CEO Operational Pulse: Attendance Rate %, Diaries Readiness, Fee Defaulter Risk */}
      <div className={cn('grid grid-cols-1 gap-3 sm:gap-4', feesEnabled ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Today Attendance Rate (P+L)
                </span>
                {todayAttendanceSummary.inProgressCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    {todayAttendanceSummary.inProgressCount} live
                  </span>
                )}
                {todayAttendanceSummary.unsubmittedCount > 0 && classes.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                    {todayAttendanceSummary.unsubmittedCount} unsubmitted
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-2xl font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {todayAttendanceSummary.submittedCount > 0 || todayAttendanceSummary.inProgressCount > 0
                    ? `${todayAttendanceSummary.rate}%`
                    : 'Pending'}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  P: {todayAttendanceSummary.totalPresent} • L: {todayAttendanceSummary.totalLate} • LV: {todayAttendanceSummary.totalLeave} • A: {todayAttendanceSummary.totalAbsent}
                </span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Calendar className="h-5 w-5" />
            </div>
          </div>
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIsAttendanceModalOpen(true)}
              className="min-h-[44px] px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-bold inline-flex items-center gap-1 transition-colors"
            >
              Inspect Registers <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <Link
              to={todayAttendanceSummary.unsubmittedCount > 0 ? '/principal/attendance?filter=unsubmitted' : '/principal/attendance'}
              className="min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 inline-flex items-center gap-1"
            >
              {todayAttendanceSummary.unsubmittedCount > 0 ? 'Nudge Unsubmitted' : 'Attendance Hub'} <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Diaries Readiness
                </span>
                {diariesSummary.pendingEntries > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    {diariesSummary.pendingEntries} pending
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-extrabold tabular-nums text-indigo-600 dark:text-indigo-400">
                  {diariesSummary.approvedAndSentClasses} / {diariesSummary.totalClasses}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  Approved &amp; sent today
                </span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <BookCheck className="h-5 w-5" />
            </div>
          </div>
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <Link
              to="/principal/diaries"
              className="min-h-[44px] px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-xs font-bold inline-flex items-center gap-1 transition-colors"
            >
              Review &amp; Publish <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
              {diariesSummary.pendingReviewClasses} in review
            </span>
          </div>
        </div>

        {feesEnabled && (
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-center justify-between gap-3 min-w-0">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Fee Defaulter Risk
                </span>
                {feeRiskSummary.defaulterCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                    Action Needed
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-2xl font-extrabold tabular-nums text-rose-600 dark:text-rose-400">
                  {feeRiskSummary.defaulterCount}
                </span>
                <span className="text-xs font-semibold tabular-nums text-slate-600 dark:text-slate-300 truncate">
                  Rs. {feeRiskSummary.totalBalance.toLocaleString()} balance
                </span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
          </div>
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <Link
              to="/principal/reports"
              className="min-h-[44px] px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-xs font-bold inline-flex items-center gap-1 transition-colors"
            >
              Executive Reports <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/principal/students"
              className="min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-rose-600 inline-flex items-center gap-1"
            >
              Student Roster <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
        )}
      </div>

      {/* Attention Required Today Red-Flag Strip */}
      <div
        className={cn(
          'rounded-2xl border p-4 sm:p-5 shadow-sm space-y-3',
          attentionFlags.hasAnyFlag
            ? 'bg-rose-50/50 dark:bg-rose-950/15 border-rose-200 dark:border-rose-900/60'
            : 'bg-emerald-50/50 dark:bg-emerald-950/15 border-emerald-200 dark:border-emerald-900/60'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {attentionFlags.hasAnyFlag ? (
              <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            )}
            <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-900 dark:text-white">
              Attention Required Today
            </h2>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              ({todayDate})
            </span>
          </div>
          {!attentionFlags.hasAnyFlag && (
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              All attendance submitted, diaries sent &amp; zero repeat-absence alerts.
            </span>
          )}
        </div>

        {attentionFlags.hasAnyFlag && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* Flag 1: Unsubmitted Attendance Classes */}
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200/80 dark:border-rose-900/50 space-y-2.5 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" /> Unsubmitted Attendance
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  {attentionFlags.unsubmittedClasses.length}
                </span>
              </div>

              {attentionFlags.unsubmittedClasses.length === 0 ? (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  All class registers submitted today.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1 custom-scrollbar">
                  {attentionFlags.unsubmittedClasses.slice(0, 4).map(({ cls, teacherName, waDigits }) => {
                    const nudgeMsg = `Assalam-o-Alaikum ${teacherName}, please submit today's (${todayDate}) attendance register for Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''} on the BLS portal. — Principal Office`;
                    return (
                      <div
                        key={cls.id}
                        className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 text-[11px] min-w-0"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-slate-900 dark:text-white truncate">
                            Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                          </p>
                          <p className="text-slate-500 dark:text-slate-400 truncate">
                            {teacherName}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {waDigits && (
                            <a
                              href={buildWhatsAppUrls({ phone: waDigits, message: nudgeMsg }).primaryUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) =>
                                handleWhatsAppLinkClick(e, {
                                  phone: waDigits,
                                  message: nudgeMsg,
                                  recipientName: teacherName,
                                  requirePhone: true,
                                })
                              }
                              className="min-h-[44px] px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1"
                              title={getWhatsAppActionLabel(`Nudge ${teacherName} via`)}
                            >
                              <MessageCircle className="h-3.5 w-3.5 shrink-0" /> Nudge
                            </a>
                          )}
                          <Link
                            to={`/principal/attendance?classId=${encodeURIComponent(cls.id)}`}
                            className="min-h-[44px] px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500 font-semibold inline-flex items-center"
                          >
                            Open
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                  {attentionFlags.unsubmittedClasses.length > 4 && (
                    <Link
                      to="/principal/attendance?filter=unsubmitted"
                      className="block text-center text-[11px] font-bold text-amber-700 dark:text-amber-300 hover:underline pt-1"
                    >
                      +{attentionFlags.unsubmittedClasses.length - 4} more unsubmitted classes →
                    </Link>
                  )}
                </div>
              )}
            </div>

            {/* Flag 2: Pending Diary Classes */}
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200/80 dark:border-rose-900/50 flex flex-col justify-between gap-2.5 min-w-0">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <BookCheck className="h-3.5 w-3.5 text-indigo-600 shrink-0" /> Pending Diary Classes
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    {attentionFlags.pendingDiaryClasses}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                  {attentionFlags.pendingDiaryClasses === 0
                    ? 'All class diaries approved & published to parents today.'
                    : `${diariesSummary.pendingReviewClasses} class(es) awaiting Principal approval and ${diariesSummary.missingDiaryClasses} class(es) with no submissions yet.`}
                </p>
              </div>
              <Button
                asChild
                variant="outline"
                className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 w-full justify-center"
              >
                <Link to="/principal/diaries">
                  Open Diary Gatekeeper <ArrowRight className="h-3.5 w-3.5 ml-1.5 shrink-0" />
                </Link>
              </Button>
            </div>

            {/* Flag 3: Repeat Absent Students (>= 3 recent absences) */}
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200/80 dark:border-rose-900/50 flex flex-col justify-between gap-2.5 min-w-0">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <UserX className="h-3.5 w-3.5 text-rose-600 shrink-0" /> Repeat Absent Alert (&ge; 3x)
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                    {attentionFlags.repeatAbsentees.length}
                  </span>
                </div>
                {attentionFlags.repeatAbsentees.length === 0 ? (
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    No active students with 3+ recorded absences.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {attentionFlags.repeatAbsentees.slice(0, 3).map(({ student, absences }) => (
                      <span
                        key={student.id}
                        className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-700 dark:text-rose-300 truncate max-w-full"
                      >
                        {student.name} ({absences}x)
                      </span>
                    ))}
                    {attentionFlags.repeatAbsentees.length > 3 && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 self-center">
                        +{attentionFlags.repeatAbsentees.length - 3} more
                      </span>
                    )}
                  </div>
                )}
              </div>
              <Button
                asChild
                variant="outline"
                className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 w-full justify-center"
              >
                <Link to="/principal/attendance?tab=all_absent">
                  Review Absentees &amp; Notify <ArrowRight className="h-3.5 w-3.5 ml-1.5 shrink-0" />
                </Link>
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Academic Performance Chart */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Class-wise Academic Performance Index</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Average examination results score for classes with recorded marks
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
            {availableTerms.length > 0 && (
              <select
                aria-label="Filter exam chart by term"
                value={selectedTerm}
                onChange={(e) => setSelectedTerm(e.target.value)}
                className="min-h-[44px] h-11 flex-1 sm:flex-initial rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200 focus:ring-2 focus:ring-emerald-500"
              >
                <option value="ALL">All Exam Terms</option>
                {availableTerms.map((term) => (
                  <option key={term} value={term}>
                    {term}
                  </option>
                ))}
              </select>
            )}
            <div className="p-2.5 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded-xl shrink-0">
              <TrendingUp className="h-4 w-4" />
            </div>
          </div>
        </div>

        {performanceData.length === 0 ? (
          <EmptyState
            topic="exams"
            icon={TrendingUp}
            title="No Exam Marks Recorded Yet"
            description={
              selectedTerm === 'ALL'
                ? 'No classes have recorded examination scores yet. Enter or publish marks in Examination Standings to view class averages.'
                : `No exam scores found for "${selectedTerm}". Switch terms or record marks in Examination Standings.`
            }
            action={
              <Button
                asChild
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                <Link to="/principal/exam-results">Open Examination Standings</Link>
              </Button>
            }
            className="py-8"
          />
        ) : (
          <>
            <div className={cn('w-full', performanceData.length > 6 && 'overflow-x-auto scroll-touch pb-2')}>
              <div
                className="h-64 sm:h-72 w-full"
                style={
                  performanceData.length > 6
                    ? { minWidth: `${Math.max(460, performanceData.length * 64)}px` }
                    : undefined
                }
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={performanceData} margin={{ top: 10, right: 12, left: 0, bottom: 16 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" className="text-slate-200 dark:text-slate-800" />
                    <XAxis
                      dataKey="name"
                      axisLine={false}
                      tickLine={false}
                      angle={-40}
                      textAnchor="end"
                      height={68}
                      interval="preserveStartEnd"
                      tickFormatter={(value: string) => (value.length > 13 ? `${value.slice(0, 12)}…` : value)}
                      tick={{ fill: '#64748b', fontSize: 10 }}
                    />
                    <YAxis domain={[0, 100]} axisLine={false} tickLine={false} tick={{ fill: '#64748b', fontSize: 10 }} width={34} />
                    <Tooltip content={<AcademicChartTooltip />} cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }} />
                    <ReferenceLine
                      y={40}
                      stroke="#f59e0b"
                      strokeDasharray="4 4"
                      label={{
                        value: 'Pass 40%',
                        position: 'insideTopRight',
                        fill: '#d97706',
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    />
                    <Bar dataKey="score" radius={[6, 6, 0, 0]} maxBarSize={44}>
                      {performanceData.map((entry) => (
                        <Cell
                          key={entry.name}
                          fill={entry.score < 40 ? '#e11d48' : entry.score < 50 ? '#f59e0b' : '#059669'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600 inline-block" /> &ge; 50% Healthy
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-amber-500 inline-block" /> 40–49% Watchlist
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-rose-600 inline-block" /> &lt; 40% Below Pass Threshold
              </span>
            </div>

            {classesWithoutExamData.length > 0 && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                <span className="font-bold text-slate-700 dark:text-slate-200">No exam entries yet (excluded from avg):</span>
                {classesWithoutExamData.map((name) => (
                  <span
                    key={name}
                    className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium"
                  >
                    {name}
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Classroom Academic Standing & Principal Tools */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        {/* Class Overview Roster */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Classroom Standing Roster</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Academic breakdown by classroom section</p>
            </div>
            <Button asChild variant="ghost" size="sm" className="min-h-[44px] px-3 text-xs text-emerald-600 dark:text-emerald-400 shrink-0">
              <Link to="/principal/classes">View All</Link>
            </Button>
          </div>

          <div className="space-y-2">
            {classes.length === 0 ? (
              <EmptyState
                topic="classes"
                icon={BookOpen}
                title="No Classrooms Yet"
                description="Add classrooms in Class Roster to view enrollment standings here."
                className="py-6"
              />
            ) : (
              classes.slice(0, 5).map((cls) => {
                const count = activeStudents.filter((u) => u.classId === cls.id).length;
                return (
                  <div
                    key={cls.id}
                    className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 min-w-0"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-xs">
                        {(cls.name || '?').charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {cls.name} ({cls.section})
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{count} enrolled students</p>
                      </div>
                    </div>

                    <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0 whitespace-nowrap">
                      Grade {cls.name}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Quick Principal Administrative Oversight */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4 min-w-0">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Principal Administrative Oversight</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Direct shortcuts to key leadership modules</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Link
              to="/principal/approvals"
              className="sm:col-span-2 p-3.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/25 hover:bg-indigo-100/70 dark:hover:bg-indigo-950/40 transition-all flex items-center justify-between gap-3 group min-h-[56px] min-w-0"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="p-2 rounded-lg shrink-0 text-indigo-600 bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800">
                  <ShieldCheck className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition-colors">
                    Maker-Checker Approvals Queue
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                    Review concessions, payroll changes &amp; strike-off requests
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={cn(
                    'px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums border',
                    pendingApprovalsCount > 0
                      ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700'
                      : 'bg-white text-slate-600 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700'
                  )}
                >
                  {pendingApprovalsCount} Pending
                </span>
                <ChevronRight className="h-4 w-4 text-indigo-500 shrink-0" />
              </div>
            </Link>
            {[
              { title: 'Faculty Directory', desc: 'Manage teachers and subject specializations', href: '/principal/teachers', icon: Users, color: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-900/30' },
              { title: 'Student Records', desc: 'Browse all student profiles and classes', href: '/principal/students', icon: GraduationCap, color: 'text-blue-600 bg-blue-50 dark:bg-blue-900/30' },
              { title: 'Examination Standings', desc: 'Review submitted results and standings', href: '/principal/exam-results', icon: Award, color: 'text-amber-600 bg-amber-50 dark:bg-amber-900/30' },
              { title: 'Academic Diaries', desc: 'Monitor daily homework and lesson plans', href: '/principal/diaries', icon: BookOpen, color: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-900/30' },
            ].map((tool, idx) => (
              <Link
                key={idx}
                to={tool.href}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all flex items-start gap-3 group min-h-[56px] min-w-0"
              >
                <div className={cn('p-2 rounded-lg shrink-0', tool.color)}>
                  <tool.icon className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                    {tool.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5">{tool.desc}</p>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* Attendance Overview Popup Modal */}
      <AppModal
        isOpen={isAttendanceModalOpen}
        onClose={() => setIsAttendanceModalOpen(false)}
        title="Today's Attendance Overview"
        subtitle={`Live school-wide roll call status for ${todayDate}`}
        maxWidth="2xl"
      >
        <div className="space-y-5">
          {/* School-wide KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
              <p className="text-[10px] font-semibold text-slate-500 uppercase">Submitted</p>
              <p className="text-lg font-extrabold tabular-nums text-slate-900 dark:text-white mt-0.5">
                {todayAttendanceSummary.submittedCount} / {classes.length}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 min-w-0">
              <p className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase">
                Present
              </p>
              <p className="text-lg font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300 mt-0.5">
                {todayAttendanceSummary.totalPresent}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 min-w-0">
              <p className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 uppercase">
                Late
              </p>
              <p className="text-lg font-extrabold tabular-nums text-amber-700 dark:text-amber-300 mt-0.5">
                {todayAttendanceSummary.totalLate}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 min-w-0">
              <p className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 uppercase">
                Leave
              </p>
              <p className="text-lg font-extrabold tabular-nums text-sky-700 dark:text-sky-300 mt-0.5">
                {todayAttendanceSummary.totalLeave}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 min-w-0">
              <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 uppercase">
                Absent
              </p>
              <p className="text-lg font-extrabold tabular-nums text-rose-700 dark:text-rose-300 mt-0.5">
                {todayAttendanceSummary.totalAbsent}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 min-w-0">
              <p className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 uppercase">
                Rate (P+L)
              </p>
              <p className="text-lg font-extrabold tabular-nums text-indigo-700 dark:text-indigo-300 mt-0.5">
                {todayAttendanceSummary.submittedCount > 0 || todayAttendanceSummary.inProgressCount > 0
                  ? `${todayAttendanceSummary.rate}%`
                  : '—'}
              </p>
            </div>
          </div>

          {/* Class-by-Class Status */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              Classroom Submission Status — Click a class to inspect register
            </h4>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-64 overflow-y-auto custom-scrollbar">
              {todayAttendanceSummary.classRows.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">No classes found.</p>
              ) : (
                todayAttendanceSummary.classRows.map(({ cls, rec, present, late, leave, absent }) => {
                  const isLockedRec = Boolean(rec && rec.isLocked !== false);
                  const isUnlockedRec = Boolean(rec && rec.isLocked === false);
                  return (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => {
                      setIsAttendanceModalOpen(false);
                      navigate(`/principal/attendance?classId=${encodeURIComponent(cls.id)}`);
                    }}
                    className="w-full text-left px-3 sm:px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-xs min-h-[48px]"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-slate-900 dark:text-white truncate">
                        Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {isLockedRec
                          ? `Submitted${rec?.markedByName ? ` by ${rec.markedByName}` : ''}`
                          : isUnlockedRec
                          ? `In Progress / Unlocked${rec?.markedByName ? ` (${rec.markedByName})` : ''}`
                          : 'Awaiting teacher roll call'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
                      {rec ? (
                        <>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 font-bold">
                            <CheckCircle2 className="h-3 w-3" /> P: {present}
                          </span>
                          {late > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 font-bold">
                              L: {late}
                            </span>
                          )}
                          {leave > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300 font-bold">
                              LV: {leave}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 font-bold">
                            <XCircle className="h-3 w-3" /> A: {absent}
                          </span>
                          {isLockedRec ? (
                            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 text-[10px] font-bold">
                              <Lock className="h-2.5 w-2.5" /> Locked
                            </span>
                          ) : (
                            <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300 text-[10px] font-bold">
                              <Clock className="h-2.5 w-2.5" /> In Progress
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 text-[11px] font-bold border border-amber-200 dark:border-amber-800">
                          <Clock className="h-3 w-3" /> Pending
                        </span>
                      )}
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                    </div>
                  </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Prominent CTA */}
          <div className="pt-2 flex flex-col sm:flex-row justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsAttendanceModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center"
            >
              Close
            </Button>
            <Button
              type="button"
              onClick={() => {
                setIsAttendanceModalOpen(false);
                navigate('/principal/attendance');
              }}
              className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
            >
              Open Full Attendance &amp; Absentee Messaging →
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
