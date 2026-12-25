import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { User, Class, TeacherClass } from '../../types';
import {
  getAllUsers,
  getAllClasses,
  getAllTeacherClasses,
  assignTeacherToClass,
  removeTeacherFromClass,
  updateUser,
} from '../../lib/api';
import { BLS_OFFICIAL_SUBJECTS } from '@/lib/constants';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { Skeleton, TableSkeleton } from '../../components/ui/SkeletonLoader';
import {
  Plus,
  Trash2,
  AlertCircle,
  BookOpen,
  Tag,
  AlertTriangle,
  Users,
  GraduationCap,
  Layers,
  LayoutGrid,
  Table2,
  Check,
  X,
  UserCheck,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { buildUserSearchFields, smartSearchFilter } from '@/lib/search/smartSearch';

interface AssignmentRow {
  id: string;
  teacherId: string;
  teacherName: string;
  teacherSchoolId: string;
  classId: string;
  className: string;
  subject: string;
}

type ViewMode = 'faculty' | 'table';

function extractRefId(raw: unknown, key: 'teacherId' | 'classId'): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const val = (raw as Record<string, unknown>)[key];
    if (typeof val === 'string') return val;
  }
  return '';
}

function formatClassLabel(cls: Class | undefined): string {
  if (!cls) return 'Unassigned Class';
  const section = (cls.section || '').trim();
  return section ? `${cls.name} (${section})` : cls.name;
}

function getInitials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TeacherAssignment() {
  const [teachers, setTeachers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [assignments, setAssignments] = useState<TeacherClass[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Layout / View Mode
  const [viewMode, setViewMode] = useState<ViewMode>('faculty');
  const [facultySearch, setFacultySearch] = useState('');
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(false);

  // Assignment Modal State
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [teacherSearch, setTeacherSearch] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('');
  const [customSubjectInput, setCustomSubjectInput] = useState('');
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [classSearch, setClassSearch] = useState('');

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<AssignmentRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const hasLoadedRef = useRef(false);
  const submitLockRef = useRef(false);
  const deleteLockRef = useRef(false);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchData = useCallback(async (silent = false) => {
    if (!silent && !hasLoadedRef.current) {
      setIsLoading(true);
    }
    try {
      const [u, c, a] = await Promise.all([
        getAllUsers(),
        getAllClasses(),
        getAllTeacherClasses(),
      ]);
      const activeUsers = u.filter((user) => !user.isArchived);
      setAllUsers(activeUsers);
      setTeachers(activeUsers.filter((user) => user.role === 'teacher'));
      setClasses(c);
      setAssignments(a);
      setLoadError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load assignment records';
      setLoadError(msg);
      if (!silent) toast.error(msg);
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const scheduleSilentRefresh = useCallback(() => {
    if (silentRefreshTimerRef.current) {
      clearTimeout(silentRefreshTimerRef.current);
    }
    silentRefreshTimerRef.current = setTimeout(() => {
      silentRefreshTimerRef.current = null;
      void fetchData(true);
    }, 150);
  }, [fetchData]);

  useEffect(() => {
    return () => {
      if (silentRefreshTimerRef.current) {
        clearTimeout(silentRefreshTimerRef.current);
      }
    };
  }, []);

  useEventListener(EVENTS.USER_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.CLASS_CHANGE, scheduleSilentRefresh);

  // Precomputed maps for O(1) lookups
  const studentCountByClass = useMemo(() => {
    const map = new Map<string, number>();
    for (const u of allUsers) {
      if (u.role === 'student' && !u.isArchived && u.classId) {
        map.set(u.classId, (map.get(u.classId) || 0) + 1);
      }
    }
    return map;
  }, [allUsers]);

  const classById = useMemo(() => {
    const map = new Map<string, Class>();
    for (const cls of classes) map.set(cls.id, cls);
    return map;
  }, [classes]);

  const assignmentRows: AssignmentRow[] = useMemo(() => {
    return assignments.map((a) => {
      const rawTeacherId = extractRefId(a.teacherId, 'teacherId');
      const rawClassId = extractRefId(a.classId, 'classId');
      const teacher = teachers.find((t) => t.id === rawTeacherId || t.schoolId === rawTeacherId);
      const cls = classById.get(rawClassId);
      return {
        id: a.id,
        teacherId: rawTeacherId,
        teacherName: teacher?.name || 'Unknown Faculty',
        teacherSchoolId: teacher?.schoolId || '—',
        classId: rawClassId,
        className: formatClassLabel(cls),
        subject: a.subject || 'All Subjects',
      };
    });
  }, [assignments, teachers, classById]);

  const assignmentsByTeacherId = useMemo(() => {
    const map = new Map<string, AssignmentRow[]>();
    for (const row of assignmentRows) {
      const list = map.get(row.teacherId) || [];
      list.push(row);
      map.set(row.teacherId, list);
    }
    return map;
  }, [assignmentRows]);

  // Executive KPIs
  const kpis = useMemo(() => {
    const assignedTeacherSet = new Set<string>();
    const coveredClassSet = new Set<string>();
    const subjectSet = new Set<string>();

    for (const row of assignmentRows) {
      if (row.teacherId) assignedTeacherSet.add(row.teacherId);
      if (row.classId && classById.has(row.classId)) coveredClassSet.add(row.classId);
      if (row.subject) subjectSet.add(row.subject);
    }

    const activeTeachersCount = teachers.length;
    const assignedTeachersCount = teachers.filter((t) =>
      assignedTeacherSet.has(t.id) || (t.schoolId ? assignedTeacherSet.has(t.schoolId) : false)
    ).length;
    const unassignedTeachersCount = Math.max(0, activeTeachersCount - assignedTeachersCount);

    return {
      totalAssignments: assignmentRows.length,
      activeTeachersCount,
      assignedTeachersCount,
      unassignedTeachersCount,
      coveredClassesCount: coveredClassSet.size,
      totalClassesCount: classes.length,
      subjectsCount: subjectSet.size,
    };
  }, [assignmentRows, teachers, classes.length, classById]);

  // Modal helpers
  const selectedTeacher = teachers.find((t) => t.id === selectedTeacherId);
  const teacherSubjects: string[] = selectedTeacher?.subjects || [];
  const selectableSubjects = useMemo(
    () => Array.from(new Set([...teacherSubjects, ...BLS_OFFICIAL_SUBJECTS])),
    [teacherSubjects]
  );

  const filteredModalTeachers = useMemo(
    () => smartSearchFilter(teachers, teacherSearch, (t) => buildUserSearchFields(t)),
    [teachers, teacherSearch]
  );

  const filteredTargetClasses = useMemo(
    () =>
      smartSearchFilter(classes, classSearch, (cls) => [
        cls.name,
        cls.section || '',
        formatClassLabel(cls),
      ]),
    [classes, classSearch]
  );

  const isPairAlreadyAssigned = useCallback(
    (teacherId: string, classId: string, subject: string) =>
      assignmentRows.some(
        (r) =>
          r.teacherId === teacherId &&
          r.classId === classId &&
          r.subject.trim().toLowerCase() === subject.trim().toLowerCase()
      ),
    [assignmentRows]
  );

  const unassignedClassIdsForSelection = useMemo(() => {
    if (!selectedTeacherId || !selectedSubject) return [];
    return filteredTargetClasses
      .filter((cls) => !isPairAlreadyAssigned(selectedTeacherId, cls.id, selectedSubject))
      .map((c) => c.id);
  }, [filteredTargetClasses, selectedTeacherId, selectedSubject, isPairAlreadyAssigned]);

  const openAssignModal = (presetTeacherId?: string) => {
    setSelectedTeacherId(presetTeacherId || '');
    setTeacherSearch('');
    setSelectedSubject('');
    setCustomSubjectInput('');
    setSelectedClassIds([]);
    setClassSearch('');
    setIsAssignModalOpen(true);
  };

  const closeAssignModal = () => {
    if (isSubmitting) return;
    setIsAssignModalOpen(false);
  };

  const handleTeacherSelect = (id: string) => {
    setSelectedTeacherId(id);
    setSelectedSubject('');
    setSelectedClassIds([]);
    setClassSearch('');
  };

  const handleSubjectSelect = (subject: string) => {
    setSelectedSubject(subject);
    setSelectedClassIds([]);
  };

  const handleAddCustomSubject = () => {
    const clean = customSubjectInput.trim();
    if (!clean) return;
    setSelectedSubject(clean);
    setCustomSubjectInput('');
    setSelectedClassIds([]);
  };

  const toggleClass = (classId: string) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    if (!selectedTeacherId || !selectedSubject || selectedClassIds.length === 0) {
      toast.error('Please select a teacher, subject, and at least one class.');
      return;
    }

    const toCreate = selectedClassIds.filter(
      (cid) => !isPairAlreadyAssigned(selectedTeacherId, cid, selectedSubject)
    );
    if (toCreate.length === 0) {
      toast.info('All selected classes are already assigned for this subject.');
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      if (selectedTeacher && !teacherSubjects.includes(selectedSubject)) {
        await updateUser(selectedTeacher.id, {
          subjects: [...teacherSubjects, selectedSubject],
        });
      }
      const results = await Promise.allSettled(
        toCreate.map((classId) =>
          assignTeacherToClass(selectedTeacherId, classId, selectedSubject)
        )
      );
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      const failCount = results.length - okCount;

      if (okCount > 0 && failCount === 0) {
        toast.success(
          `Assigned ${selectedTeacher?.name || 'teacher'} to ${okCount} class${okCount === 1 ? '' : 'es'} for ${selectedSubject}.`
        );
        setIsAssignModalOpen(false);
      } else if (okCount > 0 && failCount > 0) {
        toast.warning(
          `Assigned ${okCount} class(es); ${failCount} failed. Please check and retry.`
        );
      } else {
        toast.error('Failed to save assignments. Please try again.');
      }
      await fetchData(true);
    } catch {
      toast.error('Failed to save assignments');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const confirmRemove = async () => {
    if (!deleteTarget || deleteLockRef.current) return;
    deleteLockRef.current = true;
    setIsDeleting(true);
    try {
      await removeTeacherFromClass(deleteTarget.id);
      toast.success('Assignment removed');
      setDeleteTarget(null);
      const a = await getAllTeacherClasses();
      setAssignments(a);
    } catch {
      toast.error('Failed to remove assignment');
    } finally {
      deleteLockRef.current = false;
      setIsDeleting(false);
    }
  };

  // Faculty card filtering
  const visibleFaculty = useMemo(() => {
    const searched = smartSearchFilter(teachers, facultySearch, (t) => {
      const assigned = assignmentsByTeacherId.get(t.id) || [];
      return [
        ...buildUserSearchFields(t),
        ...assigned.map((r) => r.className),
        ...assigned.map((r) => r.subject),
      ];
    });
    if (!showUnassignedOnly) return searched;
    return searched.filter((t) => {
      const byId = assignmentsByTeacherId.get(t.id) || [];
      const bySchoolId = t.schoolId ? assignmentsByTeacherId.get(t.schoolId) || [] : [];
      return byId.length + bySchoolId.length === 0;
    });
  }, [teachers, facultySearch, showUnassignedOnly, assignmentsByTeacherId]);

  // Unique DataTable filters
  const uniqueSubjects = useMemo(
    () => Array.from(new Set(assignmentRows.map((a) => a.subject))).filter(Boolean),
    [assignmentRows]
  );
  const uniqueFaculty = useMemo(
    () => Array.from(new Set(assignmentRows.map((a) => a.teacherName))).filter(Boolean),
    [assignmentRows]
  );
  const uniqueClassrooms = useMemo(
    () => Array.from(new Set(assignmentRows.map((a) => a.className))).filter(Boolean),
    [assignmentRows]
  );

  const columns: Column<AssignmentRow>[] = [
    {
      header: 'Faculty Member',
      accessorKey: 'teacherName',
      sortable: true,
      className: 'min-w-[180px]',
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold text-xs border border-indigo-200/70 dark:border-indigo-800/70 shrink-0">
            {getInitials(row.teacherName)}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">
              {row.teacherName}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 truncate">
              {row.teacherSchoolId}
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Classroom',
      accessorKey: 'className',
      sortable: true,
      className: 'min-w-[140px] whitespace-nowrap',
      cell: (row) => (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 text-xs font-semibold rounded-lg border border-sky-200/80 dark:border-sky-800/70">
          <BookOpen className="h-3 w-3 shrink-0" />
          <span>{row.className}</span>
        </span>
      ),
    },
    {
      header: 'Subject',
      accessorKey: 'subject',
      sortable: true,
      className: 'min-w-[140px] whitespace-nowrap',
      cell: (row) => (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 text-xs font-medium rounded-lg border border-purple-200/80 dark:border-purple-800/70">
          <Tag className="h-3 w-3 shrink-0" />
          <span>{row.subject}</span>
        </span>
      ),
    },
    {
      header: 'Action',
      className: 'text-right whitespace-nowrap w-[80px]',
      cell: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setDeleteTarget(row)}
          aria-label={`Remove ${row.teacherName} from ${row.className} ${row.subject}`}
          className="h-10 w-10 min-h-[40px] min-w-[40px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
          title="Remove assignment"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-5 pb-12">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-[88px] rounded-2xl" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-12 min-w-0">
      {/* Executive Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Teacher Assignments
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800 tabular-nums">
              {kpis.totalAssignments} active
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Map faculty members to classes and subjects.
          </p>
        </div>

        <Button
          type="button"
          onClick={() => openAssignModal()}
          className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>Assign Teacher</span>
        </Button>
      </div>

      {/* Load Error Banner */}
      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rose-900 dark:text-rose-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span className="truncate">{loadError}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void fetchData()}
            className="min-h-[38px] text-xs border-rose-300 dark:border-rose-700 shrink-0 w-fit"
          >
            Retry
          </Button>
        </div>
      )}

      {/* Responsive 4-Card KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <button
          type="button"
          onClick={() => {
            setViewMode('table');
            setShowUnassignedOnly(false);
          }}
          className={cn(
            'text-left rounded-2xl border p-3.5 sm:p-4 transition-all bg-white dark:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
            viewMode === 'table'
              ? 'border-indigo-400 dark:border-indigo-600 shadow-sm'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Assignments
            </span>
            <Layers className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-1.5 tabular-nums">
            {kpis.totalAssignments}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('faculty');
            setShowUnassignedOnly(false);
          }}
          className={cn(
            'text-left rounded-2xl border p-3.5 sm:p-4 transition-all bg-white dark:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
            viewMode === 'faculty' && !showUnassignedOnly
              ? 'border-emerald-400 dark:border-emerald-600 shadow-sm'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Active Faculty
            </span>
            <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-1.5 tabular-nums">
            {kpis.assignedTeachersCount}
            <span className="text-sm font-semibold text-slate-400 dark:text-slate-500">
              /{kpis.activeTeachersCount}
            </span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('faculty');
            setShowUnassignedOnly((prev) => !prev);
          }}
          className={cn(
            'text-left rounded-2xl border p-3.5 sm:p-4 transition-all bg-white dark:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
            showUnassignedOnly
              ? 'border-amber-400 dark:border-amber-600 bg-amber-50/40 dark:bg-amber-950/20 shadow-sm'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Unassigned
            </span>
            <Users className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          </div>
          <p
            className={cn(
              'text-xl sm:text-2xl font-extrabold mt-1.5 tabular-nums',
              kpis.unassignedTeachersCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-900 dark:text-white'
            )}
          >
            {kpis.unassignedTeachersCount}
          </p>
        </button>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Classes Covered
            </span>
            <GraduationCap className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
          </div>
          <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-1.5 tabular-nums">
            {kpis.coveredClassesCount}
            <span className="text-sm font-semibold text-slate-400 dark:text-slate-500">
              /{kpis.totalClassesCount}
            </span>
          </p>
        </div>
      </div>

      {/* View Switcher & Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Assignment view mode"
          className="inline-grid grid-cols-2 sm:inline-flex gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 w-full sm:w-fit"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'faculty'}
            onClick={() => setViewMode('faculty')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap',
              viewMode === 'faculty'
                ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
            <span>By Faculty</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'table'}
            onClick={() => setViewMode('table')}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap',
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <Table2 className="h-3.5 w-3.5 shrink-0" />
            <span>All Assignments</span>
          </button>
        </div>

        {viewMode === 'faculty' && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full md:w-auto">
            <SearchBar
              value={facultySearch}
              onChange={setFacultySearch}
              placeholder="Search teacher, class, or subject..."
              ariaLabel="Search faculty cards"
              clearOnEscape
              showResultCount
              resultCount={visibleFaculty.length}
              totalCount={teachers.length}
              className="w-full sm:w-72"
            />
            {showUnassignedOnly && (
              <button
                type="button"
                onClick={() => setShowUnassignedOnly(false)}
                className="inline-flex items-center justify-center gap-1 min-h-[40px] px-3 rounded-xl bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-xs font-bold shrink-0"
              >
                <span>Unassigned Only</span>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main Content */}
      {viewMode === 'faculty' ? (
        visibleFaculty.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-8 sm:p-12 text-center space-y-3">
            <div className="h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
              <Users className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-bold text-slate-900 dark:text-white">
                {teachers.length === 0
                  ? 'No teachers registered yet'
                  : showUnassignedOnly
                    ? 'All faculty members are assigned'
                    : 'No matching teachers found'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {teachers.length === 0
                  ? 'Add teachers from Manage Users first to assign classes.'
                  : showUnassignedOnly
                    ? 'Every active teacher has at least one classroom assignment.'
                    : 'Try clearing your search filter.'}
              </p>
            </div>
            {(showUnassignedOnly || facultySearch.trim()) && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setShowUnassignedOnly(false);
                  setFacultySearch('');
                }}
                className="min-h-[40px] rounded-xl text-xs font-semibold"
              >
                Clear Filters
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3.5">
            {visibleFaculty.map((teacher) => {
              const directRows = assignmentsByTeacherId.get(teacher.id) || [];
              const altRows =
                teacher.schoolId && teacher.schoolId !== teacher.id
                  ? assignmentsByTeacherId.get(teacher.schoolId) || []
                  : [];
              const teacherRows = Array.from(
                new Map([...directRows, ...altRows].map((r) => [r.id, r])).values()
              );
              const isUnassigned = teacherRows.length === 0;

              return (
                <div
                  key={teacher.id}
                  className={cn(
                    'bg-white dark:bg-slate-900 rounded-2xl border p-4 flex flex-col gap-3 transition-shadow hover:shadow-sm min-w-0',
                    isUnassigned
                      ? 'border-amber-200/80 dark:border-amber-800/60'
                      : 'border-slate-200/80 dark:border-slate-800'
                  )}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2.5 min-w-0">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        className={cn(
                          'h-11 w-11 rounded-xl flex items-center justify-center font-extrabold text-xs border shrink-0',
                          isUnassigned
                            ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-200/80 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800/70'
                        )}
                      >
                        {getInitials(teacher.name)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {teacher.name}
                        </h3>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className="font-mono">{teacher.schoolId || '—'}</span>
                          <span aria-hidden="true">&middot;</span>
                          <span className="tabular-nums font-medium">
                            {teacherRows.length} {teacherRows.length === 1 ? 'class' : 'classes'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openAssignModal(teacher.id)}
                      className="min-h-[38px] px-3 rounded-xl text-xs font-bold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5 mr-1 shrink-0" />
                      <span>Assign</span>
                    </Button>
                  </div>

                  {/* Assignment Chips */}
                  <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex-1">
                    {isUnassigned ? (
                      <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/25 rounded-xl px-3 py-2 border border-dashed border-amber-200 dark:border-amber-800/60">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>No classes assigned yet</span>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {teacherRows.map((row) => (
                          <div
                            key={row.id}
                            className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 text-[11px] max-w-full"
                          >
                            <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                              {row.className}
                            </span>
                            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                              &bull;
                            </span>
                            <span className="text-purple-700 dark:text-purple-300 font-medium truncate">
                              {row.subject}
                            </span>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(row)}
                              aria-label={`Remove ${teacher.name} from ${row.className} ${row.subject}`}
                              title="Remove assignment"
                              className="h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors shrink-0"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="min-w-0">
          <DataTable
            data={assignmentRows}
            columns={columns}
            searchPlaceholder="Search assignments by teacher, class, or subject..."
            searchKeys={['teacherName', 'className', 'subject', 'teacherSchoolId']}
            exportFilename="faculty_teacher_assignments"
            pageSize={12}
            mobileCardRender={(row) => (
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center justify-center border border-indigo-200/70 dark:border-indigo-800/70 shrink-0">
                      {getInitials(row.teacherName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {row.teacherName}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {row.teacherSchoolId}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setDeleteTarget(row)}
                    aria-label={`Remove ${row.teacherName} from ${row.className} ${row.subject}`}
                    className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/70 text-[11px] font-semibold">
                    <BookOpen className="h-3 w-3 shrink-0" />
                    {row.className}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200/80 dark:border-purple-800/70 text-[11px] font-medium">
                    <Tag className="h-3 w-3 shrink-0" />
                    {row.subject}
                  </span>
                </div>
              </div>
            )}
            filters={[
              {
                key: 'teacherName',
                label: 'Faculty',
                options: uniqueFaculty.map((f) => ({ label: f, value: f })),
              },
              {
                key: 'className',
                label: 'Classroom',
                options: uniqueClassrooms.map((c) => ({ label: c, value: c })),
              },
              {
                key: 'subject',
                label: 'Subject',
                options: uniqueSubjects.map((s) => ({ label: s, value: s })),
              },
            ]}
          />
        </div>
      )}

      {/* 3-Step Assignment Modal Wizard */}
      <AppModal
        isOpen={isAssignModalOpen}
        onClose={closeAssignModal}
        title="Assign Teacher to Classes"
        subtitle="Select a faculty member, subject, and one or more target classrooms"
        maxWidth="2xl"
      >
        <form onSubmit={handleAssign} className="space-y-5">
          {/* Step 1: Teacher */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                <span className="h-5 w-5 rounded-full bg-indigo-600 text-white text-[10px] inline-flex items-center justify-center font-extrabold shrink-0">
                  1
                </span>
                Faculty Member *
              </label>
              {selectedTeacher && (
                <button
                  type="button"
                  onClick={() => handleTeacherSelect('')}
                  className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline min-h-[32px] px-1"
                >
                  Change Teacher
                </button>
              )}
            </div>

            {selectedTeacher ? (
              <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-800 flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-indigo-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                  {getInitials(selectedTeacher.name)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    {selectedTeacher.name}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 font-mono truncate">
                    {selectedTeacher.schoolId || '—'}
                    {teacherSubjects.length > 0 ? ` · ${teacherSubjects.join(', ')}` : ' · No subjects yet'}
                  </p>
                </div>
                <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              </div>
            ) : (
              <>
                <SearchBar
                  value={teacherSearch}
                  onChange={setTeacherSearch}
                  placeholder="Search teacher by name or ID..."
                  ariaLabel="Search faculty to assign"
                  clearOnEscape
                  showResultCount
                  resultCount={filteredModalTeachers.length}
                  totalCount={teachers.length}
                />
                {filteredModalTeachers.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                    No matching faculty members found.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
                    {filteredModalTeachers.map((t) => {
                      const count = (assignmentsByTeacherId.get(t.id) || []).length;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleTeacherSelect(t.id)}
                          className="text-left p-2.5 min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-400 dark:hover:border-indigo-600 hover:bg-indigo-50/40 dark:hover:bg-indigo-950/30 transition-all flex items-center gap-2.5 min-w-0"
                        >
                          <div className="h-9 w-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center shrink-0">
                            {getInitials(t.name)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {t.name}
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate tabular-nums">
                              {t.schoolId || '—'} · {count} assigned
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Step 2: Subject */}
          {selectedTeacher && (
            <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  <span className="h-5 w-5 rounded-full bg-indigo-600 text-white text-[10px] inline-flex items-center justify-center font-extrabold shrink-0">
                    2
                  </span>
                  Subject *
                </label>
                {selectedSubject && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300 border border-purple-200 dark:border-purple-800 text-[11px] font-bold">
                    <Sparkles className="h-3 w-3" />
                    {selectedSubject}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {selectableSubjects.map((sub) => {
                  const isConfigured = teacherSubjects.includes(sub);
                  const active = selectedSubject === sub;
                  return (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => handleSubjectSelect(sub)}
                      className={cn(
                        'px-3 py-2 min-h-[40px] rounded-xl text-xs font-semibold border transition-colors',
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : isConfigured
                            ? 'bg-indigo-50/70 dark:bg-indigo-950/35 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100/80'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                      )}
                    >
                      {sub}
                    </button>
                  );
                })}
              </div>

              {/* Quick Custom Subject */}
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  value={customSubjectInput}
                  onChange={(e) => setCustomSubjectInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomSubject();
                    }
                  }}
                  placeholder="Or type a custom subject (e.g. Robotics)"
                  className="flex-1 min-w-0 min-h-[40px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!customSubjectInput.trim()}
                  onClick={handleAddCustomSubject}
                  className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold shrink-0"
                >
                  Use
                </Button>
              </div>
            </div>
          )}

          {/* Step 3: Target Classes */}
          {selectedTeacher && selectedSubject && (
            <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  <span className="h-5 w-5 rounded-full bg-indigo-600 text-white text-[10px] inline-flex items-center justify-center font-extrabold shrink-0">
                    3
                  </span>
                  Target Classrooms *
                </label>
                <div className="flex items-center gap-2 shrink-0">
                  {unassignedClassIdsForSelection.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const allSelected = unassignedClassIdsForSelection.every((id) =>
                          selectedClassIds.includes(id)
                        );
                        setSelectedClassIds(allSelected ? [] : unassignedClassIdsForSelection);
                      }}
                      className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline min-h-[32px] px-1"
                    >
                      {unassignedClassIdsForSelection.every((id) => selectedClassIds.includes(id))
                        ? 'Clear Selection'
                        : `Select Unassigned (${unassignedClassIdsForSelection.length})`}
                    </button>
                  )}
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                    {selectedClassIds.length} Selected
                  </span>
                </div>
              </div>

              <SearchBar
                value={classSearch}
                onChange={setClassSearch}
                placeholder="Filter classrooms..."
                ariaLabel="Filter target classrooms"
                clearOnEscape
                showResultCount
                resultCount={filteredTargetClasses.length}
                totalCount={classes.length}
              />

              {filteredTargetClasses.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">
                  No classrooms match &ldquo;{classSearch}&rdquo;.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-0.5">
                  {filteredTargetClasses.map((cls) => {
                    const alreadyAssigned = isPairAlreadyAssigned(
                      selectedTeacherId,
                      cls.id,
                      selectedSubject
                    );
                    const isChecked = selectedClassIds.includes(cls.id);
                    const studentCount = studentCountByClass.get(cls.id) || 0;

                    return (
                      <label
                        key={cls.id}
                        className={cn(
                          'flex items-center justify-between gap-2 px-3 py-2.5 min-h-[46px] rounded-xl border text-xs transition-colors',
                          alreadyAssigned
                            ? 'bg-slate-100/70 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 opacity-60 cursor-not-allowed'
                            : isChecked
                              ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-400 dark:border-indigo-700 text-indigo-800 dark:text-indigo-200 font-semibold cursor-pointer'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer'
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            disabled={alreadyAssigned}
                            checked={isChecked}
                            onChange={() => toggleClass(cls.id)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4 shrink-0"
                          />
                          <span className="truncate">{formatClassLabel(cls)}</span>
                        </div>
                        {alreadyAssigned ? (
                          <span className="text-[10px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 rounded-md font-bold shrink-0">
                            Assigned
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                            {studentCount} std
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Modal Actions */}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={closeAssignModal}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                isSubmitting ||
                !selectedTeacherId ||
                !selectedSubject ||
                selectedClassIds.length === 0
              }
              className="min-h-[44px] w-full sm:w-auto px-6 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm disabled:opacity-40"
            >
              <Plus className="h-4 w-4 mr-1.5 shrink-0" />
              {isSubmitting
                ? 'Assigning...'
                : selectedClassIds.length > 0
                  ? `Assign ${selectedClassIds.length} Class${selectedClassIds.length === 1 ? '' : 'es'}`
                  : 'Assign Classes'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Confirmation Modal */}
      <AppModal
        isOpen={!!deleteTarget}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Remove Faculty Assignment"
        subtitle="Confirm unlinking teacher from classroom subject"
        maxWidth="sm"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                Remove <span className="font-bold">{deleteTarget.teacherName}</span> from{' '}
                <span className="font-bold">{deleteTarget.className}</span> ({deleteTarget.subject})?
              </p>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] w-full sm:w-auto rounded-xl px-4 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeleting}
                onClick={() => void confirmRemove()}
                className="min-h-[44px] w-full sm:w-auto rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                {isDeleting ? 'Removing...' : 'Remove Assignment'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
