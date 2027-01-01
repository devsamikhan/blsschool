import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { User, UserRole, Class } from '@/types';
import {
  getAllUsers,
  getAllClasses,
  getFeeRecordsByStudent,
  recordActivityLog,
  updateUser,
  generateDefaultParentFourDigitPin,
  sanitizeUrl,
} from '@/lib/api';
import { compressImageFileToDataUrl } from '@/lib/teacher/teacherScope';
import { uploadProfilePhotoDataUrl } from '@/lib/storage/profilePhotoStorage';
import {
  createUserWithRelations,
  updateUserWithRelations,
  deleteUserWithRelations,
  generateNextRegNo,
  generateParentAccessPassword,
} from '@/lib/DataManager';
import { DISCOUNT_POLICIES, resolveReceivedAmount } from '@/lib/financeEngine';
import { formatPkPhone, formatPkPhoneInput, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
  openWhatsApp,
} from '@/lib/whatsapp';
import { MIN_PASSWORD_LENGTH, validatePasswordStrength } from '@/lib/security/credentialCrypto';
import {
  buildRosterCsvFilename,
  downloadRosterCsv,
} from '@/lib/users/rosterCsvExport';
import {
  EVENTS,
  useEventListener,
  useResourceDelta,
  useCollectionSync,
  applyDeltaToList,
  type ResourceDeltaPayload,
} from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { useActivation } from '@/contexts/ActivationContext';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { UserWelcomeSlipModal } from '@/components/admin/UserWelcomeSlipModal';
import {
  findDuplicateStudentMatches,
  formatDuplicateAdmissionError,
} from '@/lib/studentIdentity';
import { StudentAdmissionModal } from '@/components/admin/StudentAdmissionModal';
import { QuickAccountGeneratorModal } from '@/components/admin/QuickAccountGeneratorModal';
import { UserProfileDrawer } from '@/components/admin/UserProfileDrawer';
import { BulkUserImportModal } from '@/components/admin/BulkUserImportModal';
import {
  UserBulkToolbar,
  DirectoryFilters,
  DirectoryQuickFlag,
  DEFAULT_DIRECTORY_FILTERS,
  filterDirectoryUsers,
} from '@/components/admin/UserBulkToolbar';
import { UserSecurityRbacModal } from '@/components/admin/UserSecurityRbacModal';
import { ApprovalQueuePanel } from '@/components/admin/ApprovalQueuePanel';
import {
  archiveUserRecord,
  isProtectedRootAccount,
  restoreArchivedUser,
} from '@/lib/users/userLifecycleEngine';
import { downloadOrPrintA4IdCards } from '@/lib/pdf/idCardPrinter';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
} from '@/lib/pdf/idCardSpec';
import { hasUserPermission, listApprovalRequests } from '@/lib/security/rbacEngine';
import { SchoolLeavingCertificateModal } from '@/components/reports/SchoolLeavingCertificateModal';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  UserPlus, Edit2, Trash2, CheckCircle2, XCircle,
  GraduationCap, Users, ShieldAlert, Sparkles, FolderOpen,
  ChevronDown, ChevronRight, QrCode, Award, KeyRound,
  Phone, MessageCircle, RefreshCw, AlertTriangle, Shield,
  Upload, IdCard, Archive, ArchiveRestore, ClipboardCheck, Eye,
  MoreHorizontal, ChevronsUpDown, Copy, Check, Share2, Lock, Camera, X
} from 'lucide-react';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch, buildUserSearchFields } from '@/lib/search/smartSearch';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { BLS_OFFICIAL_SUBJECTS } from '@/lib/constants';
import {
  DEFAULT_TENANT_ID,
  assertTenantIsolation,
  checkTenantQuota,
  getTenantUsageMetrics,
  hasModuleEnabled,
  normalizeTenantId,
} from '@/lib/saas/tenantManager';

const ROLES: UserRole[] = ['admin', 'principal', 'vice_principal', 'teacher', 'accountant', 'student', 'parent'];
const SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];

type ViewTab = 'by_class' | 'all' | 'teachers' | 'staff' | 'parents' | 'archived' | 'approvals';

const VALID_TABS: ViewTab[] = ['by_class', 'all', 'teachers', 'staff', 'parents', 'archived', 'approvals'];
const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
const ACCEPTED_PROFILE_PHOTO_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

function MemberAvatar({
  user,
  className,
}: {
  user: Pick<User, 'name' | 'profilePic'>;
  className: string;
}) {
  const [imgError, setImgError] = useState(false);
  const safeSrc = user.profilePic ? sanitizeUrl(user.profilePic) : '';

  useEffect(() => {
    setImgError(false);
  }, [safeSrc]);

  if (safeSrc && !imgError) {
    return (
      <img
        src={safeSrc}
        alt={user.name || 'User'}
        onError={() => setImgError(true)}
        className={cn(className, 'object-cover bg-slate-100 dark:bg-slate-800')}
      />
    );
  }

  return (
    <div className={className}>
      {(user.name || '?').charAt(0).toUpperCase()}
    </div>
  );
}

export function UserManagement() {
  const { user: authUser, activeTenant } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [users, setUsers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const initialTabParam = searchParams.get('tab') as ViewTab | null;
  const [activeTab, setActiveTab] = useState<ViewTab>(() =>
    initialTabParam && VALID_TABS.includes(initialTabParam) ? initialTabParam : 'by_class'
  );
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevActiveTabRef = useRef<ViewTab>(activeTab);
  const prevHasActiveFilterRef = useRef(false);
  const [expandedClasses, setExpandedClasses] = useState<Record<string, boolean>>({});
  const [directoryFilters, setDirectoryFilters] = useState<DirectoryFilters>(DEFAULT_DIRECTORY_FILTERS);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);
  const hasInitializedExpansionRef = useRef(false);

  // Bulk Assign Class Modal State
  const [isBulkAssignClassOpen, setIsBulkAssignClassOpen] = useState(false);
  const [bulkTargetClassId, setBulkTargetClassId] = useState('');
  const [isAssigningClass, setIsAssigningClass] = useState(false);

  useEffect(() => {
    const tabParam = searchParams.get('tab') as ViewTab | null;
    if (tabParam && VALID_TABS.includes(tabParam)) {
      setActiveTab(tabParam);
    }

    const next = new URLSearchParams(searchParams);
    let mutated = false;

    const searchParam = searchParams.get('search');
    if (searchParam !== null) {
      setDirectoryFilters((prev) => ({ ...prev, searchQuery: searchParam }));
    }

    const quickFlagParam = searchParams.get('quickFlag') as DirectoryQuickFlag | null;
    const validFlags: DirectoryQuickFlag[] = [
      'all',
      'missing_docs',
      'missing_photo',
      'unlinked_parent',
      'missing_whatsapp',
    ];
    if (quickFlagParam && validFlags.includes(quickFlagParam)) {
      setDirectoryFilters((prev) => ({ ...prev, quickFlag: quickFlagParam }));
    }

    const classIdParam = searchParams.get('classId');
    if (classIdParam) {
      setActiveTab('by_class');
      setDirectoryFilters((prev) => ({ ...prev, classFilter: classIdParam }));
      setExpandedClasses((prev) => ({ ...prev, [classIdParam]: true }));
    }

    const actionParam = searchParams.get('action');
    if (actionParam === 'admit') {
      const quota = checkTenantQuota('students');
      if (!quota.allowed) {
        toast.error(
          `Student enrollment quota reached (${quota.current}/${quota.max}) on your current SaaS plan. Upgrade plan or contact SuperAdmin.`
        );
      } else {
        setAdmissionDefaultClassId('');
        setIsAdmissionWizardOpen(true);
      }
      next.delete('action');
      mutated = true;
    } else if (actionParam === 'pin') {
      setUserToShareCredentials(null);
      setIsQuickPinModalOpen(true);
      next.delete('action');
      mutated = true;
    }

    if (mutated) {
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const handleTabChange = (tab: ViewTab) => {
    setActiveTab(tab);
    setDirectoryFilters((prev) => ({
      ...prev,
      roleFilter:
        tab === 'by_class' || tab === 'teachers' || tab === 'staff' || tab === 'parents'
          ? 'all'
          : prev.roleFilter,
      statusFilter:
        tab !== 'archived' && prev.statusFilter === 'archived'
          ? 'all'
          : prev.statusFilter,
    }));
    const next = new URLSearchParams(searchParams);
    if (tab === 'by_class') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  const clearProfileParam = useCallback(() => {
    if (!searchParams.has('profile')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('profile');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const handleCloseProfileDrawer = useCallback(() => {
    setProfileDrawerUser(null);
    clearProfileParam();
  }, [clearProfileParam]);

  // Deep-link ?profile=<userId> support: immediately open 360° profile drawer
  useEffect(() => {
    const profileParam = (searchParams.get('profile') || '').trim();
    if (!profileParam) return;
    const resolvedTenantId = activeTenant?.id ?? authUser?.tenantId;
    const matched =
      users.find((u) => u.id === profileParam) ||
      reactiveStore
        .getCollection<User>('users', resolvedTenantId)
        .find((u) => u.id === profileParam);

    if (matched) {
      setProfileDrawerUser((prev) => (prev?.id === matched.id ? prev : matched));
    } else if (!isLoading) {
      toast.error('Requested user profile could not be found.');
      clearProfileParam();
    }
  }, [activeTenant?.id, authUser?.tenantId, clearProfileParam, isLoading, searchParams, users]);

  // Enterprise Phase 1 / 2 / 3 Modals & Drawers
  const [profileDrawerUser, setProfileDrawerUser] = useState<User | null>(null);
  const [isBulkImportOpen, setIsBulkImportOpen] = useState(false);
  const [securityModalUser, setSecurityModalUser] = useState<User | null>(null);
  const [securityModalInitialTab, setSecurityModalInitialTab] = useState<
    'permissions' | 'credentials' | 'sessions'
  >('permissions');

  const { generateToken } = useActivation();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);

  // Digital Slip Modal State
  const [slipModalOpen, setSlipModalOpen] = useState(false);
  const [slipUser, setSlipUser] = useState<User | null>(null);
  const [slipToken, setSlipToken] = useState<string>('');
  const [slipPassword, setSlipPassword] = useState<string>('');

  // SLC / Exit Settlement Modal State
  const [slcStudent, setSlcStudent] = useState<User | null>(null);
  const [slcPendingBalance, setSlcPendingBalance] = useState<number>(0);

  // BLS-Cash-Record Admission Wizard & Quick PIN Generator Modal States
  const [isAdmissionWizardOpen, setIsAdmissionWizardOpen] = useState(false);
  const [admissionDefaultClassId, setAdmissionDefaultClassId] = useState<string>('');
  const [isQuickPinModalOpen, setIsQuickPinModalOpen] = useState(false);
  const [userToShareCredentials, setUserToShareCredentials] = useState<User | null>(null);

  // 1-Tap Quick 4-Digit Parent PIN Reset & WhatsApp Share Modal State
  const [pinResetTarget, setPinResetTarget] = useState<User | null>(null);
  const [pinResetValue, setPinResetValue] = useState('');
  const [isSavingPinReset, setIsSavingPinReset] = useState(false);
  const [pinResetSavedInfo, setPinResetSavedInfo] = useState<{
    user: User;
    pin: string;
    phone: string;
    regNo: string;
    childNames: string[];
  } | null>(null);
  const [copiedPinDetails, setCopiedPinDetails] = useState(false);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleOpenSlc = async (student: User) => {
    try {
      const stuFees = await getFeeRecordsByStudent(student.id);
      // Compute strictly positive unpaid balance per non-deleted invoice so unrelated
      // advance deposits / negative balances never mask an unpaid challan.
      const pending = stuFees
        .filter((f) => f && !f.isDeleted)
        .reduce((sum, f) => {
          const totalFee = Math.max(0, Number(f.totalFee) || 0);
          const received = resolveReceivedAmount(f);
          return sum + Math.max(0, totalFee - received);
        }, 0);

      if (pending > 0) {
        await recordActivityLog({
          action: 'slc_dues_override_opened',
          entityType: 'user',
          entityId: student.id,
          performedBy: authUser?.name || authUser?.id || 'Unknown',
          performedByRole: authUser?.role || 'admin',
          details: `Opened SLC modal for ${student.name} (${student.regNo || student.schoolId || student.id}) with pending unpaid dues of Rs. ${pending.toLocaleString()}.`,
        }).catch(() => undefined);
        toast.warning(
          `Warning: ${student.name} has Rs. ${pending.toLocaleString()} in unpaid dues. Any override will be logged in the audit trail.`
        );
      }

      setSlcPendingBalance(pending);
      setSlcStudent(student);
    } catch (err) {
      // Fail CLOSED — NEVER display "Cleared" when fee verification fails!
      const msg = err instanceof Error ? err.message : 'Unable to reach fee records.';
      await recordActivityLog({
        action: 'slc_fee_check_failed',
        entityType: 'user',
        entityId: student.id,
        performedBy: authUser?.name || authUser?.id || 'Unknown',
        performedByRole: authUser?.role || 'admin',
        details: `Blocked SLC opening for ${student.name} because fee clearance check failed: ${msg}`,
      }).catch(() => undefined);
      toast.error(
        `Cannot open SLC: failed to verify fee clearance for ${student.name}. Please retry once fee records are reachable.`
      );
    }
  };

  // Form State
  const [formData, setFormData] = useState<Partial<User>>({
    name: '',
    role: 'teacher',
    email: '',
    phone: '',
    whatsappPhone: '',
    address: '',
    classId: '',
    regNo: '',
    pin: '',
    parentAccessPassword: '',
    studentIds: [],
    subjects: [],
    status: 'active',
    password: '',
    profilePic: '',
  });
  const profilePicInputRef = useRef<HTMLInputElement | null>(null);
  const [isProcessingPhoto, setIsProcessingPhoto] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [parentChildSearch, setParentChildSearch] = useState('');

  const activeStudentsForLinking = useMemo(
    () =>
      users
        .filter((u) => u.role === 'student' && !u.isArchived && u.status !== 'inactive')
        .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [users]
  );

  const filteredStudentsForLinking = useMemo(() => {
    if (!parentChildSearch.trim()) return activeStudentsForLinking;
    return activeStudentsForLinking.filter((s) => {
      const cls = classes.find((c) => c.id === s.classId);
      const classLabel = cls ? `${cls.name} (${cls.section})` : undefined;
      return matchesSmartSearch(buildUserSearchFields(s, classLabel), parentChildSearch);
    });
  }, [activeStudentsForLinking, parentChildSearch, classes]);

  const editingCredentialStatus = useMemo(() => {
    if (!editingUser) {
      return { hasPassword: false, hasPin: false, hasParentPin: false };
    }
    const flags = editingUser as User & {
      hasPassword?: boolean;
      hasPin?: boolean;
      hasParentPin?: boolean;
    };
    return {
      hasPassword: Boolean(flags.hasPassword || flags.password || flags.passwordHash),
      hasPin: Boolean(flags.hasPin || flags.pin || flags.pinHash),
      hasParentPin: Boolean(flags.hasParentPin || flags.parentAccessPassword),
    };
  }, [editingUser]);

  const getFamilyLoginSummary = useCallback(
    (target: User) => {
      const resolvedPhone = formatPkPhone(target.whatsappPhone || target.phone);
      let resolvedRegNo = target.role === 'student' ? (target.regNo || '').trim() : '';
      const childNames: string[] = [];

      if (target.role === 'student') {
        childNames.push(target.name);
      } else if (target.role === 'parent') {
        const linkedChildren = users.filter(
          (u) =>
            u.role === 'student' &&
            !u.isArchived &&
            u.status !== 'inactive' &&
            Array.isArray(target.studentIds) &&
            target.studentIds.includes(u.id)
        );
        for (const child of linkedChildren) {
          childNames.push(child.name);
          if (!resolvedRegNo && child.regNo?.trim()) {
            resolvedRegNo = child.regNo.trim();
          }
        }
        if (!resolvedRegNo && target.regNo?.trim()) {
          resolvedRegNo = target.regNo.trim();
        }
      }

      const isEasyLoginReady = Boolean(resolvedPhone && resolvedRegNo);
      const flaggedTarget = target as User & { hasPin?: boolean; hasParentPin?: boolean };
      const hasPinConfigured = Boolean(
        target.pin ||
          target.pinHash ||
          flaggedTarget.hasPin ||
          target.parentAccessPassword ||
          flaggedTarget.hasParentPin
      );
      return {
        resolvedPhone,
        resolvedRegNo,
        childNames,
        isEasyLoginReady,
        hasPinConfigured,
      };
    },
    [users]
  );

  const handleOpenPinResetModal = (target: User) => {
    setPinResetTarget(target);
    setPinResetValue(generateDefaultParentFourDigitPin(target.whatsappPhone || target.phone));
    setPinResetSavedInfo(null);
    setCopiedPinDetails(false);
  };

  const handleSaveParentPinReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinResetTarget) return;

    const cleanPin = pinResetValue.trim();
    const pinCheck = validatePasswordStrength(cleanPin, 'pin');
    if (!pinCheck.valid) {
      toast.error(pinCheck.reason || 'PIN must be 4 strong numeric digits.');
      return;
    }

    setIsSavingPinReset(true);
    try {
      await updateUser(pinResetTarget.id, { pin: cleanPin });

      if (pinResetTarget.role === 'student') {
        const linkedParents = users.filter(
          (u) =>
            u.role === 'parent' &&
            !u.isArchived &&
            Array.isArray(u.studentIds) &&
            u.studentIds.includes(pinResetTarget.id)
        );
        await Promise.all(
          linkedParents.map((parent) => updateUser(parent.id, { pin: cleanPin }))
        );
      }

      const summary = getFamilyLoginSummary(pinResetTarget);
      await recordActivityLog({
        action: `Set 4-digit Parent Portal PIN for ${pinResetTarget.name} (${summary.resolvedRegNo || pinResetTarget.schoolId})`,
        user: authUser?.name || 'Administrator',
        role: authUser?.role || 'admin',
        type: 'user_management',
        metadata: {
          targetUserId: pinResetTarget.id,
          targetRole: pinResetTarget.role,
          regNo: summary.resolvedRegNo || null,
        },
      });

      setPinResetSavedInfo({
        user: pinResetTarget,
        pin: cleanPin,
        phone: summary.resolvedPhone,
        regNo: summary.resolvedRegNo,
        childNames: summary.childNames,
      });
      toast.success(`4-Digit PIN saved for ${pinResetTarget.name}`);
      fetchUsers();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save 4-digit PIN.';
      toast.error(message);
    } finally {
      setIsSavingPinReset(false);
    }
  };

  const pinResetShareMessage = useMemo(() => {
    if (!pinResetSavedInfo) return '';
    const schoolName = (activeTenant?.schoolName || 'BLS School').trim();
    const { user, pin, phone, regNo, childNames } = pinResetSavedInfo;
    return [
      `*${schoolName} — Parent Portal Login Details*`,
      `Hello ${user.name}${childNames.length > 0 && user.role === 'parent' ? ` (Children: ${childNames.join(', ')})` : ''},`,
      '',
      '*Option 1: Easy Login (No Password Needed)*',
      `• Registered Mobile: ${phone || 'Update phone at office'}`,
      `• Child Reg No: ${regNo || user.schoolId || 'Ask school office'}`,
      '',
      '*Option 2: 4-Digit PIN Login*',
      `• Login ID / Phone: ${regNo || phone || user.schoolId}`,
      `• 4-Digit Secret PIN: *${pin}*`,
      '',
      `Open ${schoolName} App -> Parent Portal to sign in.`,
    ].join('\n');
  }, [pinResetSavedInfo, activeTenant?.schoolName]);

  const handleCopyPinDetails = async () => {
    if (!pinResetShareMessage) return;
    try {
      await navigator.clipboard.writeText(pinResetShareMessage);
      setCopiedPinDetails(true);
      toast.success('Parent login details copied!');
      setTimeout(() => setCopiedPinDetails(false), 2000);
    } catch {
      toast.error('Unable to copy login details.');
    }
  };

  const handleWhatsAppSharePinDetails = () => {
    if (!pinResetShareMessage || !pinResetSavedInfo) return;
    void openWhatsApp({
      phone: pinResetSavedInfo.phone,
      message: pinResetShareMessage,
      recipientName: pinResetSavedInfo.user.name,
    });
  };

  const handleOpenSlip = async (targetUser: User, pass?: string) => {
    // Access Pass & Login Slip is QR-free and never requires server provisioning token signing to display.
    setSlipUser(targetUser);
    setSlipToken('');
    setSlipPassword(
      pass ||
        targetUser.parentAccessPassword ||
        targetUser.pin ||
        ''
    );
    setSlipModalOpen(true);
  };

  const fetchUsers = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    setFetchError(null);
    try {
      const [u, c] = await Promise.all([getAllUsers(), getAllClasses()]);
      setUsers(u);
      setClasses(c);
      // Default expand only first 2 classes initially (avoid rendering 14+ open accordions on mount)
      setExpandedClasses((prev) => {
        if (hasInitializedExpansionRef.current && Object.keys(prev).length > 0) return prev;
        const expandMap: Record<string, boolean> = {};
        c.forEach((cls, idx) => {
          expandMap[cls.id] = idx < 2;
        });
        expandMap['unassigned'] = false;
        return expandMap;
      });
      hasInitializedExpansionRef.current = true;
      const resolvedTenantId = activeTenant?.id ?? authUser?.tenantId;
      const approvals = listApprovalRequests(resolvedTenantId);
      setPendingApprovalCount(approvals.filter((a) => a.status === 'pending').length);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to load directory records. Please try again.';
      setFetchError(msg);
      toast.error('Failed to load user records');
    } finally {
      setIsLoading(false);
    }
  }, [activeTenant?.id, authUser?.tenantId]);

  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || authUser?.tenantId),
    [activeTenant?.id, authUser?.tenantId]
  );
  const approvalBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshApprovalBadge = useCallback(() => {
    if (approvalBadgeTimerRef.current) {
      clearTimeout(approvalBadgeTimerRef.current);
    }
    approvalBadgeTimerRef.current = setTimeout(() => {
      approvalBadgeTimerRef.current = null;
      const approvals = listApprovalRequests(activeTenant?.id ?? authUser?.tenantId);
      setPendingApprovalCount(approvals.filter((a) => a.status === 'pending').length);
    }, 150);
  }, [activeTenant?.id, authUser?.tenantId]);

  useEffect(() => {
    return () => {
      if (approvalBadgeTimerRef.current) {
        clearTimeout(approvalBadgeTimerRef.current);
      }
    };
  }, []);

  const handleUserDelta = useCallback(
    (delta: ResourceDeltaPayload<User>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setUsers((prev) => applyDeltaToList(prev, delta));
      if (delta.mutationType === 'DELETE') {
        setProfileDrawerUser((prev) => (prev?.id === delta.id ? null : prev));
      } else if (delta.item) {
        const incoming = delta.item;
        setProfileDrawerUser((prev) => (prev?.id === delta.id ? { ...prev, ...incoming } : prev));
      }
    },
    [targetTenantId]
  );

  const handleClassDelta = useCallback(
    (delta: ResourceDeltaPayload<Class>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setClasses((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  useEffect(() => {
    void fetchUsers(false);
  }, [fetchUsers]);

  const handleCollectionSyncRefresh = useCallback(
    (payload?: { tenantId?: string }) => {
      if (payload?.tenantId && !assertTenantIsolation(payload.tenantId, targetTenantId)) return;
      void fetchUsers(true);
    },
    [fetchUsers, targetTenantId]
  );

  useResourceDelta<User>('users', handleUserDelta);
  useResourceDelta<Class>('classes', handleClassDelta);
  useCollectionSync('users', handleCollectionSyncRefresh);
  useCollectionSync('classes', handleCollectionSyncRefresh);
  useEventListener(EVENTS.ACTIVITY_LOG_CHANGE, refreshApprovalBadge);

  useEffect(() => {
    const handleTenantReset = () => {
      void fetchUsers(true);
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => {
      window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
    };
  }, [fetchUsers]);

  const toggleSelectGroup = (ids: string[], shouldSelect: boolean) => {
    setSelectedUserIds((prev) => {
      const nextSet = new Set(prev);
      for (const id of ids) {
        if (shouldSelect) nextSet.add(id);
        else nextSet.delete(id);
      }
      return Array.from(nextSet);
    });
  };

  const handleConfirmBulkAssignClass = async () => {
    if (!bulkTargetClassId) {
      toast.error('Please select a target class.');
      return;
    }
    const targetStudents = users.filter(
      (u) => selectedUserIds.includes(u.id) && u.role === 'student' && !u.isArchived
    );
    if (targetStudents.length === 0) {
      toast.info('No active students found in the current selection.');
      setIsBulkAssignClassOpen(false);
      return;
    }
    setIsAssigningClass(true);
    try {
      let updated = 0;
      for (const stu of targetStudents) {
        await updateUserWithRelations(stu.id, {
          name: stu.name,
          classId: bulkTargetClassId,
        });
        updated += 1;
      }
      await recordActivityLog({
        action: `Bulk assigned ${updated} student(s) to class`,
        user: authUser?.name || 'Administrator',
        role: authUser?.role || 'admin',
        type: 'user_management',
      });
      toast.success(`Assigned ${updated} student(s) to the selected class.`);
      setIsBulkAssignClassOpen(false);
      setBulkTargetClassId('');
      setSelectedUserIds([]);
      fetchUsers();
    } catch {
      toast.error('Failed to assign class to selected students.');
    } finally {
      setIsAssigningClass(false);
    }
  };

  const handlePrintIdCardsBatch = async (targetIds?: string[]) => {
    if (!hasModuleEnabled('pro_print', activeTenant)) {
      toast.error('Pro Print & ID Card Studio module is not enabled on your current campus plan.');
      return;
    }
    if (!hasUserPermission(authUser, 'reports.export')) {
      toast.error('You do not have permission to export or print official ID cards.');
      return;
    }

    const chosenIds = targetIds && targetIds.length > 0 ? targetIds : selectedUserIds;
    const isSingleOrSelected = chosenIds.length > 0;
    const targetUsers = (
      isSingleOrSelected
        ? users.filter((u) => chosenIds.includes(u.id))
        : tabFilteredUsers
    ).filter(
      (u) =>
        !u.isArchived &&
        u.status === 'active' &&
        (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
    );
    if (targetUsers.length === 0) {
      toast.info('Select active enrolled users or ensure active users are visible to generate A4 ID Cards.');
      return;
    }
    if (!isSingleOrSelected) {
      toast.info(`Generating A4 ID Cards for ${targetUsers.length} active filtered user(s)...`);
    }

    const tenantId = activeTenant?.id || authUser?.tenantId || DEFAULT_TENANT_ID;
    const isDefaultTenant = tenantId === DEFAULT_TENANT_ID;
    const storedLogo =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(`bls_school_logo_${tenantId}`) ||
          (isDefaultTenant ? localStorage.getItem('bls_school_logo') : null)
        : null;
    const storedName =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(`bls_school_name_${tenantId}`) ||
          (isDefaultTenant ? localStorage.getItem('bls_school_name') : null)
        : null;
    const storedYear =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(`bls_academic_year_${tenantId}`) ||
          (isDefaultTenant ? localStorage.getItem('bls_academic_year') : null)
        : null;

    const schoolName =
      (activeTenant?.schoolName || '').trim() ||
      (storedName || '').trim() ||
      (isDefaultTenant ? DEFAULT_SCHOOL_NAME : 'Official Campus');
    const schoolSubtitle = activeTenant?.address?.trim()
      ? `${activeTenant.address.trim()} • ${DEFAULT_SCHOOL_SUBTITLE}`
      : DEFAULT_SCHOOL_SUBTITLE;
    const schoolLogoUrl =
      (activeTenant?.logoUrl || '').trim() ||
      (storedLogo || '').trim() ||
      (isDefaultTenant ? BUNDLED_DEFAULT_LOGO_PATH : undefined);
    const academicYear =
      (activeTenant?.academicYear || '').trim() ||
      (storedYear || '').trim() ||
      '2026-2027';

    const res = await downloadOrPrintA4IdCards(targetUsers, classes, {
      classes,
      schoolName,
      schoolSubtitle,
      schoolLogoUrl,
      academicYear,
      printedByName: authUser?.name,
      printedByRole: authUser?.role,
    });
    if (res.mode === 'python_pdf') {
      toast.success(`Downloaded Python A4 ID Cards PDF (${res.count} cards).`);
    } else if (res.mode === 'client_pdf') {
      toast.success(`Downloaded A4 ID Cards PDF (${res.count} cards).`);
    } else if (res.mode === 'print_preview') {
      toast.success(`Opened A4 ID Cards Print Preview (${res.count} cards).`);
    } else if (res.mode === 'popup_blocked') {
      toast.error('Unable to start printing on this device. Please use Download A4 PDF for ID cards.');
    }
  };

  const handleBulkActivateOrDeactivate = async (userIds: string[], nextStatus: 'active' | 'inactive') => {
    let updatedCount = 0;
    for (const id of userIds) {
      const target = users.find((u) => u.id === id);
      if (!target || isProtectedRootAccount(target)) continue;
      try {
        await updateUser(id, { status: nextStatus });
        updatedCount += 1;
      } catch {
        // skip individual failures safely
      }
    }
    if (updatedCount > 0) {
      await recordActivityLog({
        action: `Bulk status update (${nextStatus}) applied to ${updatedCount} user(s)`,
        user: authUser?.name || 'Administrator',
        role: authUser?.role || 'admin',
        type: 'user_management',
      });
      toast.success(`${updatedCount} user(s) marked ${nextStatus}.`);
      setSelectedUserIds([]);
      fetchUsers();
    } else {
      toast.info('No eligible users updated (Root Admin & SuperAdmin are protected).');
    }
  };

  const handleBulkArchive = async (userIds: string[]) => {
    let archivedCount = 0;
    for (const id of userIds) {
      const target = users.find((u) => u.id === id);
      if (!target || isProtectedRootAccount(target) || target.isArchived) continue;
      try {
        await archiveUserRecord(id, {
          archivedBy: authUser?.name || 'Administrator',
          archivedByRole: authUser?.role || 'admin',
          reason: 'Bulk archived via User Directory',
        });
        archivedCount += 1;
      } catch {
        // skip errors safely
      }
    }
    if (archivedCount > 0) {
      toast.success(`Archived ${archivedCount} user(s) safely (historical records preserved).`);
      setSelectedUserIds([]);
      fetchUsers();
    } else {
      toast.info('No eligible users archived.');
    }
  };

  const exportUsersToCsv = (
    chosen: User[],
    filenamePrefix: string,
    opts?: { mode?: 'student' | 'directory'; targetClass?: Class | null }
  ) => {
    if (chosen.length === 0) {
      toast.info('No matching user records to export.');
      return;
    }
    const filename = buildRosterCsvFilename(filenamePrefix, opts?.targetClass);
    const ok = downloadRosterCsv(chosen, filename, {
      classes,
      allUsers: users,
      mode: opts?.mode,
    });
    if (ok) {
      const label = opts?.targetClass
        ? `${opts.targetClass.name}${opts.targetClass.section ? ` (${opts.targetClass.section})` : ''} roster`
        : 'record(s)';
      toast.success(`Exported ${chosen.length} ${label} to CSV.`);
    }
  };

  const handleBulkExportCsv = (userIds: string[]) => {
    const chosen = users.filter((u) => userIds.includes(u.id));
    const allStudents = chosen.length > 0 && chosen.every((u) => u.role === 'student');
    exportUsersToCsv(chosen, allStudents ? 'bls_selected_students' : 'bls_selected_users', {
      mode: allStudents ? 'student' : 'directory',
    });
  };

  const handleSoftArchiveSingle = async (targetUser: User) => {
    try {
      await archiveUserRecord(targetUser.id, {
        archivedBy: authUser?.name || 'Administrator',
        archivedByRole: authUser?.role || 'admin',
        reason: 'Archived from User Directory',
      });
      toast.success(`"${targetUser.name}" moved to Archived Trash (ledgers preserved).`);
      fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to archive user');
    }
  };

  const handleRestoreArchivedSingle = async (targetUser: User) => {
    try {
      await restoreArchivedUser(
        targetUser.id,
        authUser?.name || 'Administrator',
        authUser?.role || 'admin'
      );
      toast.success(`Restored "${targetUser.name}" to Active directory.`);
      fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to restore user');
    }
  };

  const toggleClassExpand = (classId: string) => {
    setExpandedClasses((prev) => ({
      ...prev,
      [classId]: !prev[classId],
    }));
  };

  const handleOpenAdmissionWizard = (defaultClassId = '') => {
    const quota = checkTenantQuota('students');
    if (!quota.allowed) {
      toast.error(
        `Student enrollment quota reached (${quota.current}/${quota.max}) on your current SaaS plan. Upgrade plan or contact SuperAdmin.`
      );
      return;
    }
    setAdmissionDefaultClassId(defaultClassId);
    setIsAdmissionWizardOpen(true);
  };

  const handleOpenModal = (user?: User, defaultRole: UserRole = 'teacher', defaultClassId: string = '') => {
    setParentChildSearch('');
    if (!user && (defaultRole === 'student' || defaultRole === 'teacher')) {
      const kind = defaultRole === 'student' ? 'students' : 'teachers';
      const quota = checkTenantQuota(kind);
      if (!quota.allowed) {
        toast.error(
          `${defaultRole === 'student' ? 'Student' : 'Teacher'} quota reached (${quota.current}/${quota.max}) on your current SaaS plan.`
        );
        return;
      }
    }
    setIsProcessingPhoto(false);
    if (profilePicInputRef.current) {
      profilePicInputRef.current.value = '';
    }
    if (user) {
      setEditingUser(user);
      setFormData({
        ...user,
        phone: formatPkPhone(user.phone),
        whatsappPhone: formatPkPhone(user.whatsappPhone || user.phone),
        regNo: user.regNo || '',
        pin: '',
        parentAccessPassword: '',
        studentIds: Array.isArray(user.studentIds) ? user.studentIds : [],
        status: user.status || 'active',
        password: '',
        profilePic: user.profilePic || '',
      });
    } else {
      setEditingUser(null);
      const defaultClassObj = defaultClassId
        ? classes.find((c) => c.id === defaultClassId)
        : undefined;
      const isFamilyRole = defaultRole === 'student' || defaultRole === 'parent';
      setFormData({
        name: '',
        role: defaultRole,
        email: '',
        phone: '',
        whatsappPhone: '',
        address: '',
        classId: defaultClassId,
        regNo: defaultRole === 'student' ? generateNextRegNo(users, defaultClassObj?.name) : '',
        pin: isFamilyRole ? generateDefaultParentFourDigitPin() : '',
        parentAccessPassword: isFamilyRole ? generateParentAccessPassword() : '',
        monthlyFee: defaultRole === 'student' ? defaultClassObj?.defaultMonthlyFee : undefined,
        studentIds: [],
        subjects: [],
        status: 'active',
        password: '',
        profilePic: '',
      });
    }
    setIsModalOpen(true);
  };

  const handleProfilePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mime = (file.type || '').toLowerCase();
    if (!mime.startsWith('image/') || !ACCEPTED_PROFILE_PHOTO_MIME.has(mime)) {
      toast.error('Please select a valid raster image file (JPG, PNG, WEBP, or GIF).');
      return;
    }
    if (file.size > MAX_PROFILE_PHOTO_BYTES) {
      toast.error('Image is too large. Please choose a photo up to 5 MB.');
      return;
    }

    setIsProcessingPhoto(true);
    try {
      const compressed = await compressImageFileToDataUrl(file, 400, 0.82);
      const safeDataUrl = sanitizeUrl(compressed);
      if (!safeDataUrl) {
        toast.error('Unable to process the selected image. Try a JPG or PNG photo.');
        return;
      }
      setFormData((prev) => ({
        ...prev,
        profilePic: safeDataUrl,
        ...(prev.role === 'student' || editingUser?.role === 'student'
          ? {
              documents: {
                schoolCertAttached: false,
                formBAttached: false,
                fatherCnicAttached: false,
                ...(prev.documents || {}),
                picsAttached: true,
              },
            }
          : {}),
      }));
    } catch {
      toast.error('Failed to read the selected photo. Please try again.');
    } finally {
      setIsProcessingPhoto(false);
    }
  };

  const handleRemoveProfilePhoto = () => {
    setFormData((prev) => ({ ...prev, profilePic: '' }));
    if (profilePicInputRef.current) {
      profilePicInputRef.current.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setIsSubmitting(true);
      const normalizedPhone = formatPkPhone(formData.phone);
      const resolvedWhatsapp = formatPkPhone(formData.whatsappPhone) || normalizedPhone;
      const enteredPin = formData.pin?.trim() || '';
      const enteredPassword = formData.password?.trim() || '';
      const enteredParentPass = formData.parentAccessPassword?.trim() || '';
      if (enteredPin) {
        const pinCheck = validatePasswordStrength(enteredPin, 'pin');
        if (!pinCheck.valid) {
          toast.error(pinCheck.reason || 'PIN must be 4 strong numeric digits.');
          setIsSubmitting(false);
          return;
        }
      }
      if (enteredPassword) {
        const passCheck = validatePasswordStrength(enteredPassword, 'password');
        if (!passCheck.valid) {
          toast.error(passCheck.reason || `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
          setIsSubmitting(false);
          return;
        }
      }
      if (editingUser) {
        const isFamilyEdit = editingUser.role === 'student' || editingUser.role === 'parent';
        const resolvedEditPhoto = formData.profilePic
          ? (
              await uploadProfilePhotoDataUrl(formData.profilePic, {
                tenantId: editingUser.tenantId || targetTenantId,
                role: editingUser.role,
                entityKey: editingUser.regNo || editingUser.schoolId || editingUser.id,
              })
            ).url
          : formData.profilePic !== undefined
            ? formData.profilePic
            : undefined;
        await updateUserWithRelations(editingUser.id, {
          name: formData.name?.trim() || '',
          subjects: formData.subjects,
          newClassId: formData.classId,
          oldClassId: editingUser.classId,
          studentIds: editingUser.role === 'parent' ? formData.studentIds || [] : formData.studentIds,
          email: formData.email?.trim(),
          phone: normalizedPhone,
          whatsappPhone: resolvedWhatsapp,
          status: formData.status,
          regNo: editingUser.role === 'student' ? formData.regNo?.trim() : undefined,
          pin: isFamilyEdit && enteredPin ? enteredPin : undefined,
          parentAccessPassword:
            isFamilyEdit && enteredParentPass ? enteredParentPass : undefined,
          password: enteredPassword || undefined,
          address: formData.address,
          fatherName: formData.fatherName,
          fatherCnic: formData.fatherCnic,
          bFormNumber: formData.bFormNumber,
          discountType: formData.discountType,
          monthlyFee: formData.monthlyFee,
          documents: formData.documents,
          designation: formData.designation,
          cnic: formData.cnic,
          qualification: formData.qualification,
          monthlySalary: formData.monthlySalary,
          profilePic: resolvedEditPhoto,
        });

        if (editingUser.role === 'student' && enteredPin) {
          const linkedParents = users.filter(
            (u) =>
              u.role === 'parent' &&
              !u.isArchived &&
              Array.isArray(u.studentIds) &&
              u.studentIds.includes(editingUser.id)
          );
          await Promise.all(
            linkedParents.map((parent) => updateUser(parent.id, { pin: enteredPin }))
          );
        }

        toast.success('User updated successfully');
        setIsModalOpen(false);
        fetchUsers();
      } else {
        const targetRole = formData.role || 'student';
        if (targetRole === 'student' || targetRole === 'teacher') {
          const kind = targetRole === 'student' ? 'students' : 'teachers';
          const quota = checkTenantQuota(kind);
          if (!quota.allowed) {
            toast.error(
              `${targetRole === 'student' ? 'Student' : 'Teacher'} quota reached (${quota.current}/${quota.max}) on your current SaaS plan.`
            );
            setIsSubmitting(false);
            return;
          }
        }
        const isFamilyRole = targetRole === 'student' || targetRole === 'parent';
        const resolvedFamilyPin = isFamilyRole
          ? enteredPin || generateDefaultParentFourDigitPin(normalizedPhone)
          : undefined;
        const resolvedParentPass = isFamilyRole
          ? enteredParentPass || generateParentAccessPassword()
          : undefined;
        const usedDefaultPassword = !enteredPassword && targetRole !== 'parent';
        const customPass =
          enteredPassword ||
          (targetRole === 'parent'
            ? resolvedParentPass || generateParentAccessPassword()
            : 'welcome123');
        const selectedClsName = formData.classId
          ? classes.find((c) => c.id === formData.classId)?.name
          : undefined;
        const resolvedRegNo =
          targetRole === 'student'
            ? formData.regNo?.trim() || generateNextRegNo(users, selectedClsName)
            : undefined;

        if (targetRole === 'student') {
          const dupMatches = findDuplicateStudentMatches(
            {
              name: formData.name,
              fatherName: formData.fatherName,
              classId: formData.classId,
              phone: normalizedPhone,
              whatsappPhone: resolvedWhatsapp,
              bFormNumber: formData.bFormNumber,
              regNo: resolvedRegNo,
              tenantId: activeTenant?.id || authUser?.tenantId,
            },
            users
          );
          if (dupMatches.length > 0) {
            toast.error(formatDuplicateAdmissionError(dupMatches[0]));
            setIsSubmitting(false);
            return;
          }
        }

        const resolvedCreatePhoto = formData.profilePic
          ? (
              await uploadProfilePhotoDataUrl(formData.profilePic, {
                tenantId: targetTenantId,
                role: formData.role || 'student',
                entityKey: resolvedRegNo || formData.name?.trim() || 'member',
              })
            ).url
          : '';

        const saved = await createUserWithRelations({
          name: formData.name?.trim() || '',
          role: formData.role || 'student',
          password: customPass,
          classId: formData.classId,
          studentIds: formData.studentIds,
          subjects: formData.subjects,
          email: formData.email?.trim(),
          phone: normalizedPhone,
          whatsappPhone: resolvedWhatsapp,
          regNo: resolvedRegNo,
          pin: resolvedFamilyPin,
          parentAccessPassword: resolvedParentPass,
          address: formData.address,
          fatherName: formData.fatherName,
          fatherCnic: formData.fatherCnic,
          bFormNumber: formData.bFormNumber,
          discountType: formData.discountType,
          monthlyFee: formData.monthlyFee,
          documents: formData.documents,
          designation: formData.designation,
          cnic: formData.cnic,
          qualification: formData.qualification,
          monthlySalary: formData.monthlySalary,
          profilePic: resolvedCreatePhoto,
          mustChangePassword: usedDefaultPassword,
        });

        setIsModalOpen(false);
        fetchUsers();
        toast.success(`User ${saved.name} created! Generating access pass...`);

        // Automatically launch the Digital Welcome Pass with signed QR & Token!
        const slipPass =
          formData.role === 'parent'
            ? enteredPassword || resolvedParentPass || resolvedFamilyPin || customPass
            : customPass;
        await handleOpenSlip(saved, slipPass);
      }
    } catch (error) {
      const err = error as Error;
      toast.error(`Failed to save user: ${err?.message || 'Error occurred.'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const requestDelete = (targetUser: User) => {
    if (targetUser.role === 'admin' || targetUser.schoolId === 'ADM001' || targetUser.id === 'user-root-admin') {
      toast.error('Immutable Account Protection', {
        description: 'The Institutional Root Admin (ADM001) cannot be deleted under any circumstances.',
      });
      return;
    }
    setDeleteTarget(targetUser);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await deleteUserWithRelations(deleteTarget.id);
      toast.success(`User "${deleteTarget.name}" deleted successfully`);
      setDeleteTarget(null);
      fetchUsers();
    } catch {
      toast.error('Failed to delete user');
    } finally {
      setIsDeleting(false);
    }
  };

  const toggleSelectUser = (userId: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handleToggleStatus = async (user: User) => {
    try {
      const newStatus = user.status === 'active' ? 'inactive' : 'active';
      const { updateUser } = await import('@/lib/api');
      await updateUser(user.id, { status: newStatus });
      toast.success(`User marked as ${newStatus}`);
      fetchUsers();
    } catch (error) {
      toast.error('Failed to update user status');
    }
  };

  const renderRowMoreMenu = (target: User) => {
    const isRootMaster = isProtectedRootAccount(target);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`More actions for ${target.name}`}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {!target.isArchived && (
            <>
              <DropdownMenuItem onClick={() => void handlePrintIdCardsBatch([target.id])} className="gap-2 cursor-pointer">
                <IdCard className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                <span>Print A4 ID Card</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void handleOpenSlip(target)} className="gap-2 cursor-pointer">
                <QrCode className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Welcome Slip / QR</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setUserToShareCredentials(target);
                  setIsQuickPinModalOpen(true);
                }}
                className="gap-2 cursor-pointer"
              >
                <Share2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>WhatsApp Share / Pass</span>
              </DropdownMenuItem>
            </>
          )}
          {target.role === 'student' && (
            <DropdownMenuItem onClick={() => void handleOpenSlc(target)} className="gap-2 cursor-pointer">
              <Award className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>SLC Certificate</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setSecurityModalUser(target)} className="gap-2 cursor-pointer">
            <Shield className="h-4 w-4 text-purple-600 dark:text-purple-400" />
            <span>Security &amp; RBAC</span>
          </DropdownMenuItem>
          {(target.role === 'student' || target.role === 'parent') && !target.isArchived && (
            <DropdownMenuItem
              onClick={() => handleOpenPinResetModal(target)}
              className="gap-2 cursor-pointer"
            >
              <KeyRound className="h-4 w-4 text-teal-600 dark:text-teal-400" />
              <span>Set / Reset Parent PIN</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {isRootMaster ? (
            <DropdownMenuItem disabled className="gap-2 text-purple-600 dark:text-purple-400">
              <span>🔒 Root Master (Protected)</span>
            </DropdownMenuItem>
          ) : target.isArchived ? (
            <DropdownMenuItem
              onClick={() => void handleRestoreArchivedSingle(target)}
              className="gap-2 cursor-pointer text-emerald-600 dark:text-emerald-400"
            >
              <ArchiveRestore className="h-4 w-4" />
              <span>Restore User</span>
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem
                onClick={() => void handleSoftArchiveSingle(target)}
                className="gap-2 cursor-pointer text-amber-600 dark:text-amber-400"
              >
                <Archive className="h-4 w-4" />
                <span>Archive</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => requestDelete(target)}
                className="gap-2 cursor-pointer text-rose-600 dark:text-rose-400"
              >
                <Trash2 className="h-4 w-4" />
                <span>Delete</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const renderUserStatusBadge = (target: User) => {
    if (target.isArchived) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 whitespace-nowrap">
          <Archive className="h-3.5 w-3.5 shrink-0" />
          <span>Archived</span>
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleToggleStatus(target);
        }}
        className={cn(
          'inline-flex items-center gap-1.5 px-3 min-h-[44px] py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap',
          target.status === 'active'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
            : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50'
        )}
      >
        {target.status === 'active' ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        ) : (
          <XCircle className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
        )}
        <span>{target.status === 'active' ? 'Active' : 'Inactive'}</span>
      </button>
    );
  };

  const renderUserContactBlock = (target: User) => {
    const callPhone = formatPkPhone(target.phone);
    const waPhone = formatPkPhone(target.whatsappPhone || target.phone);
    const showSeparateWa = Boolean(waPhone && waPhone !== callPhone);
    const isFamily = target.role === 'student' || target.role === 'parent';
    const family = isFamily ? getFamilyLoginSummary(target) : null;

    return (
      <div className="space-y-1 min-w-0">
        {target.email ? (
          <div
            title={target.email}
            className="text-xs text-slate-700 dark:text-slate-200 font-medium truncate max-w-[200px]"
          >
            {target.email}
          </div>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400">—</div>
        )}
        <div className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-1.5">
          {callPhone ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono">
              <Phone className="h-2.5 w-2.5 text-slate-500 dark:text-slate-400 shrink-0" />
              <span>{callPhone}</span>
            </span>
          ) : (
            <span className="text-slate-500 dark:text-slate-400">No phone</span>
          )}
          {showSeparateWa && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-mono">
              <MessageCircle className="h-2.5 w-2.5 shrink-0" />
              <span>{waPhone}</span>
            </span>
          )}
        </div>
      {/* Contact & Login Badge */}
      {family && (family.isEasyLoginReady || family.hasPinConfigured) && (
          <div className="flex flex-wrap items-center gap-1">
            {family.isEasyLoginReady ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/70 text-[10px] font-semibold">
                <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
                <span>Easy Login</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/70 text-[10px] font-semibold">
                <KeyRound className="h-2.5 w-2.5 shrink-0" />
                <span>PIN Set</span>
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderDesktopRowActions = (target: User) => (
    <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-end gap-1">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setProfileDrawerUser(target)}
        className="h-11 min-h-[44px] px-2.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
        title="View profile"
      >
        <Eye className="h-4 w-4 shrink-0" />
        <span className="hidden xl:inline">View</span>
      </Button>
      {target.isArchived ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void handleRestoreArchivedSingle(target)}
          className="h-11 min-h-[44px] px-2.5 rounded-lg text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
          title="Restore"
        >
          <ArchiveRestore className="h-4 w-4 shrink-0" />
          <span className="hidden xl:inline">Restore</span>
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => handleOpenModal(target)}
          className="h-11 min-h-[44px] px-2.5 rounded-lg text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-semibold flex items-center gap-1.5"
          title={`Edit ${target.name}`}
        >
          <Edit2 className="h-4 w-4 shrink-0" />
          <span className="hidden xl:inline">Edit</span>
        </Button>
      )}
      {renderRowMoreMenu(target)}
    </div>
  );

  const renderMobileCardBase = (row: User, variant: 'student' | 'universal') => {
    const isSelected = selectedUserIds.includes(row.id);
    const callPhone = formatPkPhone(row.phone);
    const waPhone = formatPkPhone(row.whatsappPhone || row.phone);
    const waDigits = normalizeWaDigits(waPhone);
    const cls = row.classId ? classes.find((c) => c.id === row.classId) : null;
    const isFamily = row.role === 'student' || row.role === 'parent';
    const family = isFamily ? getFamilyLoginSummary(row) : null;

    return (
      <div className="space-y-3 min-w-0">
        {/* Card Header: 44x44 Select + Avatar + Identity + Status Pill */}
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <label
              onClick={(e) => e.stopPropagation()}
              className="h-11 w-11 min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center rounded-xl cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => toggleSelectUser(row.id)}
                aria-label={`Select ${row.name}`}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
              />
            </label>
            <MemberAvatar
              user={row}
              className={cn(
                'h-10 w-10 rounded-xl flex items-center justify-center font-bold text-sm border shrink-0',
                variant === 'student'
                  ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                  : 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="font-bold text-slate-900 dark:text-white text-sm truncate">
                {row.name}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-600 dark:text-slate-300 mt-0.5">
                {row.regNo && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                    {row.regNo}
                  </span>
                )}
                <span>{row.schoolId}</span>
                {variant === 'universal' && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-sans font-semibold">
                    {formatRoleLabel(row.role)}
                  </span>
                )}
                {cls && (
                  <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-sans font-semibold">
                    {cls.name} ({cls.section})
                  </span>
                )}
              </div>
            </div>
          </div>
          <div onClick={(e) => e.stopPropagation()} className="shrink-0">
            {renderUserStatusBadge(row)}
          </div>
        </div>

        {/* Middle Info Block: Contact & Credential Strip */}
        <div className="rounded-xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 p-2.5 space-y-1.5 min-w-0">
          {row.email && (
            <div className="text-xs text-slate-700 dark:text-slate-200 font-medium truncate" title={row.email}>
              {row.email}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {callPhone ? (
              <a
                href={`tel:${callPhone}`}
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-mono text-[11px] font-semibold hover:border-indigo-400"
              >
                <Phone className="h-3 w-3 text-slate-500 dark:text-slate-400 shrink-0" />
                <span>{callPhone}</span>
              </a>
            ) : (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">No phone</span>
            )}
            {waDigits && (
              <a
                href={buildWhatsAppUrls({ phone: waDigits }).primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={getWhatsAppActionLabel('Chat on')}
                onClick={(e) =>
                  handleWhatsAppLinkClick(e, {
                    phone: waDigits,
                    recipientName: row.name,
                    stopPropagation: true,
                  })
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-mono text-[11px] font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
              >
                <MessageCircle className="h-3 w-3 shrink-0" />
                <span>WhatsApp</span>
              </a>
            )}
            {family && (family.isEasyLoginReady || family.hasPinConfigured) && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border',
                  family.isEasyLoginReady
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                )}
              >
                {family.isEasyLoginReady ? (
                  <>
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    <span>Easy Login</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="h-3 w-3 shrink-0" />
                    <span>PIN Set</span>
                  </>
                )}
              </span>
            )}
          </div>
          {row.role === 'parent' && family && (
            <div className="text-[11px] text-slate-600 dark:text-slate-300 font-medium line-clamp-1">
              {family.childNames.length > 0
                ? `${family.childNames.length} linked: ${family.childNames.join(', ')}`
                : 'No child linked'}
            </div>
          )}
          {row.role === 'teacher' && row.subjects && row.subjects.length > 0 && (
            <div className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-1">
              {row.subjects.join(', ')}
            </div>
          )}
        </div>

        {/* Footer Action Strip */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-2 pt-1 min-w-0"
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => setProfileDrawerUser(row)}
            className="flex-1 min-h-[44px] h-11 px-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 gap-1.5"
          >
            <Eye className="h-4 w-4 shrink-0" />
            <span>View</span>
          </Button>
          {!row.isArchived && isFamily && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleOpenPinResetModal(row)}
              className="flex-1 min-h-[44px] h-11 px-2.5 rounded-xl text-xs font-semibold border-teal-200 dark:border-teal-800 bg-teal-50/60 dark:bg-teal-950/30 text-teal-700 dark:text-teal-300 gap-1.5"
            >
              <KeyRound className="h-4 w-4 shrink-0" />
              <span>PIN</span>
            </Button>
          )}
          {row.isArchived ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleRestoreArchivedSingle(row)}
              className="flex-1 min-h-[44px] h-11 px-2.5 rounded-xl text-xs font-bold border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 gap-1.5"
            >
              <ArchiveRestore className="h-4 w-4 shrink-0" />
              <span>Restore</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => handleOpenModal(row)}
              className="flex-1 min-h-[44px] h-11 px-2.5 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 gap-1.5"
            >
              <Edit2 className="h-4 w-4 shrink-0" />
              <span>Edit</span>
            </Button>
          )}
          {renderRowMoreMenu(row)}
        </div>
      </div>
    );
  };

  const renderMobileStudentCard = (student: User) => renderMobileCardBase(student, 'student');
  const renderMobileUserCard = (user: User) => renderMobileCardBase(user, 'universal');

  // Student specific Columns
  const studentColumns: Column<User>[] = [
    {
      header: 'Select',
      className: 'w-10 text-center',
      cell: (student) => (
        <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={selectedUserIds.includes(student.id)}
            onChange={() => toggleSelectUser(student.id)}
            aria-label={`Select ${student.name}`}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
          />
        </div>
      ),
    },
    {
      header: 'Student',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[165px]',
      cell: (student) => (
        <div className="flex items-center gap-2.5">
          <MemberAvatar
            user={student}
            className="h-9 w-9 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 flex items-center justify-center font-bold text-xs border border-blue-100 dark:border-blue-800 shrink-0"
          />
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{student.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 font-mono mt-0.5">
              {student.regNo && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                  {student.regNo}
                </span>
              )}
              <span>{student.schoolId}</span>
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Contact',
      accessorKey: 'email',
      className: 'min-w-[155px]',
      cell: (student) => renderUserContactBlock(student),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      className: 'md:whitespace-nowrap',
      cell: (student) => renderUserStatusBadge(student),
    },
    {
      header: 'Actions',
      className: 'text-right md:whitespace-nowrap',
      cell: (student) => renderDesktopRowActions(student),
    },
  ];

  // Universal Columns for All / Staff Tabs
  const universalColumns: Column<User>[] = [
    {
      header: 'Select',
      className: 'w-10 text-center',
      cell: (user) => (
        <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={selectedUserIds.includes(user.id)}
            onChange={() => toggleSelectUser(user.id)}
            aria-label={`Select ${user.name}`}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
          />
        </div>
      ),
    },
    {
      header: 'Member',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[165px]',
      cell: (user) => (
        <div className="flex items-center gap-2.5">
          <MemberAvatar
            user={user}
            className="h-9 w-9 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800 shrink-0"
          />
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{user.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 font-mono mt-0.5">
              {user.role === 'student' && user.regNo && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                  {user.regNo}
                </span>
              )}
              <span>{user.schoolId}</span>
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Role',
      accessorKey: 'role',
      sortable: true,
      className: 'min-w-[125px]',
      cell: (user) => {
        const cls = user.classId ? classes.find((c) => c.id === user.classId) : null;
        const parentSummary = user.role === 'parent' ? getFamilyLoginSummary(user) : null;
        return (
          <div className="space-y-1 flex flex-col items-end md:items-start">
            <span
              className={cn(
                'px-2 py-0.5 text-[10px] font-semibold rounded-md border capitalize inline-block',
                user.role === 'admin' && 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/20 dark:text-purple-300 dark:border-purple-800',
                user.role === 'principal' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-800',
                user.role === 'vice_principal' && 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-900/20 dark:text-teal-300 dark:border-teal-800',
                user.role === 'teacher' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300 dark:border-emerald-800',
                user.role === 'student' && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/20 dark:text-blue-300 dark:border-blue-800',
                user.role === 'accountant' && 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-900/20 dark:text-teal-300 dark:border-teal-800',
                user.role === 'parent' && 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
              )}
            >
              {formatRoleLabel(user.role)}
            </span>
            {cls && (
              <p className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                {cls.name} ({cls.section})
              </p>
            )}
            {user.role === 'teacher' && user.subjects && user.subjects.length > 0 && (
              <p
                title={user.subjects.join(', ')}
                className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-1 max-w-[180px]"
              >
                {user.subjects.join(', ')}
              </p>
            )}
            {parentSummary && (
              <p
                title={parentSummary.childNames.join(', ')}
                className={cn(
                  'text-[11px] font-medium line-clamp-1 max-w-[180px]',
                  parentSummary.childNames.length > 0
                    ? 'text-slate-600 dark:text-slate-300'
                    : 'text-amber-700 dark:text-amber-400'
                )}
              >
                {parentSummary.childNames.length > 0
                  ? `${parentSummary.childNames.length} linked: ${parentSummary.childNames.join(', ')}`
                  : 'No child linked'}
              </p>
            )}
          </div>
        );
      },
    },
    {
      header: 'Contact',
      accessorKey: 'email',
      className: 'min-w-[155px]',
      cell: (user) => renderUserContactBlock(user),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      className: 'md:whitespace-nowrap',
      cell: (user) => renderUserStatusBadge(user),
    },
    {
      header: 'Actions',
      className: 'text-right md:whitespace-nowrap',
      cell: (user) => renderDesktopRowActions(user),
    },
  ];

  const students = useMemo(() => users.filter((u) => u.role === 'student' && !u.isArchived), [users]);
  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher' && !u.isArchived), [users]);
  const staff = useMemo(
    () => users.filter((u) => ['admin', 'principal', 'vice_principal', 'accountant'].includes(u.role) && !u.isArchived),
    [users]
  );
  const parents = useMemo(() => users.filter((u) => u.role === 'parent' && !u.isArchived), [users]);
  const archivedUsers = useMemo(() => users.filter((u) => Boolean(u.isArchived)), [users]);
  const filteredDirectoryUsers = useMemo(
    () => filterDirectoryUsers(users, directoryFilters, classes),
    [users, directoryFilters, classes]
  );
  const filteredActiveStudents = useMemo(
    () => filteredDirectoryUsers.filter((u) => u.role === 'student' && !u.isArchived),
    [filteredDirectoryUsers]
  );
  const filteredTeachers = useMemo(
    () => filteredDirectoryUsers.filter((u) => u.role === 'teacher' && !u.isArchived),
    [filteredDirectoryUsers]
  );
  const filteredStaff = useMemo(
    () =>
      filteredDirectoryUsers.filter(
        (u) => ['admin', 'principal', 'vice_principal', 'accountant'].includes(u.role) && !u.isArchived
      ),
    [filteredDirectoryUsers]
  );
  const filteredParents = useMemo(
    () => filteredDirectoryUsers.filter((u) => u.role === 'parent' && !u.isArchived),
    [filteredDirectoryUsers]
  );
  const filteredArchivedUsers = useMemo(
    () => filteredDirectoryUsers.filter((u) => Boolean(u.isArchived)),
    [filteredDirectoryUsers]
  );

  const tabScopedUsers = useMemo(() => {
    if (activeTab === 'by_class') return students;
    if (activeTab === 'teachers') return teachers;
    if (activeTab === 'staff') return staff;
    if (activeTab === 'parents') return parents;
    if (activeTab === 'archived') return archivedUsers;
    if (activeTab === 'approvals') return [];
    return users;
  }, [activeTab, students, teachers, staff, parents, archivedUsers, users]);

  const tabFilteredUsers = useMemo(() => {
    if (activeTab === 'by_class') return filteredActiveStudents;
    if (activeTab === 'teachers') return filteredTeachers;
    if (activeTab === 'staff') return filteredStaff;
    if (activeTab === 'parents') return filteredParents;
    if (activeTab === 'archived') return filteredArchivedUsers;
    if (activeTab === 'approvals') return [];
    return filteredDirectoryUsers;
  }, [
    activeTab,
    filteredActiveStudents,
    filteredTeachers,
    filteredStaff,
    filteredParents,
    filteredArchivedUsers,
    filteredDirectoryUsers,
  ]);

  const hasActiveDirectoryFilter = useMemo(
    () =>
      directoryFilters.searchQuery.trim() !== '' ||
      directoryFilters.roleFilter !== 'all' ||
      directoryFilters.statusFilter !== 'all' ||
      directoryFilters.quickFlag !== 'all' ||
      directoryFilters.classFilter !== 'all',
    [directoryFilters]
  );
  const visibleClassesByFilter = useMemo(() => {
    if (directoryFilters.classFilter === 'unassigned') return [];
    const scopedClasses =
      directoryFilters.classFilter === 'all'
        ? classes
        : classes.filter((c) => c.id === directoryFilters.classFilter);
    if (!hasActiveDirectoryFilter) return scopedClasses;
    return scopedClasses.filter((cls) =>
      filteredActiveStudents.some((s) => s.classId === cls.id)
    );
  }, [classes, directoryFilters.classFilter, hasActiveDirectoryFilter, filteredActiveStudents]);
  const visibleUnassignedStudents = useMemo(() => {
    if (directoryFilters.classFilter !== 'all' && directoryFilters.classFilter !== 'unassigned') {
      return [];
    }
    return filteredActiveStudents.filter((s) => !s.classId);
  }, [directoryFilters.classFilter, filteredActiveStudents]);
  const studentQuota = checkTenantQuota('students');
  const teacherQuota = checkTenantQuota('teachers');
  const usageMetrics = getTenantUsageMetrics();

  useEffect(() => {
    if (prevActiveTabRef.current !== activeTab) {
      prevActiveTabRef.current = activeTab;
      tabRefs.current[activeTab]?.scrollIntoView({
        behavior: 'smooth',
        inline: 'nearest',
        block: 'nearest',
      });
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab === 'approvals') {
      setSelectedUserIds((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const allowedIds = new Set(tabScopedUsers.map((u) => u.id));
    setSelectedUserIds((prev) => {
      const next = prev.filter((id) => allowedIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeTab, tabScopedUsers]);

  useEffect(() => {
    if (hasActiveDirectoryFilter && !prevHasActiveFilterRef.current) {
      setExpandedClasses((prev) => {
        const next = { ...prev };
        for (const cls of visibleClassesByFilter) {
          next[cls.id] = true;
        }
        if (visibleUnassignedStudents.length > 0) {
          next['unassigned'] = true;
        }
        return next;
      });
    }
    prevHasActiveFilterRef.current = hasActiveDirectoryFilter;
  }, [hasActiveDirectoryFilter, visibleClassesByFilter, visibleUnassignedStudents.length]);

  const visibleSelectableIds = useMemo(
    () => tabFilteredUsers.map((u) => u.id),
    [tabFilteredUsers]
  );

  const allClassesExpanded = useMemo(() => {
    if (visibleClassesByFilter.length === 0 && visibleUnassignedStudents.length === 0) return false;
    const classesOpen = visibleClassesByFilter.every((c) => Boolean(expandedClasses[c.id]));
    const unassignedOpen =
      visibleUnassignedStudents.length === 0 || Boolean(expandedClasses['unassigned']);
    return classesOpen && unassignedOpen;
  }, [visibleClassesByFilter, visibleUnassignedStudents.length, expandedClasses]);

  const handleToggleExpandAllClasses = () => {
    const nextState = !allClassesExpanded;
    const nextMap: Record<string, boolean> = { ...expandedClasses };
    for (const c of visibleClassesByFilter) {
      nextMap[c.id] = nextState;
    }
    if (visibleUnassignedStudents.length > 0) {
      nextMap['unassigned'] = nextState;
    }
    setExpandedClasses(nextMap);
  };

  const handleExportFilteredCsv = () => {
    const filenameByTab: Record<ViewTab, string> = {
      by_class: 'bls_student_roster_all_classes',
      all: 'bls_filtered_users',
      teachers: 'bls_filtered_teachers',
      staff: 'bls_filtered_staff',
      parents: 'bls_filtered_parents',
      archived: 'bls_filtered_archived',
      approvals: 'bls_approvals',
    };
    const activeSingleClass =
      activeTab === 'by_class' &&
      directoryFilters.classFilter !== 'all' &&
      directoryFilters.classFilter !== 'unassigned'
        ? classes.find((c) => c.id === directoryFilters.classFilter) || null
        : null;
    exportUsersToCsv(tabFilteredUsers, filenameByTab[activeTab], {
      mode: activeTab === 'by_class' ? 'student' : 'directory',
      targetClass: activeSingleClass,
    });
  };

  const renderDirectoryEmptyState = (title: string, icon = Users) => (
    <EmptyState
      icon={icon}
      topic="users"
      title={hasActiveDirectoryFilter ? 'No matching records' : title}
      action={
        hasActiveDirectoryFilter ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setDirectoryFilters(DEFAULT_DIRECTORY_FILTERS)}
            className="min-h-[44px] rounded-xl px-4 text-xs font-semibold"
          >
            Reset Filters
          </Button>
        ) : undefined
      }
    />
  );

  const studentQuotaPct = studentQuota.max > 0 ? Math.min(100, Math.round((studentQuota.current / studentQuota.max) * 100)) : 0;
  const teacherQuotaPct = teacherQuota.max > 0 ? Math.min(100, Math.round((teacherQuota.current / teacherQuota.max) * 100)) : 0;
  const getQuotaTone = (pct: number, allowed: boolean) => {
    if (!allowed || pct >= 100) return { bar: 'bg-rose-500', text: 'text-rose-700 dark:text-rose-300' };
    if (pct >= 85) return { bar: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-300' };
    return { bar: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-300' };
  };
  const studentTone = getQuotaTone(studentQuotaPct, studentQuota.allowed);
  const teacherTone = getQuotaTone(teacherQuotaPct, teacherQuota.allowed);

  const directoryTabs: Array<{
    id: ViewTab;
    label: string;
    count: number;
    icon: React.ComponentType<{ className?: string }>;
    activeClass: string;
  }> = [
    {
      id: 'by_class',
      label: 'Classes',
      count: students.length,
      icon: GraduationCap,
      activeClass: 'bg-blue-600 text-white border-blue-600 shadow-sm',
    },
    {
      id: 'all',
      label: 'All',
      count: users.length,
      icon: Users,
      activeClass: 'bg-indigo-600 text-white border-indigo-600 shadow-sm',
    },
    {
      id: 'teachers',
      label: 'Teachers',
      count: teachers.length,
      icon: Sparkles,
      activeClass: 'bg-emerald-600 text-white border-emerald-600 shadow-sm',
    },
    {
      id: 'staff',
      label: 'Staff',
      count: staff.length,
      icon: ShieldAlert,
      activeClass: 'bg-purple-600 text-white border-purple-600 shadow-sm',
    },
    {
      id: 'parents',
      label: 'Parents',
      count: parents.length,
      icon: Users,
      activeClass: 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100 shadow-sm',
    },
    {
      id: 'archived',
      label: 'Archived',
      count: archivedUsers.length,
      icon: Archive,
      activeClass: 'bg-amber-700 text-white border-amber-700 shadow-sm',
    },
    {
      id: 'approvals',
      label: 'Approvals',
      count: pendingApprovalCount,
      icon: ClipboardCheck,
      activeClass: 'bg-rose-600 text-white border-rose-600 shadow-sm',
    },
  ];

  const isUnassignedExpanded = expandedClasses['unassigned'] ?? false;
  const unassignedStudentIds = visibleUnassignedStudents.map((s) => s.id);
  const allUnassignedSelected =
    unassignedStudentIds.length > 0 && unassignedStudentIds.every((id) => selectedUserIds.includes(id));

  return (
    <div
      className={cn(
        'space-y-4 sm:space-y-5 min-w-0',
        selectedUserIds.length > 0 ? 'pb-24 lg:pb-12' : 'pb-16 lg:pb-12'
      )}
    >
      {/* Compact Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            User Directory
          </h1>
          <span className="px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 whitespace-nowrap">
            {usageMetrics.tier.name}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-nowrap items-stretch sm:items-center gap-2 w-full lg:w-auto lg:shrink-0">
          <Button
            onClick={() => handleOpenAdmissionWizard('')}
            className="min-h-[44px] h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <GraduationCap className="h-4 w-4 shrink-0" />
            <span>Admit Student</span>
          </Button>
          <Button
            onClick={() => handleOpenModal()}
            className="min-h-[44px] h-11 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <UserPlus className="h-4 w-4 shrink-0" />
            <span>Add User</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className="col-span-2 sm:col-span-1 min-h-[44px] h-11 px-3.5 rounded-xl border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <span>More</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => setIsBulkImportOpen(true)} className="gap-2 cursor-pointer">
                <Upload className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>Bulk CSV Import</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setUserToShareCredentials(null);
                  setIsQuickPinModalOpen(true);
                }}
                className="gap-2 cursor-pointer"
              >
                <KeyRound className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <span>Quick PIN</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void handlePrintIdCardsBatch()} className="gap-2 cursor-pointer">
                <IdCard className="h-4 w-4 text-slate-600 dark:text-slate-300" />
                <span>
                  A4 ID Cards{selectedUserIds.length > 0 ? ` (${selectedUserIds.length})` : ''}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          {/* 4-Card KPI Strip Skeleton */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 space-y-2.5"
              >
                <Skeleton className="h-3 w-20 rounded" />
                <Skeleton className="h-6 w-16 rounded" />
                <Skeleton className="h-1.5 w-full rounded-full" />
              </div>
            ))}
          </div>
          {/* 7 Directory Tabs Skeleton */}
          <div className="flex gap-2 overflow-hidden pb-3 border-b border-slate-200 dark:border-slate-800">
            {[1, 2, 3, 4, 5, 6, 7].map((i) => (
              <Skeleton key={i} className="h-11 w-24 rounded-xl shrink-0" />
            ))}
          </div>
          {/* Toolbar Skeleton */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <Skeleton className="h-11 md:col-span-6 rounded-xl" />
              <Skeleton className="h-11 md:col-span-3 rounded-xl" />
              <Skeleton className="h-11 md:col-span-3 rounded-xl" />
            </div>
            <div className="flex gap-2 overflow-hidden">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-8 w-24 rounded-lg shrink-0" />
              ))}
            </div>
          </div>
          {/* Collapsed Class Row Skeletons */}
          <div className="space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <Skeleton className="h-10 w-10 rounded-xl shrink-0" />
                  <div className="space-y-2 flex-1 max-w-xs">
                    <Skeleton className="h-4 w-40 rounded" />
                    <Skeleton className="h-3 w-28 rounded" />
                  </div>
                </div>
                <Skeleton className="h-10 w-28 rounded-lg shrink-0" />
              </div>
            ))}
          </div>
        </div>
      ) : fetchError ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 p-6 sm:p-8 shadow-sm">
          <EmptyState
            icon={AlertTriangle}
            topic="users"
            title="Failed to load users"
            description={fetchError}
            action={
              <Button
                type="button"
                onClick={() => void fetchUsers()}
                className="min-h-[44px] rounded-xl px-5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold gap-2"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Retry</span>
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {/* 4-Card Interactive KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => handleTabChange('by_class')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col justify-between gap-2 min-w-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 truncate">
                  Students
                </span>
                <GraduationCap className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              </div>
              <div className="flex items-baseline justify-between gap-2 w-full">
                <span className={cn('text-lg sm:text-xl font-extrabold tabular-nums', studentTone.text)}>
                  {studentQuota.current}
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {' '}
                    / {studentQuota.max}
                  </span>
                </span>
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                  {studentQuotaPct}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={cn('h-full rounded-full transition-all', studentTone.bar)}
                  style={{ width: `${studentQuotaPct}%` }}
                />
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('teachers')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col justify-between gap-2 min-w-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 truncate">
                  Teachers
                </span>
                <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              </div>
              <div className="flex items-baseline justify-between gap-2 w-full">
                <span className={cn('text-lg sm:text-xl font-extrabold tabular-nums', teacherTone.text)}>
                  {teacherQuota.current}
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {' '}
                    / {teacherQuota.max}
                  </span>
                </span>
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                  {teacherQuotaPct}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={cn('h-full rounded-full transition-all', teacherTone.bar)}
                  style={{ width: `${teacherQuotaPct}%` }}
                />
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('parents')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col justify-between gap-1.5 min-w-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 truncate">
                  Parents &amp; Staff
                </span>
                <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              </div>
              <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums">
                {parents.length + staff.length}
              </div>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate tabular-nums">
                {parents.length} parents &bull; {staff.length} staff
              </p>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('approvals')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-rose-300 dark:hover:border-rose-700 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col justify-between gap-1.5 min-w-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 truncate">
                  Approvals
                </span>
                <ClipboardCheck
                  className={cn(
                    'h-4 w-4 shrink-0',
                    pendingApprovalCount > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-500 dark:text-slate-400'
                  )}
                />
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'text-lg sm:text-xl font-extrabold tabular-nums',
                    pendingApprovalCount > 0
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-slate-900 dark:text-white'
                  )}
                >
                  {pendingApprovalCount}
                </span>
                {pendingApprovalCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                    Pending
                  </span>
                )}
              </div>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate tabular-nums">
                {archivedUsers.length} archived
              </p>
            </button>
          </div>

          {/* Directory Navigation Tabs */}
          <div className="relative">
            <div
              role="tablist"
              aria-label="User Directory Sections"
              className="flex flex-nowrap lg:flex-wrap overflow-x-auto lg:overflow-visible overscroll-x-contain gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 pe-8 lg:pe-0 no-scrollbar"
            >
              {directoryTabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                const isApprovalsAlert = tab.id === 'approvals' && tab.count > 0;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => handleTabChange(tab.id)}
                    className={cn(
                      'px-3.5 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
                      isActive
                        ? tab.activeClass
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        'px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums leading-none',
                        isApprovalsAlert && !isActive
                          ? 'bg-rose-600 text-white'
                          : isActive
                            ? 'bg-white/20 text-current'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
            <div
              className="pointer-events-none absolute end-0 top-0 bottom-3 w-8 bg-gradient-to-l from-slate-50 dark:from-slate-950 to-transparent lg:hidden"
              aria-hidden="true"
            />
          </div>

          {activeTab !== 'approvals' && (
            <UserBulkToolbar
              users={users}
              scopedUsers={tabScopedUsers}
              classes={classes}
              filters={directoryFilters}
              onFiltersChange={setDirectoryFilters}
              selectedUserIds={selectedUserIds}
              resultCount={tabFilteredUsers.length}
              totalCount={tabScopedUsers.length}
              hideRoleFilter={
                activeTab === 'by_class' ||
                activeTab === 'teachers' ||
                activeTab === 'staff' ||
                activeTab === 'parents'
              }
              hideClassFilter={activeTab !== 'by_class' && activeTab !== 'all'}
              hideArchivedChip={activeTab !== 'all'}
              hideStatusChips={activeTab === 'archived'}
              visibleSelectableIds={visibleSelectableIds}
              onToggleSelectAllVisible={() => {
                const allSelected =
                  visibleSelectableIds.length > 0 &&
                  visibleSelectableIds.every((id) => selectedUserIds.includes(id));
                toggleSelectGroup(visibleSelectableIds, !allSelected);
              }}
              onPrintIdCards={(ids) => void handlePrintIdCardsBatch(ids)}
              onBulkActivate={(ids) => void handleBulkActivateOrDeactivate(ids, 'active')}
              onBulkDeactivate={(ids) => void handleBulkActivateOrDeactivate(ids, 'inactive')}
              onBulkArchive={(ids) => void handleBulkArchive(ids)}
              onBulkWhatsAppPass={(ids) => {
                const selectedList = users.filter((u) => ids.includes(u.id));
                if (selectedList.length === 0) return;
                if (selectedList.length > 1) {
                  toast.info(
                    `Opening credential pass for ${selectedList[0].name} (1 of ${selectedList.length} selected — WhatsApp credential passes open 1-by-1).`
                  );
                }
                setUserToShareCredentials(selectedList[0]);
                setIsQuickPinModalOpen(true);
              }}
              onBulkResetPass={(ids) => {
                const target = users.find((u) => ids.includes(u.id));
                if (!target) return;
                if (ids.length > 1) {
                  toast.info(`Opening Security & Password Reset for ${target.name} (1 of ${ids.length} selected).`);
                }
                setSecurityModalUser(target);
              }}
              onBulkAssignClass={(ids) => {
                const hasStudent = users.some((u) => ids.includes(u.id) && u.role === 'student' && !u.isArchived);
                if (!hasStudent) {
                  toast.info('Select at least one active student to assign a classroom.');
                  return;
                }
                setBulkTargetClassId(classes[0]?.id || '');
                setIsBulkAssignClassOpen(true);
              }}
              onExportCsv={handleBulkExportCsv}
              onExportFilteredCsv={handleExportFilteredCsv}
              onClearSelection={() => setSelectedUserIds([])}
            />
          )}

          {/* ── TAB 1: STUDENTS ORGANIZED BY CLASS SECTIONS ── */}
          {activeTab === 'by_class' && (
            <div className="space-y-3">
              {(visibleClassesByFilter.length > 0 || visibleUnassignedStudents.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                    {visibleClassesByFilter.length} class{visibleClassesByFilter.length === 1 ? '' : 'es'} &bull; {filteredActiveStudents.length} student{filteredActiveStudents.length === 1 ? '' : 's'}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleToggleExpandAllClasses}
                    className="min-h-[44px] h-11 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 gap-1.5"
                  >
                    <ChevronsUpDown className="h-3.5 w-3.5" />
                    <span>{allClassesExpanded ? 'Collapse All' : 'Expand All'}</span>
                  </Button>
                </div>
              )}
              {classes.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <EmptyState
                    icon={FolderOpen}
                    topic="classes"
                    title="No classes yet"
                  />
                </div>
              ) : visibleClassesByFilter.length === 0 && visibleUnassignedStudents.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
                  {renderDirectoryEmptyState('No active students', FolderOpen)}
                </div>
              ) : (
                visibleClassesByFilter.map((cls) => {
                  const classStudents = filteredActiveStudents.filter((s) => s.classId === cls.id);
                  const isExpanded = expandedClasses[cls.id] ?? false;
                  const classStudentIds = classStudents.map((s) => s.id);
                  const maxCap = cls.maxStudents || 40;
                  const capPct = Math.min(100, Math.round((classStudents.length / maxCap) * 100));
                  const allClassSelected =
                    classStudentIds.length > 0 && classStudentIds.every((id) => selectedUserIds.includes(id));

                  return (
                    <div
                      key={cls.id}
                      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden"
                    >
                      {/* Class Section Header */}
                      <div
                        className={cn(
                          'p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40',
                          isExpanded && 'border-b border-slate-200 dark:border-slate-800'
                        )}
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => toggleClassExpand(cls.id)}
                          className="flex items-center justify-between gap-3 min-w-0 flex-1 text-left rounded-xl p-1.5 -m-1.5 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="h-10 w-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-extrabold text-sm shadow-sm shrink-0">
                              {cls.name.charAt(0)}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight truncate">
                                  {cls.name}{' '}
                                  <span className="text-slate-500 dark:text-slate-400 font-medium">
                                    ({cls.section})
                                  </span>
                                </h2>
                                <span className="px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[11px] font-bold rounded-md border border-blue-200 dark:border-blue-800 shrink-0 whitespace-nowrap tabular-nums">
                                  {classStudents.length} / {maxCap}
                                </span>
                              </div>
                              <div className="mt-1.5 h-1 w-28 sm:w-36 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className={cn(
                                    'h-full rounded-full transition-all',
                                    capPct >= 100
                                      ? 'bg-rose-500'
                                      : capPct >= 85
                                        ? 'bg-amber-500'
                                        : 'bg-blue-600'
                                  )}
                                  style={{ width: `${capPct}%` }}
                                />
                              </div>
                            </div>
                          </div>
                          <span className="p-1.5 text-slate-500 dark:text-slate-400 shrink-0">
                            {isExpanded ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
                          </span>
                        </button>

                        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                          {classStudentIds.length > 0 && (
                            <label className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                              <input
                                type="checkbox"
                                checked={allClassSelected}
                                onChange={() => toggleSelectGroup(classStudentIds, !allClassSelected)}
                                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                              />
                              <span>Select Class</span>
                            </label>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Add student to ${cls.name}`}
                            onClick={() => handleOpenAdmissionWizard(cls.id)}
                            className="min-h-[44px] h-11 px-3 rounded-lg text-xs font-semibold border-slate-200 dark:border-slate-700 gap-1.5 whitespace-nowrap"
                          >
                            <UserPlus className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                            <span>Add Student</span>
                          </Button>
                        </div>
                      </div>

                      {/* Class Students Table */}
                      {isExpanded && (
                        <div className="p-2.5 sm:p-4">
                          {classStudents.length === 0 ? (
                            <EmptyState
                              icon={GraduationCap}
                              topic="users"
                              title={`No students in ${cls.name} (${cls.section})`}
                            />
                          ) : (
                            <DataTable
                              data={classStudents}
                              columns={studentColumns}
                              hideToolbar
                              mobileCardRender={renderMobileStudentCard}
                              exportFilename={`students_${cls.name.toLowerCase().replace(/\s+/g, '_')}`}
                              pageSize={8}
                              onRowClick={(stu) => setProfileDrawerUser(stu)}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* Unassigned Students Section (If Any) */}
              {visibleUnassignedStudents.length > 0 && (
                <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/50 rounded-2xl shadow-sm overflow-hidden">
                  <div
                    className={cn(
                      'p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-amber-50/50 dark:bg-amber-950/20',
                      isUnassignedExpanded && 'border-b border-amber-200 dark:border-amber-900/50'
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={isUnassignedExpanded}
                      onClick={() => toggleClassExpand('unassigned')}
                      className="flex items-center justify-between gap-3 min-w-0 flex-1 text-left rounded-xl p-1.5 -m-1.5 hover:bg-amber-100/50 dark:hover:bg-amber-900/20 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="h-10 w-10 rounded-xl bg-amber-600 text-white flex items-center justify-center font-extrabold text-sm shrink-0">
                          ?
                        </div>
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                          <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight truncate">
                            Unassigned
                          </h2>
                          <span className="px-2 py-0.5 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-[11px] font-bold rounded-md border border-amber-200 dark:border-amber-800 shrink-0 whitespace-nowrap tabular-nums">
                            {visibleUnassignedStudents.length}
                          </span>
                        </div>
                      </div>
                      <span className="p-1.5 text-slate-500 dark:text-slate-400 shrink-0">
                        {isUnassignedExpanded ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                      <label className="min-h-[44px] px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 cursor-pointer hover:bg-amber-50 dark:hover:bg-slate-800">
                        <input
                          type="checkbox"
                          checked={allUnassignedSelected}
                          onChange={() => toggleSelectGroup(unassignedStudentIds, !allUnassignedSelected)}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>Select All</span>
                      </label>
                    </div>
                  </div>

                  {isUnassignedExpanded && (
                    <div className="p-2.5 sm:p-4">
                      <DataTable
                        data={visibleUnassignedStudents}
                        columns={studentColumns}
                        hideToolbar
                        mobileCardRender={renderMobileStudentCard}
                        exportFilename="unassigned_students"
                        pageSize={8}
                        onRowClick={(stu) => setProfileDrawerUser(stu)}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── TAB 2: MASTER DIRECTORY (ALL USERS) ── */}
          {activeTab === 'all' && (
            <DataTable
              data={filteredDirectoryUsers}
              columns={universalColumns}
              hideToolbar
              mobileCardRender={renderMobileUserCard}
              exportFilename="all_school_users"
              pageSize={12}
              onRowClick={(u) => setProfileDrawerUser(u)}
              emptyState={renderDirectoryEmptyState('No users found')}
            />
          )}

          {/* ── TAB 3: TEACHING FACULTY ── */}
          {activeTab === 'teachers' && (
            <DataTable
              data={filteredTeachers}
              columns={universalColumns}
              hideToolbar
              mobileCardRender={renderMobileUserCard}
              exportFilename="teaching_faculty"
              pageSize={10}
              onRowClick={(u) => setProfileDrawerUser(u)}
              emptyState={renderDirectoryEmptyState('No teachers found', Sparkles)}
            />
          )}

          {/* ── TAB 4: MANAGEMENT & STAFF ── */}
          {activeTab === 'staff' && (
            <DataTable
              data={filteredStaff}
              columns={universalColumns}
              hideToolbar
              mobileCardRender={renderMobileUserCard}
              exportFilename="management_staff"
              pageSize={10}
              onRowClick={(u) => setProfileDrawerUser(u)}
              emptyState={renderDirectoryEmptyState('No staff accounts', ShieldAlert)}
            />
          )}

          {/* ── TAB 5: PARENTS & GUARDIANS ── */}
          {activeTab === 'parents' && (
            <DataTable
              data={filteredParents}
              columns={universalColumns}
              hideToolbar
              mobileCardRender={renderMobileUserCard}
              exportFilename="parents_directory"
              pageSize={10}
              onRowClick={(u) => setProfileDrawerUser(u)}
              emptyState={renderDirectoryEmptyState('No parent accounts')}
            />
          )}

          {/* ── TAB 6: SOFT-ARCHIVED USERS (RESTORE WITHOUT DATA LOSS) ── */}
          {activeTab === 'archived' && (
            <DataTable
              data={filteredArchivedUsers}
              columns={universalColumns}
              hideToolbar
              mobileCardRender={renderMobileUserCard}
              exportFilename="archived_users"
              pageSize={10}
              onRowClick={(u) => setProfileDrawerUser(u)}
              emptyState={renderDirectoryEmptyState('No archived users', Archive)}
            />
          )}

          {/* ── TAB 7: MAKER-CHECKER APPROVALS QUEUE ── */}
          {activeTab === 'approvals' && (
            <ApprovalQueuePanel
              currentUser={authUser}
              tenantId={activeTenant?.id ?? authUser?.tenantId}
              onApprovedAction={() => {
                refreshApprovalBadge();
                fetchUsers();
              }}
            />
          )}

      {/* Accessible Creation & Edit Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingUser ? 'Edit User' : 'New User Account'}
        maxWidth="lg"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 w-full">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="w-full sm:w-auto min-h-[44px] h-11 px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="user-account-form"
              disabled={isSubmitting}
              className="w-full sm:w-auto min-h-[44px] h-11 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm whitespace-nowrap"
            >
              {isSubmitting ? 'Saving...' : editingUser ? 'Save Changes' : 'Create Account'}
            </Button>
          </div>
        }
      >
        <form id="user-account-form" onSubmit={handleSubmit} className="space-y-4">
          {editingUser && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/50 px-3 py-2.5 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1">
                <Lock className="h-3.5 w-3.5 text-indigo-500" />
                Saved Credentials:
              </span>
              <span
                className={cn(
                  'px-2 py-0.5 rounded-full font-semibold',
                  editingCredentialStatus.hasPassword
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                )}
              >
                Password: {editingCredentialStatus.hasPassword ? 'Configured' : 'Not set'}
              </span>
              {(editingUser.role === 'student' || editingUser.role === 'parent') && (
                <>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full font-semibold',
                      editingCredentialStatus.hasPin
                        ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                    )}
                  >
                    4-Digit PIN: {editingCredentialStatus.hasPin ? 'Configured' : 'Not set'}
                  </span>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full font-semibold',
                      editingCredentialStatus.hasParentPin
                        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                    )}
                  >
                    Parent Key: {editingCredentialStatus.hasParentPin ? 'Configured' : 'Not set'}
                  </span>
                </>
              )}
            </div>
          )}
          {/* Profile / Passport Photo Picker */}
          {(() => {
            const safePreviewUrl = formData.profilePic ? sanitizeUrl(formData.profilePic) : '';
            const isStudentMember = (editingUser?.role ?? formData.role) === 'student';
            return (
              <div className="flex flex-col min-[380px]:flex-row items-start min-[380px]:items-center gap-3.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
                <input
                  ref={profilePicInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleProfilePhotoUpload}
                  aria-label="Upload profile photo"
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isProcessingPhoto}
                  onClick={() => profilePicInputRef.current?.click()}
                  aria-label={safePreviewUrl ? 'Change profile photo' : 'Upload profile photo'}
                  className={cn(
                    'h-16 w-16 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center overflow-hidden shrink-0 transition-colors bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                    safePreviewUrl
                      ? 'border-emerald-500 border-solid'
                      : 'border-slate-300 dark:border-slate-600 hover:border-indigo-500 dark:hover:border-indigo-400',
                    isProcessingPhoto && 'opacity-60 cursor-wait'
                  )}
                >
                  {safePreviewUrl ? (
                    <img
                      src={safePreviewUrl}
                      alt={`${formData.name || 'Member'} profile preview`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <>
                      <Camera className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                      <span className="text-[9px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                        {isProcessingPhoto ? '...' : 'Photo'}
                      </span>
                    </>
                  )}
                </button>
                <div className="flex-1 min-w-0 w-full">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    {safePreviewUrl
                      ? 'Photo Attached'
                      : isStudentMember
                      ? 'Student Photo (Optional)'
                      : 'Profile Photo (Optional)'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Auto-compressed for rosters &amp; ID cards.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isProcessingPhoto}
                      onClick={() => profilePicInputRef.current?.click()}
                      className="min-h-[44px] h-11 px-3 rounded-xl text-xs font-semibold gap-1.5"
                    >
                      <Camera className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {isProcessingPhoto
                          ? 'Processing...'
                          : safePreviewUrl
                          ? 'Change Photo'
                          : 'Upload Photo'}
                      </span>
                    </Button>
                    {safePreviewUrl && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isProcessingPhoto}
                        onClick={handleRemoveProfilePhoto}
                        className="min-h-[44px] h-11 px-3 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:text-rose-500 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 gap-1.5"
                      >
                        <X className="h-3.5 w-3.5 shrink-0" />
                        <span>Remove Photo</span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="user-full-name" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Full Name *
              </label>
              <input
                id="user-full-name"
                required
                type="text"
                placeholder="e.g. Ali Ahmed"
                value={formData.name || ''}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="user-role-select" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Role *
              </label>
              <select
                id="user-role-select"
                required
                disabled={!!editingUser}
                value={formData.role}
                onChange={(e) => {
                  const nextRole = e.target.value as UserRole;
                  const isFamily = nextRole === 'student' || nextRole === 'parent';
                  setFormData((prev) => ({
                    ...prev,
                    role: nextRole,
                    classId: '',
                    subjects: [],
                    regNo: nextRole === 'student' ? prev.regNo : '',
                    pin: isFamily
                      ? prev.pin || generateDefaultParentFourDigitPin(prev.phone)
                      : '',
                    parentAccessPassword: isFamily
                      ? prev.parentAccessPassword || generateParentAccessPassword()
                      : '',
                  }));
                }}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                {(editingUser
                  ? ROLES
                  : ROLES.filter((r) => r !== 'admin' && r !== 'student')
                ).map((r) => (
                  <option key={r} value={r}>
                    {formatRoleLabel(r)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="user-email-input" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                {formData.role === 'student' ? 'Email Address (Optional)' : 'Email Address *'}
              </label>
              <input
                id="user-email-input"
                required={formData.role !== 'student'}
                type="email"
                autoComplete="off"
                placeholder="e.g. user@blsschool.edu.pk"
                value={formData.email || ''}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {editingUser && (
              <div>
                <label htmlFor="user-status-select" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Account Status
                </label>
                <select
                  id="user-status-select"
                  value={formData.status || 'active'}
                  onChange={(e) =>
                    setFormData({ ...formData, status: e.target.value as 'active' | 'inactive' })
                  }
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="user-call-phone" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                <Phone className="h-3 w-3 text-slate-500" />
                <span>Call Phone Number</span>
              </label>
              <input
                id="user-call-phone"
                type="tel"
                inputMode="tel"
                placeholder="+923001234567"
                value={formData.phone || ''}
                onChange={(e) => setFormData({ ...formData, phone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setFormData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                <label htmlFor="user-whatsapp-phone" className="form-label mb-0 text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                  <MessageCircle className="h-3 w-3 text-emerald-600" />
                  <span>WhatsApp Number</span>
                </label>
                {formData.phone && formatPkPhone(formData.whatsappPhone) !== formatPkPhone(formData.phone) && (
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, whatsappPhone: formatPkPhone(formData.phone) })}
                    className="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors"
                  >
                    Same as Call #
                  </button>
                )}
              </div>
              <input
                id="user-whatsapp-phone"
                type="tel"
                inputMode="tel"
                placeholder="+923001234567"
                value={formData.whatsappPhone || ''}
                onChange={(e) => setFormData({ ...formData, whatsappPhone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setFormData((prev) => ({ ...prev, whatsappPhone: formatPkPhone(prev.whatsappPhone) }))}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Student Specific Fields */}
            {formData.role === 'student' && (
              <>
                <div>
                  <label htmlFor="student-reg-no" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Registration No (RegNo)
                  </label>
                  <input
                    id="student-reg-no"
                    type="text"
                    placeholder="e.g. BLS-25-0001"
                    value={formData.regNo || ''}
                    onChange={(e) => setFormData({ ...formData, regNo: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label htmlFor="student-parent-pin" className="form-label mb-0 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {editingUser ? 'Reset 4-Digit Parent PIN (Optional)' : '4-Digit Parent PIN'}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          pin: generateDefaultParentFourDigitPin(formData.phone),
                        })
                      }
                      className="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 inline-flex items-center gap-1 transition-colors"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Generate PIN</span>
                    </button>
                  </div>
                  <input
                    id="student-parent-pin"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    placeholder={editingUser ? 'Leave blank to keep existing PIN' : 'e.g. 4829'}
                    value={formData.pin || ''}
                    onChange={(e) =>
                      setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono font-bold tracking-widest text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label htmlFor="student-parent-password" className="form-label mb-0 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {editingUser ? 'Reset Parent Portal Password (Optional)' : 'Parent Portal Password'}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          parentAccessPassword: generateParentAccessPassword(),
                        })
                      }
                      className="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 inline-flex items-center gap-1 transition-colors"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Generate</span>
                    </button>
                  </div>
                  <input
                    id="student-parent-password"
                    type="text"
                    autoComplete="off"
                    placeholder={editingUser ? 'Leave blank to keep existing' : 'e.g. BLS-7K9M'}
                    value={formData.parentAccessPassword || ''}
                    onChange={(e) =>
                      setFormData({ ...formData, parentAccessPassword: e.target.value })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="student-class-select" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Assign Classroom *
                  </label>
                  <select
                    id="student-class-select"
                    required
                    value={formData.classId || ''}
                    onChange={(e) => {
                      const nextClassId = e.target.value;
                      const nextClassObj = classes.find((c) => c.id === nextClassId);
                      setFormData({
                        ...formData,
                        classId: nextClassId,
                        regNo:
                          !editingUser && nextClassId
                            ? generateNextRegNo(users, nextClassObj?.name)
                            : formData.regNo,
                        monthlyFee:
                          !editingUser && nextClassObj?.defaultMonthlyFee !== undefined
                            ? nextClassObj.defaultMonthlyFee
                            : formData.monthlyFee,
                      });
                    }}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">-- Select Class --</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.section})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="student-father-name" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Father / Guardian Name
                  </label>
                  <input
                    id="student-father-name"
                    type="text"
                    placeholder="e.g. Muhammad Tariq"
                    value={formData.fatherName || ''}
                    onChange={(e) => setFormData({ ...formData, fatherName: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="student-father-cnic" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Father CNIC (13-digit)
                  </label>
                  <input
                    id="student-father-cnic"
                    type="text"
                    placeholder="e.g. 38302-1234567-1"
                    value={formData.fatherCnic || ''}
                    onChange={(e) => setFormData({ ...formData, fatherCnic: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="student-bform" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Student B-Form / NADRA ID
                  </label>
                  <input
                    id="student-bform"
                    type="text"
                    placeholder="e.g. 38302-1234567-1"
                    value={formData.bFormNumber || ''}
                    onChange={(e) => setFormData({ ...formData, bFormNumber: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="student-address" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Residential Address
                  </label>
                  <input
                    id="student-address"
                    type="text"
                    placeholder="Mohalla / Street / Tehsil"
                    value={formData.address || ''}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="student-monthly-fee" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Monthly Tuition Fee (Rs)
                  </label>
                  <input
                    id="student-monthly-fee"
                    type="number"
                    min="0"
                    placeholder="2500"
                    value={formData.monthlyFee ?? ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        monthlyFee: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="student-discount-policy" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Fee Concession Policy
                  </label>
                  <select
                    id="student-discount-policy"
                    value={formData.discountType || 'None'}
                    onChange={(e) => setFormData({ ...formData, discountType: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  >
                    {DISCOUNT_POLICIES.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
                  <span className="text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 block mb-2">
                    Admission Documents
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-200">
                    {[
                      { key: 'formBAttached', label: 'Form-B Attached' },
                      { key: 'fatherCnicAttached', label: 'Father CNIC Copy' },
                      { key: 'schoolCertAttached', label: 'Previous School Cert' },
                      { key: 'picsAttached', label: 'Passport Photos' },
                    ].map((doc) => (
                      <label key={doc.key} className="flex items-center gap-2 cursor-pointer min-h-[44px]">
                        <input
                          type="checkbox"
                          checked={Boolean((formData.documents as Record<string, boolean> | undefined)?.[doc.key])}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              documents: {
                                schoolCertAttached: false,
                                formBAttached: false,
                                fatherCnicAttached: false,
                                picsAttached: false,
                                ...(formData.documents || {}),
                                [doc.key]: e.target.checked,
                              },
                            })
                          }
                          className="h-4 w-4 rounded shrink-0"
                        />
                        <span>{doc.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* Teacher Specific Subjects & Payroll */}
            {formData.role === 'teacher' && (
              <>
                <div>
                  <label htmlFor="teacher-designation" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Designation
                  </label>
                  <input
                    id="teacher-designation"
                    type="text"
                    placeholder="e.g. Senior Science Teacher"
                    value={formData.designation || ''}
                    onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label htmlFor="teacher-monthly-salary" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Monthly Salary (Rs)
                  </label>
                  <input
                    id="teacher-monthly-salary"
                    type="number"
                    min="0"
                    placeholder="e.g. 35000"
                    value={formData.monthlySalary ?? ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        monthlySalary: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <span className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 block">
                    Subjects
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {SUBJECTS.map((sub) => {
                      const isSelected = Boolean(formData.subjects?.includes(sub));
                      return (
                        <button
                          type="button"
                          key={sub}
                          aria-pressed={isSelected}
                          onClick={() => {
                            const subs = formData.subjects || [];
                            setFormData({
                              ...formData,
                              subjects: isSelected ? subs.filter((s) => s !== sub) : [...subs, sub],
                            });
                          }}
                          className={cn(
                            'px-3 py-2 min-h-[44px] rounded-lg text-xs font-medium border transition-colors',
                            isSelected
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                          )}
                        >
                          {sub}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {/* Parent Specific Portal Access */}
            {formData.role === 'parent' && (
              <>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label htmlFor="parent-pin-input" className="form-label mb-0 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {editingUser ? 'Reset 4-Digit Parent PIN (Optional)' : '4-Digit Parent PIN'}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          pin: generateDefaultParentFourDigitPin(formData.phone),
                        })
                      }
                      className="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 inline-flex items-center gap-1 transition-colors"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Generate PIN</span>
                    </button>
                  </div>
                  <input
                    id="parent-pin-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                    placeholder={editingUser ? 'Leave blank to keep existing PIN' : 'e.g. 4829'}
                    value={formData.pin || ''}
                    onChange={(e) =>
                      setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono font-bold tracking-widest text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label htmlFor="parent-access-key-input" className="form-label mb-0 text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {editingUser ? 'Reset Parent Portal Access Key (Optional)' : 'Parent Portal Access Key'}
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          parentAccessPassword: generateParentAccessPassword(),
                        })
                      }
                      className="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 inline-flex items-center gap-1 transition-colors"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Generate</span>
                    </button>
                  </div>
                  <input
                    id="parent-access-key-input"
                    type="text"
                    autoComplete="off"
                    placeholder={editingUser ? 'Leave blank to keep existing' : 'e.g. BLS-7K9M'}
                    value={formData.parentAccessPassword || ''}
                    onChange={(e) =>
                      setFormData({ ...formData, parentAccessPassword: e.target.value })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-indigo-500" />
                      Linked Children ({(formData.studentIds || []).length})
                    </span>
                    <div className="w-full sm:w-64">
                      <SearchBar
                        value={parentChildSearch}
                        onChange={setParentChildSearch}
                        placeholder="Search student, RegNo, phone..."
                        ariaLabel="Search students to link to parent"
                        clearOnEscape
                        showResultCount
                        resultCount={filteredStudentsForLinking.length}
                        totalCount={activeStudentsForLinking.length}
                      />
                    </div>
                  </div>
                  {activeStudentsForLinking.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No active students found to link yet.
                    </p>
                  ) : filteredStudentsForLinking.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No students match "{parentChildSearch}".
                    </p>
                  ) : (
                    <div className="max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
                      {filteredStudentsForLinking.map((stu) => {
                        const checked = Boolean(formData.studentIds?.includes(stu.id));
                        const stuClass = classes.find((c) => c.id === stu.classId);
                        return (
                          <label
                            key={stu.id}
                            className={cn(
                              'flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-colors min-h-[44px]',
                              checked
                                ? 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-400 dark:border-indigo-700 text-indigo-900 dark:text-indigo-100'
                                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const current = formData.studentIds || [];
                                const next = e.target.checked
                                  ? Array.from(new Set([...current, stu.id]))
                                  : current.filter((id) => id !== stu.id);
                                setFormData({ ...formData, studentIds: next });
                              }}
                              className="h-4 w-4 rounded shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold truncate">{stu.name}</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate font-mono">
                                {stu.regNo || stu.schoolId}
                                {stuClass ? ` • ${stuClass.name} (${stuClass.section})` : ''}
                                {stu.fatherName ? ` • ${stu.fatherName}` : ''}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Password Field (Create & Edit — leave blank on edit to preserve existing) */}
            <div className="sm:col-span-2">
              <label htmlFor="user-account-password" className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Password
              </label>
              <input
                id="user-account-password"
                type="password"
                name="bls-account-new-password"
                autoComplete="new-password"
                placeholder={
                  editingUser
                    ? 'Leave blank to keep'
                    : formData.role === 'parent'
                      ? 'Leave blank for Parent Key'
                      : 'Min 8 characters'
                }
                value={formData.password || ''}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
              {formData.password && formData.password.trim().length > 0 && !validatePasswordStrength(formData.password.trim(), 'password').valid && (
                <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                  {validatePasswordStrength(formData.password.trim(), 'password').reason}
                </p>
              )}
            </div>
          </div>
        </form>
      </AppModal>

      {/* Delete User Confirmation Modal */}
      <AppModal
        isOpen={!!deleteTarget}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete User"
        maxWidth="sm"
        footer={
          deleteTarget ? (
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 w-full">
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeleting}
                onClick={confirmDelete}
                className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                {isDeleting ? 'Deleting...' : 'Delete User'}
              </Button>
            </div>
          ) : undefined
        }
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p className="min-w-0 break-words">
                Permanently delete <span className="font-bold">{deleteTarget.name}</span>?
              </p>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5">
              <div className="flex justify-between gap-3">
                <span className="shrink-0">Role:</span>
                <span className="font-bold capitalize text-slate-900 dark:text-white text-right min-w-0 break-all">{deleteTarget.role}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="shrink-0">School ID:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-right min-w-0 break-all">{deleteTarget.schoolId || '—'}</span>
              </div>
              {deleteTarget.regNo && (
                <div className="flex justify-between gap-3">
                  <span className="shrink-0">Reg No:</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white text-right min-w-0 break-all">{deleteTarget.regNo}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </AppModal>

      {/* Official Digital Welcome & Provisioning Slip Modal */}
      <UserWelcomeSlipModal
        isOpen={slipModalOpen}
        onClose={() => setSlipModalOpen(false)}
        user={slipUser}
        tokenBundle={slipToken}
        password={slipPassword}
        schoolName={activeTenant?.schoolName}
        classNameTitle={
          slipUser?.classId
            ? classes.find((c) => c.id === slipUser.classId)?.name
            : undefined
        }
        onOpenSecurity={(target) => {
          setSlipModalOpen(false);
          setSecurityModalInitialTab('credentials');
          setSecurityModalUser(target);
        }}
      />

      <SchoolLeavingCertificateModal
        isOpen={!!slcStudent}
        onClose={() => setSlcStudent(null)}
        student={slcStudent}
        classNameLabel={
          slcStudent?.classId
            ? (() => {
                const c = classes.find((x) => x.id === slcStudent.classId);
                return c ? `${c.name} (${c.section})` : 'Unassigned';
              })()
            : 'Unassigned'
        }
        pendingBalance={slcPendingBalance}
        exitReason={
          slcStudent?.studentLifecycleStatus === 'Alumni' ||
          slcStudent?.studentLifecycleStatus === 'Struck Off' ||
          slcStudent?.studentLifecycleStatus === 'Left'
            ? slcStudent.studentLifecycleStatus
            : 'Left'
        }
      />

      <StudentAdmissionModal
        isOpen={isAdmissionWizardOpen}
        onClose={() => setIsAdmissionWizardOpen(false)}
        classes={classes}
        existingUsers={users}
        defaultClassId={admissionDefaultClassId}
        recordedBy={authUser?.name}
        recordedByRole={authUser?.role}
        onSuccess={() => fetchUsers()}
      />

      <QuickAccountGeneratorModal
        isOpen={isQuickPinModalOpen}
        onClose={() => {
          setIsQuickPinModalOpen(false);
          setUserToShareCredentials(null);
        }}
        classes={classes}
        existingUsers={users}
        initialUserToShare={userToShareCredentials}
        onSuccess={() => fetchUsers()}
      />

      {/* 360° Slide-Over User Profile Drawer */}
      <UserProfileDrawer
        isOpen={Boolean(profileDrawerUser)}
        onClose={handleCloseProfileDrawer}
        user={
          profileDrawerUser
            ? users.find((u) => u.id === profileDrawerUser.id) || profileDrawerUser
            : null
        }
        allUsers={users}
        classes={classes}
        onEditUser={(target) => {
          handleCloseProfileDrawer();
          handleOpenModal(target);
        }}
        onOpenPassQr={(target) => {
          handleCloseProfileDrawer();
          void handleOpenSlip(target);
        }}
        onOpenSecurity={(target) => {
          handleCloseProfileDrawer();
          setSecurityModalUser(target);
        }}
        onArchivedOrRestored={() => fetchUsers()}
      />

      {/* Bulk CSV / Excel Import Wizard */}
      <BulkUserImportModal
        isOpen={isBulkImportOpen}
        onClose={() => setIsBulkImportOpen(false)}
        existingUsers={users}
        classes={classes}
        actorName={authUser?.name || 'Administrator'}
        actorRole={authUser?.role || 'admin'}
        tenantId={authUser?.tenantId}
        onImportComplete={() => fetchUsers()}
      />

      {/* Enterprise Security, Permissions Matrix & Force Logout Modal */}
      <UserSecurityRbacModal
        isOpen={Boolean(securityModalUser)}
        onClose={() => {
          setSecurityModalUser(null);
          setSecurityModalInitialTab('permissions');
        }}
        targetUser={
          securityModalUser
            ? users.find((u) => u.id === securityModalUser.id) || securityModalUser
            : null
        }
        initialTab={securityModalInitialTab}
        actorName={authUser?.name || 'Administrator'}
        actorRole={authUser?.role || 'admin'}
        onUserUpdated={() => fetchUsers()}
      />

      {/* Quick 4-Digit Parent PIN Set / Reset & WhatsApp Share Modal */}
      {(() => {
        const pinResetCheck = pinResetValue.trim()
          ? validatePasswordStrength(pinResetValue.trim(), 'pin')
          : { valid: false, reason: 'Enter 4 numeric digits.' };
        return (
          <AppModal
            isOpen={Boolean(pinResetTarget)}
            onClose={() => {
              if (!isSavingPinReset) {
                setPinResetTarget(null);
                setPinResetSavedInfo(null);
              }
            }}
            title={pinResetSavedInfo ? 'Parent Login Details Ready' : 'Set / Reset 4-Digit Parent PIN'}
            subtitle={
              pinResetTarget
                ? `${pinResetTarget.name} (${pinResetTarget.regNo || pinResetTarget.schoolId})`
                : ''
            }
            maxWidth="md"
            footer={
              pinResetTarget && !pinResetSavedInfo ? (
                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 w-full">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isSavingPinReset}
                    onClick={() => setPinResetTarget(null)}
                    className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    form="quick-pin-reset-form"
                    disabled={isSavingPinReset || !pinResetCheck.valid}
                    className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-5 bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal"
                  >
                    <KeyRound className="h-4 w-4 shrink-0" />
                    <span>{isSavingPinReset ? 'Saving...' : 'Save 4-Digit PIN'}</span>
                  </Button>
                </div>
              ) : pinResetSavedInfo ? (
                <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2 w-full">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setPinResetTarget(null);
                      setPinResetSavedInfo(null);
                    }}
                    className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
                  >
                    Done
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleCopyPinDetails()}
                    className="w-full sm:w-auto min-h-[44px] h-auto py-2 rounded-xl px-4 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal"
                  >
                    {copiedPinDetails ? (
                      <>
                        <Check className="h-4 w-4 text-emerald-600 shrink-0" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-4 w-4 shrink-0" />
                        <span>Copy Login Details</span>
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    onClick={handleWhatsAppSharePinDetails}
                    className="w-full sm:w-auto min-h-[44px] h-auto py-2 rounded-xl px-4 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal"
                  >
                    <Share2 className="h-4 w-4 shrink-0" />
                    <span>WhatsApp Share</span>
                  </Button>
                </div>
              ) : undefined
            }
          >
            {pinResetTarget && !pinResetSavedInfo && (
              <form id="quick-pin-reset-form" onSubmit={handleSaveParentPinReset} className="space-y-4">
                {(() => {
                  const summary = getFamilyLoginSummary(pinResetTarget);
                  return (
                    <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 space-y-1 text-xs">
                      <div className="font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>
                          {summary.isEasyLoginReady
                            ? 'Easy Login active'
                            : 'Set a 4-digit PIN.'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                        <span>
                          Phone: <strong className="font-mono break-all">{summary.resolvedPhone || 'Not set'}</strong>
                        </span>
                        <span>
                          Child RegNo: <strong className="font-mono break-all">{summary.resolvedRegNo || 'Not set'}</strong>
                        </span>
                      </div>
                    </div>
                  );
                })()}

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="quick-parent-pin-input"
                      className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      New 4-Digit Parent PIN
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setPinResetValue(
                          generateDefaultParentFourDigitPin(
                            pinResetTarget.whatsappPhone || pinResetTarget.phone
                          )
                        )
                      }
                      className="min-h-[44px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-normal"
                    >
                      <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                      <span>Generate Strong PIN</span>
                    </Button>
                  </div>
                  <input
                    id="quick-parent-pin-input"
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={pinResetValue}
                    onChange={(e) => setPinResetValue(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="4829"
                    className="w-full min-h-[44px] h-12 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-4 text-center text-lg font-mono font-bold tracking-[0.4em] text-slate-900 dark:text-white focus:ring-2 focus:ring-teal-500 outline-none"
                  />
                  <p
                    className={cn(
                      'text-[11px] font-medium',
                      pinResetCheck.valid
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    )}
                  >
                    {pinResetCheck.valid
                      ? 'Valid PIN.'
                      : pinResetCheck.reason || 'No sequences (0000, 1234).'}
                  </p>
                </div>
              </form>
            )}

            {pinResetSavedInfo && (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2 text-xs">
                  <div className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>PIN Saved</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200/70 dark:border-emerald-800/60 min-w-0">
                      <div className="text-[10px] text-slate-600 dark:text-slate-400">Phone</div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white break-all">
                        {pinResetSavedInfo.phone || '—'}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200/70 dark:border-emerald-800/60 min-w-0">
                      <div className="text-[10px] text-slate-600 dark:text-slate-400">Child RegNo</div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white break-all">
                        {pinResetSavedInfo.regNo || '—'}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200/70 dark:border-emerald-800/60 min-w-0">
                      <div className="text-[10px] text-slate-600 dark:text-slate-400">4-Digit PIN</div>
                      <div className="font-mono font-bold text-teal-700 dark:text-teal-300 text-sm">
                        {pinResetSavedInfo.pin}
                      </div>
                    </div>
                  </div>
                </div>

                <pre className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap [overflow-wrap:anywhere] max-h-48 overflow-y-auto leading-relaxed">
                  {pinResetShareMessage}
                </pre>
              </div>
            )}
          </AppModal>
        );
      })()}

      {/* Bulk Assign Class Modal */}
      <AppModal
        isOpen={isBulkAssignClassOpen}
        onClose={() => !isAssigningClass && setIsBulkAssignClassOpen(false)}
        title="Assign Class"
        maxWidth="sm"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 w-full">
            <Button
              type="button"
              variant="outline"
              disabled={isAssigningClass}
              onClick={() => setIsBulkAssignClassOpen(false)}
              className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isAssigningClass || !bulkTargetClassId}
              onClick={() => void handleConfirmBulkAssignClass()}
              className="w-full sm:w-auto min-h-[44px] h-11 rounded-xl px-5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold"
            >
              {isAssigningClass ? 'Assigning...' : 'Assign Classroom'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300" htmlFor="bulk-assign-class">
              Target Classroom
            </label>
            <select
              id="bulk-assign-class"
              value={bulkTargetClassId}
              onChange={(e) => setBulkTargetClassId(e.target.value)}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">Select class</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name} ({cls.section})
                </option>
              ))}
            </select>
          </div>
        </div>
      </AppModal>
        </>
      )}
    </div>
  );
}
