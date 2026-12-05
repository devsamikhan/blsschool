import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { User, Class } from '../../types';
import { getAllUsers, getAllClasses } from '../../lib/api';
import { createUserWithRelations, updateUserWithRelations, deleteUserWithRelations } from '../../lib/DataManager';
import { 
  Users, GraduationCap, Printer, Plus, Edit2, Trash2, 
  BookOpen, ShieldCheck, UserCheck, Phone, Mail, AlertTriangle 
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import { toast } from 'sonner';
import { useEventListener, EVENTS } from '../../lib/events';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { StudentAdmissionModal } from '@/components/admin/StudentAdmissionModal';
import { Skeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';

interface StudentTableRow {
  id: string;
  name: string;
  schoolId: string;
  className: string;
  classId: string;
  guardianName: string;
  phone: string;
  email: string;
  status: string;
  rawStudent: User;
}

export function PrincipalStudents() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const filterClass = searchParams.get('classId') || 'all';
  const setFilterClass = (val: string) => {
    const next = new URLSearchParams(searchParams);
    if (val === 'all') {
      next.delete('classId');
    } else {
      next.set('classId', val);
    }
    setSearchParams(next, { replace: true });
  };
  const [viewMode, setViewMode] = useState<'table' | 'report'>('table');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAdmissionWizardOpen, setIsAdmissionWizardOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [formData, setFormData] = useState<Partial<User>>({
    name: '',
    role: 'student',
    email: '',
    phone: '',
    address: '',
    classId: '',
    status: 'active',
    password: '',
  });

  const [parentData, setParentData] = useState({ name: '', phone: '', email: '' });
  const [editingStudent, setEditingStudent] = useState<User | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Queries
  const { data: allUsers = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: getAllUsers,
  });

  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes'],
    queryFn: getAllClasses,
  });

  const students = useMemo(() => allUsers.filter((u) => u.role === 'student'), [allUsers]);
  const parents = useMemo(() => allUsers.filter((u) => u.role === 'parent'), [allUsers]);
  const isLoading = usersLoading || classesLoading;
  const reportDocRef = useMemo(() => `STU-ROSTER-${Date.now().toString().slice(-6)}`, []);

  // Real-time Event Listeners
  useEventListener(EVENTS.USER_CHANGE, () => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  });

  useEventListener(EVENTS.CLASS_CHANGE, () => {
    queryClient.invalidateQueries({ queryKey: ['classes'] });
  });

  const openCreateModal = () => {
    setEditingStudent(null);
    setFormData({
      name: '',
      role: 'student',
      email: '',
      phone: '',
      address: '',
      classId: classes[0]?.id || '',
      password: 'welcome123',
    });
    setParentData({ name: '', phone: '', email: '' });
    setIsModalOpen(true);
  };

  const openEditModal = (student: User) => {
    setEditingStudent(student);
    const linkedParent = parents.find((p) => p.studentIds?.includes(student.id));
    setFormData({
      name: student.name,
      email: student.email,
      phone: formatPkPhone(student.phone),
      address: student.address,
      classId: student.classId || '',
    });
    setParentData({
      name: linkedParent?.name || student.fatherName || '',
      phone: formatPkPhone(linkedParent?.phone),
      email: linkedParent?.email || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const normalizedStudentPhone = formatPkPhone(formData.phone);
      const normalizedParentPhone = formatPkPhone(parentData.phone);
      if (editingStudent) {
        await updateUserWithRelations(editingStudent.id, {
          name: formData.name || '',
          email: formData.email,
          phone: normalizedStudentPhone,
          address: formData.address,
          newClassId: formData.classId,
          oldClassId: editingStudent.classId,
          fatherName: parentData.name,
        });

        const linkedParent = parents.find((p) => p.studentIds?.includes(editingStudent.id));
        if (linkedParent) {
          await updateUserWithRelations(linkedParent.id, {
            name: parentData.name || linkedParent.name,
            phone: normalizedParentPhone,
            email: parentData.email || undefined,
          });
        } else if (parentData.name && (normalizedParentPhone || parentData.email)) {
          await createUserWithRelations({
            name: parentData.name,
            role: 'parent',
            email: parentData.email,
            phone: normalizedParentPhone,
            password: 'welcome123',
            studentIds: [editingStudent.id],
          });
        }
        toast.success('Student profile updated successfully.');
      } else {
        const savedStudent = await createUserWithRelations({
          name: formData.name || '',
          role: 'student',
          email: formData.email,
          phone: normalizedStudentPhone,
          address: formData.address,
          classId: formData.classId,
          fatherName: parentData.name || undefined,
          password: formData.password || 'welcome123',
        });

        if (parentData.name && (normalizedParentPhone || parentData.email)) {
          await createUserWithRelations({
            name: parentData.name,
            role: 'parent',
            email: parentData.email,
            phone: normalizedParentPhone,
            password: 'welcome123',
            studentIds: [savedStudent.id],
          });
        }
        toast.success('Student and guardian registered successfully.');
      }

      setIsModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['classes'] });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Check network connection';
      toast.error(`Operation Failed: ${msg}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDeleteStudent = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteUserWithRelations(deleteTarget.id);
      toast.success('Student record deleted from registry.');
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setDeleteTarget(null);
    } catch {
      toast.error('Failed to delete student record.');
    } finally {
      setIsDeleting(false);
    }
  };

  // Table Data Mapping
  const filteredStudents = useMemo(() => {
    return filterClass === 'all'
      ? students
      : students.filter((s) => s.classId === filterClass);
  }, [students, filterClass]);

  const tableData: StudentTableRow[] = useMemo(() => {
    return filteredStudents.map((s) => {
      const cls = classes.find((c) => c.id === s.classId);
      const parent = parents.find((p) => p.studentIds?.includes(s.id));
      return {
        id: s.id,
        name: s.name,
        schoolId: s.schoolId || 'ID',
        className: cls ? `${cls.name} (${cls.section})` : 'Unassigned',
        classId: s.classId || '',
        guardianName: parent?.name || s.fatherName || 'Awaiting Link',
        phone: formatPkPhone(s.phone || parent?.phone) || '—',
        email: s.email || '—',
        status: s.status || 'active',
        rawStudent: s,
      };
    });
  }, [filteredStudents, classes, parents]);

  const classOptions = useMemo(() => {
    return classes.map((c) => ({
      label: `Class ${c.name} (${c.section})`,
      value: c.id,
    }));
  }, [classes]);

  const columns: Column<StudentTableRow>[] = [
    {
      header: 'Student Name & ID',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
            {(row.name || '?').charAt(0)}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{row.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 truncate">{row.schoolId}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Enrolled Class',
      accessorKey: 'className',
      sortable: true,
      cell: (row) => (
        <span
          className={cn(
            'inline-flex items-center max-w-full px-2 py-0.5 rounded-md text-xs font-semibold border',
            row.classId
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800 italic'
          )}
        >
          <BookOpen className="h-3 w-3 mr-1 text-slate-400 shrink-0" />
          <span className="truncate">{row.className}</span>
        </span>
      ),
    },
    {
      header: 'Linked Guardian',
      accessorKey: 'guardianName',
      cell: (row) => (
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 min-w-0">
            <Users className="h-3 w-3 text-slate-400 shrink-0" />
            <span className="truncate">{row.guardianName}</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-full truncate">{row.phone}</div>
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block max-w-full truncate',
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
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openEditModal(row.rawStudent)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Student"
            aria-label={`Edit ${row.name}`}
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget({ id: row.id, name: row.name })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Student"
            aria-label={`Delete ${row.name}`}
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
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Student Academic Registry
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Manage student profiles, classroom assignments, and linked guardian credentials.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
          {/* Print Report Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={cn(
                'flex-1 sm:flex-initial px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold transition-all text-center',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              Table View
            </button>
            <button
              type="button"
              onClick={() => setViewMode('report')}
              className={cn(
                'flex-1 sm:flex-initial px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all',
                viewMode === 'report'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              <Printer className="h-3.5 w-3.5 shrink-0" /> Report Sheet
            </button>
          </div>

          <Button
            onClick={() => setIsAdmissionWizardOpen(true)}
            variant="outline"
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial"
          >
            <GraduationCap className="h-4 w-4 shrink-0" /> BLS Admission Wizard
          </Button>

          <Button
            onClick={openCreateModal}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial"
          >
            <Plus className="h-4 w-4 shrink-0" /> Add Student
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Enrolled</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{students.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Enrolled students</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Status</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {students.filter((s) => s.status === 'active').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">In regular attendance</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Linked Guardians</p>
          <h3 className="text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{parents.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Verified parent profiles</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Classes</p>
          <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{classes.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Assigned sections</p>
        </div>
      </div>

      {filterClass !== 'all' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs">
          <span className="font-semibold text-emerald-800 dark:text-emerald-300">
            Filtered by class:{' '}
            {(() => {
              const cls = classes.find((c) => c.id === filterClass);
              return cls ? `Grade ${cls.name} (${cls.section})` : filterClass;
            })()}{' '}
            ({tableData.length} student{tableData.length === 1 ? '' : 's'})
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setFilterClass('all')}
            className="min-h-[44px] h-auto py-1.5 px-3 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
          >
            Show All Classes
          </Button>
        </div>
      )}

      {viewMode === 'table' ? (
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder="Search students by name, school ID, or guardian..."
          searchKeys={['name', 'schoolId', 'guardianName', 'className', 'phone']}
          exportFilename="principal_students_registry"
          pageSize={10}
          filters={[
            {
              key: 'classId',
              label: 'Class Filter',
              options: classOptions,
            },
            {
              key: 'status',
              label: 'Status',
              options: [
                { label: 'Active', value: 'active' },
                { label: 'Inactive', value: 'inactive' },
              ],
            },
          ]}
        />
      ) : (
        <div className="space-y-4">
          {/* Mobile Student Roster Card List (replaces A4 sheet on phones) */}
          <div className="md:hidden print:hidden space-y-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Institutional Student Roster
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                  {tableData.length} Students
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                  <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Active</p>
                  <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                    {tableData.filter((r) => r.status === 'active').length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                  <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Classes</p>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {new Set(tableData.map((r) => r.className)).size}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => window.print()}
                className="min-h-[44px] h-auto py-2.5 px-4 w-full rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2"
              >
                <Printer className="h-4 w-4 shrink-0" /> Print Official Report
              </Button>
            </div>

            {tableData.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No student records match the current filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {tableData.map((row) => (
                  <div
                    key={row.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xs space-y-2.5 min-w-0"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                          {(row.name || '?').charAt(0)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-900 dark:text-white text-xs truncate">
                            {row.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                            {row.schoolId}
                          </div>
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

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Class</p>
                        <p className="font-semibold text-slate-800 dark:text-slate-200 truncate mt-0.5">
                          {row.className}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Guardian</p>
                        <p className="font-semibold text-slate-800 dark:text-slate-200 truncate mt-0.5">
                          {row.guardianName}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="hidden md:block print:block">
            <ReportTemplate
              title="Institutional Student Roster"
              subtitle="Official student academic enrollment registry"
              docRef={reportDocRef}
            >
              <div className="space-y-4 py-4 text-slate-900">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap justify-between items-center gap-2 text-xs font-semibold text-slate-700">
                  <span>Total Records: {tableData.length} Students</span>
                  <span>Generated on: {new Date().toLocaleDateString()}</span>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
                  <table className="min-w-full text-xs text-left text-slate-900">
                    <thead className="bg-slate-50">
                      <tr className="border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                        <th className="py-2.5 px-3 whitespace-nowrap">ID</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Student Name</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Class &amp; Section</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Guardian</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {tableData.map((row) => (
                        <tr key={row.id}>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">{row.schoolId}</td>
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">{row.name}</td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{row.className}</td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{row.guardianName}</td>
                          <td className="py-2.5 px-3 text-right font-semibold uppercase text-slate-800 whitespace-nowrap">{row.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </ReportTemplate>
          </div>
        </div>
      )}

      {/* Add / Edit Student Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => !isSubmitting && setIsModalOpen(false)}
        title={editingStudent ? 'Edit Student Record' : 'Register New Student'}
        subtitle="Fill in student academic credentials and guardian information."
        maxWidth="lg"
      >
        <form onSubmit={handleSaveStudent} className="space-y-4">
          <div className="space-y-3">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              Student Details
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Full Name *
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. Ahmad Khan"
                  value={formData.name || ''}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Classroom Assignment *
                </label>
                <select
                  required
                  value={formData.classId || ''}
                  onChange={(e) => setFormData({ ...formData, classId: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Classroom</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      Grade {c.name} ({c.section})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Email Address
                </label>
                <input
                  type="email"
                  placeholder="e.g. student@bls.edu.pk"
                  value={formData.email || ''}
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
                  value={formData.phone || ''}
                  onChange={(e) => setFormData({ ...formData, phone: formatPkPhoneInput(e.target.value) })}
                  onBlur={() => setFormData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
          </div>

          {/* Linked Guardian Section */}
          <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              Guardian Details
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian / Father Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Muhammad Aslam"
                  value={parentData.name}
                  onChange={(e) => setParentData({ ...parentData, name: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian Phone
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="+923001234567"
                  value={parentData.phone}
                  onChange={(e) => setParentData({ ...parentData, phone: formatPkPhoneInput(e.target.value) })}
                  onBlur={() => setParentData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian Email (Optional)
                </label>
                <input
                  type="email"
                  placeholder="e.g. guardian@bls.edu.pk"
                  value={parentData.email}
                  onChange={(e) => setParentData({ ...parentData, email: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isSubmitting ? 'Saving...' : editingStudent ? 'Update Student' : 'Register Student'}
            </Button>
          </div>
        </form>
      </AppModal>
      {/* Delete Student Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete Student Record"
        subtitle="This action permanently removes the student from the school registry."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
            <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <p className="text-xs text-rose-800 dark:text-rose-200 leading-relaxed">
              Are you sure you want to delete student{' '}
              <strong className="font-bold">{deleteTarget?.name}</strong>? This action cannot be undone.
            </p>
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isDeleting}
              onClick={handleConfirmDeleteStudent}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isDeleting ? 'Deleting...' : 'Delete Student'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* BLS Cash Record 3-Step Student Admission Wizard */}
      <StudentAdmissionModal
        isOpen={isAdmissionWizardOpen}
        onClose={() => setIsAdmissionWizardOpen(false)}
        classes={classes}
        existingUsers={allUsers}
        onSuccess={() => {
          queryClient.invalidateQueries({ queryKey: ['users'] });
          queryClient.invalidateQueries({ queryKey: ['classes'] });
          queryClient.invalidateQueries({ queryKey: ['feeRecords'] });
        }}
      />
    </div>
  );
}
