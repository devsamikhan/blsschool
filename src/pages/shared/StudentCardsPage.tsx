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
  LayoutGrid,
  List,
  Phone,
  Printer,
  QrCode,
  Search,
  Sparkles,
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
import { StudentAvatar, StudentCardModal } from '@/components/cards/StudentCardModal';
import { DEFAULT_CARD_VALIDITY_LABEL } from '@/lib/pdf/idCardPrinter';
import { DEFAULT_SCHOOL_SUBTITLE } from '@/lib/pdf/idCardSpec';
import { cn } from '@/lib/utils';

const UNASSIGNED_CLASS_ID = '__unassigned__';

type ClassFilterMode = 'all' | 'populated' | 'empty';
type StudentFilterMode = 'all' | 'qr_ready' | 'missing_photo';
type DesktopViewMode = 'table' | 'grid';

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

function matchesStudentQuery(stu: User, normalizedQuery: string): boolean {
  const phone = formatPkPhone(stu.whatsappPhone || stu.phone).toLowerCase();
  const rawPhone = (stu.whatsappPhone || stu.phone || '').toLowerCase();
  return (
    stu.name.toLowerCase().includes(normalizedQuery) ||
    (stu.fatherName || '').toLowerCase().includes(normalizedQuery) ||
    (stu.regNo || '').toLowerCase().includes(normalizedQuery) ||
    (stu.schoolId || '').toLowerCase().includes(normalizedQuery) ||
    phone.includes(normalizedQuery) ||
    rawPhone.includes(normalizedQuery)
  );
}

export function StudentCardsPage() {
  const { user: authUser, activeTenant } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const urlClassId = searchParams.get('classId') || '';
  const urlStudentId = searchParams.get('studentId') || '';

  const [classSearch, setClassSearch] = useState('');
  const [classFilter, setClassFilter] = useState<ClassFilterMode>('all');
  const [studentSearch, setStudentSearch] = useState('');
  const [studentFilter, setStudentFilter] = useState<StudentFilterMode>('all');
  const [desktopView, setDesktopView] = useState<DesktopViewMode>('table');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [modalStudents, setModalStudents] = useState<User[]>([]);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);

  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes', activeTenant?.id],
    queryFn: getAllClasses,
  });

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users', activeTenant?.id],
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
    const tenantKey = activeTenant?.id ? `bls_school_name_${activeTenant.id}` : '';
    return (
      activeTenant?.schoolName ||
      (typeof localStorage !== 'undefined' && tenantKey ? localStorage.getItem(tenantKey) : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('bls_school_name') : null) ||
      'BISMILLAH LOGICAL SCHOOL (BLS)'
    );
  }, [activeTenant]);

  const academicYear = useMemo(() => {
    const tenantKey = activeTenant?.id ? `bls_academic_year_${activeTenant.id}` : '';
    return (
      activeTenant?.academicYear ||
      (typeof localStorage !== 'undefined' && tenantKey ? localStorage.getItem(tenantKey) : null) ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('bls_academic_year') : null) ||
      '2026-2027'
    );
  }, [activeTenant]);

  const schoolSubtitle = useMemo(() => {
    const addr = activeTenant?.address?.trim();
    return addr ? `${addr} • Official Identity Card` : DEFAULT_SCHOOL_SUBTITLE;
  }, [activeTenant?.address]);

  const activeStudents = useMemo(
    () => users.filter(isActiveStudent).sort((a, b) => a.name.localeCompare(b.name)),
    [users]
  );

  const classByIdMap = useMemo(() => {
    const map = new Map<string, Class>();
    for (const cls of classes) {
      map.set(cls.id, cls);
    }
    return map;
  }, [classes]);

  const studentsByClassMap = useMemo(() => {
    const map = new Map<string, User[]>();
    for (const stu of activeStudents) {
      const bucketKey = stu.classId && classByIdMap.has(stu.classId) ? stu.classId : UNASSIGNED_CLASS_ID;
      const list = map.get(bucketKey) || [];
      list.push(stu);
      map.set(bucketKey, list);
    }
    return map;
  }, [activeStudents, classByIdMap]);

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
    return classByIdMap.get(urlClassId) || null;
  }, [urlClassId, classByIdMap, unassignedStudents.length]);

  const filteredClasses = useMemo(() => {
    const q = classSearch.trim().toLowerCase();
    const sorted = [...classes].sort((a, b) => formatClassTitle(a).localeCompare(formatClassTitle(b)));
    return sorted.filter((cls) => {
      const rosterCount = (studentsByClassMap.get(cls.id) || []).length;
      if (classFilter === 'populated' && rosterCount === 0) return false;
      if (classFilter === 'empty' && rosterCount > 0) return false;
      if (!q) return true;
      return (
        cls.name.toLowerCase().includes(q) ||
        (cls.section || '').toLowerCase().includes(q) ||
        formatClassTitle(cls).toLowerCase().includes(q)
      );
    });
  }, [classes, classSearch, classFilter, studentsByClassMap]);

  // Instant student matches when searching directly on Step 1
  const globalQuickStudentMatches = useMemo(() => {
    const q = classSearch.trim().toLowerCase();
    if (q.length < 2) return [];
    return activeStudents.filter((stu) => matchesStudentQuery(stu, q)).slice(0, 6);
  }, [activeStudents, classSearch]);

  const classStudents = useMemo(() => {
    if (!urlClassId) return [];
    return studentsByClassMap.get(urlClassId) || [];
  }, [urlClassId, studentsByClassMap]);

  const filteredClassStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return classStudents.filter((stu) => {
      if (studentFilter === 'qr_ready' && !stu.regNo && !stu.schoolId) return false;
      if (studentFilter === 'missing_photo' && Boolean(stu.profilePic)) return false;
      if (!q) return true;
      return matchesStudentQuery(stu, q);
    });
  }, [classStudents, studentSearch, studentFilter]);

  useEffect(() => {
    setSelectedStudentIds([]);
    setStudentSearch('');
    setStudentFilter('all');
  }, [urlClassId]);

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
    setIsCardModalOpen(false);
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

  const missingPhotoCount = useMemo(
    () => classStudents.filter((s) => !s.profilePic).length,
    [classStudents]
  );

  const classQrReadyCount = useMemo(
    () => classStudents.filter((s) => Boolean(s.regNo || s.schoolId)).length,
    [classStudents]
  );

  const showUnassignedCard = useMemo(() => {
    if (unassignedStudents.length === 0 || classFilter === 'empty') return false;
    const q = classSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      'unassigned students'.includes(q) ||
      'needs class assignment'.includes(q)
    );
  }, [unassignedStudents.length, classFilter, classSearch]);

  return (
    <div
      className={cn(
        'space-y-4 sm:space-y-6 min-w-0',
        selectedBatchStudents.length > 0 ? 'pb-16 lg:pb-16' : 'pb-2'
      )}
    >
      {/* Compact Hero Header + Interactive 2-Step Segmented Stepper */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/70 dark:border-indigo-800 px-2.5 py-1 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 mb-1.5">
            <QrCode className="h-3.5 w-3.5 shrink-0" />
            <span>ISO-18004 Scannable Student ID Studio</span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight">
            Student ID Cards
          </h1>
          <p className="hidden sm:block text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            Pick a class, choose students, preview live both-sided CR80 cards, and print, save A4 PDF, or share via WhatsApp.
          </p>
        </div>

        {/* Crisp 2-Step Segmented Control + Active Live Card Badge */}
        <nav
          aria-label="Student ID Card workflow steps"
          className={cn(
            'grid sm:inline-flex items-center gap-1 rounded-2xl bg-slate-100 dark:bg-slate-800/80 p-1 border border-slate-200 dark:border-slate-700/80 shrink-0',
            isCardModalOpen ? 'grid-cols-3' : 'grid-cols-2'
          )}
        >
          <button
            type="button"
            onClick={backToClasses}
            className={cn(
              'min-h-[44px] sm:min-h-[38px] px-3 sm:px-4 rounded-xl text-xs font-bold transition-all text-center truncate',
              !selectedClass
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
            )}
          >
            1. Classes
          </button>

          <button
            type="button"
            onClick={() => {
              if (selectedClass && isCardModalOpen) handleCloseCardModal();
            }}
            disabled={!selectedClass}
            className={cn(
              'min-h-[44px] sm:min-h-[38px] px-3 sm:px-4 rounded-xl text-xs font-bold transition-all text-center truncate disabled:opacity-50',
              selectedClass && !isCardModalOpen
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
            )}
          >
            2. Class Roster
          </button>

          {isCardModalOpen && (
            <span className="min-h-[44px] sm:min-h-[38px] px-3 sm:px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center truncate bg-emerald-600 text-white shadow-xs">
              Live Card
            </span>
          )}
        </nav>
      </div>

      {/* Step 1 KPI Chrome: Compact 3-Stat Strip on <sm, Full 4-Card Grid on sm+ (Hidden in Step 2) */}
      {!selectedClass && (
        <>
          <div className="sm:hidden grid grid-cols-3 divide-x divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs">
            <div className="px-2.5 py-2 text-center min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                Classes
              </div>
              <div className="text-base font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                {classes.length}
              </div>
            </div>
            <div className="px-2.5 py-2 text-center min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                Students
              </div>
              <div className="text-base font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                {activeStudents.length}
              </div>
            </div>
            <div className="px-2.5 py-2 text-center min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                QR Ready
              </div>
              <div className="text-base font-extrabold text-indigo-600 dark:text-indigo-400 leading-tight mt-0.5">
                {cardsWithRegNoCount}
              </div>
            </div>
          </div>

          <div className="hidden sm:grid sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span>Classes</span>
                <BookOpen className="h-4 w-4 text-indigo-600 shrink-0" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
                {classes.length}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span>Active Students</span>
                <Users className="h-4 w-4 text-emerald-600 shrink-0" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
                {activeStudents.length}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span>QR Ready</span>
                <BadgeCheck className="h-4 w-4 text-blue-600 shrink-0" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white">
                {cardsWithRegNoCount}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span>Validity</span>
                <CreditCard className="h-4 w-4 text-amber-600 shrink-0" />
              </div>
              <div className="mt-2 text-base font-extrabold text-slate-900 dark:text-white truncate">
                {DEFAULT_CARD_VALIDITY_LABEL}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Loading State */}
      {isLoading ? (
        selectedClass ? <TableSkeleton /> : <BentoSkeleton />
      ) : !selectedClass ? (
        /* ================= STEP 1: CLASS CARDS GRID + INSTANT STUDENT SEARCH ================= */
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative w-full md:max-w-md">
                <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={classSearch}
                  onChange={(e) => setClassSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && globalQuickStudentMatches.length === 1) {
                      e.preventDefault();
                      openSingleStudentCard(globalQuickStudentMatches[0]);
                    }
                  }}
                  placeholder="Search class OR jump to any student (Name, RegNo, +923)..."
                  className="pl-10 pr-11 h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/50"
                />
                {classSearch && (
                  <button
                    type="button"
                    onClick={() => setClassSearch('')}
                    aria-label="Clear class search"
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 h-10 w-10 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {activeStudents.length > 0 && (
                <Button
                  type="button"
                  onClick={() => openClassBatchCards(activeStudents)}
                  className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2 w-full md:w-auto shrink-0"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  <span>Print All Active Students ({activeStudents.length})</span>
                </Button>
              )}
            </div>

            {/* Class Filter Chips */}
            <div className="flex items-center gap-2 overflow-x-auto scroll-touch pb-0.5">
              {(
                [
                  { id: 'all', label: `All Classes (${classes.length})` },
                  {
                    id: 'populated',
                    label: `With Students (${classes.filter((c) => (studentsByClassMap.get(c.id) || []).length > 0).length})`,
                  },
                  {
                    id: 'empty',
                    label: `Empty (${classes.filter((c) => (studentsByClassMap.get(c.id) || []).length === 0).length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setClassFilter(tab.id)}
                  className={cn(
                    'min-h-[38px] sm:min-h-[34px] shrink-0 rounded-xl px-3 py-1.5 text-xs font-bold border transition-colors',
                    classFilter === tab.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-slate-800/50 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Instant Student Quick Matches across all classes */}
          {globalQuickStudentMatches.length > 0 && (
            <div className="rounded-2xl border border-indigo-200 dark:border-indigo-900/70 bg-indigo-50/50 dark:bg-indigo-950/20 p-3.5 sm:p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>Instant Student Card Matches ({globalQuickStudentMatches.length})</span>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  1-tap preview
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {globalQuickStudentMatches.map((stu) => {
                  const clsObj = stu.classId ? classByIdMap.get(stu.classId) : undefined;
                  const regNo = stu.regNo || stu.schoolId || stu.id;
                  return (
                    <div
                      key={stu.id}
                      className="rounded-xl border border-white dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-2.5 shadow-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <StudentAvatar
                          name={stu.name}
                          src={stu.profilePic}
                          className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs"
                          fallbackClassName="bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200/70"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {stu.name}
                            </span>
                            {!stu.regNo && (
                              <span className="shrink-0 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800 px-1 py-0.5 text-[9px] font-bold text-amber-700 dark:text-amber-300">
                                Missing Reg No
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {clsObj ? formatClassTitle(clsObj) : 'Unassigned'} •{' '}
                            <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                              {regNo}
                            </span>
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => openSingleStudentCard(stu)}
                        className="min-h-[40px] shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5"
                      >
                        <IdCard className="h-3.5 w-3.5 shrink-0" />
                        <span>Card</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {filteredClasses.length === 0 && !showUnassignedCard ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <EmptyState
                icon={GraduationCap}
                title="No Classes Matched"
                description={
                  classSearch
                    ? `No classes matched "${classSearch}".`
                    : 'Create classes and enroll students to generate scannable student ID cards.'
                }
                action={
                  classSearch || classFilter !== 'all' ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setClassSearch('');
                        setClassFilter('all');
                      }}
                    >
                      Reset Filters
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5 sm:gap-4">
              {filteredClasses.map((cls) => {
                const roster = studentsByClassMap.get(cls.id) || [];
                const title = formatClassTitle(cls);
                const regReady = roster.filter((s) => Boolean(s.regNo || s.schoolId)).length;
                const readyPct = roster.length > 0 ? Math.round((regReady / roster.length) * 100) : 0;
                const previewRoster = roster.slice(0, 4);

                return (
                  <div
                    key={cls.id}
                    className="group rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-700 transition-all flex flex-col justify-between gap-4 min-w-0"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                            <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                            <span>Class Roster</span>
                          </div>
                          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5 truncate">
                            {title}
                          </h2>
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

                      {/* QR Readiness Progress Bar + Mini Student Avatars */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            {regReady} of {roster.length} QR-ready
                          </span>
                          <span className="font-bold text-indigo-600 dark:text-indigo-400">
                            {readyPct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-blue-500 transition-all duration-300"
                            style={{ width: `${readyPct}%` }}
                          />
                        </div>
                      </div>

                      {previewRoster.length > 0 && (
                        <div className="flex items-center justify-between pt-0.5">
                          <div className="flex -space-x-2">
                            {previewRoster.map((stu) => (
                              <StudentAvatar
                                key={stu.id}
                                name={stu.name}
                                src={stu.profilePic}
                                className="w-7 h-7 rounded-full ring-2 ring-white dark:ring-slate-900 text-[10px]"
                                fallbackClassName="bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300"
                              />
                            ))}
                            {roster.length > 4 && (
                              <div className="w-7 h-7 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 ring-2 ring-white dark:ring-slate-900 text-[10px] font-bold flex items-center justify-center">
                                +{roster.length - 4}
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[140px]">
                            {roster[0]?.name}
                            {roster.length > 1 ? ` +${roster.length - 1}` : ''}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openClassStep(cls.id)}
                        className="min-h-[44px] w-full font-semibold gap-1.5 px-2.5 text-xs sm:text-sm"
                      >
                        <Users className="h-4 w-4 shrink-0" />
                        <span className="truncate">Student List</span>
                      </Button>

                      <Button
                        type="button"
                        onClick={() =>
                          openClassBatchCards(roster, `No active students in ${title} yet.`)
                        }
                        disabled={roster.length === 0}
                        className="min-h-[44px] w-full bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5 px-2.5 text-xs sm:text-sm"
                      >
                        <Printer className="h-4 w-4 shrink-0" />
                        <span className="truncate">Print Cards</span>
                      </Button>
                    </div>
                  </div>
                );
              })}

              {showUnassignedCard && (
                <div className="rounded-2xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0">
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

                  <div className="grid grid-cols-2 gap-2 pt-3 border-t border-amber-200/70 dark:border-amber-800/60">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openClassStep(UNASSIGNED_CLASS_ID)}
                      className="min-h-[44px] w-full font-semibold gap-1.5 px-2.5 text-xs sm:text-sm"
                    >
                      <Users className="h-4 w-4 shrink-0" />
                      <span className="truncate">Student List</span>
                    </Button>
                    <Button
                      type="button"
                      onClick={() => openClassBatchCards(unassignedStudents)}
                      className="min-h-[44px] w-full bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1.5 px-2.5 text-xs sm:text-sm"
                    >
                      <Printer className="h-4 w-4 shrink-0" />
                      <span className="truncate">Print Cards</span>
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
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs space-y-3.5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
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
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {classStudents.length} active • {classQrReadyCount} QR-ready • {missingPhotoCount} no photo
                    {selectedBatchStudents.length > 0
                      ? ` • ${selectedBatchStudents.length} selected`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                {selectedBatchStudents.length > 0 ? (
                  <Button
                    type="button"
                    onClick={() => openClassBatchCards(selectedBatchStudents)}
                    className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2 w-full sm:w-auto"
                  >
                    <Printer className="h-4 w-4 shrink-0" />
                    <span>Preview / Print Selected ({selectedBatchStudents.length})</span>
                  </Button>
                ) : (
                  classStudents.length > 0 && (
                    <Button
                      type="button"
                      onClick={() => openClassBatchCards(classStudents)}
                      className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2 w-full sm:w-auto"
                    >
                      <IdCard className="h-4 w-4 shrink-0" />
                      <span>Print Entire Class ({classStudents.length})</span>
                    </Button>
                  )
                )}
              </div>
            </div>

            {/* Search, Filter Chips, Select All & Desktop View Toggle */}
            <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1 min-w-0">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Search student name, father name, Reg No, or +923 phone..."
                    className="pl-10 pr-11 h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/50"
                  />
                  {studentSearch && (
                    <button
                      type="button"
                      onClick={() => setStudentSearch('')}
                      aria-label="Clear student search"
                      className="absolute right-0.5 top-1/2 -translate-y-1/2 h-10 w-10 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 justify-between sm:justify-end">
                  {filteredClassStudents.length > 0 && (
                    <label className="inline-flex items-center gap-2.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 cursor-pointer select-none flex-1 sm:flex-initial justify-center">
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

                  {/* Desktop Grid/Table toggle (cards are always used below lg so 768px tablets never scroll horizontally) */}
                  <div className="hidden lg:inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-1">
                    <button
                      type="button"
                      onClick={() => setDesktopView('table')}
                      aria-label="Table view"
                      className={cn(
                        'min-h-[34px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors',
                        desktopView === 'table'
                          ? 'bg-white dark:bg-slate-900 text-indigo-600 shadow-xs'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      )}
                    >
                      <List className="h-3.5 w-3.5" />
                      <span>Table</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDesktopView('grid')}
                      aria-label="Cards view"
                      className={cn(
                        'min-h-[34px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors',
                        desktopView === 'grid'
                          ? 'bg-white dark:bg-slate-900 text-indigo-600 shadow-xs'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      )}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      <span>Cards</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Filter Chips */}
              <div className="flex items-center gap-2 overflow-x-auto scroll-touch pb-0.5">
                {(
                  [
                    { id: 'all', label: `All (${classStudents.length})` },
                    {
                      id: 'qr_ready',
                      label: `QR Ready (${classStudents.filter((s) => Boolean(s.regNo || s.schoolId)).length})`,
                    },
                    {
                      id: 'missing_photo',
                      label: `No Photo (${missingPhotoCount})`,
                    },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setStudentFilter(chip.id)}
                    className={cn(
                      'min-h-[38px] sm:min-h-[34px] shrink-0 rounded-xl px-3 py-1.5 text-xs font-bold border transition-colors',
                      studentFilter === chip.id
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 dark:bg-slate-800/50 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Student List: Empty State, Adaptive Card Grid (< lg or desktopView === 'grid'), Desktop Table (lg+ when table) */}
          {filteredClassStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <EmptyState
                icon={Users}
                title={studentSearch || studentFilter !== 'all' ? 'No Matching Students' : 'No Students in This Class'}
                description={
                  studentSearch
                    ? `No students in ${formatClassTitle(selectedClass)} matched "${studentSearch}".`
                    : studentFilter === 'missing_photo'
                      ? 'Every active student in this class already has a photo uploaded.'
                      : `Enroll or assign active students to ${formatClassTitle(selectedClass)} to generate ID cards.`
                }
                action={
                  studentSearch || studentFilter !== 'all' ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setStudentSearch('');
                        setStudentFilter('all');
                      }}
                    >
                      Reset Filters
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
              {/* Responsive Card Grid: 1 col on mobile (<640px), 2 cols on tablet (640-1023px), 3 cols on desktop Grid mode */}
              <div
                className={cn(
                  'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-3.5',
                  desktopView === 'table' && 'lg:hidden'
                )}
              >
                {filteredClassStudents.map((stu) => {
                  const isChecked = selectedStudentIds.includes(stu.id);
                  const regNo = stu.regNo || stu.schoolId || stu.id;
                  const guardianPhone = formatPkPhone(stu.whatsappPhone || stu.phone) || 'N/A';

                  return (
                    <div
                      key={stu.id}
                      className={cn(
                        'rounded-2xl border bg-white dark:bg-slate-900 p-3 shadow-xs transition-all flex flex-col justify-between gap-2.5 min-w-0',
                        isChecked
                          ? 'border-indigo-500 ring-1 ring-indigo-500/30 bg-indigo-50/20 dark:bg-indigo-950/15'
                          : 'border-slate-200 dark:border-slate-800 hover:border-indigo-200 dark:hover:border-indigo-800'
                      )}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <label className="flex items-center justify-center min-h-[44px] min-w-[34px] -ml-1 cursor-pointer shrink-0">
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleStudentSelection(stu.id)}
                            aria-label={`Select ${stu.name}`}
                          />
                        </label>

                        <StudentAvatar
                          name={stu.name}
                          src={stu.profilePic}
                          showMissingPhotoBadge
                          className="w-11 h-11 rounded-xl border border-slate-200 dark:border-slate-700 text-sm"
                          fallbackClassName="bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200/70"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <h3 className="font-bold text-sm text-slate-900 dark:text-white leading-snug truncate">
                              {stu.name}
                            </h3>
                            {!stu.regNo && (
                              <span className="shrink-0 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                                Missing Reg No
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            Father: {stu.fatherName?.trim() || '—'}
                          </p>
                          <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11px]">
                            <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/70 dark:border-blue-800 px-1.5 py-0.5 font-mono font-bold text-blue-700 dark:text-blue-300 truncate max-w-[48%]">
                              {regNo}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800 px-1.5 py-0.5 font-mono font-semibold text-emerald-700 dark:text-emerald-300 truncate">
                              <Phone className="h-3 w-3 shrink-0" />
                              <span className="truncate">{guardianPhone}</span>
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

              {/* Roomy Desktop Table View (lg+ only, when desktopView === 'table') */}
              {desktopView === 'table' && (
                <div className="hidden lg:block rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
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
                          <th className="hidden xl:table-cell py-3.5 px-3">Father Name</th>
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
                          const fatherDisplay = stu.fatherName?.trim() || '—';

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
                              <td className="py-3 px-3 max-w-[230px] xl:max-w-none">
                                <div className="flex items-center gap-3 min-w-0">
                                  <StudentAvatar
                                    name={stu.name}
                                    src={stu.profilePic}
                                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs"
                                    fallbackClassName="bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200/70"
                                  />
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 dark:text-white truncate">
                                      {stu.name}
                                    </div>
                                    <div className="xl:hidden text-xs text-slate-500 dark:text-slate-400 truncate">
                                      Father: {fatherDisplay}
                                    </div>
                                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                                      {stu.schoolId}
                                      {!stu.profilePic ? ' • No photo' : ''}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="hidden xl:table-cell py-3 px-3 text-slate-600 dark:text-slate-300 font-medium truncate max-w-[200px]">
                                {fatherDisplay}
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <div className="inline-flex flex-col items-start gap-1">
                                  <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/70 dark:border-blue-800 px-2 py-0.5 font-mono text-xs font-bold text-blue-700 dark:text-blue-300">
                                    {regNo}
                                  </span>
                                  {!stu.regNo && (
                                    <span className="inline-flex items-center rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                      Missing Reg No
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
                                  <Phone className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                  {guardianPhone}
                                </span>
                              </td>
                              <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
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
              )}
            </>
          )}

          {/* Floating Sticky Selection Action Bar for Long Mobile/Tablet Lists */}
          {selectedBatchStudents.length > 0 && (
            <div className="fixed left-3 right-3 md:left-auto md:right-6 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-5 z-40 rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-slate-900 dark:bg-slate-950 text-white shadow-2xl px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="inline-flex h-8 min-w-[32px] px-2 items-center justify-center rounded-lg bg-indigo-600 text-xs font-extrabold">
                  {selectedBatchStudents.length}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate">
                    Student{selectedBatchStudents.length === 1 ? '' : 's'} Selected
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedStudentIds([])}
                    className="text-[11px] text-slate-300 hover:text-white underline"
                  >
                    Clear selection
                  </button>
                </div>
              </div>

              <Button
                type="button"
                onClick={() => openClassBatchCards(selectedBatchStudents)}
                className="min-h-[44px] bg-indigo-600 hover:bg-indigo-500 text-white font-bold gap-2 shrink-0 px-4"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Preview & Print ({selectedBatchStudents.length})</span>
              </Button>
            </div>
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
        schoolSubtitle={schoolSubtitle}
        schoolLogoUrl={activeTenant?.logoUrl}
        academicYear={academicYear}
        printedByName={authUser?.name}
        printedByRole={authUser?.role}
      />
    </div>
  );
}

export default StudentCardsPage;
