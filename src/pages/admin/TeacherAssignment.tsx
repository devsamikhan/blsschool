import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { User, Class, TeacherClass } from '../../types';
import { getAllUsers, getAllClasses, getAllTeacherClasses, assignTeacherToClass, removeTeacherFromClass, updateUser } from '../../lib/api';
import { BLS_OFFICIAL_SUBJECTS } from '@/lib/constants';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { Skeleton, TableSkeleton } from '../../components/ui/SkeletonLoader';
import { Plus, Trash2, AlertCircle, BookOpen, Tag, AlertTriangle } from 'lucide-react';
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

export function TeacherAssignment() {
  const [teachers, setTeachers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [assignments, setAssignments] = useState<TeacherClass[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<AssignmentRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Form State
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [teacherSearch, setTeacherSearch] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('');
  const [selectedClassIds, setSelectedClassIds] = useState<string[]>([]);
  const [classSearch, setClassSearch] = useState('');

  const hasLoadedRef = useRef(false);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchData = useCallback(async (silent = false) => {
    if (!silent && !hasLoadedRef.current) {
      setIsLoading(true);
    }
    try {
      const [u, c, a] = await Promise.all([getAllUsers(), getAllClasses(), getAllTeacherClasses()]);
      const activeUsers = u.filter((user) => !user.isArchived);
      setAllUsers(activeUsers);
      setTeachers(activeUsers.filter((user) => user.role === 'teacher'));
      setClasses(c);
      setAssignments(a);
    } catch {
      toast.error('Failed to load assignment records');
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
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

  const selectedTeacher = teachers.find((t) => t.id === selectedTeacherId);
  const filteredTeachers = useMemo(
    () =>
      smartSearchFilter(teachers, teacherSearch, (t) => buildUserSearchFields(t)),
    [teachers, teacherSearch]
  );
  const filteredTargetClasses = useMemo(
    () =>
      smartSearchFilter(classes, classSearch, (cls) => [
        cls.name,
        cls.section,
        `${cls.name} ${cls.section}`,
        `${cls.name}-${cls.section}`,
      ]),
    [classes, classSearch]
  );
  const teacherSubjects: string[] = selectedTeacher?.subjects || [];
  const selectableSubjects = useMemo(
    () => Array.from(new Set([...teacherSubjects, ...BLS_OFFICIAL_SUBJECTS])),
    [teacherSubjects]
  );

  const unassignedClassIdsForSelection = useMemo(() => {
    if (!selectedTeacherId || !selectedSubject) return [];
    return classes
      .filter((cls) => {
        const alreadyAssigned = assignments.some((a: any) => {
          const rawTeacherId = typeof a.teacherId === 'object' ? a.teacherId?.teacherId : a.teacherId;
          const rawClassId = typeof a.classId === 'object' ? a.classId?.classId : a.classId;
          return (
            rawTeacherId === selectedTeacherId &&
            rawClassId === cls.id &&
            a.subject === selectedSubject
          );
        });
        return !alreadyAssigned;
      })
      .map((c) => c.id);
  }, [classes, assignments, selectedTeacherId, selectedSubject]);

  const handleTeacherChange = (id: string) => {
    setSelectedTeacherId(id);
    setSelectedSubject('');
    setSelectedClassIds([]);
    setClassSearch('');
  };

  const handleSubjectChange = (subject: string) => {
    setSelectedSubject(subject);
    setSelectedClassIds([]);
    setClassSearch('');
  };

  const toggleClass = (classId: string) => {
    setSelectedClassIds((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeacherId || !selectedSubject || selectedClassIds.length === 0) {
      toast.error('Please select a teacher, subject, and at least one target class.');
      return;
    }
    try {
      setIsSubmitting(true);
      if (selectedTeacher && !teacherSubjects.includes(selectedSubject)) {
        await updateUser(selectedTeacher.id, {
          subjects: [...teacherSubjects, selectedSubject],
        });
      }
      await Promise.all(
        selectedClassIds.map((classId) =>
          assignTeacherToClass(selectedTeacherId, classId, selectedSubject)
        )
      );
      toast.success(
        `Assigned ${selectedTeacher?.name} to ${selectedClassIds.length} class(es) for ${selectedSubject}`
      );
      setSelectedClassIds([]);
      setClassSearch('');
      const [u, a] = await Promise.all([getAllUsers(), getAllTeacherClasses()]);
      const activeUsers = u.filter((user) => !user.isArchived);
      setAllUsers(activeUsers);
      setTeachers(activeUsers.filter((user) => user.role === 'teacher'));
      setAssignments(a);
    } catch {
      toast.error('Failed to save assignments');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmRemove = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await removeTeacherFromClass(deleteTarget.id);
      toast.success('Assignment removed successfully');
      setDeleteTarget(null);
      const a = await getAllTeacherClasses();
      setAssignments(a);
    } catch {
      toast.error('Failed to remove assignment');
    } finally {
      setIsDeleting(false);
    }
  };

  // Prepare Flattened Rows for DataTable
  const assignmentRows: AssignmentRow[] = useMemo(() => {
    return assignments.map((a: any) => {
      const rawTeacherId = typeof a.teacherId === 'object' ? a.teacherId?.teacherId : a.teacherId;
      const rawClassId = typeof a.classId === 'object' ? a.classId?.classId : a.classId;
      const teacher = teachers.find((t) => t.id === rawTeacherId || t.schoolId === rawTeacherId);
      const cls = classes.find((c) => c.id === rawClassId);
      return {
        id: a.id,
        teacherId: rawTeacherId,
        teacherName: teacher?.name || 'Unknown Faculty',
        teacherSchoolId: teacher?.schoolId || '—',
        classId: rawClassId,
        className: cls ? `${cls.name} (${cls.section})` : 'Unassigned Class',
        subject: a.subject || 'All Subjects',
      };
    });
  }, [assignments, teachers, classes]);

  // Unique Lists for DataTable Filters
  const uniqueSubjects = useMemo(() => {
    return Array.from(new Set(assignmentRows.map((a) => a.subject))).filter(Boolean);
  }, [assignmentRows]);

  const uniqueFaculty = useMemo(() => {
    return Array.from(new Set(assignmentRows.map((a) => a.teacherName))).filter(Boolean);
  }, [assignmentRows]);

  const uniqueClassrooms = useMemo(() => {
    return Array.from(new Set(assignmentRows.map((a) => a.className))).filter(Boolean);
  }, [assignmentRows]);

  const columns: Column<AssignmentRow>[] = [
    {
      header: 'Faculty Member',
      accessorKey: 'teacherName',
      sortable: true,
      className: 'min-w-[170px]',
      cell: (row) => (
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
            {row.teacherName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{row.teacherName}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">{row.teacherSchoolId}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Assigned Classroom',
      accessorKey: 'className',
      sortable: true,
      className: 'min-w-[140px] md:whitespace-nowrap',
      cell: (row) => (
        <span className="inline-flex items-center px-2.5 py-1 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-xs font-semibold rounded-md border border-blue-200 dark:border-blue-800 md:whitespace-nowrap text-left max-w-full break-words">
          <BookOpen className="h-3 w-3 mr-1 text-blue-500 shrink-0" />
          {row.className}
        </span>
      ),
    },
    {
      header: 'Teaching Subject',
      accessorKey: 'subject',
      sortable: true,
      className: 'min-w-[130px] md:whitespace-nowrap',
      cell: (row) => (
        <span className="inline-flex items-center px-2.5 py-1 bg-purple-50 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 text-xs font-medium rounded-md border border-purple-200 dark:border-purple-800 md:whitespace-nowrap text-left max-w-full break-words">
          <Tag className="h-3 w-3 mr-1 text-purple-500 shrink-0" />
          {row.subject}
        </span>
      ),
    },
    {
      header: 'Action',
      className: 'text-right md:whitespace-nowrap',
      cell: (row) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setDeleteTarget(row)}
          className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
          title="Remove assignment"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Skeleton className="lg:col-span-4 h-96 rounded-2xl" />
          <div className="lg:col-span-8 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <TableSkeleton />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Faculty Class &amp; Subject Assignments
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Link teachers to their specific subjects and classrooms to delegate homework, attendance, and grading.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="px-3.5 py-2 min-h-[44px] flex items-center rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Total Allocations:</span>{' '}
            <span className="font-bold text-slate-900 dark:text-white ml-1">{assignments.length}</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* ─── Left Column: Direct Assignment Form Card ─── */}
        <div className="xl:col-span-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden xl:sticky xl:top-6">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center gap-3 bg-slate-50/50 dark:bg-slate-800/50">
              <Plus className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="font-bold text-slate-900 dark:text-white text-sm">Create New Allocation</h2>
                <p className="text-slate-500 dark:text-slate-400 text-xs">Select faculty, subject, and classrooms</p>
              </div>
            </div>

            <form onSubmit={handleAssign} className="p-4 sm:p-5 space-y-4">
              {/* Step 1: Select Teacher */}
              <div className="space-y-2">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <span className="w-4 h-4 rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 text-[10px] flex items-center justify-center font-bold shrink-0">1</span>
                  Select Faculty Teacher *
                </label>
                <SearchBar
                  value={teacherSearch}
                  onChange={setTeacherSearch}
                  placeholder="Filter faculty by name, ID, subject..."
                  ariaLabel="Filter faculty teachers"
                  clearOnEscape
                  showResultCount
                  resultCount={filteredTeachers.length}
                  totalCount={teachers.length}
                />
                <select
                  required
                  value={selectedTeacherId}
                  onChange={(e) => handleTeacherChange(e.target.value)}
                  className="w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="">
                    {filteredTeachers.length === 0
                      ? '— No matching faculty —'
                      : `— Choose Teacher (${filteredTeachers.length}) —`}
                  </option>
                  {selectedTeacher &&
                    !filteredTeachers.some((t) => t.id === selectedTeacher.id) && (
                      <option value={selectedTeacher.id}>
                        {selectedTeacher.name} ({selectedTeacher.schoolId})
                      </option>
                    )}
                  {filteredTeachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.schoolId})
                    </option>
                  ))}
                </select>
                {selectedTeacher && teacherSubjects.length === 0 && (
                  <div className="mt-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 flex items-start gap-1.5 text-amber-800 dark:text-amber-300 text-[11px]">
                    <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <p>No subjects pre-configured on profile. Pick any official subject below — it will auto-sync to this teacher&apos;s profile upon assignment.</p>
                  </div>
                )}
              </div>

              {/* Step 2: Select Subject (supports teacher subjects + BLS_OFFICIAL_SUBJECTS inline) */}
              {selectedTeacherId && (
                <div className="animate-in fade-in duration-200">
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    <span className="w-4 h-4 rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 text-[10px] flex items-center justify-center font-bold shrink-0">2</span>
                    Select Teaching Subject *
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {selectableSubjects.map((sub) => {
                      const isConfigured = teacherSubjects.includes(sub);
                      return (
                        <button
                          key={sub}
                          type="button"
                          onClick={() => handleSubjectChange(sub)}
                          className={cn(
                            'px-3 py-2 min-h-[44px] rounded-lg text-xs font-medium border transition-colors text-left max-w-full break-words',
                            selectedSubject === sub
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                              : isConfigured
                                ? 'bg-indigo-50/60 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100/70 dark:hover:bg-indigo-950/50'
                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                          )}
                        >
                          {sub}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Step 3: Select Classrooms */}
              {selectedSubject && (
                <div className="animate-in fade-in duration-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 min-w-0">
                      <span className="w-4 h-4 rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-400 text-[10px] flex items-center justify-center font-bold shrink-0">3</span>
                      <span className="truncate">Target Classrooms *</span>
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
                            : `Select All Unassigned Classes (${unassignedClassIdsForSelection.length})`}
                        </button>
                      )}
                      <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                        {selectedClassIds.length} Selected
                      </span>
                    </div>
                  </div>

                  <SearchBar
                    value={classSearch}
                    onChange={setClassSearch}
                    placeholder="Filter classrooms by name or section..."
                    ariaLabel="Filter target classrooms"
                    clearOnEscape
                    showResultCount
                    resultCount={filteredTargetClasses.length}
                    totalCount={classes.length}
                    className="mb-2"
                  />

                  <div className="max-h-52 overflow-y-auto custom-scrollbar rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/30 dark:bg-slate-800/20">
                    {filteredTargetClasses.length === 0 ? (
                      <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        No classrooms match &ldquo;{classSearch}&rdquo;.
                      </div>
                    ) : (
                      filteredTargetClasses.map((cls) => {
                        const alreadyAssigned = assignments.some((a: any) => {
                          const rawTeacherId = typeof a.teacherId === 'object' ? a.teacherId?.teacherId : a.teacherId;
                          const rawClassId = typeof a.classId === 'object' ? a.classId?.classId : a.classId;
                          return (
                            rawTeacherId === selectedTeacherId &&
                            rawClassId === cls.id &&
                            a.subject === selectedSubject
                          );
                        });
                        const isChecked = selectedClassIds.includes(cls.id);
                        const studentCount = allUsers.filter((u) => u.role === 'student' && !u.isArchived && u.classId === cls.id).length;

                        return (
                          <label
                            key={cls.id}
                            className={cn(
                              'flex items-center justify-between gap-2 px-3 py-2.5 min-h-[44px] cursor-pointer transition-colors text-xs',
                              alreadyAssigned
                                ? 'bg-slate-100/70 dark:bg-slate-800/50 cursor-not-allowed opacity-50'
                                : isChecked
                                ? 'bg-indigo-50 dark:bg-indigo-950/40 font-semibold text-indigo-700 dark:text-indigo-300'
                                : 'hover:bg-slate-100/50 dark:hover:bg-slate-800/40 text-slate-700 dark:text-slate-300'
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
                              <span className="truncate">{cls.name} ({cls.section})</span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {alreadyAssigned ? (
                                <span className="text-[10px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 rounded font-medium">
                                  Assigned
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                  {studentCount} students
                                </span>
                              )}
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              <Button
                type="submit"
                disabled={isSubmitting || !selectedTeacherId || !selectedSubject || selectedClassIds.length === 0}
                className="w-full min-h-[44px] h-auto py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm disabled:opacity-40 mt-2 whitespace-normal text-center leading-tight"
              >
                <Plus className="w-4 h-4 mr-1.5 shrink-0" />
                {isSubmitting ? 'Saving Allocation...' : 'Confirm Class Allocation'}
              </Button>
            </form>
          </div>
        </div>

        {/* ─── Right Column: Active Assignments Master DataTable ─── */}
        <div className="xl:col-span-8 min-w-0">
          <DataTable
            data={assignmentRows}
            columns={columns}
            searchPlaceholder="Search assignments by teacher, class, or subject..."
            searchKeys={['teacherName', 'className', 'subject', 'teacherSchoolId']}
            exportFilename="faculty_teacher_assignments"
            pageSize={10}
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
      </div>

      {/* Delete Assignment Confirmation Modal */}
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
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="outline" disabled={isDeleting} onClick={() => setDeleteTarget(null)} className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold">
                Cancel
              </Button>
              <Button type="button" disabled={isDeleting} onClick={confirmRemove} className="min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold">
                {isDeleting ? 'Removing...' : 'Remove Assignment'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
