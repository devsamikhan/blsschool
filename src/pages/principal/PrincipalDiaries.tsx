import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  Pencil,
  RotateCcw,
  Copy,
  Check,
  EyeOff,
  Eye,
  X,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';

const DEFAULT_REQUIRED_SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];
const getLocalDateStr = () => new Date().toLocaleDateString('en-CA');
type HomeworkWithAudit = Homework & { rejectionReason?: string; notifiedAt?: string };

export function PrincipalDiaries() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const classIdFilter = searchParams.get('classId') || 'ALL';
  const setClassIdFilter = useCallback(
    (val: string) => {
      const next = new URLSearchParams(searchParams);
      if (val === 'ALL') {
        next.delete('classId');
      } else {
        next.set('classId', val);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [selectedDate, setSelectedDate] = useState(() => getLocalDateStr());
  const [statusFilter, setStatusFilter] = useState<'all' | 'ready' | 'waiting' | 'published'>('all');
  const [hideApproved, setHideApproved] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [publishingIds, setPublishingIds] = useState<Set<string>>(() => new Set());
  const [isPublishingAll, setIsPublishingAll] = useState(false);

  // Subject Checklist Config Modal per class
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [subjectsDraft, setSubjectsDraft] = useState('');

  // Inline Edit Summary & Return to Teacher state
  const [editingHwId, setEditingHwId] = useState<string | null>(null);
  const [editingSummaryDraft, setEditingSummaryDraft] = useState('');
  const [isSavingSummary, setIsSavingSummary] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<Homework | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isRejecting, setIsRejecting] = useState(false);

  // Partial Publish Confirmation & Image Lightbox
  const [partialPublishTarget, setPartialPublishTarget] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; caption: string } | null>(null);

  // Compiled Diary Preview Modal
  const [previewClassId, setPreviewClassId] = useState<string | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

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

  const unwrapTcId = useCallback((val: unknown, key: 'classId' | 'teacherId'): string => {
    if (typeof val === 'object' && val !== null) {
      const obj = val as Record<string, unknown>;
      return String(obj[key] ?? obj.id ?? '');
    }
    return typeof val === 'string' ? val : '';
  }, []);

  const getRequiredSubjectsForClass = useCallback(
    (cls: Class): string[] => {
      if (cls.subjects && cls.subjects.length > 0) {
        return cls.subjects;
      }
      const assignedSubs = teacherClasses
        .filter((tc) => unwrapTcId(tc.classId, 'classId') === cls.id && tc.subject && tc.subject !== 'All Subjects')
        .map((tc) => tc.subject);
      if (assignedSubs.length > 0) {
        return Array.from(new Set(assignedSubs));
      }
      return DEFAULT_REQUIRED_SUBJECTS;
    },
    [teacherClasses, unwrapTcId]
  );

  const classPipelines = useMemo(() => {
    return classes.map((cls) => {
      const requiredSubjects = getRequiredSubjectsForClass(cls);
      const classHomeworksForDate = homeworks.filter((hw) => {
        const hwDate =
          hw.diaryDate ||
          (hw.createdAt && !Number.isNaN(Date.parse(hw.createdAt))
            ? new Date(hw.createdAt).toLocaleDateString('en-CA')
            : hw.createdAt?.split('T')[0]);
        return hw.classId === cls.id && hwDate === selectedDate;
      });

      const activeEntriesForDate = classHomeworksForDate.filter(
        (hw) => hw.approvalStatus !== 'rejected'
      );

      const collectedSubjects = new Set(
        activeEntriesForDate.map((hw) => hw.subject.trim().toLowerCase())
      );

      const subjectStatus = requiredSubjects.map((subj) => {
        const matchedEntry = activeEntriesForDate.find(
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
        requiredSubjects.length > 0 &&
        missingSubjects.length === 0 &&
        activeEntriesForDate.length > 0;

      const allPublished =
        activeEntriesForDate.length > 0 &&
        activeEntriesForDate.every(
          (hw) => hw.approvalStatus === 'approved' && hw.publishedToParents
        );

      const pendingCount = activeEntriesForDate.filter(
        (hw) => hw.approvalStatus !== 'approved'
      ).length;

      const compiledTextDiary = activeEntriesForDate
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
        activeEntries: activeEntriesForDate,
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
    const readyToPublishPipelines = activePipelines.filter(
      (p) => p.allSubjectsCollected && !p.allPublished
    );
    const waitingCount = activePipelines.filter(
      (p) => !p.allSubjectsCollected && !p.allPublished
    ).length;
    const publishedClasses = activePipelines.filter((p) => p.allPublished).length;
    const allClassesReady =
      activePipelines.length > 0 && activePipelines.every((p) => p.allSubjectsCollected);
    return {
      totalClasses: activePipelines.length,
      readyClasses,
      readyToPublishPipelines,
      readyToPublishCount: readyToPublishPipelines.length,
      waitingCount,
      publishedClasses,
      allClassesReady,
    };
  }, [classPipelines]);

  const filteredPipelines = useMemo(() => {
    return classPipelines.filter((p) => {
      if (classIdFilter !== 'ALL' && p.cls.id !== classIdFilter) return false;
      if (statusFilter === 'ready') return p.allSubjectsCollected && !p.allPublished;
      if (statusFilter === 'waiting') return !p.allSubjectsCollected && !p.allPublished;
      if (statusFilter === 'published') return p.allPublished;
      return true;
    });
  }, [classPipelines, classIdFilter, statusFilter]);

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

  const handlePublishClassDiary = async (
    pipeline: (typeof classPipelines)[number],
    options?: { allowPartial?: boolean; skipFetch?: boolean; silentToast?: boolean }
  ) => {
    if (!user) return;
    if (pipeline.activeEntries.length === 0) {
      if (!options?.silentToast) {
        toast.error(`No active subject homework entries available for Class ${pipeline.cls.name}.`);
      }
      return;
    }
    if (!pipeline.allSubjectsCollected && !options?.allowPartial) {
      setPartialPublishTarget(pipeline.cls.id);
      return;
    }

    const isAlreadyNotified = (hw: Homework) =>
      Boolean(hw.publishedToParents && ((hw as HomeworkWithAudit).notifiedAt || hw.approvedAt));
    const entriesToPublish = pipeline.activeEntries.filter(
      (hw) => hw.approvalStatus !== 'approved' || !hw.publishedToParents || !(hw as HomeworkWithAudit).notifiedAt
    );
    if (entriesToPublish.length === 0) {
      if (!options?.silentToast) {
        toast.info(`All entries for Class ${pipeline.cls.name} are already approved and published.`);
      }
      return;
    }

    const hadPreviouslyNotifiedSubjects = pipeline.activeEntries.some(isAlreadyNotified);

    setPublishingIds((prev) => {
      const next = new Set(prev);
      next.add(pipeline.cls.id);
      return next;
    });
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(
        entriesToPublish.map((hw) =>
          updateHomework(hw.id, {
            approvalStatus: 'approved',
            publishedToParents: true,
            approvedBy: user.name,
            approvedAt: nowIso,
            notifiedAt: nowIso,
            aiSummary: hw.aiSummary?.trim() || hw.description?.trim() || hw.title,
          } as Partial<HomeworkWithAudit>)
        )
      );

      // Push live text diary alert only when parents have not already been notified for this class/date
      const classStudents = users.filter(
        (u) =>
          u.role === 'student' &&
          u.classId === pipeline.cls.id &&
          u.status === 'active' &&
          !u.isArchived &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      );
      const classLabel = `${pipeline.cls.name}${
        pipeline.cls.section ? ` (${pipeline.cls.section})` : ''
      }`;
      if (!hadPreviouslyNotifiedSubjects) {
        await Promise.all(
          classStudents.map((stu) =>
            createParentNotification({
              studentId: stu.id,
              studentName: stu.name,
              studentRegNo: stu.regNo,
              classId: pipeline.cls.id,
              className: classLabel,
              title: `Daily Home Diary Published (${selectedDate})`,
              message: `Principal ${user.name} approved & compiled ${entriesToPublish.length} subject(s) for Class ${classLabel}. Open Home Diary to read or download subject-wise PDF.`,
              type: 'homework',
              senderName: user.name,
              senderRole: 'principal',
              channel: 'push',
              isRead: false,
              createdAt: nowIso,
            })
          )
        );
      }

      if (!options?.silentToast) {
        toast.success(
          hadPreviouslyNotifiedSubjects
            ? `Approved ${entriesToPublish.length} additional subject(s) for Class ${classLabel} (parents already notified today).`
            : `Daily Home Diary for Class ${classLabel} compiled in text & sent to ${classStudents.length} Parents!`
        );
      }
      setPartialPublishTarget(null);
      if (!options?.skipFetch) {
        await fetchData();
      }
    } catch {
      if (!options?.silentToast) {
        toast.error('Failed to publish compiled daily diary.');
      }
    } finally {
      setPublishingIds((prev) => {
        const next = new Set(prev);
        next.delete(pipeline.cls.id);
        return next;
      });
    }
  };

  const handlePublishAllReadyClasses = async () => {
    const readyList = schoolWideSummary.readyToPublishPipelines;
    if (readyList.length === 0) {
      toast.info('No completed classes are waiting to be published right now.');
      return;
    }
    setIsPublishingAll(true);
    try {
      await Promise.all(
        readyList.map((p) => handlePublishClassDiary(p, { skipFetch: true, silentToast: true }))
      );
      await fetchData();
      toast.success(`Published ${readyList.length} ready class diar${readyList.length === 1 ? 'y' : 'ies'} to Parents!`);
    } finally {
      setIsPublishingAll(false);
    }
  };

  const handleSaveCompiledSummary = async (hw: Homework) => {
    if (!editingSummaryDraft.trim()) {
      toast.error('Summary text cannot be empty.');
      return;
    }
    setIsSavingSummary(true);
    try {
      await updateHomework(hw.id, {
        aiSummary: editingSummaryDraft.trim(),
      });
      toast.success(`Updated summary for ${hw.subject}.`);
      setEditingHwId(null);
      setEditingSummaryDraft('');
      fetchData();
    } catch {
      toast.error('Failed to save compiled summary.');
    } finally {
      setIsSavingSummary(false);
    }
  };

  const handleConfirmRejectEntry = async () => {
    if (!rejectTarget) return;
    setIsRejecting(true);
    try {
      const reasonNote = rejectionReason.trim();
      await updateHomework(rejectTarget.id, {
        approvalStatus: 'rejected',
        publishedToParents: false,
        ...(reasonNote ? { rejectionReason: reasonNote } : {}),
      } as Partial<HomeworkWithAudit>);
      toast.success(`${rejectTarget.subject} returned to ${rejectTarget.teacherName} for revision.`);
      setRejectTarget(null);
      setRejectionReason('');
      fetchData();
    } catch {
      toast.error('Failed to return homework entry to teacher.');
    } finally {
      setIsRejecting(false);
    }
  };

  const handleCopyCompiledDiary = async (text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPreview(true);
      toast.success('Compiled diary copied to clipboard.');
      setTimeout(() => setCopiedPreview(false), 2000);
    } catch {
      toast.error('Unable to copy text to clipboard.');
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
    <div className="space-y-6 pb-16 min-w-0">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Principal Daily Gatekeeper
            </span>
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              Gemini Photo-to-Text Integrated
            </span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1.5">
            Daily Home Diary Compilation
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-0.5">
            Teachers submit classwork/homework (images auto-summarized via Gemini AI in text format). Approve &amp; send to Parents once all subjects are collected.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full xl:w-auto shrink-0">
          <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800 px-3 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto min-w-0">
            <Calendar className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="min-w-0 flex-1 sm:w-auto min-h-[44px] bg-transparent text-xs font-bold text-slate-900 dark:text-white outline-none"
            />
          </div>

          <Button
            type="button"
            disabled={schoolWideSummary.readyToPublishCount === 0 || isPublishingAll}
            onClick={handlePublishAllReadyClasses}
            className={cn(
              'min-h-[44px] h-auto py-2.5 px-4 w-full sm:w-auto rounded-xl text-xs font-bold gap-2 justify-center text-center whitespace-normal tabular-nums',
              schoolWideSummary.readyToPublishCount > 0
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
            )}
            title={
              schoolWideSummary.readyToPublishCount > 0
                ? `Publish ${schoolWideSummary.readyToPublishCount} completed class(es) to Parents`
                : 'No completed unpublished classes ready yet'
            }
          >
            {schoolWideSummary.readyToPublishCount > 0 ? (
              <Send className="h-4 w-4 shrink-0" />
            ) : (
              <Lock className="h-4 w-4 shrink-0" />
            )}
            <span>
              {isPublishingAll
                ? 'Publishing Ready...'
                : `Publish All Ready Classes (${schoolWideSummary.readyToPublishCount})`}
            </span>
          </Button>
        </div>
      </div>

      {/* School-wide KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500">Classes Complete</p>
            <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-indigo-600 dark:text-indigo-400">
              {schoolWideSummary.readyClasses} / {schoolWideSummary.totalClasses}
            </h3>
          </div>
          <BookOpen className="h-6 w-6 sm:h-7 sm:w-7 text-indigo-500/70 shrink-0" />
        </div>
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500">Published to Parents</p>
            <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
              {schoolWideSummary.publishedClasses} Classes
            </h3>
          </div>
          <ShieldCheck className="h-6 w-6 sm:h-7 sm:w-7 text-emerald-500/70 shrink-0" />
        </div>
        <div className="col-span-2 sm:col-span-1 p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500">Total Subject Submissions</p>
            <h3 className="text-xl sm:text-2xl font-extrabold tabular-nums text-slate-900 dark:text-white">
              {classPipelines.reduce((sum, p) => sum + p.entries.length, 0)}
            </h3>
          </div>
          <Sparkles className="h-6 w-6 sm:h-7 sm:w-7 text-amber-500/70 shrink-0" />
        </div>
      </div>

      {/* Filter Chips, Class Selector & Hide Approved Toggle */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 sm:p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto scroll-touch pb-1 lg:pb-0">
          {[
            { id: 'all' as const, label: `All (${classPipelines.length})` },
            { id: 'ready' as const, label: `Ready to Publish (${schoolWideSummary.readyToPublishCount})` },
            { id: 'waiting' as const, label: `Waiting (${schoolWideSummary.waitingCount})` },
            { id: 'published' as const, label: `Published (${schoolWideSummary.publishedClasses})` },
          ].map((chip) => (
            <button
              key={chip.id}
              type="button"
              aria-pressed={statusFilter === chip.id}
              onClick={() => setStatusFilter(chip.id)}
              className={cn(
                'shrink-0 px-3 min-h-[44px] sm:min-h-[38px] h-auto py-1.5 rounded-full text-xs font-semibold border transition-all whitespace-nowrap tabular-nums',
                statusFilter === chip.id
                  ? chip.id === 'ready'
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-300 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-700 shadow-xs'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700 shadow-xs'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            aria-label="Filter diaries by classroom"
            value={classIdFilter}
            onChange={(e) => setClassIdFilter(e.target.value)}
            className="min-h-[44px] sm:min-h-[38px] h-11 sm:h-9 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200 flex-1 sm:flex-initial"
          >
            <option value="ALL">All Classrooms</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                Class {c.name} {c.section ? `(${c.section})` : ''}
              </option>
            ))}
          </select>

          {classIdFilter !== 'ALL' && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setClassIdFilter('ALL')}
              className="min-h-[44px] sm:min-h-[38px] h-auto px-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300"
              title="Clear class filter"
            >
              <X className="h-3.5 w-3.5 mr-1" /> Clear
            </Button>
          )}

          <button
            type="button"
            aria-pressed={hideApproved}
            onClick={() => setHideApproved((prev) => !prev)}
            className={cn(
              'min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-all whitespace-nowrap',
              hideApproved
                ? 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700'
                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
            )}
          >
            {hideApproved ? <Eye className="h-3.5 w-3.5 shrink-0" /> : <EyeOff className="h-3.5 w-3.5 shrink-0" />}
            <span>{hideApproved ? 'Showing Pending Only' : 'Hide Approved'}</span>
          </button>
        </div>
      </div>

      {/* Per-Class Subject Collection & Compilation Cards */}
      {classPipelines.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
          <EmptyState
            topic="homework"
            icon={BookOpen}
            title="No Classes Created Yet"
            description="Create classes first so Teachers can submit daily subject homework."
          />
        </div>
      ) : filteredPipelines.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
          <EmptyState
            topic="homework"
            icon={BookOpen}
            title="No Class Diaries Match Filter"
            description="No classrooms match the selected diary status or class filter for this date."
            action={
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStatusFilter('all');
                  setClassIdFilter('ALL');
                }}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold"
              >
                Reset Filters
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
          {filteredPipelines.map((pipeline) => {
            const { cls } = pipeline;
            const sortedEntries = [...pipeline.entries].sort((a, b) => {
              const rank = (hw: Homework) =>
                hw.approvalStatus === 'approved' ? 2 : hw.approvalStatus === 'rejected' ? 1 : 0;
              return rank(a) - rank(b);
            });
            const visibleEntries = hideApproved
              ? sortedEntries.filter((hw) => hw.approvalStatus !== 'approved')
              : sortedEntries;
            const hiddenApprovedCount = sortedEntries.length - visibleEntries.length;
            return (
              <div
                key={cls.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-6 shadow-sm flex flex-col justify-between gap-4 min-w-0"
              >
                <div className="space-y-4 min-w-0">
                  {/* Card Top */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 min-w-0">
                    <div className="min-w-0">
                      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white break-words">
                        Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Subjects Collected:{' '}
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {pipeline.collectedCount} / {pipeline.requiredSubjects.length}
                        </span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => handleOpenSubjectsEditor(cls)}
                        className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 gap-1.5 whitespace-normal"
                        title="Configure required subjects"
                      >
                        <Settings2 className="h-3.5 w-3.5 shrink-0" /> Subjects
                      </Button>

                      {pipeline.allPublished ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Sent to Parents
                        </span>
                      ) : pipeline.allSubjectsCollected ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Ready to Publish
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                          <Clock className="h-3.5 w-3.5 shrink-0" /> Waiting ({pipeline.missingSubjects.length} left)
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
                            : 'bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        )}
                      >
                        {st.submitted ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-600 shrink-0" />
                        ) : (
                          <Clock className="h-3 w-3 text-amber-500 shrink-0" />
                        )}
                        {st.subject}
                      </span>
                    ))}
                    {pipeline.extraEntries.map((extra) => (
                      <span
                        key={`extra-pill-${extra.id}`}
                        className={cn(
                          'inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-bold border',
                          extra.approvalStatus === 'rejected'
                            ? 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                            : 'bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                        )}
                      >
                        + {extra.subject} (Extra)
                      </span>
                    ))}
                  </div>

                  {/* Text Entries Preview */}
                  {pipeline.entries.length > 0 ? (
                    <div className="space-y-2.5 max-h-[420px] sm:max-h-80 overflow-y-auto pr-1 custom-scrollbar">
                      {hiddenApprovedCount > 0 && (
                        <div className="px-3 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/50 text-[11px] text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
                          <span>
                            {hiddenApprovedCount} approved entr{hiddenApprovedCount === 1 ? 'y' : 'ies'} collapsed
                          </span>
                          <button
                            type="button"
                            onClick={() => setHideApproved(false)}
                            className="font-bold underline hover:no-underline"
                          >
                            Show all
                          </button>
                        </div>
                      )}
                      {visibleEntries.map((hw) => {
                        const isExtra = pipeline.extraEntries.some((ex) => ex.id === hw.id);
                        const isEditing = editingHwId === hw.id;
                        const statusBadge =
                          hw.approvalStatus === 'approved' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3 shrink-0" /> Approved
                            </span>
                          ) : hw.approvalStatus === 'rejected' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                              <RotateCcw className="h-3 w-3 shrink-0" /> Returned to Teacher
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                              <Clock className="h-3 w-3 shrink-0" /> Pending Principal
                            </span>
                          );

                        return (
                          <div
                            key={hw.id}
                            className={cn(
                              'p-3 sm:p-3.5 rounded-xl border space-y-2 min-w-0',
                              hw.approvalStatus === 'rejected'
                                ? 'bg-rose-50/40 dark:bg-rose-950/15 border-rose-200 dark:border-rose-900/50'
                                : 'bg-slate-50 dark:bg-slate-800/50 border-slate-100 dark:border-slate-800'
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span className="text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300 uppercase break-words">
                                  {hw.subject} — {hw.title}
                                </span>
                                {isExtra && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300">
                                    Extra Subject
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {statusBadge}
                                {hw.imageAttachments && hw.imageAttachments.length > 0 && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300">
                                    <ImageIcon className="h-3 w-3 shrink-0" /> Gemini Text
                                  </span>
                                )}
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 break-words">{hw.teacherName}</span>
                              </div>
                            </div>

                            {isEditing ? (
                              <div className="space-y-2 pt-1">
                                <textarea
                                  rows={3}
                                  value={editingSummaryDraft}
                                  onChange={(e) => setEditingSummaryDraft(e.target.value)}
                                  className="w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                                />
                                <div className="flex flex-wrap justify-end gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={isSavingSummary}
                                    onClick={() => {
                                      setEditingHwId(null);
                                      setEditingSummaryDraft('');
                                    }}
                                    className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    type="button"
                                    disabled={isSavingSummary}
                                    onClick={() => handleSaveCompiledSummary(hw)}
                                    className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold justify-center whitespace-normal text-center"
                                  >
                                    {isSavingSummary ? 'Saving...' : 'Save Summary'}
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line break-words">
                                  {hw.aiSummary?.trim() || hw.description}
                                </p>

                                {hw.approvalStatus === 'rejected' && (hw as HomeworkWithAudit).rejectionReason && (
                                  <div className="p-2 rounded-lg bg-rose-100/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-800 dark:text-rose-200 break-words">
                                    <strong>Revision Note:</strong> {(hw as HomeworkWithAudit).rejectionReason}
                                  </div>
                                )}

                                {hw.imageAttachments && hw.imageAttachments.length > 0 && (
                                  <div className="flex flex-wrap gap-2 pt-1">
                                    {hw.imageAttachments.map((imgSrc, imgIdx) => (
                                      <button
                                        key={imgIdx}
                                        type="button"
                                        onClick={() =>
                                          setLightboxImage({
                                            src: imgSrc,
                                            caption: `${hw.subject} — ${hw.title} (${hw.teacherName})`,
                                          })
                                        }
                                        className="group relative h-14 w-14 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:ring-2 hover:ring-indigo-500 transition-all shrink-0"
                                        title="Tap to zoom attachment"
                                      >
                                        <img
                                          src={imgSrc}
                                          alt={`${hw.subject} photo ${imgIdx + 1}`}
                                          className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                                        />
                                      </button>
                                    ))}
                                  </div>
                                )}

                                <div
                                  className={cn(
                                    'pt-1 gap-2',
                                    hw.approvalStatus !== 'rejected'
                                      ? 'grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap sm:items-center'
                                      : 'flex flex-wrap items-center'
                                  )}
                                >
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => {
                                      setEditingHwId(hw.id);
                                      setEditingSummaryDraft(
                                        hw.aiSummary?.trim() || hw.description?.trim() || hw.title
                                      );
                                    }}
                                    className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 justify-center whitespace-normal text-center leading-tight"
                                  >
                                    <Pencil className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Edit Summary
                                  </Button>
                                  {hw.approvalStatus !== 'rejected' && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      onClick={() => {
                                        setRejectionReason('');
                                        setRejectTarget(hw);
                                      }}
                                      className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3 rounded-xl text-xs font-semibold border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 justify-center whitespace-normal text-center leading-tight"
                                    >
                                      <RotateCcw className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Return to Teacher
                                    </Button>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/30 border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400 text-center">
                      No subject homework received for {selectedDate} yet.
                    </div>
                  )}

                  {!pipeline.allSubjectsCollected && pipeline.missingSubjects.length > 0 && (
                    <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 text-[11px] text-amber-800 dark:text-amber-300 min-w-0">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="min-w-0 break-words">
                        Submit locked until teachers submit:{' '}
                        <strong>{pipeline.missingSubjects.join(', ')}</strong>
                      </span>
                    </div>
                  )}
                </div>

                {/* Card Actions */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pipeline.activeEntries.length === 0}
                    onClick={() => {
                      setCopiedPreview(false);
                      setPreviewClassId(cls.id);
                    }}
                    className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold gap-1.5 w-full justify-center whitespace-normal text-center leading-tight"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0" /> Preview Compiled Text
                  </Button>

                  <Button
                    type="button"
                    disabled={
                      pipeline.activeEntries.length === 0 ||
                      pipeline.allPublished ||
                      publishingIds.has(cls.id)
                    }
                    onClick={() => handlePublishClassDiary(pipeline)}
                    className={cn(
                      'min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-bold gap-1.5 w-full justify-center whitespace-normal text-center leading-tight',
                      pipeline.allPublished
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                        : pipeline.allSubjectsCollected
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : pipeline.activeEntries.length > 0
                        ? 'bg-amber-600 hover:bg-amber-500 text-white'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-500 cursor-not-allowed'
                    )}
                  >
                    {pipeline.allPublished ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Approved &amp; Sent
                      </>
                    ) : pipeline.activeEntries.length === 0 ? (
                      <>
                        <Lock className="h-3.5 w-3.5 shrink-0" /> Awaiting Submissions
                      </>
                    ) : !pipeline.allSubjectsCollected ? (
                      <>
                        <Send className="h-3.5 w-3.5 shrink-0" /> Publish Available Subjects ({pipeline.activeEntries.length})
                      </>
                    ) : publishingIds.has(cls.id) ? (
                      'Publishing...'
                    ) : (
                      <>
                        <Send className="h-3.5 w-3.5 shrink-0" /> Approve &amp; Send to Parents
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
            className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs font-medium text-slate-900 dark:text-white"
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditingClass(null)} className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center">
              Cancel
            </Button>
            <Button type="submit" className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold justify-center whitespace-normal text-center">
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
            <pre className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words overflow-x-hidden font-sans leading-relaxed max-h-96 overflow-y-auto">
              {previewPipeline.compiledTextDiary || 'No entries.'}
            </pre>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!previewPipeline.compiledTextDiary}
                onClick={() => handleCopyCompiledDiary(previewPipeline.compiledTextDiary)}
                className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold gap-1.5 justify-center whitespace-normal text-center"
              >
                {copiedPreview ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 shrink-0" /> Copy Compiled Diary
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPreviewClassId(null)}
                className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
              >
                Close
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Return Homework Entry to Teacher Modal */}
      <AppModal
        isOpen={Boolean(rejectTarget)}
        onClose={() => !isRejecting && setRejectTarget(null)}
        title="Return Entry to Teacher"
        subtitle={rejectTarget ? `${rejectTarget.subject} • ${rejectTarget.teacherName}` : undefined}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
            Returning <strong className="text-slate-900 dark:text-white">{rejectTarget?.subject} — {rejectTarget?.title}</strong> will mark it as returned and notify the teacher to revise.
          </p>
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Revision Reason / Note (Optional)
            </label>
            <textarea
              rows={3}
              placeholder="e.g. Please attach clearer page numbers or add exercise questions."
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2.5 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-rose-500"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isRejecting}
              onClick={() => setRejectTarget(null)}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isRejecting}
              onClick={handleConfirmRejectEntry}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold justify-center whitespace-normal text-center"
            >
              {isRejecting ? 'Returning...' : 'Return to Teacher'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Partial Publish Confirmation Modal */}
      {(() => {
        const partialPipeline = classPipelines.find((p) => p.cls.id === partialPublishTarget) || null;
        return (
          <AppModal
            isOpen={Boolean(partialPipeline)}
            onClose={() => publishingIds.size === 0 && setPartialPublishTarget(null)}
            title="Publish Available Subjects?"
            subtitle={partialPipeline ? `Class ${partialPipeline.cls.name} (${partialPipeline.cls.section || 'A'})` : undefined}
            maxWidth="md"
          >
            {partialPipeline && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 space-y-1.5">
                  <p className="font-bold">
                    {partialPipeline.missingSubjects.length} template subject(s) have not been submitted yet:
                  </p>
                  <p className="break-words">{partialPipeline.missingSubjects.join(', ')}</p>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Do you want to approve and send the <strong>{partialPipeline.activeEntries.length}</strong> submitted subject(s) to Parents now?
                </p>
                <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={publishingIds.size > 0}
                    onClick={() => setPartialPublishTarget(null)}
                    className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center"
                  >
                    Wait for Missing
                  </Button>
                  <Button
                    type="button"
                    disabled={publishingIds.size > 0}
                    onClick={() => handlePublishClassDiary(partialPipeline, { allowPartial: true })}
                    className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold justify-center"
                  >
                    {publishingIds.size > 0 ? 'Publishing...' : `Publish ${partialPipeline.activeEntries.length} Subjects`}
                  </Button>
                </div>
              </div>
            )}
          </AppModal>
        );
      })()}

      {/* Image Attachment Lightbox Modal */}
      <AppModal
        isOpen={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        title="Homework Photo Attachment"
        subtitle={lightboxImage?.caption}
        maxWidth="lg"
      >
        {lightboxImage && (
          <div className="space-y-4">
            <div className="rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center max-h-[65vh]">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.caption}
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setLightboxImage(null)}
                className="min-h-[44px] h-auto py-2 px-5 rounded-xl text-xs font-semibold"
              >
                Close Preview
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
