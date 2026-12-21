import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { User, TeacherClass, Class } from '../../types';
import { getAllUsers, getAllTeacherClasses, getAllClasses } from '../../lib/api';
import { createUserWithRelations, updateUserWithRelations } from '../../lib/DataManager';
import { archiveUserRecord } from '../../lib/users/userLifecycleEngine';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  Users, Mail, Phone, BookOpen, Plus, LayoutGrid,
  Table as TableIcon, Edit2, Trash2, CheckCircle2, AlertTriangle, KeyRound, Copy, Check,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter, buildUserSearchFields } from '@/lib/search/smartSearch';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import { validatePasswordStrength } from '@/lib/security/credentialCrypto';

const SUBJECT_LIST = [...BLS_OFFICIAL_SUBJECTS];

interface TeacherTableRow {
  id: string;
  name: string;
  schoolId: string;
  email: string;
  phone: string;
  whatsappPhone: string;
  qualification: string;
  subjects: string[];
  assignedCount: number;
  status: string;
  rawTeacher: User;
}

export function PrincipalTeachers() {
  const { user: authUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') || '';
  const [teachers, setTeachers] = useState<User[]>([]);
  const [assignments, setAssignments] = useState<TeacherClass[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [searchQuery, setSearchQuery] = useState(urlSearch);
  const [subjectFilter, setSubjectFilter] = useState('ALL');
  const [assignmentFilter, setAssignmentFilter] = useState<'ALL' | 'assigned' | 'unassigned'>('ALL');

  useEffect(() => {
    setSearchQuery(urlSearch);
  }, [urlSearch]);

  const handleSearchQueryChange = useCallback(
    (val: string) => {
      setSearchQuery(val);
      if (searchParams.has('search')) {
        const next = new URLSearchParams(searchParams);
        if (val.trim()) next.set('search', val);
        else next.delete('search');
        setSearchParams(next, { replace: true });
      }
    },
    [searchParams, setSearchParams]
  );

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTeacher, setEditingTeacher] = useState<User | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [formData, setFormData] = useState<{
    name: string;
    email: string;
    phone: string;
    whatsappPhone: string;
    address: string;
    subjects: string[];
    classId: string;
    password?: string;
    pin?: string;
  }>({
    name: '',
    email: '',
    phone: '',
    whatsappPhone: '',
    address: '',
    subjects: [],
    classId: '',
    password: '',
    pin: '',
  });
  const [teacherCreds, setTeacherCreds] = useState<{
    name: string;
    schoolId: string;
    password: string;
    pin?: string;
  } | null>(null);
  const [copiedTeacherCreds, setCopiedTeacherCreds] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      setIsLoading(true);
      const [u, a, c] = await Promise.all([
        getAllUsers(),
        getAllTeacherClasses(),
        getAllClasses(),
      ]);
      setTeachers(u.filter((user) => user.role === 'teacher' && !user.isArchived));
      setAssignments(a);
      setClasses(c);
    } catch (error) {
      toast.error('Failed to load faculty registry.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  const unwrapTeacherClassId = (val: unknown, key: 'teacherId' | 'classId'): string => {
    if (typeof val === 'object' && val !== null) {
      return String((val as Record<string, unknown>)[key] ?? (val as Record<string, unknown>).id ?? '');
    }
    return typeof val === 'string' ? val : '';
  };

  const openCreateModal = () => {
    setEditingTeacher(null);
    setFormData({
      name: '',
      email: '',
      phone: '',
      whatsappPhone: '',
      address: '',
      subjects: ['Mathematics'],
      classId: '',
      password: '',
      pin: '',
    });
    setIsModalOpen(true);
  };

  const openTeacherProfile = useCallback(
    (teacher: User) => {
      const next = new URLSearchParams(searchParams);
      next.set('profile', teacher.id);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const openEditModal = (teacher: User) => {
    setEditingTeacher(teacher);
    const existingAssignment = assignments.find(
      (a) => unwrapTeacherClassId(a.teacherId, 'teacherId') === teacher.id
    );
    const existingClassId =
      teacher.classId || (existingAssignment ? unwrapTeacherClassId(existingAssignment.classId, 'classId') : '');
    setFormData({
      name: teacher.name || '',
      email: teacher.email || '',
      phone: formatPkPhone(teacher.phone),
      whatsappPhone: formatPkPhone(teacher.whatsappPhone || ''),
      address: teacher.address || '',
      subjects: teacher.subjects || [],
      classId: existingClassId,
      password: '',
      pin: '',
    });
    setIsModalOpen(true);
  };

  const handleSaveTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedPhone = formatPkPhone(formData.phone);
    const normalizedWhatsapp = formatPkPhone(formData.whatsappPhone) || normalizedPhone;
    const customPassword = formData.password?.trim();
    const cleanPin = formData.pin?.trim() || undefined;

    if (customPassword) {
      const passCheck = validatePasswordStrength(customPassword, 'password');
      if (!passCheck.valid) {
        toast.error(passCheck.reason || 'Password must be at least 6 characters long.');
        return;
      }
    }
    if (cleanPin) {
      const pinCheck = validatePasswordStrength(cleanPin, 'pin');
      if (!pinCheck.valid) {
        toast.error(pinCheck.reason || 'PIN must be 4 to 6 strong numeric digits.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      if (editingTeacher) {
        const existingAssignment = assignments.find(
          (a) => unwrapTeacherClassId(a.teacherId, 'teacherId') === editingTeacher.id
        );
        const prevClassId =
          editingTeacher.classId ||
          (existingAssignment ? unwrapTeacherClassId(existingAssignment.classId, 'classId') : '');

        await updateUserWithRelations(editingTeacher.id, {
          name: formData.name,
          email: formData.email,
          phone: normalizedPhone,
          whatsappPhone: normalizedWhatsapp,
          address: formData.address,
          subjects: formData.subjects,
          newClassId: formData.classId,
          oldClassId: prevClassId,
          ...(customPassword ? { password: customPassword } : {}),
          ...(cleanPin !== undefined ? { pin: cleanPin } : {}),
        });
        toast.success('Teacher record updated successfully.');
      } else {
        const assignedPassword = customPassword || 'welcome123';
        const savedTeacher = await createUserWithRelations({
          name: formData.name,
          role: 'teacher',
          email: formData.email,
          phone: normalizedPhone,
          whatsappPhone: normalizedWhatsapp,
          address: formData.address,
          subjects: formData.subjects,
          classId: formData.classId || undefined,
          password: assignedPassword,
          pin: cleanPin,
        });
        toast.success('New faculty teacher registered successfully.');
        setCopiedTeacherCreds(false);
        setTeacherCreds({
          name: savedTeacher.name,
          schoolId: savedTeacher.schoolId,
          password: assignedPassword,
          pin: cleanPin,
        });
      }
      setIsModalOpen(false);
      fetchData();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Check connection';
      toast.error(`Operation Failed: ${msg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDeleteTeacher = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await archiveUserRecord(deleteTarget.id, {
        archivedBy: authUser?.name || 'Principal',
        archivedByRole: authUser?.role || 'principal',
        reason: 'Archived via Principal Faculty Directory',
      });
      toast.success('Teacher record archived safely (historical records preserved).');
      setDeleteTarget(null);
      fetchData();
    } catch {
      toast.error('Failed to archive teacher record.');
    } finally {
      setIsDeleting(false);
    }
  };

  const toggleSubject = (sub: string) => {
    setFormData((prev) => ({
      ...prev,
      subjects: prev.subjects.includes(sub)
        ? prev.subjects.filter((s) => s !== sub)
        : [...prev.subjects, sub],
    }));
  };

  const availableSubjects = useMemo(() => {
    const set = new Set<string>(SUBJECT_LIST);
    teachers.forEach((t) => {
      (t.subjects || []).forEach((s) => {
        if (s?.trim()) set.add(s.trim());
      });
    });
    return Array.from(set).sort();
  }, [teachers]);

  // Filtered Teachers & Table Data (shared across Grid and Table modes)
  const tableData: TeacherTableRow[] = useMemo(() => {
    const mapped = teachers
      .map((t) => {
        const tAssignments = assignments.filter(
          (a) => unwrapTeacherClassId(a.teacherId, 'teacherId') === t.id
        );
        const hasDirectClass = Boolean(t.classId);
        const assignedCount = Math.max(tAssignments.length, hasDirectClass ? 1 : 0);
        return {
          id: t.id,
          name: t.name,
          schoolId: t.schoolId || 'ID',
          email: t.email || '—',
          phone: formatPkPhone(t.whatsappPhone || t.phone) || '—',
          whatsappPhone: formatPkPhone(t.whatsappPhone) || '',
          qualification: t.qualification || '',
          subjects: t.subjects || [],
          assignedCount: tAssignments.length > 0 ? tAssignments.length : assignedCount,
          status: t.status || 'active',
          rawTeacher: t,
        };
      })
      .filter((row) => {
        if (
          subjectFilter !== 'ALL' &&
          !row.subjects.some((s) => s.trim().toLowerCase() === subjectFilter.toLowerCase())
        ) {
          return false;
        }
        if (assignmentFilter === 'assigned' && row.assignedCount === 0) return false;
        if (assignmentFilter === 'unassigned' && row.assignedCount > 0) return false;
        return true;
      });

    if (!searchQuery.trim()) return mapped;

    return smartSearchFilter(mapped, searchQuery, (row) => [
      ...buildUserSearchFields(row.rawTeacher),
      { value: row.qualification, weight: 0.95 },
      { value: row.phone, weight: 1.25, isPhone: true },
      { value: row.whatsappPhone, weight: 1.25, isPhone: true },
      { value: row.subjects.join(' '), weight: 1.1 },
    ]);
  }, [teachers, assignments, searchQuery, subjectFilter, assignmentFilter]);

  const columns: Column<TeacherTableRow>[] = [
    {
      header: 'Teacher Name & ID',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800">
            {(row.name || '?').charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{row.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{row.schoolId}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Contact Info',
      accessorKey: 'email',
      cell: (row) => (
        <div className="min-w-0">
          <div className="text-xs text-slate-800 dark:text-slate-200 break-all">{row.email}</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap">{row.phone}</div>
        </div>
      ),
    },
    {
      header: 'Teaching Subjects',
      accessorKey: 'subjects',
      cell: (row) => (
        <div className="flex flex-wrap gap-1 max-w-xs justify-end md:justify-start">
          {row.subjects.length > 0 ? (
            row.subjects.slice(0, 3).map((s, idx) => (
              <span
                key={idx}
                className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
              >
                {s}
              </span>
            ))
          ) : (
            <span className="text-[11px] text-slate-500 dark:text-slate-400 italic">No subjects assigned</span>
          )}
          {row.subjects.length > 3 && (
            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-medium self-center">
              +{row.subjects.length - 3} more
            </span>
          )}
        </div>
      ),
    },
    {
      header: 'Assigned Classes',
      accessorKey: 'assignedCount',
      sortable: true,
      cell: (row) => (
        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 whitespace-nowrap">
          <BookOpen className="h-3 w-3 mr-1 text-emerald-500 shrink-0" />
          {row.assignedCount} Class{row.assignedCount === 1 ? '' : 'es'}
        </span>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
            row.status === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
          )}
        >
          {row.status}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div
          className="flex items-center justify-end gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openEditModal(row.rawTeacher)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Teacher"
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget({ id: row.id, name: row.name })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Teacher"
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
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-56 rounded-2xl" />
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
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
              Academic Leadership
            </span>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Faculty Governance
            </span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Academic Faculty &amp; Teachers
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Manage teaching staff, subject specializations, and classroom allocations.
          </p>
        </div>

        <Button
          onClick={openCreateModal}
          className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 w-full sm:w-auto shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" /> Add Teacher
        </Button>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Faculty Teachers</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{teachers.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Teaching personnel</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Active Staff</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {teachers.filter((t) => t.status === 'active').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">In service</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Class Allocations</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-1">{assignments.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Active subject assignments</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Total Classrooms</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">{classes.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Covered sections</p>
        </div>
      </div>

      {/* Search & Filter Controls ABOVE the Grid | Table Switcher */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="sm:col-span-2 min-w-0">
            <SearchBar
              value={searchQuery}
              onChange={handleSearchQueryChange}
              placeholder="Search faculty by name, ID, phone, email, qualification, or subject..."
              ariaLabel="Search faculty teachers"
              enableShortcut
              showResultCount
              resultCount={tableData.length}
              totalCount={teachers.length}
              accentColor="emerald"
            />
          </div>

          <select
            aria-label="Filter by Subject"
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Subjects</option>
            {availableSubjects.map((sub) => (
              <option key={sub} value={sub}>
                {sub}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Assignment Status"
            value={assignmentFilter}
            onChange={(e) => setAssignmentFilter(e.target.value as 'ALL' | 'assigned' | 'unassigned')}
            className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Assignment Statuses</option>
            <option value="assigned">Assigned (1+ Classes)</option>
            <option value="unassigned">Unassigned (0 Classes)</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-semibold tabular-nums">
              Showing {tableData.length} of {teachers.length} teacher(s)
            </span>
            {(searchQuery || subjectFilter !== 'ALL' || assignmentFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  handleSearchQueryChange('');
                  setSubjectFilter('ALL');
                  setAssignmentFilter('ALL');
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
        teachers.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <EmptyState
              topic="teachers"
              icon={Users}
              title="No Faculty Teachers Registered"
              description="Register teachers to assign classrooms and teaching subjects."
              action={
                <Button
                  onClick={openCreateModal}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" /> Add Teacher
                </Button>
              }
            />
          </div>
        ) : tableData.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <EmptyState
              topic="teachers"
              icon={Users}
              title="No Matching Teachers"
              description="No faculty members match your current search or subject/assignment filters."
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    handleSearchQueryChange('');
                    setSubjectFilter('ALL');
                    setAssignmentFilter('ALL');
                  }}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Filters
                </Button>
              }
            />
          </div>
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {tableData.map((row) => {
            const teacher = row.rawTeacher;
            const tAssignments = assignments.filter(
              (a) => unwrapTeacherClassId(a.teacherId, 'teacherId') === teacher.id
            );

            return (
              <div
                key={teacher.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm hover:border-emerald-500/40 transition-all flex flex-col justify-between min-w-0"
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2 mb-4 min-w-0">
                    <button
                      type="button"
                      onClick={() => openTeacherProfile(teacher)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group/profile"
                      aria-label={`View profile of ${teacher.name}`}
                    >
                      <div className="h-10 w-10 sm:h-12 sm:w-12 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-base sm:text-lg border border-emerald-100 dark:border-emerald-800 overflow-hidden">
                        {(teacher.name || '?').charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white group-hover/profile:text-emerald-600 dark:group-hover/profile:text-emerald-400 leading-snug truncate transition-colors">
                          {teacher.name}
                        </h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{teacher.schoolId || 'ID'}</p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditModal(teacher)}
                        className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Edit Teacher"
                      >
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeleteTarget({ id: teacher.id, name: teacher.name })}
                        className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        title="Delete Teacher"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>

                  {/* Contact Info */}
                  <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400 my-3 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <Mail className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span className="truncate min-w-0">{teacher.email || 'No email registered'}</span>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <Phone className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span className="truncate min-w-0 font-mono">{formatPkPhone(teacher.whatsappPhone || teacher.phone) || 'No phone registered'}</span>
                    </div>
                  </div>

                  {/* Teaching Subjects */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                      Specializations
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {teacher.subjects && teacher.subjects.length > 0 ? (
                        teacher.subjects.map((sub, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-semibold rounded-md border border-slate-200 dark:border-slate-700"
                          >
                            {sub}
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-slate-500 dark:text-slate-400 italic">No subject recorded</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Assigned Classes */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs mb-2 min-w-0">
                    <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 min-w-0 truncate">
                      <BookOpen className="h-3.5 w-3.5 text-emerald-600 shrink-0" /> Assigned Classes
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 shrink-0">
                      {tAssignments.length}
                    </span>
                  </div>

                  <div className="space-y-1">
                    {tAssignments.slice(0, 2).map((a) => {
                      const cls = classes.find((c) => c.id === unwrapTeacherClassId(a.classId, 'classId'));
                      return (
                        <div
                          key={a.id}
                          className="text-[11px] flex items-center justify-between gap-2 p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/40 min-w-0"
                        >
                          <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {cls?.name} ({cls?.section})
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 font-medium truncate shrink-0 max-w-[45%]">
                            {a.subject}
                          </span>
                        </div>
                      );
                    })}
                    {tAssignments.length === 0 && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">No active class allocation</p>
                    )}
                  </div>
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
          onRowClick={(row) => openTeacherProfile(row.rawTeacher)}
          searchPlaceholder="Search faculty by teacher name, email, phone, or subject..."
          searchKeys={['name', 'email', 'schoolId', 'phone', 'whatsappPhone', 'subjects', 'qualification']}
          exportFilename="principal_faculty_directory"
          pageSize={10}
          mobileCardRender={(row) => (
            <div className="space-y-3 min-w-0">
              <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="h-9 w-9 shrink-0 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800">
                    {(row.name || '?').charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-white text-sm truncate">{row.name}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{row.schoolId}</div>
                  </div>
                </div>
                <span
                  className={cn(
                    'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                    row.status === 'active'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                  )}
                >
                  {row.status}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Phone</span>
                  <p className="font-mono font-semibold text-slate-900 dark:text-white truncate mt-0.5">{row.phone}</p>
                </div>
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Classes</span>
                  <p className="font-semibold text-emerald-600 dark:text-emerald-400 truncate mt-0.5">
                    {row.assignedCount} Class{row.assignedCount === 1 ? '' : 'es'}
                  </p>
                </div>
              </div>

              {row.subjects.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {row.subjects.slice(0, 4).map((sub, i) => (
                    <span key={i} className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      {sub}
                    </span>
                  ))}
                  {row.subjects.length > 4 && (
                    <span className="text-[10px] text-slate-500 self-center">+{row.subjects.length - 4}</span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openEditModal(row.rawTeacher)}
                  className="min-h-[44px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold justify-center"
                >
                  <Edit2 className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDeleteTarget({ id: row.id, name: row.name })}
                  className="min-h-[44px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 justify-center"
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Delete
                </Button>
              </div>
            </div>
          )}
        />
      )}

      {/* Add / Edit Teacher Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingTeacher ? 'Edit Teacher Record' : 'Register New Faculty Teacher'}
        subtitle="Fill in teacher credentials and subject specializations."
        maxWidth="lg"
      >
        <form onSubmit={handleSaveTeacher} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Full Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Sir Tariq Mehmood"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Email Address *
              </label>
              <input
                required
                type="email"
                placeholder="e.g. tariq@bls.edu.pk"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Phone Number
              </label>
              <input
                type="tel"
                inputMode="tel"
                placeholder="+923001234567"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setFormData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                WhatsApp Number
              </label>
              <input
                type="tel"
                inputMode="tel"
                placeholder="+923001234567 (same as Phone if empty)"
                value={formData.whatsappPhone}
                onChange={(e) =>
                  setFormData({ ...formData, whatsappPhone: formatPkPhoneInput(e.target.value) })
                }
                onBlur={() =>
                  setFormData((prev) => ({
                    ...prev,
                    whatsappPhone: formatPkPhone(prev.whatsappPhone),
                  }))
                }
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Residential Address
              </label>
              <input
                type="text"
                placeholder="e.g. Isakhel, Mianwali"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Class Assignment
              </label>
              <select
                value={formData.classId}
                onChange={(e) => setFormData({ ...formData, classId: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              >
                <option value="">Unassigned</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    Grade {c.name} ({c.section})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                {editingTeacher ? 'New Password (Optional)' : 'Portal Password (Optional)'}
              </label>
              <input
                type="text"
                placeholder={editingTeacher ? 'Leave blank to keep existing' : 'Default: welcome123'}
                value={formData.password || ''}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
              {formData.password && formData.password.trim().length > 0 && !validatePasswordStrength(formData.password.trim(), 'password').valid && (
                <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  {validatePasswordStrength(formData.password.trim(), 'password').reason}
                </p>
              )}
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                {editingTeacher ? 'Reset Quick PIN (Optional)' : '4-Digit Quick PIN (Optional)'}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder={editingTeacher ? 'Leave blank to keep existing' : 'e.g. 4829'}
                value={formData.pin || ''}
                onChange={(e) => setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '') })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
              {formData.pin && formData.pin.trim().length > 0 && !validatePasswordStrength(formData.pin.trim(), 'pin').valid && (
                <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  {validatePasswordStrength(formData.pin.trim(), 'pin').reason}
                </p>
              )}
            </div>
          </div>

          {/* Subject Checkboxes */}
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 block">
              Teaching Subjects
            </label>
            <div className="grid grid-cols-1 min-[400px]:grid-cols-2 sm:grid-cols-3 gap-2">
              {SUBJECT_LIST.map((sub) => {
                const isSelected = formData.subjects.includes(sub);
                return (
                  <button
                    type="button"
                    key={sub}
                    onClick={() => toggleSubject(sub)}
                    className={cn(
                      'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border text-left flex items-center justify-between gap-2 transition-all',
                      isSelected
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
                        : 'bg-slate-50 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                    )}
                  >
                    <span className="truncate">{sub}</span>
                    {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {isSubmitting ? 'Saving...' : editingTeacher ? 'Update Teacher' : 'Register Teacher'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Teacher Credentials Confirmation Modal */}
      <AppModal
        isOpen={Boolean(teacherCreds)}
        onClose={() => setTeacherCreds(null)}
        title="Teacher Portal Credentials"
        subtitle="Provide these credentials to the newly registered faculty member."
        maxWidth="sm"
      >
        {teacherCreds && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-800 dark:text-emerald-300">
                <KeyRound className="h-4 w-4 shrink-0" /> {teacherCreds.name}
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
                <div>
                  <span className="text-slate-500 block font-sans">Faculty ID:</span>
                  <strong className="text-slate-900 dark:text-white">{teacherCreds.schoolId}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block font-sans">Password:</span>
                  <strong className="text-slate-900 dark:text-white">{teacherCreds.password}</strong>
                </div>
                {teacherCreds.pin && (
                  <div>
                    <span className="text-slate-500 block font-sans">Quick PIN:</span>
                    <strong className="text-slate-900 dark:text-white">{teacherCreds.pin}</strong>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const text = `BLS Teacher Credentials\nName: ${teacherCreds.name}\nSchool ID: ${teacherCreds.schoolId}\nPassword: ${teacherCreds.password}${teacherCreds.pin ? `\nPIN: ${teacherCreds.pin}` : ''}`;
                  try {
                    await navigator.clipboard.writeText(text);
                    setCopiedTeacherCreds(true);
                    toast.success('Credentials copied.');
                  } catch {
                    toast.error('Failed to copy.');
                  }
                }}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
              >
                {copiedTeacherCreds ? <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                {copiedTeacherCreds ? 'Copied' : 'Copy'}
              </Button>
              <Button
                type="button"
                onClick={() => setTeacherCreds(null)}
                className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold w-full sm:w-auto"
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Delete Teacher Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Archive Teacher Record"
        subtitle="The teacher will be moved to Archived status while preserving historical diaries, attendance, and audit records."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60">
            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
              Are you sure you want to archive teacher <strong className="font-bold">{deleteTarget?.name}</strong>? You can restore this account later from User Management.
            </p>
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
              onClick={handleConfirmDeleteTeacher}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {isDeleting ? 'Archiving...' : 'Archive Teacher'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
