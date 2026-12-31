import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  fetchAcademicReportFromRust, AcademicSummaryReport, exportToCSV,
} from '@/lib/rustReports';
import { getAllAttendance, getAllExamResults, getAllClasses, getAllUsers } from '@/lib/api';
import { AttendanceRecord, Class, ExamResult, User } from '@/types';
import { EVENTS, useEventListener } from '@/lib/events';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { Button } from '@/components/ui/button';
import { ReportTemplate } from '@/components/reports/ReportTemplate';
import {
  Printer, BarChart3, Users, BookOpen,
  GraduationCap, Download, RefreshCw, ShieldCheck, FileDown, Calendar, Award, FileText,
} from 'lucide-react';
import {
  isActiveTeacherUser,
  isTeacherAttendanceRecord,
} from '@/lib/attendance/teacherAttendanceEngine';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from 'sonner';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';
import { todayLocalYmd } from '@/lib/teacher/teacherScope';

type ReportTab = 'enrollment' | 'attendance' | 'exams' | 'a4';
const DEFAULT_SESSIONS = ['Mid Term 2026', 'Final Term 2026', 'Annual 2026'];

export function PrincipalReports() {
  const { activeTenant } = useAuth();
  const [report, setReport] = useState<AcademicSummaryReport | null>(null);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [examResults, setExamResults] = useState<ExamResult[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [activeTab, setActiveTab] = useState<ReportTab>('enrollment');
  const [selectedTerm, setSelectedTerm] = useState<string>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const [todayDate, setTodayDate] = useState(() => todayLocalYmd());
  const printActor = useMemo(() => resolveCurrentPrintActor(), []);
  const printedTimestamp = useMemo(() => new Date().toLocaleString('en-GB'), []);
  const docRef = useMemo(() => `ACAD-REP-${todayDate}`, [todayDate]);

  const loadReport = useCallback(async (preserveExisting = false) => {
    if (!preserveExisting) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }
    try {
      const [data, att, exams, cls, usrs] = await Promise.all([
        fetchAcademicReportFromRust(),
        getAllAttendance(),
        getAllExamResults(),
        getAllClasses(),
        getAllUsers(),
      ]);
      setReport(data);
      setAttendanceRecords(att.filter((rec) => !isTeacherAttendanceRecord(rec)));
      setExamResults(exams);
      setClasses(cls);
      setUsers(usrs);
    } catch {
      toast.error('Failed to load academic reports.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadReport(false);
  }, [loadReport]);

  useEventListener(EVENTS.USER_CHANGE, () => loadReport(true));
  useEventListener(EVENTS.CLASS_CHANGE, () => loadReport(true));
  useEventListener(EVENTS.HOMEWORK_CHANGE, () => loadReport(true));
  useEventListener(EVENTS.ATTENDANCE_CHANGE, () => loadReport(true));
  useEventListener(EVENTS.EXAM_RESULT_CHANGE, () => loadReport(true));

  // Midnight date-rollover listener on visibility/focus
  useEffect(() => {
    const checkRollover = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextToday = todayLocalYmd();
      if (nextToday !== todayDate) {
        setTodayDate(nextToday);
        loadReport(true);
      }
    };
    window.addEventListener('focus', checkRollover);
    document.addEventListener('visibilitychange', checkRollover);
    return () => {
      window.removeEventListener('focus', checkRollover);
      document.removeEventListener('visibilitychange', checkRollover);
    };
  }, [todayDate, loadReport]);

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

  const activeTeachers = useMemo(() => users.filter(isActiveTeacherUser), [users]);

  const activeStudentIds = useMemo(
    () => new Set(activeStudents.map((s) => s.id)),
    [activeStudents]
  );

  const alignedStats = useMemo(() => {
    const hwMap = new Map<string, number>();
    (report?.class_breakdown || []).forEach((c) => {
      hwMap.set(c.class_id, c.active_homework_count);
    });
    const classBreakdown = classes.map((cls) => ({
      class_id: cls.id,
      class_name: cls.name,
      section: cls.section || 'A',
      student_count: activeStudents.filter((s) => s.classId === cls.id).length,
      active_homework_count: hwMap.get(cls.id) ?? 0,
    }));
    return {
      totalStudents: activeStudents.length,
      activeStudents: activeStudents.length,
      totalTeachers: activeTeachers.length,
      totalClasses: classes.length,
      averageClassSize:
        classes.length > 0 ? Number((activeStudents.length / classes.length).toFixed(1)) : 0,
      classBreakdown,
    };
  }, [classes, activeStudents, activeTeachers, report]);

  const availableTerms = useMemo(() => {
    const set = new Set<string>(DEFAULT_SESSIONS);
    examResults.forEach((r) => {
      if (r.session?.trim()) set.add(r.session.trim());
    });
    return Array.from(set);
  }, [examResults]);

  const termFilteredExamResults = useMemo(() => {
    const activeOnly = examResults.filter((r) => activeStudentIds.has(r.studentId));
    if (selectedTerm === 'ALL') return activeOnly;
    const norm = selectedTerm.trim().toLowerCase();
    return activeOnly.filter((r) => (r.session || '').trim().toLowerCase() === norm);
  }, [examResults, selectedTerm, activeStudentIds]);

  // Class-wise Attendance Compliance (deduplicated deterministically per class + date)
  const attendanceSummaryRows = useMemo(() => {
    const sortByFreshness = (a: AttendanceRecord, b: AttendanceRecord) => {
      const ta = Date.parse(a.approvedAt || a.submittedAt || a.createdAt || '') || 0;
      const tb = Date.parse(b.approvedAt || b.submittedAt || b.createdAt || '') || 0;
      if (ta !== tb) return ta - tb;
      if ((a.isLocked ? 1 : 0) !== (b.isLocked ? 1 : 0)) {
        return (a.isLocked ? 1 : 0) - (b.isLocked ? 1 : 0);
      }
      return String(a.id || '').localeCompare(String(b.id || ''));
    };

    return classes.map((cls) => {
      const rawClsRecords = attendanceRecords
        .filter((a) => !isTeacherAttendanceRecord(a) && a.classId === cls.id && Boolean(a.date))
        .sort(sortByFreshness);

      // Dedupe same-day class registers so duplicate records never double-count attendance
      const byDate = new Map<string, AttendanceRecord>();
      rawClsRecords.forEach((rec) => {
        byDate.set(rec.date, rec);
      });
      const clsRecords = Array.from(byDate.values());
      const todayRec = byDate.get(todayDate);
      let presentOrLate = 0;
      let total = 0;
      clsRecords.forEach((rec) => {
        // Also dedupe duplicate student entries within the same day's register
        const studentStatus = new Map<string, string>();
        (rec.records || []).forEach((st) => {
          if (st?.studentId) studentStatus.set(st.studentId, st.status);
        });
        studentStatus.forEach((status) => {
          total += 1;
          if (status === 'present' || status === 'late') presentOrLate += 1;
        });
      });
      const rate = total > 0 ? Math.min(100, Math.round((presentOrLate / total) * 100)) : 0;
      const todayStatus = todayRec
        ? todayRec.isLocked === false
          ? 'In Progress'
          : 'Submitted'
        : 'Pending';
      return {
        classId: cls.id,
        className: `${cls.name} (${cls.section || 'A'})`,
        registersLogged: clsRecords.length,
        todayStatus,
        todayPresent: todayRec
          ? (todayRec.records || []).filter((r) => r.status === 'present' || r.status === 'late').length
          : 0,
        todayAbsent: todayRec ? (todayRec.records || []).filter((r) => r.status === 'absent').length : 0,
        rate,
      };
    });
  }, [classes, attendanceRecords, todayDate]);

  // Class-wise Exam Standings Summary (deduplicated per student to avoid multi-term double counting)
  const examSummaryRows = useMemo(() => {
    return classes.map((cls) => {
      const clsResults = termFilteredExamResults.filter((r) => r.classId === cls.id);

      const byStudent = new Map<
        string,
        { obtained: number; total: number; standing?: ExamResult['standing'] }
      >();
      clsResults.forEach((res) => {
        const tot = (res.exams || []).reduce(
          (s, ex) => s + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.totalMarks) : 0),
          0
        );
        const obt = (res.exams || []).reduce(
          (s, ex) => s + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.obtainedMarks) || 0 : 0),
          0
        );
        if (tot <= 0) return;
        const prev = byStudent.get(res.studentId) || {
          obtained: 0,
          total: 0,
          standing: res.standing,
        };
        byStudent.set(res.studentId, {
          obtained: prev.obtained + obt,
          total: prev.total + tot,
          standing: res.standing || prev.standing,
        });
      });

      const pcts: number[] = [];
      let promoted = 0;
      byStudent.forEach((entry) => {
        if (entry.total <= 0) return;
        const pct = Math.min(100, Math.max(0, (entry.obtained / entry.total) * 100));
        pcts.push(pct);
        // NEEDS BUSINESS DECISION: confirm unified pass threshold (33% vs 40% vs 50% standing rule).
        if (entry.standing) {
          if (entry.standing === 'PROMOTED') promoted += 1;
        } else if (pct >= 40) {
          promoted += 1;
        }
      });

      const avgPct =
        pcts.length > 0
          ? Math.min(100, pcts.reduce((a, b) => a + b, 0) / pcts.length).toFixed(1)
          : null;
      const passRate =
        pcts.length > 0 ? Math.min(100, Math.round((promoted / pcts.length) * 100)) : null;
      return {
        classId: cls.id,
        className: `${cls.name} (${cls.section || 'A'})`,
        evaluatedCount: pcts.length,
        avgPct,
        passRate,
      };
    });
  }, [classes, termFilteredExamResults]);

  const reportPayload = useMemo(() => {
    const tenantKey = activeTenant?.id ? `bls_school_name_${activeTenant.id}` : 'bls_school_name';
    const schoolName =
      activeTenant?.schoolName ||
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem(tenantKey) ||
          (!activeTenant?.id ? localStorage.getItem('bls_school_name') : null))) ||
      'BLS School System';
    const termSubtitle = selectedTerm === 'ALL' ? 'All Terms' : selectedTerm;
    return {
      title: 'Executive Academic Report',
      subtitle: `Institutional Academic Performance, Attendance Compliance & Exam Standings (${termSubtitle})`,
      docRef,
      schoolName,
      filename: `BLS_Executive_Academic_Report_${todayDate}.pdf`,
      printedBy: printActor.label,
      printedByName: printActor.name,
      printedByRole: printActor.roleLabel,
      printedAt: printedTimestamp,
      summary: [
        { label: 'Total Enrolled', value: alignedStats.totalStudents },
        { label: 'Active Scholars', value: alignedStats.activeStudents },
        { label: 'Faculty Members', value: alignedStats.totalTeachers },
        { label: 'Active Classrooms', value: alignedStats.totalClasses },
        { label: 'Avg Class Size', value: alignedStats.averageClassSize },
      ],
      sections: [
        {
          heading: 'Classroom Breakdown & Academic Load',
          headers: ['Classroom Name', 'Section', 'Enrolled Pupils', 'Active Assignments', 'Status'],
          rows: alignedStats.classBreakdown.map((c) => [
            c.class_name,
            c.section,
            `${c.student_count} Scholars`,
            `${c.active_homework_count} Tasks Active`,
            'Operational',
          ]),
        },
        {
          heading: 'Attendance Compliance Summary',
          headers: ['Class', 'Today Status', 'Today P / A', 'Registers Logged', 'Window Rate %'],
          rows: attendanceSummaryRows.map((row) => [
            row.className,
            row.todayStatus,
            row.todayStatus !== 'Pending' ? `${row.todayPresent} / ${row.todayAbsent}` : '—',
            row.registersLogged,
            row.registersLogged > 0 ? `${row.rate}%` : 'No Data',
          ]),
        },
        {
          heading: `Examination Standings Summary (${termSubtitle})`,
          headers: ['Class', 'Evaluated Candidates', 'Class Average %', 'Pass Rate %'],
          rows: examSummaryRows.map((row) => [
            row.className,
            row.evaluatedCount,
            row.avgPct !== null ? `${row.avgPct}%` : 'No Data',
            row.passRate !== null ? `${row.passRate}%` : 'No Data',
          ]),
        },
      ],
    };
  }, [activeTenant?.id, activeTenant?.schoolName, alignedStats, attendanceSummaryRows, examSummaryRows, selectedTerm, docRef, printActor, printedTimestamp, todayDate]);

  const activeTabHasExportRows = useMemo(() => {
    if (activeTab === 'attendance') return attendanceSummaryRows.length > 0;
    if (activeTab === 'exams') return examSummaryRows.length > 0;
    return alignedStats.classBreakdown.length > 0;
  }, [activeTab, attendanceSummaryRows.length, examSummaryRows.length, alignedStats.classBreakdown.length]);

  const handleExportCSV = () => {
    if (!report) return;
    if (!activeTabHasExportRows) {
      toast.warning('No rows available to export for this report tab.');
      return;
    }
    if (activeTab === 'attendance') {
      const headers = ['Class', 'Today Status', 'Today Present', 'Today Absent', 'Registers Logged', 'Attendance Rate %'];
      const rows = attendanceSummaryRows.map((r) => [
        r.className,
        r.todayStatus,
        r.todayPresent,
        r.todayAbsent,
        r.registersLogged,
        `${r.rate}%`,
      ]);
      exportToCSV(`attendance_compliance_${todayDate}.csv`, headers, rows);
      toast.success('Attendance Compliance CSV Exported');
      return;
    }
    if (activeTab === 'exams') {
      const headers = ['Class', 'Evaluated Candidates', 'Average Score %', 'Pass Rate %'];
      const rows = examSummaryRows.map((r) => [
        r.className,
        r.evaluatedCount,
        r.avgPct !== null ? `${r.avgPct}%` : 'No Data',
        r.passRate !== null ? `${r.passRate}%` : 'No Data',
      ]);
      exportToCSV(`exam_standings_summary_${todayDate}.csv`, headers, rows);
      toast.success('Exam Standings CSV Exported');
      return;
    }
    const headers = ['Class Name', 'Section', 'Enrolled Students', 'Active Assignments'];
    const rows = alignedStats.classBreakdown.map((c) => [
      c.class_name,
      c.section,
      c.student_count,
      c.active_homework_count,
    ]);
    exportToCSV(`academic_report_${todayDate}.csv`, headers, rows);
    toast.success('Academic Report CSV Exported');
  };

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadA4Pdf = async () => {
    if (!report) return;
    if (
      alignedStats.classBreakdown.length === 0 &&
      attendanceSummaryRows.length === 0 &&
      examSummaryRows.length === 0
    ) {
      toast.warning('No report data available to generate an A4 PDF.');
      return;
    }
    setIsDownloadingPdf(true);
    try {
      const downloaded = await downloadA4ReportViaPythonOrPrint(
        reportPayload,
        () => {
          toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
          handlePrint();
        }
      );

      if (downloaded) {
        toast.success('Executive Academic Report A4 PDF downloaded.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col gap-4 print:hidden">
        <div className="min-w-0 w-full">
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Academic Reports
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Enrollment, attendance compliance, and exam standings.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 w-full">
          <select
            aria-label="Filter Exam Term / Session"
            value={selectedTerm}
            onChange={(e) => setSelectedTerm(e.target.value)}
            className="col-span-2 sm:col-span-1 min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
          >
            <option value="ALL">All Sessions / Terms</option>
            {availableTerms.map((term) => (
              <option key={term} value={term}>
                {term}
              </option>
            ))}
          </select>

          <Button
            variant="outline"
            onClick={() => loadReport(true)}
            disabled={isRefreshing}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isRefreshing && 'animate-spin')} />
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </Button>

          <Button
            variant="outline"
            disabled={!activeTabHasExportRows}
            onClick={handleExportCSV}
            title={!activeTabHasExportRows ? 'No data available to export' : 'Export current tab to CSV'}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 shrink-0" /> Export CSV
          </Button>

          <Button
            type="button"
            variant="outline"
            disabled={isDownloadingPdf || !report}
            onClick={() => void handleDownloadA4Pdf()}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-bold border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5"
          >
            <FileDown className="h-3.5 w-3.5 shrink-0" />
            <span>{isDownloadingPdf ? 'Generating...' : 'Download A4 PDF'}</span>
          </Button>

          <Button
            onClick={handlePrint}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-1.5"
          >
            <Printer className="h-3.5 w-3.5 shrink-0" /> Print Report
          </Button>
        </div>
      </div>

      {/* 4 Academic KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 print:hidden">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider">Students</span>
            <Users className="h-4 w-4 text-indigo-600 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white mt-2">
            {alignedStats.totalStudents}
          </h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider">Teachers</span>
            <GraduationCap className="h-4 w-4 text-emerald-600 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white mt-2">
            {alignedStats.totalTeachers}
          </h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider">Classes</span>
            <BookOpen className="h-4 w-4 text-blue-600 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white mt-2">
            {alignedStats.totalClasses}
          </h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
            <span className="text-[10px] sm:text-xs font-bold uppercase tracking-wider">Avg Class Size</span>
            <BarChart3 className="h-4 w-4 text-amber-600 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white mt-2">
            {alignedStats.averageClassSize}
          </h3>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto overscroll-x-contain pb-1 print:hidden">
        {[
          { id: 'enrollment' as const, label: 'Enrollment & Homework', icon: BookOpen },
          { id: 'attendance' as const, label: 'Attendance Compliance', icon: Calendar },
          { id: 'exams' as const, label: 'Exam Standings', icon: Award },
          { id: 'a4' as const, label: 'Official A4 Sheet', icon: FileText },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'shrink-0 px-3.5 min-h-[44px] h-auto py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all whitespace-nowrap',
              activeTab === tab.id
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-indigo-400'
            )}
          >
            <tab.icon className="h-3.5 w-3.5 shrink-0" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Enrollment & Homework */}
      {activeTab === 'enrollment' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-indigo-600 shrink-0" /> Classroom Breakdown &amp; Load
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              Generated: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
            </span>
          </div>

          <div className="md:hidden space-y-3">
            {alignedStats.classBreakdown.length > 0 ? (
              alignedStats.classBreakdown.map((c) => (
                <div
                  key={c.class_id}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="text-sm font-bold text-slate-900 dark:text-white truncate">{c.class_name}</span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                        {c.section}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                      Operational
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 text-xs">
                    <div className="min-w-0 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Enrolled Pupils</p>
                      <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">{c.student_count} Scholars</p>
                    </div>
                    <div className="min-w-0 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Active Assignments</p>
                      <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">{c.active_homework_count} Tasks</p>
                    </div>
                  </div>
                </div>
              ))
            ) : (
              <EmptyState
                topic="classes"
                icon={BookOpen}
                title="No Classes Registered Yet"
                description="Create classes in Class Roster to view classroom breakdown analytics."
                className="py-6"
              />
            )}
          </div>

          <div className="hidden md:block overflow-x-auto overscroll-x-contain rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                  <th className="p-3.5">Classroom Name</th>
                  <th className="p-3.5">Section</th>
                  <th className="p-3.5">Enrolled Pupils</th>
                  <th className="p-3.5">Active Assignments</th>
                  <th className="p-3.5 text-right">Academic Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
                {alignedStats.classBreakdown.length > 0 ? (
                  alignedStats.classBreakdown.map((c) => (
                    <tr key={c.class_id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                      <td className="p-3.5 font-bold text-slate-900 dark:text-white">{c.class_name}</td>
                      <td className="p-3.5">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                          {c.section}
                        </span>
                      </td>
                      <td className="p-3.5 font-semibold text-slate-900 dark:text-slate-200">{c.student_count} Scholars</td>
                      <td className="p-3.5 text-slate-600 dark:text-slate-300">{c.active_homework_count} Tasks Active</td>
                      <td className="p-3.5 text-right">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                          Operational
                        </span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="p-4">
                      <EmptyState
                        topic="classes"
                        icon={BookOpen}
                        title="No Classes Registered Yet"
                        description="Create classes in Class Roster to view classroom breakdown analytics."
                        className="py-6"
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Attendance Compliance */}
      {activeTab === 'attendance' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
              <Calendar className="h-4 w-4 text-emerald-600 shrink-0" /> Attendance Compliance Summary ({todayDate})
            </h2>
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              {attendanceSummaryRows.filter((r) => r.todayStatus === 'Submitted').length} / {attendanceSummaryRows.length} submitted today
            </span>
          </div>

          <div className="md:hidden space-y-3">
            {attendanceSummaryRows.length === 0 ? (
              <EmptyState topic="attendance" icon={Calendar} title="No Classes Found" description="Add classrooms to track attendance compliance." />
            ) : (
              attendanceSummaryRows.map((row) => (
                <div key={row.classId} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">{row.className}</span>
                    <span className={cn(
                      'px-2 py-0.5 rounded text-[10px] font-bold uppercase border shrink-0',
                      row.todayStatus === 'Submitted'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : row.todayStatus === 'In Progress'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300'
                        : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                    )}>
                      {row.todayStatus}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs text-center">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] text-slate-500 uppercase">Today P/A</p>
                      <p className="font-bold text-slate-900 dark:text-white">{row.todayStatus !== 'Pending' ? `${row.todayPresent}/${row.todayAbsent}` : '—'}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] text-slate-500 uppercase">Registers</p>
                      <p className="font-bold text-slate-900 dark:text-white">{row.registersLogged}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] text-slate-500 uppercase">Rate</p>
                      <p className="font-bold text-emerald-600 dark:text-emerald-400">{row.registersLogged > 0 ? `${row.rate}%` : '—'}</p>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto overscroll-x-contain rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                  <th className="p-3.5">Classroom</th>
                  <th className="p-3.5">Today Status</th>
                  <th className="p-3.5">Today Present / Absent</th>
                  <th className="p-3.5">Registers Logged</th>
                  <th className="p-3.5 text-right">Window Rate %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
                {attendanceSummaryRows.map((row) => (
                  <tr key={row.classId} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                    <td className="p-3.5 font-bold text-slate-900 dark:text-white">{row.className}</td>
                    <td className="p-3.5">
                      <span className={cn(
                        'px-2 py-0.5 rounded text-[10px] font-bold uppercase border',
                        row.todayStatus === 'Submitted'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : row.todayStatus === 'In Progress'
                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300'
                          : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                      )}>
                        {row.todayStatus}
                      </span>
                    </td>
                    <td className="p-3.5 font-mono text-slate-700 dark:text-slate-300">
                      {row.todayStatus !== 'Pending' ? `${row.todayPresent} P / ${row.todayAbsent} A` : '—'}
                    </td>
                    <td className="p-3.5 text-slate-700 dark:text-slate-300">{row.registersLogged} days</td>
                    <td className="p-3.5 text-right font-bold text-emerald-600 dark:text-emerald-400">
                      {row.registersLogged > 0 ? `${row.rate}%` : 'No Data'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Exam Standings */}
      {activeTab === 'exams' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
              <Award className="h-4 w-4 text-amber-600 shrink-0" /> Examination Standings Summary
            </h2>
            <span className="text-xs font-semibold text-slate-500">
              {termFilteredExamResults.length} result record(s) ({selectedTerm === 'ALL' ? 'All Terms' : selectedTerm})
            </span>
          </div>

          <div className="md:hidden space-y-3">
            {examSummaryRows.length === 0 ? (
              <EmptyState topic="exams" icon={Award} title="No Classes Found" description="Record exam results to see standings summary." />
            ) : (
              examSummaryRows.map((row) => (
                <div key={row.classId} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">{row.className}</span>
                    <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                      {row.evaluatedCount} evaluated
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] text-slate-500 uppercase">Class Avg</p>
                      <p className="font-bold text-slate-900 dark:text-white">{row.avgPct !== null ? `${row.avgPct}%` : 'No Data'}</p>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                      <p className="text-[10px] text-slate-500 uppercase">Pass Rate</p>
                      <p className="font-bold text-emerald-600 dark:text-emerald-400">{row.passRate !== null ? `${row.passRate}%` : 'No Data'}</p>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto overscroll-x-contain rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                  <th className="p-3.5">Classroom</th>
                  <th className="p-3.5">Evaluated Candidates</th>
                  <th className="p-3.5">Class Average %</th>
                  <th className="p-3.5 text-right">Pass Rate (&gt;=40%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
                {examSummaryRows.map((row) => (
                  <tr key={row.classId} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                    <td className="p-3.5 font-bold text-slate-900 dark:text-white">{row.className}</td>
                    <td className="p-3.5 text-slate-700 dark:text-slate-300">{row.evaluatedCount} students</td>
                    <td className="p-3.5 font-bold text-indigo-600 dark:text-indigo-400">
                      {row.avgPct !== null ? `${row.avgPct}%` : 'No Data'}
                    </td>
                    <td className="p-3.5 text-right font-bold text-emerald-600 dark:text-emerald-400">
                      {row.passRate !== null ? `${row.passRate}%` : 'No Data'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Official ReportTemplate Wrapper (visible in A4 tab AND always during window.print()) */}
      <div className={cn(activeTab === 'a4' ? 'block' : 'hidden print:block')}>
        <ReportTemplate
          title="Executive Academic Report"
          subtitle="Institutional Academic Performance, Attendance Compliance & Exam Standings"
          docRef={docRef}
          reportData={reportPayload}
        >
          <div className="space-y-6 py-2 text-slate-900">
            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase">Total Enrolled</p>
                <p className="text-lg font-extrabold text-slate-900">{alignedStats.totalStudents}</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase">Active Scholars</p>
                <p className="text-lg font-extrabold text-emerald-700">{alignedStats.activeStudents}</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase">Teachers</p>
                <p className="text-lg font-extrabold text-slate-900">{alignedStats.totalTeachers}</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
                <p className="text-[10px] font-bold text-slate-500 uppercase">Classrooms</p>
                <p className="text-lg font-extrabold text-slate-900">{alignedStats.totalClasses}</p>
              </div>
            </div>

            {/* Section 1: Classroom Breakdown */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                1. Classroom Breakdown &amp; Homework Load
              </h3>
              <div className="overflow-x-auto overscroll-x-contain border border-slate-200 rounded-xl">
                <table className="min-w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Classroom</th>
                      <th className="py-2 px-3">Section</th>
                      <th className="py-2 px-3">Enrolled Pupils</th>
                      <th className="py-2 px-3 text-right">Active Homework</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {alignedStats.classBreakdown.map((c) => (
                      <tr key={c.class_id}>
                        <td className="py-2 px-3 font-bold">{c.class_name}</td>
                        <td className="py-2 px-3">{c.section}</td>
                        <td className="py-2 px-3">{c.student_count} Scholars</td>
                        <td className="py-2 px-3 text-right">{c.active_homework_count} Tasks</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Section 2: Attendance Compliance */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                2. Attendance Compliance ({todayDate})
              </h3>
              <div className="overflow-x-auto overscroll-x-contain border border-slate-200 rounded-xl">
                <table className="min-w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Class</th>
                      <th className="py-2 px-3">Today</th>
                      <th className="py-2 px-3">P / A</th>
                      <th className="py-2 px-3 text-right">Window Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {attendanceSummaryRows.map((r) => (
                      <tr key={r.classId}>
                        <td className="py-2 px-3 font-bold">{r.className}</td>
                        <td className="py-2 px-3">{r.todayStatus}</td>
                        <td className="py-2 px-3 font-mono">{r.todayStatus !== 'Pending' ? `${r.todayPresent}/${r.todayAbsent}` : '—'}</td>
                        <td className="py-2 px-3 text-right font-bold">{r.registersLogged > 0 ? `${r.rate}%` : 'No Data'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Section 3: Exam Standings */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                3. Examination Standings Summary
              </h3>
              <div className="overflow-x-auto overscroll-x-contain border border-slate-200 rounded-xl">
                <table className="min-w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Class</th>
                      <th className="py-2 px-3">Evaluated</th>
                      <th className="py-2 px-3">Class Avg</th>
                      <th className="py-2 px-3 text-right">Pass Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {examSummaryRows.map((r) => (
                      <tr key={r.classId}>
                        <td className="py-2 px-3 font-bold">{r.className}</td>
                        <td className="py-2 px-3">{r.evaluatedCount}</td>
                        <td className="py-2 px-3 font-bold">{r.avgPct !== null ? `${r.avgPct}%` : 'No Data'}</td>
                        <td className="py-2 px-3 text-right font-bold">{r.passRate !== null ? `${r.passRate}%` : 'No Data'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </ReportTemplate>
      </div>

      {/* Audit Footer (Screen Only) */}
      <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 print:hidden">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="h-4 w-4 text-indigo-600 shrink-0" />
          <span>Prepared by {printActor.label}</span>
        </div>
        <span className="font-mono text-[11px] shrink-0">{printedTimestamp}</span>
      </div>
    </div>
  );
}
