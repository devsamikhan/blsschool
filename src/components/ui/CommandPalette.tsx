import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  LayoutDashboard,
  Users,
  BookOpen,
  UserPlus,
  Package,
  Settings,
  Calendar,
  ScanLine,
  CreditCard,
  DollarSign,
  PieChart,
  FileCheck,
  GraduationCap,
  Megaphone,
  Newspaper,
  Building2,
  Layers,
  Rocket,
  ArrowUpCircle,
  KeyRound,
  ArrowUpDown,
  Receipt,
  Printer,
  PlusCircle,
  IdCard,
  QrCode,
  ShieldCheck,
  Clock,
  RotateCcw,
  X,
  LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  assertTenantIsolation,
  DEFAULT_TENANT_ID,
  fetchAllSaasTenants,
  getDefaultTenantRecord,
  hasModuleEnabled,
  normalizeTenantId,
  SUPERADMIN_TENANT_ID,
} from '@/lib/saas/tenantManager';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import {
  filterFeeRecordsByLaunch,
  getFinanceLaunchConfig,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import { resolveTeacherClassesAndStudents } from '@/lib/teacher/teacherScope';
import {
  buildUserSearchFields,
  extractPhoneSearchStems,
  smartSearchFilter,
  type SmartSearchField,
} from '@/lib/search/smartSearch';
import { reactiveStore } from '@/lib/reactiveStore';
import { sanitizeUrl } from '@/lib/api';
import { buildProfileDeepLinkHref } from '@/lib/users/profileAccess';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import { cn } from '../../lib/utils';
import type {
  Class,
  FeeRecord,
  SaaSModuleKey,
  SaaSTenant,
  TeacherClass,
  User,
  UserPermissionKey,
  UserRole,
} from '@/types';

type CommandGroup =
  | 'Recent'
  | 'Pages & Actions'
  | 'People & Students'
  | 'Classes'
  | 'Fee Vouchers'
  | 'School Tenants';

type CommandEntityKind = 'nav' | 'user' | 'class' | 'fee' | 'tenant';

interface CommandItem {
  id: string;
  name: string;
  href?: string;
  subtitle?: string;
  category: string;
  group: CommandGroup;
  kind: CommandEntityKind;
  icon: LucideIcon;
  moduleKey?: SaaSModuleKey;
  moduleKeys?: SaaSModuleKey[];
  permission?: UserPermissionKey;
  action?: () => void;
  searchFields?: SmartSearchField[];
  avatarUrl?: string;
}

interface StoredRecentItem {
  id: string;
  name: string;
  href?: string;
  subtitle?: string;
  category: string;
  kind: CommandEntityKind;
  roleScope: UserRole;
  tenantId: string;
  permission?: UserPermissionKey;
  moduleKey?: SaaSModuleKey;
  moduleKeys?: SaaSModuleKey[];
}

interface PaletteDisplayItem {
  optionId: string;
  item: CommandItem;
  isRecent?: boolean;
}

const MAX_RECENT_ITEMS = 6;
const RECENT_KEY_PREFIX = 'bls_cmd_recent_v1_';

function getCachedTenantsSync(): SaaSTenant[] {
  if (typeof localStorage === 'undefined') return [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  try {
    const raw = localStorage.getItem('bls_saas_tenants_cache');
    if (!raw) return [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed
      : [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  } catch {
    return [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  }
}

function getIconForKind(kind: CommandEntityKind, category: string): LucideIcon {
  if (kind === 'tenant') return Building2;
  if (kind === 'class') return BookOpen;
  if (kind === 'fee') return CreditCard;
  if (kind === 'user') {
    return category.toLowerCase().includes('student') ? GraduationCap : Users;
  }
  return LayoutDashboard;
}

function buildHighlightTokens(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const rawParts = trimmed.split(/\s+/).filter(Boolean);
  const tokens = new Set<string>();
  for (const part of rawParts) {
    tokens.add(part);
    const stems = extractPhoneSearchStems(part);
    for (const stem of stems) {
      if (stem.length >= 3) tokens.add(stem);
    }
  }
  return Array.from(tokens).sort((a, b) => b.length - a.length);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightText({ text, tokens }: { text: string; tokens: string[] }) {
  if (!text || tokens.length === 0) {
    return <>{text}</>;
  }
  const pattern = tokens.map(escapeRegExp).filter(Boolean).join('|');
  if (!pattern) {
    return <>{text}</>;
  }
  const regex = new RegExp(`(${pattern})`, 'gi');
  const parts = text.split(regex);
  if (parts.length <= 1) {
    return <>{text}</>;
  }
  const lowerTokens = new Set(tokens.map((t) => t.toLowerCase()));
  return (
    <>
      {parts.map((part, idx) =>
        lowerTokens.has(part.toLowerCase()) ? (
          <mark
            key={idx}
            className="bg-indigo-100 dark:bg-indigo-500/30 text-indigo-900 dark:text-indigo-100 rounded px-0.5 font-semibold"
          >
            {part}
          </mark>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        )
      )}
    </>
  );
}

function formatClassLabel(cls: Pick<Class, 'name' | 'section'>): string {
  return cls.section ? `${cls.name} (${cls.section})` : cls.name;
}

function getUserLifecycleBadge(user: User): string | null {
  if (user.isArchived) return 'Archived';
  if (user.status === 'inactive') return 'Inactive';
  if (user.role === 'student' && user.studentLifecycleStatus && user.studentLifecycleStatus !== 'Active') {
    return user.studentLifecycleStatus;
  }
  return null;
}

function isUserActiveVisible(user: User): boolean {
  if (user.isArchived || user.status === 'inactive') return false;
  if (user.role === 'student' && user.studentLifecycleStatus && user.studentLifecycleStatus !== 'Active') {
    return false;
  }
  return true;
}

function PaletteItemLeading({
  icon: Icon,
  avatarUrl,
  isSelected,
}: {
  icon: LucideIcon;
  avatarUrl?: string;
  isSelected: boolean;
}) {
  const [imgError, setImgError] = useState(false);
  const safeAvatar = avatarUrl ? sanitizeUrl(avatarUrl) : '';

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  if (safeAvatar && !imgError) {
    return (
      <div className="h-9 w-9 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 shrink-0">
        <img
          src={safeAvatar}
          alt=""
          aria-hidden="true"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'p-2 rounded-lg transition-colors shrink-0',
        isSelected
          ? 'bg-indigo-100 text-indigo-600 dark:bg-emerald-500/20 dark:text-emerald-400'
          : 'bg-slate-100 text-slate-500 group-hover:bg-indigo-100 group-hover:text-indigo-600 dark:bg-slate-800 dark:text-slate-400 dark:group-hover:bg-emerald-500/20 dark:group-hover:text-emerald-400'
      )}
    >
      <Icon className="w-5 h-5" aria-hidden="true" />
    </div>
  );
}

export const CommandPalette: React.FC<{ isOpen: boolean; onClose: () => void }> = ({
  isOpen,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [liveTenants, setLiveTenants] = useState<SaaSTenant[]>([]);
  const [recentVersion, setRecentVersion] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number | null>(() =>
    typeof window !== 'undefined' && window.visualViewport
      ? window.visualViewport.height
      : null
  );
  const navigate = useNavigate();
  const { user, activeTenant, impersonatedTenantId } = useAuth();
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const isSessionBlocked =
    !user || user.isArchived || user.status === 'inactive' || user.role === 'student';

  const isSuperAdminImpersonating = Boolean(
    user?.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );
  const effectiveRole: UserRole | undefined = isSessionBlocked
    ? undefined
    : isSuperAdminImpersonating
      ? 'admin'
      : user?.role;

  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );

  const financeLaunchKey = JSON.stringify(
    (activeTenant?.metadata as Record<string, unknown> | undefined)?.financeLaunch ?? null
  );
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    // Depend on serialized value so fresh tenant object refs cannot trigger render/reload loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [financeLaunchKey]
  );

  const recentStorageKey = useMemo(() => {
    if (isSessionBlocked || !user?.id) return null;
    return `${RECENT_KEY_PREFIX}${targetTenantId}_${user.id}`;
  }, [isSessionBlocked, targetTenantId, user?.id]);

  const allItems: CommandItem[] = useMemo(
    () => [
      // SuperAdmin
      { id: 'sa-dash', name: 'SuperAdmin Overview', href: '/superadmin/dashboard', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'sa-tenants', name: 'Schools & Tenants', href: '/superadmin/tenants', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: Building2 },
      { id: 'sa-onboard', name: 'Onboard New School', subtitle: 'Provision a new campus tenant', href: '/superadmin/tenants?action=onboard', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: PlusCircle },
      { id: 'sa-plans', name: 'Plans & Billing', href: '/superadmin/plans', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: Layers },
      { id: 'sa-invoices', name: 'Plans & Billing Invoices', subtitle: 'Manage tenant SaaS invoices', href: '/superadmin/plans?tab=invoices', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: Receipt },
      { id: 'sa-releases', name: 'OTA Releases', href: '/superadmin/releases', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: Rocket },
      { id: 'sa-publish', name: 'Publish App Release', subtitle: 'Push desktop, Android & web OTA build', href: '/superadmin/releases?action=publish', category: 'SuperAdmin', group: 'Pages & Actions', kind: 'nav', icon: ArrowUpCircle },

      // Admin
      { id: 'adm-dash', name: 'Admin Dashboard', href: '/admin/dashboard', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'adm-users', name: 'User Management', href: '/admin/users', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: Users, permission: 'users.view' },
      { id: 'adm-admit', name: 'Admit New Student', subtitle: 'Open student admission wizard', href: '/admin/users?action=admit', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: UserPlus, permission: 'users.create' },
      { id: 'adm-pin', name: 'Quick PIN Account', subtitle: 'Create parent / staff 4-digit PIN account', href: '/admin/users?action=pin', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: KeyRound, permission: 'users.create' },
      { id: 'adm-classes', name: 'Class Allocation', href: '/admin/classes', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: BookOpen },
      { id: 'adm-cards', name: 'Student ID Cards (Class -> Card)', subtitle: 'Generate, print & share QR student ID cards', href: '/admin/student-cards', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: IdCard, moduleKey: 'pro_print' },
      { id: 'adm-qr-att', name: 'QR Attendance Gate Kiosk', subtitle: 'Scan student QR cards for automatic arrival check-in', href: '/admin/qr-attendance', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: QrCode, moduleKey: 'attendance' },
      { id: 'adm-rollover', name: 'Session Rollover (Promote/Demote)', subtitle: 'Bulk promote or demote students across classes', href: '/admin/classes', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: ArrowUpDown },
      { id: 'adm-assign', name: 'Teacher Assignment', href: '/admin/teacher-assignment', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: UserPlus },
      { id: 'adm-bulk', name: 'Bulk Challan Print & WhatsApp', subtitle: 'Batch fee challan printing & WhatsApp dispatch', href: '/admin/bulk', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: Printer },
      { id: 'adm-erp', name: 'Accounting & Inventory ERP', href: '/admin/accounting-erp', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: BookOpen, moduleKeys: ['fees', 'inventory'] },
      { id: 'adm-fees', name: 'Fee Collection Ledger', subtitle: 'Collect vouchers, balances & fee ledger', href: '/admin/accounting-erp?tab=student_fees', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: CreditCard, moduleKey: 'fees' },
      { id: 'adm-inv', name: 'Inventory Registry', href: '/admin/accounting-erp?tab=inventory', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: Package, moduleKey: 'inventory' },
      { id: 'adm-set', name: 'School & DB Settings', href: '/admin/settings', category: 'Admin', group: 'Pages & Actions', kind: 'nav', icon: Settings },

      // Teacher (Attendance & Class Diary)
      { id: 'tch-dash', name: 'Teacher Dashboard', href: '/teacher/dashboard', category: 'Teacher', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'tch-att', name: 'Mark Attendance', href: '/teacher/attendance', category: 'Teacher', group: 'Pages & Actions', kind: 'nav', icon: Calendar, moduleKey: 'attendance' },
      { id: 'tch-diary', name: 'Class Diary', href: '/teacher/diary', category: 'Teacher', group: 'Pages & Actions', kind: 'nav', icon: BookOpen, moduleKey: 'diaries' },

      // Principal
      { id: 'pri-dash', name: 'Principal Overview', href: '/principal/dashboard', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'pri-att', name: 'Attendance Monitor', href: '/principal/attendance', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: Calendar, moduleKey: 'attendance' },
      { id: 'pri-app', name: 'Approvals', subtitle: 'Review pending fee, salary & lifecycle requests', href: '/principal/approvals', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: ShieldCheck, permission: 'approvals.review' },
      { id: 'pri-cls', name: 'Academic Classes', href: '/principal/classes', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: BookOpen },
      { id: 'pri-tch', name: 'Faculty List', href: '/principal/teachers', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: Users, permission: 'users.view' },
      { id: 'pri-stu', name: 'Students', href: '/principal/students', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: GraduationCap, permission: 'users.view' },
      { id: 'pri-cards', name: 'Student ID Cards', subtitle: 'Class -> Student List -> Live QR Card Print/PDF', href: '/principal/student-cards', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: IdCard, moduleKey: 'pro_print' },
      { id: 'pri-ann', name: 'Announcements', href: '/principal/announcements', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: Megaphone },
      { id: 'pri-dia', name: 'Academic Diaries', href: '/principal/diaries', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: BookOpen, moduleKey: 'diaries' },
      { id: 'pri-rep', name: 'School Reports', href: '/principal/reports', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: PieChart },
      { id: 'pri-exm', name: 'Exam Performance', href: '/principal/exam-results', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: FileCheck },
      { id: 'pri-nws', name: 'News Feed', href: '/principal/news-manage', category: 'Principal', group: 'Pages & Actions', kind: 'nav', icon: Newspaper },

      // Accountant
      { id: 'acc-dash', name: 'Financial Dashboard', href: '/accountant/dashboard', category: 'Accountant', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'acc-erp', name: 'Accounting & Inventory ERP', href: '/accountant/erp', category: 'Accountant', group: 'Pages & Actions', kind: 'nav', icon: BookOpen, moduleKeys: ['fees', 'inventory'] },
      { id: 'acc-fees', name: 'Fee Voucher Collection', href: '/accountant/fees', category: 'Accountant', group: 'Pages & Actions', kind: 'nav', icon: CreditCard, moduleKey: 'fees' },
      { id: 'acc-exp', name: 'Expense Registry', href: '/accountant/expenses', category: 'Accountant', group: 'Pages & Actions', kind: 'nav', icon: DollarSign, moduleKey: 'fees' },
      { id: 'acc-rep', name: 'Revenue Reports', href: '/accountant/reports', category: 'Accountant', group: 'Pages & Actions', kind: 'nav', icon: PieChart, moduleKey: 'fees' },

      // Vice Principal (Teacher Attendance, Student Attendance & Fee Collection)
      { id: 'vp-dash', name: 'Dashboard', href: '/vice_principal/dashboard', category: 'Vice Principal', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'vp-tatt', name: 'Teacher Attendance', href: '/vice_principal/teacher-attendance', category: 'Vice Principal', group: 'Pages & Actions', kind: 'nav', icon: ScanLine, moduleKey: 'attendance' },
      { id: 'vp-att', name: 'Student Attendance', href: '/vice_principal/attendance', category: 'Vice Principal', group: 'Pages & Actions', kind: 'nav', icon: Calendar, moduleKey: 'attendance' },
      { id: 'vp-fees', name: 'Fees', href: '/vice_principal/fees', category: 'Vice Principal', group: 'Pages & Actions', kind: 'nav', icon: CreditCard, moduleKey: 'fees' },

      // Parent
      { id: 'par-dash', name: 'Parent Dashboard', href: '/parent/dashboard', category: 'Parent', group: 'Pages & Actions', kind: 'nav', icon: LayoutDashboard },
      { id: 'par-chd', name: 'Children Status', href: '/parent/children', category: 'Parent', group: 'Pages & Actions', kind: 'nav', icon: GraduationCap },
      { id: 'par-dia', name: 'Class Diary & Progress', href: '/parent/diary', category: 'Parent', group: 'Pages & Actions', kind: 'nav', icon: BookOpen, moduleKey: 'diaries' },

      // General Actions & Settings
      { id: 'gen-set', name: 'Profile Settings', href: '/settings', category: 'General', group: 'Pages & Actions', kind: 'nav', icon: Settings },
      {
        id: 'gen-upd',
        name: 'Check App Updates',
        subtitle: 'Open Cross-Platform OTA Update Center',
        category: 'General',
        group: 'Pages & Actions',
        kind: 'nav',
        icon: ArrowUpCircle,
        action: () => {
          window.dispatchEvent(new CustomEvent('bls-open-updater'));
          window.dispatchEvent(new CustomEvent('bls-open-update-modal'));
        },
      },
    ],
    []
  );

  const isNavItemAllowed = useCallback(
    (item: Pick<CommandItem, 'category' | 'permission' | 'moduleKey' | 'moduleKeys'>): boolean => {
      if (isSessionBlocked || !user || !effectiveRole) return false;
      const matchesRole =
        item.category.toLowerCase().replace(/\s+/g, '_') === effectiveRole.toLowerCase() ||
        item.category === 'General';
      if (!matchesRole) return false;
      if (item.permission && !hasUserPermission(user, item.permission)) {
        return false;
      }
      if (effectiveRole === 'superadmin') return true;
      if (item.moduleKeys?.length) {
        return item.moduleKeys.some((key) => hasModuleEnabled(key, activeTenant));
      }
      if (item.moduleKey && !hasModuleEnabled(item.moduleKey, activeTenant)) {
        return false;
      }
      return true;
    },
    [activeTenant, effectiveRole, isSessionBlocked, user]
  );

  const roleFiltered = useMemo(() => {
    if (isSessionBlocked) return [];
    return allItems.filter(isNavItemAllowed);
  }, [allItems, isNavItemAllowed, isSessionBlocked]);

  const itemById = useMemo(() => {
    const map = new Map<string, CommandItem>();
    for (const item of allItems) {
      map.set(item.id, item);
    }
    return map;
  }, [allItems]);

  const recentItems = useMemo((): CommandItem[] => {
    if (!isOpen || isSessionBlocked || !recentStorageKey || !user || !effectiveRole) {
      return [];
    }
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(recentStorageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const feesEnabled =
        effectiveRole === 'superadmin' || hasModuleEnabled('fees', activeTenant);
      const canViewUsers = hasUserPermission(user, 'users.view');

      const validated: CommandItem[] = [];
      for (const entry of parsed as StoredRecentItem[]) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
        if (entry.roleScope !== effectiveRole) continue;
        if (entry.tenantId !== targetTenantId) continue;
        if (entry.permission && !hasUserPermission(user, entry.permission)) continue;

        if (entry.kind === 'nav') {
          const matchedNav = itemById.get(entry.id);
          if (!matchedNav || !isNavItemAllowed(matchedNav)) continue;
          validated.push({ ...matchedNav, group: 'Recent' });
          continue;
        }

        if (effectiveRole !== 'superadmin') {
          if (entry.moduleKeys?.length && !entry.moduleKeys.some((k) => hasModuleEnabled(k, activeTenant))) {
            continue;
          }
          if (entry.moduleKey && !hasModuleEnabled(entry.moduleKey, activeTenant)) {
            continue;
          }
        }

        if (entry.kind === 'tenant' && effectiveRole !== 'superadmin') continue;
        if (entry.kind === 'fee') {
          if (!feesEnabled || !['admin', 'principal', 'vice_principal', 'accountant'].includes(effectiveRole)) {
            continue;
          }
          if (entry.id.startsWith('entity-fee-')) {
            const cachedFeeId = entry.id.slice('entity-fee-'.length);
            const feeRow = reactiveStore
              .getCollection<FeeRecord>('feeRecords', targetTenantId)
              .find((f) => f.id === cachedFeeId);
            if (feeRow && (feeRow.isDeleted || !isFeeRecordOnOrAfterLaunch(feeRow, launchConfig))) {
              continue;
            }
          }
        }
        if (entry.kind === 'user') {
          if ((effectiveRole === 'admin' || effectiveRole === 'principal') && !canViewUsers) {
            continue;
          }
          if ((effectiveRole === 'accountant' || effectiveRole === 'vice_principal') && !feesEnabled) {
            continue;
          }
        }

        if (entry.href && !/^\/(?!\/)/.test(entry.href)) {
          continue;
        }

        // Ensure cached user/student recent entries deep-link straight to their target view
        let resolvedHref = entry.href;
        if (entry.kind === 'user' && resolvedHref && entry.id.startsWith('entity-user-')) {
          const cachedUserId = entry.id.slice('entity-user-'.length);
          if (cachedUserId) {
            if (
              effectiveRole === 'accountant' &&
              (resolvedHref.includes('/accountant/erp') ||
                (entry.category.toLowerCase() !== 'parent' &&
                  (resolvedHref.includes('/accountant/fees') ||
                    resolvedHref.includes('/accountant/students/'))))
            ) {
              // Accountant student searches go straight to the isolated Student Fee Ledger (no school profit/surplus)
              resolvedHref = `/accountant/student-ledger/${encodeURIComponent(cachedUserId)}`;
            } else if (effectiveRole === 'accountant' && resolvedHref.includes('/accountant/student-ledger/')) {
              // Already on isolated Student Fee Ledger route
            } else if (
              effectiveRole === 'vice_principal' &&
              entry.category.toLowerCase() !== 'parent' &&
              (resolvedHref.includes('/vice_principal/fees') ||
                resolvedHref.includes('/vice_principal/students/'))
            ) {
              resolvedHref = `/vice_principal/student-ledger/${encodeURIComponent(cachedUserId)}`;
            } else if (effectiveRole === 'vice_principal' && resolvedHref.includes('/vice_principal/student-ledger/')) {
              // Already on isolated Student Fee Ledger route for Vice Principal
            } else if (!resolvedHref.includes('profile=')) {
              resolvedHref = buildProfileDeepLinkHref(resolvedHref, cachedUserId);
            }
          }
        }

        validated.push({
          id: entry.id,
          name: entry.name,
          href: resolvedHref,
          subtitle: entry.subtitle,
          category: entry.category,
          group: 'Recent',
          kind: entry.kind,
          icon: getIconForKind(entry.kind, entry.category),
          permission: entry.permission,
          moduleKey: entry.moduleKey,
          moduleKeys: entry.moduleKeys,
        });
      }
      return validated.slice(0, MAX_RECENT_ITEMS);
    } catch {
      return [];
    }
    // recentVersion triggers re-read after clearing/updating recent history
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTenant,
    effectiveRole,
    isNavItemAllowed,
    isOpen,
    isSessionBlocked,
    itemById,
    launchConfig,
    recentStorageKey,
    recentVersion,
    targetTenantId,
    user,
  ]);

  const recordRecentSelection = useCallback(
    (item: CommandItem) => {
      if (!recentStorageKey || !effectiveRole || typeof localStorage === 'undefined') return;
      try {
        const raw = localStorage.getItem(recentStorageKey);
        const existing: StoredRecentItem[] = raw ? JSON.parse(raw) : [];
        const sanitizedSubtitle =
          item.kind === 'user' || item.kind === 'fee'
            ? undefined
            : item.subtitle;
        const safeHref = item.href && /^\/(?!\/)/.test(item.href) ? item.href : undefined;
        const nextEntry: StoredRecentItem = {
          id: item.id,
          name: item.name,
          href: safeHref,
          subtitle: sanitizedSubtitle,
          category: item.category,
          kind: item.kind,
          roleScope: effectiveRole,
          tenantId: targetTenantId,
          permission: item.permission,
          moduleKey: item.moduleKey,
          moduleKeys: item.moduleKeys,
        };
        const deduped = [
          nextEntry,
          ...(Array.isArray(existing) ? existing.filter((e) => e && e.id !== item.id) : []),
        ].slice(0, MAX_RECENT_ITEMS);
        localStorage.setItem(recentStorageKey, JSON.stringify(deduped));
        setRecentVersion((v) => v + 1);
      } catch {
        // Ignore storage quota errors
      }
    },
    [effectiveRole, recentStorageKey, targetTenantId]
  );

  const handleClearRecent = useCallback(() => {
    if (!recentStorageKey || typeof localStorage === 'undefined') return;
    try {
      localStorage.removeItem(recentStorageKey);
      setRecentVersion((v) => v + 1);
    } catch {
      // Ignore storage errors
    }
  }, [recentStorageKey]);

  const handleSelect = useCallback(
    (item: CommandItem) => {
      recordRecentSelection(item);
      if (item.action) {
        item.action();
      } else if (item.href) {
        navigate(item.href);
      }
      onClose();
    },
    [navigate, onClose, recordRecentSelection]
  );

  const liveEntityMatches = useMemo((): {
    tenants: CommandItem[];
    users: CommandItem[];
    classes: CommandItem[];
    fees: CommandItem[];
  } => {
    const empty = { tenants: [], users: [], classes: [], fees: [] };
    if (!isOpen || isSessionBlocked || !user || !effectiveRole) return empty;
    const trimmed = query.trim();
    if (!trimmed) return empty;

    if (effectiveRole === 'superadmin') {
      const matchedTenants = smartSearchFilter(
        liveTenants,
        trimmed,
        (t) => [
          { value: t.schoolName, weight: 1.4 },
          { value: t.schoolCode, weight: 1.5, isId: true },
          { value: t.email, weight: 1.0 },
          { value: t.phone, weight: 1.2, isPhone: true },
        ]
      )
        .slice(0, 6)
        .map((t): CommandItem => ({
          id: `entity-tenant-${t.id}`,
          name: t.schoolName,
          subtitle: `${t.schoolCode} • ${t.status.replace('_', ' ')}`,
          href: `/superadmin/tenants?tenant=${encodeURIComponent(t.id)}`,
          category: 'School Tenant',
          group: 'School Tenants',
          kind: 'tenant',
          icon: Building2,
        }));
      return { ...empty, tenants: matchedTenants };
    }

    const feesEnabled = hasModuleEnabled('fees', activeTenant);
    const canViewUsers = hasUserPermission(user, 'users.view');

    const tenantClasses = reactiveStore
      .getCollection<Class>('classes', targetTenantId)
      .filter((c) => assertTenantIsolation(c.tenantId, targetTenantId));
    const classById = new Map<string, Class>();
    for (const cls of tenantClasses) {
      classById.set(cls.id, cls);
    }

    const tenantUsers = reactiveStore
      .getCollection<User>('users', targetTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));

    const buildUserSubtitle = (u: User, classLabel?: string, badge?: string | null) => {
      const parts = [u.role.toUpperCase()];
      if (u.regNo || u.schoolId) parts.push(u.regNo || u.schoolId);
      if (classLabel) parts.push(classLabel);
      if (u.phone) parts.push(u.phone);
      if (badge) parts.push(`[${badge}]`);
      return parts.join(' • ');
    };

    let matchedUsers: CommandItem[] = [];
    let matchedClasses: CommandItem[] = [];
    let matchedFees: CommandItem[] = [];

    const searchClassesList = (classesToSearch: Class[], buildHref: (cls: Class) => string) =>
      smartSearchFilter(classesToSearch, trimmed, (cls) => [
        { value: formatClassLabel(cls), weight: 1.4 },
        { value: cls.name, weight: 1.3 },
        { value: cls.section, weight: 1.0 },
      ])
        .slice(0, 5)
        .map((cls): CommandItem => ({
          id: `entity-class-${cls.id}`,
          name: formatClassLabel(cls),
          subtitle: `${Array.isArray(cls.subjects) && cls.subjects.length > 0 ? cls.subjects.slice(0, 3).join(', ') : 'Academic Class'}`,
          href: buildHref(cls),
          category: 'Class',
          group: 'Classes',
          kind: 'class',
          icon: BookOpen,
        }));

    const searchFeesList = (buildHref: (fee: FeeRecord) => string) => {
      if (!feesEnabled) return [];
      const tenantFees = filterFeeRecordsByLaunch(
        reactiveStore
          .getCollection<FeeRecord>('feeRecords', targetTenantId)
          .filter((f) => !f.isDeleted && assertTenantIsolation(f.tenantId, targetTenantId)),
        launchConfig
      );
      return smartSearchFilter(tenantFees, trimmed, (fee) => [
        { value: fee.voucherNo, weight: 1.5, isId: true },
        ...(Array.isArray(fee.payments)
          ? fee.payments.map((p) => ({ value: p.receiptNo, weight: 1.4, isId: true }))
          : []),
        { value: fee.studentName, weight: 1.3 },
        { value: fee.className, weight: 1.0 },
        { value: fee.status, weight: 0.9 },
        { value: `${fee.month} ${fee.year}`, weight: 0.8 },
      ])
        .slice(0, 5)
        .map((fee): CommandItem => ({
          id: `entity-fee-${fee.id}`,
          name: `${fee.studentName}${fee.voucherNo ? ` • ${fee.voucherNo}` : ''}`,
          subtitle: `${fee.className || 'Fee'} • ${fee.month} ${fee.year} • Balance Rs. ${Number(fee.balance || 0).toLocaleString()}`,
          href: buildHref(fee),
          category: fee.status.toUpperCase(),
          group: 'Fee Vouchers',
          kind: 'fee',
          moduleKey: 'fees',
          icon: CreditCard,
        }));
    };

    if (effectiveRole === 'admin') {
      if (canViewUsers) {
        const rankedUsers = smartSearchFilter(
          tenantUsers,
          trimmed,
          (u) => {
            const cls = u.classId ? classById.get(u.classId) : undefined;
            return buildUserSearchFields(u, cls ? formatClassLabel(cls) : undefined);
          }
        );
        // Surface active users ahead of inactive/archived/left records
        const sortedUsers = [
          ...rankedUsers.filter(isUserActiveVisible),
          ...rankedUsers.filter((u) => !isUserActiveVisible(u)),
        ].slice(0, 6);

        matchedUsers = sortedUsers.map((u): CommandItem => {
          const cls = u.classId ? classById.get(u.classId) : undefined;
          const classLabel = cls ? formatClassLabel(cls) : undefined;
          const lifecycleBadge = getUserLifecycleBadge(u);
          const token = u.regNo || u.schoolId || u.name;
          const tab = u.isArchived
            ? 'archived'
            : u.role === 'student'
              ? 'by_class'
              : u.role === 'teacher'
                ? 'teachers'
                : u.role === 'parent'
                  ? 'parents'
                  : 'staff';
          return {
            id: `entity-user-${u.id}`,
            name: u.name,
            subtitle: buildUserSubtitle(u, classLabel, lifecycleBadge),
            href: buildProfileDeepLinkHref(
              `/admin/users?tab=${tab}&search=${encodeURIComponent(token)}`,
              u.id
            ),
            category: lifecycleBadge || (u.role === 'student' ? 'Student' : u.role === 'teacher' ? 'Teacher' : u.role.toUpperCase()),
            group: 'People & Students',
            kind: 'user',
            permission: 'users.view',
            icon: u.role === 'student' ? GraduationCap : Users,
            avatarUrl: u.profilePic,
          };
        });
      }

      matchedClasses = searchClassesList(
        tenantClasses,
        (cls) => `/admin/classes?search=${encodeURIComponent(cls.name)}`
      );
      matchedFees = searchFeesList(
        (fee) =>
          `/admin/accounting-erp?tab=student_fees&search=${encodeURIComponent(
            fee.voucherNo || fee.studentName
          )}`
      );
    } else if (effectiveRole === 'principal') {
      if (canViewUsers) {
        const principalUsers = tenantUsers.filter(
          (u) => (u.role === 'teacher' || u.role === 'student') && isUserActiveVisible(u)
        );
        matchedUsers = smartSearchFilter(principalUsers, trimmed, (u) => {
          const cls = u.classId ? classById.get(u.classId) : undefined;
          return buildUserSearchFields(u, cls ? formatClassLabel(cls) : undefined);
        })
          .slice(0, 6)
          .map((u): CommandItem => {
            const cls = u.classId ? classById.get(u.classId) : undefined;
            const classLabel = cls ? formatClassLabel(cls) : undefined;
            const token = u.regNo || u.schoolId || u.name;
            const href = buildProfileDeepLinkHref(
              u.role === 'teacher'
                ? `/principal/teachers?search=${encodeURIComponent(u.name)}`
                : `/principal/students?search=${encodeURIComponent(token)}`,
              u.id
            );
            return {
              id: `entity-user-${u.id}`,
              name: u.name,
              subtitle: buildUserSubtitle(u, classLabel),
              href,
              category: u.role === 'teacher' ? 'Teacher' : 'Student',
              group: 'People & Students',
              kind: 'user',
              permission: 'users.view',
              icon: u.role === 'student' ? GraduationCap : Users,
              avatarUrl: u.profilePic,
            };
          });
      }

      matchedClasses = searchClassesList(
        tenantClasses,
        (cls) => `/principal/classes?search=${encodeURIComponent(cls.name)}`
      );
      matchedFees = searchFeesList(
        (fee) => `/principal/students?search=${encodeURIComponent(fee.studentName)}`
      );
    } else if (effectiveRole === 'accountant') {
      if (feesEnabled) {
        const accountantUsers = tenantUsers.filter(
          (u) => (u.role === 'student' || u.role === 'parent') && isUserActiveVisible(u)
        );
        matchedUsers = smartSearchFilter(accountantUsers, trimmed, (u) => {
          const cls = u.classId ? classById.get(u.classId) : undefined;
          return buildUserSearchFields(u, cls ? formatClassLabel(cls) : undefined);
        })
          .slice(0, 6)
          .map((u): CommandItem => {
            const cls = u.classId ? classById.get(u.classId) : undefined;
            const classLabel = cls ? formatClassLabel(cls) : undefined;
            // Accountant ONLY: clicking a student opens their dedicated Fee & History Ledger (zero school profit/surplus).
            // Parents (for accountant) and ALL other roles still open the standard User Profile Drawer.
            const href =
              u.role === 'student'
                ? `/accountant/student-ledger/${encodeURIComponent(u.id)}`
                : buildProfileDeepLinkHref(
                    `/accountant/erp?tab=student_fees&search=${encodeURIComponent(
                      u.regNo || u.phone || u.name
                    )}`,
                    u.id
                  );
            return {
              id: `entity-user-${u.id}`,
              name: u.name,
              subtitle: buildUserSubtitle(u, classLabel),
              href,
              category: u.role === 'student' ? 'Student' : 'Parent',
              group: 'People & Students',
              kind: 'user',
              moduleKey: 'fees',
              icon: u.role === 'student' ? GraduationCap : Users,
              avatarUrl: u.profilePic,
            };
          });

        matchedFees = searchFeesList(
          (fee) => `/accountant/fees?collect=${encodeURIComponent(fee.id)}`
        );
      }
    } else if (effectiveRole === 'vice_principal') {
      if (feesEnabled) {
        const vpUsers = tenantUsers.filter(
          (u) => (u.role === 'student' || u.role === 'parent') && isUserActiveVisible(u)
        );
        matchedUsers = smartSearchFilter(vpUsers, trimmed, (u) => {
          const cls = u.classId ? classById.get(u.classId) : undefined;
          return buildUserSearchFields(u, cls ? formatClassLabel(cls) : undefined);
        })
          .slice(0, 6)
          .map((u): CommandItem => {
            const cls = u.classId ? classById.get(u.classId) : undefined;
            const classLabel = cls ? formatClassLabel(cls) : undefined;
            const href =
              u.role === 'student'
                ? `/vice_principal/student-ledger/${encodeURIComponent(u.id)}`
                : `/vice_principal/fees?search=${encodeURIComponent(
                    u.regNo || u.phone || u.name
                  )}`;
            return {
              id: `entity-user-${u.id}`,
              name: u.name,
              subtitle: buildUserSubtitle(u, classLabel),
              href,
              category: u.role === 'student' ? 'Student' : 'Parent',
              group: 'People & Students',
              kind: 'user',
              moduleKey: 'fees',
              icon: u.role === 'student' ? GraduationCap : Users,
              avatarUrl: u.profilePic,
            };
          });

        matchedFees = searchFeesList(
          (fee) => `/vice_principal/fees?collect=${encodeURIComponent(fee.id)}`
        );
      }
    } else if (effectiveRole === 'teacher') {
      const tenantTeacherClasses = reactiveStore
        .getCollection<TeacherClass>('teacherClasses', targetTenantId)
        .filter((tc) => assertTenantIsolation(tc.tenantId, targetTenantId));
      const scope = resolveTeacherClassesAndStudents(
        user,
        tenantClasses,
        tenantTeacherClasses,
        tenantUsers
      );
      matchedUsers = smartSearchFilter(scope.allActiveStudents, trimmed, (stu) => {
        const cls = stu.classId ? classById.get(stu.classId) : undefined;
        return buildUserSearchFields(stu, cls ? formatClassLabel(cls) : undefined);
      })
        .slice(0, 6)
        .map((stu): CommandItem => {
          const cls = stu.classId ? classById.get(stu.classId) : undefined;
          const classLabel = cls ? formatClassLabel(cls) : undefined;
          const token = stu.regNo || stu.schoolId || stu.name;
          return {
            id: `entity-user-${stu.id}`,
            name: stu.name,
            subtitle: buildUserSubtitle(stu, classLabel),
            href: buildProfileDeepLinkHref(
              `/teacher/attendance?classId=${encodeURIComponent(stu.classId || '')}&student=${encodeURIComponent(token)}`,
              stu.id
            ),
            category: 'Student',
            group: 'People & Students',
            kind: 'user',
            icon: GraduationCap,
            avatarUrl: stu.profilePic,
          };
        });

      matchedClasses = searchClassesList(
        scope.assignedClasses,
        (cls) => `/teacher/attendance?classId=${encodeURIComponent(cls.id)}`
      );
    } else if (effectiveRole === 'parent') {
      const linkedIds = new Set(Array.isArray(user.studentIds) ? user.studentIds : []);
      const myChildren = tenantUsers.filter(
        (u) => linkedIds.has(u.id) && u.role === 'student' && isUserActiveVisible(u)
      );
      matchedUsers = smartSearchFilter(myChildren, trimmed, (child) => {
        const cls = child.classId ? classById.get(child.classId) : undefined;
        return buildUserSearchFields(child, cls ? formatClassLabel(cls) : undefined);
      })
        .slice(0, 6)
        .map((child): CommandItem => {
          const cls = child.classId ? classById.get(child.classId) : undefined;
          const classLabel = cls ? formatClassLabel(cls) : undefined;
          return {
            id: `entity-user-${child.id}`,
            name: child.name,
            subtitle: buildUserSubtitle(child, classLabel),
            href: buildProfileDeepLinkHref(
              `/parent/dashboard?studentId=${encodeURIComponent(child.id)}`,
              child.id
            ),
            category: 'My Child',
            group: 'People & Students',
            kind: 'user',
            icon: GraduationCap,
            avatarUrl: child.profilePic,
          };
        });
    }

    return {
      tenants: [],
      users: matchedUsers,
      classes: matchedClasses,
      fees: matchedFees,
    };
  }, [activeTenant, effectiveRole, isOpen, isSessionBlocked, launchConfig, liveTenants, query, targetTenantId, user]);

  const groupedSections = useMemo(() => {
    if (isSessionBlocked) return [];
    const trimmed = query.trim();

    if (!trimmed) {
      const sections: Array<{ group: CommandGroup; items: PaletteDisplayItem[] }> = [];
      if (recentItems.length > 0) {
        sections.push({
          group: 'Recent',
          items: recentItems.map((item) => ({
            optionId: `cmd-option-recent-${item.id}`,
            item,
            isRecent: true,
          })),
        });
      }
      if (roleFiltered.length > 0) {
        sections.push({
          group: 'Pages & Actions',
          items: roleFiltered.map((item) => ({
            optionId: `cmd-option-${item.id}`,
            item,
          })),
        });
      }
      return sections;
    }

    const navMatches = smartSearchFilter(roleFiltered, trimmed, (item) => [
      { value: item.name, weight: 1.4 },
      { value: item.subtitle, weight: 1.0 },
      { value: item.category, weight: 0.9 },
    ]);

    const sections: Array<{ group: CommandGroup; items: PaletteDisplayItem[] }> = [];
    const pushGroup = (group: CommandGroup, items: CommandItem[]) => {
      if (items.length === 0) return;
      sections.push({
        group,
        items: items.map((item) => ({
          optionId: `cmd-option-${item.id}`,
          item,
        })),
      });
    };

    pushGroup('School Tenants', liveEntityMatches.tenants);
    pushGroup('People & Students', liveEntityMatches.users);
    pushGroup('Classes', liveEntityMatches.classes);
    pushGroup('Fee Vouchers', liveEntityMatches.fees);
    pushGroup('Pages & Actions', navMatches);

    return sections;
  }, [isSessionBlocked, liveEntityMatches, query, recentItems, roleFiltered]);

  const flatDisplayItems = useMemo(
    () => groupedSections.flatMap((section) => section.items),
    [groupedSections]
  );

  const highlightTokens = useMemo(() => buildHighlightTokens(query), [query]);

  useEffect(() => {
    if (!isOpen || isSessionBlocked) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery('');
    setSelectedIndex(0);

    if (effectiveRole === 'superadmin') {
      setLiveTenants(getCachedTenantsSync());
      fetchAllSaasTenants()
        .then((list) => {
          if (Array.isArray(list) && list.length > 0) {
            setLiveTenants(list);
          }
        })
        .catch(() => {});
    } else {
      setLiveTenants([]);
    }

    const isTouchDevice =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    if (!isTouchDevice) {
      const frame = window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(frame);
    }

    return () => {
      previousFocusRef.current?.focus?.();
    };
  }, [effectiveRole, isOpen, isSessionBlocked]);

  useEffect(() => {
    if (!isOpen && previousFocusRef.current) {
      previousFocusRef.current.focus?.();
      previousFocusRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || !window.visualViewport) {
      setViewportHeight(null);
      return;
    }
    const vv = window.visualViewport;
    const syncHeight = () => setViewportHeight(vv.height);
    syncHeight();
    vv.addEventListener('resize', syncHeight);
    vv.addEventListener('scroll', syncHeight);
    return () => {
      vv.removeEventListener('resize', syncHeight);
      vv.removeEventListener('scroll', syncHeight);
    };
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (selectedIndex >= flatDisplayItems.length && flatDisplayItems.length > 0) {
      setSelectedIndex(flatDisplayItems.length - 1);
    }
  }, [flatDisplayItems.length, selectedIndex]);

  useEffect(() => {
    if (!isOpen || isSessionBlocked) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          flatDisplayItems.length > 0 ? (prev + 1) % flatDisplayItems.length : 0
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          flatDisplayItems.length > 0
            ? (prev - 1 + flatDisplayItems.length) % flatDisplayItems.length
            : 0
        );
        return;
      }
      if (e.key === 'Home' && flatDisplayItems.length > 0) {
        e.preventDefault();
        setSelectedIndex(0);
        return;
      }
      if (e.key === 'End' && flatDisplayItems.length > 0) {
        e.preventDefault();
        setSelectedIndex(flatDisplayItems.length - 1);
        return;
      }
      if (e.key === 'Enter' && flatDisplayItems[selectedIndex]) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          activeEl.tagName === 'BUTTON' &&
          activeEl.getAttribute('role') !== 'option'
        ) {
          return;
        }
        e.preventDefault();
        handleSelect(flatDisplayItems[selectedIndex].item);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [flatDisplayItems, handleSelect, isOpen, isSessionBlocked, onClose, selectedIndex]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, isOpen]);

  if (!isOpen || isSessionBlocked) return null;

  const activeDisplayItem = flatDisplayItems[selectedIndex];
  const dialogMaxHeight = viewportHeight
    ? viewportHeight < 640
      ? `${Math.max(240, Math.round(viewportHeight - 24))}px`
      : `min(34rem, ${Math.max(240, Math.round(viewportHeight - 88))}px)`
    : undefined;

  let runningFlatIndex = -1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-[95] flex items-start justify-center pt-[calc(0.75rem+env(safe-area-inset-top,0px))] sm:pt-[calc(4.25rem+env(safe-area-inset-top,0px))] pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] px-3 sm:px-4 pl-safe pr-safe bg-slate-950/65 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        style={dialogMaxHeight ? { maxHeight: dialogMaxHeight } : undefined}
        className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] sm:max-h-[min(34rem,calc(100dvh-5.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)))] min-h-0 flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* Search Header */}
        <div className="p-2.5 sm:p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 bg-slate-50/90 dark:bg-slate-900/90 shrink-0">
          <Search className="w-5 h-5 ms-1 text-indigo-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isOpen}
            aria-controls="cmd-palette-listbox"
            aria-activedescendant={activeDisplayItem?.optionId}
            enterKeyHint="search"
            data-compact="true"
            placeholder="Search students, phone, classes, vouchers..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search commands, students, classes, fee vouchers, and pages"
            className="flex-1 min-w-0 min-h-[44px] bg-transparent text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-400 text-base focus:outline-none"
          />
          {query.length > 0 && (
            <button
              type="button"
              data-compact="true"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search query"
              title="Clear search"
              className="h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <span className="hidden sm:inline-block text-xs bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-1 rounded font-mono border border-slate-200 dark:border-slate-700 shrink-0">
            ESC
          </span>
          <button
            type="button"
            data-compact="true"
            onClick={onClose}
            aria-label="Close command palette"
            className="h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Live Screen-Reader Result Announcement */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {query.trim()
            ? `${flatDisplayItems.length} ${flatDisplayItems.length === 1 ? 'result' : 'results'} found for ${query.trim()}`
            : `${flatDisplayItems.length} navigation items available`}
        </div>

        {/* Results List */}
        <div
          id="cmd-palette-listbox"
          ref={listRef}
          role="listbox"
          aria-label="Matching pages and records"
          className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain p-2 space-y-2 scroll-touch"
        >
          {groupedSections.length > 0 ? (
            groupedSections.map((section) => (
              <div key={section.group} role="group" aria-label={section.group} className="space-y-1">
                <div className="px-2.5 pt-1 pb-0.5 flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {section.group === 'Recent' && <Clock className="w-3 h-3" aria-hidden="true" />}
                    <span>{section.group}</span>
                  </span>
                  {section.group === 'Recent' && (
                    <button
                      type="button"
                      data-compact="true"
                      onClick={handleClearRecent}
                      className="min-h-[44px] px-3 rounded-lg text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/30 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800/40">
                  {section.items.map(({ optionId, item }) => {
                    runningFlatIndex += 1;
                    const idx = runningFlatIndex;
                    const Icon = item.icon;
                    const isSelected = idx === selectedIndex;
                    return (
                      <button
                        key={optionId}
                        id={optionId}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-active={isSelected ? 'true' : 'false'}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        onClick={() => handleSelect(item)}
                        className={cn(
                          'w-full text-start flex items-center justify-between gap-3 p-3 min-h-[44px] rounded-xl cursor-pointer transition-colors group focus:outline-none',
                          isSelected
                            ? 'bg-indigo-50 text-slate-900 dark:bg-slate-800 dark:text-white'
                            : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <PaletteItemLeading
                            icon={Icon}
                            avatarUrl={item.avatarUrl}
                            isSelected={isSelected}
                          />
                          <div className="min-w-0">
                            <h4 className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              <HighlightText text={item.name} tokens={highlightTokens} />
                            </h4>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              <HighlightText
                                text={item.subtitle || item.href || ''}
                                tokens={highlightTokens}
                              />
                            </p>
                          </div>
                        </div>

                        <span
                          className={cn(
                            'text-[11px] font-medium px-2.5 py-1 rounded-full transition-colors shrink-0',
                            isSelected
                              ? 'bg-indigo-100 text-indigo-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                              : 'bg-slate-100 text-slate-600 group-hover:bg-indigo-100 group-hover:text-indigo-700 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-emerald-500/20 dark:group-hover:text-emerald-300'
                          )}
                        >
                          {item.category}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          ) : (
            <div className="p-8 text-center space-y-3">
              <div className="mx-auto w-11 h-11 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center">
                <Search className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200 break-words">
                  No results for &ldquo;{query}&rdquo;
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Try a name, Reg No, phone, class, or voucher.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 dark:text-indigo-300 text-xs font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset search</span>
              </button>
            </div>
          )}
        </div>

        {/* Footer info */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/60 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono shrink-0">
          <span className="truncate">Quick Search</span>
          <span className="shrink-0">
            Role:{' '}
            <strong className="text-indigo-600 dark:text-emerald-400">
              {isSuperAdminImpersonating ? 'SuperAdmin • Admin' : formatRoleLabel(effectiveRole)}
            </strong>
          </span>
        </div>
      </div>
    </div>
  );
};
