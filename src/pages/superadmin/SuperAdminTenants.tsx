import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Building2,
  Plus,
  SlidersHorizontal,
  ExternalLink,
  Copy,
  Check,
  ShieldCheck,
  Eye,
  EyeOff,
  RefreshCw,
  LayoutGrid,
  Table as TableIcon,
  Cpu,
  Phone,
  Mail,
  MapPin,
  Calendar,
  KeyRound,
  MoreHorizontal,
  Download,
  CheckCircle2,
  Ban,
  ReceiptText,
  GraduationCap,
  Clock,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  checkTenantQuota,
  fetchAllSaasTenants,
  fetchSaasPlans,
  getDefaultSaasPlans,
  getEffectiveTenantStatus,
  onboardNewSchool,
  updateTenantStatus,
  upsertSaasTenant,
  SAAS_TIERS,
  type SaaSTierId,
} from '@/lib/saas/tenantManager';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { channelRegistry } from '@/lib/realtime';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, type Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { AppModal } from '@/components/common/AppModal';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import { validatePasswordStrength } from '@/lib/security/credentialCrypto';
import { reactiveStore } from '@/lib/reactiveStore';
import type { SaaSModuleKey, SaaSTenant, TenantStatus, User } from '@/types';

const MODULE_DEFINITIONS: Array<{
  key: SaaSModuleKey;
  label: string;
  description: string;
}> = [
  { key: 'fees', label: 'Fee Challans & Ledger', description: 'Billing, concessions & cash book' },
  { key: 'diaries', label: 'Daily Class Diaries', description: 'Homework & parent diary dispatch' },
  { key: 'attendance', label: 'Attendance Register', description: 'Daily student roll-call & alerts' },
  { key: 'inventory', label: 'Campus Inventory', description: 'Asset tracking & stock control' },
  { key: 'p2p_mesh', label: 'LAN P2P Mesh Sync', description: 'Offline local network peer sync' },
  { key: 'cloud_sync', label: 'Cloud Postgres Sync', description: 'Multi-device Supabase realtime' },
  { key: 'ai_agents', label: 'AI Governance Agents', description: 'Smart insights & automation' },
  { key: 'pro_print', label: 'Pro 3-Part Print Engine', description: 'Thermal & A4 challan printing' },
];

const STATUS_BADGE_MAP: Record<TenantStatus, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800/60',
  trial: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-400 dark:border-indigo-800/60',
  grace_period: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-800/60',
  suspended: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-800/60',
  archived: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

const STATUS_LABEL_MAP: Record<TenantStatus, string> = {
  active: 'Active',
  trial: 'Trial',
  grace_period: 'Grace Period',
  suspended: 'Suspended',
  archived: 'Archived',
};

type FilterTab = 'all' | 'active' | 'trial' | 'grace_period' | 'suspended' | 'archived';

const FILTER_TABS: Array<{ id: FilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'trial', label: 'Trial' },
  { id: 'grace_period', label: 'Grace Period' },
  { id: 'suspended', label: 'Suspended' },
  { id: 'archived', label: 'Archived' },
];

const VALID_FILTER_TABS: FilterTab[] = ['all', 'active', 'trial', 'grace_period', 'suspended', 'archived'];

function generateSchoolCodeSuggestion(name: string): string {
  const words = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 10);
  const initials = words.slice(0, 3).map((w) => w[0]).join('');
  const suffix = words[words.length - 1].slice(0, 5);
  return `${initials}-${suffix}`.slice(0, 14);
}

function generateTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint32Array(8);
  crypto.getRandomValues(bytes);
  let result = 'BLS@';
  for (let i = 0; i < bytes.length; i += 1) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}

type SortOption = 'newest' | 'name_asc' | 'ai_desc' | 'students_desc';

function toDateInputValue(iso?: string | null): string {
  if (!iso) return '';
  const trimmed = iso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString().slice(0, 10);
}

function fromDateInputValue(dateStr: string, existingIso?: string | null): string | null {
  const trimmed = dateStr.trim();
  if (!trimmed) return null;
  if (existingIso && toDateInputValue(existingIso) === trimmed) {
    return existingIso;
  }
  return `${trimmed}T23:59:59.999Z`;
}

function getCountdownBadge(tenant: SaaSTenant): { label: string; urgent: boolean } | null {
  const nowMs = Date.now();
  const dayMs = 1000 * 60 * 60 * 24;
  if (tenant.status === 'trial' && tenant.trialEndsAt) {
    const days = Math.ceil((new Date(tenant.trialEndsAt).getTime() - nowMs) / dayMs);
    if (Number.isNaN(days)) return null;
    return {
      label: days <= 0 ? 'Trial expired' : `Trial ends in ${days}d`,
      urgent: days <= 3,
    };
  }
  if (tenant.status === 'grace_period' && tenant.graceEndsAt) {
    const days = Math.ceil((new Date(tenant.graceEndsAt).getTime() - nowMs) / dayMs);
    if (Number.isNaN(days)) return null;
    return {
      label: days <= 0 ? 'Grace expired' : `Grace ends in ${days}d`,
      urgent: days <= 3,
    };
  }
  if (tenant.status === 'active' && tenant.subscriptionExpiresAt) {
    const days = Math.ceil((new Date(tenant.subscriptionExpiresAt).getTime() - nowMs) / dayMs);
    if (Number.isNaN(days) || days > 14) return null;
    return {
      label: days <= 0 ? 'Subscription expired' : `Renews in ${days}d`,
      urgent: days <= 3,
    };
  }
  return null;
}

export function SuperAdminTenants() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { impersonateTenant } = useAuth();

  useEffect(() => {
    return channelRegistry.subscribe({
      key: 'saas:global',
      tables: ['saas_tenants', 'saas_plans', 'saas_invoices', 'app_releases'],
      debounceMs: 250,
      onChange: ({ table }) => {
        if (table === 'saas_tenants' || table === '*') {
          void queryClient.invalidateQueries({ queryKey: ['saas-tenants'] });
        }
        if (table === 'saas_plans' || table === '*') {
          void queryClient.invalidateQueries({ queryKey: ['saas-plans'] });
        }
      },
    });
  }, [queryClient]);

  useEventListener(EVENTS.SAAS_CHANGE, () => {
    void queryClient.invalidateQueries({ queryKey: ['saas-tenants'] });
    void queryClient.invalidateQueries({ queryKey: ['saas-plans'] });
  });

  const initialStatus = searchParams.get('status') as FilterTab | null;
  const [statusFilter, setStatusFilter] = useState<FilterTab>(() =>
    initialStatus && VALID_FILTER_TABS.includes(initialStatus) ? initialStatus : 'all'
  );
  const [planFilter, setPlanFilter] = useState<string>(() => searchParams.get('plan') || 'all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'table'
  );
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null);
  const [busyStatusId, setBusyStatusId] = useState<string | null>(null);
  const [confirmSuspendTenant, setConfirmSuspendTenant] = useState<SaaSTenant | null>(null);

  // Onboard New School Modal State
  const [isOnboardOpen, setIsOnboardOpen] = useState(false);
  const [schoolName, setSchoolName] = useState('');
  const [schoolCode, setSchoolCode] = useState('');
  const [codeManuallyEdited, setCodeManuallyEdited] = useState(false);
  const [planId, setPlanId] = useState<string>('finance_pro');
  const [campusStatus, setCampusStatus] = useState<'active' | 'trial'>('active');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState(() => generateTempPassword());
  const [isCustomAdminPassword, setIsCustomAdminPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [campusPhone, setCampusPhone] = useState('');
  const [campusAddress, setCampusAddress] = useState('');
  const [academicYear, setAcademicYear] = useState('2026-2027');
  const [isOnboarding, setIsOnboarding] = useState(false);
  const [onboardResult, setOnboardResult] = useState<{
    tenant: SaaSTenant;
    adminUser: User;
    password: string;
  } | null>(null);
  const [copiedSlip, setCopiedSlip] = useState(false);

  // Governance Controls Modal State
  const [editingTenant, setEditingTenant] = useState<SaaSTenant | null>(null);
  const [govStatus, setGovStatus] = useState<TenantStatus>('active');
  const [govPlanId, setGovPlanId] = useState<string>('ai_enterprise');
  const [govTrialEndsAt, setGovTrialEndsAt] = useState<string>('');
  const [govGraceEndsAt, setGovGraceEndsAt] = useState<string>('');
  const [govSubExpiresAt, setGovSubExpiresAt] = useState<string>('');
  const [govMaxStudents, setGovMaxStudents] = useState<string>('');
  const [govMaxTeachers, setGovMaxTeachers] = useState<string>('');
  const [govAiQuota, setGovAiQuota] = useState<string>('');
  const [govModules, setGovModules] = useState<Partial<Record<SaaSModuleKey, boolean>>>({});
  const [isSavingGov, setIsSavingGov] = useState(false);

  const { data: tenants = [], isLoading: tenantsLoading } = useQuery({
    queryKey: ['saas-tenants'],
    queryFn: fetchAllSaasTenants,
  });

  const { data: plans = [] } = useQuery({
    queryKey: ['saas-plans'],
    queryFn: fetchSaasPlans,
  });

  const effectivePlans = useMemo(
    () => (plans.length > 0 ? plans : getDefaultSaasPlans()),
    [plans]
  );

  const planNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of effectivePlans) {
      map.set(p.id, p.name);
    }
    return map;
  }, [effectivePlans]);

  const planLookupMap = useMemo(() => {
    const map = new Map<string, (typeof effectivePlans)[number]>();
    for (const p of effectivePlans) {
      map.set(p.id, p);
    }
    return map;
  }, [effectivePlans]);

  // Auto-open Onboard / Governance Modal & sync ?status= / ?plan= / ?tenant= filters
  useEffect(() => {
    const statusParam = searchParams.get('status') as FilterTab | null;
    if (statusParam && VALID_FILTER_TABS.includes(statusParam)) {
      setStatusFilter(statusParam);
    }
    const planParam = searchParams.get('plan');
    if (planParam !== null) {
      setPlanFilter(planParam || 'all');
    }

    let changed = false;
    const next = new URLSearchParams(searchParams);

    if (searchParams.get('action') === 'onboard') {
      setIsOnboardOpen(true);
      next.delete('action');
      changed = true;
    }

    const tenantParam = searchParams.get('tenant');
    if (tenantParam && tenants.length > 0) {
      const target = tenants.find(
        (t) => t.id === tenantParam || t.schoolCode.toLowerCase() === tenantParam.toLowerCase()
      );
      if (target) {
        openGovernanceModal(target);
      }
      next.delete('tenant');
      changed = true;
    }

    if (changed) {
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, tenants]);

  const handleStatusTabChange = (tab: FilterTab) => {
    setStatusFilter(tab);
    const next = new URLSearchParams(searchParams);
    if (tab === 'all') {
      next.delete('status');
    } else {
      next.set('status', tab);
    }
    setSearchParams(next, { replace: true });
  };

  const handlePlanFilterChange = (nextPlan: string) => {
    setPlanFilter(nextPlan);
    const next = new URLSearchParams(searchParams);
    if (nextPlan === 'all') {
      next.delete('plan');
    } else {
      next.set('plan', nextPlan);
    }
    setSearchParams(next, { replace: true });
  };

  const getTenantQuotaStats = (tenant: SaaSTenant) => {
    const plan = planLookupMap.get(tenant.planId);
    const tier = SAAS_TIERS[tenant.planId as SaaSTierId];
    const monthlyPricePkr = plan?.monthlyPricePkr ?? tier?.monthlyPricePkr ?? 0;
    const maxStudents = Number(
      tenant.quotaOverrides?.maxStudents ?? plan?.maxStudents ?? tier?.maxStudents ?? 500
    );
    const localQuota = checkTenantQuota('students', tenant.id);
    const meta = (tenant.metadata || {}) as Record<string, unknown>;
    const currentStudents = Number(meta.activeStudents ?? meta.studentCount ?? localQuota.current) || 0;
    const studentPct = maxStudents > 0 ? Math.min(100, Math.round((currentStudents / maxStudents) * 100)) : 0;

    const aiQuota = Number(
      tenant.quotaOverrides?.aiMonthlyCallQuota ?? plan?.aiMonthlyCallQuota ?? tier?.aiMonthlyCallQuota ?? 200
    );
    const aiUsed = Number(tenant.aiCallsThisMonth || 0);
    const aiPct = aiQuota > 0 ? Math.min(100, Math.round((aiUsed / aiQuota) * 100)) : 0;

    return {
      monthlyPricePkr,
      currentStudents,
      maxStudents,
      studentPct,
      aiUsed,
      aiQuota,
      aiPct,
    };
  };

  const statusCounts = useMemo(() => {
    const effective = tenants.map((t) => getEffectiveTenantStatus(t));
    return {
      all: tenants.length,
      active: effective.filter((s) => s === 'active').length,
      trial: effective.filter((s) => s === 'trial').length,
      grace_period: effective.filter((s) => s === 'grace_period').length,
      suspended: effective.filter((s) => s === 'suspended').length,
      archived: effective.filter((s) => s === 'archived').length,
    };
  }, [tenants]);

  const filteredTenants = useMemo(() => {
    const baseFiltered = tenants.filter((tenant) => {
      if (statusFilter !== 'all' && getEffectiveTenantStatus(tenant) !== statusFilter) {
        return false;
      }
      if (planFilter !== 'all' && tenant.planId !== planFilter) {
        return false;
      }
      return true;
    });

    const sorted = [...baseFiltered].sort((a, b) => {
      if (sortBy === 'name_asc') {
        return (a.schoolName || a.schoolCode).localeCompare(b.schoolName || b.schoolCode);
      }
      if (sortBy === 'ai_desc') {
        return (Number(b.aiCallsThisMonth) || 0) - (Number(a.aiCallsThisMonth) || 0);
      }
      if (sortBy === 'students_desc') {
        return getTenantQuotaStats(b).currentStudents - getTenantQuotaStats(a).currentStudents;
      }
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    if (!searchQuery.trim()) return sorted;
    return smartSearchFilter(sorted, searchQuery, (tenant) => [
      { value: tenant.schoolName, weight: 1.4 },
      { value: tenant.schoolCode, weight: 1.5, isId: true },
      { value: tenant.id, weight: 1.3, isId: true },
      { value: tenant.email, weight: 1.1 },
      { value: tenant.phone, weight: 1.25, isPhone: true },
      { value: planNameMap.get(tenant.planId) || tenant.planId, weight: 1.1 },
    ]);
  }, [tenants, statusFilter, planFilter, searchQuery, planNameMap, sortBy]);

  const resetOnboardForm = () => {
    setSchoolName('');
    setSchoolCode('');
    setCodeManuallyEdited(false);
    setPlanId('finance_pro');
    setCampusStatus('active');
    setAdminName('');
    setAdminEmail('');
    setAdminPassword(generateTempPassword());
    setIsCustomAdminPassword(false);
    setShowPassword(false);
    setCampusPhone('');
    setCampusAddress('');
    setAcademicYear('2026-2027');
    setOnboardResult(null);
    setCopiedSlip(false);
  };

  const openOnboardModal = () => {
    resetOnboardForm();
    setIsOnboardOpen(true);
  };

  const handleSchoolNameChange = (val: string) => {
    setSchoolName(val);
    if (!codeManuallyEdited) {
      setSchoolCode(generateSchoolCodeSuggestion(val));
    }
  };

  const handleOnboardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schoolName.trim() || !schoolCode.trim() || !adminName.trim() || !adminEmail.trim() || !adminPassword) {
      toast.error('Please fill all required campus and Root Admin fields.');
      return;
    }

    const cleanAdminPassword = adminPassword.trim();
    const passCheck = validatePasswordStrength(cleanAdminPassword, 'password');
    if (!passCheck.valid) {
      toast.error(passCheck.reason || 'Admin password must be at least 6 characters long.');
      return;
    }

    setIsOnboarding(true);
    try {
      const trialEnd =
        campusStatus === 'trial'
          ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
          : null;
      const { tenant, adminUser } = await onboardNewSchool({
        schoolName: schoolName.trim(),
        schoolCode: schoolCode.trim(),
        planId,
        status: campusStatus,
        trialEndsAt: trialEnd,
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim(),
        adminPassword: cleanAdminPassword,
        address: campusAddress.trim(),
        phone: formatPkPhone(campusPhone),
        academicYear: academicYear.trim() || '2026-2027',
      });

      let finalAdminUser = adminUser;
      if (isCustomAdminPassword && adminUser.mustChangePassword) {
        finalAdminUser = reactiveStore.mutate(
          'users',
          'UPDATE',
          { ...adminUser, mustChangePassword: false },
          { superadminContext: true }
        );
      }

      await queryClient.invalidateQueries({ queryKey: ['saas-tenants'] });
      setOnboardResult({ tenant, adminUser: finalAdminUser, password: cleanAdminPassword });
      toast.success(`Campus "${tenant.schoolName}" onboarded successfully!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to onboard campus.');
    } finally {
      setIsOnboarding(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!onboardResult) return;
    const { tenant, adminUser, password } = onboardResult;
    const slipText = [
      'BLS SCHOOL SAAS — CAMPUS CREDENTIALS SLIP',
      `School Name: ${tenant.schoolName}`,
      `School Code: ${tenant.schoolCode}`,
      `Tenant ID: ${tenant.id}`,
      `Plan Tier: ${planNameMap.get(tenant.planId) || tenant.planId}`,
      `Status: ${STATUS_LABEL_MAP[tenant.status] || tenant.status}`,
      `Root Admin Name: ${adminUser.name}`,
      `Login School ID: ${adminUser.schoolId}`,
      `Admin Email: ${adminUser.email}`,
      `Temporary Password: ${password}`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(slipText);
      setCopiedSlip(true);
      toast.success('Credentials slip copied to clipboard!');
      setTimeout(() => setCopiedSlip(false), 2500);
    } catch {
      toast.error('Clipboard access unavailable. Please copy manually.');
    }
  };

  const openGovernanceModal = (tenant: SaaSTenant) => {
    setEditingTenant(tenant);
    setGovStatus(tenant.status);
    setGovPlanId(tenant.planId);
    setGovTrialEndsAt(toDateInputValue(tenant.trialEndsAt));
    setGovGraceEndsAt(toDateInputValue(tenant.graceEndsAt));
    setGovSubExpiresAt(toDateInputValue(tenant.subscriptionExpiresAt));
    setGovMaxStudents(
      tenant.quotaOverrides?.maxStudents !== undefined
        ? String(tenant.quotaOverrides.maxStudents)
        : ''
    );
    setGovMaxTeachers(
      tenant.quotaOverrides?.maxTeachers !== undefined
        ? String(tenant.quotaOverrides.maxTeachers)
        : ''
    );
    setGovAiQuota(
      tenant.quotaOverrides?.aiMonthlyCallQuota !== undefined
        ? String(tenant.quotaOverrides.aiMonthlyCallQuota)
        : ''
    );

    const planDefaults =
      effectivePlans.find((p) => p.id === tenant.planId)?.defaultModules || {};
    const mergedModules: Partial<Record<SaaSModuleKey, boolean>> = {};
    for (const def of MODULE_DEFINITIONS) {
      const explicit = tenant.enabledModules?.[def.key];
      mergedModules[def.key] =
        typeof explicit === 'boolean'
          ? explicit
          : typeof planDefaults[def.key] === 'boolean'
            ? Boolean(planDefaults[def.key])
            : true;
    }
    setGovModules(mergedModules);
  };

  const handleSaveGovernance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTenant) return;

    setIsSavingGov(true);
    try {
      const quotaOverrides: SaaSTenant['quotaOverrides'] = {
        ...editingTenant.quotaOverrides,
      };
      if (govMaxStudents.trim() !== '') {
        quotaOverrides.maxStudents = Math.max(0, Number(govMaxStudents));
      } else {
        delete quotaOverrides.maxStudents;
      }
      if (govMaxTeachers.trim() !== '') {
        quotaOverrides.maxTeachers = Math.max(0, Number(govMaxTeachers));
      } else {
        delete quotaOverrides.maxTeachers;
      }
      if (govAiQuota.trim() !== '') {
        quotaOverrides.aiMonthlyCallQuota = Math.max(0, Number(govAiQuota));
      } else {
        delete quotaOverrides.aiMonthlyCallQuota;
      }

      await upsertSaasTenant(
        {
          ...editingTenant,
          status: govStatus,
          planId: govPlanId,
          trialEndsAt: fromDateInputValue(govTrialEndsAt, editingTenant.trialEndsAt),
          graceEndsAt: fromDateInputValue(govGraceEndsAt, editingTenant.graceEndsAt),
          subscriptionExpiresAt: fromDateInputValue(
            govSubExpiresAt,
            editingTenant.subscriptionExpiresAt
          ),
          quotaOverrides,
          enabledModules: govModules,
          cloudSyncMode:
            govPlanId === 'campus_offline'
              ? 'lan_only'
              : editingTenant.cloudSyncMode || 'saas_postgres_gateway',
        },
        { throwOnCloudError: true }
      );

      await queryClient.invalidateQueries({ queryKey: ['saas-tenants'] });
      toast.success(`Governance settings saved for ${editingTenant.schoolName}.`);
      setEditingTenant(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update campus governance.');
    } finally {
      setIsSavingGov(false);
    }
  };

  const handleImpersonate = async (tenant: SaaSTenant) => {
    setImpersonatingId(tenant.id);
    try {
      await impersonateTenant(tenant.id);
      toast.success(`Switched workspace to ${tenant.schoolName} (${tenant.schoolCode})`);
      navigate('/admin/dashboard');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to impersonate campus.');
    } finally {
      setImpersonatingId(null);
    }
  };

  const handleQuickStatusUpdate = async (tenant: SaaSTenant, nextStatus: TenantStatus) => {
    setBusyStatusId(tenant.id);
    try {
      await updateTenantStatus(tenant.id, nextStatus);
      await queryClient.invalidateQueries({ queryKey: ['saas-tenants'] });
      toast.success(`${tenant.schoolName || tenant.schoolCode} marked ${STATUS_LABEL_MAP[nextStatus]}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update campus status.');
    } finally {
      setBusyStatusId(null);
    }
  };

  const handleCopySchoolCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(`Copied school code: ${code}`);
    } catch {
      toast.error('Clipboard access unavailable.');
    }
  };

  const handleExportTenantsCsv = () => {
    if (filteredTenants.length === 0) {
      toast.info('No campuses match the active filters to export.');
      return;
    }
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'School Name',
      'School Code',
      'Plan',
      'Monthly PKR',
      'Status',
      'Students',
      'Max Students',
      'AI Calls',
      'AI Quota',
      'Email',
      'Phone',
      'Academic Year',
    ];
    const rows = filteredTenants.map((t) => {
      const q = getTenantQuotaStats(t);
      const effectiveStatus = getEffectiveTenantStatus(t);
      return [
        t.schoolName || t.schoolCode,
        t.schoolCode,
        planNameMap.get(t.planId) || t.planId,
        q.monthlyPricePkr,
        STATUS_LABEL_MAP[effectiveStatus] || effectiveStatus,
        q.currentStudents,
        q.maxStudents,
        q.aiUsed,
        q.aiQuota,
        t.email || '',
        t.phone || '',
        t.academicYear || '',
      ]
        .map(esc)
        .join(',');
    });
    const blob = new Blob(['\uFEFF' + [headers.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bls_saas_tenants_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(`Exported ${filteredTenants.length} campus record(s) to CSV.`);
  };

  const renderTenantRowMenu = (tenant: SaaSTenant) => {
    const effectiveStatus = getEffectiveTenantStatus(tenant);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            disabled={busyStatusId === tenant.id}
            onClick={(e) => e.stopPropagation()}
            aria-label={`More actions for ${tenant.schoolName || tenant.schoolCode}`}
            className="min-h-[44px] h-11 w-11 p-0 rounded-xl border-slate-200 dark:border-slate-700 shrink-0"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
          {effectiveStatus !== 'active' && (
            <DropdownMenuItem
              onClick={() => void handleQuickStatusUpdate(tenant, 'active')}
              className="gap-2 cursor-pointer text-emerald-600 dark:text-emerald-400 font-medium"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>Activate</span>
            </DropdownMenuItem>
          )}
          {effectiveStatus !== 'suspended' && (
            <DropdownMenuItem
              onClick={() => setConfirmSuspendTenant(tenant)}
              className="gap-2 cursor-pointer text-rose-600 dark:text-rose-400 font-medium"
            >
              <Ban className="h-4 w-4" />
              <span>Suspend</span>
            </DropdownMenuItem>
          )}
        <DropdownMenuItem
          onClick={() => navigate(`/superadmin/plans?tab=invoices&createFor=${encodeURIComponent(tenant.id)}`)}
          className="gap-2 cursor-pointer"
        >
          <ReceiptText className="h-4 w-4" />
          <span>Create Invoice</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => void handleCopySchoolCode(tenant.schoolCode)}
          className="gap-2 cursor-pointer"
        >
          <Copy className="h-4 w-4" />
          <span>Copy School Code</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => openGovernanceModal(tenant)}
          className="gap-2 cursor-pointer"
        >
          <SlidersHorizontal className="h-4 w-4" />
          <span>Governance</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    );
  };

  const columns: Column<SaaSTenant>[] = [
    {
      header: 'School & Code',
      accessorKey: 'schoolName',
      sortable: true,
      cell: (row) => (
        <div className="min-w-0 md:min-w-[180px] max-w-full md:max-w-[260px]">
          <p className="font-bold text-slate-900 dark:text-white truncate">{row.schoolName || row.schoolCode}</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            Code: <span className="font-semibold text-indigo-600 dark:text-indigo-400">{row.schoolCode}</span> • {row.academicYear}
          </p>
        </div>
      ),
    },
    {
      header: 'Plan Tier',
      accessorKey: 'planId',
      sortable: true,
      cell: (row) => {
        const q = getTenantQuotaStats(row);
        return (
          <div className="space-y-0.5 whitespace-nowrap">
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold">
              {planNameMap.get(row.planId) || row.planId}
            </span>
            <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 tabular-nums pl-0.5">
              PKR {q.monthlyPricePkr.toLocaleString()}/mo
            </p>
          </div>
        );
      },
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => {
        const countdown = getCountdownBadge(row);
        const effectiveStatus = getEffectiveTenantStatus(row);
        return (
          <div className="space-y-1">
            <span
              className={cn(
                'inline-flex items-center px-2.5 py-1 rounded-lg border text-xs font-bold whitespace-nowrap',
                STATUS_BADGE_MAP[effectiveStatus]
              )}
            >
              {STATUS_LABEL_MAP[effectiveStatus] || effectiveStatus}
            </span>
            {countdown && (
              <p
                className={cn(
                  'inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap',
                  countdown.urgent
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                )}
              >
                <Clock className="h-3 w-3 shrink-0" />
                {countdown.label}
              </p>
            )}
          </div>
        );
      },
    },
    {
      header: 'Student & AI Quotas',
      accessorKey: 'aiCallsThisMonth',
      sortable: true,
      cell: (row) => {
        const q = getTenantQuotaStats(row);
        return (
          <div className="min-w-[155px] space-y-2 text-[11px] tabular-nums">
            <div>
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <span className="text-slate-500 dark:text-slate-400 font-medium">Students</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {q.currentStudents}/{q.maxStudents}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    q.studentPct >= 85 ? 'bg-rose-500' : 'bg-indigo-500'
                  )}
                  style={{ width: `${q.studentPct}%` }}
                />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <span className="text-slate-500 dark:text-slate-400 font-medium">AI Calls</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {q.aiUsed}/{q.aiQuota}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    q.aiPct >= 85 ? 'bg-amber-500' : 'bg-violet-500'
                  )}
                  style={{ width: `${q.aiPct}%` }}
                />
              </div>
            </div>
          </div>
        );
      },
    },
    {
      header: 'Contact',
      accessorKey: 'email',
      cell: (row) => (
        <div className="min-w-0 md:min-w-[140px] max-w-full md:max-w-[200px] text-[11px] text-slate-500 dark:text-slate-400">
          <p className="truncate">{row.email || '—'}</p>
          <p className="truncate">{row.phone || '—'}</p>
        </div>
      ),
    },
    {
      header: 'Actions',
      cell: (row) => (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            onClick={(e) => {
              e.stopPropagation();
              openGovernanceModal(row);
            }}
            className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5 shrink-0" />
            Governance
          </Button>
          <Button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleImpersonate(row);
            }}
            disabled={impersonatingId === row.id}
            className="min-h-[44px] h-auto py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
          >
            <ExternalLink className="h-3.5 w-3.5 mr-1.5 shrink-0" />
            {impersonatingId === row.id ? 'Opening...' : 'View as School'}
          </Button>
          {renderTenantRowMenu(row)}
        </div>
      ),
    },
  ];

  const renderTenantCard = (tenant: SaaSTenant) => {
    const q = getTenantQuotaStats(tenant);
    const countdown = getCountdownBadge(tenant);
    const effectiveStatus = getEffectiveTenantStatus(tenant);
    const enabledCount = MODULE_DEFINITIONS.filter(
      (m) => tenant.enabledModules?.[m.key] !== false
    ).length;

    return (
      <div
        key={tenant.id}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4 min-w-0"
      >
        <div className="space-y-3 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 text-[11px] font-bold">
                  {tenant.schoolCode}
                </span>
                <span
                  className={cn(
                    'px-2 py-0.5 rounded-md border text-[11px] font-bold',
                    STATUS_BADGE_MAP[effectiveStatus]
                  )}
                >
                  {STATUS_LABEL_MAP[effectiveStatus] || effectiveStatus}
                </span>
                {countdown && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold',
                      countdown.urgent
                        ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                        : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                    )}
                  >
                    <Clock className="h-3 w-3 shrink-0" />
                    {countdown.label}
                  </span>
                )}
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white mt-2 break-words">
                {tenant.schoolName || tenant.schoolCode}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                {planNameMap.get(tenant.planId) || tenant.planId}{' '}
                <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  (PKR {q.monthlyPricePkr.toLocaleString()}/mo)
                </span>{' '}
                • AY {tenant.academicYear}
              </p>
            </div>
            {renderTenantRowMenu(tenant)}
          </div>

          <div className="space-y-2.5 text-xs bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 border border-slate-100 dark:border-slate-800 tabular-nums">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                  <GraduationCap className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                  Students
                </span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {q.currentStudents.toLocaleString()} / {q.maxStudents.toLocaleString()} ({q.studentPct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    q.studentPct >= 85 ? 'bg-rose-500' : 'bg-indigo-500'
                  )}
                  style={{ width: `${q.studentPct}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                  <Cpu className="h-3.5 w-3.5 text-violet-500 shrink-0" />
                  AI Calls / Mo
                </span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {q.aiUsed.toLocaleString()} / {q.aiQuota.toLocaleString()} ({q.aiPct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    q.aiPct >= 85 ? 'bg-amber-500' : 'bg-violet-500'
                  )}
                  style={{ width: `${q.aiPct}%` }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
              <span className="text-slate-500 dark:text-slate-400 font-semibold">Active Modules</span>
              <span className="font-bold text-slate-800 dark:text-slate-100">
                {enabledCount} / {MODULE_DEFINITIONS.length} enabled
              </span>
            </div>
          </div>

          <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
            {tenant.email && (
              <p className="flex items-center gap-1.5 min-w-0">
                <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{tenant.email}</span>
              </p>
            )}
            {tenant.phone && (
              <p className="flex items-center gap-1.5 min-w-0">
                <Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{tenant.phone}</span>
              </p>
            )}
            {tenant.address && (
              <p className="flex items-center gap-1.5 min-w-0">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{tenant.address}</span>
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <Button
            type="button"
            variant="outline"
            onClick={() => openGovernanceModal(tenant)}
            className="min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 px-2.5 whitespace-normal text-center"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5 shrink-0" />
            <span>Governance</span>
          </Button>
          <Button
            type="button"
            onClick={() => handleImpersonate(tenant)}
            disabled={impersonatingId === tenant.id}
            className="min-h-[44px] h-auto py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-2.5 whitespace-normal text-center"
          >
            <ExternalLink className="h-3.5 w-3.5 mr-1.5 shrink-0" />
            <span>{impersonatingId === tenant.id ? 'Opening...' : 'View as School'}</span>
          </Button>
        </div>
      </div>
    );
  };

  if (tenantsLoading) {
    return (
      <div className="space-y-6 pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <Skeleton className="h-14 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-48 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-16 min-w-0">
      {/* Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="space-y-0.5 min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Schools
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Onboard campuses, manage quotas, or impersonate admins.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => queryClient.invalidateQueries({ queryKey: ['saas-tenants'] })}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <RefreshCw className="h-4 w-4 mr-1.5 shrink-0" />
              Sync
            </Button>
            <Button
              type="button"
              onClick={openOnboardModal}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm"
            >
              <Plus className="h-4 w-4 mr-1.5 shrink-0" />
              Onboard New School
            </Button>
          </div>
        </div>
      </div>

      {/* Search + Sort + Plan Filter + Export + View Switcher */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-2.5 items-stretch lg:items-center justify-between">
          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search school name, code, phone, email, or plan..."
            ariaLabel="Search schools"
            enableShortcut
            showResultCount
            resultCount={filteredTenants.length}
            totalCount={tenants.length}
            className="flex-1 min-w-0"
          />

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by plan tier"
              value={planFilter}
              onChange={(e) => handlePlanFilterChange(e.target.value)}
              className="min-h-[44px] h-11 px-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">Plan: All Tiers</option>
              {effectivePlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Sort schools"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="min-h-[44px] h-11 px-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="newest">Sort: Newest</option>
              <option value="name_asc">Sort: Name (A–Z)</option>
              <option value="students_desc">Sort: Students (High–Low)</option>
              <option value="ai_desc">Sort: AI Usage (High–Low)</option>
            </select>

            <Button
              type="button"
              variant="outline"
              onClick={handleExportTenantsCsv}
              className="min-h-[44px] h-11 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 shrink-0"
            >
              <Download className="h-4 w-4 mr-1.5 text-slate-500 dark:text-slate-400 shrink-0" />
              Export CSV
            </Button>

            <div className="hidden md:flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                  viewMode === 'cards'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                Cards
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                  viewMode === 'table'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                )}
              >
                <TableIcon className="h-3.5 w-3.5" />
                Table
              </button>
            </div>
          </div>
        </div>

        {/* Status Filter Tabs (wrapping cleanly at 360px) */}
        <div className="flex flex-wrap gap-2">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.id;
            const count = statusCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleStatusTabChange(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all',
                  active
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-md text-[10px] font-bold',
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Directory Content: Cards or DataTable */}
      {viewMode === 'cards' ? (
        filteredTenants.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <EmptyState
              icon={Building2}
              title="No Campuses Match Filter"
              description="Adjust your search query or onboard a new school campus to get started."
              action={
                <Button
                  type="button"
                  onClick={openOnboardModal}
                  className="min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4"
                >
                  <Plus className="h-4 w-4 mr-1.5" />
                  Onboard New School
                </Button>
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredTenants.map((tenant) => renderTenantCard(tenant))}
          </div>
        )
      ) : (
        <DataTable
          data={filteredTenants}
          columns={columns}
          hideToolbar
          exportFilename="bls_saas_tenants"
          pageSize={10}
          mobileCardRender={(row) => renderTenantCard(row)}
          emptyState={
            <EmptyState
              icon={Building2}
              title="No Campuses Found"
              description="Adjust your filters or onboard a new school campus."
            />
          }
        />
      )}

      {/* Onboard New School Modal */}
      <AppModal
        isOpen={isOnboardOpen}
        onClose={() => setIsOnboardOpen(false)}
        title={onboardResult ? 'Campus Onboarding Complete' : 'Onboard New School Campus'}
        subtitle={
          onboardResult
            ? 'Share this credentials slip securely with the campus Root Admin.'
            : 'Provision isolated tenant workspace, quota plan, and Root Admin account.'
        }
        maxWidth="xl"
      >
        {onboardResult ? (
          <div className="space-y-5">
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-bold text-sm">
                <ShieldCheck className="h-5 w-5 shrink-0" />
                <span>Onboarding Credentials Slip</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">School Name</span>
                  <span className="font-bold text-slate-900 dark:text-white break-words">
                    {onboardResult.tenant.schoolName}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">School Code / Tenant ID</span>
                  <span className="font-bold text-indigo-600 dark:text-indigo-400 break-all">
                    {onboardResult.tenant.schoolCode} ({onboardResult.tenant.id})
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Root Admin Login ID</span>
                  <span className="font-bold text-slate-900 dark:text-white">
                    {onboardResult.adminUser.schoolId}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Admin Email</span>
                  <span className="font-bold text-slate-900 dark:text-white break-all">
                    {onboardResult.adminUser.email}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-100 dark:border-slate-800 sm:col-span-2">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Temporary Password</span>
                  <span className="font-mono font-bold text-sm text-slate-900 dark:text-white select-all">
                    {onboardResult.password}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={handleCopyCredentials}
                className="min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                {copiedSlip ? <Check className="h-4 w-4 mr-1.5 text-emerald-500 shrink-0" /> : <Copy className="h-4 w-4 mr-1.5 shrink-0" />}
                {copiedSlip ? 'Copied!' : 'Copy Credentials'}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const t = onboardResult.tenant;
                  setIsOnboardOpen(false);
                  void handleImpersonate(t);
                }}
                className="min-h-[44px] h-auto py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <ExternalLink className="h-4 w-4 mr-1.5 shrink-0" />
                View as School
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsOnboardOpen(false)}
                className="min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleOnboardSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="form-label" htmlFor="onboard-school-name">
                  School Name *
                </label>
                <input
                  id="onboard-school-name"
                  type="text"
                  required
                  value={schoolName}
                  onChange={(e) => handleSchoolNameChange(e.target.value)}
                  placeholder="e.g. Beacon Light School (Mianwali)"
                  className="form-input"
                />
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-school-code">
                  Unique School Code *
                </label>
                <input
                  id="onboard-school-code"
                  type="text"
                  required
                  value={schoolCode}
                  onChange={(e) => {
                    setCodeManuallyEdited(true);
                    setSchoolCode(e.target.value.toUpperCase());
                  }}
                  placeholder="e.g. BLS-MIANWALI"
                  className="form-input uppercase"
                />
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-academic-year">
                  Academic Year
                </label>
                <div className="relative">
                  <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                  <input
                    id="onboard-academic-year"
                    type="text"
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    placeholder="2026-2027"
                    className="form-input pl-10"
                  />
                </div>
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-plan">
                  Plan Tier *
                </label>
                <select
                  id="onboard-plan"
                  value={planId}
                  onChange={(e) => setPlanId(e.target.value)}
                  className="form-select"
                >
                  {effectivePlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} (PKR {p.monthlyPricePkr.toLocaleString()}/mo)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-status">
                  Initial Campus Status *
                </label>
                <select
                  id="onboard-status"
                  value={campusStatus}
                  onChange={(e) => setCampusStatus(e.target.value as 'active' | 'trial')}
                  className="form-select"
                >
                  <option value="active">Active (Full Access)</option>
                  <option value="trial">Trial (14-Day Evaluation)</option>
                </select>
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-admin-name">
                  Root Admin Name *
                </label>
                <input
                  id="onboard-admin-name"
                  type="text"
                  required
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="Principal / Owner Name"
                  className="form-input"
                />
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-admin-email">
                  Root Admin Email *
                </label>
                <input
                  id="onboard-admin-email"
                  type="email"
                  required
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@campus.edu.pk"
                  className="form-input"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="form-label" htmlFor="onboard-admin-password">
                  Temporary Password *
                </label>
                <div className="flex flex-col min-[380px]:flex-row gap-2">
                  <div className="relative flex-1 min-w-0">
                    <input
                      id="onboard-admin-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={adminPassword}
                      onChange={(e) => {
                        setAdminPassword(e.target.value);
                        setIsCustomAdminPassword(true);
                      }}
                      className="form-input pr-12 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-0.5 top-1/2 -translate-y-1/2 h-11 w-11 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setAdminPassword(generateTempPassword());
                      setIsCustomAdminPassword(false);
                    }}
                    className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl text-xs font-semibold shrink-0 border-slate-200 dark:border-slate-700"
                  >
                    <KeyRound className="h-3.5 w-3.5 mr-1 shrink-0" />
                    Generate
                  </Button>
                </div>
                {adminPassword.trim().length > 0 && !validatePasswordStrength(adminPassword.trim(), 'password').valid && (
                  <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    {validatePasswordStrength(adminPassword.trim(), 'password').reason}
                  </p>
                )}
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-phone">
                  Campus Phone
                </label>
                <input
                  id="onboard-phone"
                  type="tel"
                  inputMode="tel"
                  value={campusPhone}
                  onChange={(e) => setCampusPhone(formatPkPhoneInput(e.target.value))}
                  onBlur={() => setCampusPhone((prev) => formatPkPhone(prev))}
                  placeholder="+923001234567"
                  className="form-input font-mono"
                />
              </div>

              <div>
                <label className="form-label" htmlFor="onboard-address">
                  Campus Address
                </label>
                <input
                  id="onboard-address"
                  type="text"
                  value={campusAddress}
                  onChange={(e) => setCampusAddress(e.target.value)}
                  placeholder="City, District"
                  className="form-input"
                />
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsOnboardOpen(false)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isOnboarding}
                className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                {isOnboarding ? 'Provisioning Campus...' : 'Provision Campus & Admin'}
              </Button>
            </div>
          </form>
        )}
      </AppModal>

      {/* Per-Tenant Governance Controls Modal */}
      <AppModal
        isOpen={Boolean(editingTenant)}
        onClose={() => setEditingTenant(null)}
        title={editingTenant ? `Governance: ${editingTenant.schoolName || editingTenant.schoolCode}` : 'Campus Governance'}
        subtitle={editingTenant ? `Code: ${editingTenant.schoolCode} • Tenant ID: ${editingTenant.id}` : undefined}
        maxWidth="2xl"
      >
        {editingTenant && (
          <form onSubmit={handleSaveGovernance} className="space-y-5">
            {/* Lifecycle & Plan */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="form-label" htmlFor="gov-status">
                  Lifecycle Status
                </label>
                <select
                  id="gov-status"
                  value={govStatus}
                  onChange={(e) => setGovStatus(e.target.value as TenantStatus)}
                  className="form-select"
                >
                  <option value="active">Active</option>
                  <option value="trial">Trial</option>
                  <option value="grace_period">Grace Period</option>
                  <option value="suspended">Suspended</option>
                  <option value="archived">Archived</option>
                </select>
              </div>

              <div>
                <label className="form-label" htmlFor="gov-plan">
                  Subscription Plan Tier
                </label>
                <select
                  id="gov-plan"
                  value={govPlanId}
                  onChange={(e) => setGovPlanId(e.target.value)}
                  className="form-select"
                >
                  {effectivePlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} (PKR {p.monthlyPricePkr.toLocaleString()}/mo)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Lifecycle Expiration Dates */}
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Lifecycle &amp; Subscription Expiration Dates
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="form-label" htmlFor="gov-trial-ends">
                    Trial Ends At
                  </label>
                  <input
                    id="gov-trial-ends"
                    type="date"
                    value={govTrialEndsAt}
                    onChange={(e) => setGovTrialEndsAt(e.target.value)}
                    className="form-input"
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="gov-grace-ends">
                    Grace Ends At
                  </label>
                  <input
                    id="gov-grace-ends"
                    type="date"
                    value={govGraceEndsAt}
                    onChange={(e) => setGovGraceEndsAt(e.target.value)}
                    className="form-input"
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="gov-sub-expires">
                    Subscription Expires At
                  </label>
                  <input
                    id="gov-sub-expires"
                    type="date"
                    value={govSubExpiresAt}
                    onChange={(e) => setGovSubExpiresAt(e.target.value)}
                    className="form-input"
                  />
                </div>
              </div>
            </div>

            {/* Quota Overrides */}
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Custom Quota Overrides (leave blank to use plan default)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="form-label" htmlFor="gov-max-students">
                    Max Students
                  </label>
                  <input
                    id="gov-max-students"
                    type="number"
                    min={0}
                    value={govMaxStudents}
                    onChange={(e) => setGovMaxStudents(e.target.value)}
                    placeholder="Plan default"
                    className="form-input"
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="gov-max-teachers">
                    Max Teachers
                  </label>
                  <input
                    id="gov-max-teachers"
                    type="number"
                    min={0}
                    value={govMaxTeachers}
                    onChange={(e) => setGovMaxTeachers(e.target.value)}
                    placeholder="Plan default"
                    className="form-input"
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="gov-ai-quota">
                    AI Calls / Month
                  </label>
                  <input
                    id="gov-ai-quota"
                    type="number"
                    min={0}
                    value={govAiQuota}
                    onChange={(e) => setGovAiQuota(e.target.value)}
                    placeholder="Plan default"
                    className="form-input"
                  />
                </div>
              </div>
            </div>

            {/* Module Feature Toggles */}
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                Module Feature Toggles (8 SaaS Modules)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {MODULE_DEFINITIONS.map((mod) => {
                  const checked = Boolean(govModules[mod.key]);
                  return (
                    <label
                      key={mod.key}
                      className="flex items-center justify-between gap-3 p-3 min-h-[56px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer hover:bg-slate-100/70 dark:hover:bg-slate-800 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {mod.label}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {mod.description}
                        </p>
                      </div>
                      <Switch
                        checked={checked}
                        onCheckedChange={(val) =>
                          setGovModules((prev) => ({ ...prev, [mod.key]: val }))
                        }
                        aria-label={`Toggle ${mod.label}`}
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Footer */}
            <div className="flex flex-col-reverse sm:flex-row justify-between items-stretch sm:items-center gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const target = editingTenant;
                  setEditingTenant(null);
                  void handleImpersonate(target);
                }}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-400"
              >
                <ExternalLink className="h-4 w-4 mr-1.5 shrink-0" />
                View as School
              </Button>

              <div className="flex flex-col-reverse sm:flex-row gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditingTenant(null)}
                  className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={isSavingGov}
                  className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
                >
                  {isSavingGov ? 'Saving...' : 'Save Governance Rules'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </AppModal>

      {/* Confirm Campus Suspension Modal */}
      <AppModal
        isOpen={Boolean(confirmSuspendTenant)}
        onClose={() => !busyStatusId && setConfirmSuspendTenant(null)}
        title="Confirm Campus Suspension"
        subtitle={
          confirmSuspendTenant
            ? `${confirmSuspendTenant.schoolName || confirmSuspendTenant.schoolCode} (${confirmSuspendTenant.schoolCode})`
            : undefined
        }
        maxWidth="sm"
      >
        {confirmSuspendTenant && (
          <div className="space-y-4">
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Suspending <strong className="text-slate-900 dark:text-white">{confirmSuspendTenant.schoolName || confirmSuspendTenant.schoolCode}</strong> will immediately sign out active campus users and block logins and writes until reactivated.
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                disabled={busyStatusId === confirmSuspendTenant.id}
                onClick={() => setConfirmSuspendTenant(null)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busyStatusId === confirmSuspendTenant.id}
                onClick={async () => {
                  const target = confirmSuspendTenant;
                  setConfirmSuspendTenant(null);
                  await handleQuickStatusUpdate(target, 'suspended');
                }}
                className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
              >
                {busyStatusId === confirmSuspendTenant.id ? 'Suspending...' : 'Confirm Suspend'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
