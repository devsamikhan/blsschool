import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { 
  fetchAcademicReportFromRust, AcademicSummaryReport, exportToCSV 
} from '@/lib/rustReports';
import { EVENTS, useEventListener } from '@/lib/events';
import { Button } from '@/components/ui/button';
import { 
  Printer, BarChart3, Users, BookOpen, 
  GraduationCap, Download, RefreshCw, ShieldCheck, Sparkles, FileDown 
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from 'sonner';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';

export function PrincipalReports() {
  const [report, setReport] = useState<AcademicSummaryReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const loadReport = useCallback(async (preserveExisting = false) => {
    if (!preserveExisting) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }
    try {
      const data = await fetchAcademicReportFromRust();
      setReport(data);
    } catch {
      toast.error('Failed to compute academic report from Rust core.');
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

  const handleExportCSV = () => {
    if (!report) return;
    const headers = ['Class Name', 'Section', 'Enrolled Students', 'Active Assignments'];
    const rows = report.class_breakdown.map((c) => [
      c.class_name,
      c.section,
      c.student_count,
      c.active_homework_count,
    ]);
    exportToCSV(`academic_report_${new Date().toLocaleDateString('en-CA')}.csv`, headers, rows);
    toast.success('Academic Report CSV Exported');
  };

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadA4Pdf = async () => {
    if (!report) return;
    setIsDownloadingPdf(true);
    try {
      const schoolName =
        (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
        'BLS School System';
      const downloaded = await downloadA4ReportViaPythonOrPrint(
        {
          title: 'Executive Academic Report',
          subtitle: 'Institutional Academic Performance, Faculty Loads & Classroom Analytics',
          docRef: `ACAD-REP-${new Date().toISOString().slice(0, 10)}`,
          schoolName,
          filename: `BLS_Executive_Academic_Report_${new Date().toISOString().slice(0, 10)}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt: printedTimestamp,
          summary: [
            { label: 'Total Enrolled', value: report.total_students || 0 },
            { label: 'Active Scholars', value: report.active_students || 0 },
            { label: 'Faculty Members', value: report.total_teachers || 0 },
            { label: 'Active Classrooms', value: report.total_classes || 0 },
            { label: 'Avg Class Size', value: report.average_class_size || 0 },
          ],
          sections: [
            {
              heading: 'Classroom Breakdown & Academic Load',
              headers: ['Classroom Name', 'Section', 'Enrolled Pupils', 'Active Assignments', 'Status'],
              rows: report.class_breakdown.map((c) => [
                c.class_name,
                c.section,
                `${c.student_count} Scholars`,
                `${c.active_homework_count} Tasks Active`,
                'Operational',
              ]),
            },
          ],
        },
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
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 print:hidden">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Executive Academic Report
            </h1>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 flex items-center gap-1 shrink-0">
              <Sparkles className="h-3 w-3" /> Rust Core Computed
            </span>
          </div>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Real-time local database analytics on academic performance, faculty loads, and class sizes.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
          <Button
            variant="outline"
            onClick={() => loadReport(true)}
            disabled={isRefreshing}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 flex-1 sm:flex-initial"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isRefreshing && 'animate-spin')} />
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </Button>

          <Button
            variant="outline"
            onClick={handleExportCSV}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 flex-1 sm:flex-initial"
          >
            <Download className="h-3.5 w-3.5 shrink-0" /> Export CSV
          </Button>

          <Button
            type="button"
            variant="outline"
            disabled={isDownloadingPdf || !report}
            onClick={() => void handleDownloadA4Pdf()}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-bold border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5 flex-1 sm:flex-initial"
          >
            <FileDown className="h-3.5 w-3.5 shrink-0" />
            <span>{isDownloadingPdf ? 'Generating PDF...' : 'Download A4 PDF'}</span>
          </Button>

          <Button
            onClick={handlePrint}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 w-full sm:w-auto"
          >
            <Printer className="h-3.5 w-3.5 shrink-0" /> Print Official Report
          </Button>
        </div>
      </div>

      {/* Print-Only Report Header */}
      <div className="hidden print:flex items-center justify-between border-b-2 border-slate-300 pb-4 mb-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">
            Executive Academic Report
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            BLS Institutional Academic Performance, Faculty Loads &amp; Classroom Analytics
          </p>
        </div>
        <div className="text-right text-xs text-slate-600 font-mono">
          <div className="font-bold">Printed By: {printActor.label}</div>
          <div>Printed: {printedTimestamp}</div>
          <div>
            Generated: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : new Date().toLocaleTimeString()}
          </div>
        </div>
      </div>

      {/* 4 Academic KPI Cards */}
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 print:grid-cols-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Total Enrolled</span>
            <Users className="h-4 w-4 text-indigo-600 shrink-0" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            {report?.total_students || 0}
          </h3>
          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
            {report?.active_students || 0} Active Scholars
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Faculty Members</span>
            <GraduationCap className="h-4 w-4 text-emerald-600 shrink-0" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            {report?.total_teachers || 0}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Assigned Teachers</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Active Classrooms</span>
            <BookOpen className="h-4 w-4 text-blue-600 shrink-0" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            {report?.total_classes || 0}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Academic Sections</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Avg Class Size</span>
            <BarChart3 className="h-4 w-4 text-amber-600 shrink-0" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            {report?.average_class_size || 0}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Pupils per classroom</p>
        </div>
      </div>

      {/* Class-wise Breakdown Table & Mobile Cards */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-indigo-600 shrink-0" /> Classroom Breakdown &amp; Load
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Generated: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
          </span>
        </div>

        {/* Mobile Stacked Summary Cards */}
        <div className="md:hidden print:hidden space-y-3">
          {report?.class_breakdown && report.class_breakdown.length > 0 ? (
            report.class_breakdown.map((c) => (
              <div
                key={c.class_id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {c.class_name}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                      {c.section}
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                    Operational
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 text-xs">
                  <div className="min-w-0 p-2 sm:p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                    <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Enrolled Pupils
                    </p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {c.student_count} Scholars
                    </p>
                  </div>
                  <div className="min-w-0 p-2 sm:p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700">
                    <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Active Assignments
                    </p>
                    <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                      {c.active_homework_count} Tasks Active
                    </p>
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

        {/* Desktop & Print Full Table */}
        <div className="hidden md:block print:block overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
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
              {report?.class_breakdown && report.class_breakdown.length > 0 ? (
                report.class_breakdown.map((c) => (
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

      {/* Official Institutional Verification Seal */}
      <div className="p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="h-4 w-4 text-indigo-600 shrink-0" />
          <span>BLS Institutional Academic Verification &bull; Local SQLite WAL Database</span>
        </div>
        <span className="font-mono text-[11px] shrink-0">
          Printed By: {printActor.label} &bull; {printedTimestamp} &bull; Audit Certified
        </span>
      </div>
    </div>
  );
}
