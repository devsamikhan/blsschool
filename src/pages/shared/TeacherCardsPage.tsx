import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarCheck2,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Phone,
  Printer,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { User } from '@/types';
import { getAllUsers } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '@/lib/events';
import {
  isActiveTeacherUser,
} from '@/lib/attendance/teacherAttendanceEngine';
import {
  DEFAULT_TENANT_ID,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  type CardPrintLayoutMode,
  DEFAULT_CARD_VALIDITY_LABEL,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  resolveCanonicalCardContact,
  resolveCanonicalCardRegNo,
  resolveCardPrintLayoutMode,
  resolveIdCardRoleTheme,
  sanitizeCardAssetUri,
} from '@/lib/pdf/idCardSpec';
import {
  downloadOrPrintA4IdCards,
  downloadSmartIdCardsPdf,
  type IdCardData,
  mapUsersToIdCards,
} from '@/lib/pdf/idCardPrinter';
import {
  StudentAvatar,
  StudentCardModal,
} from '@/components/cards/StudentCardModal';
import { SearchBar } from '@/components/common/SearchBar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/input';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { cn } from '@/lib/utils';

type ReadinessFilter = 'all' | 'print_ready' | 'missing_photo' | 'invalid_contact';
type ViewMode = 'table' | 'grid';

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

function getLayoutModeStorageKey(tenantId: string): string {
  return `bls_teacher_card_layout_${tenantId}`;
}

function readPersistedLayoutMode(tenantId: string): CardPrintLayoutMode {
  if (typeof localStorage === 'undefined') return 'fold_pair';
  try {
    return resolveCardPrintLayoutMode(localStorage.getItem(getLayoutModeStorageKey(tenantId)));
  } catch {
    return 'fold_pair';
  }
}

interface TeacherCardReadiness {
  canonicalRegNo: string;
  hasPhoto: boolean;
  contactFormatted: string;
  hasValidPhone: boolean;
  isPrintReady: boolean;
}

function getTeacherCardReadiness(teacher: User, card?: IdCardData): TeacherCardReadiness {
  const canonicalRegNo = resolveCanonicalCardRegNo(card || teacher, 'TCH');
  const hasPhoto = Boolean(sanitizeCardAssetUri(teacher.profilePic));
  const contact = resolveCanonicalCardContact(teacher.whatsappPhone, teacher.phone);
  return {
    canonicalRegNo,
    hasPhoto,
    contactFormatted: contact.formatted,
    hasValidPhone: contact.isValid,
    isPrintReady: Boolean(canonicalRegNo && hasPhoto && contact.isValid),
  };
}

export function TeacherCardsPage() {
  const { user: authUser, activeTenant } = useAuth();
  const queryClient = useQueryClient();

  const normalizedRole = (authUser?.role || '').toLowerCase();
  const isAuthorized = normalizedRole === 'principal' || normalizedRole === 'accountant';
  const roleBasePath = normalizedRole === 'accountant' ? 'accountant' : 'principal';
  const tenantId = normalizeTenantId(activeTenant?.id);
  const teacherTheme = resolveIdCardRoleTheme('teacher');

  const [storageTick, setStorageTick] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [layoutMode, setLayoutMode] = useState<CardPrintLayoutMode>(() =>
    readPersistedLayoutMode(tenantId)
  );
  const [modalTeacherIds, setModalTeacherIds] = useState<string[]>([]);
  const [isCardModalOpen, setIsCardModalOpen] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [activeDownloadKey, setActiveDownloadKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ['users', tenantId],
    queryFn: getAllUsers,
    enabled: isAuthorized,
  });

  const invalidateUsers = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  }, [queryClient]);

  useEventListener(EVENTS.USER_CHANGE, invalidateUsers);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      setStorageTick((t) => t + 1);
      if (!e.key || e.key.includes('users')) {
        invalidateUsers();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [invalidateUsers]);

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
    return addr ? `${addr} • Teaching Staff Identity Card` : DEFAULT_SCHOOL_SUBTITLE;
  }, [activeTenant?.address]);

  const [validityLabel, setValidityLabel] = useState<string>(() =>
    readPersistedValidityLabel(tenantId, academicYear)
  );

  useEffect(() => {
    setValidityLabel(readPersistedValidityLabel(tenantId, academicYear));
    setLayoutMode(readPersistedLayoutMode(tenantId));
  }, [tenantId, academicYear, storageTick]);

  const handleValidityChange = useCallback(
    (nextValue: string) => {
      setValidityLabel(nextValue);
      const cleaned = nextValue.trim() || DEFAULT_CARD_VALIDITY_LABEL;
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

  const handleLayoutModeChange = useCallback(
    (nextMode: CardPrintLayoutMode) => {
      const normalized = resolveCardPrintLayoutMode(nextMode);
      setLayoutMode(normalized);
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(getLayoutModeStorageKey(tenantId), normalized);
        } catch {
          /* ignore quota errors */
        }
      }
    },
    [tenantId]
  );

  const activeTeachers = useMemo(() => {
    const list = (usersQuery.data ?? []).filter(isActiveTeacherUser);
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [usersQuery.data]);

  const mappedCardsById = useMemo(() => {
    const cards = mapUsersToIdCards(
      activeTeachers,
      [],
      validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL
    );
    const map = new Map<string, IdCardData>();
    for (const c of cards) {
      map.set(c.id, c);
    }
    return map;
  }, [activeTeachers, validityLabel]);

  const readinessById = useMemo(() => {
    const map = new Map<string, TeacherCardReadiness>();
    for (const t of activeTeachers) {
      map.set(t.id, getTeacherCardReadiness(t, mappedCardsById.get(t.id)));
    }
    return map;
  }, [activeTeachers, mappedCardsById]);

  const telemetry = useMemo(() => {
    let printReady = 0;
    let missingPhoto = 0;
    let invalidContact = 0;
    for (const t of activeTeachers) {
      const r = readinessById.get(t.id);
      if (!r) continue;
      if (r.isPrintReady) printReady += 1;
      if (!r.hasPhoto) missingPhoto += 1;
      if (!r.hasValidPhone) invalidContact += 1;
    }
    const readinessPct =
      activeTeachers.length > 0 ? Math.round((printReady / activeTeachers.length) * 100) : 0;
    return {
      total: activeTeachers.length,
      printReady,
      missingPhoto,
      invalidContact,
      readinessPct,
    };
  }, [activeTeachers, readinessById]);

  const filteredTeachers = useMemo(() => {
    const byStatus = activeTeachers.filter((t) => {
      const r = readinessById.get(t.id);
      if (!r) return true;
      if (readinessFilter === 'print_ready' && !r.isPrintReady) return false;
      if (readinessFilter === 'missing_photo' && r.hasPhoto) return false;
      if (readinessFilter === 'invalid_contact' && r.hasValidPhone) return false;
      return true;
    });

    if (!searchQuery.trim()) return byStatus;
    return smartSearchFilter(byStatus, searchQuery, (t) => [
      { value: t.name, weight: 1.5 },
      { value: t.regNo || '', weight: 1.5, isId: true },
      { value: t.schoolId || '', weight: 1.4, isId: true },
      { value: t.designation || '', weight: 1.2 },
      { value: t.qualification || '', weight: 0.9 },
      { value: t.phone || '', weight: 1.1, isPhone: true },
      { value: t.whatsappPhone || '', weight: 1.1, isPhone: true },
      { value: (t.subjects || []).join(' '), weight: 0.9 },
    ]);
  }, [activeTeachers, readinessById, readinessFilter, searchQuery]);

  // Prune stale selections when roster updates
  useEffect(() => {
    const validSet = new Set(activeTeachers.map((t) => t.id));
    setSelectedIds((prev) => {
      const pruned = prev.filter((id) => validSet.has(id));
      return pruned.length === prev.length ? prev : pruned;
    });
  }, [activeTeachers]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedTeachers = useMemo(
    () => activeTeachers.filter((t) => selectedIdSet.has(t.id)),
    [activeTeachers, selectedIdSet]
  );

  const visibleSelectedCount = useMemo(
    () => filteredTeachers.filter((t) => selectedIdSet.has(t.id)).length,
    [filteredTeachers, selectedIdSet]
  );
  const allVisibleSelected =
    filteredTeachers.length > 0 && visibleSelectedCount === filteredTeachers.length;

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredTeachers.map((t) => t.id);
    if (allVisibleSelected) {
      const removeSet = new Set(visibleIds);
      setSelectedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCopyEmployeeId = useCallback(async (teacherId: string, code: string) => {
    if (!code) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedId(teacherId);
      toast.success(`Copied Employee ID ${code}`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === teacherId ? null : prev));
      }, 1800);
    } catch {
      toast.error('Could not copy Employee ID.');
    }
  }, []);

  const teacherById = useMemo(() => {
    const map = new Map<string, User>();
    for (const t of activeTeachers) {
      map.set(t.id, t);
    }
    return map;
  }, [activeTeachers]);

  const modalTeachers = useMemo(
    () =>
      modalTeacherIds
        .map((id) => teacherById.get(id))
        .filter((t): t is User => Boolean(t)),
    [modalTeacherIds, teacherById]
  );

  const isSingleModal = modalTeachers.length === 1;
  const singleModalIdx = isSingleModal
    ? filteredTeachers.findIndex((t) => t.id === modalTeachers[0].id)
    : -1;
  const modalPositionLabel =
    isSingleModal && singleModalIdx >= 0
      ? `${singleModalIdx + 1} of ${filteredTeachers.length}`
      : undefined;

  const buildPrintOptions = useCallback(
    (count: number, slug: string) => ({
      schoolName,
      schoolSubtitle,
      schoolLogoUrl,
      academicYear,
      validityLabel: validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL,
      printLayoutMode: resolveCardPrintLayoutMode(layoutMode),
      printedByName: authUser?.name,
      printedByRole: authUser?.role,
      filename: `bls_teacher_id_cards_${slug}_${count}.pdf`,
      classes: [],
    }),
    [
      schoolName,
      schoolSubtitle,
      schoolLogoUrl,
      academicYear,
      validityLabel,
      layoutMode,
      authUser?.name,
      authUser?.role,
    ]
  );

  const handlePrintCards = async (targets: User[], slug = 'all') => {
    if (targets.length === 0 || isPrinting) {
      if (targets.length === 0) toast.info('No active teachers selected to print.');
      return;
    }
    setIsPrinting(true);
    try {
      const res = await downloadOrPrintA4IdCards(
        targets,
        [],
        buildPrintOptions(targets.length, slug)
      );
      if (res.ok) {
        toast.success(
          res.mode === 'python_pdf'
            ? `Generated A4 Teacher Cards PDF (${res.count} card${res.count === 1 ? '' : 's'}, ${layoutMode === 'fold_pair' ? 'Fold Pair' : 'Duplex Sheet'}).`
            : `Opened Teacher Cards print view (${res.count} card${res.count === 1 ? '' : 's'}).`
        );
      } else if (res.mode === 'popup_blocked') {
        toast.error('Print popup blocked. Use Download PDF instead.');
      } else {
        toast.error('No printable teacher cards found.');
      }
    } catch {
      toast.error('Failed to print teacher ID cards.');
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = async (targets: User[], slug = 'all', key = 'batch') => {
    if (targets.length === 0 || isDownloading) {
      if (targets.length === 0) toast.info('No active teachers selected to export.');
      return;
    }
    setIsDownloading(true);
    setActiveDownloadKey(key);
    try {
      const res = await downloadSmartIdCardsPdf(
        targets,
        [],
        buildPrintOptions(targets.length, slug)
      );
      if (res.ok) {
        toast.success(
          `Downloaded A4 Teacher ID Cards PDF (${targets.length} card${targets.length === 1 ? '' : 's'}).`
        );
      } else {
        toast.error('Failed to generate Teacher ID Cards PDF.');
      }
    } catch {
      toast.error('Unable to generate Teacher ID Cards PDF.');
    } finally {
      setIsDownloading(false);
      setActiveDownloadKey(null);
    }
  };

  const openPreviewModal = (targets: User[]) => {
    if (targets.length === 0) {
      toast.info('No active teachers available to preview.');
      return;
    }
    setModalTeacherIds(targets.map((t) => t.id));
    setIsCardModalOpen(true);
  };

  if (!isAuthorized) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="max-w-sm w-full rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 shadow-sm p-6 text-center space-y-3">
          <div className="mx-auto h-12 w-12 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 flex items-center justify-center">
            <ShieldAlert className="h-6 w-6 text-rose-600 dark:text-rose-400" />
          </div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
            Access Restricted
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Principal &amp; Accountant only.
          </p>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Role: {authUser?.role || 'Guest'}</span>
          </div>
        </div>
      </div>
    );
  }

  const batchTargets = selectedTeachers.length > 0 ? selectedTeachers : filteredTeachers;
  const batchSlug = selectedTeachers.length > 0 ? 'selected' : 'all';

  const renderReadinessBadges = (readiness: TeacherCardReadiness) => {
    if (readiness.isPrintReady) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/80 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
          <CheckCircle2 className="h-3 w-3 shrink-0" />
          <span>Ready</span>
        </span>
      );
    }

    return (
      <div className="inline-flex flex-wrap items-center gap-1">
        {!readiness.hasPhoto && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/80 px-2 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
            <Camera className="h-3 w-3 shrink-0" />
            <span>No Photo</span>
          </span>
        )}
        {!readiness.hasValidPhone && (
          <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/80 px-2 py-0.5 text-[11px] font-bold text-rose-700 dark:text-rose-300 whitespace-nowrap">
            <Phone className="h-3 w-3 shrink-0" />
            <span>Bad Phone</span>
          </span>
        )}
      </div>
    );
  };

  const statusTabs = [
    {
      id: 'all' as ReadinessFilter,
      statLabel: 'Total',
      chipLabel: 'All',
      value: telemetry.total,
      icon: Users,
      iconClass: 'text-slate-300',
      activeClass: 'bg-white/15 border-white/35 ring-1 ring-white/25',
    },
    {
      id: 'print_ready' as ReadinessFilter,
      statLabel: 'Ready',
      chipLabel: 'Ready',
      value: telemetry.printReady,
      icon: CheckCircle2,
      iconClass: 'text-emerald-400',
      activeClass: 'bg-emerald-500/20 border-emerald-400/50 ring-1 ring-emerald-400/35',
    },
    {
      id: 'missing_photo' as ReadinessFilter,
      statLabel: 'No Photo',
      chipLabel: 'No Photo',
      value: telemetry.missingPhoto,
      icon: Camera,
      iconClass: 'text-amber-400',
      activeClass: 'bg-amber-500/20 border-amber-400/50 ring-1 ring-amber-400/35',
    },
    {
      id: 'invalid_contact' as ReadinessFilter,
      statLabel: 'Bad Phone',
      chipLabel: 'Bad Phone',
      value: telemetry.invalidContact,
      icon: Phone,
      iconClass: 'text-rose-400',
      activeClass: 'bg-rose-500/20 border-rose-400/50 ring-1 ring-rose-400/35',
    },
  ] as const;

  return (
    <div
      className={cn(
        'w-full max-w-full overflow-x-clip space-y-4',
        selectedTeachers.length > 0 ? 'pb-40 lg:pb-24' : 'pb-8'
      )}
    >
      {/* Compact Header Strip */}
      <section className="rounded-2xl border border-slate-800/80 dark:border-emerald-900/50 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 text-white shadow-md p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white">
              Teacher ID Cards
            </h1>
            <span className="inline-flex max-w-full items-center rounded-full bg-white/10 border border-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-100 truncate">
              {schoolName}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Link
              to={`/${roleBasePath}/teacher-attendance`}
              className="inline-flex h-10 sm:h-9 items-center gap-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 px-3 text-xs font-bold text-white transition-colors whitespace-nowrap"
            >
              <QrCode className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
              <span>Attendance</span>
            </Link>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void usersQuery.refetch()}
              disabled={usersQuery.isFetching}
              className="h-10 sm:h-9 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 px-3 text-xs font-bold text-slate-100 hover:text-white gap-1.5 whitespace-nowrap"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', usersQuery.isFetching && 'animate-spin')} />
              <span>Refresh</span>
            </Button>
          </div>
        </div>

        {/* Readiness Progress */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
            <span className="text-slate-300 tabular-nums">
              {telemetry.printReady}/{telemetry.total} Ready
            </span>
            <span className="font-mono text-emerald-300 tabular-nums">
              {telemetry.readinessPct}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-400 transition-all duration-300"
              style={{ width: `${telemetry.readinessPct}%` }}
            />
          </div>
        </div>

        {/* 4 Compact Clickable Stat Buttons */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {statusTabs.map((stat) => {
            const Icon = stat.icon;
            const isActive = readinessFilter === stat.id;
            return (
              <button
                key={stat.id}
                type="button"
                onClick={() => setReadinessFilter(stat.id)}
                aria-pressed={isActive}
                className={cn(
                  'min-h-[44px] text-left rounded-xl border px-3 py-2 transition-all min-w-0',
                  isActive
                    ? stat.activeClass
                    : 'bg-white/[0.06] border-white/10 hover:bg-white/10 hover:border-white/20'
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5 truncate">
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', stat.iconClass)} />
                    <span className="truncate">{stat.statLabel}</span>
                  </span>
                  <span className="text-base sm:text-lg font-black text-white tabular-nums leading-none">
                    {stat.value}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Clean Toolbar */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-3.5 sm:p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          <div className="min-w-0 sm:col-span-2 lg:col-span-5">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search name, ID, role, phone..."
            />
          </div>

          <div className="min-w-0 lg:col-span-4">
            <label
              htmlFor="teacher-card-validity"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1"
            >
              Validity
            </label>
            <div className="relative">
              <CalendarCheck2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                id="teacher-card-validity"
                value={validityLabel}
                onChange={(e) => handleValidityChange(e.target.value)}
                placeholder="Valid from 2026 - 2028"
                className="h-10 pl-9 rounded-xl border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm font-medium"
              />
            </div>
          </div>

          <div className="min-w-0 lg:col-span-3">
            <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
              Layout
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200/80 dark:border-slate-700/80 h-10">
              <button
                type="button"
                onClick={() => handleLayoutModeChange('fold_pair')}
                className={cn(
                  'rounded-lg px-2 text-xs font-bold whitespace-nowrap transition-all',
                  layoutMode === 'fold_pair'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-700/70'
                )}
              >
                Fold Pair
              </button>
              <button
                type="button"
                onClick={() => handleLayoutModeChange('duplex_sheet')}
                className={cn(
                  'rounded-lg px-2 text-xs font-bold whitespace-nowrap transition-all',
                  layoutMode === 'duplex_sheet'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-700/70'
                )}
              >
                Duplex
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {statusTabs.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setReadinessFilter(chip.id)}
                className={cn(
                  'inline-flex h-9 sm:h-8 items-center gap-1.5 rounded-full px-3 text-xs font-bold border transition-colors whitespace-nowrap',
                  readinessFilter === chip.id
                    ? 'bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600 shadow-xs'
                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600'
                )}
              >
                <span>{chip.chipLabel}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-px text-[10px] font-extrabold tabular-nums',
                    readinessFilter === chip.id
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                  )}
                >
                  {chip.value}
                </span>
              </button>
            ))}

            <div className="hidden md:inline-flex items-center gap-1 ml-1 pl-2 border-l border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Table view"
                aria-pressed={viewMode === 'table'}
                className={cn(
                  'p-1.5 rounded-lg border transition-colors',
                  viewMode === 'table'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                )}
              >
                <List className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                aria-pressed={viewMode === 'grid'}
                className={cn(
                  'p-1.5 rounded-lg border transition-colors',
                  viewMode === 'grid'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                )}
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 sm:flex sm:items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={batchTargets.length === 0}
              onClick={() => openPreviewModal(batchTargets)}
              className="h-10 sm:h-9 rounded-xl text-xs font-bold gap-1.5 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 px-2.5 sm:px-3"
            >
              <CreditCard className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Preview</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={batchTargets.length === 0 || isDownloading}
              onClick={() => void handleDownloadPdf(batchTargets, batchSlug, 'batch')}
              className="h-10 sm:h-9 rounded-xl text-xs font-bold gap-1.5 px-2.5 sm:px-3"
            >
              {isDownloading && activeDownloadKey === 'batch' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              ) : (
                <Download className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>PDF</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={batchTargets.length === 0 || isPrinting}
              onClick={() => void handlePrintCards(batchTargets, batchSlug)}
              className="h-10 sm:h-9 rounded-xl text-xs font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs px-2.5 sm:px-3.5"
            >
              {isPrinting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              ) : (
                <Printer className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="whitespace-nowrap">Print A4</span>
            </Button>
          </div>
        </div>
      </section>

      {/* Main Content */}
      {usersQuery.isLoading ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 flex items-center justify-center gap-2.5 text-slate-600 dark:text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
          <span className="text-sm font-semibold">Loading teachers...</span>
        </div>
      ) : usersQuery.isError ? (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 p-6 text-center space-y-3">
          <ShieldAlert className="h-7 w-7 text-rose-600 mx-auto" />
          <div className="text-sm font-bold text-rose-800 dark:text-rose-200">
            Failed to load teachers.
          </div>
          <Button size="sm" variant="outline" onClick={() => void usersQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : filteredTeachers.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <EmptyState
            icon={Users}
            title="No teachers found"
            description={
              activeTeachers.length === 0
                ? 'No active teachers yet.'
                : 'Try another search or filter.'
            }
          />
        </div>
      ) : (
        <>
          {/* Desktop Table View */}
          {viewMode === 'table' && (
            <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
              <div className="overflow-x-auto overscroll-x-contain">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/60 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pl-4 pr-2 w-10">
                        <Checkbox
                          checked={allVisibleSelected}
                          onCheckedChange={toggleSelectAllVisible}
                          aria-label="Select all visible teachers"
                        />
                      </th>
                      <th className="py-2.5 px-3">Teacher</th>
                      <th className="py-2.5 px-3">ID</th>
                      <th className="py-2.5 px-3">Role</th>
                      <th className="py-2.5 px-3">Phone</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 pl-3 pr-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                    {filteredTeachers.map((teacher) => {
                      const readiness = readinessById.get(teacher.id)!;
                      const isSelected = selectedIdSet.has(teacher.id);
                      const isCopied = copiedId === teacher.id;
                      const subjects = (teacher.subjects || []).filter(Boolean);
                      const metaSummary = [teacher.qualification?.trim(), subjects.slice(0, 2).join(', ')]
                        .filter(Boolean)
                        .join(' • ');
                      const extraSubjects = subjects.length > 2 ? subjects.length - 2 : 0;

                      return (
                        <tr
                          key={teacher.id}
                          className={cn(
                            'transition-colors hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20',
                            isSelected && 'bg-emerald-50/70 dark:bg-emerald-950/35'
                          )}
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <Checkbox
                              checked={isSelected}
                              onCheckedChange={() => toggleSelectOne(teacher.id)}
                              aria-label={`Select ${teacher.name}`}
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <StudentAvatar
                                name={teacher.name}
                                src={teacher.profilePic}
                                showMissingPhotoBadge
                                className="h-9 w-9 rounded-xl border-2 text-xs shadow-xs shrink-0"
                                style={{ borderColor: teacherTheme.accent }}
                                fallbackStyle={{
                                  backgroundColor: teacherTheme.soft,
                                  color: teacherTheme.accent,
                                }}
                              />
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 dark:text-white truncate">
                                  {teacher.name}
                                </div>
                                {metaSummary && (
                                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                                    {metaSummary}
                                    {extraSubjects > 0 ? ` +${extraSubjects}` : ''}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 pl-2 pr-1 py-0.5">
                              <span className="font-mono text-xs font-bold text-emerald-800 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                                {readiness.canonicalRegNo}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleCopyEmployeeId(teacher.id, readiness.canonicalRegNo)
                                }
                                aria-label={`Copy ID ${readiness.canonicalRegNo}`}
                                title="Copy ID"
                                className="p-1 rounded-md text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200/60 dark:hover:bg-emerald-900/70 transition-colors"
                              >
                                {isCopied ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              {teacher.designation?.trim() || 'Teacher'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {readiness.contactFormatted}
                          </td>
                          <td className="py-2.5 px-3">{renderReadinessBadges(readiness)}</td>
                          <td className="py-2.5 pl-3 pr-4 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openPreviewModal([teacher])}
                                className="h-8 rounded-lg px-2.5 text-xs font-bold gap-1.5 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 whitespace-nowrap"
                              >
                                <CreditCard className="h-3.5 w-3.5" />
                                <span>Preview</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isDownloading}
                                onClick={() =>
                                  void handleDownloadPdf(
                                    [teacher],
                                    readiness.canonicalRegNo
                                      .toLowerCase()
                                      .replace(/[^a-z0-9]+/g, '_') || 'card',
                                    teacher.id
                                  )
                                }
                                aria-label={`Download PDF for ${teacher.name}`}
                                title="Download PDF"
                                className="h-8 w-8 rounded-lg p-0 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300"
                              >
                                {isDownloading && activeDownloadKey === teacher.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Download className="h-3.5 w-3.5" />
                                )}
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

          {/* Grid View (Desktop toggle) + Mobile Cards (< md) */}
          <div
            className={cn(
              'grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3',
              viewMode === 'table' && 'md:hidden'
            )}
          >
            {filteredTeachers.map((teacher) => {
              const readiness = readinessById.get(teacher.id)!;
              const isSelected = selectedIdSet.has(teacher.id);
              const isCopied = copiedId === teacher.id;

              return (
                <article
                  key={teacher.id}
                  className={cn(
                    'rounded-2xl border bg-white dark:bg-slate-900 shadow-xs transition-all flex flex-col min-w-0 p-3.5 gap-3',
                    isSelected
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700'
                  )}
                >
                  {/* Card Header */}
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Checkbox
                      checked={isSelected}
                      onCheckedChange={() => toggleSelectOne(teacher.id)}
                      aria-label={`Select ${teacher.name}`}
                      className="mt-1 shrink-0"
                    />
                    <StudentAvatar
                      name={teacher.name}
                      src={teacher.profilePic}
                      showMissingPhotoBadge
                      className="h-11 w-11 rounded-xl border-2 text-xs shadow-xs shrink-0"
                      style={{ borderColor: teacherTheme.accent }}
                      fallbackStyle={{
                        backgroundColor: teacherTheme.soft,
                        color: teacherTheme.accent,
                      }}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <h3 className="font-bold text-slate-900 dark:text-white text-sm leading-snug truncate">
                        {teacher.name}
                      </h3>
                      <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 truncate">
                        {teacher.designation?.trim() || 'Teacher'}
                      </p>
                    </div>
                  </div>

                  {/* ID + Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1 rounded-lg bg-slate-50 dark:bg-slate-800/90 border border-emerald-200/80 dark:border-emerald-800/70 pl-2 pr-1 py-0.5 min-w-0">
                      <span className="font-mono text-xs font-bold text-emerald-800 dark:text-emerald-300 tabular-nums truncate">
                        {readiness.canonicalRegNo}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyEmployeeId(teacher.id, readiness.canonicalRegNo)
                        }
                        aria-label={`Copy ID ${readiness.canonicalRegNo}`}
                        className="p-1.5 rounded-md text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors"
                      >
                        {isCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    {renderReadinessBadges(readiness)}
                  </div>

                  {/* Contact */}
                  <div className="flex items-center gap-1.5 text-xs font-mono font-medium text-slate-600 dark:text-slate-300 tabular-nums truncate">
                    <Phone className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="truncate">{readiness.contactFormatted}</span>
                  </div>

                  {/* Touch-Friendly Actions (44px) */}
                  <div className="mt-auto pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openPreviewModal([teacher])}
                      className="flex-1 h-11 rounded-xl text-xs font-bold gap-1.5 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                    >
                      <CreditCard className="h-4 w-4 shrink-0" />
                      <span>Preview</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isDownloading}
                      onClick={() =>
                        void handleDownloadPdf(
                          [teacher],
                          readiness.canonicalRegNo
                            .toLowerCase()
                            .replace(/[^a-z0-9]+/g, '_') || 'card',
                          teacher.id
                        )
                      }
                      aria-label={`Download PDF for ${teacher.name}`}
                      className="h-11 w-11 rounded-xl p-0 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 shrink-0"
                    >
                      {isDownloading && activeDownloadKey === teacher.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Floating Batch Action Bar */}
      {selectedTeachers.length > 0 && (
        <div
          role="region"
          aria-label="Selected teachers batch actions"
          className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-6 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-1rem)] animate-in fade-in slide-in-from-bottom-4 duration-200"
        >
          <div className="flex flex-wrap sm:flex-nowrap items-center justify-center gap-1.5 rounded-2xl border border-emerald-500/35 bg-slate-900 dark:bg-slate-950 px-3 py-2 text-white shadow-2xl shadow-slate-950/50">
            <span className="inline-flex items-center gap-1.5 pr-2 sm:border-r sm:border-white/15 text-xs font-bold text-slate-100 whitespace-nowrap tabular-nums">
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[11px] font-black text-slate-950">
                {selectedTeachers.length}
              </span>
              <span>selected</span>
            </span>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => openPreviewModal(selectedTeachers)}
              className="h-10 sm:h-9 rounded-xl px-2.5 text-xs font-bold text-emerald-200 hover:text-white hover:bg-white/10 gap-1"
            >
              <CreditCard className="h-3.5 w-3.5" />
              <span>Preview</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isDownloading}
              onClick={() => void handleDownloadPdf(selectedTeachers, 'selected', 'batch')}
              className="h-10 sm:h-9 rounded-xl px-2.5 text-xs font-bold text-slate-100 hover:text-white hover:bg-white/10 gap-1"
            >
              {isDownloading && activeDownloadKey === 'batch' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>PDF</span>
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={isPrinting}
              onClick={() => void handlePrintCards(selectedTeachers, 'selected')}
              className="h-10 sm:h-9 rounded-xl px-3 text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 text-slate-950 gap-1 whitespace-nowrap"
            >
              {isPrinting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Printer className="h-3.5 w-3.5" />
              )}
              <span>Print A4</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setSelectedIds([])}
              aria-label="Clear selection"
              className="h-10 sm:h-9 px-2 rounded-xl text-xs font-bold text-slate-300 hover:text-white hover:bg-white/10 gap-1"
            >
              <X className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Clear</span>
            </Button>
          </div>
        </div>
      )}

      {/* CR80 Flip Preview Modal */}
      <StudentCardModal
        isOpen={isCardModalOpen}
        onClose={() => setIsCardModalOpen(false)}
        students={modalTeachers}
        classes={[]}
        schoolName={schoolName}
        schoolSubtitle={schoolSubtitle}
        schoolLogoUrl={schoolLogoUrl}
        academicYear={academicYear}
        initialValidityLabel={validityLabel.trim() || DEFAULT_CARD_VALIDITY_LABEL}
        onValidityChange={handleValidityChange}
        studentPositionLabel={modalPositionLabel}
        onPrevStudent={
          isSingleModal && singleModalIdx > 0
            ? () => setModalTeacherIds([filteredTeachers[singleModalIdx - 1].id])
            : undefined
        }
        onNextStudent={
          isSingleModal && singleModalIdx >= 0 && singleModalIdx < filteredTeachers.length - 1
            ? () => setModalTeacherIds([filteredTeachers[singleModalIdx + 1].id])
            : undefined
        }
        printedByName={authUser?.name}
        printedByRole={authUser?.role}
      />
    </div>
  );
}

export default TeacherCardsPage;
