import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BadgeCheck,
  BookOpen,
  CreditCard,
  GraduationCap,
  IdCard,
  Phone,
  Printer,
  QrCode,
  Search,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { getAllClasses, getAllUsers } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '@/lib/events';
import { formatPkPhone } from '@/lib/phoneUtils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { BentoSkeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';
import { StudentCardModal } from '@/components/cards/StudentCardModal';
import { DEFAULT_CARD_VALIDITY_LABEL } from '@/lib/pdf/idCardPrinter';
import { cn } from '@/lib/utils';

const UNASSIGNED_CLASS_ID = '__unassigned__';

function isActiveStudent(u: User): boolean {
  if (u.role !== 'student') return false;
  if (u.isArchived) return false;
  if (u.status === 'inactive') return false;
  if (u.studentLifecycleStatus === 'Left' || u.studentLifecycleStatus === 'Struck Off') {
    return false;
  }
  return true;
}

function formatClassTitle(cls: Class): string {
  return cls.section ? `${cls.name} (${cls.section})` : cls.name;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function StudentCardsPage() {
  const { user: authUser, activeTenant } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const urlClassId = searchParams.get('classId') || '';
  const urlStudentId = searchParams.get('studentId') || '';

  const [classSearch, setClassSearch] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [modalStudents, setModalStudents] = useState<User[]>([]);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);

  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes'],
    queryFn: getAllClasses,
  });

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: getAllUsers,
  });

  const invalidateClasses = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['classes'] });
  }, [queryClient]);

  const invalidateUsers = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  }, [queryClient]);

  useEventListener(EVENTS.CLASS_CHANGE, invalidateClasses);
  useEventListener(EVENTS.USER_CHANGE, invalidateUsers);

  const isLoading = classesLoading || usersLoading;

  const schoolName = useMemo(() => {
    return (
      activeTenant?.schoolName ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('bls_school_name') : null) ||
      'BISMILLAH LOGICAL SCHOOL (BLS)'
    );
  }, [activeTenant]);

  const academicYear = useMemo(() => {
    return (
      activeTenant?.academicYear ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('bls_academic_year') : null) ||
      '2026-2027'
    );
  }, [activeTenant]);

  const activeStudents = useMemo(
    () => users.filter(isActiveStudent).sort((a, b) => a.name.localeCompare(b.name)),
    [users]
  );

  const studentsByClassMap = useMemo(() => {
    const map = new Map<string, User[]>();
    const classIdSet = new Set(classes.map((c) => c.id));
    for (const stu of activeStudents) {
      const bucketKey = stu.classId && classIdSet.has(stu.classId) ? stu.classId : UNASSIGNED_CLASS_ID;
      const list = map.get(bucketKey) || [];
      list.push(stu);
      map.set(bucketKey, list);
    }
    return map;
  }, [activeStudents, classes]);

  const unassignedStudents = useMemo(
    () => studentsByClassMap.get(UNASSIGNED_CLASS_ID) || [],
    [studentsByClassMap]
  );

  const selectedClass = useMemo(() => {
    if (!urlClassId) return null;
    if (urlClassId === UNASSIGNED_CLASS_ID) {
      return {
        id: UNASSIGNED_CLASS_ID,
        name: 'Unassigned Class',
        section: '',
        maxStudents: unassignedStudents.length || 40,
        createdAt: '',
      } as Class;
    }
    return classes.find((c) => c.id === urlClassId) || null;
  }, [urlClassId, classes, unassignedStudents.length]);

  const filteredClasses = useMemo(() => {
    const q = classSearch.trim().toLowerCase();
    const sorted = [...classes].sort((a, b) => formatClassTitle(a).localeCompare(formatClassTitle(b)));
    if (!q) return sorted;
    return sorted.filter(
      (cls) =>
        cls.name.toLowerCase().includes(q) ||
        (cls.section || '').toLowerCase().includes(q) ||
        formatClassTitle(cls).toLowerCase().includes(q)
    );
  }, [classes, classSearch]);

  const classStudents = useMemo(() => {
    if (!urlClassId) return [];
    return studentsByClassMap.get(urlClassId) || [];
  }, [urlClassId, studentsByClassMap]);

  const filteredClassStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return classStudents;
    return classStudents.filter((stu) => {
      const phone = formatPkPhone(stu.whatsappPhone || stu.phone).toLowerCase();
      return (
        stu.name.toLowerCase().includes(q) ||
        (stu.fatherName || '').toLowerCase().includes(q) ||
        (stu.regNo || '').toLowerCase().includes(q) ||
        (stu.schoolId || '').toLowerCase().includes(q) ||
        phone.includes(q)
      );
    });
  }, [classStudents, studentSearch]);

  // Reset student checkboxes when class changes
  useEffect(() => {
    setSelectedStudentIds([]);
    setStudentSearch('');
  }, [urlClassId]);

  // Deep-link support for ?studentId=... (& optional ?classId=...)
  useEffect(() => {
    if (!urlStudentId || isLoading) return;
    const target = activeStudents.find(
      (stu) =>
        stu.id === urlStudentId ||
        stu.schoolId === urlStudentId ||
        (stu.regNo && stu.regNo === urlStudentId)
    );
    if (!target) return;

    setModalStudents([target]);
    setIsCardModalOpen(true);

    if (!urlClassId && target.classId) {
      const next = new URLSearchParams(searchParams);
      next.set('classId', target.classId);
      setSearchParams(next, { replace: true });
    }
  }, [urlStudentId, isLoading, activeStudents, urlClassId, searchParams, setSearchParams]);

  const openClassStep = (classId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('classId', classId);
    next.delete('studentId');
    setSearchParams(next);
  };

  const backToClasses = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('classId');
    next.delete('studentId');
    setSearchParams(next);
  };

  const handleCloseCardModal = () => {
    setIsCardModalOpen(false);
    if (urlStudentId) {
      const next = new URLSearchParams(searchParams);
      next.delete('studentId');
      setSearchParams(next, { replace: true });
    }
  };

  const openSingleStudentCard = (stu: User) => {
    setModalStudents([stu]);
    setIsCardModalOpen(true);
  };

  const openClassBatchCards = (targetStudents: User[], emptyLabel?: string) => {
    if (targetStudents.length === 0) {
      toast.info(emptyLabel || 'No active students found in this class.');
      return;
    }
    setModalStudents(targetStudents);
    setIsCardModalOpen(true);
  };

  const visibleSelectedCount = useMemo(() => {
    const visibleSet = new Set(filteredClassStudents.map((s) => s.id));
    return selectedStudentIds.filter((id) => visibleSet.has(id)).length;
  }, [filteredClassStudents, selectedStudentIds]);

  const allVisibleSelected =
    filteredClassStudents.length > 0 && visibleSelectedCount === filteredClassStudents.length;

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredClassStudents.map((s) => s.id);
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedStudentIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedStudentIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const toggleStudentSelection = (id: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectedBatchStudents = useMemo(() => {
    const selectedSet = new Set(selectedStudentIds);
    return classStudents.filter((s) => selectedSet.has(s.id));
  }, [classStudents, selectedStudentIds]);

  const cardsWithRegNoCount = useMemo(
    () => activeStudents.filter((s) => Boolean(s.regNo || s.schoolId)).length,
    [activeStudents]
  );

  return (
    <div className="space-y-6 pb-8 min-w-0">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/70 dark:border-indigo-800 px-3 py-1 text-xs font-bold text-indigo-700 dark:text-indigo-300 mb-2">
            <QrCode className="h-3.5 w-3.5 shrink-0" />
            <span>ISO-18004 Scannable Student ID Studio</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Student ID Cards
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Select a class, choose students, preview live CR80 cards, and print, download A4 PDF, or share on WhatsApp.
          </p>
        </div>

        {/* 3-Step Workflow Breadcrumb Indicator */}
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          <button
            type="button"
            onClick={backToClasses}
            className={cn(
              'min-h-[36px] px-3 py-1.5 rounded-lg border transition-colors',
              !selectedClass
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            )}
          >
            1. Class
          </button>
          <span className="text-slate-400">→</span>
          <span
            className={cn(
              'min-h-[36px] px-3 py-1.5 rounded-lg border inline-flex items-center',
              selectedClass && !isCardModalOpen
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
            )}
          >
            2. Student List
          </span>
          <span className="text-slate-400">→</span>
          <span
            className={cn(
              'min-h-[36px] px-3 py-1.5 rounded-lg border inline-flex items-center',
              isCardModalOpen
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
            )}
          >
            3. Live Card
          </span>
        </div>
      </div>

      {/* CEO KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
            <span>Classes</span>
            <BookOpen className="h-4 w-4 text-indigo-600 shrink-0" />
          </div>
          <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
            {classes.length}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
            <span>Active Students</span>
            <Users className="h-4 w-4 text-emerald-600 shrink-0" />
          </div>
          <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
            {activeStudents.length}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
            <span>QR Ready</span>
            <BadgeCheck className="h-4 w-4 text-blue-600 shrink-0" />
          </div>
          <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
            {cardsWithRegNoCount}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500">
            <span>Validity</span>
            <CreditCard className="h-4 w-4 text-amber-600 shrink-0" />
          </div>
          <div className="mt-2 text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
            {DEFAULT_CARD_VALIDITY_LABEL}
          </div>
        </div>
      </div>

      {/* Loading State */}
      {isLoading ? (
        selectedClass ? <TableSkeleton /> : <BentoSkeleton />
      ) : !selectedClass ? (
        /* ================= STEP 1: CLASS CARDS GRID ================= */
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-sm">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                value={classSearch}
                onChange={(e) => setClassSearch(e.target.value)}
                placeholder="Search classes (e.g. Class 5, Section A)..."
                className="pl-10 pr-9 h-11 min-h-[44px] bg-white dark:bg-slate-900"
              />
              {classSearch && (
                <button
                  type="button"
                  onClick={() => setClassSearch('')}
                  aria-label="Clear class search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {activeStudents.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => openClassBatchCards(activeStudents)}
                className="min-h-[44px] font-semibold gap-2 w-full sm:w-auto"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Print All Active Students ({activeStudents.length})</span>
              </Button>
            )}
          </div>

          {filteredClasses.length === 0 && unassignedStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <EmptyState
                icon={GraduationCap}
                title="No Classes Found"
                description={
                  classSearch
                    ? `No classes matched "${classSearch}". Clear your search to see all classes.`
                    : 'Create classes and enroll students to generate scannable student ID cards.'
                }
                action={
                  classSearch ? (
                    <Button type="button" variant="outline" onClick={() => setClassSearch('')}>
                      Clear Search
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredClasses.map((cls) => {
                const roster = studentsByClassMap.get(cls.id) || [];
                const title = formatClassTitle(cls);
                const regReady = roster.filter((s) => Boolean(s.regNo || s.schoolId)).length;

                return (
                  <div
                    key={cls.id}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xs hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-700 transition-all flex flex-col justify-between gap-4 min-w-0"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                          <span>Class Roster</span>
                        </div>
                        <h2 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 truncate">
                          {title}
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          {regReady} of {roster.length} QR-ready
                        </p>
                      </div>

                      <span
                        className={cn(
                          'shrink-0 rounded-full px-3 py-1 text-xs font-extrabold',
                          roster.length > 0
                            ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        )}
                      >
                        {roster.length} Student{roster.length === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openClassStep(cls.id)}
                        className="min-h-[44px] w-full font-semibold gap-1.5"
                      >
                        <Users className="h-4 w-4 shrink-0" />
                        <span>View Students</span>
                      </Button>

                      <Button
                        type="button"
                        onClick={() =>
                          openClassBatchCards(roster, `No active students in ${title} yet.`)
                        }
                        disabled={roster.length === 0}
                        className="min-h-[44px] w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5"
                      >
                        <Printer className="h-4 w-4 shrink-0" />
                        <span>Print Class Cards</span>
                      </Button>
                    </div>
                  </div>
                );
              })}

              {unassignedStudents.length > 0 && !classSearch.trim() && (
                <div className="rounded-2xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 p-5 flex flex-col justify-between gap-4 min-w-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                        Needs Class Assignment
                      </div>
                      <h2 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 truncate">
                        Unassigned Students
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        Students without an assigned class
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 px-3 py-1 text-xs font-extrabold">
                      {unassignedStudents.length}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-amber-200/70 dark:border-amber-800/60">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openClassStep(UNASSIGNED_CLASS_ID)}
                      className="min-h-[44px] w-full font-semibold gap-1.5"
                    >
                      <Users className="h-4 w-4 shrink-0" />
                      <span>View Students</span>
                    </Button>
                    <Button
                      type="button"
                      onClick={() => openClassBatchCards(unassignedStudents)}
                      className="min-h-[44px] w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1.5"
                    >
                      <Printer className="h-4 w-4 shrink-0" />
                      <span>Print Class Cards</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* ================= STEP 2: SEARCHABLE STUDENT LIST ================= */
        <div className="space-y-4 min-w-0">
          {/* Top Class Bar + Back Button */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={backToClasses}
                  className="min-h-[44px] px-3.5 font-semibold gap-1.5 shrink-0"
                >
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span>Classes</span>
                </Button>
                <div className="min-w-0">
                  <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white truncate">
                    {formatClassTitle(selectedClass)}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {classStudents.length} active student{classStudents.length === 1 ? '' : 's'} • Select students or click View Card
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={() => openClassBatchCards(selectedBatchStudents)}
                  disabled={selectedBatchStudents.length === 0}
                  className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2 w-full sm:w-auto"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  <span>Download / Print Class Cards ({selectedBatchStudents.length})</span>
                </Button>

                {selectedBatchStudents.length === 0 && classStudents.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => openClassBatchCards(classStudents)}
                    className="min-h-[44px] font-semibold gap-2 w-full sm:w-auto"
                  >
                    <IdCard className="h-4 w-4 shrink-0" />
                    <span>Print Entire Class ({classStudents.length})</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Search & Select All Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="relative flex-1 min-w-0">
                <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Search by student name, father name, Reg No, or +923 phone..."
                  className="pl-10 pr-9 h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/50"
                />
                {studentSearch && (
                  <button
                    type="button"
                    onClick={() => setStudentSearch('')}
                    aria-label="Clear student search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {filteredClassStudents.length > 0 && (
                <label className="inline-flex items-center gap-2.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 cursor-pointer select-none shrink-0">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={toggleSelectAllVisible}
                    aria-label="Select all students in class"
                  />
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Select All ({filteredClassStudents.length})
                  </span>
                </label>
              )}
            </div>
          </div>

          {/* Student List: Empty State, Mobile Cards (< md), Desktop Table (md+) */}
          {filteredClassStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <EmptyState
                icon={Users}
                title={studentSearch ? 'No Matching Students' : 'No Students in This Class'}
                description={
                  studentSearch
                    ? `No students in ${formatClassTitle(selectedClass)} matched "${studentSearch}".`
                    : `Enroll or assign active students to ${formatClassTitle(selectedClass)} to generate ID cards.`
                }
                action={
                  studentSearch ? (
                    <Button type="button" variant="outline" onClick={() => setStudentSearch('')}>
                      Clear Search
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" onClick={backToClasses}>
                      Back to Classes
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <>
              {/* Mobile Card View (< md, zero horizontal overflow on 360px) */}
              <div className="grid grid-cols-1 gap-3 md:hidden">
                {filteredClassStudents.map((stu) => {
                  const isChecked = selectedStudentIds.includes(stu.id);
                  const regNo = stu.regNo || stu.schoolId || stu.id;
                  const guardianPhone = formatPkPhone(stu.whatsappPhone || stu.phone) || 'N/A';

                  return (
                    <div
                      key={stu.id}
                      className={cn(
                        'rounded-2xl border bg-white dark:bg-slate-900 p-3.5 shadow-xs transition-colors space-y-3',
                        isChecked
                          ? 'border-indigo-500 ring-1 ring-indigo-500/30'
                          : 'border-slate-200 dark:border-slate-800'
                      )}
                    >
                      <div className="flex items-start gap-3">
                        <div className="pt-1 flex items-center justify-center min-h-[44px] min-w-[28px]">
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleStudentSelection(stu.id)}
                            aria-label={`Select ${stu.name}`}
                          />
                        </div>

                        {stu.profilePic ? (
                          <img
                            src={stu.profilePic}
                            alt={stu.name}
                            className="w-11 h-11 rounded-xl object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-11 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-extrabold text-sm flex items-center justify-center border border-indigo-200/70 shrink-0">
                            {getInitials(stu.name)}
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <h3 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                            {stu.name}
                          </h3>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            Father: {stu.fatherName || 'Guardian'}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/70 dark:border-blue-800 px-2 py-0.5 font-mono text-[11px] font-bold text-blue-700 dark:text-blue-300">
                              {regNo}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              <Phone className="h-3 w-3 shrink-0" />
                              {guardianPhone}
                            </span>
                          </div>
                        </div>
                      </div>

                      <Button
                        type="button"
                        onClick={() => openSingleStudentCard(stu)}
                        className="min-h-[44px] w-full bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-700 text-white font-semibold gap-2"
                      >
                        <IdCard className="h-4 w-4 shrink-0" />
                        <span>View Card</span>
                      </Button>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table View (md+) */}
              <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <th className="py-3.5 pl-4 pr-2 w-12">
                          <Checkbox
                            checked={allVisibleSelected}
                            onCheckedChange={toggleSelectAllVisible}
                            aria-label="Select all students"
                          />
                        </th>
                        <th className="py-3.5 px-3">Student</th>
                        <th className="py-3.5 px-3">Father Name</th>
                        <th className="py-3.5 px-3">Reg No</th>
                        <th className="py-3.5 px-3">Guardian Contact</th>
                        <th className="py-3.5 pl-3 pr-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                      {filteredClassStudents.map((stu) => {
                        const isChecked = selectedStudentIds.includes(stu.id);
                        const regNo = stu.regNo || stu.schoolId || stu.id;
                        const guardianPhone = formatPkPhone(stu.whatsappPhone || stu.phone) || 'N/A';

                        return (
                          <tr
                            key={stu.id}
                            className={cn(
                              'hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors',
                              isChecked && 'bg-indigo-50/40 dark:bg-indigo-950/20'
                            )}
                          >
                            <td className="py-3 pl-4 pr-2">
                              <Checkbox
                                checked={isChecked}
                                onCheckedChange={() => toggleStudentSelection(stu.id)}
                                aria-label={`Select ${stu.name}`}
                              />
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex items-center gap-3 min-w-0">
                                {stu.profilePic ? (
                                  <img
                                    src={stu.profilePic}
                                    alt={stu.name}
                                    className="w-10 h-10 rounded-xl object-cover border border-slate-200 shrink-0"
                                  />
                                ) : (
                                  <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-extrabold text-xs flex items-center justify-center border border-indigo-200/70 shrink-0">
                                    {getInitials(stu.name)}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-900 dark:text-white truncate">
                                    {stu.name}
                                  </div>
                                  <div className="text-xs text-slate-400 font-mono truncate">
                                    {stu.schoolId}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-3 text-slate-600 dark:text-slate-300 font-medium">
                              {stu.fatherName || 'Guardian'}
                            </td>
                            <td className="py-3 px-3">
                              <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/70 dark:border-blue-800 px-2.5 py-1 font-mono text-xs font-bold text-blue-700 dark:text-blue-300">
                                {regNo}
                              </span>
                            </td>
                            <td className="py-3 px-3">
                              <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
                                <Phone className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                {guardianPhone}
                              </span>
                            </td>
                            <td className="py-3 pl-3 pr-4 text-right">
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => openSingleStudentCard(stu)}
                                className="min-h-[40px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5"
                              >
                                <IdCard className="h-4 w-4 shrink-0" />
                                <span>View Card</span>
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 3: Interactive Student Card Preview & Print/PDF/WhatsApp Modal */}
      <StudentCardModal
        isOpen={isCardModalOpen}
        onClose={handleCloseCardModal}
        students={modalStudents}
        classes={classes}
        schoolName={schoolName}
        academicYear={academicYear}
        printedByName={authUser?.name}
        printedByRole={authUser?.role}
      />
    </div>
  );
}

export default StudentCardsPage;
