import React, { useCallback, useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Class, User } from '../../types';
import { getAllClasses, getAllUsers, getAllTeacherClasses, createClass, updateClass, deleteClass, getAllAttendance, getAllExamResults, getAllHomework } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  Users, BookOpen, Plus, LayoutGrid, Table as TableIcon,
  ArrowRight, Trash2, AlertTriangle, Edit2,
  Calendar, BookCheck,
} from 'lucide-react';
import { isActiveTeacherUser } from '@/lib/attendance/teacherAttendanceEngine';
import { Button } from '../../components/ui/button';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { useEventListener, EVENTS } from '../../lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';

const CLASS_NAMES = ['PG', 'Nursery', 'KG', 'Prep', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
const OTHER_CLASS_VALUE = '__OTHER__';
const MIN_CLASS_CAPACITY = 1;
const MAX_CLASS_CAPACITY = 200;

interface ClassRow {
  id: string;
  name: string;
  section: string;
  teacherNames: string;
  studentCount: number;
  maxStudents: number;
  defaultMonthlyFee?: number;
  occupancyRate: number;
  rawClass: Class;
}

export function PrincipalClasses() {
  const { user } = useAuth();
  const canManageClasses = user?.role === 'principal' || user?.role === 'admin' || user?.role === 'superadmin';
  const queryClient = useQueryClient();
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [sectionFilter, setSectionFilter] = useState('ALL');
  const [occupancyFilter, setOccupancyFilter] = useState<'ALL' | 'high' | 'mid' | 'low' | 'empty'>('ALL');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [formData, setFormData] = useState<{ name: string; section: string }>({
    name: '',
    section: '',
  });
  const [customClassName, setCustomClassName] = useState('');
  const [maxStudentsInput, setMaxStudentsInput] = useState('40');
  const [defaultFeeInput, setDefaultFeeInput] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; studentCount: number } | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<{
    attendanceCount: number;
    examCount: number;
    homeworkCount: number;
    loading: boolean;
  }>({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: false });
  const [confirmLinkedDelete, setConfirmLinkedDelete] = useState(false);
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

  const { data: teacherClasses = [] } = useQuery({
    queryKey: ['teacherClasses'],
    queryFn: getAllTeacherClasses,
  });

  const isLoading = classesLoading || usersLoading;

  // Real-time Event Listeners (stable callbacks prevent re-subscribe flicker)
  const handleClassSync = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['classes'] });
    queryClient.invalidateQueries({ queryKey: ['teacherClasses'] });
  }, [queryClient]);

  const handleUserSync = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  }, [queryClient]);

  useEventListener(EVENTS.CLASS_CHANGE, handleClassSync);
  useEventListener(EVENTS.USER_CHANGE, handleUserSync);

  // Mutations
  const createMutation = useMutation({
    mutationFn: (payload: Omit<Class, 'id'>) => createClass(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      toast.success('Class successfully added to school registry.');
      setIsModalOpen(false);
      setEditingClass(null);
      setFormData({ name: '', section: '' });
      setCustomClassName('');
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
      setCustomClassName('');
    },
    onError: () => toast.error('Failed to update class entry.'),
  });

  const openCreateClassModal = () => {
    setEditingClass(null);
    setFormData({ name: '', section: '' });
    setCustomClassName('');
    setMaxStudentsInput('40');
    setDefaultFeeInput('');
    setIsModalOpen(true);
  };

  const openEditClassModal = (cls: Class) => {
    const trimmedName = (cls.name || '').trim();
    const isStandardName = CLASS_NAMES.includes(trimmedName);
    setEditingClass(cls);
    setFormData({
      name: trimmedName ? (isStandardName ? trimmedName : OTHER_CLASS_VALUE) : '',
      section: cls.section || '',
    });
    setCustomClassName(trimmedName && !isStandardName ? trimmedName : '');
    setMaxStudentsInput(String(cls.maxStudents || 40));
    setDefaultFeeInput(
      cls.defaultMonthlyFee !== undefined && cls.defaultMonthlyFee !== null
        ? String(cls.defaultMonthlyFee)
        : ''
    );
    setIsModalOpen(true);
  };

  const resolvedModalClassName =
    formData.name === OTHER_CLASS_VALUE ? customClassName.trim() : formData.name.trim();

  const duplicateClassExists = useMemo(() => {
    const targetName = resolvedModalClassName.toLowerCase();
    const targetSection = formData.section.trim().toLowerCase();
    if (!targetName || !targetSection) return false;
    return classes.some(
      (c) =>
        c.id !== editingClass?.id &&
        (c.name || '').trim().toLowerCase() === targetName &&
        (c.section || '').trim().toLowerCase() === targetSection
    );
  }, [classes, editingClass?.id, resolvedModalClassName, formData.section]);

  const openDeleteClassModal = useCallback((target: { id: string; name: string; studentCount: number }) => {
    setConfirmLinkedDelete(false);
    setDeleteImpact({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: true });
    setDeleteTarget(target);
    void Promise.all([getAllAttendance(), getAllExamResults(), getAllHomework()])
      .then(([att, exams, hw]) => {
        setDeleteImpact({
          attendanceCount: att.filter((a) => a.classId === target.id).length,
          examCount: exams.filter((e) => e.classId === target.id).length,
          homeworkCount: hw.filter((h) => h.classId === target.id).length,
          loading: false,
        });
      })
      .catch(() => {
        setDeleteImpact({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: false });
      });
  }, []);

  const handleSaveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageClasses) {
      toast.error('Only Principal or Administrator accounts can manage classrooms.');
      return;
    }
    const resolvedClassName = resolvedModalClassName;
    const resolvedSection = formData.section.trim();
    if (!resolvedClassName) {
      toast.error('Please select or enter a valid class name.');
      return;
    }
    if (!resolvedSection) {
      toast.error('Please enter a valid section name.');
      return;
    }
    if (duplicateClassExists) {
      toast.error(`Class ${resolvedClassName} (${resolvedSection}) already exists in this campus.`);
      return;
    }
    const parsedMax = Number(maxStudentsInput);
    if (!Number.isInteger(parsedMax) || parsedMax < MIN_CLASS_CAPACITY || parsedMax > MAX_CLASS_CAPACITY) {
      toast.error(`Maximum student capacity must be a whole number between ${MIN_CLASS_CAPACITY} and ${MAX_CLASS_CAPACITY}.`);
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
          name: resolvedClassName,
          section: resolvedSection,
          maxStudents: parsedMax,
          ...(parsedFee !== undefined ? { defaultMonthlyFee: parsedFee } : {}),
        },
      });
    } else {
      createMutation.mutate({
        name: resolvedClassName,
        section: resolvedSection,
        maxStudents: parsedMax,
        ...(parsedFee !== undefined ? { defaultMonthlyFee: parsedFee } : {}),
        studentIds: [],
        createdAt: new Date().toISOString(),
      });
    }
  };

  const students = useMemo(
    () =>
      users.filter(
        (u) =>
          u.role === 'student' &&
          !u.isArchived &&
          u.status !== 'inactive' &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      ),
    [users]
  );

  const handleConfirmDeleteClass = async () => {
    if (!deleteTarget) return;
    if (!canManageClasses) {
      toast.error('Only Principal or Administrator accounts can delete classrooms.');
      return;
    }
    const activeEnrolledCount = students.filter((s) => s.classId === deleteTarget.id).length;
    const archivedEnrolledCount = users.filter((u) => u.role === 'student' && u.isArchived && u.classId === deleteTarget.id).length;
    if (activeEnrolledCount > 0 || deleteTarget.studentCount > 0) {
      const count = activeEnrolledCount || deleteTarget.studentCount;
      toast.error(
        `Cannot delete ${deleteTarget.name}: ${count} active student${count === 1 ? '' : 's'} are still enrolled. Reassign or archive them first.`
      );
      return;
    }
    if (archivedEnrolledCount > 0) {
      toast.error(
        `Cannot delete ${deleteTarget.name}: ${archivedEnrolledCount} archived student record${archivedEnrolledCount === 1 ? '' : 's'} are linked for historical integrity.`
      );
      return;
    }
    const hasLinkedHistory =
      deleteImpact.attendanceCount > 0 ||
      deleteImpact.examCount > 0 ||
      deleteImpact.homeworkCount > 0;
    if (hasLinkedHistory && !confirmLinkedDelete) {
      toast.error('Please acknowledge the linked academic records warning before deleting.');
      return;
    }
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

  const availableSections = useMemo(() => {
    const set = new Set<string>();
    classes.forEach((c) => {
      if (c.section?.trim()) set.add(c.section.trim());
    });
    return Array.from(set).sort();
  }, [classes]);

  const teacherNamesByClassId = useMemo(() => {
    const userById = new Map(users.map((u) => [u.id, u]));
    const namesMap = new Map<string, Set<string>>();
    const addName = (classId: string | undefined, name: string | undefined) => {
      if (!classId || !name) return;
      let set = namesMap.get(classId);
      if (!set) {
        set = new Set<string>();
        namesMap.set(classId, set);
      }
      set.add(name);
    };
    users.forEach((u) => {
      if (isActiveTeacherUser(u) && u.classId) {
        addName(u.classId, u.name);
      }
    });
    teacherClasses.forEach((tc) => {
      const tId = typeof tc.teacherId === 'object' && tc.teacherId !== null
        ? String((tc.teacherId as Record<string, unknown>).id ?? '')
        : String(tc.teacherId || '');
      const cId = typeof tc.classId === 'object' && tc.classId !== null
        ? String((tc.classId as Record<string, unknown>).id ?? '')
        : String(tc.classId || '');
      const teacher = userById.get(tId);
      if (teacher && isActiveTeacherUser(teacher)) {
        addName(cId, teacher.name);
      }
    });
    const out = new Map<string, string>();
    namesMap.forEach((set, cId) => out.set(cId, Array.from(set).join(', ')));
    return out;
  }, [users, teacherClasses]);

  // Flattened Data with live occupancy, filtered by Search, Section & Occupancy for both Grid and Table
  const tableData: ClassRow[] = useMemo(() => {
    const mapped = classes
      .map((cls) => {
        const studentCount = students.filter((s) => s.classId === cls.id).length;
        const max = cls.maxStudents || 40;
        const occupancyRate = Math.min(100, Math.round((studentCount / max) * 100));
        return {
          id: cls.id,
          name: cls.name,
          section: cls.section,
          teacherNames: teacherNamesByClassId.get(cls.id) || '',
          studentCount,
          maxStudents: max,
          defaultMonthlyFee: cls.defaultMonthlyFee,
          occupancyRate,
          rawClass: cls,
        };
      })
      .filter((row) => {
        if (sectionFilter !== 'ALL' && (row.section || '').trim() !== sectionFilter) {
          return false;
        }
        if (occupancyFilter === 'high' && row.occupancyRate < 75) return false;
        if (occupancyFilter === 'mid' && (row.occupancyRate < 40 || row.occupancyRate >= 75)) return false;
        if (occupancyFilter === 'low' && (row.studentCount === 0 || row.occupancyRate >= 40)) return false;
        if (occupancyFilter === 'empty' && row.studentCount > 0) return false;
        return true;
      });

    if (!searchQuery.trim()) return mapped;

    return smartSearchFilter(mapped, searchQuery, (row) => [
      { value: row.name, weight: 1.4 },
      { value: row.section, weight: 1.2 },
      { value: `${row.name} ${row.section}`, weight: 1.5 },
      { value: `Class ${row.name} ${row.section}`, weight: 1.3 },
      { value: `Grade ${row.name} ${row.section}`, weight: 1.3 },
      { value: `Class ${row.name} (${row.section})`, weight: 1.3 },
      { value: `Grade ${row.name} (${row.section})`, weight: 1.3 },
      { value: `Section ${row.section}`, weight: 1.1 },
      { value: row.teacherNames, weight: 1.15 },
    ]);
  }, [classes, students, teacherNamesByClassId, searchQuery, sectionFilter, occupancyFilter]);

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
            onClick={() => openDeleteClassModal({ id: row.id, name: `Grade ${row.name} (${row.section})`, studentCount: row.studentCount })}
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
            Classes
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Manage sections, capacity, and student rosters.
          </p>
        </div>

        <Button
          onClick={openCreateClassModal}
          className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 w-full sm:w-auto shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" /> Add Classroom
        </Button>
      </div>

      {/* Capacity Overview Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Total Classes</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{classes.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Enrolled</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">{totalEnrolled}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Total Seats</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-1">{totalSeats}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Occupancy</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
            {totalSeats > 0 ? Math.round((totalEnrolled / totalSeats) * 100) : 0}%
          </h3>
        </div>
      </div>

      {/* Search & Filter Controls ABOVE the Grid | Table Switcher */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="sm:col-span-2 min-w-0">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search classrooms by grade, section, or teacher (e.g. 1st A, Class 5)..."
              ariaLabel="Search classrooms"
              enableShortcut
              showResultCount
              resultCount={tableData.length}
              totalCount={classes.length}
              accentColor="emerald"
            />
          </div>

          <select
            aria-label="Filter by Section"
            value={sectionFilter}
            onChange={(e) => setSectionFilter(e.target.value)}
            className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Sections</option>
            {availableSections.map((sec) => (
              <option key={sec} value={sec}>
                Section {sec}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Occupancy"
            value={occupancyFilter}
            onChange={(e) =>
              setOccupancyFilter(e.target.value as 'ALL' | 'high' | 'mid' | 'low' | 'empty')
            }
            className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Occupancy Levels</option>
            <option value="high">High (&ge; 75% full)</option>
            <option value="mid">Moderate (40–74%)</option>
            <option value="low">Low (&lt; 40%)</option>
            <option value="empty">Empty (0 students)</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-semibold tabular-nums">
              Showing {tableData.length} of {classes.length} classroom(s)
            </span>
            {(searchQuery || sectionFilter !== 'ALL' || occupancyFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSectionFilter('ALL');
                  setOccupancyFilter('ALL');
                }}
                className="text-emerald-600 dark:text-emerald-400 font-bold hover:underline"
              >
                Reset filters
              </button>
            )}
          </div>

          {/* Grid | Table View Switcher */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={cn(
                'min-h-[44px] px-3 h-11 flex items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-all',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" /> Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={cn(
                'min-h-[44px] px-3 h-11 flex items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-all',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" /> Table
            </button>
          </div>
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
        ) : tableData.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <EmptyState
              topic="classes"
              icon={BookOpen}
              title="No Matching Classrooms"
              description="No classroom sections match your current search or filters."
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSearchQuery('');
                    setSectionFilter('ALL');
                    setOccupancyFilter('ALL');
                  }}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Filters
                </Button>
              }
            />
          </div>
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5">
          {tableData.map((row) => {
            const cls = row.rawClass;
            const { studentCount, maxStudents: max, occupancyRate } = row;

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
                      <span className="font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                        {studentCount} / {max} students ({occupancyRate}%)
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

                  {/* Contextual Quick Links: Attendance, Students, Diaries, Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2">
                    <Link
                      to={`/principal/attendance?classId=${encodeURIComponent(cls.id)}`}
                      className="min-h-[44px] sm:min-h-[38px] px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/80 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-emerald-700 dark:hover:text-emerald-300 flex items-center justify-center gap-1 transition-colors"
                      title="Open Class Attendance"
                    >
                      <Calendar className="h-3 w-3 shrink-0" />
                      <span className="truncate">Attend</span>
                    </Link>
                    <Link
                      to={`/principal/students?classId=${encodeURIComponent(cls.id)}`}
                      className="min-h-[44px] sm:min-h-[38px] px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-blue-50 dark:hover:bg-blue-950/30 border border-slate-200/80 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-700 dark:hover:text-blue-300 flex items-center justify-center gap-1 transition-colors"
                      title="Open Class Students"
                    >
                      <Users className="h-3 w-3 shrink-0" />
                      <span className="truncate">Students</span>
                    </Link>
                    <Link
                      to={`/principal/diaries?classId=${encodeURIComponent(cls.id)}`}
                      className="min-h-[44px] sm:min-h-[38px] px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 border border-slate-200/80 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 flex items-center justify-center gap-1 transition-colors"
                      title="Open Class Diaries"
                    >
                      <BookCheck className="h-3 w-3 shrink-0" />
                      <span className="truncate">Diaries</span>
                    </Link>
                    <Link
                      to={`/principal/student-cards?classId=${encodeURIComponent(cls.id)}`}
                      className="min-h-[44px] sm:min-h-[38px] px-2 py-1.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 border border-emerald-200/80 dark:border-emerald-800 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1 transition-colors"
                      title="Open Class Student ID Cards"
                    >
                      <span className="truncate">ID Cards</span>
                    </Link>
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1.5">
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
                    onClick={() => openDeleteClassModal({ id: cls.id, name: `Class ${cls.name} (${cls.section})`, studentCount })}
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
          searchPlaceholder="Search classrooms by grade, section, or teacher..."
          searchKeys={['name', 'section', 'teacherNames']}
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
                  onClick={() => openDeleteClassModal({ id: row.id, name: `Grade ${row.name} (${row.section})`, studentCount: row.studentCount })}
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
              Class Name *
            </label>
            <select
              required
              value={formData.name || ''}
              onChange={(e) => {
                const value = e.target.value;
                setFormData({ ...formData, name: value });
                if (value !== OTHER_CLASS_VALUE) {
                  setCustomClassName('');
                }
              }}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            >
              <option value="" disabled>
                Select class name...
              </option>
              {CLASS_NAMES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
              <option value={OTHER_CLASS_VALUE}>Other (Enter Custom Class Name...)</option>
            </select>
            {formData.name === OTHER_CLASS_VALUE && (
              <input
                required
                type="text"
                placeholder="Enter custom class name (e.g. 9th, 10th, O-Level, Hifz)"
                value={customClassName}
                onChange={(e) => setCustomClassName(e.target.value)}
                className="mt-2 w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            )}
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

          {duplicateClassExists && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                A classroom for <strong>{resolvedModalClassName} ({formData.section.trim()})</strong> already exists. Choose a different section to avoid duplicate rosters.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Maximum Student Capacity *
              </label>
              <input
                required
                type="number"
                min={MIN_CLASS_CAPACITY}
                max={MAX_CLASS_CAPACITY}
                value={maxStudentsInput}
                onChange={(e) => setMaxStudentsInput(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Valid range: {MIN_CLASS_CAPACITY}–{MAX_CLASS_CAPACITY} students per classroom.
              </p>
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
              disabled={createMutation.isPending || updateMutation.isPending || duplicateClassExists}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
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
                <div className="space-y-1.5">
                  <p className="font-bold text-rose-700 dark:text-rose-300">
                    Deletion blocked: {deleteTarget.studentCount} active student{deleteTarget.studentCount === 1 ? '' : 's'} are currently assigned to this classroom. Reassign or archive all students before deleting to prevent orphaned rosters.
                  </p>
                  <Link
                    to={`/principal/students?classId=${encodeURIComponent(deleteTarget.id)}`}
                    onClick={() => setDeleteTarget(null)}
                    className="inline-flex items-center gap-1 font-bold text-indigo-700 dark:text-indigo-300 hover:underline"
                  >
                    Manage Class Students <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              )}
            </div>
          </div>
          {deleteTarget && deleteTarget.studentCount === 0 && (
            deleteImpact.loading ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
                Checking linked attendance, exam, and homework records...
              </p>
            ) : (deleteImpact.attendanceCount > 0 || deleteImpact.examCount > 0 || deleteImpact.homeworkCount > 0) && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 space-y-2 text-xs text-amber-900 dark:text-amber-200">
                <p className="font-bold">Linked Historical Records Detected:</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>{deleteImpact.attendanceCount} attendance register(s)</li>
                  <li>{deleteImpact.examCount} exam result record(s)</li>
                  <li>{deleteImpact.homeworkCount} homework assignment(s)</li>
                </ul>
                <label className="flex items-start gap-2 pt-1.5 border-t border-amber-200 dark:border-amber-800 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={confirmLinkedDelete}
                    onChange={(e) => setConfirmLinkedDelete(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500 shrink-0"
                  />
                  <span>I understand these linked records will lose their active class reference.</span>
                </label>
              </div>
            )
          )}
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
              disabled={
                isDeleting ||
                !canManageClasses ||
                deleteImpact.loading ||
                (deleteTarget?.studentCount ?? 0) > 0 ||
                ((deleteImpact.attendanceCount > 0 || deleteImpact.examCount > 0 || deleteImpact.homeworkCount > 0) &&
                  !confirmLinkedDelete)
              }
              onClick={handleConfirmDeleteClass}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {isDeleting ? 'Deleting...' : 'Delete Classroom'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
