import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { User, Class, ExamResult } from '../../types';
import { getAllUsers, getAllClasses, getAllExamResults, getExamResultsByStudent } from '../../lib/api';
import { useEventListener } from '../../lib/events';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import { 
  Award, FileText, ChevronLeft, Printer, Search, 
  GraduationCap, BookOpen, CheckCircle2, AlertCircle, ArrowRight 
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';

interface StudentResultRow {
  id: string;
  name: string;
  schoolId: string;
  className: string;
  classId: string;
  status: string;
  rawStudent: User;
}

export function PrincipalExamResults() {
  const [students, setStudents] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [allExamResults, setAllExamResults] = useState<ExamResult[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<User | null>(null);
  const [studentResults, setStudentResults] = useState<ExamResult[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRecordLoading, setIsRecordLoading] = useState(false);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [u, c, r] = await Promise.all([
        getAllUsers(),
        getAllClasses(),
        getAllExamResults(),
      ]);
      setStudents(
        u.filter(
          (user) =>
            user.role === 'student' &&
            user.status !== 'inactive' &&
            (!user.studentLifecycleStatus || user.studentLifecycleStatus === 'Active')
        )
      );
      setClasses(c);
      setAllExamResults(r);
    } catch (error) {
      toast.error('Failed to load examination registry.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener('exam-results-change', fetchData);

  const handleSelectStudent = async (student: User) => {
    setSelectedStudent(student);
    setIsRecordLoading(true);
    try {
      const results = await getExamResultsByStudent(student.id);
      setStudentResults(results);
    } catch (error) {
      toast.error('Failed to fetch student examination transcript.');
      setStudentResults([]);
    } finally {
      setIsRecordLoading(false);
    }
  };

  const examKpis = useMemo(() => {
    const activeStudentIds = new Set(students.map((s) => s.id));
    const activeResults = allExamResults.filter((res) => activeStudentIds.has(res.studentId));
    if (activeResults.length === 0) {
      return { evaluatedCount: 0, averageScore: '0.0%', passRate: '0.0%', hasData: false };
    }
    const byStudent = new Map<string, { obtained: number; total: number }>();
    activeResults.forEach((res) => {
      const exams = res.exams || [];
      const resTotal = exams.reduce((sum, ex) => sum + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.totalMarks) : 0), 0);
      const resObtained = exams.reduce((sum, ex) => sum + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.obtainedMarks) || 0 : 0), 0);
      if (resTotal > 0) {
        const prev = byStudent.get(res.studentId) || { obtained: 0, total: 0 };
        byStudent.set(res.studentId, {
          obtained: prev.obtained + resObtained,
          total: prev.total + resTotal,
        });
      }
    });

    const percentages = Array.from(byStudent.values())
      .filter((v) => v.total > 0)
      .map((v) => (v.obtained / v.total) * 100);

    if (percentages.length === 0) {
      return { evaluatedCount: 0, averageScore: '0.0%', passRate: '0.0%', hasData: false };
    }

    const avg = percentages.reduce((sum, pct) => sum + pct, 0) / percentages.length;
    const passedCount = percentages.filter((pct) => pct >= 40).length;
    const passRate = (passedCount / percentages.length) * 100;

    return {
      evaluatedCount: percentages.length,
      averageScore: `${avg.toFixed(1)}%`,
      passRate: `${passRate.toFixed(1)}%`,
      hasData: true,
    };
  }, [allExamResults, students]);

  const combinedExams = useMemo(() => {
    return studentResults.flatMap((r) =>
      (r.exams || []).map((exam) => ({
        ...exam,
        session: r.session,
      }))
    );
  }, [studentResults]);

  const reportDocRef = useMemo(() => {
    if (!selectedStudent) return '';
    return `RES-${selectedStudent.id.substring(0, 4).toUpperCase()}-${Date.now().toString().slice(-6)}`;
  }, [selectedStudent]);

  const calculateTotal = () => {
    if (combinedExams.length === 0) {
      return { total: 0, obtained: 0, percentage: '0.0' };
    }
    const total = combinedExams.reduce(
      (sum, res) => sum + ((Number(res.totalMarks) || 0) > 0 ? Number(res.totalMarks) : 0),
      0
    );
    const obtained = combinedExams.reduce(
      (sum, res) => sum + ((Number(res.totalMarks) || 0) > 0 ? Number(res.obtainedMarks) || 0 : 0),
      0
    );
    const percentage = total > 0 ? (obtained / total) * 100 : 0;
    return { total, obtained, percentage: percentage.toFixed(1) };
  };

  // Table Data
  const tableData: StudentResultRow[] = useMemo(() => {
    return students.map((s) => {
      const cls = classes.find((c) => c.id === s.classId);
      return {
        id: s.id,
        name: s.name,
        schoolId: s.schoolId || 'ID',
        className: cls ? `Class ${cls.name} (${cls.section})` : 'Unassigned',
        classId: s.classId || '',
        status: s.status || 'active',
        rawStudent: s,
      };
    });
  }, [students, classes]);

  const classOptions = useMemo(() => {
    return classes.map((c) => ({
      label: `Class ${c.name} (${c.section})`,
      value: c.id,
    }));
  }, [classes]);

  const columns: Column<StudentResultRow>[] = [
    {
      header: 'Student Name & ID',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
            {(row.name || '?').charAt(0)}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{row.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">{row.schoolId}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Enrolled Class',
      accessorKey: 'className',
      sortable: true,
      cell: (row) => (
        <span className="inline-flex items-center max-w-full px-2 py-0.5 rounded-md text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
          <BookOpen className="h-3 w-3 mr-1 text-slate-400 shrink-0" />
          <span className="truncate">{row.className}</span>
        </span>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      cell: (row) => (
        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 whitespace-nowrap">
          {row.status}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => handleSelectStudent(row.rawStudent)}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Award className="h-3.5 w-3.5 shrink-0" /> View Transcript
          </Button>
        </div>
      ),
    },
  ];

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
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 print:hidden">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Examination Standings &amp; Transcripts
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Review student grade results, subject performance cards, and official transcripts.
          </p>
        </div>

        {selectedStudent && (
          <Button
            variant="outline"
            onClick={() => setSelectedStudent(null)}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 flex items-center justify-center gap-1.5 w-full sm:w-auto"
          >
            <ChevronLeft className="h-4 w-4 shrink-0" /> Back to Student Roster
          </Button>
        )}
      </div>

      {!selectedStudent ? (
        <div className="space-y-6">
          {/* Metrics Row */}
          <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Candidates</p>
              <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{students.length}</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {examKpis.evaluatedCount} evaluated with exam records
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Average Score</p>
              <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                {examKpis.averageScore}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {examKpis.hasData ? `${examKpis.evaluatedCount} students evaluated` : 'No exam results recorded'}
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Class Sections</p>
              <h3 className="text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{classes.length}</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Evaluated classrooms</p>
            </div>

            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Pass Rate</p>
              <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
                {examKpis.passRate}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {examKpis.hasData ? 'Overall qualification (>= 40%)' : 'Awaiting exam submissions'}
              </p>
            </div>
          </div>

          {/* Master Students Data Table */}
          <DataTable
            data={tableData}
            columns={columns}
            searchPlaceholder="Search candidates by student name or UID..."
            searchKeys={['name', 'schoolId', 'className']}
            exportFilename="principal_exam_candidates"
            pageSize={10}
            filters={[
              {
                key: 'classId',
                label: 'Class Filter',
                options: classOptions,
              },
            ]}
          />
        </div>
      ) : (
        <div className="space-y-6">
          {isRecordLoading ? (
            <div className="flex flex-col items-center justify-center py-24 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mb-4" />
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                Compiling Academic Transcript...
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Responsive Mobile Summary & Transcript Card (replaces A4 sheet on phones) */}
              <div className="md:hidden print:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {selectedStudent.name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                      UID: {selectedStudent.schoolId || 'ID'}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                    {calculateTotal().percentage}% Overall
                  </span>
                </div>

                {combinedExams.length === 0 ? (
                  <div className="p-5 text-center rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2">
                    <AlertCircle className="h-8 w-8 text-amber-500 mx-auto" />
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                      No Examination Results Recorded
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      No verified subject marks have been entered for {selectedStudent.name} yet. Once teachers submit exam scores, the official transcript will appear here automatically.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="py-2 px-1.5 sm:p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 truncate">Obtained</p>
                        <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                          {calculateTotal().obtained}
                        </p>
                      </div>
                      <div className="py-2 px-1.5 sm:p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 truncate">Total</p>
                        <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                          {calculateTotal().total}
                        </p>
                      </div>
                      <div className="py-2 px-1.5 sm:p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400 truncate">Subjects</p>
                        <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                          {combinedExams.length}
                        </p>
                      </div>
                    </div>
                    <div className="space-y-1.5 pt-1">
                      {combinedExams.map((exam, idx) => {
                        const totalMarks = Number(exam.totalMarks) || 0;
                        const obtainedMarks = Number(exam.obtainedMarks) || 0;
                        const pass = totalMarks > 0 && obtainedMarks / totalMarks >= 0.4;
                        return (
                          <div
                            key={idx}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700 text-xs min-w-0"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-slate-900 dark:text-white truncate">
                                {exam.subject}
                              </div>
                              {exam.session && (
                                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                  {exam.session}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                                {obtainedMarks}/{totalMarks}
                              </span>
                              <span
                                className={cn(
                                  'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase',
                                  pass
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                    : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                )}
                              >
                                {pass ? 'Pass' : 'Retake'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <Button
                      type="button"
                      onClick={() => window.print()}
                      className="min-h-[44px] h-auto py-2.5 px-4 w-full rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2"
                    >
                      <Printer className="h-4 w-4 shrink-0" /> Print Official Transcript
                    </Button>
                  </>
                )}
              </div>

              <div className="hidden md:block print:block">
                <ReportTemplate
                  title="Official Academic Transcript"
                  subtitle={`${selectedStudent.name} (School UID: ${selectedStudent.schoolId || 'ID'})`}
                  docRef={reportDocRef}
                >
                  <div className="space-y-6 py-4 text-slate-900">
                    {combinedExams.length === 0 ? (
                      <div className="p-6 sm:p-10 text-center rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                        <AlertCircle className="h-10 w-10 text-amber-500 mx-auto" />
                        <h3 className="text-sm font-bold text-slate-900">
                          No Examination Results Recorded
                        </h3>
                        <p className="text-xs text-slate-600 max-w-md mx-auto">
                          No verified subject marks have been entered for {selectedStudent.name} yet. Once teachers submit exam scores, the official transcript will appear here automatically.
                        </p>
                      </div>
                    ) : (
                      <>
                        {/* 3 Metric Badges */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center">
                            <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Obtained Marks</p>
                            <h3 className="text-2xl font-bold text-slate-900 mt-1">
                              {calculateTotal().obtained}
                            </h3>
                          </div>

                          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center">
                            <p className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Total Marks</p>
                            <h3 className="text-2xl font-bold text-slate-900 mt-1">
                              {calculateTotal().total}
                            </h3>
                          </div>

                          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
                            <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
                              Overall Percentage
                            </p>
                            <h3 className="text-2xl font-bold text-emerald-700 mt-1">
                              {calculateTotal().percentage}%
                            </h3>
                          </div>
                        </div>

                        {/* Subject-Wise Table */}
                        <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
                          <table className="min-w-full divide-y divide-slate-200 text-xs text-left text-slate-900">
                            <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                              <tr>
                                <th className="px-3 sm:px-4 py-3 font-semibold whitespace-nowrap">Subject Title</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-center whitespace-nowrap">Obtained</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-center whitespace-nowrap">Total</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-right whitespace-nowrap">Result Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-medium bg-white">
                              {combinedExams.map((exam, idx) => {
                                const totalMarks = Number(exam.totalMarks) || 0;
                                const obtainedMarks = Number(exam.obtainedMarks) || 0;
                                const pass = totalMarks > 0 && (obtainedMarks / totalMarks) >= 0.4;
                                return (
                                  <tr key={idx} className="hover:bg-slate-50/70">
                                    <td className="px-3 sm:px-4 py-3 font-bold text-slate-900 whitespace-nowrap">
                                      <div>{exam.subject}</div>
                                      {exam.session && (
                                        <div className="text-[10px] font-normal text-slate-500">{exam.session}</div>
                                      )}
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 text-center font-semibold text-slate-800 whitespace-nowrap">
                                      {obtainedMarks}
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 text-center text-slate-600 whitespace-nowrap">{totalMarks}</td>
                                    <td className="px-3 sm:px-4 py-3 text-right whitespace-nowrap">
                                      <span
                                        className={cn(
                                          'px-2 py-0.5 rounded text-[10px] font-bold uppercase border',
                                          pass
                                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                            : 'bg-rose-50 text-rose-700 border-rose-200'
                                        )}
                                      >
                                        {pass ? 'Passed' : 'Retake Required'}
                                      </span>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Footer Declaration */}
                        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 italic">
                          This official academic transcript is electronically generated by the Principal Office of BLS School. It reflects all verified term examination scores for the current academic session.
                        </div>
                      </>
                    )}
                  </div>
                </ReportTemplate>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
