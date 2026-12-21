import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Card } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AppModal } from '@/components/common/AppModal';
import { toast } from 'sonner';
import {
  BookOpen,
  Calendar,
  History,
  Users,
  Printer,
  AlertTriangle,
  Filter,
  GraduationCap,
  RotateCcw,
  Copy,
  MessageCircle,
  Phone,
  FileDown,
  ZoomIn,
  CheckCircle2,
  Clock,
  Sparkles,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  getAllClasses,
  getAllHomework,
  getAllUsers,
  getAllSubmissions,
  createSubmission,
  updateSubmission,
  getAllAttendance,
  getAllParentNotifications,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { AttendanceRecord, Class, Homework, Submission, User } from '../../types';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';
import { exportSubjectWiseDiaryPdf } from '../../lib/pdf/diaryPdfGenerator';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
} from '@/lib/whatsapp';
import {
  extractHomeworkMedia,
  isActiveEnrolledStudent,
  todayLocalYmd,
} from '@/lib/teacher/teacherScope';
import { cn } from '@/lib/utils';

const SAFE_ATTACHMENT_HREF_RE =
  /^(?:https?:\/\/|data:(?:application\/pdf|text\/plain|image\/(?:png|jpe?g|webp|gif));base64,)/i;

function isSafeAttachmentHref(raw?: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  return SAFE_ATTACHMENT_HREF_RE.test(trimmed);
}

const PARENT_SELECTED_CHILD_KEY = 'bls_parent_selected_child';

function getEntryDateKey(entry: Homework): string {
  if (entry.diaryDate && entry.diaryDate.trim()) return entry.diaryDate.trim();
  if (entry.createdAt) {
    const parsed = new Date(entry.createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      return todayLocalYmd(parsed);
    }
  }
  return '';
}

function formatDisplayDate(dateStr: string): string {
  if (!dateStr) return 'Recent';
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  const d = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))
    : new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function ParentDiary() {
  const { user, activeTenant } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStudentId = searchParams.get('studentId') || '';

  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [children, setChildren] = useState<User[]>([]);
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedSubject, setSelectedSubject] = useState<string>('all');
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [doneByHomeworkId, setDoneByHomeworkId] = useState<Record<string, boolean>>({});
  const [cloudSubmissions, setCloudSubmissions] = useState<Submission[]>([]);
  const [childrenTodayStatus, setChildrenTodayStatus] = useState<
    Record<string, 'present' | 'absent' | 'late' | 'leave' | 'unmarked'>
  >({});
  const [unreadCountByChild, setUnreadCountByChild] = useState<Record<string, number>>({});
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});

  const helplineFormatted = useMemo(
    () => formatPkPhone(activeTenant?.phone || '03000136840') || '+923000136840',
    [activeTenant?.phone]
  );
  const helplineWaDigits = useMemo(
    () => normalizeWaDigits(helplineFormatted) || '923000136840',
    [helplineFormatted]
  );

  const fetchData = useCallback(async () => {
    const linkedIds = user?.studentIds || [];
    if (linkedIds.length === 0) {
      setChildren([]);
      setSelectedChildId('');
      setDiaries([]);
      setCloudSubmissions([]);
      setChildrenTodayStatus({});
      setUnreadCountByChild({});
      setIsLoading(false);
      return;
    }

    try {
      const [allClasses, allHw, allUsers, allSubmissions, allAttendance, allParentNotifs] =
        await Promise.all([
          getAllClasses(),
          getAllHomework(),
          getAllUsers(),
          getAllSubmissions(),
          getAllAttendance(),
          getAllParentNotifications(),
        ]);

      setClasses(allClasses);
      const myKids = allUsers.filter(
        (u) => linkedIds.includes(u.id) && isActiveEnrolledStudent(u)
      );
      setChildren(myKids);

      const activeKidIds = new Set(myKids.map((k) => k.id));

      const todayYmd = todayLocalYmd();
      const statusByChild: Record<string, 'present' | 'absent' | 'late' | 'leave' | 'unmarked'> = {};
      myKids.forEach((k) => {
        statusByChild[k.id] = 'unmarked';
      });
      allAttendance.forEach((record: AttendanceRecord) => {
        if (record.date !== todayYmd) return;
        record.records?.forEach((r) => {
          if (activeKidIds.has(r.studentId)) {
            statusByChild[r.studentId] = r.status;
          }
        });
      });
      setChildrenTodayStatus(statusByChild);

      const unreadMap: Record<string, number> = {};
      allParentNotifs.forEach((n) => {
        if (activeKidIds.has(n.studentId) && !n.isRead && n.channel !== 'whatsapp') {
          unreadMap[n.studentId] = (unreadMap[n.studentId] || 0) + 1;
        }
      });
      setUnreadCountByChild(unreadMap);

      setCloudSubmissions(
        allSubmissions.filter((s) => activeKidIds.has(s.studentId) && s.id.startsWith('chk-'))
      );

      setSelectedChildId((prev) => {
        if (prev && myKids.some((k) => k.id === prev)) return prev;
        if (urlStudentId && myKids.some((k) => k.id === urlStudentId)) return urlStudentId;
        const stored =
          typeof sessionStorage !== 'undefined'
            ? sessionStorage.getItem(PARENT_SELECTED_CHILD_KEY) || ''
            : '';
        if (stored && myKids.some((k) => k.id === stored)) return stored;
        return myKids[0]?.id || '';
      });

      const childClassIds = new Set(myKids.map((k) => k.classId).filter(Boolean));
      const approvedEntries = allHw.filter(
        (hw) =>
          Boolean(hw.classId) &&
          childClassIds.has(hw.classId) &&
          (!hw.approvalStatus ||
            hw.approvalStatus === 'approved' ||
            hw.publishedToParents === true)
      );
      setDiaries(approvedEntries);
    } catch {
      toast.error('Failed to sync classroom diary from cloud.');
    } finally {
      setIsLoading(false);
    }
  }, [user?.studentIds, urlStudentId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);
  useEventListener(EVENTS.SUBMISSION_CHANGE, fetchData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchData);
  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, fetchData);

  const selectedChild = useMemo(
    () => children.find((c) => c.id === selectedChildId) || children[0] || null,
    [children, selectedChildId]
  );

  const activeStudentStorageId = selectedChild?.id || selectedChildId || '';

  useEffect(() => {
    if (!activeStudentStorageId) {
      setDoneByHomeworkId({});
      return;
    }
    const merged: Record<string, boolean> = {};
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(`bls_parent_hw_done_${activeStudentStorageId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            Object.entries(parsed as Record<string, unknown>).forEach(([k, v]) => {
              if (typeof v === 'boolean') merged[k] = v;
            });
          }
        }
      } catch {
        // ignore corrupted localStorage
      }
    }
    cloudSubmissions
      .filter((s) => s.studentId === activeStudentStorageId && s.id.startsWith('chk-'))
      .forEach((s) => {
        merged[s.homeworkId] = s.status === 'checked';
      });
    setDoneByHomeworkId(merged);
  }, [activeStudentStorageId, cloudSubmissions]);

  const toggleHomeworkDone = useCallback(
    async (entry: Homework) => {
      if (!activeStudentStorageId) return;
      const nextDone = !doneByHomeworkId[entry.id];

      setDoneByHomeworkId((prev) => {
        const next = { ...prev, [entry.id]: nextDone };
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(
              `bls_parent_hw_done_${activeStudentStorageId}`,
              JSON.stringify(next)
            );
          } catch {
            // ignore storage quota errors
          }
        }
        return next;
      });

      const chkId = `chk-${activeStudentStorageId}-${entry.id}`;
      const nowIso = new Date().toISOString();
      const existingChk = cloudSubmissions.find((s) => s.id === chkId);
      const createPayload: Omit<Submission, 'id'> & { id: string } = {
        id: chkId,
        homeworkId: entry.id,
        studentId: activeStudentStorageId,
        studentName: selectedChild?.name || 'Student',
        submissionText: nextDone ? 'Completed at home' : 'Pending',
        attachments: [],
        submittedAt: nowIso,
        status: nextDone ? 'checked' : 'pending',
        marks: null,
        totalMarks: entry.totalMarks ?? null,
        feedback: '',
        checkedAt: nextDone ? nowIso : '',
        checkedBy: user?.name || 'Parent',
      };

      try {
        if (existingChk) {
          await updateSubmission(chkId, {
            status: nextDone ? 'checked' : 'pending',
            checkedAt: nextDone ? nowIso : '',
            checkedBy: user?.name || 'Parent',
            submissionText: nextDone ? 'Completed at home' : 'Pending',
          });
        } else {
          await createSubmission(createPayload as Omit<Submission, 'id'>);
        }
      } catch {
        try {
          await createSubmission(createPayload as Omit<Submission, 'id'>);
        } catch {
          toast.error('Saved locally — cloud sync will retry when online.');
        }
      }
    },
    [activeStudentStorageId, doneByHomeworkId, cloudSubmissions, selectedChild?.name, user?.name]
  );

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedChild?.classId) || null,
    [classes, selectedChild]
  );

  const childDiaries = useMemo(() => {
    if (!selectedChild?.classId) return [];
    return diaries.filter((d) => d.classId === selectedChild.classId);
  }, [diaries, selectedChild]);

  const availableDates = useMemo(() => {
    const dates = new Set<string>();
    childDiaries.forEach((d) => {
      const key = getEntryDateKey(d);
      if (key) dates.add(key);
    });
    return Array.from(dates).sort((a, b) => b.localeCompare(a));
  }, [childDiaries]);

  const availableSubjects = useMemo(() => {
    const subjects = new Set<string>();
    childDiaries.forEach((d) => {
      if (d.subject?.trim()) subjects.add(d.subject.trim());
    });
    return Array.from(subjects).sort((a, b) => a.localeCompare(b));
  }, [childDiaries]);

  // Default to latest date & reset invalid filters when switching child
  useEffect(() => {
    if (availableDates.length === 0) {
      if (selectedDate !== 'all') setSelectedDate('all');
    } else if (!selectedDate || (selectedDate !== 'all' && !availableDates.includes(selectedDate))) {
      setSelectedDate(availableDates[0]);
    }
    if (selectedSubject !== 'all' && !availableSubjects.includes(selectedSubject)) {
      setSelectedSubject('all');
    }
  }, [selectedChildId, availableDates, availableSubjects, selectedDate, selectedSubject]);

  const handleSelectChild = (childId: string) => {
    setSelectedChildId(childId);
    setSelectedDate('');
    setSelectedSubject('all');
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(PARENT_SELECTED_CHILD_KEY, childId);
    }
    setSearchParams({ studentId: childId }, { replace: true });
  };

  const filteredDiaries = useMemo(() => {
    return childDiaries
      .filter((entry) => {
        if (selectedDate && selectedDate !== 'all' && getEntryDateKey(entry) !== selectedDate) {
          return false;
        }
        if (selectedSubject !== 'all' && (entry.subject || '').trim() !== selectedSubject) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          (a.subject || '').localeCompare(b.subject || '') ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
  }, [childDiaries, selectedDate, selectedSubject]);

  // Scroll to deep-linked #hw-<id> checklist item from ParentDashboard popup
  useEffect(() => {
    if (isLoading || !location.hash || !location.hash.startsWith('#hw-')) return;
    const hwId = location.hash.slice(4);
    const targetEntry = childDiaries.find((d) => d.id === hwId);
    if (!targetEntry) return;
    const entryDate = getEntryDateKey(targetEntry);
    if (entryDate && selectedDate !== 'all' && selectedDate !== entryDate) {
      setSelectedDate(entryDate);
      return;
    }
    if (selectedSubject !== 'all' && (targetEntry.subject || '').trim() !== selectedSubject) {
      setSelectedSubject('all');
      return;
    }
    const el = typeof document !== 'undefined' ? document.getElementById(`hw-${hwId}`) : null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isLoading, location.hash, childDiaries, selectedDate, selectedSubject]);

  const activeClassLabel = selectedClass
    ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
    : 'Unassigned';

  const latestDateKey = availableDates[0] || '';
  const hasActiveFilter =
    (latestDateKey ? selectedDate !== latestDateKey : selectedDate !== 'all') ||
    selectedSubject !== 'all';

  const completionStats = useMemo(() => {
    const total = filteredDiaries.length;
    const completed = filteredDiaries.filter((entry) => Boolean(doneByHomeworkId[entry.id])).length;
    const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, percent };
  }, [filteredDiaries, doneByHomeworkId]);

  const handleCopyDiaryText = async () => {
    if (filteredDiaries.length === 0) return;
    const dateLabel =
      selectedDate && selectedDate !== 'all'
        ? formatDisplayDate(selectedDate)
        : latestDateKey
        ? formatDisplayDate(latestDateKey)
        : 'All Dates';
    const lines = [
      `*BLS Home Diary — ${selectedChild?.name || 'Student'} (Class ${activeClassLabel})*`,
      `Date: ${dateLabel}`,
      '',
      ...filteredDiaries.map((entry, idx) => {
        const body = (entry.aiSummary?.trim() || entry.description || '').trim();
        return `${idx + 1}. *${entry.subject}*: ${entry.title}${body ? `\n   ${body}` : ''}`;
      }),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success('Diary text copied — ready to paste in WhatsApp!');
    } catch {
      toast.error('Could not copy diary text to clipboard.');
    }
  };

  const handleDownloadPdf = () => {
    if (filteredDiaries.length === 0) return;
    setIsDownloadingPdf(true);
    try {
      const pdfInput = {
        className: activeClassLabel,
        studentName: selectedChild?.name || user?.name || 'Student',
        studentRegNo: selectedChild?.regNo || selectedChild?.schoolId || 'BLS',
        diaryDate:
          selectedDate && selectedDate !== 'all'
            ? selectedDate
            : filteredDiaries[0]?.diaryDate || todayLocalYmd(),
        entries: filteredDiaries,
      };

      const result = exportSubjectWiseDiaryPdf(pdfInput);
      if (result.outcome === 'opened') {
        toast.success('Opened Subject-Wise Diary PDF');
      } else if (result.outcome === 'blocked-fallback') {
        toast.info(
          `Saved diary PDF directly to Downloads (${result.filename}).`
        );
      } else {
        toast.success(`Downloaded PDF: ${result.filename}`);
      }
    } catch (err) {
      console.error('Failed to generate diary PDF:', err);
      toast.error('Could not generate diary PDF. Please try again.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto pb-4 lg:pb-8">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2.5 min-w-0 flex-1">
            <Skeleton className="h-5 w-40 max-w-full rounded-md" />
            <Skeleton className="h-8 w-full max-w-[16rem] rounded-lg" />
            <Skeleton className="h-4 w-full max-w-[18rem] rounded-md" />
          </div>
          <Skeleton className="h-10 w-full sm:w-52 rounded-xl shrink-0" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-4"
            >
              <div className="flex justify-between">
                <Skeleton className="h-6 w-24 rounded-lg" />
                <Skeleton className="h-4 w-28 rounded-md" />
              </div>
              <Skeleton className="h-5 w-3/4 rounded-md" />
              <Skeleton className="h-24 w-full rounded-2xl" />
              <div className="flex justify-between pt-2">
                <Skeleton className="h-4 w-28 rounded-md" />
                <Skeleton className="h-4 w-20 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!user?.studentIds || user.studentIds.length === 0 || children.length === 0) {
    return (
      <div className="max-w-2xl mx-auto py-12 animate-in fade-in duration-500">
        <Card className="p-8 sm:p-10 text-center border-slate-200 dark:border-slate-800 rounded-2xl space-y-4">
          <div className="w-16 h-16 bg-amber-50 dark:bg-amber-500/10 rounded-full flex items-center justify-center mx-auto border border-amber-200 dark:border-amber-500/20">
            <AlertTriangle className="h-8 w-8 text-amber-500" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              No Linked Student for Diary Hub
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto leading-relaxed">
              Your guardian account does not have an active linked student record yet. Please contact the school office or sign in using your child&apos;s App Registration ID (e.g. <span className="font-mono font-semibold">BLS-25-0001</span>) and PIN.
            </p>
          </div>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <a
              href={`tel:${helplineFormatted}`}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
            >
              <Phone className="h-3.5 w-3.5 text-indigo-600" /> Call Office ({helplineFormatted})
            </a>
            <a
              href={buildWhatsAppUrls({ phone: helplineWaDigits }).primaryUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={getWhatsAppActionLabel('Contact Support via')}
              onClick={(e) =>
                handleWhatsAppLinkClick(e, {
                  phone: helplineWaDigits,
                  recipientName: 'School Support',
                })
              }
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Support
            </a>
            <Button asChild variant="outline" className="min-h-[44px] rounded-xl text-xs font-semibold">
              <Link to="/parent/dashboard">Back to Parent Dashboard</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500 pb-4 lg:pb-8">
      {children.length > 1 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-2.5 shadow-xs space-y-2">
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              My Children ({children.length})
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Tap to switch child
            </span>
          </div>
          <div className="flex items-stretch gap-2 overflow-x-auto pb-1 scroll-touch snap-x">
            {children.map((childItem) => {
              const isActive = childItem.id === selectedChild?.id;
              const childCls = classes.find((c) => c.id === childItem.classId);
              const childClsLabel = childCls
                ? `${childCls.name}${childCls.section ? ` (${childCls.section})` : ''}`
                : 'Unassigned';
              const childUnreadCount = unreadCountByChild[childItem.id] || 0;
              const childToday = childrenTodayStatus[childItem.id] || 'unmarked';
              const statusDotClass =
                childToday === 'present'
                  ? 'bg-emerald-500'
                  : childToday === 'absent'
                  ? 'bg-rose-500'
                  : childToday === 'late'
                  ? 'bg-amber-500'
                  : childToday === 'leave'
                  ? 'bg-blue-500'
                  : 'bg-slate-400';
              const statusDotLabel =
                childToday === 'present'
                  ? 'Present today'
                  : childToday === 'absent'
                  ? 'Absent today'
                  : childToday === 'late'
                  ? 'Late today'
                  : childToday === 'leave'
                  ? 'On leave today'
                  : 'Attendance unmarked today';
              return (
                <button
                  key={childItem.id}
                  type="button"
                  onClick={() => handleSelectChild(childItem.id)}
                  className={cn(
                    'snap-start min-h-[52px] min-w-[185px] sm:min-w-[200px] max-w-[250px] shrink-0 px-3 py-2 rounded-xl text-left transition-all flex flex-col justify-between gap-1 border',
                    isActive
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 w-full min-w-0">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        title={statusDotLabel}
                        aria-label={statusDotLabel}
                        className={cn(
                          'h-2.5 w-2.5 rounded-full shrink-0',
                          statusDotClass,
                          isActive && 'ring-2 ring-white/90'
                        )}
                      />
                      <span className="text-xs font-bold truncate min-w-0">{childItem.name}</span>
                    </span>
                    {childUnreadCount > 0 && (
                      <span
                        className={cn(
                          'shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                          isActive
                            ? 'bg-rose-500 text-white'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        )}
                      >
                        {childUnreadCount}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
                    <span
                      className={cn(
                        'text-[10px] font-semibold px-1.5 py-0.5 rounded-md truncate',
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      )}
                    >
                      Class {childClsLabel}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] font-mono px-1.5 py-0.5 rounded-md shrink-0',
                        isActive
                          ? 'bg-white/15 text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      )}
                    >
                      {childItem.regNo || childItem.schoolId}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Header Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 shadow-xs flex flex-col lg:flex-row justify-between items-start lg:items-center gap-5">
        <div className="flex items-start sm:items-center gap-4 min-w-0 w-full">
          <ModuleSpotSvg topic="diary" className="hidden sm:block shrink-0" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800 shrink-0">
                Principal-Verified Diary Hub
              </span>
              {selectedChild && (
                <span className="inline-flex items-center gap-1.5 max-w-full truncate px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                  <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {selectedChild.name} &bull; Class {activeClassLabel}
                  </span>
                </span>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Classroom Daily Home Diary
            </h1>
            <p className="text-slate-600 dark:text-slate-300 font-medium text-xs sm:text-sm">
              Review daily subject-wise homework approved by the Principal and download as a formatted PDF.
            </p>
          </div>
        </div>

        {filteredDiaries.length > 0 && (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full lg:w-auto shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={handleCopyDiaryText}
              className="w-full sm:w-auto min-h-[44px] h-11 px-4 rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-xs font-bold gap-2 shrink-0"
            >
              <Copy className="h-4 w-4" />
              Copy / WhatsApp Text
            </Button>
            <Button
              type="button"
              disabled={isDownloadingPdf}
              onClick={handleDownloadPdf}
              className="w-full sm:w-auto min-h-[44px] h-11 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-2 shrink-0"
            >
              <Printer className="h-4 w-4" />
              {isDownloadingPdf ? 'Generating PDF...' : 'Download Subject-Wise PDF'}
            </Button>
          </div>
        )}
      </div>

      {/* Date & Subject Filters */}
      {childDiaries.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 shrink-0">
                <Filter className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                Filter Diary ({filteredDiaries.length} of {childDiaries.length})
              </div>
              {availableDates.length > 0 && (
                <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => setSelectedDate(latestDateKey)}
                    className={cn(
                      'min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                      selectedDate === latestDateKey
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
                    )}
                  >
                    Latest
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDate('all')}
                    className={cn(
                      'min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                      selectedDate === 'all'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300'
                    )}
                  >
                    All Dates
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto min-w-0">
              <select
                aria-label="Filter by diary date"
                value={selectedDate || 'all'}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full sm:w-auto min-w-0 min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">All Dates ({availableDates.length})</option>
                {availableDates.map((d) => (
                  <option key={d} value={d}>
                    {formatDisplayDate(d)}
                  </option>
                ))}
              </select>

              {hasActiveFilter && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSelectedDate(latestDateKey || 'all');
                    setSelectedSubject('all');
                  }}
                  className="w-full sm:w-auto min-h-[44px] h-11 px-3.5 rounded-xl text-xs font-semibold gap-1.5 shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Reset
                </Button>
              )}
            </div>
          </div>

          {/* Horizontal 1-Tap Subject Filter Chips */}
          {availableSubjects.length > 0 && (
            <div
              role="tablist"
              aria-label="Filter diary by subject"
              className="flex items-center gap-2 overflow-x-auto pb-1 scroll-touch border-t border-slate-100 dark:border-slate-800 pt-3"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedSubject === 'all'}
                onClick={() => setSelectedSubject('all')}
                className={cn(
                  'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all active:scale-[0.98]',
                  selectedSubject === 'all'
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                All ({availableSubjects.length})
              </button>
              {availableSubjects.map((sub) => {
                const isSelected = selectedSubject === sub;
                return (
                  <button
                    key={sub}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedSubject(sub)}
                    className={cn(
                      'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all active:scale-[0.98]',
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    )}
                  >
                    {sub}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Home Study Completion Progress Bar */}
      {filteredDiaries.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/50 p-4 shadow-xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                Home Study Checklist
              </span>
            </div>
            <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
              {completionStats.completed} of {completionStats.total} {completionStats.total === 1 ? 'subject' : 'subjects'} completed
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-500"
              style={{ width: `${completionStats.percent}%` }}
            />
          </div>
        </div>
      )}

      {childDiaries.length === 0 ? (
        <Card className="rounded-2xl border-dashed border-2 border-slate-200 dark:border-slate-800 bg-white/50 dark:bg-slate-900/50 pb-6">
          <EmptyState
            topic="diary"
            icon={History}
            title="No Approved Diary Entries Yet"
            description={`Subject homeworks for Class ${activeClassLabel} will appear here once compiled and approved by the Principal.`}
          />
          <div className="flex flex-wrap items-center justify-center gap-2.5 px-4">
            <a
              href={`tel:${helplineFormatted}`}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
            >
              <Phone className="h-3.5 w-3.5 text-indigo-600" /> Call Office ({helplineFormatted})
            </a>
            <a
              href={buildWhatsAppUrls({ phone: helplineWaDigits }).primaryUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={getWhatsAppActionLabel('Contact School Help via')}
              onClick={(e) =>
                handleWhatsAppLinkClick(e, {
                  phone: helplineWaDigits,
                  recipientName: 'School Help',
                })
              }
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp School Help
            </a>
          </div>
        </Card>
      ) : filteredDiaries.length === 0 ? (
        <Card className="rounded-2xl border-dashed border-2 border-slate-200 dark:border-slate-800 bg-white/50 dark:bg-slate-900/50 p-8 text-center space-y-3">
          <p className="text-sm font-bold text-slate-900 dark:text-white">
            No diary entries match your selected filters
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Try clearing the date or subject filter to see all {childDiaries.length} entries.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setSelectedDate('all');
              setSelectedSubject('all');
            }}
            className="min-h-[44px] rounded-xl text-xs font-semibold gap-1.5"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Show All Dates
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredDiaries.map((entry) => {
            const cls = classes.find((c) => c.id === entry.classId);
            const { images, files } = extractHomeworkMedia(entry);
            const isDone = Boolean(doneByHomeworkId[entry.id]);
            const hasAiSummary = Boolean(entry.aiSummary?.trim());
            const teacherNote = (entry.description || '').trim();
            const showOriginalToggle =
              hasAiSummary &&
              Boolean(teacherNote) &&
              teacherNote !== entry.aiSummary?.trim();
            const isNoteExpanded = Boolean(expandedNotes[entry.id]);
            const dueDisplay = entry.dueDate ? formatDisplayDate(entry.dueDate) : '—';

            return (
              <Card
                key={entry.id}
                id={`hw-${entry.id}`}
                className={cn(
                  'p-4 sm:p-6 rounded-2xl hover:shadow-md transition-all bg-white dark:bg-slate-900 relative overflow-hidden group flex flex-col justify-between gap-4',
                  isDone
                    ? 'border-emerald-300 dark:border-emerald-800/80 ring-1 ring-emerald-500/20'
                    : 'border-slate-200/80 dark:border-slate-800'
                )}
              >
                <div className="min-w-0 space-y-3">
                  <div className="flex flex-wrap justify-between items-start gap-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="min-w-0 truncate px-3 py-1 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase tracking-widest rounded-lg">
                        {entry.subject}
                      </span>
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/70 text-[10px] font-bold shrink-0">
                        <Clock className="h-3 w-3 shrink-0" /> Due: {dueDisplay}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                      <Calendar className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      {formatDisplayDate(getEntryDateKey(entry))}
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug break-words min-w-0 flex-1">
                      {entry.title}
                    </h3>
                    <button
                      type="button"
                      onClick={() => void toggleHomeworkDone(entry)}
                      aria-pressed={isDone}
                      className={cn(
                        'min-h-[44px] px-3 py-1.5 rounded-full text-[11px] font-bold border inline-flex items-center gap-1.5 shrink-0 transition-all active:scale-[0.98]',
                        isDone
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                      )}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      {isDone ? 'Done' : 'Mark Done'}
                    </button>
                  </div>

                  <div className="p-3.5 sm:p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200/70 dark:border-slate-800 min-w-0 space-y-2">
                    {hasAiSummary && (
                      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                        <Sparkles className="h-3 w-3 shrink-0" />
                        AI Quick Summary
                      </div>
                    )}
                    <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line break-words">
                      {hasAiSummary ? entry.aiSummary?.trim() : teacherNote}
                    </p>
                    {showOriginalToggle && (
                      <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 space-y-1.5">
                        <button
                          type="button"
                          aria-expanded={isNoteExpanded}
                          onClick={() =>
                            setExpandedNotes((prev) => ({
                              ...prev,
                              [entry.id]: !prev[entry.id],
                            }))
                          }
                          className="min-h-[44px] inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline px-1"
                        >
                          {isNoteExpanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" /> Hide Original Teacher Note
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" /> Original Teacher Note
                            </>
                          )}
                        </button>
                        {isNoteExpanded && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700">
                            {teacherNote}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {(images.length > 0 || files.length > 0) && (
                    <div className="space-y-2">
                      {images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {images.map((imgUrl, idx) => (
                            <button
                              key={`${entry.id}-img-${idx}`}
                              type="button"
                              onClick={() => setLightboxImage(imgUrl)}
                              className="relative rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 hover:border-indigo-400 transition-colors"
                              aria-label="Zoom attached diary photo"
                            >
                              <img
                                src={imgUrl}
                                alt={`${entry.subject} diary attachment`}
                                className="h-20 w-24 object-cover"
                              />
                              <span className="absolute bottom-1 right-1 p-1 rounded-md bg-slate-900/75 text-white">
                                <ZoomIn className="h-3 w-3" />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {files.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {files.filter((file) => isSafeAttachmentHref(file.url)).map((file, idx) => (
                            <a
                              key={`${entry.id}-file-${idx}`}
                              href={file.url}
                              download={file.name}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700"
                            >
                              <FileDown className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate max-w-[160px]">{file.name}</span>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-3.5 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 min-w-0">
                  <span className="font-semibold flex items-center gap-1.5 min-w-0 truncate">
                    <BookOpen className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">{entry.teacherName}</span>
                  </span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1 shrink-0">
                    <Users className="h-3.5 w-3.5 shrink-0" />
                    Class {cls?.name || entry.className || 'GEN'}
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Tap-to-Zoom Photo Lightbox Modal */}
      <AppModal
        isOpen={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        title="Attached Diary Photo"
        subtitle={selectedChild ? `${selectedChild.name} • Class ${activeClassLabel}` : undefined}
        maxWidth="xl"
      >
        {lightboxImage && (
          <div className="space-y-3">
            <img
              src={lightboxImage}
              alt="Diary attachment full view"
              className="w-full max-h-[70dvh] object-contain rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <a
                href={lightboxImage}
                download={`diary-photo-${(selectedChild?.name || 'student').replace(/\s+/g, '-').toLowerCase()}.jpg`}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <FileDown className="h-3.5 w-3.5" />
                Download / Open Image
              </a>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLightboxImage(null)}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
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
