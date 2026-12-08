import React, { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Class, User } from '../../types';
import { getAllClasses, getAllUsers, createClass, updateClass, deleteClass } from '../../lib/api';
import {
  Users, BookOpen, Plus, LayoutGrid, Table as TableIcon,
  GraduationCap, ArrowRight, Trash2, AlertTriangle, Edit2,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useEventListener, EVENTS } from '../../lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';

interface ClassRow {
  id: string;
  name: string;
  section: string;
  studentCount: number;
  maxStudents: number;
  defaultMonthlyFee?: number;
  occupancyRate: number;
  rawClass: Class;
}

export function PrincipalClasses() {
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [formData, setFormData] = useState<{ name: string; section: string }>({
    name: '',
    section: '',
  });
  const [maxStudentsInput, setMaxStudentsInput] = useState('40');
  const [defaultFeeInput, setDefaultFeeInput] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; studentCount: number } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Queries
  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes'],
    queryFn: getAllClasses,
  });

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: getAllUsers,
  });

  const isLoading = classesLoading || usersLoading;

  // Real-time Event Listener
  useEventListener(EVENTS.CLASS_CHANGE, () => {
    queryClient.invalidateQueries({ queryKey: ['classes'] });
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: (payload: Omit<Class, 'id'>) => createClass(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      toast.success('Class successfully added to school registry.');
      setIsModalOpen(false);
      setEditingClass(null);
      setFormData({ name: '', section: '' });
      setMaxStudentsInput('40');
      setDefaultFeeInput('');
    },
    onError: () => toast.error('Failed to create class entry.'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<Class> }) => updateClass(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      toast.success('Classroom details updated successfully.');
      setIsModalOpen(false);
      setEditingClass(null);
    },
    onError: () => toast.error('Failed to update class entry.'),
  });

  const openCreateClassModal = () => {
    setEditingClass(null);
    setFormData({ name: '', section: '' });
    setMaxStudentsInput('40');
    setDefaultFeeInput('');
    setIsModalOpen(true);
  };

  const openEditClassModal = (cls: Class) => {
    setEditingClass(cls);
    setFormData({ name: cls.name || '', section: cls.section || '' });
    setMaxStudentsInput(String(cls.maxStudents || 40));
    setDefaultFeeInput(
      cls.defaultMonthlyFee !== undefined && cls.defaultMonthlyFee !== null
        ? String(cls.defaultMonthlyFee)
        : ''
    );
    setIsModalOpen(true);
  };

  const handleSaveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedMax = parseInt(maxStudentsInput, 10);
    if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 200) {
      toast.error('Maximum student capacity must be between 1 and 200.');
      return;
    }
    const parsedFee = defaultFeeInput.trim() === '' ? undefined : Number(defaultFeeInput);
    if (parsedFee !== undefined && (!Number.isFinite(parsedFee) || parsedFee < 0)) {
      toast.error('Default monthly fee must be a valid non-negative amount.');
      return;
    }

    if (editingClass) {
      updateMutation.mutate({
        id: editingClass.id,
        payload: {
          name: formData.name.trim(),
          section: formData.section.trim(),
          maxStudents: parsedMax,
          ...(parsedFee !== undefined ? { defaultMonthlyFee: parsedFee } : {}),
        },
      });
    } else {
      createMutation.mutate({
        name: formData.name.trim(),
        section: formData.section.trim(),
        maxStudents: parsedMax,
        ...(parsedFee !== undefined ? { defaultMonthlyFee: parsedFee } : {}),
        studentIds: [],
        createdAt: new Date().toISOString(),
      });
    }
  };

  const handleConfirmDeleteClass = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteClass(deleteTarget.id);
      toast.success('Class removed successfully.');
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      setDeleteTarget(null);
    } catch {
      toast.error('Failed to delete class.');
    } finally {
      setIsDeleting(false);
    }
  };

  const students = useMemo(
    () => users.filter((u) => u.role === 'student' && !u.isArchived),
    [users]
  );

  // Flattened Data for Table
  const tableData: ClassRow[] = useMemo(() => {
    return classes.map((cls) => {
      const studentCount = students.filter((s) => s.classId === cls.id).length;
      const max = cls.maxStudents || 40;
      const occupancyRate = Math.min(100, Math.round((studentCount / max) * 100));
      return {
        id: cls.id,
        name: cls.name,
        section: cls.section,
        studentCount,
        maxStudents: max,
        defaultMonthlyFee: cls.defaultMonthlyFee,
        occupancyRate,
        rawClass: cls,
      };
    });
  }, [classes, students]);

  const totalSeats = useMemo(() => classes.reduce((sum, c) => sum + (c.maxStudents || 40), 0), [classes]);
  const totalEnrolled = students.length;

  const columns: Column<ClassRow>[] = [
    {
      header: 'Classroom Name',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
            {row.name.charAt(0)}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">Grade {row.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Section {row.section}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Enrolled Students',
      accessorKey: 'studentCount',
      sortable: true,
      cell: (row) => (
        <span className="font-bold text-xs text-slate-900 dark:text-white whitespace-nowrap">
          {row.studentCount} Students
        </span>
      ),
    },
    {
      header: 'Capacity & Occupancy',
      accessorKey: 'occupancyRate',
      sortable: true,
      cell: (row) => (
        <div className="space-y-1 w-full max-w-[130px] sm:max-w-[176px] md:w-44 ml-auto md:ml-0">
          <div className="flex justify-between gap-2 text-xs font-medium">
            <span className="text-slate-500 truncate">{row.studentCount} / {row.maxStudents} seats</span>
            <span className="font-bold text-slate-700 dark:text-slate-300 shrink-0">{row.occupancyRate}%</span>
          </div>
          <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
            <div
              className={cn(
                'h-full rounded-full transition-all',
                row.occupancyRate >= 90
                  ? 'bg-rose-500'
                  : row.occupancyRate >= 75
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
              )}
              style={{ width: `${row.occupancyRate}%` }}
            />
          </div>
        </div>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1">
          <Button asChild size="sm" variant="ghost" className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 whitespace-nowrap">
            <Link to={`/principal/students?classId=${row.id}`}>
              Students <ArrowRight className="h-3.5 w-3.5 ml-1" />
            </Link>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openEditClassModal(row.rawClass)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Class"
            aria-label={`Edit Grade ${row.name}`}
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget({ id: row.id, name: `Grade ${row.name} (${row.section})`, studentCount: row.studentCount })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Class"
            aria-label={`Delete Grade ${row.name}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-48 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Academic Class Roster &amp; Capacity
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Manage classroom sections, student capacities, and class enrollment rosters.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {/* View Mode Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={cn(
                'min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-lg transition-all',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={cn(
                'min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-lg transition-all',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" />
            </button>
          </div>

          <Button
            onClick={openCreateClassModal}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial"
          >
            <Plus className="h-4 w-4 shrink-0" /> Add Classroom
          </Button>
        </div>
      </div>

      {/* Capacity Overview Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Total Classrooms</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{classes.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Active sections</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Enrolled Students</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{totalEnrolled}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Assigned to classes</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Total Capacity</p>
          <h3 className="text-xl sm:text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{totalSeats}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Max student capacity</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Occupancy Rate</p>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {totalSeats > 0 ? Math.round((totalEnrolled / totalSeats) * 100) : 0}%
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Overall utilization</p>
        </div>
      </div>

      {/* Grid View */}
      {viewMode === 'grid' && (
        classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <EmptyState
              topic="classes"
              icon={BookOpen}
              title="No Classrooms Registered"
              description="Add your first classroom grade and section to organize students and capacity."
              action={
                <Button
                  onClick={openCreateClassModal}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" /> Add Classroom
                </Button>
              }
            />
          </div>
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5">
          {classes.map((cls) => {
            const studentCount = students.filter((s) => s.classId === cls.id).length;
            const max = cls.maxStudents || 40;
            const occupancyRate = Math.min(100, Math.round((studentCount / max) * 100));

            return (
              <div
                key={cls.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm hover:border-emerald-500/40 transition-all flex flex-col justify-between min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex justify-between items-start gap-2 mb-4 min-w-0">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                        Class {cls.name}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-medium truncate">Section {cls.section}</p>
                    </div>
                    <div className="h-9 w-9 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                      {cls.name.charAt(0)}
                    </div>
                  </div>

                  <div className="space-y-3 my-4">
                    <div className="flex justify-between items-center gap-2 text-xs">
                      <span className="text-slate-500 dark:text-slate-400 font-medium truncate">Enrollment</span>
                      <span className="font-bold text-slate-900 dark:text-white shrink-0">
                        {studentCount} / {max} students
                      </span>
                    </div>

                    <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-500',
                          occupancyRate >= 90
                            ? 'bg-rose-500'
                            : occupancyRate >= 75
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                        )}
                        style={{ width: `${occupancyRate}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1.5">
                  <Button
                    asChild
                    variant="outline"
                    className="flex-1 min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 hover:text-emerald-600 justify-center whitespace-normal text-center leading-tight"
                  >
                    <Link to={`/principal/students?classId=${cls.id}`}>
                      View Roster <ArrowRight className="h-3.5 w-3.5 ml-1 shrink-0" />
                    </Link>
                  </Button>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => openEditClassModal(cls)}
                    className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                    title="Edit Class"
                    aria-label={`Edit Class ${cls.name}`}
                  >
                    <Edit2 className="h-4 w-4" />
                  </Button>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeleteTarget({ id: cls.id, name: `Class ${cls.name} (${cls.section})`, studentCount })}
                    className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                    title="Delete Class"
                    aria-label={`Delete Class ${cls.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        )
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder="Search classrooms by grade or section..."
          searchKeys={['name', 'section']}
          exportFilename="principal_classes_roster"
          pageSize={10}
          mobileCardRender={(row) => (
            <div className="space-y-3 min-w-0">
              <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="h-9 w-9 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                    {row.name.charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-white text-sm truncate">Grade {row.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">Section {row.section}</div>
                  </div>
                </div>
                <span className="font-bold text-xs text-slate-900 dark:text-white whitespace-nowrap shrink-0">
                  {row.studentCount} Students
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between gap-2 text-xs font-medium">
                  <span className="text-slate-500 dark:text-slate-400">
                    {row.studentCount} / {row.maxStudents} seats
                  </span>
                  <span className="font-bold text-slate-700 dark:text-slate-300 shrink-0">{row.occupancyRate}%</span>
                </div>
                <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      row.occupancyRate >= 90
                        ? 'bg-rose-500'
                        : row.occupancyRate >= 75
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                    )}
                    style={{ width: `${row.occupancyRate}%` }}
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="flex-1 min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold text-emerald-600 dark:text-emerald-400 border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center"
                >
                  <Link to={`/principal/students?classId=${row.id}`}>
                    View Students <ArrowRight className="h-3.5 w-3.5 ml-1 shrink-0" />
                  </Link>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => openEditClassModal(row.rawClass)}
                  className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                  title="Edit Class"
                >
                  <Edit2 className="h-4 w-4" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDeleteTarget({ id: row.id, name: `Grade ${row.name} (${row.section})`, studentCount: row.studentCount })}
                  className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                  title="Delete Class"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        />
      )}

      {/* Add / Edit Classroom Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingClass ? 'Edit Classroom' : 'Add New Classroom'}
        subtitle={editingClass ? 'Update grade, section, capacity, and default monthly tuition.' : 'Create a new class grade and section in the school registry.'}
        maxWidth="md"
      >
        <form onSubmit={handleSaveClass} className="space-y-4">
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Class Grade / Name (e.g. Nursery, 1, 5, 10) *
            </label>
            <input
              required
              type="text"
              placeholder="e.g. 5"
              value={formData.name || ''}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Section Name (e.g. Rose, Blue, A, B) *
            </label>
            <input
              required
              type="text"
              placeholder="e.g. Blue"
              value={formData.section || ''}
              onChange={(e) => setFormData({ ...formData, section: e.target.value })}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Maximum Student Capacity *
              </label>
              <input
                required
                type="number"
                min="1"
                max="200"
                value={maxStudentsInput}
                onChange={(e) => setMaxStudentsInput(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Default Monthly Fee (Rs., Optional)
              </label>
              <input
                type="number"
                min="0"
                placeholder="e.g. 3500"
                value={defaultFeeInput}
                onChange={(e) => setDefaultFeeInput(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="pt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={createMutation.isPending || updateMutation.isPending}
              onClick={() => setIsModalOpen(false)}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={createMutation.isPending || updateMutation.isPending}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {createMutation.isPending || updateMutation.isPending
                ? 'Saving...'
                : editingClass
                ? 'Update Classroom'
                : 'Create Classroom'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Classroom Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete Classroom"
        subtitle="Confirm permanent removal of this classroom section."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
            <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1.5 text-xs text-rose-800 dark:text-rose-200 leading-relaxed">
              <p>
                Are you sure you want to delete <strong className="font-bold">{deleteTarget?.name}</strong>? This action cannot be undone.
              </p>
              {deleteTarget && deleteTarget.studentCount > 0 && (
                <p className="font-bold text-rose-700 dark:text-rose-300">
                  Warning: {deleteTarget.studentCount} enrolled student{deleteTarget.studentCount === 1 ? '' : 's'} are currently assigned to this classroom and will need reassignment.
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setDeleteTarget(null)}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isDeleting}
              onClick={handleConfirmDeleteClass}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {isDeleting ? 'Deleting...' : 'Delete Classroom'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
