import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, Homework, TeacherClass, User } from '../../types';
import {
  getAllClasses,
  getAllHomework,
  getAllTeacherClasses,
  getAllUsers,
  updateHomework,
  updateClass,
  createParentNotification,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Lock,
  Send,
  Sparkles,
  ShieldCheck,
  AlertCircle,
  Settings2,
  Image as ImageIcon,
  FileText,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';

const DEFAULT_REQUIRED_SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];

export function PrincipalDiaries() {
  const { user } = useAuth();
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [isLoading, setIsLoading] = useState(true);
  const [isPublishingId, setIsPublishingId] = useState<string | null>(null);

  // Subject Checklist Config Modal per class
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [subjectsDraft, setSubjectsDraft] = useState('');

  // Compiled Diary Preview Modal
  const [previewClassId, setPreviewClassId] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [allClasses, allHw, allTc, allUsers] = await Promise.all([
        getAllClasses(),
        getAllHomework(),
        getAllTeacherClasses(),
        getAllUsers(),
      ]);
      setClasses(allClasses);
      setHomeworks(allHw);
      setTeacherClasses(allTc);
      setUsers(allUsers);
    } catch {
      toast.error('Failed to load Principal Homework & Diary hub.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);

  const getRequiredSubjectsForClass = useCallback(
    (cls: Class): string[] => {
      if (cls.subjects && cls.subjects.length > 0) {
        return cls.subjects;
      }
      const assignedSubs = teacherClasses
        .filter((tc) => tc.classId === cls.id && tc.subject && tc.subject !== 'All Subjects')
        .map((tc) => tc.subject);
      if (assignedSubs.length > 0) {
        return Array.from(new Set(assignedSubs));
      }
      return DEFAULT_REQUIRED_SUBJECTS;
    },
    [teacherClasses]
  );

  const classPipelines = useMemo(() => {
    return classes.map((cls) => {
      const requiredSubjects = getRequiredSubjectsForClass(cls);
      const classHomeworksForDate = homeworks.filter((hw) => {
        const hwDate = hw.diaryDate || hw.createdAt?.split('T')[0];
        return hw.classId === cls.id && hwDate === selectedDate;
      });

      const collectedSubjects = new Set(
        classHomeworksForDate.map((hw) => hw.subject.trim().toLowerCase())
      );

      const subjectStatus = requiredSubjects.map((subj) => {
        const matchedEntry = classHomeworksForDate.find(
          (hw) => hw.subject.trim().toLowerCase() === subj.trim().toLowerCase()
        );
        return {
          subject: subj,
          submitted: Boolean(matchedEntry),
          entry: matchedEntry,
        };
      });

      // Include any extra custom subjects submitted beyond template
      const extraEntries = classHomeworksForDate.filter(
        (hw) =>
          !requiredSubjects.some(
            (s) => s.trim().toLowerCase() === hw.subject.trim().toLowerCase()
          )
      );

      const missingSubjects = subjectStatus.filter((s) => !s.submitted).map((s) => s.subject);
      const allSubjectsCollected =
        requiredSubjects.length > 0 && missingSubjects.length === 0 && classHomeworksForDate.length > 0;

      const allPublished =
        classHomeworksForDate.length > 0 &&
        classHomeworksForDate.every(
          (hw) => hw.approvalStatus === 'approved' && hw.publishedToParents
        );

      const pendingCount = classHomeworksForDate.filter(
        (hw) => hw.approvalStatus !== 'approved'
      ).length;

      const compiledTextDiary = classHomeworksForDate
        .map(
          (hw, i) =>
            `${i + 1}. ${hw.subject}: ${hw.title}\n   ${
              hw.aiSummary?.trim() || hw.description?.trim() || 'No details provided.'
            }`
        )
        .join('\n\n');

      return {
        cls,
        requiredSubjects,
        subjectStatus,
        extraEntries,
        entries: classHomeworksForDate,
        collectedCount: requiredSubjects.filter((s) =>
          collectedSubjects.has(s.trim().toLowerCase())
        ).length,
        missingSubjects,
        allSubjectsCollected,
        allPublished,
        pendingCount,
        compiledTextDiary,
      };
    });
  }, [classes, homeworks, selectedDate, getRequiredSubjectsForClass]);

  const schoolWideSummary = useMemo(() => {
    const activePipelines = classPipelines.filter((p) => p.requiredSubjects.length > 0);
    const readyClasses = activePipelines.filter((p) => p.allSubjectsCollected).length;
    const publishedClasses = activePipelines.filter((p) => p.allPublished).length;
    const allClassesReady =
      activePipelines.length > 0 && activePipelines.every((p) => p.allSubjectsCollected);
    return {
      totalClasses: activePipelines.length,
      readyClasses,
      publishedClasses,
      allClassesReady,
    };
  }, [classPipelines]);

  const handleOpenSubjectsEditor = (cls: Class) => {
    setEditingClass(cls);
    setSubjectsDraft(getRequiredSubjectsForClass(cls).join(', '));
  };

  const handleSaveClassSubjects = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingClass) return;
    const parsed = Array.from(
      new Set(
        subjectsDraft
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
    if (parsed.length === 0) {
      toast.error('Please enter at least one required subject.');
      return;
    }
    try {
      await updateClass(editingClass.id, { subjects: parsed });
      toast.success(`Required subjects updated for Class ${editingClass.name}`);
      setEditingClass(null);
      fetchData();
    } catch {
      toast.error('Failed to save class subjects.');
    }
  };

  const handlePublishClassDiary = async (pipeline: (typeof classPipelines)[number]) => {
    if (!user) return;
    if (!pipeline.allSubjectsCollected) {
      toast.error(
        `Cannot submit yet! Missing subjects for Class ${pipeline.cls.name}: ${pipeline.missingSubjects.join(', ')}`
      );
      return;
    }

    setIsPublishingId(pipeline.cls.id);
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(
        pipeline.entries.map((hw) =>
          updateHomework(hw.id, {
            approvalStatus: 'approved',
            publishedToParents: true,
            approvedBy: user.name,
            approvedAt: nowIso,
            aiSummary: hw.aiSummary?.trim() || hw.description?.trim() || hw.title,
          })
        )
      );

      // Push live text diary alert to every parent of this class
      const classStudents = users.filter(
        (u) => u.role === 'student' && u.classId === pipeline.cls.id
      );
      const classLabel = `${pipeline.cls.name}${
        pipeline.cls.section ? ` (${pipeline.cls.section})` : ''
      }`;
      await Promise.all(
        classStudents.map((stu) =>
          createParentNotification({
            studentId: stu.id,
            studentName: stu.name,
            studentRegNo: stu.regNo,
            classId: pipeline.cls.id,
            className: classLabel,
            title: `Daily Home Diary Published (${selectedDate})`,
            message: `Principal ${user.name} approved & compiled all ${pipeline.entries.length} subjects for Class ${classLabel}. Open Home Diary to read or download subject-wise PDF.`,
            type: 'homework',
            senderName: user.name,
            senderRole: 'principal',
            channel: 'push',
            isRead: false,
            createdAt: nowIso,
          })
        )
      );

      toast.success(
        `Daily Home Diary for Class ${classLabel} compiled in text & sent to ${classStudents.length} Parents!`
      );
      fetchData();
    } catch {
      toast.error('Failed to publish compiled daily diary.');
    } finally {
      setIsPublishingId(null);
    }
  };

  const handlePublishWholeSchool = async () => {
    if (!schoolWideSummary.allClassesReady) {
      toast.error(
        'Whole school submission is locked until all classes have collected every subject.'
      );
      return;
    }
    for (const p of classPipelines) {
      if (!p.allPublished && p.allSubjectsCollected) {
        await handlePublishClassDiary(p);
      }
    }
  };

  const previewPipeline = classPipelines.find((p) => p.cls.id === previewClassId) || null;

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-56 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Principal Daily Gatekeeper
            </span>
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              Gemini Photo-to-Text Integrated
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1">
            Daily Home Diary Compilation
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-0.5">
            Teachers submit classwork/homework (images auto-summarized via Gemini AI in text format). Approve & send to Parents once all subjects are collected.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700">
            <Calendar className="h-4 w-4 text-slate-400" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="bg-transparent text-xs font-bold text-slate-900 dark:text-white outline-none"
            />
          </div>

          <Button
            type="button"
            disabled={!schoolWideSummary.allClassesReady}
            onClick={handlePublishWholeSchool}
            className={cn(
              'h-10 px-4 rounded-xl text-xs font-bold gap-2',
              schoolWideSummary.allClassesReady
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
            )}
            title={
              schoolWideSummary.allClassesReady
                ? 'Approve & publish all classes to Parents'
                : 'Locked until all classes submit every required subject'
            }
          >
            {schoolWideSummary.allClassesReady ? (
              <Send className="h-4 w-4" />
            ) : (
              <Lock className="h-4 w-4" />
            )}
            Publish All School Diaries ({schoolWideSummary.readyClasses}/{schoolWideSummary.totalClasses})
          </Button>
        </div>
      </div>

      {/* School-wide KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Classes Complete</p>
            <h3 className="text-2xl font-extrabold text-indigo-600 dark:text-indigo-400">
              {schoolWideSummary.readyClasses} / {schoolWideSummary.totalClasses}
            </h3>
          </div>
          <BookOpen className="h-7 w-7 text-indigo-500/70" />
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Published to Parents</p>
            <h3 className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
              {schoolWideSummary.publishedClasses} Classes
            </h3>
          </div>
          <ShieldCheck className="h-7 w-7 text-emerald-500/70" />
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Total Subject Submissions</p>
            <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white">
              {classPipelines.reduce((sum, p) => sum + p.entries.length, 0)}
            </h3>
          </div>
          <Sparkles className="h-7 w-7 text-amber-500/70" />
        </div>
      </div>

      {/* Per-Class Subject Collection & Compilation Cards */}
      {classPipelines.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center">
          <BookOpen className="h-10 w-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-bold text-slate-900 dark:text-white">No Classes Created Yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Create classes first so Teachers can submit daily subject homework.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {classPipelines.map((pipeline) => {
            const { cls } = pipeline;
            return (
              <div
                key={cls.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col justify-between gap-4"
              >
                <div className="space-y-4">
                  {/* Card Top */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                        Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Subjects Collected:{' '}
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {pipeline.collectedCount} / {pipeline.requiredSubjects.length}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleOpenSubjectsEditor(cls)}
                        className="h-8 px-2.5 rounded-lg text-[11px] font-semibold text-slate-500 gap-1"
                        title="Configure required subjects"
                      >
                        <Settings2 className="h-3.5 w-3.5" /> Subjects
                      </Button>

                      {pipeline.allPublished ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Sent to Parents
                        </span>
                      ) : pipeline.allSubjectsCollected ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                          <ShieldCheck className="h-3.5 w-3.5" /> Ready to Publish
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                          <Clock className="h-3.5 w-3.5" /> Waiting ({pipeline.missingSubjects.length} left)
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Subject Pills Checklist */}
                  <div className="flex flex-wrap gap-2">
                    {pipeline.subjectStatus.map((st) => (
                      <span
                        key={st.subject}
                        className={cn(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-bold border',
                          st.submitted
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                            : 'bg-slate-50 dark:bg-slate-800/70 text-slate-400 border-slate-200 dark:border-slate-700'
                        )}
                      >
                        {st.submitted ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Clock className="h-3 w-3 text-amber-500" />
                        )}
                        {st.subject}
                      </span>
                    ))}
                  </div>

                  {/* Text Entries Preview */}
                  {pipeline.entries.length > 0 ? (
                    <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                      {pipeline.entries.map((hw) => (
                        <div
                          key={hw.id}
                          className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300 uppercase">
                              {hw.subject} — {hw.title}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {hw.imageAttachments && hw.imageAttachments.length > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300">
                                  <ImageIcon className="h-3 w-3" /> Gemini Text
                                </span>
                              )}
                              <span className="text-[10px] text-slate-400">{hw.teacherName}</span>
                            </div>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line">
                            {hw.aiSummary?.trim() || hw.description}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/30 border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-400 text-center">
                      No subject homework received for {selectedDate} yet.
                    </div>
                  )}

                  {!pipeline.allSubjectsCollected && pipeline.missingSubjects.length > 0 && (
                    <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 text-[11px] text-amber-800 dark:text-amber-300">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>
                        Submit locked until teachers submit:{' '}
                        <strong>{pipeline.missingSubjects.join(', ')}</strong>
                      </span>
                    </div>
                  )}
                </div>

                {/* Card Actions */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pipeline.entries.length === 0}
                    onClick={() => setPreviewClassId(cls.id)}
                    className="h-9 px-3 rounded-xl text-xs font-semibold gap-1.5"
                  >
                    <FileText className="h-3.5 w-3.5" /> Preview Compiled Text
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      !pipeline.allSubjectsCollected ||
                      pipeline.allPublished ||
                      isPublishingId === cls.id
                    }
                    onClick={() => handlePublishClassDiary(pipeline)}
                    className={cn(
                      'h-9 px-4 rounded-xl text-xs font-bold gap-1.5',
                      pipeline.allPublished
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : pipeline.allSubjectsCollected
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
                    )}
                  >
                    {pipeline.allPublished ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approved & Sent
                      </>
                    ) : !pipeline.allSubjectsCollected ? (
                      <>
                        <Lock className="h-3.5 w-3.5" /> Collect All Subjects First
                      </>
                    ) : isPublishingId === cls.id ? (
                      'Publishing...'
                    ) : (
                      <>
                        <Send className="h-3.5 w-3.5" /> Approve & Send to Parents
                      </>
                    )}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Required Subjects Config Modal */}
      <AppModal
        isOpen={Boolean(editingClass)}
        onClose={() => setEditingClass(null)}
        title={`Required Subjects — Class ${editingClass?.name || ''}`}
        subtitle="Comma-separated list of all subjects expected daily before Principal submission unlocks"
        maxWidth="md"
      >
        <form onSubmit={handleSaveClassSubjects} className="space-y-4">
          <textarea
            rows={4}
            value={subjectsDraft}
            onChange={(e) => setSubjectsDraft(e.target.value)}
            placeholder="Al-Quran, English, Urdu, Mathematics, Science, Computer, Islamiat, Social Studies, History"
            className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs font-medium"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditingClass(null)}>
              Cancel
            </Button>
            <Button type="submit" className="bg-emerald-600 hover:bg-emerald-500 text-white">
              Save Subject Checklist
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Compiled Text Preview Modal */}
      <AppModal
        isOpen={Boolean(previewPipeline)}
        onClose={() => setPreviewClassId(null)}
        title={`Compiled Text Diary — Class ${previewPipeline?.cls.name || ''}`}
        subtitle={`Date: ${selectedDate}`}
        maxWidth="lg"
      >
        {previewPipeline && (
          <div className="space-y-4">
            <pre className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap font-sans leading-relaxed max-h-96 overflow-y-auto">
              {previewPipeline.compiledTextDiary || 'No entries.'}
            </pre>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPreviewClassId(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
