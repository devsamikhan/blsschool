import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowLeftRight,
  Award,
  Briefcase,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  FileCheck2,
  GraduationCap,
  History,
  Home,
  KeyRound,
  Link2,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  QrCode,
  Shield,
  ShieldCheck,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  ActivityLogEntry,
  AttendanceRecord,
  Class,
  FeeRecord,
  StudentLifecycleStatus,
  User,
} from '@/types';
import {
  getAllActivityLogs,
  getAllAttendance,
  getAllFeeRecords,
  getFeeRecordsByStudent,
  sanitizeUrl,
} from '@/lib/api';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  filterFeeRecordsByLaunch,
  getFinanceLaunchConfig,
} from '@/lib/finance/launchConfig';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  archiveUserRecord,
  buildUserFinancialAndAttendanceSummary,
  filterUserActivityLogs,
  findFamilyMatches,
  formatCnicDisplay,
  isProtectedRootAccount,
  linkFamilyHousehold,
  restoreArchivedUser,
} from '@/lib/users/userLifecycleEngine';
import {
  FULL_PROFILE_ACCESS,
  type ProfileAccessDecision,
} from '@/lib/users/profileAccess';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';

type UserWithCredentialFlags = User & {
  hasPassword?: boolean;
  hasPin?: boolean;
  hasParentPin?: boolean;
};

export interface UserProfileDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  allUsers: User[];
  classes: Class[];
  access?: ProfileAccessDecision;
  onEditUser?: (user: User) => void;
  onOpenPassQr?: (user: User) => void;
  onOpenSecurity?: (user: User) => void;
  onArchivedOrRestored?: () => void;
}

const ROLE_BADGE_CLASSES: Record<string, string> = {
  superadmin: 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 border-purple-200 dark:border-purple-800',
  admin: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  principal: 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border-blue-200 dark:border-blue-800',
  vice_principal: 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 border-teal-200 dark:border-teal-800',
  accountant: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  teacher: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  student: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  parent: 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 border-teal-200 dark:border-teal-800',
};

function getInitials(name?: string): string {
  const parts = (name || 'U').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDateTimeDisplay(iso?: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function UserProfileDrawer({
  isOpen,
  onClose,
  user,
  allUsers,
  classes,
  access,
  onEditUser,
  onOpenPassQr,
  onOpenSecurity,
  onArchivedOrRestored,
}: UserProfileDrawerProps) {
  const effectiveAccess = access ?? FULL_PROFILE_ACCESS;
  const titleId = useId();
  const archiveReasonId = useId();
  const archiveLifecycleId = useId();
  const { user: authUser, activeTenant } = useAuth();
  const financeLaunchKey = JSON.stringify(
    (activeTenant?.metadata as Record<string, unknown> | undefined)?.financeLaunch ?? null
  );
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    // Depend on serialized value so fresh tenant object refs cannot trigger render/reload loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [financeLaunchKey]
  );

  const drawerRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const archiveBoxRef = useRef<HTMLElement | null>(null);
  const archiveReasonInputRef = useRef<HTMLInputElement | null>(null);

  const [activeUser, setActiveUser] = useState<User | null>(user);
  const [avatarError, setAvatarError] = useState(false);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [showAllAudit, setShowAllAudit] = useState(false);

  const [isArchiveConfirmOpen, setIsArchiveConfirmOpen] = useState(false);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiveLifecycle, setArchiveLifecycle] = useState<StudentLifecycleStatus>('Left');
  const [isMutating, setIsMutating] = useState(false);

  // Sync activeUser when incoming prop changes or drawer opens
  useEffect(() => {
    if (isOpen) {
      setActiveUser(user);
      setIsArchiveConfirmOpen(false);
      setArchiveReason('');
      setArchiveLifecycle('Left');
      setShowAllAudit(false);
    }
  }, [isOpen, user]);

  useEffect(() => {
    setShowAllAudit(false);
    setAvatarError(false);
  }, [activeUser?.id, activeUser?.profilePic]);

  // Keep activeUser fresh if allUsers updates after an edit/link/archive
  useEffect(() => {
    if (!isOpen || !activeUser) return;
    const latest = allUsers.find((u) => u.id === activeUser.id);
    if (latest && latest !== activeUser) {
      setActiveUser(latest);
    }
  }, [allUsers, activeUser, isOpen]);

  // Handle body scroll lock, focus trap (Tab/Shift+Tab), Escape key & focus restore
  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const getFocusableElements = (): HTMLElement[] => {
      const container = drawerRef.current;
      if (!container) return [];
      const nodes = container.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      return Array.from(nodes).filter((el) => el.getClientRects().length > 0);
    };

    const raf = requestAnimationFrame(() => {
      const focusables = getFocusableElements();
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        drawerRef.current?.focus();
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusableElements();
        if (focusables.length === 0) {
          e.preventDefault();
          drawerRef.current?.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !drawerRef.current?.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (active === last || !drawerRef.current?.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function') {
        prev.focus();
      }
    };
  }, [isOpen, onClose]);

  // Smoothly scroll Archive Confirmation into view & focus reason input when opened
  useEffect(() => {
    if (!isArchiveConfirmOpen) return;
    const raf = requestAnimationFrame(() => {
      archiveBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      archiveReasonInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [isArchiveConfirmOpen]);

  // Load financial, attendance & activity audit trail safely for activeUser (RBAC-gated)
  useEffect(() => {
    if (!isOpen || !activeUser) return;
    let cancelled = false;

    const loadUser360Data = async () => {
      const needFees = effectiveAccess.showFinancials;
      const needAttendance = effectiveAccess.showAttendance;
      const needAudit = effectiveAccess.showAuditTrail;
      if (!needFees && !needAttendance && !needAudit) {
        setFees([]);
        setAttendance([]);
        setActivityLogs([]);
        return;
      }

      setIsLoadingDetails(true);
      try {
        const feePromise = !needFees
          ? Promise.resolve([] as FeeRecord[])
          : activeUser.role === 'student'
            ? getFeeRecordsByStudent(activeUser.id)
            : activeUser.role === 'parent' && (activeUser.studentIds?.length || 0) > 0
              ? effectiveAccess.allowSwitchToMemberIds
                ? Promise.all(
                    (activeUser.studentIds || [])
                      .filter((sid) => effectiveAccess.allowSwitchToMemberIds?.has(sid))
                      .map((sid) => getFeeRecordsByStudent(sid).catch(() => [] as FeeRecord[]))
                  ).then((lists) => lists.flat())
                : getAllFeeRecords()
              : Promise.resolve([] as FeeRecord[]);

        const [fetchedFees, fetchedAttendance, fetchedLogs] = await Promise.all([
          feePromise.catch(() => [] as FeeRecord[]),
          needAttendance
            ? getAllAttendance().catch(() => [] as AttendanceRecord[])
            : Promise.resolve([] as AttendanceRecord[]),
          needAudit
            ? getAllActivityLogs().catch(() => [] as ActivityLogEntry[])
            : Promise.resolve([] as ActivityLogEntry[]),
        ]);

        if (cancelled) return;
        setFees(fetchedFees);
        setAttendance(fetchedAttendance);
        setActivityLogs(fetchedLogs);
      } finally {
        if (!cancelled) {
          setIsLoadingDetails(false);
        }
      }
    };

    void loadUser360Data();
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    activeUser?.id,
    activeUser?.role,
    effectiveAccess.showFinancials,
    effectiveAccess.showAttendance,
    effectiveAccess.showAuditTrail,
    effectiveAccess.allowSwitchToMemberIds,
  ]);

  const classMap = useMemo(() => {
    const map = new Map<string, Class>();
    for (const c of classes) {
      map.set(c.id, c);
    }
    return map;
  }, [classes]);

  const familyMatches = useMemo(() => {
    if (!activeUser) {
      return {
        siblings: [] as User[],
        matchingParents: [] as User[],
        suggestedHouseholdId: '',
        suggestedDiscount: null,
      };
    }
    return findFamilyMatches({
      fatherCnic: activeUser.fatherCnic || activeUser.cnic,
      phone: activeUser.phone,
      whatsappPhone: activeUser.whatsappPhone,
      excludeUserId: activeUser.id,
      users: allUsers,
      tenantId: activeUser.tenantId,
    });
  }, [activeUser, allUsers]);

  // Resolve children directly linked via parent.studentIds (even if phone/CNIC wasn't copied)
  const linkedChildren = useMemo(() => {
    if (!activeUser || activeUser.role !== 'parent') return [] as User[];
    const explicitIds = new Set(activeUser.studentIds || []);
    const merged = new Map<string, User>();
    for (const u of allUsers) {
      if (u.role === 'student' && !u.isArchived && explicitIds.has(u.id)) {
        merged.set(u.id, u);
      }
    }
    for (const sib of familyMatches.siblings) {
      merged.set(sib.id, sib);
    }
    return Array.from(merged.values());
  }, [activeUser, allUsers, familyMatches.siblings]);

  const launchScopedFees = useMemo(
    () => filterFeeRecordsByLaunch(fees, launchConfig),
    [fees, launchConfig]
  );

  const financialAndAttendance = useMemo(() => {
    if (!activeUser) return null;
    return buildUserFinancialAndAttendanceSummary(activeUser, launchScopedFees, attendance);
  }, [activeUser, launchScopedFees, attendance]);

  const userAuditEntries = useMemo(() => {
    if (!activeUser) return [];
    return filterUserActivityLogs(activeUser, activityLogs, 15);
  }, [activeUser, activityLogs]);

  // Determine whether unlinked siblings/parents exist that can be unified under one householdId
  const householdLinkCandidate = useMemo(() => {
    if (!activeUser) return null;
    if (activeUser.role !== 'student' && activeUser.role !== 'parent') return null;

    const studentIds =
      activeUser.role === 'student'
        ? [activeUser.id, ...familyMatches.siblings.map((s) => s.id)]
        : linkedChildren.map((c) => c.id);

    const uniqueStudentIds = Array.from(new Set(studentIds));
    const targetParent =
      activeUser.role === 'parent'
        ? activeUser
        : familyMatches.matchingParents[0];

    if (uniqueStudentIds.length === 0) return null;
    if (uniqueStudentIds.length < 2 && !targetParent) return null;

    const studentsToCheck = uniqueStudentIds
      .map((id) => allUsers.find((u) => u.id === id))
      .filter((u): u is User => Boolean(u));

    const householdIds = new Set(
      [...studentsToCheck, ...(targetParent ? [targetParent] : [])]
        .map((u) => u.householdId?.trim())
        .filter(Boolean)
    );

    const parentMissingChild =
      targetParent !== undefined &&
      uniqueStudentIds.some((sid) => !(targetParent.studentIds || []).includes(sid));

    const needsLink =
      householdIds.size !== 1 ||
      studentsToCheck.some((s) => !s.householdId) ||
      Boolean(targetParent && !targetParent.householdId) ||
      parentMissingChild;

    if (!needsLink) return null;

    return {
      studentIds: uniqueStudentIds,
      parentId: targetParent?.id,
      fatherCnic:
        activeUser.fatherCnic ||
        activeUser.cnic ||
        studentsToCheck.find((s) => s.fatherCnic)?.fatherCnic,
      suggestedHouseholdId: familyMatches.suggestedHouseholdId,
    };
  }, [activeUser, allUsers, familyMatches, linkedChildren]);

  if (!isOpen || !activeUser) return null;

  const isProtected = isProtectedRootAccount(activeUser);
  const safeAvatarUrl = activeUser.profilePic ? sanitizeUrl(activeUser.profilePic) : '';
  const formattedCallPhone = formatPkPhone(activeUser.phone);
  const formattedWaPhone = formatPkPhone(activeUser.whatsappPhone || activeUser.phone);
  const assignedClass = activeUser.classId ? classMap.get(activeUser.classId) : undefined;
  const isStaffRole =
    activeUser.role === 'teacher' ||
    activeUser.role === 'principal' ||
    activeUser.role === 'vice_principal' ||
    activeUser.role === 'accountant' ||
    activeUser.role === 'admin' ||
    activeUser.role === 'superadmin';

  const statusLabel = activeUser.isArchived
    ? 'Archived'
    : activeUser.status === 'active'
    ? 'Active'
    : 'Inactive';

  const statusBadgeClass = activeUser.isArchived
    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800'
    : activeUser.status === 'active'
    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800';

  const handleLinkHousehold = async () => {
    if (!householdLinkCandidate) return;
    setIsMutating(true);
    try {
      const res = await linkFamilyHousehold({
        studentIds: householdLinkCandidate.studentIds,
        parentId: householdLinkCandidate.parentId,
        fatherCnic: householdLinkCandidate.fatherCnic,
        users: allUsers,
        performedBy: authUser?.name || 'Administrator',
        performedByRole: authUser?.role || 'admin',
      });
      toast.success(
        `Linked household ${res.householdId} (${res.updatedCount} record${res.updatedCount === 1 ? '' : 's'} updated)`
      );
      setActiveUser((prev) =>
        prev ? { ...prev, householdId: res.householdId } : prev
      );
      onArchivedOrRestored?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to link household.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleConfirmArchive = async () => {
    setIsMutating(true);
    try {
      const updated = await archiveUserRecord(activeUser.id, {
        archivedBy: authUser?.name || 'Administrator',
        archivedByRole: authUser?.role || 'admin',
        reason: archiveReason.trim() || 'Archived by Administrator',
        lifecycleStatus: activeUser.role === 'student' ? archiveLifecycle : undefined,
      });
      setActiveUser(updated);
      setIsArchiveConfirmOpen(false);
      toast.success(`${updated.name} soft-archived. Historical ledgers preserved.`);
      onArchivedOrRestored?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to archive user.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleRestoreUser = async () => {
    setIsMutating(true);
    try {
      const updated = await restoreArchivedUser(
        activeUser.id,
        authUser?.name || 'Administrator',
        authUser?.role || 'admin'
      );
      setActiveUser(updated);
      toast.success(`${updated.name} restored to active status.`);
      onArchivedOrRestored?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to restore user.');
    } finally {
      setIsMutating(false);
    }
  };

  const isMemberSwitchAllowed = (memberId: string): boolean => {
    if (!effectiveAccess.allowSwitchToMemberIds) return true;
    return effectiveAccess.allowSwitchToMemberIds.has(memberId);
  };

  const visibleSiblings = effectiveAccess.allowSwitchToMemberIds
    ? familyMatches.siblings.filter((s) => isMemberSwitchAllowed(s.id))
    : familyMatches.siblings;

  const visibleMatchingParents = effectiveAccess.allowSwitchToMemberIds
    ? familyMatches.matchingParents.filter((p) => isMemberSwitchAllowed(p.id))
    : familyMatches.matchingParents;

  const visibleLinkedChildren = effectiveAccess.allowSwitchToMemberIds
    ? linkedChildren.filter((c) => isMemberSwitchAllowed(c.id))
    : linkedChildren;

  const showSnapshotSection = isStaffRole
    ? effectiveAccess.showPayroll
    : effectiveAccess.showAttendance || effectiveAccess.showFinancials;

  const showQuickActionBar = Boolean(
    onEditUser ||
      onOpenPassQr ||
      onOpenSecurity ||
      (effectiveAccess.allowArchiveRestore && !effectiveAccess.readOnly)
  );

  const documentChecklistItems = [
    {
      key: 'formBAttached',
      label: 'Form-B',
      verified: Boolean(activeUser.documents?.formBAttached),
    },
    {
      key: 'fatherCnicAttached',
      label: 'Father CNIC Copy',
      verified: Boolean(activeUser.documents?.fatherCnicAttached),
    },
    {
      key: 'schoolCertAttached',
      label: 'Previous School Cert',
      verified: Boolean(activeUser.documents?.schoolCertAttached),
    },
    {
      key: 'picsAttached',
      label: 'Passport Photos',
      verified: Boolean(activeUser.documents?.picsAttached),
    },
  ];

  const drawerContent = (
    <div
      className="fixed inset-0 z-[99999] flex justify-end bg-slate-950/65 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full sm:max-w-xl md:max-w-2xl h-full bg-white dark:bg-slate-950 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200 focus:outline-none"
      >
        {/* Top Bar & Switch-Back Breadcrumb */}
        <div className="pt-safe border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 shrink-0">
          <div className="px-4 sm:px-6 py-3 flex items-start sm:items-center justify-between gap-2.5 min-w-0">
            <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
              {user && activeUser.id !== user.id && (
                <button
                  type="button"
                  onClick={() => setActiveUser(user)}
                  className="min-h-[44px] px-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-xs font-bold inline-flex items-center gap-1 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors shrink-0 max-w-[140px] sm:max-w-[190px]"
                  title={`Back to ${user.name}`}
                >
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Back to {user.name.split(' ')[0]}</span>
                </button>
              )}
              <div className="min-w-0 flex-1 basis-[170px]">
                <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {effectiveAccess.headerLabel}
                </p>
                <h2
                  id={titleId}
                  className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate"
                >
                  {activeUser.name}
                </h2>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close profile drawer"
              className="h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-4 sm:p-6 space-y-5">
          {/* 1. IDENTITY HEADER */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start gap-4">
              <div className="h-16 w-16 sm:h-20 sm:w-20 rounded-2xl border border-slate-200 dark:border-slate-700 bg-indigo-50 dark:bg-indigo-950/60 flex items-center justify-center overflow-hidden shrink-0">
                {safeAvatarUrl && !avatarError ? (
                  <img
                    src={safeAvatarUrl}
                    alt={activeUser.name}
                    onError={() => setAvatarError(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-xl font-black text-indigo-700 dark:text-indigo-300">
                    {getInitials(activeUser.name)}
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-black text-slate-900 dark:text-white break-words">
                    {activeUser.name}
                  </h3>
                  <span
                    className={cn(
                      'px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide border',
                      ROLE_BADGE_CLASSES[activeUser.role] ||
                        'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                    )}
                  >
                    {formatRoleLabel(activeUser.role)}
                  </span>
                  <span
                    className={cn(
                      'px-2.5 py-0.5 rounded-full text-[11px] font-bold border',
                      statusBadgeClass
                    )}
                  >
                    {statusLabel}
                  </span>
                  {activeUser.role === 'student' && activeUser.studentLifecycleStatus && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      {activeUser.studentLifecycleStatus}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 min-w-0">
                  <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-slate-100 break-all">
                    ID: {activeUser.schoolId}
                  </span>
                  {activeUser.regNo && (
                    <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 break-all">
                      Reg#: {activeUser.regNo}
                    </span>
                  )}
                  {assignedClass && (
                    <span className="inline-flex items-center gap-1 font-semibold break-words min-w-0">
                      <GraduationCap className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                      {assignedClass.name} ({assignedClass.section})
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs min-w-0">
                  <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300 min-w-0">
                    <Phone className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span className="font-mono tabular-nums break-all">{formattedCallPhone || 'No Call Phone'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300 min-w-0">
                    <MessageCircle className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                    <span className="font-mono tabular-nums break-all">{formattedWaPhone || 'No WhatsApp'}</span>
                  </div>
                  {activeUser.email && (
                    <div className="flex items-start gap-2 text-slate-600 dark:text-slate-400 min-w-0">
                      <Mail className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
                      <span className="break-all min-w-0">{activeUser.email}</span>
                    </div>
                  )}
                  {activeUser.address && (
                    <div className="flex items-start gap-2 text-slate-600 dark:text-slate-400 min-w-0">
                      <MapPin className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
                      <span className="break-words min-w-0">{activeUser.address}</span>
                    </div>
                  )}
                </div>

                {/* Last Login & Credential Security Summary (Strictly Masked, Admin/Security-gated) */}
                {effectiveAccess.showCredentialsSummary && (() => {
                  const flaggedUser = activeUser as UserWithCredentialFlags;
                  const hasPassword = Boolean(
                    flaggedUser.hasPassword || activeUser.passwordHash || activeUser.password
                  );
                  const hasPin = Boolean(
                    flaggedUser.hasPin || activeUser.pinHash || activeUser.pin
                  );
                  const hasParentKey = Boolean(
                    flaggedUser.hasParentPin || activeUser.parentAccessPassword
                  );
                  const isFamilyRole = activeUser.role === 'student' || activeUser.role === 'parent';
                  const hasEasyLoginPhone = Boolean(
                    (activeUser.whatsappPhone || activeUser.phone || '').trim()
                  );
                  const isEasyLoginActive = Boolean(
                    isFamilyRole && hasEasyLoginPhone && activeUser.regNo?.trim()
                  );
                  const showParentKey =
                    hasParentKey &&
                    (isFamilyRole ||
                      Boolean(activeUser.parentAccessPassword) ||
                      Boolean(flaggedUser.hasParentPin));

                  return (
                    <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2 text-[11px] text-slate-600 dark:text-slate-300">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                        <span>Last Login:</span>
                        <strong className="text-slate-800 dark:text-slate-100 tabular-nums">
                          {activeUser.lastLoginAt
                            ? formatDateTimeDisplay(activeUser.lastLoginAt)
                            : 'Never logged in'}
                        </strong>
                        {activeUser.lastLoginDevice ? (
                          <span className="text-slate-500 dark:text-slate-400">
                            &bull; {activeUser.lastLoginDevice}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isEasyLoginActive && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                            <span>Easy Login: Active (Phone + RegNo)</span>
                          </span>
                        )}

                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold',
                            hasPassword
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80'
                              : isEasyLoginActive
                                ? 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700'
                                : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/80'
                          )}
                        >
                          <KeyRound className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {hasPassword ? 'Password: Configured (••••••••)' : 'Password: Not Set'}
                          </span>
                          {hasPassword && (
                            <span className="text-[10px] font-medium text-emerald-700 dark:text-emerald-300/90">
                              &bull;{' '}
                              {activeUser.passwordUpdatedAt
                                ? formatDateTimeDisplay(activeUser.passwordUpdatedAt)
                                : 'Encrypted & Active'}
                            </span>
                          )}
                        </span>

                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold',
                            hasPin
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80'
                              : isEasyLoginActive
                                ? 'bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700'
                                : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/80'
                          )}
                        >
                          <Lock className="h-3.5 w-3.5 shrink-0" />
                          <span>{hasPin ? 'PIN: 4-Digit PIN Set (••••)' : 'PIN: Not Set'}</span>
                        </span>

                        {showParentKey && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-semibold bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80">
                            <Shield className="h-3.5 w-3.5 shrink-0" />
                            <span>Parent Key: Configured</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {activeUser.isArchived && (
                  <div className="mt-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
                    <span className="font-bold">Archived:</span>{' '}
                    {activeUser.archiveReason || 'Archived by Administrator'}{' '}
                    {activeUser.archivedBy ? `by ${activeUser.archivedBy}` : ''}{' '}
                    {activeUser.archivedAt
                      ? `(${formatDateTimeDisplay(activeUser.archivedAt)})`
                      : ''}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 2. DOCUMENTS CHECKLIST & GUARDIAN / STAFF INFO */}
          {activeUser.role === 'student' && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <FileCheck2 className="h-4 w-4 text-emerald-600" />
                  {effectiveAccess.showDocumentsChecklist
                    ? 'Guardian Info & Documents Checklist'
                    : 'Guardian Information'}
                </h4>
                {activeUser.householdId && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[11px] font-mono font-bold max-w-full min-w-0">
                    <Home className="h-3 w-3 shrink-0" />
                    <span className="truncate">{activeUser.householdId}</span>
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Father / Guardian Name
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white break-words block">
                    {activeUser.fatherName || '—'}
                  </span>
                </div>
                {effectiveAccess.showSensitiveIds && (
                  <>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                      <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                        Father CNIC
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white break-all block">
                        {formatCnicDisplay(activeUser.fatherCnic)}
                      </span>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                      <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                        Student B-Form / NADRA
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white break-all block">
                        {formatCnicDisplay(activeUser.bFormNumber)}
                      </span>
                    </div>
                  </>
                )}
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Admission Date / Prev. School
                  </span>
                  <span className="font-semibold text-slate-900 dark:text-white break-words block">
                    {activeUser.admissionDate
                      ? activeUser.admissionDate.split('T')[0]
                      : '—'}
                    {activeUser.previousSchoolName
                      ? ` • ${activeUser.previousSchoolName}`
                      : ''}
                  </span>
                </div>
              </div>

              {effectiveAccess.showDocumentsChecklist && (
                <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  {documentChecklistItems.map((doc) => (
                    <div
                      key={doc.key}
                      className={cn(
                        'flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-[11px] font-bold',
                        doc.verified
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
                      )}
                    >
                      {doc.verified ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="truncate">{doc.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {isStaffRole && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Briefcase className="h-4 w-4 text-indigo-600" />
                Staff &amp; Payroll Profile
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Designation
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white break-words block">
                    {activeUser.designation || formatRoleLabel(activeUser.role)}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Qualification
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1 break-words max-w-full">
                    <Award className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                    <span className="break-words">{activeUser.qualification || '—'}</span>
                  </span>
                </div>
                {effectiveAccess.showSensitiveIds && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                    <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                      CNIC
                    </span>
                    <span className="font-mono font-bold text-slate-900 dark:text-white break-all block">
                      {formatCnicDisplay(activeUser.cnic)}
                    </span>
                  </div>
                )}
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Joining Date
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    {activeUser.joiningDate ? activeUser.joiningDate.split('T')[0] : '—'}
                  </span>
                </div>
              </div>
              {activeUser.subjects && activeUser.subjects.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {activeUser.subjects.map((subj) => (
                    <span
                      key={subj}
                      className="px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold"
                    >
                      {subj}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {activeUser.role === 'parent' && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-teal-600" />
                  Guardian Account Details
                </h4>
                {activeUser.householdId && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[11px] font-mono font-bold max-w-full min-w-0">
                    <Home className="h-3 w-3 shrink-0" />
                    <span className="truncate">{activeUser.householdId}</span>
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {effectiveAccess.showSensitiveIds && (
                  <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                    <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                      Guardian CNIC
                    </span>
                    <span className="font-mono font-bold text-slate-900 dark:text-white break-all block">
                      {formatCnicDisplay(activeUser.fatherCnic || activeUser.cnic)}
                    </span>
                  </div>
                )}
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 p-2.5 border border-slate-200/70 dark:border-slate-800 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400 block">
                    Linked Children Count
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    {visibleLinkedChildren.length} Student{visibleLinkedChildren.length === 1 ? '' : 's'}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* 3. ACADEMIC / FINANCIAL SNAPSHOT (RBAC-gated) */}
          {showSnapshotSection && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Wallet className="h-4 w-4 text-emerald-600" />
                {isStaffRole
                  ? 'Payroll Snapshot'
                  : effectiveAccess.showFinancials && effectiveAccess.showAttendance
                    ? 'Academic & Financial Snapshot'
                    : effectiveAccess.showFinancials
                      ? 'Fee & Financial Summary'
                      : 'Attendance Snapshot'}
              </h4>
              {isLoadingDetails && (
                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">Loading live ledgers…</span>
              )}
            </div>

            {isStaffRole ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900 p-3 min-w-0">
                  <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 block">
                    Monthly Salary
                  </span>
                  <span className="text-lg font-black tabular-nums text-emerald-800 dark:text-emerald-200 break-words block">
                    Rs. {(financialAndAttendance?.monthlySalary || 0).toLocaleString()}
                  </span>
                </div>
                <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 min-w-0">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                    Payroll Status
                  </span>
                  <span className="text-sm font-bold text-slate-900 dark:text-white break-words block">
                    {activeUser.isArchived
                      ? 'Archived (Historical Payroll Retained)'
                      : activeUser.status === 'active'
                      ? 'Active Payroll Roster'
                      : 'Inactive'}
                  </span>
                </div>
              </div>
            ) : (
              <div
                className={cn(
                  'grid grid-cols-1 gap-2.5',
                  effectiveAccess.showAttendance && effectiveAccess.showFinancials
                    ? 'min-[360px]:grid-cols-2 sm:grid-cols-4'
                    : effectiveAccess.showFinancials
                      ? 'min-[360px]:grid-cols-2 sm:grid-cols-3'
                      : 'sm:grid-cols-1'
                )}
              >
                {effectiveAccess.showAttendance && (
                  <div className="rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-900 p-3 min-w-0">
                    <span className="text-[10px] font-bold uppercase text-sky-700 dark:text-sky-300 block">
                      Attendance
                    </span>
                    <span className="text-lg font-black tabular-nums text-sky-900 dark:text-sky-100 break-words block">
                      {financialAndAttendance?.hasAttendanceData
                        ? `${financialAndAttendance.attendancePercentage}%`
                        : '—'}
                    </span>
                    <span className="text-[10px] tabular-nums text-slate-500 dark:text-slate-400 block break-words">
                      {financialAndAttendance?.hasAttendanceData
                        ? `${financialAndAttendance.presentDays + financialAndAttendance.lateDays}/${financialAndAttendance.totalMarkedDays} days`
                        : 'No logs yet'}
                    </span>
                  </div>
                )}

                {effectiveAccess.showFinancials && (
                  <>
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 min-w-0">
                      <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">
                        Total Billed
                      </span>
                      <span className="text-base font-black tabular-nums text-slate-900 dark:text-white break-words block">
                        Rs. {(financialAndAttendance?.totalBilled || 0).toLocaleString()}
                      </span>
                      <span className="text-[10px] tabular-nums text-slate-500 dark:text-slate-400 block">
                        {financialAndAttendance?.feeRecordsCount || 0} vouchers
                      </span>
                    </div>

                    <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900 p-3 min-w-0">
                      <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300 block">
                        Total Paid
                      </span>
                      <span className="text-base font-black tabular-nums text-emerald-800 dark:text-emerald-200 break-words block">
                        Rs. {(financialAndAttendance?.totalPaid || 0).toLocaleString()}
                      </span>
                      <span className="text-[10px] text-emerald-700/80 dark:text-emerald-400 block break-words">
                        {activeUser.discountType && activeUser.discountType !== 'None'
                          ? activeUser.discountType
                          : 'Standard Fee'}
                      </span>
                    </div>

                    <div
                      className={cn(
                        'rounded-xl border p-3 min-w-0',
                        (financialAndAttendance?.pendingBalance || 0) > 0
                          ? 'bg-amber-50/80 dark:bg-amber-950/25 border-amber-200 dark:border-amber-900'
                          : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                      )}
                    >
                      <span className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-300 block">
                        Pending Arrears
                      </span>
                      <span className="text-base font-black tabular-nums text-amber-900 dark:text-amber-200 break-words block">
                        Rs. {(financialAndAttendance?.pendingBalance || 0).toLocaleString()}
                      </span>
                      <span className="text-[10px] tabular-nums text-slate-500 dark:text-slate-400 block">
                        {financialAndAttendance?.overdueCount
                          ? `${financialAndAttendance.overdueCount} overdue`
                          : 'Up to date'}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
          )}

          {/* 4. FAMILY / LINKED CHILDREN & SIBLINGS SECTION (RBAC-gated) */}
          {effectiveAccess.showFamilyGraph && (activeUser.role === 'student' || activeUser.role === 'parent') && (
            <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Users className="h-4 w-4 text-indigo-600" />
                  {activeUser.role === 'parent'
                    ? 'Linked Children & Household'
                    : 'Family Graph — Siblings & Guardian'}
                </h4>

                {effectiveAccess.allowFamilyLinkMutation && !effectiveAccess.readOnly && householdLinkCandidate && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={isMutating}
                    onClick={handleLinkHousehold}
                    className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0" />
                    Link Siblings to Household
                  </Button>
                )}
              </div>

              {activeUser.role === 'student' &&
              visibleSiblings.length === 0 &&
              visibleMatchingParents.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No linked siblings or parent matched yet.
                </p>
              ) : activeUser.role === 'parent' && visibleLinkedChildren.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No students linked yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {/* Siblings or Parent's Children */}
                  {(activeUser.role === 'parent' ? visibleLinkedChildren : visibleSiblings).map(
                    (member) => {
                      const cls = member.classId ? classMap.get(member.classId) : undefined;
                      return (
                        <div
                          key={member.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900 p-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-bold text-slate-900 dark:text-white break-words">
                                {member.name}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                                {activeUser.role === 'parent' ? 'Child' : 'Sibling'}
                              </span>
                              {member.householdId && (
                                <span className="text-[10px] font-mono text-indigo-600 dark:text-indigo-400 break-all">
                                  {member.householdId}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                              {member.regNo || member.schoolId}
                              {cls ? ` • ${cls.name} (${cls.section})` : ''}
                              {member.discountType && member.discountType !== 'None'
                                ? ` • ${member.discountType}`
                                : ''}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (!isMemberSwitchAllowed(member.id)) return;
                              setActiveUser(member);
                              setIsArchiveConfirmOpen(false);
                            }}
                            className="min-h-[44px] px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-950 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-bold inline-flex items-center gap-1.5 transition-colors shrink-0"
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5" />
                            Switch Profile
                          </button>
                        </div>
                      );
                    }
                  )}

                  {/* Matching Parent Accounts (when viewing a student) */}
                  {activeUser.role === 'student' &&
                    visibleMatchingParents.map((parent) => (
                      <div
                        key={parent.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/50 dark:bg-teal-950/20 p-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-900 dark:text-white break-words">
                              {parent.name}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 text-[10px] font-bold">
                              Parent Portal
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono break-all">
                            {parent.schoolId} • {formatPkPhone(parent.phone) || 'No Phone'}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (!isMemberSwitchAllowed(parent.id)) return;
                            setActiveUser(parent);
                            setIsArchiveConfirmOpen(false);
                          }}
                          className="min-h-[44px] px-3 rounded-xl border border-teal-200 dark:border-teal-800 bg-white dark:bg-slate-950 text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 text-xs font-bold inline-flex items-center gap-1.5 transition-colors shrink-0"
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" />
                          Switch Profile
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </section>
          )}

          {/* 5. PER-USER ACTIVITY & AUDIT TRAIL (RBAC-gated) */}
          {effectiveAccess.showAuditTrail && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <History className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                Activity &amp; Audit Trail
              </h4>
              <span className="text-[11px] font-semibold tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                {userAuditEntries.length} events
              </span>
            </div>

            {userAuditEntries.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No audit events recorded.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(showAllAudit ? userAuditEntries : userAuditEntries.slice(0, 5)).map((entry) => (
                    <div
                      key={entry.id}
                      className="py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-800 dark:text-slate-200 break-words">
                          {entry.action}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                          By {entry.user} ({entry.role}) • {entry.type}
                        </p>
                      </div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                        {formatDateTimeDisplay(entry.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
                {userAuditEntries.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllAudit((prev) => !prev)}
                    className="min-h-[44px] w-full sm:w-auto px-3 rounded-xl text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 transition-colors"
                  >
                    {showAllAudit
                      ? 'Show fewer (last 5)'
                      : `Show all (${userAuditEntries.length} events)`}
                  </button>
                )}
              </div>
            )}
          </section>
          )}

          {/* Inline Soft-Archive Confirmation Box */}
          {effectiveAccess.allowArchiveRestore && !effectiveAccess.readOnly && isArchiveConfirmOpen && !activeUser.isArchived && !isProtected && (
            <section
              ref={archiveBoxRef}
              className="rounded-2xl border border-rose-300 dark:border-rose-900 bg-rose-50/80 dark:bg-rose-950/30 p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-xs font-extrabold text-rose-800 dark:text-rose-200">
                    Confirm Soft Archive (Ledgers Preserved)
                  </h4>
                  <p className="text-[11px] text-rose-700/90 dark:text-rose-300/90 break-words">
                    Deactivates login while keeping fees, attendance &amp; records intact.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsArchiveConfirmOpen(false)}
                  aria-label="Cancel archive confirmation"
                  className="min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={archiveReasonId}
                    className="block text-[11px] font-bold text-rose-900 dark:text-rose-200 mb-1"
                  >
                    Archive Reason
                  </label>
                  <input
                    ref={archiveReasonInputRef}
                    id={archiveReasonId}
                    type="text"
                    value={archiveReason}
                    onChange={(e) => setArchiveReason(e.target.value)}
                    placeholder="e.g. Transferred / Left school"
                    className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 px-3 text-base sm:text-xs text-slate-900 dark:text-white"
                  />
                </div>
                {activeUser.role === 'student' && (
                  <div>
                    <label
                      htmlFor={archiveLifecycleId}
                      className="block text-[11px] font-bold text-rose-900 dark:text-rose-200 mb-1"
                    >
                      Student Lifecycle Status
                    </label>
                    <select
                      id={archiveLifecycleId}
                      value={archiveLifecycle}
                      onChange={(e) =>
                        setArchiveLifecycle(e.target.value as StudentLifecycleStatus)
                      }
                      className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 px-3 text-base sm:text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value="Left">Left</option>
                      <option value="Alumni">Alumni</option>
                      <option value="Struck Off">Struck Off</option>
                    </select>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsArchiveConfirmOpen(false)}
                  className="min-h-[44px] rounded-xl text-xs font-semibold"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={isMutating}
                  onClick={handleConfirmArchive}
                  className="min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-normal text-center leading-tight"
                >
                  <Archive className="h-3.5 w-3.5 shrink-0" />
                  {isMutating ? 'Archiving…' : 'Confirm Soft Archive'}
                </Button>
              </div>
            </section>
          )}
        </div>

        {/* 6. QUICK ACTION BAR */}
        {showQuickActionBar ? (
          <div className="px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-200 dark:border-slate-800 bg-slate-50/95 dark:bg-slate-900/95 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 shrink-0">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              {onEditUser && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onEditUser(activeUser)}
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                >
                  <Edit3 className="h-3.5 w-3.5 shrink-0" />
                  Edit
                </Button>
              )}
              {onOpenPassQr && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenPassQr(activeUser)}
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                >
                  <QrCode className="h-3.5 w-3.5 shrink-0" />
                  Pass / QR
                </Button>
              )}
              {onOpenSecurity && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenSecurity(activeUser)}
                  className={cn(
                    'min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight',
                    onEditUser && onOpenPassQr && 'col-span-2 sm:col-span-1'
                  )}
                >
                  <Shield className="h-3.5 w-3.5 shrink-0" />
                  Security &amp; Permissions
                </Button>
              )}
            </div>

            {effectiveAccess.allowArchiveRestore && !effectiveAccess.readOnly && (
              <div className="flex items-center gap-2 sm:ml-auto">
                {isProtected ? (
                  <span
                    className="w-full sm:w-auto min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-xs font-semibold inline-flex items-center justify-center gap-1.5 border border-slate-200 dark:border-slate-700 whitespace-normal text-center leading-tight"
                    title="Root Admin (ADM001) and SuperAdmin accounts are protected against archiving"
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    Protected Account
                  </span>
                ) : activeUser.isArchived ? (
                  <Button
                    type="button"
                    disabled={isMutating}
                    onClick={handleRestoreUser}
                    className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                  >
                    <ArchiveRestore className="h-3.5 w-3.5 shrink-0" />
                    {isMutating ? 'Restoring…' : 'Restore User'}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isMutating}
                    onClick={() => setIsArchiveConfirmOpen(true)}
                    className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                  >
                    <Archive className="h-3.5 w-3.5 shrink-0" />
                    Soft Archive
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-200 dark:border-slate-800 bg-slate-50/95 dark:bg-slate-900/95 flex items-center justify-end shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-bold"
            >
              Close Profile
            </Button>
          </div>
        )}
      </aside>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawerContent, document.body) : drawerContent;
}
