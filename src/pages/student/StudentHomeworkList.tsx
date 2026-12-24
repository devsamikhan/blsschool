import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { Homework, Submission } from '@/types';
import { getHomeworkByClass, getSubmissionsByStudent } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import {
  BookOpen, Calendar, CheckCircle2, Clock, 
  AlertTriangle, LayoutGrid, Table as TableIcon, 
  ArrowRight, FileText, Check 
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';
import { toast } from 'sonner';

interface HomeworkWithStatus extends Homework {
  submission?: Submission;
  isOverdue: boolean;
  statusLabel: 'pending' | 'submitted' | 'checked' | 'returned' | 'overdue';
}

export function StudentHomeworkList() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [activeTab, setActiveTab] = useState<'all' | 'pending' | 'submitted' | 'checked'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const fetchData = useCallback(async () => {
    if (!user) return;
    if (user.role === 'student' && !user.classId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const [h, s] = await Promise.all([
        getHomeworkByClass(user.classId || ''),
        getSubmissionsByStudent(user.id),
      ]);
      setHomeworks(
        h.filter(
          (hw) =>
            !hw.approvalStatus ||
            hw.approvalStatus === 'approved' ||
            hw.publishedToParents === true
        )
      );
      setSubmissions(s);
    } catch {
      toast.error('Failed to load homework.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.SUBMISSION_CHANGE, fetchData);

  const enrichedHomeworks: HomeworkWithStatus[] = useMemo(() => {
    return homeworks
      .map((hw) => {
        const sub = submissions.find((s) => s.homeworkId === hw.id);
        const isOverdue = new Date(hw.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);
        let statusLabel: HomeworkWithStatus['statusLabel'] = 'pending';
        if (sub?.status === 'checked') statusLabel = 'checked';
        else if (sub?.status === 'returned') statusLabel = 'returned';
        else if (sub?.status === 'pending') statusLabel = 'submitted';
        else if (isOverdue) statusLabel = 'overdue';

        return { ...hw, submission: sub, isOverdue, statusLabel };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [homeworks, submissions]);

  // Tab counts
  const pending = useMemo(
    () => enrichedHomeworks.filter((h) => h.statusLabel === 'pending' || h.statusLabel === 'overdue'),
    [enrichedHomeworks]
  );
  const submitted = useMemo(
    () => enrichedHomeworks.filter((h) => h.statusLabel === 'submitted'),
    [enrichedHomeworks]
  );
  const checked = useMemo(
    () => enrichedHomeworks.filter((h) => h.statusLabel === 'checked' || h.statusLabel === 'returned'),
    [enrichedHomeworks]
  );

  const displayedList = useMemo(() => {
    const base =
      activeTab === 'pending'
        ? pending
        : activeTab === 'submitted'
        ? submitted
        : activeTab === 'checked'
        ? checked
        : enrichedHomeworks;
    if (!searchQuery.trim()) return base;
    return smartSearchFilter(base, searchQuery, (hw) => [
      { value: hw.title, weight: 1.4 },
      { value: hw.subject, weight: 1.3 },
      { value: hw.teacherName, weight: 1.0 },
      { value: hw.description, weight: 0.9 },
    ]);
  }, [activeTab, pending, submitted, checked, enrichedHomeworks, searchQuery]);

  const filteredTableHomeworks = useMemo(() => {
    if (!searchQuery.trim()) return enrichedHomeworks;
    return smartSearchFilter(enrichedHomeworks, searchQuery, (hw) => [
      { value: hw.title, weight: 1.4 },
      { value: hw.subject, weight: 1.3 },
      { value: hw.teacherName, weight: 1.0 },
      { value: hw.description, weight: 0.9 },
    ]);
  }, [enrichedHomeworks, searchQuery]);

  const columns: Column<HomeworkWithStatus>[] = [
    {
      header: 'Homework Title & Subject',
      accessorKey: 'title',
      sortable: true,
      cell: (row) => (
        <div className="max-w-md">
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 inline-block mb-1">
            {row.subject}
          </span>
          <div className="font-bold text-slate-900 dark:text-white text-xs">{row.title}</div>
          <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{row.description}</div>
        </div>
      ),
    },
    {
      header: 'Teacher',
      accessorKey: 'teacherName',
      sortable: true,
      cell: (row) => (
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          {row.teacherName}
        </span>
      ),
    },
    {
      header: 'Deadline',
      accessorKey: 'dueDate',
      sortable: true,
      cell: (row) => (
        <div className={cn('text-xs font-medium', row.isOverdue && !row.submission ? 'text-rose-600 font-bold' : 'text-slate-600 dark:text-slate-300')}>
          <div className="flex items-center gap-1 font-mono">
            <Calendar className="h-3 w-3" /> {new Date(row.dueDate).toLocaleDateString()}
          </div>
          {row.isOverdue && !row.submission && (
            <span className="text-[10px] uppercase font-bold text-rose-600">Expired</span>
          )}
        </div>
      ),
    },
    {
      header: 'Status & Marks',
      accessorKey: 'statusLabel',
      cell: (row) => {
        if (row.submission?.status === 'checked') {
          return (
            <div>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                Graded
              </span>
              <div className="text-xs font-bold text-slate-900 dark:text-white font-mono mt-1">
                {row.submission.marks} / {row.totalMarks} Marks
              </div>
            </div>
          );
        }
        if (row.submission?.status === 'returned') {
          return (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
              Needs Revision
            </span>
          );
        }
        if (row.submission?.status === 'pending') {
          return (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
              Submitted
            </span>
          );
        }
        if (row.isOverdue) {
          return (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
              Overdue
            </span>
          );
        }
        return (
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
            Pending
          </span>
        );
      },
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <Button
          size="sm"
          onClick={() => navigate(`/student/homework/${row.id}`)}
          className={cn(
            'h-8 px-3 rounded-lg font-semibold text-xs shadow-xs',
            row.submission
              ? 'bg-slate-100 hover:bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
              : 'bg-indigo-600 hover:bg-indigo-500 text-white'
          )}
        >
          {row.submission ? 'View Submission' : 'Submit Assignment'}
        </Button>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <ModuleSpotSvg topic="homework" className="hidden sm:block shrink-0" />
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              My Homework
            </h1>
            <p className="text-slate-600 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
              Track assignments, submit work, and view marks.
            </p>
          </div>
        </div>

        {/* View Mode Switcher */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={cn(
              'min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-all',
              viewMode === 'grid'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
            )}
            aria-label="Grid View"
            title="Grid View"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={cn(
              'min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-all',
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
            )}
            aria-label="Table View"
            title="Table View"
          >
            <TableIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">{homeworks.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] sm:text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">Pending</p>
          <h3 className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums">{pending.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] sm:text-xs font-semibold text-blue-600 dark:text-blue-400 uppercase tracking-wider">Submitted</p>
          <h3 className="text-xl sm:text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1 tabular-nums">{submitted.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] sm:text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Graded</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">{checked.length}</h3>
        </div>
      </div>

      {/* Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm">
        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search homework by title, subject, or teacher..."
          ariaLabel="Search student homework tasks"
          showResultCount
          resultCount={viewMode === 'grid' ? displayedList.length : filteredTableHomeworks.length}
          totalCount={enrichedHomeworks.length}
        />
      </div>

      {/* Status Filter Tabs (For Grid View) */}
      {viewMode === 'grid' && (
        <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2 overflow-x-auto overscroll-x-contain">
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={cn(
              'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold tabular-nums transition-all',
              activeTab === 'all'
                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            All ({enrichedHomeworks.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pending')}
            className={cn(
              'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold tabular-nums transition-all',
              activeTab === 'pending'
                ? 'bg-rose-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            Pending ({pending.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('submitted')}
            className={cn(
              'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold tabular-nums transition-all',
              activeTab === 'submitted'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            Submitted ({submitted.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('checked')}
            className={cn(
              'min-h-[44px] shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-semibold tabular-nums transition-all',
              activeTab === 'checked'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            Graded ({checked.length})
          </button>
        </div>
      )}

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {displayedList.length === 0 ? (
            <EmptyState
              topic="homework"
              icon={BookOpen}
              title="No Homework in this Filter"
              description="There are currently no homework tasks matching this status."
              className="col-span-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800"
              action={
                (activeTab !== 'all' || searchQuery.trim() !== '') && enrichedHomeworks.length > 0 ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setActiveTab('all');
                      setSearchQuery('');
                    }}
                    className="min-h-[44px] rounded-xl text-xs font-semibold"
                  >
                    Show All Tasks
                  </Button>
                ) : undefined
              }
            />
          ) : (
            displayedList.map((hw) => {
              return (
                <div
                  key={hw.id}
                  onClick={() => navigate(`/student/homework/${hw.id}`)}
                  className={cn(
                    'bg-white dark:bg-slate-900 rounded-2xl border p-5 shadow-sm transition-all flex flex-col justify-between cursor-pointer group',
                    hw.isOverdue && !hw.submission
                      ? 'border-rose-200 dark:border-rose-900/40 hover:border-rose-400'
                      : 'border-slate-200 dark:border-slate-800 hover:border-indigo-500/40'
                  )}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        {hw.subject}
                      </span>

                      {hw.submission?.status === 'checked' ? (
                        <div className="text-right font-mono">
                          <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                            {hw.submission.marks} / {hw.totalMarks}
                          </span>
                        </div>
                      ) : hw.submission?.status === 'returned' ? (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                          Needs Revision
                        </span>
                      ) : hw.submission?.status === 'pending' ? (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                          Submitted
                        </span>
                      ) : hw.isOverdue ? (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                          Overdue
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                          To Do
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 transition-colors line-clamp-1">
                      {hw.title}
                    </h3>
                    <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                      {hw.description}
                    </p>

                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs space-y-1">
                      <div className="flex justify-between items-center text-slate-500">
                        <span>Teacher:</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-300">{hw.teacherName}</span>
                      </div>
                      <div className="flex justify-between items-center text-slate-500">
                        <span>Deadline:</span>
                        <span className={cn('font-mono text-[11px]', hw.isOverdue && !hw.submission ? 'text-rose-600 font-bold' : 'text-slate-600 dark:text-slate-400')}>
                          {new Date(hw.dueDate).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                      {hw.submission ? 'View Feedback' : 'Submit Homework'} <ArrowRight className="h-3 w-3" />
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono">Max: {hw.totalMarks || 10} Marks</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={filteredTableHomeworks}
          columns={columns}
          searchPlaceholder="Search homework by title, subject, or teacher..."
          searchKeys={['title', 'subject', 'teacherName', 'description']}
          exportFilename="student_homework_tasks"
          pageSize={10}
        />
      )}
    </div>
  );
}
