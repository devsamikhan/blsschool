import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, Homework } from '../../types';
import {
  getHomeworkByTeacher,
  getTeacherClasses,
  getAllClasses,
  createHomework,
  deleteHomework,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { 
  BookOpen, Calendar, Send, 
  Trash2, LayoutGrid, Table as TableIcon
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { Skeleton } from '../../components/ui/SkeletonLoader';

interface DiaryTableRow extends Homework {
  className: string;
  date: string;
}

export function TeacherDiary() {
  const { user } = useAuth();
  const [classes, setClasses] = useState<Class[]>([]);
  const [diaries, setDiaries] = useState<Homework[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  // Form State
  const [selectedClass, setSelectedClass] = useState('');
  const [subject, setSubject] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchData = useCallback(async () => {
    if (!user) return;
    setIsLoading(true);
    try {
      const [hwEntries, tClasses, allClasses] = await Promise.all([
        getHomeworkByTeacher(user.id),
        getTeacherClasses(user.id),
        getAllClasses(),
      ]);

      const teacherClassIds = new Set(tClasses.map((tc) => tc.classId));
      let myClasses = allClasses.filter((c) => teacherClassIds.has(c.id));
      if (myClasses.length === 0 && user.classId) {
        myClasses = allClasses.filter((c) => c.id === user.classId);
      }
      if (myClasses.length === 0) {
        myClasses = allClasses;
      }

      setClasses(myClasses);
      setSelectedClass((prev) =>
        prev && myClasses.some((c) => c.id === prev) ? prev : myClasses[0]?.id || ''
      );

      const sorted = [...hwEntries].sort((a, b) => {
        const aTime = new Date(a.diaryDate || a.createdAt).getTime();
        const bTime = new Date(b.diaryDate || b.createdAt).getTime();
        return bTime - aTime;
      });
      setDiaries(sorted);
    } catch {
      toast.error('Failed to sync class diaries.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedClass || !subject.trim() || !content.trim()) {
      toast.error('Please fill all required diary fields.');
      return;
    }

    setIsSubmitting(true);
    try {
      const todayDate = new Date().toISOString().split('T')[0];
      const clsObj = classes.find((c) => c.id === selectedClass);
      const dueDateIso = new Date(Date.now() + 86400000).toISOString();

      await createHomework({
        title: title.trim() || `Daily Lesson: ${subject.trim()}`,
        subject: subject.trim(),
        description: content.trim(),
        classId: selectedClass,
        className: clsObj
          ? `${clsObj.name}${clsObj.section ? ` (${clsObj.section})` : ''}`
          : selectedClass,
        diaryDate: todayDate,
        dueDate: dueDateIso,
        createdBy: user.id,
        teacherName: user.name || 'Faculty Member',
        attachments: [],
        imageAttachments: [],
        aiSummary: content.trim(),
        approvalStatus: 'pending_principal',
        publishedToParents: false,
        totalMarks: 10,
        status: 'active',
        createdAt: new Date().toISOString(),
      });

      toast.success('Daily lesson diary submitted to Principal for approval.');
      setTitle('');
      setContent('');
      await fetchData();
    } catch {
      toast.error('Failed to publish diary entry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this diary log?')) return;
    try {
      await deleteHomework(id);
      toast.success('Diary entry removed.');
      await fetchData();
    } catch {
      toast.error('Failed to remove diary.');
    }
  };

  // Metrics
  const todayStr = new Date().toISOString().split('T')[0];
  const todayEntries = useMemo(
    () => diaries.filter((d) => (d.diaryDate || d.createdAt?.split('T')[0]) === todayStr).length,
    [diaries, todayStr]
  );
  const uniqueSubjects = useMemo(
    () => Array.from(new Set(diaries.map((d) => d.subject).filter(Boolean))).length,
    [diaries]
  );

  // Table Data Mapping
  const tableData: DiaryTableRow[] = useMemo(() => {
    return diaries.map((d) => {
      const cls = classes.find((c) => c.id === d.classId);
      return {
        ...d,
        className: cls
          ? `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`
          : d.className || 'Class Section',
        date: d.diaryDate || d.createdAt?.split('T')[0] || '',
      };
    });
  }, [diaries, classes]);

  const classOptions = useMemo(() => {
    return classes.map((c) => ({
      label: `Grade ${c.name}${c.section ? ` (${c.section})` : ''}`,
      value: c.id,
    }));
  }, [classes]);

  const columns: Column<DiaryTableRow>[] = [
    {
      header: 'Date & Subject',
      accessorKey: 'date',
      sortable: true,
      cell: (row) => (
        <div>
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
            {row.subject}
          </span>
          <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-1 font-mono">
            <Calendar className="h-3 w-3" /> {row.date}
          </div>
        </div>
      ),
    },
    {
      header: 'Lesson Title & Homework Work',
      accessorKey: 'title',
      sortable: true,
      cell: (row) => (
        <div className="max-w-md">
          <div className="font-bold text-slate-900 dark:text-white text-xs">{row.title}</div>
          <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{row.description}</div>
        </div>
      ),
    },
    {
      header: 'Classroom',
      accessorKey: 'className',
      sortable: true,
      cell: (row) => (
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          {row.className}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => handleDelete(row.id)}
          className="min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 ml-auto"
          title="Delete Entry"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-24 lg:pb-8">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 lg:pb-8">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
            Academic Daily Class Diary
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Record daily classroom milestones, lesson summaries, and broadcast home assignments.
          </p>
        </div>

        {/* View Switcher */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={cn(
              'min-h-[44px] min-w-[44px] p-2 rounded-lg transition-all flex items-center justify-center',
              viewMode === 'grid'
                ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-slate-400 hover:text-slate-600'
            )}
            title="Grid View"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={cn(
              'min-h-[44px] min-w-[44px] p-2 rounded-lg transition-all flex items-center justify-center',
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-slate-400 hover:text-slate-600'
            )}
            title="Table View"
          >
            <TableIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Total Diary Logs</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{diaries.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Recorded lesson posts</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Today&apos;s Posts</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{todayEntries}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Published today</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Subjects Covered</p>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{uniqueSubjects}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active curriculum</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Target Classes</p>
          <h3 className="text-xl sm:text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{classes.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Assigned classrooms</p>
        </div>
      </div>

      {/* Main Two-Column Layout */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Post Diary Composer Form */}
          <div className="lg:col-span-1 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-emerald-600 shrink-0" /> Post Daily Lesson Diary
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">Share today's classwork and homework with students</p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Target Classroom *
                </label>
                <select
                  required
                  value={selectedClass}
                  onChange={(e) => setSelectedClass(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Target Class</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      Grade {c.name}{c.section ? ` (${c.section})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Academic Subject *
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. Mathematics, General Science"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Lesson Topic (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Chapter 4 Multiplication Introduction"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Diary Tasks & Instructions *
                </label>
                <textarea
                  required
                  rows={4}
                  placeholder="Describe what was taught today and what is assigned for home..."
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 resize-none leading-relaxed"
                />
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2"
              >
                <Send className="h-4 w-4 shrink-0" />
                {isSubmitting ? 'Broadcasting...' : 'Broadcast Diary Log'}
              </Button>
            </form>
          </div>

          {/* Recent Lesson Diaries Stream */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Recent Diary Broadcasts</h2>
                <p className="text-xs text-slate-400 mt-0.5">Previous lesson summaries and homework logs</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {diaries.length === 0 ? (
                <div className="col-span-full py-16 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <BookOpen className="h-10 w-10 text-slate-300 mx-auto mb-3" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">No Diaries Logged Yet</h3>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto mt-1">
                    Use the Post Daily Lesson Diary form to broadcast your first daily class diary post.
                  </p>
                </div>
              ) : (
                diaries.map((entry) => {
                  const cls = classes.find((c) => c.id === entry.classId);
                  const entryDate = entry.diaryDate || entry.createdAt?.split('T')[0] || '';
                  const approvalBadge =
                    entry.approvalStatus === 'rejected'
                      ? { label: 'Rejected', cls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800' }
                      : entry.approvalStatus === 'approved' || entry.publishedToParents
                      ? { label: 'Approved & Published', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800' }
                      : { label: 'Pending Principal', cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800' };

                  return (
                    <div
                      key={entry.id}
                      className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm hover:border-emerald-500/40 transition-all flex flex-col justify-between min-w-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2 mb-3">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              {entry.subject}
                            </span>
                            <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border', approvalBadge.cls)}>
                              {approvalBadge.label}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDelete(entry.id)}
                            className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0 -mr-2 -mt-2"
                            title="Delete Entry"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>

                        <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug break-words">
                          {entry.title}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-3 mt-2 leading-relaxed break-words">
                          {entry.description}
                        </p>
                      </div>

                      <div className="pt-3 mt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono">
                        <span className="font-semibold text-slate-700 dark:text-slate-300 truncate min-w-0">
                          {cls
                            ? `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`
                            : entry.className || 'Class Section'}
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          <Calendar className="h-3 w-3" /> {entryDate}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder="Search diary logs by title, subject, or lesson work..."
          searchKeys={['title', 'subject', 'description', 'className']}
          exportFilename="teacher_daily_diaries"
          pageSize={10}
          filters={[
            {
              key: 'classId',
              label: 'Class Filter',
              options: classOptions,
            },
          ]}
        />
      )}
    </div>
  );
}
