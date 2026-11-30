import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Card } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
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
} from 'lucide-react';
import { getAllClasses, getAllHomework, getAllUsers } from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Class, Homework, User } from '../../types';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';
import {
  buildSubjectWiseDiaryPdfBytes,
  downloadSubjectWiseDiaryPdf,
} from '../../lib/pdf/diaryPdfGenerator';
import { cn } from '@/lib/utils';
import { Capacitor } from '@capacitor/core';

function getEntryDateKey(entry: Homework): string {
  if (entry.diaryDate && entry.diaryDate.trim()) return entry.diaryDate.trim();
  if (entry.createdAt) {
    const parsed = new Date(entry.createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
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
  const { user } = useAuth();
  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [children, setChildren] = useState<User[]>([]);
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('all');
  const [selectedSubject, setSelectedSubject] = useState<string>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      const [allClasses, allHw, allUsers] = await Promise.all([
        getAllClasses(),
        getAllHomework(),
        getAllUsers(),
      ]);

      setClasses(allClasses);
      const myKids = allUsers.filter(
        (u) => u.role === 'student' && user?.studentIds?.includes(u.id)
      );
      setChildren(myKids);
      setSelectedChildId((prev) =>
        prev && myKids.some((k) => k.id === prev) ? prev : myKids[0]?.id || ''
      );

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
  }, [user?.studentIds]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  const selectedChild = useMemo(
    () => children.find((c) => c.id === selectedChildId) || children[0] || null,
    [children, selectedChildId]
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

  // Reset invalid filters when switching child
  useEffect(() => {
    if (selectedDate !== 'all' && !availableDates.includes(selectedDate)) {
      setSelectedDate('all');
    }
    if (selectedSubject !== 'all' && !availableSubjects.includes(selectedSubject)) {
      setSelectedSubject('all');
    }
  }, [selectedChildId, availableDates, availableSubjects, selectedDate, selectedSubject]);

  const filteredDiaries = useMemo(() => {
    return childDiaries
      .filter((entry) => {
        if (selectedDate !== 'all' && getEntryDateKey(entry) !== selectedDate) return false;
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

  const activeClassLabel = selectedClass
    ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
    : 'Unassigned';

  const hasActiveFilter = selectedDate !== 'all' || selectedSubject !== 'all';

  const handleDownloadPdf = () => {
    if (filteredDiaries.length === 0) return;
    setIsDownloadingPdf(true);
    try {
      const pdfInput = {
        className: activeClassLabel,
        studentName: selectedChild?.name || user?.name || 'Student',
        studentRegNo: selectedChild?.regNo || selectedChild?.schoolId || 'BLS',
        diaryDate:
          selectedDate !== 'all'
            ? selectedDate
            : filteredDiaries[0]?.diaryDate || new Date().toISOString().split('T')[0],
        entries: filteredDiaries,
      };

      const isAndroidWebView =
        (typeof window !== 'undefined' &&
          Capacitor.isNativePlatform() &&
          Capacitor.getPlatform() === 'android') ||
        (typeof navigator !== 'undefined' && /\bAndroid\b/i.test(navigator.userAgent) && /\bwv\b/i.test(navigator.userAgent));

      if (isAndroidWebView) {
        const bytes = buildSubjectWiseDiaryPdfBytes(pdfInput);
        const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        const popup = window.open(blobUrl, '_blank', 'noopener,noreferrer');
        if (!popup) {
          toast.warning(
            'Popup blocked by Android WebView. Saving PDF directly instead — please check Downloads or allow popups.'
          );
          const filename = downloadSubjectWiseDiaryPdf(pdfInput);
          toast.success(`Saved PDF: ${filename}`);
        } else {
          toast.success('Opened Subject-Wise Diary PDF');
        }
        setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      } else {
        const filename = downloadSubjectWiseDiaryPdf(pdfInput);
        toast.success(`Downloaded PDF: ${filename}`);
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
      <div className="space-y-6 max-w-6xl mx-auto pb-20">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2.5">
            <Skeleton className="h-5 w-40 rounded-md" />
            <Skeleton className="h-8 w-64 rounded-lg" />
            <Skeleton className="h-4 w-72 rounded-md" />
          </div>
          <Skeleton className="h-10 w-full sm:w-52 rounded-xl" />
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
          <div className="pt-2">
            <Button asChild className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold">
              <Link to="/parent/dashboard">Back to Parent Dashboard</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {children.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-2 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 px-2.5 shrink-0">
            Children
          </span>
          {children.map((childItem) => {
            const isActive = childItem.id === selectedChild?.id;
            const childCls = classes.find((c) => c.id === childItem.classId);
            const childClsLabel = childCls
              ? `${childCls.name}${childCls.section ? ` (${childCls.section})` : ''}`
              : 'Unassigned';
            return (
              <button
                key={childItem.id}
                type="button"
                onClick={() => setSelectedChildId(childItem.id)}
                className={cn(
                  'min-h-[44px] shrink-0 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-2',
                  isActive
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                )}
              >
                <span>{childItem.name}</span>
                <span
                  className={cn(
                    'text-[10px] font-semibold px-1.5 py-0.5 rounded-md',
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  )}
                >
                  {childClsLabel}
                </span>
                <span
                  className={cn(
                    'text-[10px] font-mono px-1.5 py-0.5 rounded-md hidden sm:inline',
                    isActive
                      ? 'bg-white/15 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  )}
                >
                  {childItem.regNo || childItem.schoolId}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Header Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 sm:p-6 shadow-xs flex flex-col lg:flex-row justify-between items-start lg:items-center gap-5">
        <div className="flex items-start sm:items-center gap-4 min-w-0">
          <ModuleSpotSvg topic="diary" className="hidden sm:block shrink-0" />
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                Principal-Verified Diary Hub
              </span>
              {selectedChild && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                  <GraduationCap className="h-3.5 w-3.5" />
                  {selectedChild.name} &bull; Class {activeClassLabel}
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
          <Button
            type="button"
            disabled={isDownloadingPdf}
            onClick={handleDownloadPdf}
            className="w-full sm:w-auto min-h-[44px] h-11 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-2 shrink-0"
          >
            <Printer className="h-4 w-4" />
            {isDownloadingPdf ? 'Generating PDF...' : 'Download Subject-Wise PDF'}
          </Button>
        )}
      </div>

      {/* Date & Subject Filters */}
      {childDiaries.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            <Filter className="h-3.5 w-3.5 text-indigo-500" />
            Filter Diary ({filteredDiaries.length} of {childDiaries.length})
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <select
              aria-label="Filter by diary date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Dates ({availableDates.length})</option>
              {availableDates.map((d) => (
                <option key={d} value={d}>
                  {formatDisplayDate(d)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by subject"
              value={selectedSubject}
              onChange={(e) => setSelectedSubject(e.target.value)}
              className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Subjects ({availableSubjects.length})</option>
              {availableSubjects.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>

            {hasActiveFilter && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSelectedDate('all');
                  setSelectedSubject('all');
                }}
                className="min-h-[44px] h-11 px-3.5 rounded-xl text-xs font-semibold gap-1.5"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </Button>
            )}
          </div>
        </div>
      )}

      {childDiaries.length === 0 ? (
        <Card className="rounded-2xl border-dashed border-2 border-slate-200 dark:border-slate-800 bg-white/50 dark:bg-slate-900/50">
          <EmptyState
            topic="diary"
            icon={History}
            title="No Approved Diary Entries Yet"
            description={`Subject homeworks for Class ${activeClassLabel} will appear here once compiled and approved by the Principal.`}
          />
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
            <RotateCcw className="h-3.5 w-3.5" /> Clear Filters
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredDiaries.map((entry) => {
            const cls = classes.find((c) => c.id === entry.classId);
            return (
              <Card
                key={entry.id}
                className="p-6 rounded-2xl border-slate-200/80 dark:border-slate-800 hover:shadow-md transition-all bg-white dark:bg-slate-900 relative overflow-hidden group flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex justify-between items-start gap-2 mb-3.5">
                    <span className="px-3 py-1 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase tracking-widest rounded-lg">
                      {entry.subject}
                    </span>
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                      <Calendar className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                      {formatDisplayDate(getEntryDateKey(entry))}
                    </div>
                  </div>

                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug mb-3">
                    {entry.title}
                  </h3>

                  <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200/70 dark:border-slate-800">
                    <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line">
                      {entry.aiSummary?.trim() || entry.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3.5 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                  <span className="font-semibold flex items-center gap-1.5 truncate">
                    <BookOpen className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">{entry.teacherName}</span>
                  </span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1 shrink-0">
                    <Users className="h-3.5 w-3.5" />
                    Class {cls?.name || entry.className || 'GEN'}
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
