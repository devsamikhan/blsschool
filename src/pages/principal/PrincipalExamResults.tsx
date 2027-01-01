import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  AttendanceRecord,
  User,
  Class,
  ExamResult,
  ParentNotification,
} from '../../types';
import {
  getAllUsers,
  getAllClasses,
  getAllExamResults,
  getAllAttendance,
  getExamResultsByStudent,
  createExamResult,
  updateExamResult,
  deleteExamResult,
  createParentNotification,
} from '../../lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import { autoGrade } from '@/lib/grading';
import { updateActiveTenantMetadata, normalizeTenantId } from '@/lib/saas/tenantManager';
import { EVENTS, dispatchCustomEvent, useEventListener } from '../../lib/events';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import {
  Award, FileText, ChevronLeft, Printer,
  GraduationCap, BookOpen, CheckCircle2, AlertCircle, ArrowRight,
  Plus, Edit2, Lock, Unlock, FileDown, Trash2, Trophy, Share2, Table2, Save,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter, buildUserSearchFields } from '@/lib/search/smartSearch';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { BLS_OFFICIAL_SUBJECTS } from '@/lib/constants';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';

interface StudentResultRow {
  id: string;
  name: string;
  regNo: string;
  schoolId: string;
  fatherName: string;
  className: string;
  classId: string;
  status: string;
  percentage: number | null;
  classRank: string;
  standing: ExamResult['standing'] | null;
  subjectsCount: number;
  rawStudent: User;
}

interface SubjectMarkDraft {
  subject: string;
  obtainedMarks: string;
  totalMarks: string;
  isAbsent?: boolean;
}

const DEFAULT_SESSIONS = ['Mid Term 2026', 'Final Term 2026', 'Annual 2026'];
const EXAM_LOCKS_STORAGE_KEY = 'bls_exam_term_locks';

function calculateGrade(obtained: number, total: number): string {
  return autoGrade(obtained, total);
}

function capPercentage(pct: number): number {
  if (!Number.isFinite(pct) || pct < 0) return 0;
  return Math.min(100, pct);
}

function getStandingDisplay(standing: ExamResult['standing'] | null | undefined): {
  label: 'PROMOTED' | 'REVIEW' | 'HOLD';
  className: string;
} | null {
  if (!standing) return null;
  if (standing === 'PROMOTED') {
    return {
      label: 'PROMOTED',
      className:
        'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    };
  }
  if (standing === 'PROBATION') {
    return {
      label: 'REVIEW',
      className:
        'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    };
  }
  return {
    label: 'HOLD',
    className:
      'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  };
}

function readLockedTerms(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(EXAM_LOCKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

async function syncExamLocksToTenant(nextLocks: Record<string, boolean>): Promise<void> {
  try {
    localStorage.setItem(EXAM_LOCKS_STORAGE_KEY, JSON.stringify(nextLocks));
  } catch {
    // Ignore storage quota errors offline
  }
  await updateActiveTenantMetadata({ examTermLocks: nextLocks });
}

export function PrincipalExamResults() {
  const { user, activeTenant, refreshTenantConfig } = useAuth();
  const [students, setStudents] = useState<User[]>([]);
  const [parents, setParents] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [allExamResults, setAllExamResults] = useState<ExamResult[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<User | null>(null);
  const [studentResults, setStudentResults] = useState<ExamResult[]>([]);
  const [selectedTerm, setSelectedTerm] = useState<string>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [isRecordLoading, setIsRecordLoading] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  // Marks Entry Modal State
  const [viewMode, setViewMode] = useState<'roster' | 'matrix'>('roster');
  const [matrixClassId, setMatrixClassId] = useState('');
  const [matrixSession, setMatrixSession] = useState('Final Term 2026');
  const [matrixSubjects, setMatrixSubjects] = useState<Array<{ name: string; totalMarks: string }>>([]);
  const [matrixScores, setMatrixScores] = useState<Record<string, Record<string, string>>>({});
  const [matrixStandings, setMatrixStandings] = useState<Record<string, ExamResult['standing']>>({});
  const [newMatrixSubject, setNewMatrixSubject] = useState('');
  const [matrixSearch, setMatrixSearch] = useState('');
  const [isSavingMatrix, setIsSavingMatrix] = useState(false);

  const [isMarksModalOpen, setIsMarksModalOpen] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [marksStudentId, setMarksStudentId] = useState('');
  const [marksSession, setMarksSession] = useState('Final Term 2026');
  const [subjectDrafts, setSubjectDrafts] = useState<SubjectMarkDraft[]>([
    { subject: 'English', obtainedMarks: '', totalMarks: '100' },
  ]);
  const [marksStanding, setMarksStanding] = useState<ExamResult['standing']>('PROMOTED');
  const [marksRemarks, setMarksRemarks] = useState('');
  const [isSavingMarks, setIsSavingMarks] = useState(false);

  // Publish / Lock Term Modal State (synced via tenant metadata + localStorage offline mirror)
  const [lockedTerms, setLockedTerms] = useState<Record<string, boolean>>(() => {
    const metaLocks = activeTenant?.metadata?.examTermLocks as Record<string, boolean> | undefined;
    if (metaLocks && typeof metaLocks === 'object' && !Array.isArray(metaLocks)) {
      const normalized: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(metaLocks)) {
        if (v) normalized[k] = true;
      }
      return normalized;
    }
    return readLockedTerms();
  });
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const [publishSession, setPublishSession] = useState('Final Term 2026');
  const [publishClassId, setPublishClassId] = useState('ALL');
  const [isPublishingTerm, setIsPublishingTerm] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);

  useEffect(() => {
    const metaLocks = activeTenant?.metadata?.examTermLocks as Record<string, boolean> | undefined;
    if (metaLocks && typeof metaLocks === 'object' && !Array.isArray(metaLocks)) {
      const normalized: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(metaLocks)) {
        if (v) normalized[k] = true;
      }
      setLockedTerms(normalized);
      try {
        localStorage.setItem(EXAM_LOCKS_STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // Ignore offline storage errors
      }
    } else {
      setLockedTerms(readLockedTerms());
    }
  }, [activeTenant?.id, activeTenant?.metadata?.examTermLocks]);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [u, c, r, att] = await Promise.all([
        getAllUsers(),
        getAllClasses(),
        getAllExamResults(),
        getAllAttendance(),
      ]);
      setStudents(
        u.filter(
          (usr) =>
            usr.role === 'student' &&
            !usr.isArchived &&
            usr.status !== 'inactive' &&
            (!usr.studentLifecycleStatus || usr.studentLifecycleStatus === 'Active')
        )
      );
      setParents(u.filter((usr) => usr.role === 'parent' && !usr.isArchived));
      setClasses(c);
      setAllExamResults(r);
      setAttendanceRecords(att);
    } catch {
      toast.error('Failed to load examination registry.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.EXAM_RESULT_CHANGE, fetchData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key && (e.key.includes('exam_term_locks') || e.key.includes('exam_results'))) {
        fetchData();
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [fetchData]);

  const availableTerms = useMemo(() => {
    const set = new Set<string>(DEFAULT_SESSIONS);
    allExamResults.forEach((r) => {
      if (r.session?.trim()) set.add(r.session.trim());
    });
    return Array.from(set);
  }, [allExamResults]);

  const activeTermFilter = useMemo(
    () => (selectedTerm === 'ALL' ? null : selectedTerm.trim().toLowerCase()),
    [selectedTerm]
  );

  const filteredExamResults = useMemo(() => {
    if (!activeTermFilter) return allExamResults;
    return allExamResults.filter((r) => (r.session || '').trim().toLowerCase() === activeTermFilter);
  }, [allExamResults, activeTermFilter]);

  const handleSelectStudent = async (student: User) => {
    setSelectedStudent(student);
    setIsRecordLoading(true);
    try {
      const results = await getExamResultsByStudent(student.id);
      setStudentResults(results);
    } catch {
      toast.error('Failed to fetch student examination transcript.');
      setStudentResults([]);
    } finally {
      setIsRecordLoading(false);
    }
  };

  // Refresh selectedStudent transcript when allExamResults updates
  useEffect(() => {
    if (!selectedStudent) return;
    setStudentResults(allExamResults.filter((r) => r.studentId === selectedStudent.id));
  }, [allExamResults, selectedStudent]);

  const activeStudentClassMap = useMemo(() => {
    const map = new Map<string, string>();
    students.forEach((s) => map.set(s.id, s.classId));
    return map;
  }, [students]);

  const computeStudentAttendancePct = useCallback(
    (studentId: string, classId?: string): number => {
      const byDate = new Map<string, 'present' | 'absent' | 'late' | 'leave'>();
      attendanceRecords.forEach((rec) => {
        if (!rec?.date) return;
        if (rec.classId === '__TEACHER_ATTENDANCE__') return;
        // Filter to approved registers when approvalStatus is set; keep legacy records without it working.
        if (rec.approvalStatus && rec.approvalStatus !== 'approved') return;
        if (classId && rec.classId && rec.classId !== classId) return;
        const entry = (rec.records || []).find((r) => r.studentId === studentId);
        if (!entry) return;
        byDate.set(rec.date, entry.status);
      });
      const totalDays = byDate.size;
      if (totalDays === 0) return 0;
      let presentDays = 0;
      byDate.forEach((status) => {
        if (status === 'present' || status === 'late') {
          presentDays += 1;
        }
      });
      return Math.round((presentDays / totalDays) * 100);
    },
    [attendanceRecords]
  );

  // Compute student percentage & class rank map from filteredExamResults (strict studentId+classId, competition ranking 1,1,3, require specific term for rank)
  const studentMetricsMap = useMemo(() => {
    const byStudent = new Map<
      string,
      { obtained: number; total: number; classId: string; standing: ExamResult['standing']; subjectsCount: number; savedRank?: string }
    >();

    filteredExamResults.forEach((res) => {
      if (!activeStudentClassMap.has(res.studentId)) return;
      const currentClassId = activeStudentClassMap.get(res.studentId);
      if (currentClassId && res.classId && res.classId !== currentClassId) return;

      const exams = res.exams || [];
      const resTotal = exams.reduce((s, ex) => s + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.totalMarks) : 0), 0);
      const resObt = exams.reduce((s, ex) => s + ((Number(ex.totalMarks) || 0) > 0 ? Number(ex.obtainedMarks) || 0 : 0), 0);
      const prev = byStudent.get(res.studentId) || {
        obtained: 0,
        total: 0,
        classId: currentClassId || res.classId,
        standing: res.standing,
        subjectsCount: 0,
        savedRank: res.rank,
      };
      byStudent.set(res.studentId, {
        obtained: prev.obtained + resObt,
        total: prev.total + resTotal,
        classId: currentClassId || res.classId || prev.classId,
        standing: res.standing || prev.standing,
        subjectsCount: prev.subjectsCount + exams.length,
        savedRank: res.rank && res.rank !== 'N/A' ? res.rank : prev.savedRank,
      });
    });

    // Group by classId to assign live competition class rank (only when a specific term is selected)
    const rankMap = new Map<string, string>();
    if (activeTermFilter) {
      const byClass = new Map<string, Array<{ studentId: string; pct: number }>>();
      byStudent.forEach((val, studentId) => {
        if (val.total <= 0) return;
        const pct = (val.obtained / val.total) * 100;
        const arr = byClass.get(val.classId) || [];
        arr.push({ studentId, pct });
        byClass.set(val.classId, arr);
      });

      byClass.forEach((list) => {
        list.sort((a, b) => b.pct - a.pct);
        let currentRank = 1;
        list.forEach((entry, idx) => {
          if (idx > 0 && Math.abs(entry.pct - list[idx - 1].pct) > 1e-6) {
            currentRank = idx + 1;
          }
          rankMap.set(entry.studentId, `#${currentRank}`);
        });
      });
    }

    const out = new Map<
      string,
      { percentage: number | null; classRank: string; standing: ExamResult['standing'] | null; subjectsCount: number }
    >();
    byStudent.forEach((val, studentId) => {
      const pct = val.total > 0 ? Number(capPercentage((val.obtained / val.total) * 100).toFixed(1)) : null;
      const derivedStanding: ExamResult['standing'] | null =
        val.standing || (pct !== null ? (pct >= 40 ? 'PROMOTED' : 'HELD') : null);
      out.set(studentId, {
        percentage: pct,
        classRank: activeTermFilter ? (rankMap.get(studentId) || val.savedRank || '—') : '—',
        standing: derivedStanding,
        subjectsCount: val.subjectsCount,
      });
    });

    return out;
  }, [filteredExamResults, activeStudentClassMap, activeTermFilter]);

  const examKpis = useMemo(() => {
    const activeResults = filteredExamResults.filter((res) => {
      if (!activeStudentClassMap.has(res.studentId)) return false;
      const currentClassId = activeStudentClassMap.get(res.studentId);
      return !currentClassId || !res.classId || res.classId === currentClassId;
    });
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
      .map((v) => capPercentage((v.obtained / v.total) * 100));

    if (percentages.length === 0) {
      return { evaluatedCount: 0, averageScore: '0.0%', passRate: '0.0%', hasData: false };
    }

    const avg = capPercentage(percentages.reduce((sum, pct) => sum + pct, 0) / percentages.length);
    const passedCount = percentages.filter((pct) => pct >= 40).length;
    const passRate = capPercentage((passedCount / percentages.length) * 100);

    return {
      evaluatedCount: percentages.length,
      averageScore: `${avg.toFixed(1)}%`,
      passRate: `${passRate.toFixed(1)}%`,
      hasData: true,
    };
  }, [filteredExamResults, activeStudentClassMap]);

  const visibleStudentResults = useMemo(() => {
    if (!activeTermFilter) return studentResults;
    return studentResults.filter((r) => (r.session || '').trim().toLowerCase() === activeTermFilter);
  }, [studentResults, activeTermFilter]);

  const combinedExams = useMemo(() => {
    return visibleStudentResults.flatMap((r) =>
      (r.exams || []).map((exam) => ({
        ...exam,
        session: r.session,
      }))
    );
  }, [visibleStudentResults]);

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
    const percentage = total > 0 ? capPercentage((obtained / total) * 100) : 0;
    return { total, obtained, percentage: percentage.toFixed(1) };
  };

  const getDefaultSubjectDraftsForStudent = useCallback(
    (student?: User): SubjectMarkDraft[] => {
      const cls = student ? classes.find((c) => c.id === student.classId) : undefined;
      const classSubjects = cls?.subjects?.filter(Boolean) || [];
      const initialSubjects =
        classSubjects.length > 0 ? classSubjects.slice(0, 5) : ['English', 'Urdu', 'Mathematics'];
      return initialSubjects.map((sub) => ({
        subject: sub,
        obtainedMarks: '',
        totalMarks: '100',
        isAbsent: false,
      }));
    },
    [classes]
  );

  const openMarksEditor = (student?: User) => {
    const target = student || selectedStudent || students[0];
    if (!target) {
      toast.error('No active students available to record marks.');
      return;
    }
    const defaultSession = selectedTerm !== 'ALL' ? selectedTerm : 'Final Term 2026';
    setCandidateSearch('');
    setMarksStudentId(target.id);
    setMarksSession(defaultSession);

    const existing = allExamResults.find(
      (r) =>
        r.studentId === target.id &&
        (!target.classId || !r.classId || r.classId === target.classId) &&
        r.session.trim().toLowerCase() === defaultSession.toLowerCase()
    );
    if (existing && existing.exams && existing.exams.length > 0) {
      setSubjectDrafts(
        existing.exams.map((ex) => {
          const isAb = ex.grade?.trim().toUpperCase() === 'AB';
          return {
            subject: ex.subject,
            obtainedMarks: isAb ? '0' : String(ex.obtainedMarks),
            totalMarks: String(ex.totalMarks),
            isAbsent: isAb,
          };
        })
      );
      setMarksStanding(existing.standing || 'PROMOTED');
      setMarksRemarks(existing.remarks || '');
    } else {
      setSubjectDrafts(getDefaultSubjectDraftsForStudent(target));
      setMarksStanding('PROMOTED');
      setMarksRemarks('');
    }
    setIsMarksModalOpen(true);
  };

  // Sync draft rows when changing student or session inside the modal (reset cleanly when no record exists)
  const handleModalStudentOrSessionChange = (nextStudentId: string, nextSession: string) => {
    setMarksStudentId(nextStudentId);
    setMarksSession(nextSession);
    const nextStu = students.find((s) => s.id === nextStudentId);
    const existing = allExamResults.find(
      (r) =>
        r.studentId === nextStudentId &&
        (!nextStu?.classId || !r.classId || r.classId === nextStu.classId) &&
        r.session.trim().toLowerCase() === nextSession.trim().toLowerCase()
    );
    if (existing && existing.exams && existing.exams.length > 0) {
      setSubjectDrafts(
        existing.exams.map((ex) => {
          const isAb = ex.grade?.trim().toUpperCase() === 'AB';
          return {
            subject: ex.subject,
            obtainedMarks: isAb ? '0' : String(ex.obtainedMarks),
            totalMarks: String(ex.totalMarks),
            isAbsent: isAb,
          };
        })
      );
      setMarksStanding(existing.standing || 'PROMOTED');
      setMarksRemarks(existing.remarks || '');
    } else {
      setSubjectDrafts(getDefaultSubjectDraftsForStudent(nextStu));
      setMarksStanding('PROMOTED');
      setMarksRemarks('');
    }
  };

  const isSessionLocked = useCallback(
    (sessionName: string, classId?: string) => {
      const norm = sessionName.trim().toLowerCase();
      if (lockedTerms[`${norm}::ALL`]) return true;
      if (classId && lockedTerms[`${norm}::${classId}`]) return true;
      return false;
    },
    [lockedTerms]
  );

  // Default matrixClassId once classes load
  useEffect(() => {
    if (!matrixClassId && classes.length > 0) {
      setMatrixClassId(classes[0].id);
    }
  }, [classes, matrixClassId]);

  const matrixClassStudents = useMemo(
    () => students.filter((s) => s.classId === matrixClassId),
    [students, matrixClassId]
  );

  const filteredMatrixStudents = useMemo(() => {
    if (!matrixSearch.trim()) return matrixClassStudents;
    return smartSearchFilter(matrixClassStudents, matrixSearch, (s) => buildUserSearchFields(s));
  }, [matrixClassStudents, matrixSearch]);

  const filteredModalCandidates = useMemo(() => {
    if (!candidateSearch.trim()) return students;
    const matched = smartSearchFilter(students, candidateSearch, (s) => {
      const cls = classes.find((c) => c.id === s.classId);
      return buildUserSearchFields(s, cls ? `${cls.name} ${cls.section}` : undefined);
    });
    if (marksStudentId && !matched.some((s) => s.id === marksStudentId)) {
      const selected = students.find((s) => s.id === marksStudentId);
      if (selected) return [selected, ...matched];
    }
    return matched;
  }, [students, candidateSearch, classes, marksStudentId]);

  // Sync Class Marks Matrix subjects & existing scores whenever class/term/results change
  useEffect(() => {
    if (viewMode !== 'matrix' || !matrixClassId) return;
    const cls = classes.find((c) => c.id === matrixClassId);
    const normSession = matrixSession.trim().toLowerCase();
    const classStudentIds = new Set(matrixClassStudents.map((s) => s.id));
    const existingForClassAndTerm = allExamResults.filter(
      (r) =>
        r.classId === matrixClassId &&
        classStudentIds.has(r.studentId) &&
        r.session.trim().toLowerCase() === normSession
    );

    const subjectTotalMap = new Map<string, string>();
    const baseSubjects =
      cls?.subjects && cls.subjects.length > 0
        ? cls.subjects.filter(Boolean)
        : ['English', 'Urdu', 'Mathematics', 'Science', 'Islamiat'];
    baseSubjects.forEach((sub) => subjectTotalMap.set(sub, '100'));

    const nextScores: Record<string, Record<string, string>> = {};
    const nextStandings: Record<string, ExamResult['standing']> = {};

    existingForClassAndTerm.forEach((res) => {
      if (res.standing) {
        nextStandings[res.studentId] = res.standing;
      }
      const stuScores: Record<string, string> = nextScores[res.studentId] || {};
      (res.exams || []).forEach((ex) => {
        const subName = ex.subject.trim();
        if (!subName) return;
        if (!subjectTotalMap.has(subName)) {
          subjectTotalMap.set(subName, String(ex.totalMarks || 100));
        } else if (ex.totalMarks) {
          subjectTotalMap.set(subName, String(ex.totalMarks));
        }
        stuScores[subName] =
          ex.grade?.trim().toUpperCase() === 'AB' ? 'AB' : String(ex.obtainedMarks);
      });
      nextScores[res.studentId] = stuScores;
    });

    setMatrixSubjects(
      Array.from(subjectTotalMap.entries()).map(([name, totalMarks]) => ({ name, totalMarks }))
    );
    setMatrixScores(nextScores);
    setMatrixStandings(nextStandings);
  }, [viewMode, matrixClassId, matrixSession, classes, allExamResults, matrixClassStudents]);

  const handleMatrixCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIndex: number,
    colIndex: number
  ) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextRow = document.querySelector<HTMLInputElement>(
        `[data-matrix-cell="${rowIndex + 1}-${colIndex}"]`
      );
      if (nextRow) {
        nextRow.focus();
        nextRow.select();
      } else {
        const nextColTop = document.querySelector<HTMLInputElement>(
          `[data-matrix-cell="0-${colIndex + 1}"]`
        );
        if (nextColTop) {
          nextColTop.focus();
          nextColTop.select();
        }
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevRow = document.querySelector<HTMLInputElement>(
        `[data-matrix-cell="${rowIndex - 1}-${colIndex}"]`
      );
      if (prevRow) {
        prevRow.focus();
        prevRow.select();
      }
    }
  };

  const handleAddMatrixSubject = () => {
    const clean = newMatrixSubject.trim();
    if (!clean) return;
    if (matrixSubjects.some((s) => s.name.toLowerCase() === clean.toLowerCase())) {
      toast.error(`"${clean}" is already in the matrix.`);
      return;
    }
    setMatrixSubjects((prev) => [...prev, { name: clean, totalMarks: '100' }]);
    setNewMatrixSubject('');
  };

  const handleSaveMatrix = async () => {
    const cleanSession = matrixSession.trim();
    if (!matrixClassId) {
      toast.error('Please select a classroom.');
      return;
    }
    if (!cleanSession) {
      toast.error('Term / Session name is required.');
      return;
    }
    if (isSessionLocked(cleanSession, matrixClassId)) {
      toast.error(`"${cleanSession}" is locked for this class. Unlock the term first to edit marks.`);
      return;
    }
    if (matrixSubjects.length === 0) {
      toast.error('Add at least one subject column.');
      return;
    }

    // Validate subject max marks & duplicate subject names FIRST (before any write)
    const seenSubjectKeys = new Set<string>();
    for (const sub of matrixSubjects) {
      const cleanSub = sub.name.trim();
      const subKey = cleanSub.toLowerCase();
      if (!cleanSub) {
        toast.error('Subject column name cannot be empty.');
        return;
      }
      if (seenSubjectKeys.has(subKey)) {
        toast.error(`Duplicate subject column "${cleanSub}" detected. Remove duplicates before saving.`);
        return;
      }
      seenSubjectKeys.add(subKey);
      const tot = Number(sub.totalMarks);
      if (!Number.isFinite(tot) || tot <= 0) {
        toast.error(`Total marks for ${sub.name} must be greater than 0.`);
        return;
      }
    }

    // Build pure staged operations ONLY — ZERO mutations executed until ALL rows validate cleanly
    type StagedMatrixOp =
      | { kind: 'delete'; id: string; studentName: string }
      | { kind: 'update'; id: string; payload: Partial<ExamResult> }
      | { kind: 'create'; payload: Omit<ExamResult, 'id'> };

    const stagedOps: StagedMatrixOp[] = [];
    let savedStudentsCount = 0;
    let clearedStudentsCount = 0;

    for (const stu of matrixClassStudents) {
      const stuRow = matrixScores[stu.id] || {};
      const formattedExams: ExamResult['exams'] = [];

      for (const sub of matrixSubjects) {
        const raw = (stuRow[sub.name] ?? '').trim();
        if (raw === '') continue;
        const tot = Number(sub.totalMarks);
        if (raw.toUpperCase() === 'AB') {
          formattedExams.push({
            subject: sub.name.trim(),
            totalMarks: tot,
            obtainedMarks: 0,
            grade: 'AB',
          });
          continue;
        }
        const obt = Number(raw);
        if (!Number.isFinite(obt) || obt < 0 || obt > tot) {
          toast.error(`Invalid marks for ${stu.name} in ${sub.name}: must be between 0 and ${tot} (or AB). No changes were saved.`);
          return;
        }
        formattedExams.push({
          subject: sub.name.trim(),
          totalMarks: tot,
          obtainedMarks: obt,
          grade: calculateGrade(obt, tot),
        });
      }

      const stuClassId = stu.classId || matrixClassId;
      const existing = allExamResults.find(
        (r) =>
          r.studentId === stu.id &&
          r.classId === stuClassId &&
          r.session.trim().toLowerCase() === cleanSession.toLowerCase()
      );

      if (formattedExams.length === 0) {
        if (existing) {
          clearedStudentsCount += 1;
          stagedOps.push({ kind: 'delete', id: existing.id, studentName: stu.name });
        }
        continue;
      }

      savedStudentsCount += 1;
      const totSum = formattedExams.reduce((acc, ex) => acc + ex.totalMarks, 0);
      const obtSum = formattedExams.reduce((acc, ex) => acc + ex.obtainedMarks, 0);
      const pct = totSum > 0 ? capPercentage((obtSum / totSum) * 100) : 0;
      const derivedStanding: ExamResult['standing'] =
        matrixStandings[stu.id] || (pct >= 40 ? 'PROMOTED' : 'HELD');
      const realAttendance = computeStudentAttendancePct(stu.id, stuClassId);

      if (existing) {
        stagedOps.push({
          kind: 'update',
          id: existing.id,
          payload: {
            classId: stuClassId,
            session: cleanSession,
            exams: formattedExams,
            attendance: realAttendance,
            standing: derivedStanding,
            remarks: existing.remarks || 'Evaluated by Principal Office',
          },
        });
      } else {
        stagedOps.push({
          kind: 'create',
          payload: {
            studentId: stu.id,
            classId: stuClassId,
            session: cleanSession,
            exams: formattedExams,
            attendance: realAttendance,
            rank: 'N/A',
            standing: derivedStanding,
            remarks: 'Evaluated by Principal Office',
            createdAt: new Date().toISOString(),
          },
        });
      }
    }

    if (savedStudentsCount === 0 && clearedStudentsCount === 0) {
      toast.error('Enter marks for at least one student before saving.');
      return;
    }

    if (clearedStudentsCount > 0) {
      const names = stagedOps
        .filter((op): op is Extract<StagedMatrixOp, { kind: 'delete' }> => op.kind === 'delete')
        .map((op) => op.studentName)
        .slice(0, 5)
        .join(', ');
      const confirmed = window.confirm(
        `This save will DELETE existing exam result records for ${clearedStudentsCount} blank/cleared student row(s)${names ? ` (${names}${clearedStudentsCount > 5 ? '...' : ''})` : ''} in "${cleanSession}". Continue?`
      );
      if (!confirmed) {
        return;
      }
    }

    setIsSavingMatrix(true);
    try {
      await Promise.all(
        stagedOps.map((op) => {
          if (op.kind === 'delete') return deleteExamResult(op.id);
          if (op.kind === 'update') return updateExamResult(op.id, op.payload);
          return createExamResult(op.payload);
        })
      );
      dispatchCustomEvent(EVENTS.EXAM_RESULT_CHANGE);
      toast.success(
        clearedStudentsCount > 0 && savedStudentsCount === 0
          ? `Cleared marks for ${clearedStudentsCount} student(s) in ${cleanSession}.`
          : `Saved marks matrix for ${savedStudentsCount} student(s)${clearedStudentsCount > 0 ? ` and cleared ${clearedStudentsCount}` : ''} in ${cleanSession}.`
      );
      await fetchData();
    } catch {
      toast.error('Failed to save Class Marks Matrix.');
    } finally {
      setIsSavingMatrix(false);
    }
  };

  const handleSaveExamMarks = async (e: React.FormEvent) => {
    e.preventDefault();
    const stu = students.find((s) => s.id === marksStudentId);
    if (!stu) {
      toast.error('Please select a valid student.');
      return;
    }
    const cleanSession = marksSession.trim();
    if (!cleanSession) {
      toast.error('Term / Session name is required.');
      return;
    }
    if (isSessionLocked(cleanSession, stu.classId)) {
      toast.error(`"${cleanSession}" is currently locked. Unlock the term first to modify marks.`);
      return;
    }

    const existing = allExamResults.find(
      (r) =>
        r.studentId === stu.id &&
        (!stu.classId || !r.classId || r.classId === stu.classId) &&
        r.session.trim().toLowerCase() === cleanSession.toLowerCase()
    );

    const validRows = subjectDrafts.filter(
      (d) => d.subject.trim() && (d.isAbsent || d.obtainedMarks.trim() !== '')
    );
    if (validRows.length === 0) {
      if (existing) {
        const confirmedDelete = window.confirm(
          `All subject marks are blank. Delete the saved "${cleanSession}" result record for ${stu.name}?`
        );
        if (!confirmedDelete) return;
        setIsSavingMarks(true);
        try {
          await deleteExamResult(existing.id);
          dispatchCustomEvent(EVENTS.EXAM_RESULT_CHANGE);
          toast.success(`Cleared exam marks for ${stu.name} (${cleanSession}).`);
          setIsMarksModalOpen(false);
          await fetchData();
        } catch {
          toast.error('Failed to clear exam marks.');
        } finally {
          setIsSavingMarks(false);
        }
        return;
      }
      toast.error('Enter obtained marks (or mark AB) for at least one subject.');
      return;
    }

    // Deduplicate subjects before committing
    const seenDraftSubjects = new Set<string>();
    const formattedExams: ExamResult['exams'] = [];
    for (const row of validRows) {
      const cleanSub = row.subject.trim();
      const subKey = cleanSub.toLowerCase();
      if (seenDraftSubjects.has(subKey)) {
        toast.error(`Duplicate subject "${cleanSub}" detected. Please keep each subject unique.`);
        return;
      }
      seenDraftSubjects.add(subKey);
      const tot = Number(row.totalMarks);
      if (!Number.isFinite(tot) || tot <= 0) {
        toast.error(`Total marks for ${cleanSub} must be greater than 0.`);
        return;
      }
      if (row.isAbsent) {
        formattedExams.push({
          subject: cleanSub,
          totalMarks: tot,
          obtainedMarks: 0,
          grade: 'AB',
        });
        continue;
      }
      const obt = Number(row.obtainedMarks);
      if (!Number.isFinite(obt) || obt < 0 || obt > tot) {
        toast.error(`Obtained marks for ${cleanSub} must be between 0 and ${tot}.`);
        return;
      }
      formattedExams.push({
        subject: cleanSub,
        totalMarks: tot,
        obtainedMarks: obt,
        grade: calculateGrade(obt, tot),
      });
    }

    setIsSavingMarks(true);
    try {
      const realAttendance = computeStudentAttendancePct(stu.id, stu.classId);
      if (existing) {
        await updateExamResult(existing.id, {
          classId: stu.classId || existing.classId,
          session: cleanSession,
          exams: formattedExams,
          attendance: realAttendance,
          standing: marksStanding,
          remarks: marksRemarks.trim() || existing.remarks || 'Evaluated by Principal Office',
        });
      } else {
        await createExamResult({
          studentId: stu.id,
          classId: stu.classId || '',
          session: cleanSession,
          exams: formattedExams,
          attendance: realAttendance,
          rank: 'N/A',
          standing: marksStanding,
          remarks: marksRemarks.trim() || 'Evaluated by Principal Office',
          createdAt: new Date().toISOString(),
        });
      }
      dispatchCustomEvent(EVENTS.EXAM_RESULT_CHANGE);
      toast.success(`Saved ${formattedExams.length} subject marks for ${stu.name} (${cleanSession}).`);
      setIsMarksModalOpen(false);
      await fetchData();
    } catch {
      toast.error('Failed to save exam marks.');
    } finally {
      setIsSavingMarks(false);
    }
  };

  const handlePublishAndLockTerm = async () => {
    const cleanSession = publishSession.trim();
    if (!cleanSession) {
      toast.error('Select a term/session to publish.');
      return;
    }
    const norm = cleanSession.toLowerCase();
    const lockKey = `${norm}::${publishClassId}`;

    if (lockedTerms[lockKey]) {
      setIsPublishingTerm(true);
      try {
        const next = { ...lockedTerms };
        delete next[lockKey];
        await syncExamLocksToTenant(next);
        await refreshTenantConfig().catch(() => null);
        setLockedTerms(next);
        toast.success(`Unlocked "${cleanSession}" results for editing.`);
        setIsPublishModalOpen(false);
      } catch {
        toast.error('Failed to unlock term results.');
      } finally {
        setIsPublishingTerm(false);
      }
      return;
    }

    const targetResults = allExamResults.filter((r) => {
      if (r.session.trim().toLowerCase() !== norm) return false;
      if (!activeStudentClassMap.has(r.studentId)) return false;
      const stuClassId = activeStudentClassMap.get(r.studentId);
      if (stuClassId && r.classId && r.classId !== stuClassId) return false;
      if (publishClassId !== 'ALL' && r.classId !== publishClassId) return false;
      return true;
    });

    if (targetResults.length === 0) {
      toast.error(`No active exam marks recorded for "${cleanSession}" yet.`);
      return;
    }

    setIsPublishingTerm(true);
    try {
      const activeTenantId = normalizeTenantId(activeTenant?.id || user?.tenantId);
      const sessionSlug = norm.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      const existingNotifs = reactiveStore.getCollection<ParentNotification>(
        'parentNotifications',
        activeTenantId
      );
      const existingNotifIds = new Set(existingNotifs.map((n) => n.id));
      let skippedDuplicateNotifs = 0;

      // Group by class to compute competition Class Ranks (1, 1, 3)
      const byClass = new Map<string, Array<{ res: ExamResult; pct: number }>>();
      targetResults.forEach((res) => {
        const tot = (res.exams || []).reduce((s, ex) => s + (Number(ex.totalMarks) || 0), 0);
        const obt = (res.exams || []).reduce((s, ex) => s + (Number(ex.obtainedMarks) || 0), 0);
        const pct = tot > 0 ? Math.round(capPercentage((obt / tot) * 100) * 10) / 10 : 0;
        const arr = byClass.get(res.classId) || [];
        arr.push({ res, pct });
        byClass.set(res.classId, arr);
      });

      const publishedAt = new Date().toISOString();
      const publishedByName = user?.name || actorLabel;
      const updates: Promise<unknown>[] = [];
      byClass.forEach((list) => {
        list.sort((a, b) => b.pct - a.pct);
        let currentRank = 1;
        list.forEach(({ res, pct }, idx) => {
          if (idx > 0 && Math.abs(pct - list[idx - 1].pct) > 1e-6) {
            currentRank = idx + 1;
          }
          const rank = `#${currentRank}`;
          const standing: ExamResult['standing'] = res.standing || (pct >= 40 ? 'PROMOTED' : 'HELD');
          updates.push(
            updateExamResult(res.id, {
              rank,
              standing,
              isPublished: true,
              publishedAt,
              publishedBy: publishedByName,
            })
          );
          const stu = students.find((s) => s.id === res.studentId);
          if (stu) {
            const notifId = `notif-result-${activeTenantId}-${stu.id}-${sessionSlug}`;
            const alreadyNotified =
              existingNotifIds.has(notifId) ||
              existingNotifs.some(
                (n) =>
                  n.studentId === stu.id &&
                  n.type === 'result' &&
                  typeof n.title === 'string' &&
                  n.title.toLowerCase() === `${cleanSession} result published`.toLowerCase()
              );
            if (alreadyNotified) {
              skippedDuplicateNotifs += 1;
              return;
            }
            const cls = classes.find((c) => c.id === res.classId);
            const actorLabel = user?.role === 'vice_principal' ? 'Vice Principal' : 'Principal';
            const actorRole = user?.role === 'vice_principal' ? 'vice_principal' : 'principal';
            updates.push(
              createParentNotification({
                id: notifId,
                studentId: stu.id,
                studentName: stu.name,
                studentRegNo: stu.regNo,
                classId: res.classId,
                className: cls ? `${cls.name} (${cls.section})` : undefined,
                title: `${cleanSession} Result Published`,
                message: `Official ${cleanSession} transcript published by ${actorLabel} ${user?.name || ''}. Percentage: ${pct.toFixed(1)}% • Class Rank: ${rank} • Standing: ${standing === 'PROBATION' ? 'REVIEW' : standing}.`,
                type: 'result',
                senderName: user?.name || actorLabel,
                senderRole: actorRole,
                channel: 'push',
                isRead: false,
                createdAt: new Date().toISOString(),
              } as Omit<ParentNotification, 'id'> & { id: string })
            );
          }
        });
      });

      await Promise.all(updates);
      const next: Record<string, boolean> = {
        ...lockedTerms,
        [lockKey]: true,
      };
      await syncExamLocksToTenant(next);
      await refreshTenantConfig().catch(() => null);
      setLockedTerms(next);
      dispatchCustomEvent(EVENTS.EXAM_RESULT_CHANGE);
      toast.success(
        `Published & locked ${targetResults.length} student transcript(s) for ${cleanSession}${skippedDuplicateNotifs > 0 ? ` (${skippedDuplicateNotifs} duplicate notification(s) skipped)` : ''}!`
      );
      setIsPublishModalOpen(false);
      await fetchData();
    } catch {
      toast.error('Failed to publish term results.');
    } finally {
      setIsPublishingTerm(false);
    }
  };

  const buildTranscriptPayload = () => {
    if (!selectedStudent) return null;
    const summaryStats = calculateTotal();
    const schoolName =
      activeTenant?.schoolName ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
      'BLS School System';
    const cls = classes.find((c) => c.id === selectedStudent.classId);
    const metrics = studentMetricsMap.get(selectedStudent.id);
    const standingInfo = getStandingDisplay(metrics?.standing);

    return {
      title: 'Official Academic Transcript',
      subtitle: `${selectedStudent.name} (UID: ${selectedStudent.schoolId || 'ID'}${cls ? ` • Class ${cls.name} (${cls.section})` : ''})`,
      docRef: reportDocRef,
      schoolName,
      filename: `Transcript_${selectedStudent.name}_${selectedStudent.schoolId || selectedStudent.id}.pdf`,
      printedBy: printActor.label,
      printedByName: printActor.name,
      printedByRole: printActor.roleLabel,
      printedAt: new Date().toLocaleString('en-GB'),
      summary: [
        { label: 'Obtained Marks', value: summaryStats.obtained },
        { label: 'Total Marks', value: summaryStats.total },
        { label: 'Overall %', value: `${summaryStats.percentage}%` },
        { label: 'Class Rank', value: selectedTerm === 'ALL' ? 'Select Term' : metrics?.classRank || '—' },
        ...(standingInfo ? [{ label: 'Standing', value: standingInfo.label }] : []),
      ],
      headers: ['Subject', 'Term / Session', 'Obtained', 'Total', 'Grade', 'Status'],
      rows: combinedExams.map((ex) => {
        const tot = Number(ex.totalMarks) || 0;
        const obt = Number(ex.obtainedMarks) || 0;
        const isAb = ex.grade?.trim().toUpperCase() === 'AB';
        const pass = !isAb && tot > 0 && obt / tot >= 0.4;
        return [
          ex.subject,
          ex.session || '—',
          isAb ? 'AB (0)' : obt,
          tot,
          isAb ? 'AB' : ex.grade || calculateGrade(obt, tot),
          isAb ? 'Absent' : pass ? 'Passed' : 'Retake',
        ];
      }),
    };
  };

  const handleDownloadTranscriptPdf = async () => {
    const payload = buildTranscriptPayload();
    if (!payload) return;
    setIsDownloadingPdf(true);
    try {
      const ok = await downloadA4ReportViaPythonOrPrint(payload, () => {
        toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
        window.print();
      });
      if (ok) toast.success('Official Transcript A4 PDF downloaded.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleShareTranscriptWhatsApp = async () => {
    if (!selectedStudent) return;
    const payload = buildTranscriptPayload();
    if (!payload) return;
    setIsDownloadingPdf(true);
    try {
      const linkedParent = parents.find((p) => p.studentIds?.includes(selectedStudent.id));
      const phone = formatPkPhone(
        selectedStudent.whatsappPhone ||
          selectedStudent.phone ||
          linkedParent?.whatsappPhone ||
          linkedParent?.phone ||
          ''
      );
      const res = await shareA4PdfViaWhatsApp('report', payload, payload.filename, {
        title: `Academic Transcript - ${selectedStudent.name}`,
        text: `Official Academic Transcript for ${selectedStudent.name} (${selectedStudent.schoolId}). Overall: ${calculateTotal().percentage}%.`,
        phone,
      });
      if (res.ok) {
        toast.success('Transcript PDF ready for WhatsApp / Share!');
      } else {
        toast.error('Unable to share transcript PDF.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // Table Data
  const tableData: StudentResultRow[] = useMemo(() => {
    return students.map((s) => {
      const cls = classes.find((c) => c.id === s.classId);
      const m = studentMetricsMap.get(s.id);
      return {
        id: s.id,
        name: s.name,
        regNo: s.regNo || '',
        schoolId: s.schoolId || '',
        fatherName: s.fatherName || '',
        className: cls ? `Class ${cls.name} (${cls.section})` : 'Unassigned',
        classId: s.classId || '',
        status: s.status || 'active',
        percentage: m?.percentage ?? null,
        classRank: m?.classRank || '—',
        standing: m?.standing ?? null,
        subjectsCount: m?.subjectsCount ?? 0,
        rawStudent: s,
      };
    });
  }, [students, classes, studentMetricsMap]);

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
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 truncate">{row.schoolId}</div>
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
      header: selectedTerm === 'ALL' ? 'Summary Score' : 'Rank & Score',
      accessorKey: 'percentage',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-1.5 flex-wrap">
          {row.percentage !== null ? (
            <>
              {selectedTerm !== 'ALL' ? (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 font-mono">
                  {row.classRank}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                  Summary
                </span>
              )}
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                {row.percentage}%
              </span>
            </>
          ) : (
            <span className="text-[11px] text-slate-400 italic">No marks</span>
          )}
        </div>
      ),
    },
    {
      header: 'Standing',
      accessorKey: 'standing',
      cell: (row) => {
        const badge = getStandingDisplay(row.standing);
        if (!badge) {
          return (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
              Pending
            </span>
          );
        }
        return (
          <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border whitespace-nowrap', badge.className)}>
            {badge.label}
          </span>
        );
      },
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => openMarksEditor(row.rawStudent)}
            className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Edit2 className="h-3.5 w-3.5 shrink-0" /> Marks
          </Button>
          <Button
            size="sm"
            onClick={() => handleSelectStudent(row.rawStudent)}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-xs flex items-center gap-1.5 whitespace-nowrap"
          >
            <Award className="h-3.5 w-3.5 shrink-0" /> Transcript
          </Button>
        </div>
      ),
    },
  ];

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

  const selectedMetrics = selectedStudent ? studentMetricsMap.get(selectedStudent.id) : undefined;
  const selectedStanding = getStandingDisplay(selectedMetrics?.standing);
  const currentTermLocked = selectedTerm !== 'ALL' && isSessionLocked(selectedTerm);

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col gap-4 print:hidden">
        <div className="min-w-0 w-full">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Exam Results
            </h1>
            {currentTermLocked && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                <Lock className="h-3 w-3" /> {selectedTerm} Published &amp; Locked
              </span>
            )}
          </div>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Enter marks, compute ranks, and export A4 PDF transcripts.
          </p>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 w-full">
          {/* View Mode Toggle: Roster vs Class Marks Matrix */}
          {!selectedStudent && (
            <div className="grid grid-cols-2 sm:inline-flex items-stretch gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setViewMode('roster')}
                className={cn(
                  'px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-bold transition-all text-center whitespace-nowrap flex items-center justify-center gap-1.5',
                  viewMode === 'roster'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                )}
              >
                <Award className="h-3.5 w-3.5 shrink-0" /> Roster
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selectedTerm !== 'ALL') setMatrixSession(selectedTerm);
                  setViewMode('matrix');
                }}
                className={cn(
                  'px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-bold transition-all text-center whitespace-nowrap flex items-center justify-center gap-1.5',
                  viewMode === 'matrix'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                )}
              >
                <Table2 className="h-3.5 w-3.5 shrink-0" /> Class Marks Matrix
              </button>
            </div>
          )}

          <select
            aria-label="Filter by Exam Term / Session"
            value={selectedTerm}
            onChange={(e) => setSelectedTerm(e.target.value)}
            className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 flex-1 sm:flex-initial"
          >
            <option value="ALL">All Sessions / Terms</option>
            {availableTerms.map((term) => (
              <option key={term} value={term}>
                {term} {isSessionLocked(term) ? ' (Locked)' : ''}
              </option>
            ))}
          </select>

          <Button
            type="button"
            onClick={() => openMarksEditor()}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5 flex-1 sm:flex-initial whitespace-normal text-center leading-tight"
          >
            <Plus className="h-4 w-4 shrink-0" /> Enter / Edit Marks
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPublishSession(selectedTerm !== 'ALL' ? selectedTerm : availableTerms[0] || 'Final Term 2026');
              setPublishClassId('ALL');
              setIsPublishModalOpen(true);
            }}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 text-xs font-semibold flex items-center justify-center gap-1.5 flex-1 sm:flex-initial whitespace-normal text-center leading-tight"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" /> Publish / Lock Term
          </Button>

          {selectedStudent && (
            <Button
              variant="outline"
              onClick={() => setSelectedStudent(null)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 flex items-center justify-center gap-1.5 w-full sm:w-auto"
            >
              <ChevronLeft className="h-4 w-4 shrink-0" /> Back to Roster
            </Button>
          )}
        </div>
      </div>

      {!selectedStudent ? (
        <div className="space-y-6">
          {/* Metrics Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Total Candidates</p>
              <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{students.length}</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                {examKpis.evaluatedCount} evaluated
              </p>
            </div>

            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Average Score</p>
              <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
                {examKpis.averageScore}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
                {examKpis.hasData ? `${examKpis.evaluatedCount} evaluated` : 'No exam records'}
              </p>
            </div>

            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Class Sections</p>
              <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-1">{classes.length}</h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Evaluated classrooms</p>
            </div>

            <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Pass Rate</p>
              <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
                {examKpis.passRate}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {examKpis.hasData ? 'Qualification (>= 40%)' : 'Awaiting marks'}
              </p>
            </div>
          </div>

          {viewMode === 'matrix' ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 flex-1">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Classroom *
                    </label>
                    <select
                      aria-label="Matrix Classroom"
                      value={matrixClassId}
                      onChange={(e) => setMatrixClassId(e.target.value)}
                      className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      {classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          Class {c.name} ({c.section})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Term / Session *
                    </label>
                    <input
                      list="principal-matrix-sessions"
                      value={matrixSession}
                      onChange={(e) => setMatrixSession(e.target.value)}
                      placeholder="e.g. Final Term 2026"
                      className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                    />
                    <datalist id="principal-matrix-sessions">
                      {availableTerms.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Add Subject Column
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        list="principal-subject-list"
                        placeholder="e.g. Computer"
                        value={newMatrixSubject}
                        onChange={(e) => setNewMatrixSubject(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddMatrixSubject();
                          }
                        }}
                        className="flex-1 min-w-0 min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleAddMatrixSubject}
                        className="min-h-[44px] h-11 px-3 rounded-xl text-xs font-semibold shrink-0"
                      >
                        <Plus className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  disabled={
                    isSavingMatrix ||
                    matrixClassStudents.length === 0 ||
                    isSessionLocked(matrixSession, matrixClassId)
                  }
                  onClick={handleSaveMatrix}
                  className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-2 w-full lg:w-auto shrink-0"
                >
                  <Save className="h-4 w-4 shrink-0" />
                  {isSavingMatrix ? 'Saving Class Marks...' : `Save Class Marks (${matrixClassStudents.length})`}
                </Button>
              </div>

              {isSessionLocked(matrixSession, matrixClassId) && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
                  <Lock className="h-4 w-4 shrink-0" />
                  <span>
                    <strong>{matrixSession}</strong> is currently locked for this class. Use &ldquo;Publish / Lock Term&rdquo; to unlock before editing.
                  </span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                <div className="flex flex-col gap-1">
                  <span>
                    Tip: Use <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono">Tab</kbd> to move across subjects and <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono">Enter</kbd> / <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono">↓</kbd> to move down students.
                  </span>
                  <span className="font-semibold tabular-nums">
                    {filteredMatrixStudents.length} of {matrixClassStudents.length} active student(s) &bull; {matrixSubjects.length} subject(s)
                  </span>
                </div>
                <SearchBar
                  value={matrixSearch}
                  onChange={setMatrixSearch}
                  placeholder="Filter matrix students by name, RegNo, or ID..."
                  ariaLabel="Filter matrix students"
                  showResultCount
                  resultCount={filteredMatrixStudents.length}
                  totalCount={matrixClassStudents.length}
                  accentColor="emerald"
                  className="w-full sm:w-80"
                />
              </div>

              {matrixClassStudents.length === 0 ? (
                <div className="p-8 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
                  No active students enrolled in the selected classroom.
                </div>
              ) : filteredMatrixStudents.length === 0 ? (
                <div className="p-8 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
                  <p>No matrix students match &ldquo;{matrixSearch}&rdquo;. Any unsaved marks in other rows are preserved.</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setMatrixSearch('')}
                    className="min-h-[44px] rounded-xl text-xs font-semibold"
                  >
                    Clear Student Filter
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-2xl">
                  <table className="min-w-full border-collapse text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-800/90 border-b border-slate-200 dark:border-slate-700">
                      <tr>
                        <th className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-800 px-3 py-3 font-bold uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-300 min-w-[128px] sm:min-w-[170px] border-r border-slate-200 dark:border-slate-700">
                          Student (UID)
                        </th>
                        {matrixSubjects.map((sub, cIdx) => (
                          <th
                            key={sub.name}
                            className="px-2.5 py-2 font-bold text-slate-700 dark:text-slate-200 min-w-[116px] border-r border-slate-200/70 dark:border-slate-700/70"
                          >
                            <div className="flex items-center justify-between gap-1 mb-1">
                              <span className="truncate text-[11px] font-extrabold">{sub.name}</span>
                              {matrixSubjects.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMatrixSubjects((prev) => prev.filter((_, i) => i !== cIdx))
                                  }
                                  className="text-slate-400 hover:text-rose-500 p-0.5"
                                  title={`Remove ${sub.name} column`}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                            <div className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400 font-normal">
                              <span>Max:</span>
                              <input
                                type="number"
                                min={1}
                                value={sub.totalMarks}
                                disabled={isSessionLocked(matrixSession, matrixClassId)}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setMatrixSubjects((prev) =>
                                    prev.map((item, idx) =>
                                      idx === cIdx ? { ...item, totalMarks: val } : item
                                    )
                                  );
                                }}
                                className="w-16 min-h-[44px] h-11 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-1.5 text-[10px] font-mono tabular-nums text-slate-800 dark:text-slate-200"
                              />
                            </div>
                          </th>
                        ))}
                        <th className="px-3 py-3 font-bold uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-300 text-center whitespace-nowrap">
                          Total
                        </th>
                        <th className="px-3 py-3 font-bold uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-300 text-center whitespace-nowrap">
                          %
                        </th>
                        <th className="px-3 py-3 font-bold uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-300 text-center whitespace-nowrap">
                          Grade
                        </th>
                        <th className="px-3 py-3 font-bold uppercase text-[10px] tracking-wider text-slate-600 dark:text-slate-300 text-right whitespace-nowrap">
                          Standing
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                      {filteredMatrixStudents.map((stu, rIdx) => {
                        const rowScores = matrixScores[stu.id] || {};
                        let obtSum = 0;
                        let totSum = 0;
                        let filledCount = 0;

                        matrixSubjects.forEach((sub) => {
                          const raw = (rowScores[sub.name] ?? '').trim();
                          if (raw !== '') {
                            filledCount += 1;
                            const isAb = raw.toUpperCase() === 'AB';
                            obtSum += isAb ? 0 : Number(raw) || 0;
                            totSum += Number(sub.totalMarks) || 0;
                          }
                        });

                        const pct =
                          filledCount > 0 && totSum > 0
                            ? Number(capPercentage((obtSum / totSum) * 100).toFixed(1))
                            : null;
                        const grade = pct !== null ? calculateGrade(obtSum, totSum) : '—';
                        const standingVal: ExamResult['standing'] =
                          matrixStandings[stu.id] ||
                          (pct !== null ? (pct >= 40 ? 'PROMOTED' : 'HELD') : 'PROMOTED');
                        const locked = isSessionLocked(matrixSession, matrixClassId);

                        return (
                          <tr key={stu.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="sticky left-0 z-10 bg-white dark:bg-slate-900 px-2.5 sm:px-3 py-2 border-r border-slate-200 dark:border-slate-700 min-w-[128px] sm:min-w-[170px]">
                              <div className="font-semibold text-slate-900 dark:text-white truncate max-w-[118px] sm:max-w-[160px]">
                                {rIdx + 1}. {stu.name}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                                {stu.regNo || stu.schoolId}
                              </div>
                            </td>

                            {matrixSubjects.map((sub, cIdx) => {
                              const cellVal = rowScores[sub.name] ?? '';
                              const isAb = cellVal.trim().toUpperCase() === 'AB';
                              const maxNum = Number(sub.totalMarks) || 100;
                              const numVal = Number(cellVal);
                              const isInvalid =
                                cellVal.trim() !== '' &&
                                !isAb &&
                                (!Number.isFinite(numVal) || numVal < 0 || numVal > maxNum);
                              return (
                                <td
                                  key={sub.name}
                                  className="px-2 py-1.5 border-r border-slate-100 dark:border-slate-800"
                                >
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      disabled={locked || isAb}
                                      data-matrix-cell={`${rIdx}-${cIdx}`}
                                      aria-label={`${stu.name} ${sub.name} marks`}
                                      placeholder="—"
                                      value={cellVal}
                                      onKeyDown={(e) => handleMatrixCellKeyDown(e, rIdx, cIdx)}
                                      onChange={(e) => {
                                        const v = e.target.value;
                                        setMatrixScores((prev) => ({
                                          ...prev,
                                          [stu.id]: {
                                            ...(prev[stu.id] || {}),
                                            [sub.name]: v,
                                          },
                                        }));
                                      }}
                                      className={cn(
                                        'w-full min-w-[54px] min-h-[44px] h-11 rounded-lg border px-2 text-xs font-mono tabular-nums text-center focus:ring-2 focus:ring-emerald-500 outline-none',
                                        isAb
                                          ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 font-bold'
                                          : isInvalid
                                          ? 'border-rose-500 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300'
                                          : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white'
                                      )}
                                    />
                                    <button
                                      type="button"
                                      disabled={locked}
                                      aria-pressed={isAb}
                                      aria-label={`Mark ${stu.name} ${sub.name} Absent (AB)`}
                                      title="Toggle Absent (AB)"
                                      onClick={() => {
                                        setMatrixScores((prev) => ({
                                          ...prev,
                                          [stu.id]: {
                                            ...(prev[stu.id] || {}),
                                            [sub.name]: isAb ? '' : 'AB',
                                          },
                                        }));
                                      }}
                                      className={cn(
                                        'min-h-[44px] min-w-[36px] px-1.5 rounded-lg border text-[10px] font-extrabold uppercase shrink-0 transition-colors',
                                        isAb
                                          ? 'bg-amber-500 text-white border-amber-600'
                                          : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-amber-400 hover:text-amber-600'
                                      )}
                                    >
                                      AB
                                    </button>
                                  </div>
                                </td>
                              );
                            })}

                            <td className="px-3 py-2 text-center font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              {filledCount > 0 ? `${obtSum}/${totSum}` : '—'}
                            </td>
                            <td className="px-3 py-2 text-center font-mono tabular-nums font-bold whitespace-nowrap">
                              {pct !== null ? (
                                <span
                                  className={cn(
                                    pct >= 50
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : pct >= 40
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  )}
                                >
                                  {pct}%
                                </span>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-center font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {grade}
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              {pct !== null ? (
                                <select
                                  aria-label={`Standing for ${stu.name}`}
                                  disabled={locked}
                                  value={standingVal}
                                  onChange={(e) =>
                                    setMatrixStandings((prev) => ({
                                      ...prev,
                                      [stu.id]: e.target.value as ExamResult['standing'],
                                    }))
                                  }
                                  className={cn(
                                    'min-h-[44px] h-11 rounded-lg border px-2 text-[10px] font-bold uppercase',
                                    standingVal === 'PROMOTED'
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                                      : standingVal === 'PROBATION'
                                      ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                                      : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                                  )}
                                >
                                  <option value="PROMOTED">PROMOTED</option>
                                  <option value="PROBATION">REVIEW</option>
                                  <option value="HELD">HOLD</option>
                                </select>
                              ) : (
                                <span className="text-[10px] text-slate-400 uppercase font-semibold">Pending</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            /* Master Students Data Table */
            <DataTable
              data={tableData}
              columns={columns}
              searchPlaceholder="Search candidates by student name, RegNo, father name, or UID..."
              searchKeys={['name', 'regNo', 'schoolId', 'fatherName', 'className']}
              exportFilename="principal_exam_candidates"
              pageSize={10}
              filters={[
                {
                  key: 'classId',
                  label: 'Class Filter',
                  options: classOptions,
                },
              ]}
              mobileCardRender={(row) => {
                const standingBadge = getStandingDisplay(row.standing);
                return (
                  <div className="space-y-3 min-w-0">
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="h-9 w-9 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                          {(row.name || '?').charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{row.name}</p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                            {row.schoolId} • {row.className}
                          </p>
                        </div>
                      </div>
                      {standingBadge ? (
                        <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border shrink-0', standingBadge.className)}>
                          {standingBadge.label}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border border-slate-200 dark:border-slate-700 shrink-0">
                          Pending
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">
                          {selectedTerm === 'ALL' ? 'Term Mode' : 'Class Rank'}
                        </span>
                        <p className="font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400 mt-0.5">
                          {selectedTerm === 'ALL' ? 'Select Term' : row.classRank}
                        </p>
                      </div>
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700">
                        <span className="text-[10px] font-semibold uppercase text-slate-500">Overall Score</span>
                        <p className="font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {row.percentage !== null ? `${row.percentage}%` : 'No marks'}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openMarksEditor(row.rawStudent)}
                        className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold justify-center"
                      >
                        <Edit2 className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Edit Marks
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleSelectStudent(row.rawStudent)}
                        className="min-h-[44px] h-auto py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs justify-center"
                      >
                        <Award className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Transcript
                      </Button>
                    </div>
                  </div>
                );
              }}
            />
          )}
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
              {/* Responsive Mobile Summary & Transcript Card (with Download A4 PDF + Print + WhatsApp Share) */}
              <div className="md:hidden print:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {selectedStudent.name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                      UID: {selectedStudent.schoolId || 'ID'} • Rank: {selectedMetrics?.classRank || '—'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {selectedStanding && (
                      <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border', selectedStanding.className)}>
                        {selectedStanding.label}
                      </span>
                    )}
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      {calculateTotal().percentage}%
                    </span>
                  </div>
                </div>

                {combinedExams.length === 0 ? (
                  <div className="p-5 text-center rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                    <AlertCircle className="h-8 w-8 text-amber-500 mx-auto" />
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                      No Examination Results Recorded
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      No verified subject marks have been entered for {selectedStudent.name} yet.
                    </p>
                    <Button
                      type="button"
                      onClick={() => openMarksEditor(selectedStudent)}
                      className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      <Plus className="h-4 w-4 mr-1.5" /> Enter Exam Marks
                    </Button>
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
                        <p className="text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400 truncate">Rank</p>
                        <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 mt-0.5 font-mono">
                          {selectedMetrics?.classRank || '—'}
                        </p>
                      </div>
                    </div>
                    <div className="space-y-1.5 pt-1">
                      {combinedExams.map((exam, idx) => {
                        const totalMarks = Number(exam.totalMarks) || 0;
                        const obtainedMarks = Number(exam.obtainedMarks) || 0;
                        const isAb = exam.grade?.trim().toUpperCase() === 'AB';
                        const pass = !isAb && totalMarks > 0 && obtainedMarks / totalMarks >= 0.4;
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
                                {isAb ? `AB (0/${totalMarks})` : `${obtainedMarks}/${totalMarks}`}
                              </span>
                              <span
                                className={cn(
                                  'px-1.5 py-0.5 rounded text-[10px] font-bold uppercase',
                                  isAb
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                    : pass
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                                    : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                )}
                              >
                                {isAb ? 'Absent' : pass ? 'Pass' : 'Retake'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isDownloadingPdf}
                        onClick={() => void handleDownloadTranscriptPdf()}
                        className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl border-slate-300 dark:border-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                      >
                        <FileDown className="h-4 w-4 shrink-0" />
                        <span>{isDownloadingPdf ? 'Generating...' : 'Download A4 PDF'}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isDownloadingPdf}
                        onClick={() => void handleShareTranscriptWhatsApp()}
                        className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl border-emerald-300 text-emerald-700 dark:border-emerald-700 dark:text-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/30 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                      >
                        <Share2 className="h-4 w-4 shrink-0" />
                        <span>WhatsApp PDF</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openMarksEditor(selectedStudent)}
                        className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                      >
                        <Edit2 className="h-4 w-4 shrink-0" /> Edit Marks
                      </Button>
                      <Button
                        type="button"
                        onClick={() => window.print()}
                        className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                      >
                        <Printer className="h-4 w-4 shrink-0" /> Print Transcript
                      </Button>
                    </div>
                  </>
                )}
              </div>

              <div className="hidden md:block print:block">
                <ReportTemplate
                  title="Official Academic Transcript"
                  subtitle={`${selectedStudent.name} (School UID: ${selectedStudent.schoolId || 'ID'}${selectedMetrics?.classRank ? ` • Class Rank: ${selectedMetrics.classRank}` : ''}${selectedStanding ? ` • Standing: ${selectedStanding.label}` : ''})`}
                  docRef={reportDocRef}
                  reportData={buildTranscriptPayload() || undefined}
                >
                  <div className="space-y-6 py-4 text-slate-900">
                    {combinedExams.length === 0 ? (
                      <div className="p-6 sm:p-10 text-center rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                        <AlertCircle className="h-10 w-10 text-amber-500 mx-auto" />
                        <h3 className="text-sm font-bold text-slate-900">
                          No Examination Results Recorded
                        </h3>
                        <p className="text-xs text-slate-600 max-w-md mx-auto">
                          No verified subject marks have been entered for {selectedStudent.name} yet. Enter marks below or wait for teacher submissions.
                        </p>
                        <Button
                          type="button"
                          onClick={() => openMarksEditor(selectedStudent)}
                          className="print:hidden min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                        >
                          <Plus className="h-4 w-4 mr-1.5" /> Enter Exam Marks
                        </Button>
                      </div>
                    ) : (
                      <>
                        {/* 4 Metric Badges */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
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

                          <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 text-center">
                            <p className="text-xs font-semibold text-indigo-700 uppercase tracking-wider">
                              Rank &amp; Standing
                            </p>
                            <h3 className="text-xl font-bold text-indigo-700 mt-1 font-mono">
                              {selectedMetrics?.classRank || '—'} {selectedStanding ? `(${selectedStanding.label})` : ''}
                            </h3>
                          </div>
                        </div>

                        {/* Subject-Wise Table */}
                        <div className="overflow-x-auto overscroll-x-contain border border-slate-200 rounded-xl bg-white">
                          <table className="min-w-full divide-y divide-slate-200 text-xs text-left text-slate-900">
                            <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                              <tr>
                                <th className="px-3 sm:px-4 py-3 font-semibold whitespace-nowrap">Subject Title</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-center whitespace-nowrap">Obtained</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-center whitespace-nowrap">Total</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-center whitespace-nowrap">Grade</th>
                                <th className="px-3 sm:px-4 py-3 font-semibold text-right whitespace-nowrap">Result Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-medium bg-white">
                              {combinedExams.map((exam, idx) => {
                                const totalMarks = Number(exam.totalMarks) || 0;
                                const obtainedMarks = Number(exam.obtainedMarks) || 0;
                                const isAb = exam.grade?.trim().toUpperCase() === 'AB';
                                const pass = !isAb && totalMarks > 0 && (obtainedMarks / totalMarks) >= 0.4;
                                return (
                                  <tr key={idx} className="hover:bg-slate-50/70">
                                    <td className="px-3 sm:px-4 py-3 font-bold text-slate-900 whitespace-nowrap">
                                      <div>{exam.subject}</div>
                                      {exam.session && (
                                        <div className="text-[10px] font-normal text-slate-500">{exam.session}</div>
                                      )}
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 text-center font-semibold text-slate-800 whitespace-nowrap">
                                      {isAb ? 'AB (0)' : obtainedMarks}
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 text-center text-slate-600 whitespace-nowrap">{totalMarks}</td>
                                    <td className="px-3 sm:px-4 py-3 text-center font-bold text-slate-800 whitespace-nowrap">
                                      {isAb ? 'AB' : exam.grade || calculateGrade(obtainedMarks, totalMarks)}
                                    </td>
                                    <td className="px-3 sm:px-4 py-3 text-right whitespace-nowrap">
                                      <span
                                        className={cn(
                                          'px-2 py-0.5 rounded text-[10px] font-bold uppercase border',
                                          isAb
                                            ? 'bg-amber-50 text-amber-700 border-amber-200'
                                            : pass
                                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                            : 'bg-rose-50 text-rose-700 border-rose-200'
                                        )}
                                      >
                                        {isAb ? 'Absent (AB)' : pass ? 'Passed' : 'Retake Required'}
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

      {/* Enter / Edit Exam Marks Modal */}
      {(() => {
        const modalStudent = students.find((s) => s.id === marksStudentId);
        const isModalTermLocked = isSessionLocked(marksSession, modalStudent?.classId);
        return (
      <AppModal
        isOpen={isMarksModalOpen}
        onClose={() => !isSavingMarks && setIsMarksModalOpen(false)}
        title="Enter / Edit Student Exam Marks"
        subtitle="Record subject-wise obtained & total marks, absent (AB) status, standing, and remarks."
        maxWidth="lg"
      >
        <form onSubmit={handleSaveExamMarks} className="space-y-4">
          {isModalTermLocked && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <Lock className="h-4 w-4 shrink-0" />
              <span>
                <strong>{marksSession}</strong> is currently published &amp; locked. Inputs are disabled until unlocked.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Candidate Student *
              </label>
              <SearchBar
                value={candidateSearch}
                onChange={setCandidateSearch}
                placeholder="Filter candidate by name, RegNo, or father name..."
                ariaLabel="Filter candidate student"
                clearOnEscape
                showResultCount
                resultCount={filteredModalCandidates.length}
                totalCount={students.length}
                accentColor="emerald"
                className="mb-2"
              />
              <select
                required
                value={marksStudentId}
                onChange={(e) => handleModalStudentOrSessionChange(e.target.value, marksSession)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                {filteredModalCandidates.map((s) => {
                  const cls = classes.find((c) => c.id === s.classId);
                  return (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.regNo || s.schoolId}) {cls ? `— ${cls.name} ${cls.section}` : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Term / Session *
              </label>
              <input
                required
                list="principal-exam-sessions"
                value={marksSession}
                onChange={(e) => handleModalStudentOrSessionChange(marksStudentId, e.target.value)}
                placeholder="e.g. Final Term 2026"
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              />
              <datalist id="principal-exam-sessions">
                {availableTerms.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                Subject Marks
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isModalTermLocked}
                onClick={() =>
                  setSubjectDrafts((prev) => [
                    ...prev,
                    { subject: BLS_OFFICIAL_SUBJECTS[0] || 'English', obtainedMarks: '', totalMarks: '100', isAbsent: false },
                  ])
                }
                className="min-h-[44px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Subject
              </Button>
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto pr-1 custom-scrollbar">
              {subjectDrafts.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700"
                >
                  <div className="col-span-12 sm:col-span-4">
                    <input
                      type="text"
                      list="principal-subject-list"
                      placeholder="Subject"
                      disabled={isModalTermLocked}
                      value={row.subject}
                      onChange={(e) =>
                        setSubjectDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, subject: e.target.value } : item))
                        )
                      }
                      className="w-full min-h-[44px] h-11 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-60"
                    />
                  </div>
                  <div className="col-span-4 sm:col-span-3">
                    <input
                      type="number"
                      min="0"
                      placeholder={row.isAbsent ? 'AB' : 'Obtained'}
                      disabled={isModalTermLocked || Boolean(row.isAbsent)}
                      value={row.isAbsent ? '0' : row.obtainedMarks}
                      onChange={(e) =>
                        setSubjectDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, obtainedMarks: e.target.value } : item))
                        )
                      }
                      className="w-full min-h-[44px] h-11 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 text-xs font-mono text-slate-900 dark:text-white disabled:opacity-60"
                    />
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <input
                      type="number"
                      min="1"
                      placeholder="Total"
                      disabled={isModalTermLocked}
                      value={row.totalMarks}
                      onChange={(e) =>
                        setSubjectDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, totalMarks: e.target.value } : item))
                        )
                      }
                      className="w-full min-h-[44px] h-11 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 text-xs font-mono text-slate-900 dark:text-white disabled:opacity-60"
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-2">
                    <button
                      type="button"
                      disabled={isModalTermLocked}
                      aria-pressed={Boolean(row.isAbsent)}
                      aria-label={`Mark ${row.subject || 'subject'} Absent (AB)`}
                      onClick={() =>
                        setSubjectDrafts((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  isAbsent: !item.isAbsent,
                                  obtainedMarks: !item.isAbsent ? '0' : '',
                                }
                              : item
                          )
                        )
                      }
                      className={cn(
                        'w-full min-h-[44px] h-11 rounded-lg border text-[11px] font-extrabold uppercase transition-colors disabled:opacity-60',
                        row.isAbsent
                          ? 'bg-amber-500 text-white border-amber-600'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-amber-400'
                      )}
                    >
                      AB
                    </button>
                  </div>
                  <div className="col-span-2 sm:col-span-1 flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={isModalTermLocked || subjectDrafts.length <= 1}
                      onClick={() =>
                        setSubjectDrafts((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      aria-label="Remove subject row"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
              <datalist id="principal-subject-list">
                {BLS_OFFICIAL_SUBJECTS.map((sub) => (
                  <option key={sub} value={sub} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Academic Standing
              </label>
              <select
                disabled={isModalTermLocked}
                value={marksStanding}
                onChange={(e) => setMarksStanding(e.target.value as ExamResult['standing'])}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-60"
              >
                <option value="PROMOTED">PROMOTED</option>
                <option value="PROBATION">REVIEW (Probation)</option>
                <option value="HELD">HOLD (Retain)</option>
              </select>
            </div>
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Principal Remarks
              </label>
              <input
                type="text"
                disabled={isModalTermLocked}
                placeholder="e.g. Excellent progress"
                value={marksRemarks}
                onChange={(e) => setMarksRemarks(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white disabled:opacity-60"
              />
            </div>
          </div>

          <div className="pt-3 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSavingMarks}
              onClick={() => setIsMarksModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSavingMarks || isModalTermLocked}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isSavingMarks ? 'Saving...' : 'Save Exam Marks'}
            </Button>
          </div>
        </form>
      </AppModal>
        );
      })()}

      {/* Publish / Lock Term Results Modal */}
      <AppModal
        isOpen={isPublishModalOpen}
        onClose={() => !isPublishingTerm && setIsPublishModalOpen(false)}
        title="Publish & Lock Term Results"
        subtitle="Compute official class ranks, notify parents, and lock term marks against edits."
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Term / Session
              </label>
              <select
                value={publishSession}
                onChange={(e) => setPublishSession(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                {availableTerms.map((term) => (
                  <option key={term} value={term}>
                    {term}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Class Scope
              </label>
              <select
                value={publishClassId}
                onChange={(e) => setPublishClassId(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="ALL">All Classes</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    Class {c.name} ({c.section})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {lockedTerms[`${publishSession.trim().toLowerCase()}::${publishClassId}`] ? (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
              This term scope is currently <strong>Published &amp; Locked</strong>. Unlocking allows Principal mark edits again.
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200">
              Publishing will calculate class ranks (#1, #2...), push notifications to Parents, and lock marks for <strong>{publishSession}</strong>.
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isPublishingTerm}
              onClick={() => setIsPublishModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isPublishingTerm}
              onClick={handlePublishAndLockTerm}
              className={cn(
                'min-h-[44px] h-auto py-2 px-5 rounded-xl text-white text-xs font-semibold shadow-sm w-full sm:w-auto',
                lockedTerms[`${publishSession.trim().toLowerCase()}::${publishClassId}`]
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-indigo-600 hover:bg-indigo-500'
              )}
            >
              {isPublishingTerm ? (
                'Publishing...'
              ) : lockedTerms[`${publishSession.trim().toLowerCase()}::${publishClassId}`] ? (
                <>
                  <Unlock className="h-3.5 w-3.5 mr-1.5" /> Unlock Term
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5 mr-1.5" /> Publish &amp; Lock Term
                </>
              )}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
