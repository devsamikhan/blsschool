import React, { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { Homework, Submission } from '@/types';
import { 
  getHomeworkById, getSubmissionsByStudent, 
  createSubmission, updateSubmission 
} from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { 
  ArrowLeft, Calendar, Clock, FileText, CheckCircle2, 
  AlertCircle, Upload, X, Check, Award, MessageSquare, 
  Download, Send, HelpCircle, FileCheck
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/SkeletonLoader';

export function StudentHomeworkDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  
  const [homework, setHomework] = useState<Homework | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Form State
  const [submissionText, setSubmissionText] = useState('');
  const [fileName, setFileName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchData = useCallback(async () => {
    if (!id || !user) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const hw = await getHomeworkById(id);
      const isApproved =
        hw &&
        (!hw.approvalStatus ||
          hw.approvalStatus === 'approved' ||
          hw.publishedToParents === true);
      const isMyClass = hw && Boolean(user.classId) && hw.classId === user.classId;

      if (!hw || !isApproved || (user.role === 'student' && !isMyClass)) {
        setHomework(null);
        setSubmission(null);
        setSubmissionText('');
        setFileName('');
        return;
      }

      setHomework(hw);

      const allMySubs = await getSubmissionsByStudent(user.id);
      const mySub = allMySubs.find(s => s.homeworkId === id || (s as any).homework_id === id);
      setSubmission(mySub || null);

      if (mySub && (mySub.status === 'returned' || mySub.status === 'pending')) {
        setSubmissionText(mySub.submissionText || '');
        setFileName(mySub.attachments && mySub.attachments.length > 0 ? mySub.attachments[0] : '');
      } else {
        setSubmissionText('');
        setFileName('');
      }
    } catch {
      toast.error('Unable to load assignment details.');
      navigate('/student/homework');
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

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      // Max 10MB limit check
      if (file.size > 10 * 1024 * 1024) {
        toast.error('File size exceeds 10MB limit');
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        setFileName(`${file.name}::${reader.result}`);
        toast.success(`Attached: ${file.name}`);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleRemoveFile = () => {
    setFileName('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !homework) return;

    if (homework.status === 'closed') {
      toast.error('This assignment is closed and no longer accepts submissions.');
      return;
    }

    if (!submissionText.trim() && !fileName) {
      toast.error('Please write an answer or upload an attachment file.');
      return;
    }

    try {
      setIsSubmitting(true);
      const subData = {
        homeworkId: homework.id,
        studentId: user.id,
        studentName: user.name,
        submissionText: submissionText.trim(),
        attachments: fileName ? [fileName] : [],
        submittedAt: new Date().toISOString(),
        status: 'pending' as const,
        marks: null,
        totalMarks: homework.totalMarks || 100,
        feedback: '',
        checkedAt: '',
        checkedBy: '',
      };

      if (submission && submission.status === 'returned') {
        await updateSubmission(submission.id, subData);
        toast.success('Assignment revision submitted successfully!');
      } else {
        const newSub = { ...subData, id: `sub-${Date.now()}` }; 
        await createSubmission(newSub as Submission);
        toast.success('Assignment submitted successfully!');
      }
      fetchData();
    } catch {
      toast.error('Failed to submit assignment. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 pb-16 animate-pulse">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="lg:col-span-2 h-96 rounded-2xl" />
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      </div>
    );
  }
  
  if (!homework) {
    return (
      <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8">
        <AlertCircle className="h-12 w-12 text-slate-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-800 dark:text-white">Assignment Not Found</h3>
        <p className="text-sm text-slate-500 mt-1 mb-6">This assignment may have been removed or archived.</p>
        <Button asChild variant="outline">
          <Link to="/student/homework">Back to Homework List</Link>
        </Button>
      </div>
    );
  }

  const isOverdue = new Date(homework.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);
  const isClosed = homework.status === 'closed';
  const canSubmit = !isClosed && (!submission || submission.status === 'returned');

  return (
    <div className="space-y-6 pb-16">
      {/* Navigation Header Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4">
          <Button 
            variant="outline" 
            size="icon" 
            onClick={() => navigate('/student/homework')} 
            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 text-xs font-semibold rounded-md border border-blue-200 dark:border-blue-800">
                {homework.subject}
              </span>
              <span className="text-xs text-slate-500 font-medium">
                Assigned by {homework.teacherName}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-1">
              {homework.title}
            </h1>
          </div>
        </div>

        {/* Status Badge */}
        <div>
          {submission?.status === 'checked' ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 rounded-lg text-xs font-semibold border border-emerald-200 dark:border-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5" /> Graded: {submission.marks} / {homework.totalMarks}
            </span>
          ) : submission?.status === 'pending' ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 rounded-lg text-xs font-semibold border border-amber-200 dark:border-amber-800">
              <Clock className="h-3.5 w-3.5" /> Submitted (Pending Review)
            </span>
          ) : submission?.status === 'returned' ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 rounded-lg text-xs font-semibold border border-rose-200 dark:border-rose-800">
              <AlertCircle className="h-3.5 w-3.5" /> Needs Revision
            </span>
          ) : isOverdue ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 rounded-lg text-xs font-semibold border border-rose-200 dark:border-rose-800">
              <AlertCircle className="h-3.5 w-3.5" /> Overdue
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700">
              <Clock className="h-3.5 w-3.5" /> Not Submitted
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Assignment Details & Instructions */}
        <div className="lg:col-span-2 space-y-6">
          <Card className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm space-y-6">
            {/* Quick Metrics Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-6 border-b border-slate-100 dark:border-slate-800">
              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-800">
                <span className="text-xs text-slate-500 font-medium flex items-center gap-1.5 mb-1">
                  <Calendar className="h-3.5 w-3.5 text-blue-500" /> Due Date
                </span>
                <p className={cn("text-sm font-bold", isOverdue && !submission ? "text-rose-600 dark:text-rose-400" : "text-slate-900 dark:text-white")}>
                  {new Date(homework.dueDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                </p>
              </div>

              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-800">
                <span className="text-xs text-slate-500 font-medium flex items-center gap-1.5 mb-1">
                  <Award className="h-3.5 w-3.5 text-amber-500" /> Total Marks
                </span>
                <p className="text-sm font-bold text-slate-900 dark:text-white">
                  {homework.totalMarks || 100} Marks
                </p>
              </div>

              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-800">
                <span className="text-xs text-slate-500 font-medium flex items-center gap-1.5 mb-1">
                  <Clock className="h-3.5 w-3.5 text-slate-400" /> Assigned Date
                </span>
                <p className="text-sm font-bold text-slate-900 dark:text-white">
                  {new Date(homework.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                </p>
              </div>
            </div>

            {/* Description / Instructions */}
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider text-xs">
                Assignment Instructions
              </h3>
              <div className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap font-normal bg-slate-50/50 dark:bg-slate-800/30 p-4 rounded-xl border border-slate-100 dark:border-slate-800">
                {homework.description || 'No detailed instructions provided.'}
              </div>
            </div>

            {/* Teacher Attachments */}
            {homework.attachments && homework.attachments.length > 0 && (
              <div className="space-y-3 pt-2">
                <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                  Teacher Reference Materials
                </h3>
                <div className="flex flex-wrap gap-2.5">
                  {homework.attachments.map((file, idx) => {
                    const [name, data] = file.split('::');
                    return (
                      <a 
                        key={idx} 
                        href={data || '#'} 
                        download={data ? name : undefined} 
                        target="_blank" 
                        rel="noreferrer" 
                        className="inline-flex items-center gap-2 px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium transition-all shadow-xs"
                      >
                        <FileText className="h-4 w-4 text-blue-500" />
                        <span className="truncate max-w-[200px]">{name}</span>
                        <Download className="h-3.5 w-3.5 text-slate-400 ml-1" />
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </Card>

          {/* Submission Closed Notice */}
          {isClosed && (!submission || submission.status === 'returned') && (
            <Card className="p-5 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-2xl flex items-center gap-3">
              <AlertCircle className="h-5 w-5 text-slate-500 shrink-0" />
              <div>
                <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Submissions Closed
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  This assignment is closed and no longer accepting submissions.
                </p>
              </div>
            </Card>
          )}

          {/* Submission Form (When allowed to submit) */}
          {canSubmit && (
            <Card className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm space-y-5">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Send className="h-4 w-4 text-indigo-500" /> 
                  {submission?.status === 'returned' ? 'Resubmit Assignment' : 'Submit Your Solution'}
                </h3>
                <span className="text-xs text-slate-400">PDF, Images or Text</span>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5 block">
                    Written Answer / Notes
                  </label>
                  <Textarea 
                    rows={6} 
                    value={submissionText} 
                    onChange={e => setSubmissionText(e.target.value)} 
                    placeholder="Type your answer, summary, or response here..."
                    className="text-sm rounded-xl border-slate-200 dark:border-slate-700" 
                  />
                </div>

                {/* File Upload Box */}
                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5 block">
                    Attachment (Optional)
                  </label>
                  
                  {!fileName ? (
                    <label className="border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-500 rounded-xl p-5 flex flex-col items-center justify-center cursor-pointer transition-colors bg-slate-50/50 dark:bg-slate-800/40">
                      <input 
                        type="file" 
                        className="hidden" 
                        onChange={handleFileUpload} 
                        accept="image/*,.pdf,.doc,.docx,.txt"
                      />
                      <Upload className="h-6 w-6 text-slate-400 mb-1.5" />
                      <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Click to upload assignment file
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        PDF, DOCX, PNG, JPG (up to 10MB)
                      </p>
                    </label>
                  ) : (
                    <div className="flex items-center justify-between p-3.5 bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileCheck className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                          {fileName.split('::')[0]}
                        </span>
                      </div>
                      <Button 
                        type="button" 
                        variant="ghost" 
                        size="icon" 
                        onClick={handleRemoveFile}
                        className="min-h-[44px] min-w-[44px] text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-lg shrink-0"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>

                <div className="pt-2">
                  <Button 
                    type="submit" 
                    disabled={isSubmitting} 
                    className="w-full sm:w-auto h-11 px-8 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2"
                  >
                    {isSubmitting ? (
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <>
                        <Send className="h-4 w-4" /> 
                        {submission?.status === 'returned' ? 'Submit Revision' : 'Submit Assignment'}
                      </>
                    )}
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </div>

        {/* Right Column: Status Card & Teacher Feedback */}
        <div className="space-y-6">
          <Card className="p-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm space-y-5">
            <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              Submission Status
            </h3>

            {!submission ? (
              <div className="text-center py-8 px-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                <Clock className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Not Submitted Yet
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Complete your work and click Submit before the due date.
                </p>
              </div>
            ) : submission.status === 'checked' ? (
              <div className="space-y-4">
                <div className="p-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl text-center">
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 mb-1">
                    Score Received
                  </p>
                  <div className="text-3xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {submission.marks} <span className="text-base font-medium text-slate-500 dark:text-slate-400">/ {homework.totalMarks}</span>
                  </div>
                  <p className="text-[11px] text-emerald-600 dark:text-emerald-400/80 mt-1">
                    Graded on {new Date(submission.checkedAt || submission.submittedAt).toLocaleDateString()}
                  </p>
                </div>

                {submission.feedback && (
                  <div className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1.5">
                    <p className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5 text-blue-500" /> Teacher Feedback
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 italic leading-relaxed">
                      "{submission.feedback}"
                    </p>
                  </div>
                )}
              </div>
            ) : submission.status === 'returned' ? (
              <div className="space-y-4">
                <div className="p-4 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-xl">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-bold text-rose-800 dark:text-rose-300">
                        Returned for Revision
                      </p>
                      <p className="text-[11px] text-rose-700/80 dark:text-rose-400/80 mt-0.5">
                        The teacher has requested updates to your submission.
                      </p>
                    </div>
                  </div>
                </div>

                {submission.feedback && (
                  <div className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1.5">
                    <p className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <MessageSquare className="h-3.5 w-3.5 text-rose-500" /> Reason for Return
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 italic leading-relaxed">
                      "{submission.feedback}"
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-4 bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl text-center">
                  <CheckCircle2 className="h-6 w-6 text-blue-600 dark:text-blue-400 mx-auto mb-1.5" />
                  <p className="text-xs font-bold text-blue-900 dark:text-blue-200">
                    Submission Received
                  </p>
                  <p className="text-[11px] text-blue-700/80 dark:text-blue-400/80 mt-0.5">
                    Submitted on {new Date(submission.submittedAt).toLocaleDateString()} at {new Date(submission.submittedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
            )}

            {/* Submitted Answers Preview */}
            {submission && (
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                  Your Submitted Work
                </h4>

                {submission.submissionText && (
                  <div className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-lg border border-slate-100 dark:border-slate-800 line-clamp-4">
                    {submission.submissionText}
                  </div>
                )}

                {submission.attachments && submission.attachments.length > 0 && (
                  <div className="flex items-center gap-2 p-2.5 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-100 dark:border-slate-800">
                    <FileText className="h-4 w-4 text-slate-400" />
                    <span className="text-xs text-slate-700 dark:text-slate-300 font-medium truncate">
                      {submission.attachments[0].split('::')[0]}
                    </span>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
