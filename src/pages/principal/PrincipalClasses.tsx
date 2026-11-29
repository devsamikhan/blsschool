import React, { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Class, User } from '../../types';
import { getAllClasses, getAllUsers, createClass, deleteClass } from '../../lib/api';
import { 
  Users, BookOpen, Plus, LayoutGrid, Table as TableIcon, 
  GraduationCap, ArrowRight, Trash2, Edit2 
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useEventListener, EVENTS } from '../../lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';

interface ClassRow {
  id: string;
  name: string;
  section: string;
  studentCount: number;
  maxStudents: number;
  occupancyRate: number;
}

export function PrincipalClasses() {
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState<Partial<Class>>({
    name: '',
    section: '',
    maxStudents: 40,
  });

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
      setFormData({ name: '', section: '', maxStudents: 40 });
    },
    onError: () => toast.error('Failed to create class entry.'),
  });

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate({
      name: formData.name || '',
      section: formData.section || '',
      maxStudents: formData.maxStudents || 40,
      studentIds: [],
      createdAt: new Date().toISOString(),
    });
  };

  const handleDeleteClass = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to delete "${name}"?`)) return;
    try {
      await deleteClass(id);
      toast.success('Class removed successfully.');
      queryClient.invalidateQueries({ queryKey: ['classes'] });
    } catch {
      toast.error('Failed to delete class.');
    }
  };

  const students = useMemo(() => users.filter((u) => u.role === 'student'), [users]);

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
        occupancyRate,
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
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
            {row.name.charAt(0)}
          </div>
          <div>
            <div className="font-semibold text-slate-900 dark:text-white text-xs">Grade {row.name}</div>
            <div className="text-[11px] text-slate-400">Section {row.section}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Enrolled Students',
      accessorKey: 'studentCount',
      sortable: true,
      cell: (row) => (
        <span className="font-bold text-xs text-slate-900 dark:text-white">
          {row.studentCount} Students
        </span>
      ),
    },
    {
      header: 'Capacity & Occupancy',
      accessorKey: 'occupancyRate',
      sortable: true,
      cell: (row) => (
        <div className="space-y-1 w-44">
          <div className="flex justify-between text-xs font-medium">
            <span className="text-slate-500">{row.studentCount} / {row.maxStudents} seats</span>
            <span className="font-bold text-slate-700 dark:text-slate-300">{row.occupancyRate}%</span>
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
        <div className="flex items-center justify-end gap-1.5">
          <Button asChild size="sm" variant="ghost" className="h-8 px-2.5 rounded-lg text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30">
            <Link to={`/principal/students?classId=${row.id}`}>
              Students <ArrowRight className="h-3 w-3 ml-1" />
            </Link>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleDeleteClass(row.id, `${row.name} (${row.section})`)}
            className="h-8 w-8 p-0 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Class"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 pb-12">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Academic Class Roster & Capacity
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Manage classroom sections, student capacities, and class enrollment rosters.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* View Mode Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              onClick={() => setViewMode('grid')}
              className={cn(
                'p-1.5 rounded-lg transition-all',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={cn(
                'p-1.5 rounded-lg transition-all',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" />
            </button>
          </div>

          <Button
            onClick={() => setIsModalOpen(true)}
            className="h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center gap-2"
          >
            <Plus className="h-4 w-4" /> Add Classroom
          </Button>
        </div>
      </div>

      {/* Capacity Overview Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Classrooms</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{classes.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active sections</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Enrolled Students</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{totalEnrolled}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Assigned to classes</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Capacity</p>
          <h3 className="text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{totalSeats}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Max student capacity</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Occupancy Rate</p>
          <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {totalSeats > 0 ? Math.round((totalEnrolled / totalSeats) * 100) : 0}%
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Overall utilization</p>
        </div>
      </div>

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {classes.map((cls) => {
            const studentCount = students.filter((s) => s.classId === cls.id).length;
            const max = cls.maxStudents || 40;
            const occupancyRate = Math.min(100, Math.round((studentCount / max) * 100));

            return (
              <div
                key={cls.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm hover:border-emerald-500/40 transition-all flex flex-col justify-between"
              >
                <div>
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        Class {cls.name}
                      </h3>
                      <p className="text-xs text-slate-400 font-medium">Section {cls.section}</p>
                    </div>
                    <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                      {cls.name.charAt(0)}
                    </div>
                  </div>

                  <div className="space-y-3 my-4">
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-500 font-medium">Enrollment</span>
                      <span className="font-bold text-slate-900 dark:text-white">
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

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <Button
                    asChild
                    variant="outline"
                    className="flex-1 h-9 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 hover:text-emerald-600"
                  >
                    <Link to={`/principal/students?classId=${cls.id}`}>
                      View Roster <ArrowRight className="h-3.5 w-3.5 ml-1" />
                    </Link>
                  </Button>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleDeleteClass(cls.id, `Class ${cls.name} (${cls.section})`)}
                    className="h-9 w-9 p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    title="Delete Class"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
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
        />
      )}

      {/* Add Classroom Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title="Add New Classroom"
        subtitle="Create a new class grade and section in the school registry."
        maxWidth="md"
      >
        <form onSubmit={handleCreateClass} className="space-y-4">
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
              className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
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
              className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Maximum Student Capacity
            </label>
            <input
              type="number"
              min="1"
              max="100"
              value={formData.maxStudents || 40}
              onChange={(e) => setFormData({ ...formData, maxStudents: parseInt(e.target.value) || 40 })}
              className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="pt-4 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="h-10 px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="h-10 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm"
            >
              Create Classroom
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
