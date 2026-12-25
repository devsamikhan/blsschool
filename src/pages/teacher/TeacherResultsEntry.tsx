import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { EVENTS, useEventListener } from '../../lib/events';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { User, Class, ExamResult, AttendanceRecord } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getAllUsers,
  getAllExamResults,
  getAllAttendance,
  createExamResult,
  updateExamResult,
} from '../../lib/api';
import { autoGrade, autoStanding } from '@/lib/grading';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Save, ArrowLeft, Trophy, Loader2, Lock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';

export default function TeacherResultsEntry() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [assignedClasses, setAssignedClasses] = useState<(Class & { subject: string })[]>([]);
  const [selectedClass, setSelectedClass] = useState<string>('');
  const [assignedSubject, setAssignedSubject] = useState<string>('');
  const [selectedSubject, setSelectedSubject] = useState<string>('');
  const [session, setSession] = useState<string>('Final Term 2026');
  const [defaultTotalMarks, setDefaultTotalMarks] = useState<string>('100');
  const [students, setStudents] = useState<User[]>([]);
  const [candidateSearch, setCandidateSearch] = useState<string>('');
  const [existingResults, setExistingResults] = useState<ExamResult[]>([]);
  const [approvedAttendance, setApprovedAttendance] = useState<AttendanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  // Match MobileBottomNav soft-keyboard visibility so sticky submit bar has zero floating gap
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isTextInputElement = (el: Element | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type?.toLowerCase() || 'text';
        return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden'].includes(type);
      }
      return false;
    };
    let blurTimer: number | undefined;
    const evaluateKeyboard = () => {
      if (window.innerWidth >= 1024) {
        setIsKeyboardOpen(false);
        return;
      }
      const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
      const vv = window.visualViewport;
      const viewportShrunk = vv ? window.innerHeight - vv.height > 140 : false;
      setIsKeyboardOpen(viewportShrunk || (isCoarse && isTextInputElement(document.activeElement)));
    };
    const onFocusIn = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      evaluateKeyboard();
    };
    const onFocusOut = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(evaluateKeyboard, 100);
    };
    window.addEventListener('resize', evaluateKeyboard);
    window.visualViewport?.addEventListener('resize', evaluateKeyboard);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    evaluateKeyboard();
    return () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      window.removeEventListener('resize', evaluateKeyboard);
      window.visualViewport?.removeEventListener('resize', evaluateKeyboard);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  const mobileObtainedRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const desktopObtainedRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Marks state: { studentId: { obtained, total, grade, remarks } }
  const [marksData, setMarksData] = useState<Record<string, { obtained: string, total: string, grade: string, remarks: string }>>({});

  const fetchData = useCallback(async () => {
    if (!user) return;
    try {
      const [tClasses, allClasses, allResults, allAttendance] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllExamResults(),
        getAllAttendance().catch(() => [] as AttendanceRecord[]),
      ]);

      const mapped = tClasses.map(tc => {
        const c = allClasses.find(cls => cls.id === tc.classId);
        return { ...c, subject: tc.subject } as Class & { subject: string };
      }).filter(c => c.name);

      setAssignedClasses(mapped);
      setExistingResults(allResults);
      setApprovedAttendance(
        allAttendance.filter(
          (rec) => rec.classId !== '__TEACHER_ATTENDANCE__' && rec.approvalStatus === 'approved'
        )
      );
    } catch {
      toast.error('Failed to load data');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  const availableSubjects = useMemo(() => {
    const cls = assignedClasses.find((c) => c.id === selectedClass);
    const fromClass = cls?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    return Array.from(new Set([...fromClass, ...fromUser, ...BLS_OFFICIAL_SUBJECTS]));
  }, [assignedClasses, selectedClass, user]);

  const buildInitialMarks = useCallback(
    (
      studentList: User[],
      subjectName: string,
      sessionName: string,
      resultsList: ExamResult[],
      fallbackTotal = '100'
    ) => {
      const normalizedSession = sessionName.trim().toLowerCase();
      const normalizedSubject = subjectName.trim().toLowerCase();
      const initial: Record<string, { obtained: string; total: string; grade: string; remarks: string }> = {};

      studentList.forEach((s) => {
        const existing = resultsList.find(
          (r) => r.studentId === s.id && r.session.trim().toLowerCase() === normalizedSession
        );
        const existingExam = existing?.exams?.find(
          (ex) => ex.subject.trim().toLowerCase() === normalizedSubject
        );

        if (existingExam) {
          initial[s.id] = {
            obtained: String(existingExam.obtainedMarks),
            total: String(existingExam.totalMarks),
            grade: existingExam.grade,
            remarks: existing?.remarks || '',
          };
        } else {
          initial[s.id] = {
            obtained: '',
            total: fallbackTotal || '100',
            grade: '-',
            remarks: existing?.remarks || '',
          };
        }
      });

      return initial;
    },
    []
  );

  const handleClassSelect = async (classId: string, subject: string) => {
    setSelectedClass(classId);
    setAssignedSubject(subject);
    setCandidateSearch('');

    const cls = assignedClasses.find((c) => c.id === classId);
    const fromClass = cls?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const subjectChoices = Array.from(new Set([...fromClass, ...fromUser, ...BLS_OFFICIAL_SUBJECTS]));
    const resolvedSubject =
      !subject || subject === 'All Subjects' ? subjectChoices[0] || 'English' : subject;
    setSelectedSubject(resolvedSubject);

    setIsSaving(true);
    try {
      const [allUsers, allResults, allAttendance] = await Promise.all([
        getAllUsers(),
        getAllExamResults(),
        getAllAttendance().catch(() => [] as AttendanceRecord[]),
      ]);
      setExistingResults(allResults);
      setApprovedAttendance(
        allAttendance.filter(
          (rec) => rec.classId !== '__TEACHER_ATTENDANCE__' && rec.approvalStatus === 'approved'
        )
      );
      const filtered = allUsers.filter(
        (u) => u.role === 'student' && u.status === 'active' && u.classId === classId
      );
      setStudents(filtered);
      setMarksData(buildInitialMarks(filtered, resolvedSubject, session, allResults, defaultTotalMarks));
    } catch {
      toast.error('Failed to load students');
    } finally {
      setIsSaving(false);
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedClass || !selectedSubject || students.length === 0) return;
    setMarksData(buildInitialMarks(students, selectedSubject, session, existingResults, defaultTotalMarks));
  }, [selectedClass, selectedSubject, session, students, existingResults, buildInitialMarks, defaultTotalMarks]);

  const computeStudentApprovedAttendance = useCallback(
    (studentId: string): { percent: number; hasRecords: boolean } => {
      const byDate = new Map<string, 'present' | 'absent' | 'late' | 'leave'>();
      for (const rec of approvedAttendance) {
        if (!rec?.date || rec.approvalStatus !== 'approved') continue;
        const entry = rec.records?.find((r) => r.studentId === studentId);
        if (!entry) continue;
        byDate.set(rec.date, entry.status);
      }
      const total = byDate.size;
      if (total === 0) return { percent: 0, hasRecords: false };
      let attended = 0;
      for (const status of byDate.values()) {
        if (status === 'present' || status === 'late') attended += 1;
      }
      return { percent: Math.round((attended / total) * 100), hasRecords: true };
    },
    [approvedAttendance]
  );

  const publishedStudentIds = useMemo(() => {
    const normalizedSession = session.trim().toLowerCase();
    const set = new Set<string>();
    for (const r of existingResults) {
      if (
        r.isPublished === true &&
        r.classId === selectedClass &&
        r.session.trim().toLowerCase() === normalizedSession
      ) {
        set.add(r.studentId);
      }
    }
    return set;
  }, [existingResults, selectedClass, session]);

  const hasAnyPublishedForSession = publishedStudentIds.size > 0;
  const allStudentsPublished =
    students.length > 0 && students.every((s) => publishedStudentIds.has(s.id));

  const calculateGrade = (obtained: number, total: number) => autoGrade(obtained, total);

  const handleDefaultTotalChange = (value: string) => {
    setDefaultTotalMarks(value);
    const parsedTotal = parseFloat(value) || 100;
    setMarksData((prev) => {
      const next: typeof prev = {};
      Object.entries(prev).forEach(([sid, entry]) => {
        if (publishedStudentIds.has(sid)) {
          next[sid] = entry;
          return;
        }
        const hasObtained = entry.obtained.trim() !== '';
        const obs = parseFloat(entry.obtained) || 0;
        next[sid] = {
          ...entry,
          total: value,
          grade: hasObtained ? calculateGrade(obs, parsedTotal) : '-',
        };
      });
      return next;
    });
  };

  const filteredStudents = useMemo(() => {
    if (!candidateSearch.trim()) return students;
    return smartSearchFilter(students, candidateSearch, (s) => [
      { value: s.name, weight: 1.35 },
      { value: s.regNo, weight: 1.45, isId: true },
      { value: s.schoolId, weight: 1.35, isId: true },
    ]);
  }, [students, candidateSearch]);

  const handleMarkChange = (studentId: string, field: string, value: string) => {
    if (publishedStudentIds.has(studentId)) return;
    setMarksData(prev => {
      const current = prev[studentId] || { obtained: '', total: defaultTotalMarks || '100', grade: '-', remarks: '' };
      const updated = { ...current, [field]: value };
      if (field === 'obtained' || field === 'total') {
        if (updated.obtained.trim() === '') {
          updated.grade = '-';
        } else {
          const obs = parseFloat(updated.obtained) || 0;
          const tot = parseFloat(updated.total) || 100;
          updated.grade = calculateGrade(obs, tot);
        }
      }
      return { ...prev, [studentId]: updated };
    });
  };

  const handleSaveResults = async () => {
    if (!selectedClass || !selectedSubject || students.length === 0) return;
    const cleanSession = session.trim();
    if (!cleanSession) {
      toast.error('Please enter an exam term / session name.');
      return;
    }

    const enteredStudents = students.filter((s) => {
      if (publishedStudentIds.has(s.id)) return false;
      const val = marksData[s.id]?.obtained;
      return val !== undefined && val.trim() !== '' && !isNaN(Number(val));
    });

    if (allStudentsPublished) {
      toast.error('Published by Principal — edits locked.');
      return;
    }

    if (enteredStudents.length === 0) {
      toast.error('Please enter marks for at least one unpublished student before submitting.');
      return;
    }

    for (const student of enteredStudents) {
      const data = marksData[student.id];
      const obt = Number(data.obtained);
      const tot = Number(data.total);
      if (isNaN(tot) || tot <= 0) {
        toast.error(`Invalid total marks for ${student.name}.`);
        return;
      }
      if (obt < 0 || obt > tot) {
        toast.error(`Obtained marks for ${student.name} must be between 0 and ${tot}.`);
        return;
      }
    }

    setIsSaving(true);
    try {
      const normalizedSession = cleanSession.toLowerCase();
      const normalizedSubject = selectedSubject.trim().toLowerCase();

      const promises = enteredStudents.map(async (student) => {
        const data = marksData[student.id];
        const obt = parseFloat(data.obtained);
        const tot = parseFloat(data.total) || 100;
        const grade = autoGrade(obt, tot);
        const attendanceCalc = computeStudentApprovedAttendance(student.id);

        const subjectExam = {
          subject: selectedSubject,
          totalMarks: tot,
          obtainedMarks: obt,
          grade,
        };

        const existing = existingResults.find(
          (r) => r.studentId === student.id && r.session.trim().toLowerCase() === normalizedSession
        );

        if (existing?.isPublished === true) {
          throw new Error(`Results for ${student.name} are already published by Principal and locked.`);
        }

        if (existing) {
          const existingExams = Array.isArray(existing.exams) ? existing.exams : [];
          const hasSubject = existingExams.some(
            (ex) => ex.subject.trim().toLowerCase() === normalizedSubject
          );
          const mergedExams = hasSubject
            ? existingExams.map((ex) =>
                ex.subject.trim().toLowerCase() === normalizedSubject ? subjectExam : ex
              )
            : [...existingExams, subjectExam];

          const aggObt = mergedExams.reduce((sum, ex) => sum + (Number(ex.obtainedMarks) || 0), 0);
          const aggTot = mergedExams.reduce((sum, ex) => sum + (Number(ex.totalMarks) || 0), 0);
          const pct = aggTot > 0 ? (aggObt / aggTot) * 100 : 0;
          const standing: ExamResult['standing'] = autoStanding(pct);

          await updateExamResult(existing.id, {
            classId: selectedClass,
            session: cleanSession,
            exams: mergedExams,
            attendance: attendanceCalc.percent,
            standing,
            isPublished: false,
            remarks: data.remarks?.trim() || existing.remarks || 'Performance recorded.',
          });
        } else {
          const pct = tot > 0 ? (obt / tot) * 100 : 0;
          const payload: Omit<ExamResult, 'id'> = {
            studentId: student.id,
            classId: selectedClass,
            session: cleanSession,
            exams: [subjectExam],
            attendance: attendanceCalc.percent,
            rank: 'N/A',
            standing: autoStanding(pct),
            remarks: data.remarks?.trim() || 'Performance recorded.',
            isPublished: false,
            createdAt: new Date().toISOString(),
          };
          await createExamResult(payload);
        }
        // IMPORTANT: Do NOT send parent result notifications on teacher draft save.
        // Parents are strictly excluded until Principal publishes the result (isPublished: true).
      });

      await Promise.all(promises);
      toast.success(
        `Saved ${enteredStudents.length} unpublished draft result(s) for ${selectedSubject}. Waiting for Principal review & publish.`
      );
      navigate('/teacher/dashboard');
    } catch {
      toast.error('Failed to submit results');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading && assignedClasses.length === 0) return (
    <div className="flex items-center justify-center py-24">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="space-y-5 sm:space-y-6 max-w-6xl mx-auto pb-28 md:pb-16">
      <div className="flex flex-wrap items-center gap-3 sm:gap-4 mb-2 sm:mb-4">
        <Button
          variant="ghost"
          onClick={() => (selectedClass ? setSelectedClass('') : navigate('/teacher/dashboard'))}
          className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-800 shrink-0"
        >
          <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
        </Button>
        <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
          Exam Results Entry
        </h1>
      </div>

      {!selectedClass ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {assignedClasses.map((cls, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleClassSelect(cls.id, cls.subject)}
              className="text-left min-h-[44px] bg-white p-5 sm:p-6 rounded-2xl border border-slate-100 shadow-sm hover:shadow-md hover:border-primary/40 transition-all cursor-pointer group dark:bg-slate-900 dark:border-slate-800"
            >
              <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center text-primary mb-4 sm:mb-5 group-hover:bg-primary group-hover:text-white transition-colors">
                <Trophy className="h-6 w-6" />
              </div>
              <h3 className="lms-card-title break-words">
                {cls.name}{' '}
                {cls.section ? (
                  <span className="text-sm font-normal text-slate-400">({cls.section})</span>
                ) : null}
              </h3>
              <p className="lms-meta mt-1.5 break-words">Subject: {cls.subject}</p>
              <div className="mt-4 sm:mt-5 flex items-center gap-2 text-primary font-semibold text-sm">
                Enter Marks <ArrowLeft className="h-4 w-4 rotate-180" />
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm dark:bg-slate-900 dark:border-slate-800">
          <div className="p-4 sm:p-6 rounded-t-2xl border-b border-slate-100 flex flex-col lg:flex-row justify-between lg:items-center gap-4 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-800/30">
            <div className="min-w-0">
              <h2 className="lms-section-title break-words">
                Class {assignedClasses.find(c => c.id === selectedClass)?.name} — {selectedSubject}
              </h2>
              <p className="lms-meta mt-0.5 break-words">
                Enter marks for students in this class. Blank rows are skipped.
              </p>
            </div>
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-end gap-2.5 sm:gap-3 w-full lg:w-auto">
              <div className="col-span-2 sm:w-44">
                <Label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                  Term / Session
                </Label>
                <Input
                  type="text"
                  value={session}
                  onChange={(e) => setSession(e.target.value)}
                  placeholder="e.g. Final Term 2026"
                  className="min-h-[44px] w-full text-base sm:text-xs not-italic font-semibold rounded-xl"
                />
              </div>
              <div className="col-span-1 sm:w-28">
                <Label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                  Total Marks
                </Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={1}
                  value={defaultTotalMarks}
                  onChange={(e) => handleDefaultTotalChange(e.target.value)}
                  placeholder="100"
                  className="min-h-[44px] w-full text-center text-base sm:text-xs not-italic font-bold rounded-xl"
                />
              </div>
              {(!assignedSubject || assignedSubject === 'All Subjects') && (
                <div className="col-span-1 sm:w-auto">
                  <Label className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-1">
                    Subject
                  </Label>
                  <select
                    value={selectedSubject}
                    onChange={(e) => setSelectedSubject(e.target.value)}
                    className="min-h-[44px] w-full sm:w-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {availableSubjects.map((subj) => (
                      <option key={subj} value={subj}>
                        {subj}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <Button
                onClick={handleSaveResults}
                disabled={isLoading || isSaving || students.length === 0 || allStudentsPublished}
                className="hidden md:inline-flex font-semibold text-sm px-6 min-h-[44px] rounded-xl shrink-0"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 shrink-0 animate-spin" /> Saving...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-2 shrink-0" /> Submit to Principal
                  </>
                )}
              </Button>
            </div>
          </div>

          {/* Read-Only Published Results Banner */}
          {hasAnyPublishedForSession && (
            <div className="mx-4 sm:mx-6 mt-4 p-3.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <Lock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-bold">Published by Principal — edits locked</p>
                <p className="text-[11px] opacity-90">
                  {allStudentsPublished
                    ? `All ${publishedStudentIds.size} student result(s) in "${session.trim()}" have been published and are strictly read-only.`
                    : `${publishedStudentIds.size} of ${students.length} student result(s) in "${session.trim()}" are published and locked.`}
                </p>
              </div>
            </div>
          )}

          {/* Candidate Search Bar (preserves unsaved marks in hidden rows) */}
          {students.length > 0 && (
            <div className="px-4 sm:px-6 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white dark:bg-slate-900">
              <SearchBar
                value={candidateSearch}
                onChange={setCandidateSearch}
                placeholder="Filter students by name, RegNo, or school ID..."
                ariaLabel="Filter students in marks entry"
                showResultCount
                resultCount={filteredStudents.length}
                totalCount={students.length}
                accentColor="emerald"
                className="w-full sm:w-80"
              />
              {candidateSearch.trim() !== '' && (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Showing {filteredStudents.length} of {students.length} students (unsaved marks in other rows are preserved)
                </span>
              )}
            </div>
          )}

          {/* Mobile Stacked Student Mark Cards (< md) */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {students.length === 0 ? (
              <div className="px-4 py-12 text-center text-sm text-slate-400">
                No active students enrolled in this class yet.
              </div>
            ) : filteredStudents.length === 0 ? (
              <div className="px-4 py-10 text-center space-y-2">
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  No students match &ldquo;{candidateSearch.trim()}&rdquo;.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCandidateSearch('')}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Filter
                </Button>
              </div>
            ) : (
              filteredStudents.map((s, index) => {
                const rowData = marksData[s.id] || {
                  obtained: '',
                  total: defaultTotalMarks || '100',
                  grade: '-',
                  remarks: '',
                };
                const rollLabel = s.regNo || s.schoolId || 'STU-ID';
                const isLast = index >= filteredStudents.length - 1;
                const isRowPublished = publishedStudentIds.has(s.id);
                const attInfo = computeStudentApprovedAttendance(s.id);

                return (
                  <div key={s.id} className={cn('p-4 space-y-3 bg-white dark:bg-slate-900', isRowPublished && 'bg-amber-50/30 dark:bg-amber-950/10')}>
                    {/* Student Header + Auto Grade Badge */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-bold text-slate-900 dark:text-white break-words">
                            {s.name}
                          </span>
                          {isRowPublished && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
                              <Lock className="h-2.5 w-2.5" /> Published
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5 break-all">
                          ID: {rollLabel} &bull; Att: {attInfo.hasRecords ? `${attInfo.percent}%` : 'N/A'}
                        </div>
                      </div>
                      <div className="flex flex-col items-center shrink-0">
                        <span
                          className={`inline-flex items-center justify-center w-11 h-11 rounded-full font-black text-xs border-2 ${
                            rowData.grade === 'F'
                              ? 'bg-rose-50 text-rose-600 border-rose-200 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-800'
                              : rowData.grade === '-'
                              ? 'bg-slate-50 text-slate-400 border-slate-200 dark:bg-slate-800 dark:text-slate-500 dark:border-slate-700'
                              : 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800'
                          }`}
                        >
                          {rowData.grade || '-'}
                        </span>
                        <span className="text-[10px] font-semibold text-slate-400 mt-0.5">Grade</span>
                      </div>
                    </div>

                    {/* Side-by-side Obtained / Total Marks */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">
                          Obtained Marks
                        </Label>
                        <Input
                          ref={(el) => {
                            mobileObtainedRefs.current[s.id] = el;
                          }}
                          type="number"
                          inputMode="decimal"
                          enterKeyHint={isLast ? 'done' : 'next'}
                          min={0}
                          disabled={isRowPublished}
                          value={rowData.obtained}
                          onChange={(e) => handleMarkChange(s.id, 'obtained', e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const nextStudent = filteredStudents[index + 1];
                              if (nextStudent) {
                                mobileObtainedRefs.current[nextStudent.id]?.focus();
                              } else {
                                (e.currentTarget as HTMLInputElement).blur();
                              }
                            }
                          }}
                          className="min-h-[44px] w-full text-center text-base not-italic font-bold rounded-xl scroll-mb-32 scroll-mt-20"
                          placeholder="--"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">
                          Total (Custom)
                        </Label>
                        <Input
                          type="number"
                          inputMode="decimal"
                          tabIndex={-1}
                          min={1}
                          disabled={isRowPublished}
                          value={rowData.total}
                          onChange={(e) => handleMarkChange(s.id, 'total', e.target.value)}
                          className="min-h-[44px] w-full text-center text-base not-italic font-semibold rounded-xl opacity-85 scroll-mb-32 scroll-mt-20"
                          placeholder={defaultTotalMarks || '100'}
                        />
                      </div>
                    </div>

                    {/* Full-width Remarks */}
                    <div>
                      <Label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">
                        Remarks
                      </Label>
                      <Input
                        disabled={isRowPublished}
                        value={rowData.remarks}
                        onChange={(e) => handleMarkChange(s.id, 'remarks', e.target.value)}
                        className="min-h-[44px] w-full text-base not-italic rounded-xl scroll-mb-32 scroll-mt-20"
                        placeholder="e.g. Excellent progress..."
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Sticky Mobile Bottom Submit Bar */}
          {students.length > 0 && (
            <div
              className={cn(
                'md:hidden sticky z-30 p-3.5 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-[0_-4px_20px_rgba(15,23,42,0.08)] rounded-b-2xl',
                isKeyboardOpen
                  ? 'bottom-2'
                  : 'bottom-[calc(3.5625rem+env(safe-area-inset-bottom,0px))]'
              )}
            >
              <Button
                onClick={handleSaveResults}
                disabled={isLoading || isSaving || students.length === 0 || allStudentsPublished}
                className="font-semibold text-sm w-full min-h-[44px] rounded-xl"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 shrink-0 animate-spin" /> Saving Results...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-2 shrink-0" /> Submit to Principal
                  </>
                )}
              </Button>
            </div>
          )}

          {/* Fast Desktop Table (md and up) */}
          <div className="hidden md:block overflow-x-auto overscroll-x-contain">
            <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-800">
              <thead className="bg-slate-50/50 dark:bg-slate-800/30">
                <tr>
                  <th className="px-6 py-4 text-left lms-table-header">Student Name</th>
                  <th className="px-6 py-4 text-center lms-table-header">Obtained Marks</th>
                  <th className="px-6 py-4 text-center lms-table-header">Total Marks</th>
                  <th className="px-6 py-4 text-center lms-table-header">Grade</th>
                  <th className="px-6 py-4 text-left lms-table-header">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 bg-white dark:divide-slate-800 dark:bg-slate-900">
                {students.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-sm text-slate-400">
                      No active students enrolled in this class yet.
                    </td>
                  </tr>
                ) : filteredStudents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-10 text-center space-y-2">
                      <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                        No students match &ldquo;{candidateSearch.trim()}&rdquo;.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setCandidateSearch('')}
                        className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                      >
                        Clear Filter
                      </Button>
                    </td>
                  </tr>
                ) : (
                  filteredStudents.map((s, index) => {
                    const isRowPublished = publishedStudentIds.has(s.id);
                    const attInfo = computeStudentApprovedAttendance(s.id);
                    return (
                    <tr key={s.id} className={cn('hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors', isRowPublished && 'bg-amber-50/30 dark:bg-amber-950/10')}>
                      <td className="px-6 py-5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">{s.name}</span>
                          {isRowPublished && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
                              <Lock className="h-2.5 w-2.5" /> Published
                            </span>
                          )}
                        </div>
                        <div className="lms-meta">
                          ID: {s.regNo || s.schoolId} &bull; Att: {attInfo.hasRecords ? `${attInfo.percent}%` : 'N/A'}
                        </div>
                      </td>
                      <td className="px-8 py-6 text-center">
                        <Input
                          ref={(el) => {
                            desktopObtainedRefs.current[s.id] = el;
                          }}
                          type="number"
                          inputMode="decimal"
                          enterKeyHint={index < filteredStudents.length - 1 ? 'next' : 'done'}
                          min={0}
                          disabled={isRowPublished}
                          value={marksData[s.id]?.obtained ?? ''}
                          onChange={(e) => handleMarkChange(s.id, 'obtained', e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const nextStudent = filteredStudents[index + 1];
                              if (nextStudent) {
                                desktopObtainedRefs.current[nextStudent.id]?.focus();
                              }
                            }
                          }}
                          className="w-24 mx-auto text-center not-italic font-bold"
                          placeholder="--"
                        />
                      </td>
                      <td className="px-8 py-6 text-center">
                        <Input
                          type="number"
                          inputMode="decimal"
                          tabIndex={-1}
                          min={1}
                          disabled={isRowPublished}
                          value={marksData[s.id]?.total ?? (defaultTotalMarks || '100')}
                          onChange={(e) => handleMarkChange(s.id, 'total', e.target.value)}
                          className="w-24 mx-auto text-center not-italic opacity-70"
                          placeholder={defaultTotalMarks || '100'}
                        />
                      </td>
                      <td className="px-8 py-6 text-center">
                        <span className={`inline-flex items-center justify-center w-10 h-10 rounded-full font-black text-xs border-2 ${
                          marksData[s.id]?.grade === 'F'
                            ? 'bg-rose-50 text-rose-500 border-rose-100 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-800'
                            : 'bg-emerald-50 text-emerald-500 border-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800'
                        }`}>
                          {marksData[s.id]?.grade || '-'}
                        </span>
                      </td>
                      <td className="px-8 py-6">
                        <Input
                          disabled={isRowPublished}
                          value={marksData[s.id]?.remarks ?? ''}
                          onChange={(e) => handleMarkChange(s.id, 'remarks', e.target.value)}
                          className="min-w-[200px] not-italic"
                          placeholder="e.g. Excellent progress..."
                        />
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
