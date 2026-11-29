import { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Card } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { BookOpen, Calendar, History, Users, Printer } from 'lucide-react';
import { getAllClasses, getAllHomework, getAllUsers } from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Class, Homework, User } from '../../types';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';
import { downloadSubjectWiseDiaryPdf } from '../../lib/pdf/diaryPdfGenerator';
import { cn } from '@/lib/utils';

export function ParentDiary() {
  const { user } = useAuth();
  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [children, setChildren] = useState<User[]>([]);
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);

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

  const sortedBySubject = useMemo(
    () =>
      [...childDiaries].sort(
        (a, b) =>
          (a.subject || '').localeCompare(b.subject || '') ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    [childDiaries]
  );

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700 pb-20">
      {children.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-2 shadow-xs">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-2.5">
            Children
          </span>
          {children.map((childItem) => {
            const isActive = childItem.id === selectedChild?.id;
            return (
              <button
                key={childItem.id}
                type="button"
                onClick={() => setSelectedChildId(childItem.id)}
                className={cn(
                  'px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-2',
                  isActive
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                )}
              >
                <span>{childItem.name}</span>
                <span
                  className={cn(
                    'text-[10px] font-mono px-1.5 py-0.5 rounded-md',
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400'
                  )}
                >
                  {childItem.regNo || childItem.schoolId}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-6">
        <div className="flex items-center gap-4">
          <ModuleSpotSvg topic="diary" className="hidden sm:block" />
          <div>
            <div className="flex items-center gap-3 mb-2">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                Principal-Verified Diary Hub
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Classroom Daily Home Diary
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Review daily subject-wise homework approved by the Principal and download as a formatted PDF.
            </p>
          </div>
        </div>

        {sortedBySubject.length > 0 && (
          <Button
            type="button"
            onClick={() => {
              const filename = downloadSubjectWiseDiaryPdf({
                className: selectedClass
                  ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
                  : 'Assigned Class',
                studentName: selectedChild?.name || user?.name || 'Student',
                studentRegNo: selectedChild?.regNo || selectedChild?.schoolId || 'BLS',
                diaryDate:
                  sortedBySubject[0]?.diaryDate || new Date().toISOString().split('T')[0],
                entries: sortedBySubject,
              });
              toast.success(`Downloaded PDF: ${filename}`);
            }}
            className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-2"
          >
            <Printer className="h-4 w-4" /> Download Subject-Wise PDF
          </Button>
        )}
      </div>

      {isLoading ? (
        <div className="text-center py-24">
          <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto" />
        </div>
      ) : sortedBySubject.length === 0 ? (
        <Card className="border-dashed border-2 border-slate-200 dark:border-slate-800 bg-white/50 dark:bg-slate-900/50">
          <EmptyState
            topic="diary"
            icon={History}
            title="No Approved Diary Entries Yet"
            description="Subject homeworks will appear here once compiled and approved by the Principal."
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {sortedBySubject.map((entry) => {
            const cls = classes.find((c) => c.id === entry.classId);
            return (
              <Card
                key={entry.id}
                className="p-7 rounded-3xl border-slate-100 dark:border-slate-800 hover:shadow-md transition-all bg-white/90 dark:bg-slate-900/90 relative overflow-hidden group flex flex-col justify-between"
              >
                <div>
                  <div className="flex justify-between items-start mb-4">
                    <div className="px-3 py-1 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase tracking-widest rounded-lg">
                      {entry.subject}
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400">
                      <Calendar className="h-3 w-3" />
                      {entry.diaryDate || new Date(entry.createdAt).toLocaleDateString()}
                    </div>
                  </div>

                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug mb-3">
                    {entry.title}
                  </h3>

                  <div className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-800 mb-5">
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                      {entry.aiSummary?.trim() || entry.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500">
                  <span className="font-semibold flex items-center gap-1">
                    <BookOpen className="h-3.5 w-3.5 text-indigo-500" />
                    {entry.teacherName}
                  </span>
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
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
