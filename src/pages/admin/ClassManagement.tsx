import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Class, TeacherClass, User } from '../../types';
import { getAllClasses, createClass, updateClass, deleteClass, getAllUsers, getAllTeacherClasses, removeTeacherFromClass, bulkPromoteClassWithRollover, getAllAttendance, getAllExamResults, getAllHomework } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useResourceDelta, applyDeltaToList, type ResourceDeltaPayload } from '../../lib/events';
import { assertTenantIsolation, normalizeTenantId } from '../../lib/saas/tenantManager';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { SearchBar } from '../../components/common/SearchBar';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { Plus, Edit2, Trash2, Users, ArrowUpRight, ArrowDownRight, BookOpen, AlertTriangle, ArrowRightLeft, GraduationCap, Tag } from 'lucide-react';
import { matchesSmartSearch } from '../../lib/search/smartSearch';
import { toast } from 'sonner';

const CLASS_NAMES = ['PG', 'Nursery', 'KG', 'Prep', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];
const OTHER_CLASS_VALUE = '__OTHER__';
const SECTIONS = ['A', 'B', 'C', 'D'];
const MIN_CLASS_CAPACITY = 1;
const MAX_CLASS_CAPACITY = 200;

interface ClassFormState {
  name: string;
  section: string;
  maxStudents: string;
  defaultMonthlyFee: string;
  defaultAdmissionFee: string;
  defaultAnnualCharges: string;
  defaultOtherCharges: string;
  dueDayOfMonth: string;
  defaultLateFine: string;
}

export function ClassManagement() {
  const { user, activeTenant } = useAuth();
  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<Class | null>(null);
  const [customClassName, setCustomClassName] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<Class | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<{
    attendanceCount: number;
    examCount: number;
    homeworkCount: number;
    loading: boolean;
  }>({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: false });
  const [confirmLinkedDelete, setConfirmLinkedDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Bulk Class Promotion / Demotion & Session Rollover State
  const [isPromoteOpen, setIsPromoteOpen] = useState(false);
  const [rolloverDirection, setRolloverDirection] = useState<'promote' | 'demote'>('promote');
  const [sourceClassId, setSourceClassId] = useState('');
  const [targetClassId, setTargetClassId] = useState('');
  const [applyAnnualCharges, setApplyAnnualCharges] = useState(false);
  const [annualChargeAmount, setAnnualChargeAmount] = useState('3000');
  const [isPromoting, setIsPromoting] = useState(false);

  const [formData, setFormData] = useState<ClassFormState>({
    name: '1st',
    section: 'A',
    maxStudents: '30',
    defaultMonthlyFee: '2500',
    defaultAdmissionFee: '3000',
    defaultAnnualCharges: '2000',
    defaultOtherCharges: '0',
    dueDayOfMonth: '8',
    defaultLateFine: '300',
  });

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const [c, u, tc] = await Promise.all([
        getAllClasses(),
        getAllUsers(),
        getAllTeacherClasses(),
      ]);
      setClasses(c);
      setUsers(u);
      setTeacherClasses(tc);
    } catch {
      toast.error('Failed to load classes');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleClassDelta = useCallback(
    (delta: ResourceDeltaPayload<Class>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setClasses((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  const handleUserDelta = useCallback(
    (delta: ResourceDeltaPayload<User>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      if (delta.mutationType === 'DELETE') {
        setUsers((prev) => applyDeltaToList(prev, delta));
        return;
      }
      const incoming = delta.item;
      if (!incoming) return;
      if (incoming.role !== 'student' && incoming.role !== 'teacher') {
        setUsers((prev) =>
          applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' })
        );
        return;
      }
      setUsers((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  useResourceDelta<Class>('classes', handleClassDelta);
  useResourceDelta<User>('users', handleUserDelta);

  useEffect(() => {
    const handleTenantReset = () => {
      void fetchData(true);
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => {
      window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
    };
  }, [fetchData]);

  const handleOpenModal = (cls?: Class) => {
    if (cls) {
      const trimmedName = (cls.name || '').trim();
      const isStandardName = CLASS_NAMES.includes(trimmedName);
      setEditingClass(cls);
      setFormData({
        name: isStandardName ? trimmedName : OTHER_CLASS_VALUE,
        section: cls.section,
        maxStudents: String(cls.maxStudents ?? 30),
        defaultMonthlyFee: String(cls.defaultMonthlyFee ?? 2500),
        defaultAdmissionFee: String(cls.defaultAdmissionFee ?? 3000),
        defaultAnnualCharges: String(cls.defaultAnnualCharges ?? 2000),
        defaultOtherCharges: String(cls.defaultOtherCharges ?? 0),
        dueDayOfMonth: String(cls.dueDayOfMonth ?? 8),
        defaultLateFine: String(cls.defaultLateFine ?? 300),
      });
      setCustomClassName(isStandardName ? '' : trimmedName);
    } else {
      setEditingClass(null);
      setFormData({
        name: '1st',
        section: 'A',
        maxStudents: '30',
        defaultMonthlyFee: '2500',
        defaultAdmissionFee: '3000',
        defaultAnnualCharges: '2000',
        defaultOtherCharges: '0',
        dueDayOfMonth: '8',
        defaultLateFine: '300',
      });
      setCustomClassName('');
    }
    setIsModalOpen(true);
  };

  const resolvedClassName =
    formData.name === OTHER_CLASS_VALUE ? customClassName.trim() : formData.name.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvedClassName) {
      toast.error('Enter a class name.');
      return;
    }
    if (duplicateClassExists) {
      toast.error(`${resolvedClassName} (${formData.section}) already exists.`);
      return;
    }
    const parsedMax = Number(formData.maxStudents);
    if (
      !Number.isInteger(parsedMax) ||
      parsedMax < MIN_CLASS_CAPACITY ||
      parsedMax > MAX_CLASS_CAPACITY
    ) {
      toast.error(`Capacity must be ${MIN_CLASS_CAPACITY}–${MAX_CLASS_CAPACITY}.`);
      return;
    }
    const parsedDueDay = Math.min(28, Math.max(1, parseInt(formData.dueDayOfMonth, 10) || 8));
    const payload = {
      name: resolvedClassName,
      section: formData.section,
      maxStudents: parsedMax,
      defaultMonthlyFee: Math.max(0, parseInt(formData.defaultMonthlyFee, 10) || 0),
      defaultAdmissionFee: Math.max(0, parseInt(formData.defaultAdmissionFee, 10) || 0),
      defaultAnnualCharges: Math.max(0, parseInt(formData.defaultAnnualCharges, 10) || 0),
      defaultOtherCharges: Math.max(0, parseInt(formData.defaultOtherCharges, 10) || 0),
      dueDayOfMonth: parsedDueDay,
      defaultLateFine: Math.max(0, parseInt(formData.defaultLateFine, 10) || 0),
    };

    try {
      setIsSaving(true);
      if (editingClass) {
        await updateClass(editingClass.id, payload);
        toast.success(`${resolvedClassName} (${formData.section}) updated.`);
      } else {
        const newClass = {
          ...payload,
          createdAt: new Date().toISOString(),
        } as Omit<Class, 'id'>;
        await createClass(newClass);
        toast.success(`${resolvedClassName} (${formData.section}) created.`);
      }
      setIsModalOpen(false);
    } catch {
      toast.error('Failed to save class');
    } finally {
      setIsSaving(false);
    }
  };

  const requestDelete = (cls: Class) => {
    const activeStudentCount = users.filter((u) => u.role === 'student' && !u.isArchived && u.classId === cls.id).length;
    const archivedStudentCount = users.filter((u) => u.role === 'student' && u.isArchived && u.classId === cls.id).length;
    if (activeStudentCount > 0) {
      toast.error(`Cannot delete: ${activeStudentCount} active student(s) enrolled.`);
      return;
    }
    if (archivedStudentCount > 0) {
      toast.error(`Cannot delete: ${archivedStudentCount} archived student(s) linked.`);
      return;
    }
    setConfirmLinkedDelete(false);
    setDeleteImpact({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: true });
    setDeleteTarget(cls);
    void Promise.all([getAllAttendance(), getAllExamResults(), getAllHomework()])
      .then(([att, exams, hw]) => {
        setDeleteImpact({
          attendanceCount: att.filter((a) => a.classId === cls.id).length,
          examCount: exams.filter((e) => e.classId === cls.id).length,
          homeworkCount: hw.filter((h) => h.classId === cls.id).length,
          loading: false,
        });
      })
      .catch(() => {
        setDeleteImpact({ attendanceCount: 0, examCount: 0, homeworkCount: 0, loading: false });
      });
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const hasLinkedHistory =
      deleteImpact.attendanceCount > 0 ||
      deleteImpact.examCount > 0 ||
      deleteImpact.homeworkCount > 0;
    if (hasLinkedHistory && !confirmLinkedDelete) {
      toast.error('Confirm the linked records warning first.');
      return;
    }
    try {
      setIsDeleting(true);
      const matchingAllocations = teacherClasses.filter((tc: any) => {
        const rawClassId = typeof tc.classId === 'object' ? tc.classId?.classId : tc.classId;
        return rawClassId === deleteTarget.id && Boolean(tc.id);
      });
      // Delete class FIRST so teacher allocations are preserved if class deletion fails
      await deleteClass(deleteTarget.id);
      if (matchingAllocations.length > 0) {
        await Promise.allSettled(
          matchingAllocations.map((tc) => removeTeacherFromClass(tc.id))
        );
      }
      toast.success(`Class ${deleteTarget.name} (${deleteTarget.section}) deleted`);
      setDeleteTarget(null);
      await fetchData(true);
    } catch {
      toast.error('Failed to delete class');
    } finally {
      setIsDeleting(false);
    }
  };

  const sourceStudentsCount = sourceClassId
    ? users.filter((u) => u.role === 'student' && !u.isArchived && u.classId === sourceClassId && u.status === 'active').length
    : 0;
  const sourceClassObj = classes.find((c) => c.id === sourceClassId);
  const targetClassObj = classes.find((c) => c.id === targetClassId);
  const isDemote = rolloverDirection === 'demote';

  const duplicateClassExists = useMemo(() => {
    const targetName = resolvedClassName.toLowerCase();
    if (!targetName) return false;
    const targetSection = formData.section.trim().toLowerCase();
    return classes.some(
      (c) =>
        c.id !== editingClass?.id &&
        c.name.trim().toLowerCase() === targetName &&
        c.section.trim().toLowerCase() === targetSection
    );
  }, [classes, editingClass?.id, resolvedClassName, formData.section]);

  const classAllocationMap = useMemo(() => {
    const activeTeachers = users.filter((u) => u.role === 'teacher' && !u.isArchived);
    const map = new Map<string, { teacherNames: string[]; subjectCount: number }>();
    for (const cls of classes) {
      const matching = teacherClasses.filter((tc: any) => {
        const rawClassId = typeof tc.classId === 'object' ? tc.classId?.classId : tc.classId;
        return rawClassId === cls.id;
      });
      const teacherNamesSet = new Set<string>();
      const subjectsSet = new Set<string>();
      for (const tc of matching as any[]) {
        const rawTeacherId = typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId;
        const t = activeTeachers.find((u) => u.id === rawTeacherId || u.schoolId === rawTeacherId);
        if (t?.name) teacherNamesSet.add(t.name);
        if (tc.subject) subjectsSet.add(String(tc.subject));
      }
      map.set(cls.id, {
        teacherNames: Array.from(teacherNamesSet),
        subjectCount: subjectsSet.size,
      });
    }
    return map;
  }, [classes, users, teacherClasses]);

  const studentCountByClassId = useMemo(() => {
    const map = new Map<string, number>();
    for (const u of users) {
      if (u.role === 'student' && !u.isArchived && u.classId) {
        map.set(u.classId, (map.get(u.classId) || 0) + 1);
      }
    }
    return map;
  }, [users]);

  const classKpis = useMemo(() => {
    let totalStudents = 0;
    let totalCapacity = 0;
    for (const cls of classes) {
      totalStudents += studentCountByClassId.get(cls.id) || 0;
      totalCapacity += cls.maxStudents || 30;
    }
    const occupancy = totalCapacity > 0 ? Math.min(100, Math.round((totalStudents / totalCapacity) * 100)) : 0;
    return {
      classCount: classes.length,
      totalStudents,
      totalCapacity,
      occupancy,
    };
  }, [classes, studentCountByClassId]);

  const filteredClasses = useMemo(() => {
    if (!search.trim()) return classes;
    return classes.filter((cls) => {
      const teacherNames = classAllocationMap.get(cls.id)?.teacherNames ?? [];
      return matchesSmartSearch(
        [
          cls.name,
          cls.section,
          `${cls.name} ${cls.section}`,
          `${cls.name}-${cls.section}`,
          ...teacherNames,
        ],
        search
      );
    });
  }, [classes, classAllocationMap, search]);

  const openRolloverModal = (direction: 'promote' | 'demote') => {
    setRolloverDirection(direction);
    if (direction === 'demote') {
      setApplyAnnualCharges(false);
    }
    setIsPromoteOpen(true);
  };

  const canConfirmPromotion =
    Boolean(sourceClassId) &&
    Boolean(targetClassId) &&
    sourceClassId !== targetClassId &&
    sourceStudentsCount > 0 &&
    !isPromoting;

  return (
    <div className="space-y-4 sm:space-y-5 pb-12 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Class Management
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
          <Button
            variant="outline"
            onClick={() => openRolloverModal('promote')}
            className="flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl min-h-[44px] px-4 border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40 text-xs font-semibold"
          >
            <ArrowRightLeft className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Session Rollover</span>
          </Button>
          <Button
            onClick={() => handleOpenModal()}
            className="flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl min-h-[44px] px-5 bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm text-xs font-semibold"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span className="whitespace-nowrap">Add Class</span>
          </Button>
        </div>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <span className="truncate">Classes</span>
            <BookOpen className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
            {isLoading ? '—' : classKpis.classCount}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <span className="truncate">Students</span>
            <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
            {isLoading ? '—' : classKpis.totalStudents}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <span className="truncate">Capacity</span>
            <GraduationCap className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
            {isLoading ? '—' : classKpis.totalCapacity}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <span className="truncate">Occupancy</span>
            <Tag className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          </div>
          <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums">
            {isLoading ? '—' : `${classKpis.occupancy}%`}
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 sm:p-3.5 shadow-sm">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder="Search class or teacher..."
          ariaLabel="Search classes"
          enableShortcut
          showResultCount
          resultCount={filteredClasses.length}
          totalCount={classes.length}
          className="w-full sm:max-w-md"
        />
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-52 rounded-2xl" />
          ))}
        </div>
      ) : filteredClasses.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
          <EmptyState
            icon={BookOpen}
            topic="classes"
            title={search ? 'No matching classes' : 'No classes yet'}
            description={
              search
                ? `No results for "${search}".`
                : 'Add a class to start enrolling students.'
            }
            action={
              search ? (
                <Button variant="outline" onClick={() => setSearch('')} className="min-h-[44px] rounded-xl px-5 text-xs font-semibold">
                  Clear Search
                </Button>
              ) : (
                <Button onClick={() => handleOpenModal()} className="min-h-[44px] rounded-xl px-5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white">
                  <Plus className="h-4 w-4 mr-1.5" /> Add Class
                </Button>
              )
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 sm:gap-4">
          {filteredClasses.map((cls) => {
            const studentCount = studentCountByClassId.get(cls.id) || 0;
            const maxSeats = cls.maxStudents || 30;
            const progressPercentage = Math.min(100, Math.round((studentCount / maxSeats) * 100));
            const alloc = classAllocationMap.get(cls.id) || { teacherNames: [], subjectCount: 0 };
            return (
              <div key={cls.id} className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden hover:shadow-md hover:border-indigo-200 dark:hover:border-slate-700 transition-all flex flex-col justify-between min-w-0">
                <div className="p-4 space-y-3">
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0 flex-1 pt-1">
                      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white flex flex-wrap items-center gap-1.5 leading-snug">
                        <span className="truncate">{cls.name}</span>
                        {cls.section && (
                          <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800">
                            {cls.section}
                          </span>
                        )}
                      </h3>
                    </div>
                    <div className="flex items-center bg-slate-50 rounded-xl border border-slate-200 p-0.5 dark:bg-slate-800/60 dark:border-slate-700 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenModal(cls)}
                        aria-label={`Edit ${cls.name}${cls.section ? ` ${cls.section}` : ''}`}
                        title="Edit"
                        className="h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-white rounded-lg dark:text-slate-400 dark:hover:text-indigo-400 dark:hover:bg-slate-700 transition-colors"
                      >
                        <Edit2 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => requestDelete(cls)}
                        aria-label={`Delete ${cls.name}${cls.section ? ` ${cls.section}` : ''}`}
                        title="Delete"
                        className="h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-white rounded-lg dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-slate-700 transition-colors"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex justify-between items-center text-xs tabular-nums">
                      <span className="flex items-center text-slate-600 dark:text-slate-300 font-medium">
                        <Users className="h-3.5 w-3.5 mr-1.5 text-slate-400 shrink-0" /> Enrolled
                      </span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        {studentCount} / {maxSeats}
                      </span>
                    </div>

                    <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-1.5 rounded-full transition-all ${progressPercentage >= 90 ? 'bg-rose-500' : progressPercentage >= 75 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                        style={{ width: `${progressPercentage}%` }}
                      />
                    </div>

                    <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 p-2.5 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 shrink-0">
                          <GraduationCap className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          Faculty
                        </span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 text-right truncate min-w-0 flex-1">
                          {alloc.teacherNames.length > 0
                            ? alloc.teacherNames.slice(0, 2).join(', ') +
                              (alloc.teacherNames.length > 2 ? ` +${alloc.teacherNames.length - 2}` : '')
                            : 'Unassigned'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 shrink-0">
                          <Tag className="h-3.5 w-3.5 text-violet-500 shrink-0" />
                          Subjects
                        </span>
                        <span className="font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                          {alloc.subjectCount}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>Monthly Fee</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">
                        Rs. {(cls.defaultMonthlyFee ?? 2500).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="px-4 pb-4 grid grid-cols-2 gap-2">
                  <Link
                    to={`/admin/users?classId=${encodeURIComponent(cls.id)}`}
                    className="min-h-[44px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 hover:border-indigo-200 dark:hover:border-indigo-800 text-xs font-semibold text-indigo-600 dark:text-indigo-400 flex items-center justify-center gap-1 transition-colors"
                  >
                    <span className="truncate">Roster</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                  </Link>
                  <Link
                    to={`/admin/student-cards?classId=${encodeURIComponent(cls.id)}`}
                    className="min-h-[44px] px-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1 transition-colors"
                  >
                    <span className="truncate">ID Cards</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Class Form Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingClass ? 'Edit Class' : 'Add Class'}
        maxWidth="md"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="form-label">Class Name</label>
              <select
                required
                value={formData.name}
                onChange={e => {
                  const value = e.target.value;
                  setFormData({ ...formData, name: value });
                  if (value !== OTHER_CLASS_VALUE) {
                    setCustomClassName('');
                  }
                }}
                className="form-select text-base sm:text-sm"
              >
                {CLASS_NAMES.map(n => <option key={n} value={n}>{n}</option>)}
                <option value={OTHER_CLASS_VALUE}>Other (Custom Name)</option>
              </select>
              {formData.name === OTHER_CLASS_VALUE && (
                <input
                  required
                  type="text"
                  value={customClassName}
                  onChange={e => setCustomClassName(e.target.value)}
                  className="form-input mt-2 text-base sm:text-sm"
                  placeholder="e.g. 9th, 10th, O-Level"
                />
              )}
            </div>
            <div>
              <label className="form-label">Section</label>
              <select
                required
                value={formData.section}
                onChange={e => setFormData({ ...formData, section: e.target.value })}
                className="form-select text-base sm:text-sm"
              >
                {SECTIONS.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>

          {duplicateClassExists && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                <strong>{resolvedClassName} ({formData.section})</strong> already exists. Choose another section.
              </p>
            </div>
          )}

          <div>
            <label className="form-label">Max Capacity ({MIN_CLASS_CAPACITY}–{MAX_CLASS_CAPACITY})</label>
            <input
              required
              type="number"
              min={MIN_CLASS_CAPACITY}
              max={MAX_CLASS_CAPACITY}
              value={formData.maxStudents}
              onChange={e => setFormData({ ...formData, maxStudents: e.target.value })}
              className="form-input text-base sm:text-sm tabular-nums"
              placeholder="30"
            />
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 space-y-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
              Fee Defaults
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Monthly (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={formData.defaultMonthlyFee}
                  onChange={e => setFormData({ ...formData, defaultMonthlyFee: e.target.value })}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="2500"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Admission (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={formData.defaultAdmissionFee}
                  onChange={e => setFormData({ ...formData, defaultAdmissionFee: e.target.value })}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="3000"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Annual (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={formData.defaultAnnualCharges}
                  onChange={e => setFormData({ ...formData, defaultAnnualCharges: e.target.value })}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="2000"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Other (Rs)</label>
                <input
                  type="number"
                  min="0"
                  value={formData.defaultOtherCharges}
                  onChange={e => setFormData({ ...formData, defaultOtherCharges: e.target.value })}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="0"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Due Day (1–28)</label>
                <input
                  type="number"
                  min="1"
                  max="28"
                  value={formData.dueDayOfMonth}
                  onChange={e => setFormData({ ...formData, dueDayOfMonth: e.target.value })}
                  onBlur={() => {
                    const clamped = Math.min(28, Math.max(1, parseInt(formData.dueDayOfMonth, 10) || 8));
                    setFormData(prev => ({ ...prev, dueDayOfMonth: String(clamped) }));
                  }}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="8"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">
                  Late Fine (Rs)
                </label>
                <input
                  type="number"
                  min="0"
                  value={formData.defaultLateFine}
                  onChange={e => setFormData({ ...formData, defaultLateFine: e.target.value })}
                  aria-label={`Late fine after day ${Math.min(28, Math.max(1, parseInt(formData.dueDayOfMonth, 10) || 8))}`}
                  className="form-input min-h-[44px] h-11 text-base sm:text-sm tabular-nums"
                  placeholder="300"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="outline" onClick={() => setIsModalOpen(false)} className="rounded-xl min-h-[44px] h-11 px-5 text-xs font-semibold">
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving || duplicateClassExists} className="rounded-xl min-h-[44px] h-11 px-6 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold shadow-sm">
              {isSaving ? 'Saving...' : 'Save Class'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Confirmation Modal */}
      <AppModal
        isOpen={!!deleteTarget}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete Class"
        maxWidth="sm"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p>
                  Delete <span className="font-bold">{deleteTarget.name} ({deleteTarget.section})</span>? This cannot be undone.
                </p>
                {(classAllocationMap.get(deleteTarget.id)?.subjectCount || 0) > 0 && (
                  <p className="font-semibold">
                    Teacher allocations will be unlinked.
                  </p>
                )}
              </div>
            </div>
            {deleteImpact.loading ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
                Checking linked records...
              </p>
            ) : (deleteImpact.attendanceCount > 0 || deleteImpact.examCount > 0 || deleteImpact.homeworkCount > 0) && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 space-y-2 text-xs text-amber-900 dark:text-amber-200">
                <p className="font-bold">Linked Records</p>
                <ul className="list-disc pl-4 space-y-0.5 tabular-nums">
                  <li>{deleteImpact.attendanceCount} attendance</li>
                  <li>{deleteImpact.examCount} exams</li>
                  <li>{deleteImpact.homeworkCount} homework</li>
                </ul>
                <label className="flex items-start gap-2 pt-2 border-t border-amber-200 dark:border-amber-800 cursor-pointer font-semibold min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={confirmLinkedDelete}
                    onChange={(e) => setConfirmLinkedDelete(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500 shrink-0"
                  />
                  <span>Delete anyway (clears active class link).</span>
                </label>
              </div>
            )}
            <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <span>Capacity</span>
                <span className="font-bold text-slate-900 dark:text-white">{deleteTarget.maxStudents}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Monthly Fee</span>
                <span className="font-bold text-slate-900 dark:text-white">Rs. {(deleteTarget.defaultMonthlyFee ?? 2500).toLocaleString()}</span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="outline" disabled={isDeleting} onClick={() => setDeleteTarget(null)} className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold">
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  isDeleting ||
                  deleteImpact.loading ||
                  ((deleteImpact.attendanceCount > 0 || deleteImpact.examCount > 0 || deleteImpact.homeworkCount > 0) &&
                    !confirmLinkedDelete)
                }
                onClick={confirmDelete}
                className="min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold"
              >
                {isDeleting ? 'Deleting...' : 'Delete Class'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Session Rollover Modal */}
      <AppModal
        isOpen={isPromoteOpen}
        onClose={() => setIsPromoteOpen(false)}
        title={isDemote ? 'Demote Class' : 'Promote Class'}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setRolloverDirection('promote')}
              className={`flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-bold transition-all ${
                !isDemote
                  ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-sm border border-emerald-200 dark:border-emerald-800'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" /> Promote
            </button>
            <button
              type="button"
              onClick={() => {
                setRolloverDirection('demote');
                setApplyAnnualCharges(false);
              }}
              className={`flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-bold transition-all ${
                isDemote
                  ? 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-300 shadow-sm border border-amber-200 dark:border-amber-800'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <ArrowDownRight className="h-3.5 w-3.5 shrink-0" /> Demote
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <label className="form-label">From</label>
              <select value={sourceClassId} onChange={(e) => setSourceClassId(e.target.value)} className="form-select text-base sm:text-sm">
                <option value="">Select class...</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.section})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label">To</label>
              <select value={targetClassId} onChange={(e) => setTargetClassId(e.target.value)} className="form-select text-base sm:text-sm">
                <option value="">Select class...</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.section})</option>
                ))}
              </select>
            </div>

            {sourceClassId && (
              <div
                className={
                  sourceStudentsCount > 0
                    ? isDemote
                      ? 'p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 font-medium tabular-nums'
                      : 'p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 font-medium tabular-nums'
                    : 'p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 font-medium'
                }
              >
                {sourceStudentsCount > 0 ? (
                  <>
                    <strong>{sourceStudentsCount}</strong> active student{sourceStudentsCount === 1 ? '' : 's'}:{' '}
                    <strong>{sourceClassObj?.name} ({sourceClassObj?.section})</strong>
                    {targetClassObj && targetClassId !== sourceClassId
                      ? ` → ${targetClassObj.name} (${targetClassObj.section})`
                      : ''}
                  </>
                ) : (
                  <>No active students in {sourceClassObj?.name} ({sourceClassObj?.section}).</>
                )}
              </div>
            )}

            {isDemote ? (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Annual charges are skipped on demotion.
              </p>
            ) : (
              <>
                <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer min-h-[44px]">
                  <input type="checkbox" checked={applyAnnualCharges} onChange={(e) => setApplyAnnualCharges(e.target.checked)} className="h-4 w-4 rounded shrink-0" />
                  Add annual charges challan
                </label>
                {applyAnnualCharges && (
                  <div>
                    <label className="form-label">Amount (Rs)</label>
                    <input type="number" min="0" value={annualChargeAmount} onChange={(e) => setAnnualChargeAmount(e.target.value)} className="form-input text-base sm:text-sm tabular-nums" />
                  </div>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="outline" onClick={() => setIsPromoteOpen(false)} className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold">
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!canConfirmPromotion}
              onClick={async () => {
                if (!sourceClassId || !targetClassId || sourceClassId === targetClassId) {
                  toast.error('Select distinct source and target classes.');
                  return;
                }
                if (sourceStudentsCount === 0) {
                  toast.error('No active students in source class.');
                  return;
                }
                try {
                  setIsPromoting(true);
                  const count = await bulkPromoteClassWithRollover({
                    sourceClassId,
                    targetClassId,
                    direction: rolloverDirection,
                    applyAnnualCharges: isDemote ? false : applyAnnualCharges,
                    annualChargeAmount: isDemote ? 0 : Math.max(0, Number(annualChargeAmount) || 0),
                    recordedBy: user?.name || 'Admin',
                  });
                  toast.success(
                    isDemote
                      ? `Demoted ${count} student${count === 1 ? '' : 's'}.`
                      : `Promoted ${count} student${count === 1 ? '' : 's'}.`
                  );
                  setIsPromoteOpen(false);
                  void fetchData(true);
                } catch {
                  toast.error(isDemote ? 'Demotion failed.' : 'Promotion failed.');
                } finally {
                  setIsPromoting(false);
                }
              }}
              className={`min-h-[44px] h-11 px-5 rounded-xl text-white text-xs font-bold disabled:opacity-50 ${
                isDemote ? 'bg-amber-600 hover:bg-amber-500' : 'bg-emerald-600 hover:bg-emerald-500'
              }`}
            >
              {isPromoting
                ? isDemote
                  ? 'Demoting...'
                  : 'Promoting...'
                : isDemote
                  ? `Confirm Demote (${sourceStudentsCount})`
                  : `Confirm Promote (${sourceStudentsCount})`}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
