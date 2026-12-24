import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  BookOpen,
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Download,
  ExternalLink,
  GraduationCap,
  IdCard,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Pencil,
  Phone,
  Printer,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { getAllClasses, getAllUsers } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '@/lib/events';
import { isActiveEnrolledStudent } from '@/lib/teacher/teacherScope';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  hasModuleEnabled,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchBar } from '@/components/common/SearchBar';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { BentoSkeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';
import {
  buildUserSearchFields,
  matchesSmartSearch,
  smartSearchFilter,
  type SmartSearchField,
} from '@/lib/search/smartSearch';
import {
  StudentAvatar,
  StudentCardModal,
} from '@/components/cards/StudentCardModal';
import {
  DEFAULT_CARD_VALIDITY_LABEL,
  MAX_PYTHON_ID_CARDS_BATCH,
  downloadOrPrintA4IdCards,
  downloadSmartIdCardsPdf,
} from '@/lib/pdf/idCardPrinter';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  resolveCanonicalCardContact,
  resolveCanonicalCardRegNo,
  sanitizeCardAssetUri,
} from '@/lib/pdf/idCardSpec';
import { cn } from '@/lib/utils';

const UNASSIGNED_CLASS_ID = '__unassigned__';

type ClassFilterMode = 'all' | 'populated' | 'empty';
type StudentFilterMode =
  | 'all'
  | 'print_ready'
  | 'missing_reg_no'
  | 'missing_photo'
  | 'invalid_contact';
type DesktopViewMode = 'table' | 'grid';
type PageSizeOption = 24 | 50 | 100;

const PAGE_SIZE_OPTIONS: PageSizeOption[] = [24, 50, 100];

interface StudentCardReadiness {
  canonicalRegNo: string;
  hasExplicitRegNo: boolean;
  hasPhoto: boolean;
  contactFormatted: string;
  hasValidPhone: boolean;
  isPrintReady: boolean;
}

function isActivePrintableStudent(u: User): boolean {
  return isActiveEnrolledStudent(u) && u.status === 'active';
}

function getStudentCardReadiness(stu: User): StudentCardReadiness {
  const hasExplicitRegNo = Boolean(stu.regNo?.trim());
  const canonicalRegNo = resolveCanonicalCardRegNo(stu, 'BLS');
  const hasPhoto = Boolean(sanitizeCardAssetUri(stu.profilePic));
  const contact = resolveCanonicalCardContact(stu.whatsappPhone, stu.phone);
  const isPrintReady = hasExplicitRegNo && hasPhoto && contact.isValid;
  return {
    canonicalRegNo,
    hasExplicitRegNo,
    hasPhoto,
    contactFormatted: contact.formatted,
    hasValidPhone: contact.isValid,
    isPrintReady,
  };
}

function formatClassTitle(cls: Class): string {
  return cls.section ? `${cls.name} (${cls.section})` : cls.name;
}

function buildStudentCardSearchFields(stu: User, classLabel?: string): SmartSearchField[] {
  const canonicalRegNo = resolveCanonicalCardRegNo(stu, '');
  const contact = resolveCanonicalCardContact(stu.whatsappPhone, stu.phone).formatted;
  return [
    ...buildUserSearchFields(stu, classLabel),
    { value: canonicalRegNo, weight: 1.5, isId: true },
    { value: contact, weight: 1.25, isPhone: true },
  ];
}

function matchesStudentQuery(stu: User, query: string, classLabel?: string): boolean {
  return matchesSmartSearch(buildStudentCardSearchFields(stu, classLabel), query);
}

function readTenantScopedStorage(baseKey: string, tenantId: string): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    const scoped = localStorage.getItem(`${baseKey}_${tenantId}`)?.trim();
    if (scoped) return scoped;
    if (tenantId === DEFAULT_TENANT_ID) {
      return localStorage.getItem(baseKey)?.trim() || '';
    }
  } catch {
    /* ignore storage errors */
  }
  return '';
}

function getValidityStorageKey(tenantId: string): string {
  return `bls_card_validity_${tenantId}`;
}

function readPersistedValidityLabel(tenantId: string, academicYear: string): string {
  if (typeof localStorage !== 'undefined') {
    try {
      const stored = localStorage.getItem(getValidityStorageKey(tenantId))?.trim();
      if (stored) return stored;
    } catch {
      /* ignore storage errors */
    }
  }
  const cleanYear = academicYear.trim();
  if (cleanYear && cleanYear !== '2026-2027') {
    return `Session ${cleanYear}`;
  }
  return DEFAULT_CARD_VALIDITY_LABEL;
}

function useMediaQueryMatch(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    if (typeof window.matchMedia === 'function') {
      return window.matchMedia(query).matches;
    }
    return window.innerWidth >= 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [query]);

  return matches;
}

export function StudentCardsPage() {
  const { user: authUser, activeTenant } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const isDesktopLg = useMediaQueryMatch('(min-width: 1024px)');

  const urlClassId = searchParams.get('classId') || '';
  const urlStudentId = searchParams.get('studentId') || '';

  const tenantId = normalizeTenantId(activeTenant?.id);
  const isSuperAdminWithoutCampus = activeTenant?.id === SUPERADMIN_TENANT_ID;
  const hasProPrintModule = hasModuleEnabled('pro_print', activeTenant);
  const canViewUsers = hasUserPermission(authUser, 'users.view');
  const canExportReports = hasUserPermission(authUser, 'reports.export');
  const canEditUsers =
    authUser?.role === 'admin' && hasUserPermission(authUser, 'users.edit');
  const canLoadData = !isSuperAdminWithoutCampus && hasProPrintModule && canViewUsers;

  const [storageTick, setStorageTick] = useState(0);
  const [classSearch, setClassSearch] = useState('');
  const [classFilter, setClassFilter] = useState<ClassFilterMode>('all');
  const [studentSearch, setStudentSearch] = useState('');
  const [studentFilter, setStudentFilter] = useState<StudentFilterMode>('all');
  const [desktopView, setDesktopView] = useState<DesktopViewMode>('table');
  const [pageSize, setPageSize] = useState<PageSizeOption>(24);
  const [currentPage, setCurrentPage] = useState(1);

  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [modalStudentIds, setModalStudentIds] = useState<string[]>([]);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);

  const [isDirectPrinting, setIsDirectPrinting] = useState(false);
  const [isDirectDownloading, setIsDirectDownloading] = useState(false);
  const [isEditingValidity, setIsEditingValidity] = useState(false);
  const [isValidityPanelOpen, setIsValidityPanelOpen] = useState(false);

  const handledDeepLinkRef = useRef<string>('');

  const classesQuery = useQuery({
    queryKey: ['classes', tenantId],
    queryFn: getAllClasses,
    enabled: canLoadData,
  });

  const usersQuery = useQuery({
    queryKey: ['users', tenantId],
    queryFn: getAllUsers,
    enabled: canLoadData,
  });

  const classes = classesQuery.data ?? [];
  const users = usersQuery.data ?? [];

  const invalidateClasses = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['classes'] });
  }, [queryClient]);

  const invalidateUsers = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  }, [queryClient]);

  useEventListener(EVENTS.CLASS_CHANGE, invalidateClasses);
  useEventListener(EVENTS.USER_CHANGE, invalidateUsers);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (e: StorageEvent) => {
      setStorageTick((t) => t + 1);
      if (!e.key || e.key.includes('users')) {
        invalidateUsers();
      }
      if (!e.key || e.key.includes('classes')) {
        invalidateClasses();
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [invalidateClasses, invalidateUsers]);

  const handleManualRefresh = async () => {
    await Promise.all([classesQuery.refetch(), usersQuery.refetch()]);
    setStorageTick((t) => t + 1);
  };

  const isLoading = classesQuery.isLoading || usersQuery.isLoading;
  const isFetching = classesQuery.isFetching || usersQuery.isFetching;
  const isError = classesQuery.isError || usersQuery.isError;
  const queryErrorMessage =
    (classesQuery.error instanceof Error && classesQuery.error.message) ||
    (usersQuery.error instanceof Error && usersQuery.error.message) ||
    'Failed to fetch campus classes and student roster.';

  const schoolName = useMemo(() => {
    void storageTick;
    return (
      activeTenant?.schoolName?.trim() ||
      readTenantScopedStorage('bls_school_name', tenantId) ||
      DEFAULT_SCHOOL_NAME
    );
  }, [activeTenant?.schoolName, tenantId, storageTick]);

  const academicYear = useMemo(() => {
    void storageTick;
    return (
      activeTenant?.academicYear?.trim() ||
      readTenantScopedStorage('bls_academic_year', tenantId) ||
      '2026-2027'
    );
  }, [activeTenant?.academicYear, tenantId, storageTick]);

  const schoolLogoUrl = useMemo(() => {
    void storageTick;
    const scopedLogo = sanitizeCardAssetUri(readTenantScopedStorage('bls_school_logo', tenantId));
    const tenantLogo = sanitizeCardAssetUri(activeTenant?.logoUrl);
    return scopedLogo || tenantLogo || BUNDLED_DEFAULT_LOGO_PATH;
  }, [activeTenant?.logoUrl, tenantId, storageTick]);

  const schoolSubtitle = useMemo(() => {
    const addr = activeTenant?.address?.trim();
    return addr ? `${addr} • Official Identity Card` : DEFAULT_SCHOOL_SUBTITLE;
  }, [activeTenant?.address]);

  const [validityLabel, setValidityLabel] = useState<string>(() =>
    readPersistedValidityLabel(tenantId, academicYear)
  );

  useEffect(() => {
    setValidityLabel(readPersistedValidityLabel(tenantId, academicYear));
  }, [tenantId, academicYear, storageTick]);

  const handleValidityChange = useCallback(
    (nextValue: string) => {
      const cleaned = nextValue.trim() || DEFAULT_CARD_VALIDITY_LABEL;
      setValidityLabel(cleaned);
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(getValidityStorageKey(tenantId), cleaned);
        } catch {
          /* ignore quota errors */
        }
      }
    },
    [tenantId]
  );

  const validityPresets = useMemo(() => {
    const cleanYear = academicYear.trim();
    const yearMatches = cleanYear.match(/\d{4}/g);
    const startYear = yearMatches?.[0] ? Number(yearMatches[0]) : 2026;
    const endYear = yearMatches?.[1] ? Number(yearMatches[1]) : startYear + 1;
    const presets = [
      DEFAULT_CARD_VALIDITY_LABEL,
      `Valid from ${startYear} - ${endYear}`,
      cleanYear ? `Session ${cleanYear}` : null,
    ].filter((v): v is string => Boolean(v && v.trim()));
    return Array.from(new Set(presets));
  }, [academicYear]);

  const activeStudents = useMemo(
    () => users.filter(isActivePrintableStudent).sort((a, b) => a.name.localeCompare(b.name)),
    [users]
  );

  const activeStudentByIdMap = useMemo(() => {
    const map = new Map<string, User>();
    for (const stu of activeStudents) {
      map.set(stu.id, stu);
    }
    return map;
  }, [activeStudents]);

  const readinessByIdMap = useMemo(() => {
    const map = new Map<string, StudentCardReadiness>();
    for (const stu of activeStudents) {
      map.set(stu.id, getStudentCardReadiness(stu));
    }
    return map;
  }, [activeStudents]);

  const modalStudents = useMemo(
    () =>
      modalStudentIds
        .map((id) => activeStudentByIdMap.get(id))
        .filter((s): s is User => Boolean(s)),
    [modalStudentIds, activeStudentByIdMap]
  );

  useEffect(() => {
    if (isCardModalOpen && !isLoading && modalStudentIds.length > 0 && modalStudents.length === 0) {
      setIsCardModalOpen(false);
      toast.info('Selected student is no longer in the active roster.');
    }
  }, [isCardModalOpen, isLoading, modalStudentIds.length, modalStudents.length]);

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
      const bucketKey =
        stu.classId && classByIdMap.has(stu.classId) ? stu.classId : UNASSIGNED_CLASS_ID;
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
    const sorted = [...classes]
      .sort((a, b) => formatClassTitle(a).localeCompare(formatClassTitle(b)))
      .filter((cls) => {
        const rosterCount = (studentsByClassMap.get(cls.id) || []).length;
        if (classFilter === 'populated' && rosterCount === 0) return false;
        if (classFilter === 'empty' && rosterCount > 0) return false;
        return true;
      });

    if (!classSearch.trim()) return sorted;
    return smartSearchFilter(sorted, classSearch, (cls) => [
      cls.name,
      cls.section,
      formatClassTitle(cls),
      `${cls.name} ${cls.section}`,
      `${cls.name}-${cls.section}`,
    ]);
  }, [classes, classSearch, classFilter, studentsByClassMap]);

  const globalQuickStudentMatches = useMemo(() => {
    if (classSearch.trim().length < 2) return [];
    return smartSearchFilter(activeStudents, classSearch, (stu) => {
      const cls = stu.classId ? classByIdMap.get(stu.classId) : undefined;
      return buildStudentCardSearchFields(stu, cls ? formatClassTitle(cls) : '');
    }).slice(0, 6);
  }, [activeStudents, classSearch, classByIdMap]);

  const classStudents = useMemo(() => {
    if (!urlClassId) return [];
    return studentsByClassMap.get(urlClassId) || [];
  }, [urlClassId, studentsByClassMap]);

  const classStudentIdSet = useMemo(
    () => new Set(classStudents.map((s) => s.id)),
    [classStudents]
  );

  // Prune stale selections whenever class roster updates
  useEffect(() => {
    setSelectedStudentIds((prev) => {
      if (prev.length === 0) return prev;
      const pruned = prev.filter((id) => classStudentIdSet.has(id));
      return pruned.length === prev.length ? prev : pruned;
    });
  }, [classStudentIdSet]);

  const selectedIdSet = useMemo(() => new Set(selectedStudentIds), [selectedStudentIds]);

  const globalTelemetry = useMemo(() => {
    let printReady = 0;
    let missingRegNo = 0;
    let missingPhoto = 0;
    let invalidContact = 0;
    for (const stu of activeStudents) {
      const r = readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
      if (r.isPrintReady) printReady += 1;
      if (!r.hasExplicitRegNo) missingRegNo += 1;
      if (!r.hasPhoto) missingPhoto += 1;
      if (!r.hasValidPhone) invalidContact += 1;
    }
    return {
      total: activeStudents.length,
      printReady,
      missingRegNo,
      missingPhoto,
      invalidContact,
      readyPct:
        activeStudents.length > 0 ? Math.round((printReady / activeStudents.length) * 100) : 0,
    };
  }, [activeStudents, readinessByIdMap]);

  const classTelemetry = useMemo(() => {
    let printReady = 0;
    let missingRegNo = 0;
    let missingPhoto = 0;
    let invalidContact = 0;
    for (const stu of classStudents) {
      const r = readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
      if (r.isPrintReady) printReady += 1;
      if (!r.hasExplicitRegNo) missingRegNo += 1;
      if (!r.hasPhoto) missingPhoto += 1;
      if (!r.hasValidPhone) invalidContact += 1;
    }
    return {
      total: classStudents.length,
      printReady,
      missingRegNo,
      missingPhoto,
      invalidContact,
    };
  }, [classStudents, readinessByIdMap]);

  const filteredClassStudents = useMemo(() => {
    const statusFiltered = classStudents.filter((stu) => {
      const r = readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
      if (studentFilter === 'print_ready' && !r.isPrintReady) return false;
      if (studentFilter === 'missing_reg_no' && r.hasExplicitRegNo) return false;
      if (studentFilter === 'missing_photo' && r.hasPhoto) return false;
      if (studentFilter === 'invalid_contact' && r.hasValidPhone) return false;
      return true;
    });
    if (!studentSearch.trim()) return statusFiltered;
    const classLabel = selectedClass ? formatClassTitle(selectedClass) : '';
    return smartSearchFilter(statusFiltered, studentSearch, (stu) =>
      buildStudentCardSearchFields(stu, classLabel)
    );
  }, [classStudents, studentSearch, studentFilter, readinessByIdMap, selectedClass]);

  // Reset pagination when navigating or changing search/filter/pageSize
  useEffect(() => {
    setSelectedStudentIds([]);
    setStudentSearch('');
    setStudentFilter('all');
    setCurrentPage(1);
    setIsValidityPanelOpen(false);
    setIsEditingValidity(false);
  }, [urlClassId]);

  useEffect(() => {
    setCurrentPage(1);
  }, [studentSearch, studentFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredClassStudents.length / pageSize));
  const clampedPage = Math.min(Math.max(1, currentPage), totalPages);
  const pageStartIndex = (clampedPage - 1) * pageSize;

  const paginatedClassStudents = useMemo(
    () => filteredClassStudents.slice(pageStartIndex, pageStartIndex + pageSize),
    [filteredClassStudents, pageStartIndex, pageSize]
  );

  // One-shot ?studentId= deep-link handler
  useEffect(() => {
    if (!urlStudentId) {
      handledDeepLinkRef.current = '';
      return;
    }
    if (!canLoadData || isLoading || isError) return;
    if (handledDeepLinkRef.current === urlStudentId) return;

    handledDeepLinkRef.current = urlStudentId;
    const normalizedParam = urlStudentId.trim();
    const target = activeStudents.find(
      (stu) =>
        stu.id === normalizedParam ||
        stu.schoolId === normalizedParam ||
        (stu.regNo && stu.regNo.trim() === normalizedParam)
    );

    if (!target) {
      toast.warning(
        `Student "${normalizedParam}" was not found in the active campus roster.`
      );
      const next = new URLSearchParams(searchParams);
      next.delete('studentId');
      setSearchParams(next, { replace: true });
      return;
    }

    setModalStudentIds([target.id]);
    setIsCardModalOpen(true);

    const targetClassBucket =
      target.classId && classByIdMap.has(target.classId)
        ? target.classId
        : UNASSIGNED_CLASS_ID;
    if (!urlClassId) {
      const next = new URLSearchParams(searchParams);
      next.set('classId', targetClassBucket);
      setSearchParams(next, { replace: true });
    }
  }, [
    urlStudentId,
    canLoadData,
    isLoading,
    isError,
    activeStudents,
    classByIdMap,
    urlClassId,
    searchParams,
    setSearchParams,
  ]);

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
    setModalStudentIds([stu.id]);
    setIsCardModalOpen(true);
  };

  const openClassBatchCards = (targetStudents: User[], emptyLabel?: string) => {
    if (!canExportReports) {
      toast.error('Export & printing requires the "reports.export" permission.');
      return;
    }
    if (targetStudents.length === 0) {
      toast.info(emptyLabel || 'No active students found in this class.');
      return;
    }
    if (targetStudents.length > MAX_PYTHON_ID_CARDS_BATCH) {
      toast.info(
        `Loaded ${targetStudents.length} cards. Large exports are safely chunked in batches of ${MAX_PYTHON_ID_CARDS_BATCH}.`
      );
    }
    setModalStudentIds(targetStudents.map((s) => s.id));
    setIsCardModalOpen(true);
  };

  const buildPagePrintOptions = useCallback(
    (count: number, slug: string) => ({
      schoolName,
      schoolSubtitle,
      schoolLogoUrl,
      academicYear,
      validityLabel,
      printedByName: authUser?.name,
      printedByRole: authUser?.role,
      filename: `bls_id_cards_${slug}_${count}.pdf`,
      classes,
    }),
    [schoolName, schoolSubtitle, schoolLogoUrl, academicYear, validityLabel, authUser?.name, authUser?.role, classes]
  );

  const handleDirectPrint = async (targetStudents: User[], slug = 'selection') => {
    if (!canExportReports) {
      toast.error('Export & printing requires the "reports.export" permission.');
      return;
    }
    if (targetStudents.length === 0 || isDirectPrinting) return;
    setIsDirectPrinting(true);
    try {
      if (targetStudents.length > MAX_PYTHON_ID_CARDS_BATCH) {
        toast.info(
          `Preparing ${targetStudents.length} ID cards in batches of ${MAX_PYTHON_ID_CARDS_BATCH}...`
        );
      }
      const res = await downloadOrPrintA4IdCards(
        targetStudents,
        classes,
        buildPagePrintOptions(targetStudents.length, slug)
      );
      if (res.ok) {
        toast.success(
          res.mode === 'python_pdf'
            ? `Generated A4 PDF (${res.count} card${res.count === 1 ? '' : 's'}).`
            : `Print preview opened (${res.count} card${res.count === 1 ? '' : 's'}).`
        );
      } else if (res.mode === 'popup_blocked') {
        toast.error('Unable to start printing on this device. Please use Download A4 PDF instead.');
      }
    } catch {
      toast.error('Failed to print ID cards.');
    } finally {
      setIsDirectPrinting(false);
    }
  };

  const handleDirectDownloadPdf = async (targetStudents: User[], slug = 'selection') => {
    if (!canExportReports) {
      toast.error('Export & printing requires the "reports.export" permission.');
      return;
    }
    if (targetStudents.length === 0 || isDirectDownloading) return;
    setIsDirectDownloading(true);
    try {
      if (targetStudents.length > MAX_PYTHON_ID_CARDS_BATCH) {
        toast.info(
          `Downloading ${targetStudents.length} ID cards in batches of ${MAX_PYTHON_ID_CARDS_BATCH}...`
        );
      }
      const res = await downloadSmartIdCardsPdf(
        targetStudents,
        classes,
        buildPagePrintOptions(targetStudents.length, slug)
      );
      if (res.ok) {
        toast.success(
          `Downloaded A4 ID Card PDF (${targetStudents.length} card${targetStudents.length === 1 ? '' : 's'}).`
        );
      } else {
        toast.error('Failed to generate ID Card PDF.');
      }
    } catch {
      toast.error('Unable to generate ID Card PDF.');
    } finally {
      setIsDirectDownloading(false);
    }
  };

  const visibleSelectedCount = useMemo(() => {
    let count = 0;
    for (const s of filteredClassStudents) {
      if (selectedIdSet.has(s.id)) count += 1;
    }
    return count;
  }, [filteredClassStudents, selectedIdSet]);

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

  const selectedBatchStudents = useMemo(
    () => classStudents.filter((s) => selectedIdSet.has(s.id)),
    [classStudents, selectedIdSet]
  );

  const showUnassignedCard = useMemo(() => {
    if (unassignedStudents.length === 0 || classFilter === 'empty') return false;
    if (!classSearch.trim()) return true;
    return matchesSmartSearch(['Unassigned Students', 'Needs Class Assignment'], classSearch);
  }, [unassignedStudents.length, classFilter, classSearch]);

  // Modal single-student Prev/Next stepping
  const modalNavList = filteredClassStudents.length > 0 ? filteredClassStudents : activeStudents;
  const isSingleModal = modalStudents.length === 1;
  const singleModalIdx = isSingleModal
    ? modalNavList.findIndex((s) => s.id === modalStudents[0].id)
    : -1;
  const modalPositionLabel =
    isSingleModal && singleModalIdx >= 0
      ? `${singleModalIdx + 1} of ${modalNavList.length}`
      : undefined;

  const handleModalPrevStudent =
    isSingleModal && singleModalIdx > 0
      ? () => {
          const prev = modalNavList[singleModalIdx - 1];
          setModalStudentIds([prev.id]);
        }
      : undefined;

  const handleModalNextStudent =
    isSingleModal && singleModalIdx >= 0 && singleModalIdx < modalNavList.length - 1
      ? () => {
          const next = modalNavList[singleModalIdx + 1];
          setModalStudentIds([next.id]);
        }
      : undefined;

  // ================= RBAC, TENANT & MODULE GATES =================
  if (isSuperAdminWithoutCampus) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <EmptyState
          icon={ShieldAlert}
          title="Select a Campus First"
          description="You are viewing the global SuperAdmin control plane. Select or impersonate a campus tenant before managing or printing Student ID Cards."
          action={
            <Button asChild className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold">
              <Link to="/superadmin/tenants">Open Campus Directory</Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (!hasProPrintModule) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <EmptyState
          icon={Lock}
          title="ID Card Studio Locked"
          description="The Pro Print & ID Card Studio module (pro_print) is disabled for this campus plan. Enable pro_print or upgrade your campus plan to print CR80 Student ID Cards."
        />
      </div>
    );
  }

  if (!canViewUsers) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <EmptyState
          icon={ShieldAlert}
          title="Access Restricted"
          description="Your account does not hold the directory view permission (users.view) required to open the Student ID Card Studio."
        />
      </div>
    );
  }

  const showStepSkeleton = isLoading && Boolean(urlClassId);

  return (
    <div
      className={cn(
        'space-y-4 sm:space-y-6 min-w-0',
        selectedBatchStudents.length > 0 ? 'pb-44 sm:pb-28' : 'pb-4'
      )}
    >
      {/* Compact Hero Header + Interactive 2-Step Segmented Stepper + Refresh */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/70 px-2.5 py-1 text-[11px] font-bold text-indigo-700 dark:text-indigo-400 mb-1.5">
            <QrCode className="h-3.5 w-3.5 shrink-0" />
            <span>ISO-18004 Scannable Student ID Studio</span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight">
            Student ID Cards
          </h1>
          <p className="hidden sm:block text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            {schoolName} • Pick a class, verify ID card readiness, and print or download A4 sheets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={handleManualRefresh}
            disabled={isFetching}
            aria-label="Refresh student roster and classes"
            className="min-h-[44px] px-3.5 rounded-xl border-slate-200 dark:border-slate-700 font-semibold gap-1.5"
          >
            <RefreshCw className={cn('h-4 w-4 shrink-0', isFetching && 'animate-spin')} />
            <span className="hidden sm:inline">{isFetching ? 'Syncing...' : 'Refresh'}</span>
          </Button>

          <nav
            aria-label="Student ID Card workflow steps"
            className={cn(
              'grid sm:inline-flex items-center gap-1 rounded-2xl bg-slate-100 dark:bg-slate-800/80 p-1 border border-slate-200 dark:border-slate-700 shrink-0',
              isCardModalOpen ? 'grid-cols-3' : 'grid-cols-2'
            )}
          >
            <button
              type="button"
              onClick={backToClasses}
              className={cn(
                'min-h-[44px] px-3 sm:px-4 rounded-xl text-xs font-bold transition-all text-center truncate',
                !selectedClass
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-white/70 dark:hover:bg-slate-900/60'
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
                'min-h-[44px] px-3 sm:px-4 rounded-xl text-xs font-bold transition-all text-center truncate disabled:opacity-50',
                selectedClass && !isCardModalOpen
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-white/70 dark:hover:bg-slate-900/60'
              )}
            >
              2. Class Roster
            </button>

            {isCardModalOpen && (
              <span className="min-h-[44px] px-3 sm:px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center truncate bg-emerald-600 text-white shadow-xs">
                Live Card
              </span>
            )}
          </nav>
        </div>
      </div>

      {/* Persistent Campus Validity Bar (Expanded in Step 1, Compact Strip by default in Step 2) */}
      {selectedClass && !isValidityPanelOpen ? (
        <div className="rounded-2xl border border-slate-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 px-3 py-2 sm:px-3.5 shadow-xs flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/70 flex items-center justify-center shrink-0">
              <CalendarCheck2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="min-w-0 flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-600 dark:text-slate-300 shrink-0">
                Validity:
              </span>
              <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {validityLabel}
              </span>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => setIsValidityPanelOpen(true)}
            aria-expanded={false}
            className="min-h-[44px] px-3 rounded-xl border-slate-200 dark:border-indigo-700/70 text-indigo-700 dark:text-indigo-400 font-bold text-xs shrink-0"
          >
            Change
          </Button>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 p-3 sm:p-3.5 shadow-xs space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="h-9 w-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/70 flex items-center justify-center shrink-0">
                  <CalendarCheck2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Campus Card Validity
                  </div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                    {validityLabel}
                  </div>
                </div>
              </div>

              {selectedClass && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setIsValidityPanelOpen(false);
                    setIsEditingValidity(false);
                  }}
                  aria-expanded={true}
                  className="sm:hidden min-h-[44px] px-3 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 shrink-0"
                >
                  Hide
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {validityPresets.map((preset) => {
                const active = validityLabel === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleValidityChange(preset)}
                    className={cn(
                      'min-h-[44px] px-3 rounded-xl text-xs font-bold border transition-colors',
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-700/70'
                    )}
                  >
                    {preset}
                  </button>
                );
              })}
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsEditingValidity((v) => !v)}
                className="min-h-[44px] px-3 rounded-xl border-slate-200 dark:border-indigo-700/70 text-indigo-700 dark:text-indigo-400 font-bold text-xs gap-1.5"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>{isEditingValidity ? 'Done' : 'Custom'}</span>
              </Button>
              {selectedClass && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setIsValidityPanelOpen(false);
                    setIsEditingValidity(false);
                  }}
                  aria-expanded={true}
                  className="hidden sm:inline-flex min-h-[44px] px-3 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 shrink-0"
                >
                  Hide
                </Button>
              )}
            </div>
          </div>

          {isEditingValidity && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <Input
                aria-label="Campus card validity label"
                value={validityLabel}
                onChange={(e) => handleValidityChange(e.target.value)}
                placeholder={DEFAULT_CARD_VALIDITY_LABEL}
                className="h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/50 text-base sm:text-sm not-italic font-semibold"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  handleValidityChange(DEFAULT_CARD_VALIDITY_LABEL);
                  setIsEditingValidity(false);
                }}
                className="min-h-[44px] shrink-0 font-semibold text-xs"
              >
                Reset Default
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Step 1 KPI Grid — 4 Cards Visible Across ALL Breakpoints */}
      {!selectedClass && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs min-w-0">
            <div className="flex items-center justify-between text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Classes</span>
              <BookOpen className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">
              {classes.length}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {unassignedStudents.length > 0 ? `+ ${unassignedStudents.length} unassigned` : 'Active sections'}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs min-w-0">
            <div className="flex items-center justify-between text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Active Students</span>
              <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            </div>
            <div className="mt-1.5 text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white">
              {globalTelemetry.total}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Enrolled &amp; printable
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs min-w-0">
            <div className="flex items-center justify-between text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Print Ready</span>
              <BadgeCheck className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-1.5">
              <span className="text-xl sm:text-2xl font-extrabold text-indigo-600 dark:text-indigo-400">
                {globalTelemetry.printReady}
              </span>
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                ({globalTelemetry.readyPct}%)
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {globalTelemetry.missingPhoto} no photo • {globalTelemetry.missingRegNo} no RegNo
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-indigo-800/70 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs min-w-0">
            <div className="flex items-center justify-between text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Validity</span>
              <CreditCard className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            </div>
            <div className="mt-1.5 text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
              {validityLabel}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Session {academicYear}
            </div>
          </div>
        </div>
      )}

      {/* Loading / Error / Main Content */}
      {isLoading ? (
        showStepSkeleton ? (
          <TableSkeleton />
        ) : (
          <BentoSkeleton />
        )
      ) : isError ? (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-white dark:bg-slate-900">
          <EmptyState
            icon={AlertTriangle}
            title="Unable to Load Campus Roster"
            description={queryErrorMessage}
            action={
              <Button
                type="button"
                onClick={handleManualRefresh}
                className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2"
              >
                <RefreshCw className="h-4 w-4 shrink-0" />
                <span>Retry Load</span>
              </Button>
            }
          />
        </div>
      ) : !selectedClass ? (
        /* ================= STEP 1: CLASS CARDS GRID + INSTANT STUDENT SEARCH ================= */
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <SearchBar
                value={classSearch}
                onChange={setClassSearch}
                onEnter={() => {
                  if (globalQuickStudentMatches.length === 1) {
                    openSingleStudentCard(globalQuickStudentMatches[0]);
                  }
                }}
                enableShortcut={!selectedClass}
                showResultCount
                resultCount={filteredClasses.length}
                totalCount={classes.length}
                placeholder="Search class OR jump to any student (Name, RegNo, +923, CNIC)..."
                ariaLabel="Search classes or jump to any student"
                className="w-full md:max-w-md"
              />

              {activeStudents.length > 0 && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full md:w-auto">
                  {activeStudents.length > MAX_PYTHON_ID_CARDS_BATCH && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!canExportReports || isDirectDownloading}
                      onClick={() => handleDirectDownloadPdf(activeStudents, 'all_active')}
                      className="min-h-[44px] font-semibold gap-2 border-slate-300 dark:border-indigo-700/70"
                    >
                      {isDirectDownloading ? (
                        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                      ) : (
                        <Download className="h-4 w-4 shrink-0" />
                      )}
                      <span>Chunked A4 PDF ({activeStudents.length})</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    disabled={!canExportReports}
                    onClick={() => openClassBatchCards(activeStudents)}
                    className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-2 w-full md:w-auto shrink-0"
                  >
                    <Printer className="h-4 w-4 shrink-0" />
                    <span>Print All Active Students ({activeStudents.length})</span>
                  </Button>
                </div>
              )}
            </div>

            {!canExportReports && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-200">
                <Lock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  Read-only roster mode: printing and PDF export require the <code className="font-mono font-bold">reports.export</code> permission.
                </span>
              </div>
            )}

            {/* Class Filter Chips */}
            <div className="flex items-center gap-2 overflow-x-auto overscroll-x-contain pb-0.5">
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
                    'min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors',
                    classFilter === tab.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-700/70'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Instant Student Quick Matches across all classes */}
          {globalQuickStudentMatches.length > 0 && (
            <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/50 dark:bg-indigo-950/25 p-3.5 sm:p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                  <span>Instant Student Card Matches ({globalQuickStudentMatches.length})</span>
                </div>
                <span className="text-[11px] text-slate-600 dark:text-slate-300">
                  1-tap preview
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                {globalQuickStudentMatches.map((stu) => {
                  const clsObj = stu.classId ? classByIdMap.get(stu.classId) : undefined;
                  const readiness = readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
                  return (
                    <div
                      key={stu.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-2.5 shadow-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <StudentAvatar
                          name={stu.name}
                          src={stu.profilePic}
                          showMissingPhotoBadge
                          className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs"
                          fallbackClassName="bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200/70"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {stu.name}
                            </span>
                            {!readiness.hasExplicitRegNo && (
                              <span className="shrink-0 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 px-1.5 py-0.5 text-[9px] font-bold text-amber-800 dark:text-amber-300">
                                Missing Reg No
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                            {clsObj ? formatClassTitle(clsObj) : 'Unassigned'} •{' '}
                            <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                              {readiness.canonicalRegNo}
                            </span>
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => openSingleStudentCard(stu)}
                        className="min-h-[44px] px-3 shrink-0 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5"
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
                      className="min-h-[44px]"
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
                let readyCount = 0;
                let missingPhotoCls = 0;
                let missingRegCls = 0;
                for (const stu of roster) {
                  const r = readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
                  if (r.isPrintReady) readyCount += 1;
                  if (!r.hasPhoto) missingPhotoCls += 1;
                  if (!r.hasExplicitRegNo) missingRegCls += 1;
                }
                const readyPct = roster.length > 0 ? Math.round((readyCount / roster.length) * 100) : 0;
                const previewRoster = roster.slice(0, 4);

                return (
                  <div
                    key={cls.id}
                    className="group rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-700/70 transition-all flex flex-col justify-between gap-4 min-w-0"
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
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          )}
                        >
                          {roster.length} Student{roster.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      {/* Print Readiness Progress Bar */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] gap-2">
                          <span className="font-semibold text-slate-600 dark:text-slate-300 truncate">
                            {readyCount} of {roster.length} Print-Ready
                          </span>
                          <span className="font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                            {readyPct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-500 transition-all duration-300"
                            style={{ width: `${readyPct}%` }}
                          />
                        </div>
                        {roster.length > 0 && (missingPhotoCls > 0 || missingRegCls > 0) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                            {missingRegCls > 0 && <span>{missingRegCls} missing RegNo</span>}
                            {missingRegCls > 0 && missingPhotoCls > 0 && <span>•</span>}
                            {missingPhotoCls > 0 && <span>{missingPhotoCls} missing photo</span>}
                          </div>
                        )}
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
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 truncate max-w-[140px]">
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
                        disabled={roster.length === 0 || !canExportReports}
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
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                        Active students without an assigned class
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
                      disabled={!canExportReports}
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
        /* ================= STEP 2: FULL-WIDTH RESPONSIVE CLASS ROSTER ================= */
        <div className="space-y-4 min-w-0">
          {/* Top Class Bar + Back Button */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-xs space-y-3.5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={backToClasses}
                  className="min-h-[44px] px-3.5 font-semibold gap-1.5 shrink-0"
                >
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span>Classes</span>
                </Button>
                <div className="min-w-0 flex-1">
                  <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white truncate">
                    {formatClassTitle(selectedClass)}
                  </h2>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 px-2 py-0.5 tabular-nums">
                      {classTelemetry.total} Active
                    </span>
                    <span className="inline-flex items-center rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/70 px-2 py-0.5 tabular-nums">
                      {classTelemetry.printReady} Print Ready
                    </span>
                    {classTelemetry.missingPhoto > 0 && (
                      <span className="inline-flex items-center rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/70 px-2 py-0.5 tabular-nums">
                        {classTelemetry.missingPhoto} No Photo
                      </span>
                    )}
                    {classTelemetry.missingRegNo > 0 && (
                      <span className="inline-flex items-center rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/70 px-2 py-0.5 tabular-nums">
                        {classTelemetry.missingRegNo} No RegNo
                      </span>
                    )}
                    {selectedBatchStudents.length > 0 && (
                      <span className="inline-flex items-center rounded-md bg-indigo-600 text-white px-2 py-0.5 tabular-nums">
                        {selectedBatchStudents.length} Selected
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                {selectedBatchStudents.length > 0 ? (
                  <Button
                    type="button"
                    disabled={!canExportReports}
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
                      disabled={!canExportReports}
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

            {/* Search, Select All & Desktop View Toggle */}
            <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <SearchBar
                  value={studentSearch}
                  onChange={setStudentSearch}
                  enableShortcut={Boolean(selectedClass)}
                  showResultCount
                  resultCount={filteredClassStudents.length}
                  totalCount={classStudents.length}
                  placeholder="Search student, father name, RegNo, CNIC, or +923 phone..."
                  ariaLabel="Search students in class"
                  className="flex-1 min-w-0"
                />

                <div className="flex items-center gap-2 justify-between sm:justify-end">
                  {filteredClassStudents.length > 0 && (
                    <label className="inline-flex items-center gap-2.5 min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 cursor-pointer select-none flex-1 sm:flex-initial justify-center whitespace-nowrap shrink-0">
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

                  {isDesktopLg && (
                    <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-1">
                      <button
                        type="button"
                        onClick={() => setDesktopView('table')}
                        aria-label="Table view"
                        className={cn(
                          'min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors',
                          desktopView === 'table'
                            ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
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
                          'min-h-[44px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors',
                          desktopView === 'grid'
                            ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        )}
                      >
                        <LayoutGrid className="h-3.5 w-3.5" />
                        <span>Cards</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Honest Readiness Filter Chips */}
              <div className="flex items-center gap-2 overflow-x-auto overscroll-x-contain sm:flex-wrap no-scrollbar pb-0.5">
                {(
                  [
                    { id: 'all', label: `All (${classTelemetry.total})` },
                    { id: 'print_ready', label: `Print Ready (${classTelemetry.printReady})` },
                    {
                      id: 'missing_reg_no',
                      label: `Missing Reg No (${classTelemetry.missingRegNo})`,
                    },
                    { id: 'missing_photo', label: `Missing Photo (${classTelemetry.missingPhoto})` },
                    {
                      id: 'invalid_contact',
                      label: `Invalid/Missing Contact (${classTelemetry.invalidContact})`,
                    },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={studentFilter === chip.id}
                    onClick={() => setStudentFilter(chip.id)}
                    className={cn(
                      'min-h-[44px] shrink-0 rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors',
                      studentFilter === chip.id
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-700/70'
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Step 2 Main Area: Full-Width Responsive Cards Grid / Table */}
          {filteredClassStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <EmptyState
                icon={Users}
                title={
                  studentSearch || studentFilter !== 'all'
                    ? 'No Matching Students'
                    : 'No Students in This Class'
                }
                description={
                  studentSearch
                    ? `No students in ${formatClassTitle(selectedClass)} matched "${studentSearch}".`
                    : studentFilter !== 'all'
                      ? `No active students matched the "${studentFilter.replace(/_/g, ' ')}" filter in this class.`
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
                      className="min-h-[44px]"
                    >
                      Reset Filters
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={backToClasses}
                      className="min-h-[44px]"
                    >
                      Back to Classes
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <div className="space-y-3 min-w-0">
              {!isDesktopLg || desktopView === 'grid' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5">
                  {paginatedClassStudents.map((stu) => {
                    const isChecked = selectedIdSet.has(stu.id);
                    const readiness =
                      readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
                    const needsFix = !readiness.isPrintReady;
                    const editQuery = encodeURIComponent(
                      stu.regNo?.trim() || stu.schoolId || stu.name
                    );

                    return (
                      <div
                        key={stu.id}
                        className={cn(
                          'rounded-2xl border bg-white dark:bg-slate-900 p-3.5 shadow-xs transition-all flex flex-col justify-between gap-3 min-w-0',
                          isChecked
                            ? 'border-indigo-500 ring-1 ring-indigo-500/30 bg-indigo-50/20 dark:bg-indigo-950/20'
                            : 'border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-800/70'
                        )}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <label className="flex items-center justify-center min-h-[44px] min-w-[44px] -ml-1.5 -mt-1 cursor-pointer shrink-0">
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
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <h3 className="font-bold text-sm text-slate-900 dark:text-white leading-snug truncate">
                                {stu.name}
                              </h3>
                              {!readiness.hasExplicitRegNo && (
                                <span className="shrink-0 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-800 dark:text-amber-300">
                                  Missing Reg No
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 dark:text-slate-400 truncate mt-0.5">
                              Father: {stu.fatherName?.trim() || '—'}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 min-w-0 text-[11px]">
                              <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-800 px-1.5 py-0.5 font-mono font-bold text-blue-700 dark:text-blue-300 whitespace-nowrap max-w-full truncate">
                                {readiness.canonicalRegNo}
                              </span>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono font-semibold max-w-full min-w-0',
                                  readiness.hasValidPhone
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200/80 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200/80 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                                )}
                              >
                                <Phone className="h-3 w-3 shrink-0" />
                                <span className="truncate">{readiness.contactFormatted}</span>
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            onClick={() => openSingleStudentCard(stu)}
                            className="min-h-[44px] flex-1 bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-700 text-white font-semibold gap-2"
                          >
                            <IdCard className="h-4 w-4 shrink-0" />
                            <span>View Card</span>
                          </Button>

                          {needsFix && canEditUsers && (
                            <Button
                              asChild
                              variant="outline"
                              className="min-h-[44px] px-3 border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 font-semibold gap-1.5 text-xs"
                            >
                              <Link to={`/admin/users?search=${editQuery}`}>
                                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                                <span>Edit</span>
                              </Link>
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
                  <div className="overflow-x-auto overscroll-x-contain">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                          <th className="py-2.5 pl-3 pr-2 w-12">
                            <label className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] cursor-pointer">
                              <Checkbox
                                checked={allVisibleSelected}
                                onCheckedChange={toggleSelectAllVisible}
                                aria-label="Select all students"
                              />
                            </label>
                          </th>
                          <th className="px-3 py-3">Student</th>
                          <th className="px-3 py-3">Reg No</th>
                          <th className="px-3 py-3">Contact &amp; Readiness</th>
                          <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                        {paginatedClassStudents.map((stu) => {
                          const isChecked = selectedIdSet.has(stu.id);
                          const readiness =
                            readinessByIdMap.get(stu.id) || getStudentCardReadiness(stu);
                          const fatherDisplay = stu.fatherName?.trim() || '—';
                          const needsFix = !readiness.isPrintReady;
                          const editQuery = encodeURIComponent(
                            stu.regNo?.trim() || stu.schoolId || stu.name
                          );

                          return (
                            <tr
                              key={stu.id}
                              onClick={() => openSingleStudentCard(stu)}
                              className={cn(
                                'cursor-pointer hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors',
                                isChecked && 'bg-indigo-50/40 dark:bg-indigo-950/20'
                              )}
                            >
                              <td
                                className="py-2.5 pl-3 pr-2"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <label className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] cursor-pointer">
                                  <Checkbox
                                    checked={isChecked}
                                    onCheckedChange={() => toggleStudentSelection(stu.id)}
                                    aria-label={`Select ${stu.name}`}
                                  />
                                </label>
                              </td>
                              <td className="px-3 py-2.5 min-w-[200px] max-w-[280px]">
                                <div className="flex items-center gap-3 min-w-0">
                                  <StudentAvatar
                                    name={stu.name}
                                    src={stu.profilePic}
                                    showMissingPhotoBadge
                                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs"
                                    fallbackClassName="bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200/70"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="font-bold text-slate-900 dark:text-white truncate">
                                      {stu.name}
                                    </div>
                                    <div className="text-xs text-slate-600 dark:text-slate-400 truncate">
                                      Father: {fatherDisplay}
                                    </div>
                                    {!readiness.hasPhoto && (
                                      <div className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-300 mt-0.5">
                                        Missing photo
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <div className="inline-flex flex-col items-start gap-1">
                                  <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-950/50 border border-blue-200/80 dark:border-blue-800 px-2 py-0.5 font-mono text-xs font-bold text-blue-700 dark:text-blue-300">
                                    {readiness.canonicalRegNo}
                                  </span>
                                  {!readiness.hasExplicitRegNo && (
                                    <span className="inline-flex items-center rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                                      Missing Reg No
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <div className="inline-flex flex-col items-start gap-1">
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1.5 font-mono text-xs font-semibold',
                                      readiness.hasValidPhone
                                        ? 'text-slate-800 dark:text-slate-200'
                                        : 'text-rose-700 dark:text-rose-300'
                                    )}
                                  >
                                    <Phone className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    {readiness.contactFormatted}
                                  </span>
                                  <span
                                    className={cn(
                                      'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold',
                                      readiness.isPrintReady
                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                                    )}
                                  >
                                    {readiness.isPrintReady ? 'Print Ready' : 'Needs Review'}
                                  </span>
                                </div>
                              </td>
                              <td
                                className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="inline-flex items-center justify-end gap-2">
                                  {needsFix && canEditUsers && (
                                    <Button
                                      asChild
                                      size="sm"
                                      variant="outline"
                                      className="min-h-[44px] min-w-[44px] px-3 border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 font-semibold gap-1.5 text-xs"
                                    >
                                      <Link
                                        to={`/admin/users?search=${editQuery}`}
                                        aria-label="Edit student"
                                        title="Edit student"
                                      >
                                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                                        <span className="hidden xl:inline">Edit Student</span>
                                      </Link>
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => openSingleStudentCard(stu)}
                                    className="min-h-[44px] px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold gap-1.5 text-xs"
                                  >
                                    <IdCard className="h-4 w-4 shrink-0" />
                                    <span>View Card</span>
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Pagination Bar */}
              {filteredClassStudents.length > 0 && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Showing{' '}
                    <span className="font-extrabold text-slate-900 dark:text-white">
                      {pageStartIndex + 1}–
                      {Math.min(pageStartIndex + pageSize, filteredClassStudents.length)}
                    </span>{' '}
                    of{' '}
                    <span className="font-extrabold text-slate-900 dark:text-white">
                      {filteredClassStudents.length}
                    </span>{' '}
                    students
                  </div>

                  <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
                    <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-1">
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <button
                          key={size}
                          type="button"
                          onClick={() => setPageSize(size)}
                          className={cn(
                            'min-h-[44px] min-w-[44px] px-2.5 rounded-lg text-xs font-bold transition-colors',
                            pageSize === size
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-900'
                          )}
                        >
                          {size}
                        </button>
                      ))}
                    </div>

                    {totalPages > 1 && (
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                          disabled={clampedPage <= 1}
                          aria-label="Previous page"
                          className="min-h-[44px] min-w-[44px] px-2.5"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </Button>
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200 px-1.5">
                          {clampedPage} / {totalPages}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                          disabled={clampedPage >= totalPages}
                          aria-label="Next page"
                          className="min-h-[44px] min-w-[44px] px-2.5"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Upgraded Multi-Action Floating Selection Dock */}
          {selectedBatchStudents.length > 0 && (
            <div className="fixed left-3 right-3 md:left-auto md:right-6 w-auto max-w-[calc(100vw-1.5rem)] lg:max-w-2xl bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-5 z-40 rounded-2xl border border-slate-700 dark:border-indigo-700/70 bg-slate-900 dark:bg-slate-950 text-white shadow-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center justify-between sm:justify-start gap-2.5 min-w-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="inline-flex h-9 min-w-[36px] px-2.5 items-center justify-center rounded-xl bg-indigo-600 text-xs font-extrabold">
                    {selectedBatchStudents.length}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">
                      Student{selectedBatchStudents.length === 1 ? '' : 's'} Selected
                    </div>
                    <div className="text-[11px] text-slate-300 truncate">
                      {validityLabel}
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setSelectedStudentIds([])}
                  className="min-h-[44px] px-3 text-xs font-semibold text-slate-200 hover:text-white hover:bg-slate-800 shrink-0"
                >
                  Clear
                </Button>
              </div>

              <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canExportReports || isDirectPrinting}
                  onClick={() => handleDirectPrint(selectedBatchStudents, 'selected')}
                  className="min-h-[44px] px-3 border-slate-600 bg-slate-800 hover:bg-slate-700 text-white font-semibold gap-1.5 text-xs"
                >
                  {isDirectPrinting ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  ) : (
                    <Printer className="h-4 w-4 shrink-0" />
                  )}
                  <span className="whitespace-nowrap">Print</span>
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  disabled={!canExportReports || isDirectDownloading}
                  onClick={() => handleDirectDownloadPdf(selectedBatchStudents, 'selected')}
                  className="min-h-[44px] px-3 border-slate-600 bg-slate-800 hover:bg-slate-700 text-white font-semibold gap-1.5 text-xs"
                >
                  {isDirectDownloading ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  ) : (
                    <Download className="h-4 w-4 shrink-0" />
                  )}
                  <span className="whitespace-nowrap">A4 PDF</span>
                </Button>

                <Button
                  type="button"
                  disabled={!canExportReports}
                  onClick={() => openClassBatchCards(selectedBatchStudents)}
                  className="col-span-2 sm:col-span-1 min-h-[44px] px-3.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold gap-1.5 text-xs"
                >
                  <IdCard className="h-4 w-4 shrink-0" />
                  <span className="whitespace-nowrap">Open Studio</span>
                </Button>
              </div>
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
        schoolLogoUrl={schoolLogoUrl}
        academicYear={academicYear}
        initialValidityLabel={validityLabel}
        onValidityChange={handleValidityChange}
        onPrevStudent={handleModalPrevStudent}
        onNextStudent={handleModalNextStudent}
        studentPositionLabel={modalPositionLabel}
        printedByName={authUser?.name}
        printedByRole={authUser?.role}
      />
    </div>
  );
}

export default StudentCardsPage;
