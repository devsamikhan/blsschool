import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Homework, Class, Submission, User } from '../../types';
import { 
  getHomeworkByTeacher, getAllClasses, getAllSubmissions, 
  deleteHomework, getAllUsers 
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { 
  Plus, Trash2, Calendar, BookOpen, 
  Users, FileText, LayoutGrid, Table as TableIcon, 
  ArrowRight, CheckCircle2, Clock, AlertCircle 
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';

interface HomeworkTableRow extends Homework {
  className: string;
  submissionCount: number;
  totalStudents: number;
  isOverdue: boolean;
}

export function TeacherHomeworkList() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [homeworks, setHomeworks] = useState<Homework[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [searchQuery, setSearchQuery] = useState('');

  const fetchData = useCallback(async () => {
    if (!user) return;
    setIsLoading(true);
    try {
      const [h, c, s, u] = await Promise.all([
        getHomeworkByTeacher(user.id),
        getAllClasses(),
        getAllSubmissions(),
        getAllUsers(),
      ]);
      setHomeworks(h);
      setClasses(c);
      setSubmissions(s);
      setUsers(u);
    } catch {
      toast.error('Failed to load homework assignments.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.HOMEWORK_CHANGE, fetchData);
  useEventListener(EVENTS.SUBMISSION_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData);

  const handleDelete = async (e: React.MouseEvent, id: string, title: string) => {
    e.stopPropagation();
    if (!confirm(`Are you sure you want to delete homework "${title}"? This cannot be undone.`)) return;
    try {
      await deleteHomework(id);
      toast.success('Homework task deleted.');
      fetchData();
    } catch {
      toast.error('Failed to delete homework.');
    }
  };

  // Metrics
  const activeHomeworks = useMemo(() => homeworks.filter((h) => h.status === 'active'), [homeworks]);
  const totalSubmissionsCount = useMemo(
    () => submissions.filter((s) => homeworks.some((h) => h.id === s.homeworkId)).length,
    [submissions, homeworks]
  );
  const totalEnrolled = useMemo(() => {
    const classIds = new Set(homeworks.map((h) => h.classId));
    return users.filter(
      (u) => u.role === 'student' && u.status === 'active' && classIds.has(u.classId || '')
    ).length;
  }, [users, homeworks]);

  // Table Data Mapping
  const tableData: HomeworkTableRow[] = useMemo(() => {
    return homeworks
      .map((hw) => {
        const cls = classes.find((c) => c.id === hw.classId);
        const hwSubs = submissions.filter((s) => s.homeworkId === hw.id);
        const enrolled = users.filter(
          (u) => u.role === 'student' && u.status === 'active' && u.classId === hw.classId
        ).length;
        const isOverdue = new Date(hw.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);

        return {
          ...hw,
          className: cls
            ? `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`
            : 'Unassigned',
          submissionCount: hwSubs.length,
          totalStudents: enrolled,
          isOverdue,
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [homeworks, classes, submissions, users]);

  const filteredTableData: HomeworkTableRow[] = useMemo(() => {
    if (!searchQuery.trim()) return tableData;
    return smartSearchFilter(tableData, searchQuery, (hw) => [
      { value: hw.title, weight: 1.4 },
      { value: hw.subject, weight: 1.3 },
      { value: hw.className, weight: 1.15 },
      { value: hw.description, weight: 0.9 },
    ]);
  }, [tableData, searchQuery]);

  const renderApprovalBadge = (hw: Homework) => {
    if (hw.approvalStatus === 'rejected') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
          <AlertCircle className="h-3 w-3" /> Rejected
        </span>
      );
    }
    if (hw.approvalStatus === 'approved' || hw.publishedToParents) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
          <CheckCircle2 className="h-3 w-3" /> Approved &amp; Published
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
        <Clock className="h-3 w-3" /> Pending Principal
      </span>
    );
  };

  const classOptions = useMemo(() => {
    const uniqueClassIds = Array.from(new Set(homeworks.map((h) => h.classId)));
    return classes
      .filter((c) => uniqueClassIds.includes(c.id))
      .map((c) => ({
        label: `Grade ${c.name}${c.section ? ` (${c.section})` : ''}`,
        value: c.id,
      }));
  }, [classes, homeworks]);

  const columns: Column<HomeworkTableRow>[] = [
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
      header: 'Deadline',
      accessorKey: 'dueDate',
      sortable: true,
      cell: (row) => (
        <div className={cn('text-xs font-medium', row.isOverdue ? 'text-rose-600' : 'text-slate-600 dark:text-slate-300')}>
          <div className="flex items-center gap-1 font-mono">
            <Calendar className="h-3 w-3" /> {new Date(row.dueDate).toLocaleDateString()}
          </div>
          {row.isOverdue && <span className="text-[10px] uppercase font-bold text-rose-600">Expired</span>}
        </div>
      ),
    },
    {
      header: 'Submissions',
      accessorKey: 'submissionCount',
      sortable: true,
      cell: (row) => {
        const pct =
          row.totalStudents > 0
            ? Math.min(100, Math.round((row.submissionCount / row.totalStudents) * 100))
            : 0;
        return (
          <div>
            <div className="text-xs font-bold text-slate-900 dark:text-white font-mono">
              {row.submissionCount} / {row.totalStudents} ({pct}%)
            </div>
            <div className="w-24 bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 mt-1 overflow-hidden">
              <div className="bg-emerald-600 h-1.5 rounded-full" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      },
    },
    {
      header: 'Approval Status',
      accessorKey: 'approvalStatus',
      sortable: true,
      cell: (row) => renderApprovalBadge(row),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            onClick={() => navigate(`/teacher/homework/${row.id}`)}
            className="min-h-[44px] px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs"
          >
            Review & Grade
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={(e) => handleDelete(e, row.id, row.title)}
            className="min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Homework"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-24 lg:pb-8">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 lg:pb-8">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <ModuleSpotSvg topic="homework" className="hidden sm:block shrink-0" />
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
              Academic Homework Tasks Roster
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Manage assigned lessons, monitor student submission rates, and grade student answers.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {/* View Mode Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={cn(
                'min-h-[44px] min-w-[44px] p-2 rounded-lg transition-all flex items-center justify-center',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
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
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" />
            </button>
          </div>

          <Button
            asChild
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2"
          >
            <Link to="/teacher/homework/create">
              <Plus className="h-4 w-4 shrink-0" /> Assign New Homework
            </Link>
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Total Tasks</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{homeworks.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Published lessons</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Active Lessons</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {activeHomeworks.length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Currently open</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Total Turn-ins</p>
          <h3 className="text-xl sm:text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">
            {totalSubmissionsCount}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Student submissions</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Class Coverage</p>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {classOptions.length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active classrooms</p>
        </div>
      </div>

      {/* Shared Search Bar above Grid & Table views */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm">
        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search homework by title, subject, classroom, or description..."
          ariaLabel="Search homework tasks"
          enableShortcut
          showResultCount
          resultCount={filteredTableData.length}
          totalCount={tableData.length}
        />
      </div>

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {tableData.length === 0 ? (
            <EmptyState
              topic="homework"
              icon={FileText}
              title="No Homework Assigned Yet"
              description={'You haven\'t assigned any homework tasks yet. Click "Assign New Homework" to start.'}
              className="col-span-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800"
              action={
                <Button
                  asChild
                  className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center gap-2"
                >
                  <Link to="/teacher/homework/create">
                    <Plus className="h-4 w-4" /> Assign New Homework
                  </Link>
                </Button>
              }
            />
          ) : filteredTableData.length === 0 ? (
            <EmptyState
              topic="homework"
              icon={FileText}
              title="No Matching Homework Tasks"
              description={`No homework assignments match "${searchQuery.trim()}".`}
              className="col-span-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800"
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSearchQuery('')}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Search
                </Button>
              }
            />
          ) : (
            filteredTableData.map((hw) => {
              const pct =
                hw.totalStudents > 0
                  ? Math.min(100, Math.round((hw.submissionCount / hw.totalStudents) * 100))
                  : 0;

              return (
                <div
                  key={hw.id}
                  onClick={() => navigate(`/teacher/homework/${hw.id}`)}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm hover:border-indigo-500/40 transition-all flex flex-col justify-between cursor-pointer group min-w-0"
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                          {hw.subject}
                        </span>
                        {renderApprovalBadge(hw)}
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => handleDelete(e, hw.id, hw.title)}
                        className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0 -mr-2 -mt-2"
                        title="Delete Task"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 transition-colors line-clamp-1 break-words">
                      {hw.title}
                    </h3>
                    <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed break-words">
                      {hw.description}
                    </p>

                    <div className="mt-4 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-slate-500">
                        <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">{hw.className}</span>
                        <span className={cn('flex items-center gap-1 font-mono text-[11px] shrink-0', hw.isOverdue ? 'text-rose-600 font-bold' : 'text-slate-400')}>
                          <Calendar className="h-3 w-3" /> Due: {new Date(hw.dueDate).toLocaleDateString()}
                        </span>
                      </div>

                      <div className="space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <div className="flex justify-between items-center text-[11px]">
                          <span className="text-slate-400">Submissions Turn-in:</span>
                          <span className="font-bold text-slate-900 dark:text-white font-mono">
                            {hw.submissionCount} / {hw.totalStudents} ({pct}%)
                          </span>
                        </div>
                        <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
                          <div className="bg-indigo-600 h-1.5 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                      Review Submissions <ArrowRight className="h-3 w-3" />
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
          data={filteredTableData}
          columns={columns}
          searchPlaceholder="Search homework by title, subject, or description..."
          searchKeys={['title', 'subject', 'description', 'className']}
          exportFilename="teacher_homework_roster"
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
