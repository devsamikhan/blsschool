import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Homework, Submission, Class, User } from '../../types';
import { 
  getHomeworkById, getSubmissionsByHomework, 
  getAllClasses, getAllUsers, createParentNotification
} from '../../lib/api';
import { checkSubmission } from '../../lib/DataManager';
import { reactiveStore } from '../../lib/reactiveStore';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { 
  ArrowLeft, CheckCircle2, Clock, XCircle, FileText, 
  Download, Award, AlertCircle, Sparkles, Send, 
  Users, Check, MessageSquare, ChevronRight, X, Eye, FileCheck
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { Card } from '../../components/ui/card';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { AppModal } from '../../components/common/AppModal';

const QUICK_FEEDBACK_PRESETS = [
  'Excellent work! Well explained and complete.',
  'Good effort, neat presentation.',
  'Please check calculations in Question 2 & 3.',
  'Improve handwriting and step-by-step layout.',
  'Incomplete answers. Please complete all questions and resubmit.',
  'Well done! Keep up the good academic progress.',
];

export function TeacherHomeworkDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  
  const [homework, setHomework] = useState<Homework | null>(null);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [cls, setCls] = useState<Class | null>(null);
  const [students, setStudents] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeFilter, setActiveFilter] = useState<'all' | 'pending' | 'checked' | 'returned' | 'missing'>('all');

  // Checking Modal State
  const [selectedSubmission, setSelectedSubmission] = useState<Submission | null>(null);
  const [selectedStudentUser, setSelectedStudentUser] = useState<User | null>(null);
  const [marks, setMarks] = useState<number | ''>('');
  const [feedback, setFeedback] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchData = useCallback(async () => {
    if (!id || !user) return;
    setIsLoading(true);
    try {
      const hw = await getHomeworkById(id);
      if (!hw) {
        setHomework(null);
        setSubmissions([]);
        setCls(null);
        setStudents([]);
        return;
      }
      setHomework(hw);

      const [subs, allClasses, allUsers] = await Promise.all([
        getSubmissionsByHomework(id),
        getAllClasses(),
        getAllUsers(),
      ]);

      const c = allClasses.find((x) => x.id === hw.classId);
      setCls(c || null);
      
      const classStudents = allUsers.filter((u) => u.role === 'student' && u.classId === c?.id);
      setStudents(classStudents);
      setSubmissions(subs);
    } catch {
      toast.error('Failed to load homework details');
      navigate('/teacher/homework');
    } finally {
      setIsLoading(false);
    }
  }, [id, user, navigate]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.SUBMISSION_CHANGE, fetchData);

  useEffect(() => {
    const unsubscribe = reactiveStore.subscribe((resource) => {
      if (resource === 'submissions' || resource === 'homework') {
        fetchData();
      }
    });
    return () => unsubscribe();
  }, [fetchData]);

  const openCheckingPanel = (submission: Submission) => {
    const studentUser = students.find((s) => s.id === submission.studentId) || null;
    setSelectedSubmission(submission);
    setSelectedStudentUser(studentUser);
    setMarks(submission.marks !== null && submission.marks !== undefined ? submission.marks : '');
    setFeedback(submission.feedback || '');
  };

  const handleGradeSubmit = async (gradeStatus: 'checked' | 'returned') => {
    if (!selectedSubmission || !homework || !user) return;

    if (gradeStatus === 'checked') {
      if (marks === '' || isNaN(Number(marks))) {
        toast.error('Please enter marks before grading.');
        return;
      }
      if (Number(marks) < 0 || Number(marks) > Number(homework.totalMarks || 100)) {
        toast.error(`Marks must be between 0 and ${homework.totalMarks || 100}`);
        return;
      }
    } else if (gradeStatus === 'returned') {
      if (!feedback.trim()) {
        toast.error('Please provide a reason / note when returning for revision.');
        return;
      }
    }

    try {
      setIsSubmitting(true);
      const marksNum = gradeStatus === 'checked' ? Number(marks) : 0;
      const trimmedFeedback = feedback.trim();

      await checkSubmission(
        selectedSubmission.id,
        selectedSubmission,
        marksNum,
        trimmedFeedback,
        user.id,
        gradeStatus
      );

      await createParentNotification({
        studentId: selectedSubmission.studentId,
        studentName: selectedSubmission.studentName,
        classId: homework.classId,
        title:
          gradeStatus === 'checked'
            ? `Homework Graded: ${homework.title}`
            : `Homework Returned for Revision: ${homework.title}`,
        message:
          gradeStatus === 'checked'
            ? `${homework.subject}: Marks ${marksNum}/${homework.totalMarks}. ${trimmedFeedback ? 'Feedback: ' + trimmedFeedback : ''}`.trim()
            : `${homework.subject}: Returned for revision. ${trimmedFeedback ? 'Feedback: ' + trimmedFeedback : ''}`.trim(),
        type: 'homework',
        senderName: user?.name || 'Teacher',
        senderRole: 'teacher',
        channel: 'push',
        isRead: false,
        createdAt: new Date().toISOString(),
      });

      toast.success(gradeStatus === 'checked' ? 'Marks awarded and saved!' : 'Returned to student for revision.');
      setSelectedSubmission(null);
      fetchData();
    } catch {
      toast.error('Failed to update submission.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const totalStudents = students.length;
  const submittedCount = submissions.length;
  const pendingCount = submissions.filter((s) => s.status === 'pending').length;
  const checkedCount = submissions.filter((s) => s.status === 'checked').length;
  const returnedCount = submissions.filter((s) => s.status === 'returned').length;
  const missingCount = Math.max(0, totalStudents - submittedCount);

  const submittedStudentIds = useMemo(() => new Set(submissions.map((s) => s.studentId)), [submissions]);
  const missingStudents = useMemo(() => students.filter((s) => !submittedStudentIds.has(s.id)), [students, submittedStudentIds]);

  const filteredSubmissions = useMemo(() => {
    if (activeFilter === 'all') return submissions;
    if (activeFilter === 'missing') return [];
    return submissions.filter((s) => s.status === activeFilter);
  }, [submissions, activeFilter]);

  if (isLoading) {
    return (
      <div className="space-y-6 pb-24 lg:pb-8 animate-pulse">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
        </div>
        <Skeleton className="h-96 rounded-2xl" />
      </div>
    );
  }

  if (!homework) {
    return (
      <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8">
        <AlertCircle className="h-12 w-12 text-slate-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-800 dark:text-white">Homework Not Found</h3>
        <p className="text-sm text-slate-500 mt-1 mb-6">This assignment record does not exist or has been removed.</p>
        <Button asChild variant="outline">
          <Link to="/teacher/homework">Back to Homework List</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 lg:pb-8">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="flex items-start sm:items-center gap-3 sm:gap-4 min-w-0">
          <Button
            variant="outline"
            size="icon"
            onClick={() => navigate('/teacher/homework')}
            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                {homework.subject}
              </span>
              <span className="text-xs text-slate-500 font-medium">
                {cls ? `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'Class Assignment'}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-1 break-words">
              {homework.title}
            </h1>
          </div>
        </div>

        <div className="flex items-center justify-between md:justify-end gap-4 w-full md:w-auto pt-3 md:pt-0 border-t md:border-t-0 border-slate-100 dark:border-slate-800 shrink-0">
          <div className="text-left md:text-right">
            <span className="text-xs text-slate-400 font-medium block">Total Marks</span>
            <span className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">{homework.totalMarks || 100} Marks</span>
          </div>
          <div className="h-8 w-px bg-slate-200 dark:bg-slate-800" />
          <div className="text-right">
            <span className="text-xs text-slate-400 font-medium block">Due Date</span>
            <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              {new Date(homework.dueDate).toLocaleDateString()}
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-3.5">
        <button
          type="button"
          onClick={() => setActiveFilter('all')}
          className={cn(
            'min-h-[44px] p-3.5 sm:p-4 rounded-xl border text-left transition-all',
            activeFilter === 'all'
              ? 'bg-indigo-50/80 border-indigo-300 dark:bg-indigo-950/40 dark:border-indigo-800'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          )}
        >
          <span className="text-xs text-slate-500 font-medium block mb-1">Total Submissions</span>
          <span className="text-2xl font-bold text-slate-900 dark:text-white">{submittedCount}</span>
          <span className="text-[11px] text-slate-400 block mt-0.5">out of {totalStudents} enrolled</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('pending')}
          className={cn(
            'min-h-[44px] p-3.5 sm:p-4 rounded-xl border text-left transition-all',
            activeFilter === 'pending'
              ? 'bg-amber-50/80 border-amber-300 dark:bg-amber-950/40 dark:border-amber-800'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          )}
        >
          <span className="text-xs text-amber-600 dark:text-amber-400 font-medium block mb-1">Pending Review</span>
          <span className="text-2xl font-bold text-amber-700 dark:text-amber-300">{pendingCount}</span>
          <span className="text-[11px] text-slate-400 block mt-0.5">Needs grading</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('checked')}
          className={cn(
            'min-h-[44px] p-3.5 sm:p-4 rounded-xl border text-left transition-all',
            activeFilter === 'checked'
              ? 'bg-emerald-50/80 border-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-800'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          )}
        >
          <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium block mb-1">Graded / Approved</span>
          <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-300">{checkedCount}</span>
          <span className="text-[11px] text-slate-400 block mt-0.5">Marks recorded</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('returned')}
          className={cn(
            'min-h-[44px] p-3.5 sm:p-4 rounded-xl border text-left transition-all',
            activeFilter === 'returned'
              ? 'bg-rose-50/80 border-rose-300 dark:bg-rose-950/40 dark:border-rose-800'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          )}
        >
          <span className="text-xs text-rose-600 dark:text-rose-400 font-medium block mb-1">Needs Revision</span>
          <span className="text-2xl font-bold text-rose-700 dark:text-rose-300">{returnedCount}</span>
          <span className="text-[11px] text-slate-400 block mt-0.5">Returned to student</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveFilter('missing')}
          className={cn(
            'min-h-[44px] p-3.5 sm:p-4 rounded-xl border text-left transition-all col-span-2 sm:col-span-1',
            activeFilter === 'missing'
              ? 'bg-slate-100 border-slate-400 dark:bg-slate-800 dark:border-slate-600'
              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
          )}
        >
          <span className="text-xs text-slate-500 font-medium block mb-1">Not Submitted</span>
          <span className="text-2xl font-bold text-slate-700 dark:text-slate-300">{missingCount}</span>
          <span className="text-[11px] text-slate-400 block mt-0.5">Students awaiting</span>
        </button>
      </div>

      <Card className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap justify-between items-center gap-2 bg-slate-50/50 dark:bg-slate-800/30">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Student Submissions Roster
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tap any student submission to review answers, award marks, or return for revision.
            </p>
          </div>
        </div>

        {/* Mobile Stacked Submission Cards (< md) */}
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          {activeFilter !== 'missing' && filteredSubmissions.map((sub) => {
            const studentUser = students.find((s) => s.id === sub.studentId);
            return (
              <div
                key={sub.id}
                onClick={() => openCheckingPanel(sub)}
                className="p-4 space-y-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold flex items-center justify-center text-xs shrink-0">
                      {sub.studentName.charAt(0)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white break-words">{sub.studentName}</p>
                      <p className="text-[11px] text-slate-400 font-mono break-all">{studentUser?.schoolId || 'ID Pending'}</p>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {sub.status === 'checked' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 rounded-md text-[11px] font-semibold border border-emerald-200 dark:border-emerald-800">
                        <CheckCircle2 className="h-3 w-3" /> Graded
                      </span>
                    ) : sub.status === 'returned' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 rounded-md text-[11px] font-semibold border border-rose-200 dark:border-rose-800">
                        <AlertCircle className="h-3 w-3" /> Revision
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 rounded-md text-[11px] font-semibold border border-amber-200 dark:border-amber-800">
                        <Clock className="h-3 w-3" /> Pending
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <span>
                    {new Date(sub.submittedAt).toLocaleDateString()} &bull;{' '}
                    {new Date(sub.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  {sub.status === 'checked' ? (
                    <span className="font-bold text-emerald-700 dark:text-emerald-400 font-mono">
                      {sub.marks} / {homework.totalMarks} Marks
                    </span>
                  ) : (
                    <span className="text-slate-400 font-mono">Not graded</span>
                  )}
                </div>

                <Button
                  size="sm"
                  variant={sub.status === 'pending' ? 'default' : 'outline'}
                  onClick={(e) => {
                    e.stopPropagation();
                    openCheckingPanel(sub);
                  }}
                  className="w-full min-h-[44px] px-4 text-xs font-semibold rounded-xl"
                >
                  {sub.status === 'pending' ? 'Review & Grade' : 'Edit Marks'}
                </Button>
              </div>
            );
          })}

          {(activeFilter === 'all' || activeFilter === 'missing') && missingStudents.map((st) => (
            <div key={`missing-mobile-${st.id}`} className="p-4 opacity-65 bg-slate-50/40 dark:bg-slate-800/20 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-500 font-bold flex items-center justify-center text-xs shrink-0">
                  {st.name.charAt(0)}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300 break-words">{st.name}</p>
                  <p className="text-[11px] text-slate-400 font-mono break-all">{st.schoolId}</p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 rounded-md text-[11px] font-semibold border border-slate-200 dark:border-slate-700 shrink-0">
                <Clock className="h-3 w-3" /> Awaiting
              </span>
            </div>
          ))}

          {filteredSubmissions.length === 0 && (activeFilter !== 'all' && activeFilter !== 'missing' || missingStudents.length === 0) && (
            <div className="py-12 text-center text-xs text-slate-400">
              No submissions found for this filter.
            </div>
          )}
        </div>

        {/* Desktop Table (md and up) */}
        <div className="hidden md:block overflow-x-auto overscroll-x-contain">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                <th className="py-3 px-4">Student</th>
                <th className="py-3 px-4">Submission Date</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-center">Score / Marks</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {activeFilter !== 'missing' && filteredSubmissions.map((sub) => {
                const studentUser = students.find((s) => s.id === sub.studentId);
                return (
                  <tr 
                    key={sub.id}
                    onClick={() => openCheckingPanel(sub)}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold flex items-center justify-center text-xs">
                          {sub.studentName.charAt(0)}
                        </div>
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-white">{sub.studentName}</p>
                          <p className="text-[11px] text-slate-400 font-mono">{studentUser?.schoolId || 'ID Pending'}</p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300">
                      <div>{new Date(sub.submittedAt).toLocaleDateString()}</div>
                      <div className="text-[11px] text-slate-400">
                        {new Date(sub.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      {sub.status === 'checked' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 rounded-md font-semibold border border-emerald-200 dark:border-emerald-800">
                          <CheckCircle2 className="h-3 w-3" /> Graded
                        </span>
                      ) : sub.status === 'returned' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 rounded-md font-semibold border border-rose-200 dark:border-rose-800">
                          <AlertCircle className="h-3 w-3" /> Revision Needed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 rounded-md font-semibold border border-amber-200 dark:border-amber-800">
                          <Clock className="h-3 w-3" /> Pending Review
                        </span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-center">
                      {sub.status === 'checked' ? (
                        <span className="font-bold text-emerald-700 dark:text-emerald-400 font-mono text-sm">
                          {sub.marks} / {homework.totalMarks}
                        </span>
                      ) : (
                        <span className="text-slate-300 font-mono">--</span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right">
                      <Button
                        size="sm"
                        variant={sub.status === 'pending' ? 'default' : 'outline'}
                        onClick={(e) => {
                          e.stopPropagation();
                          openCheckingPanel(sub);
                        }}
                        className="min-h-[44px] px-3.5 text-xs font-semibold rounded-lg"
                      >
                        {sub.status === 'pending' ? 'Review & Grade' : 'Edit Marks'}
                      </Button>
                    </td>
                  </tr>
                );
              })}

              {(activeFilter === 'all' || activeFilter === 'missing') && missingStudents.map((st) => (
                <tr key={`missing-${st.id}`} className="opacity-60 bg-slate-50/40 dark:bg-slate-800/20">
                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-500 font-bold flex items-center justify-center text-xs">
                        {st.name.charAt(0)}
                      </div>
                      <div>
                        <p className="font-semibold text-slate-700 dark:text-slate-300">{st.name}</p>
                        <p className="text-[11px] text-slate-400 font-mono">{st.schoolId}</p>
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-slate-400 italic">Not submitted yet</td>
                  <td className="py-3.5 px-4">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 rounded-md font-semibold border border-slate-200 dark:border-slate-700">
                      <Clock className="h-3 w-3" /> Awaiting
                    </span>
                  </td>
                  <td className="py-3.5 px-4 text-center text-slate-300 font-mono">--</td>
                  <td className="py-3.5 px-4 text-right text-slate-400 text-[11px] italic">No submission</td>
                </tr>
              ))}

              {filteredSubmissions.length === 0 && (activeFilter !== 'all' && activeFilter !== 'missing' || missingStudents.length === 0) && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    No submissions found for this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {selectedSubmission && (
        <AppModal
          isOpen={Boolean(selectedSubmission)}
          onClose={() => setSelectedSubmission(null)}
          title={`Evaluate Assignment: ${selectedSubmission.studentName}`}
          subtitle={`Total Marks: ${homework.totalMarks || 100} • Submitted on ${new Date(selectedSubmission.submittedAt).toLocaleString()}`}
          maxWidth="lg"
        >
          <div className="space-y-5 pt-2">
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider block">
                Student Written Answer / Notes:
              </label>
              <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed min-h-[80px] break-words">
                {selectedSubmission.submissionText || <span className="italic text-slate-400">No written text provided. (Attachment only)</span>}
              </div>
            </div>

            {selectedSubmission.attachments && selectedSubmission.attachments.length > 0 && (
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider block">
                  Student Attached Documents / Photos ({selectedSubmission.attachments.length}):
                </label>
                <div className="space-y-2">
                  {selectedSubmission.attachments.map((att, idx) => {
                    const [rawName, ...rest] = att.split('::');
                    const fileName = rawName || `Attachment-${idx + 1}`;
                    const fileUrl = rest.join('::') || '#';
                    return (
                      <div
                        key={`${fileName}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 p-3.5 bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-xl"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <FileCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {fileName}
                          </span>
                        </div>
                        <a
                          href={fileUrl}
                          download={fileName}
                          target="_blank"
                          rel="noreferrer"
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-300 hover:bg-slate-50 shadow-xs shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" /> Download
                        </a>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider block">
                Award Marks (out of {homework.totalMarks || 100}):
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={homework.totalMarks || 100}
                  value={marks}
                  onChange={(e) => setMarks(e.target.value === '' ? '' : Number(e.target.value))}
                  placeholder={`Enter score (0 - ${homework.totalMarks || 100})`}
                  className="min-h-[44px] text-base not-italic font-bold w-40 sm:w-48 rounded-xl"
                />
                <span className="text-sm font-semibold text-slate-400">/ {homework.totalMarks || 100} Marks</span>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider block">
                Quick Feedback Presets:
              </label>
              <div className="flex flex-nowrap sm:flex-wrap gap-2 overflow-x-auto overscroll-x-contain sm:overflow-visible pb-1.5 sm:pb-0">
                {QUICK_FEEDBACK_PRESETS.map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setFeedback(preset)}
                    className="min-h-[44px] shrink-0 whitespace-nowrap sm:whitespace-normal text-xs sm:text-[11px] px-3 py-2 bg-slate-100 hover:bg-indigo-50 dark:bg-slate-800 dark:hover:bg-indigo-950/50 hover:text-indigo-600 rounded-xl border border-slate-200 dark:border-slate-700 font-medium transition-colors text-left"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider block">
                Teacher Notes & Feedback:
              </label>
              <Textarea
                rows={3}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Write specific feedback, suggestions, or corrections..."
                className="text-sm sm:text-xs rounded-xl"
              />
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-between gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => handleGradeSubmit('returned')}
                className="min-h-[44px] px-4 rounded-xl border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold justify-center"
              >
                <XCircle className="h-4 w-4 mr-1.5 shrink-0" /> Return for Revision
              </Button>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setSelectedSubmission(null)}
                  className="min-h-[44px] px-4 rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleGradeSubmit('checked')}
                  className="min-h-[44px] px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm justify-center"
                >
                  <CheckCircle2 className="h-4 w-4 mr-1.5 shrink-0" /> Award Marks & Approve
                </Button>
              </div>
            </div>
          </div>
        </AppModal>
      )}
    </div>
  );
}
