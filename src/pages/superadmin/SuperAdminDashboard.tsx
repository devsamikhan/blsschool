import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { Link, useNavigate } from 'react-router-dom';
import {
  Building2,
  CreditCard,
  Cpu,
  DownloadCloud,
  Plus,
  RefreshCw,
  Rocket,
  Layers,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  ArrowUpRight,
  Smartphone,
  Monitor,
  Globe,
  TrendingUp,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { toast } from 'sonner';

import {
  checkTenantQuota,
  fetchAllSaasTenants,
  fetchSaasPlans,
  fetchSaasInvoices,
  getDefaultSaasPlans,
  SAAS_TIERS,
  type SaaSTierId,
} from '@/lib/saas/tenantManager';
import {
  fetchReleasesCatalog,
  checkForAppUpdate,
  compareSemver,
  CURRENT_APP_VERSION,
  type AppReleaseRecord,
} from '@/lib/updater/updateService';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';

const STATUS_COLORS: Record<string, string> = {
  active: '#10b981',
  trial: '#6366f1',
  grace_period: '#f59e0b',
  suspended: '#ef4444',
  archived: '#64748b',
};

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  trial: 'Trial',
  grace_period: 'Grace Period',
  suspended: 'Suspended',
  archived: 'Archived',
};

export function SuperAdminDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date>(() => new Date());
  const [isCompactChart, setIsCompactChart] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 480 : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 479px)');
    const update = () => setIsCompactChart(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const { data: tenants = [], isLoading: tenantsLoading } = useQuery({
    queryKey: ['saas-tenants'],
    queryFn: fetchAllSaasTenants,
  });

  const { data: plans = [], isLoading: plansLoading } = useQuery({
    queryKey: ['saas-plans'],
    queryFn: fetchSaasPlans,
  });

  const { data: invoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ['saas-invoices'],
    queryFn: () => fetchSaasInvoices(),
  });

  const { data: releases = [], isLoading: releasesLoading } = useQuery({
    queryKey: ['saas-releases-dashboard'],
    queryFn: () => fetchReleasesCatalog({ includeInactive: false }),
  });

  const isLoading = tenantsLoading || plansLoading || invoicesLoading || releasesLoading;

  const effectivePlans = useMemo(
    () => (plans.length > 0 ? plans : getDefaultSaasPlans()),
    [plans]
  );

  const planLookup = useMemo(() => {
    const map = new Map<string, { name: string; monthlyPricePkr: number; aiQuota: number; maxStudents: number }>();
    for (const p of effectivePlans) {
      map.set(p.id, {
        name: p.name,
        monthlyPricePkr: p.monthlyPricePkr,
        aiQuota: p.aiMonthlyCallQuota,
        maxStudents: p.maxStudents,
      });
    }
    return map;
  }, [effectivePlans]);

  const metrics = useMemo(() => {
    const activeCount = tenants.filter((t) => t.status === 'active').length;
    const trialCount = tenants.filter((t) => t.status === 'trial').length;
    const graceCount = tenants.filter((t) => t.status === 'grace_period').length;
    const suspendedCount = tenants.filter((t) => t.status === 'suspended').length;
    const archivedCount = tenants.filter((t) => t.status === 'archived').length;

    // Estimated MRR from active/grace_period campuses subscribed to paid plans
    const estimatedPlanMrrPkr = tenants.reduce((sum, tenant) => {
      if (tenant.status !== 'active' && tenant.status !== 'grace_period') return sum;
      const plan = planLookup.get(tenant.planId);
      const fallbackTier = SAAS_TIERS[tenant.planId as SaaSTierId];
      const monthly = plan?.monthlyPricePkr ?? fallbackTier?.monthlyPricePkr ?? 0;
      return sum + monthly;
    }, 0);

    const paidInvoicesTotalPkr = invoices
      .filter((inv) => inv.status === 'paid')
      .reduce((sum, inv) => sum + (Number(inv.amountPkr) || 0), 0);

    const openReceivablesPkr = invoices
      .filter((inv) => inv.status === 'pending' || inv.status === 'overdue')
      .reduce((sum, inv) => sum + (Number(inv.amountPkr) || 0), 0);

    const collectionDenominator = paidInvoicesTotalPkr + openReceivablesPkr;
    const collectionRatePct =
      collectionDenominator > 0
        ? Math.round((paidInvoicesTotalPkr / collectionDenominator) * 100)
        : 100;

    const pendingInvoicesCount = invoices.filter(
      (inv) => inv.status === 'pending' || inv.status === 'overdue'
    ).length;
    const overdueInvoicesCount = invoices.filter((inv) => inv.status === 'overdue').length;

    const totalAiCalls = tenants.reduce((sum, t) => sum + (Number(t.aiCallsThisMonth) || 0), 0);
    const totalAiQuota = tenants.reduce((sum, t) => {
      const plan = planLookup.get(t.planId);
      const fallbackTier = SAAS_TIERS[t.planId as SaaSTierId];
      const quota =
        t.quotaOverrides?.aiMonthlyCallQuota ??
        plan?.aiQuota ??
        fallbackTier?.aiMonthlyCallQuota ??
        200;
      return sum + Number(quota || 0);
    }, 0);

    const healthyCount = activeCount + trialCount;
    const healthPct =
      tenants.length > 0 ? Math.round((healthyCount / tenants.length) * 100) : 100;

    return {
      totalTenants: tenants.length,
      activeCount,
      trialCount,
      graceCount,
      suspendedCount,
      archivedCount,
      estimatedPlanMrrPkr,
      paidInvoicesTotalPkr,
      openReceivablesPkr,
      collectionRatePct,
      pendingInvoicesCount,
      overdueInvoicesCount,
      totalAiCalls,
      totalAiQuota,
      healthPct,
    };
  }, [tenants, invoices, planLookup]);

  const atRiskCampuses = useMemo(() => {
    const nowMs = Date.now();
    const dayMs = 1000 * 60 * 60 * 24;
    const alerts: Array<{
      tenant: (typeof tenants)[number];
      reasons: string[];
    }> = [];

    for (const tenant of tenants) {
      if (tenant.status === 'archived') continue;
      const plan = planLookup.get(tenant.planId);
      const fallbackTier = SAAS_TIERS[tenant.planId as SaaSTierId];
      const reasons: string[] = [];

      const maxStudents = Number(
        tenant.quotaOverrides?.maxStudents ?? plan?.maxStudents ?? fallbackTier?.maxStudents ?? 500
      );
      const localQuota = checkTenantQuota('students', tenant.id);
      const meta = (tenant.metadata || {}) as Record<string, unknown>;
      const studentCount = Number(meta.activeStudents ?? meta.studentCount ?? localQuota.current) || 0;
      const studentPct = maxStudents > 0 ? Math.round((studentCount / maxStudents) * 100) : 0;
      if (studentPct >= 85) {
        reasons.push(`Students ${studentPct}% (${studentCount}/${maxStudents})`);
      }

      const maxAi = Number(
        tenant.quotaOverrides?.aiMonthlyCallQuota ?? plan?.aiQuota ?? fallbackTier?.aiMonthlyCallQuota ?? 200
      );
      const aiUsed = Number(tenant.aiCallsThisMonth || 0);
      const aiPct = maxAi > 0 ? Math.round((aiUsed / maxAi) * 100) : 0;
      if (aiPct >= 85) {
        reasons.push(`AI ${aiPct}% (${aiUsed}/${maxAi})`);
      }

      if (tenant.status === 'trial' && tenant.trialEndsAt) {
        const daysLeft = Math.ceil((new Date(tenant.trialEndsAt).getTime() - nowMs) / dayMs);
        if (!Number.isNaN(daysLeft) && daysLeft <= 3) {
          reasons.push(daysLeft <= 0 ? 'Trial expired' : `Trial ends in ${daysLeft}d`);
        }
      }
      if (tenant.status === 'grace_period' && tenant.graceEndsAt) {
        const daysLeft = Math.ceil((new Date(tenant.graceEndsAt).getTime() - nowMs) / dayMs);
        if (!Number.isNaN(daysLeft) && daysLeft <= 3) {
          reasons.push(daysLeft <= 0 ? 'Grace expired' : `Grace ends in ${daysLeft}d`);
        }
      }

      if (reasons.length > 0) {
        alerts.push({ tenant, reasons });
      }
    }

    return alerts;
  }, [tenants, planLookup]);

  const latestReleasesByPlatform = useMemo(() => {
    const pickLatest = (platform: 'windows' | 'android' | 'pwa'): AppReleaseRecord | null => {
      const matching = releases.filter(
        (r) => r.is_active && (r.platform === platform || r.platform === 'all')
      );
      if (matching.length === 0) return null;
      return [...matching].sort((a, b) => {
        const cmp = compareSemver(b.version, a.version);
        if (cmp !== 0) return cmp;
        return (b.build_number || 0) - (a.build_number || 0);
      })[0];
    };

    return {
      windows: pickLatest('windows'),
      android: pickLatest('android'),
      pwa: pickLatest('pwa'),
    };
  }, [releases]);

  const planDistributionData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of effectivePlans) {
      counts.set(p.id, 0);
    }
    for (const t of tenants) {
      counts.set(t.planId, (counts.get(t.planId) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([planId, count]) => {
      const planName = planLookup.get(planId)?.name || planId;
      return {
        planId,
        name: planName.length > 16 ? `${planName.slice(0, 15)}…` : planName,
        fullName: planName,
        schools: count,
      };
    });
  }, [effectivePlans, tenants, planLookup]);

  const statusBreakdownData = useMemo(() => {
    const statuses: Array<keyof typeof STATUS_LABELS> = [
      'active',
      'trial',
      'grace_period',
      'suspended',
      'archived',
    ];
    return statuses
      .map((st) => ({
        key: st,
        name: STATUS_LABELS[st],
        value: tenants.filter((t) => t.status === st).length,
        color: STATUS_COLORS[st],
      }))
      .filter((item) => item.value > 0);
  }, [tenants]);

  const recentTenants = useMemo(() => {
    return [...tenants]
      .sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      )
      .slice(0, 5);
  }, [tenants]);

  const recentInvoices = useMemo(() => {
    return [...invoices]
      .sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      )
      .slice(0, 5);
  }, [invoices]);

  const tenantNameLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tenants) {
      map.set(t.id, t.schoolName || t.schoolCode);
    }
    return map;
  }, [tenants]);

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['saas-tenants'] }),
        queryClient.invalidateQueries({ queryKey: ['saas-plans'] }),
        queryClient.invalidateQueries({ queryKey: ['saas-invoices'] }),
        queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] }),
      ]);
      setLastSyncedAt(new Date());
      toast.success('Platform telemetry refreshed from cloud & local cache.');
    } catch {
      toast.error('Failed to refresh platform data.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleQuickUpdateCheck = async () => {
    setIsCheckingUpdate(true);
    try {
      const result = await checkForAppUpdate({ force: true });
      if (result.isUpdateAvailable && result.latestRelease) {
        toast.info(
          `Update v${result.latestRelease.version} (${result.platform.toUpperCase()}) is available!`,
          {
            description: `Current runtime: v${result.currentVersion}. Source: ${result.source}`,
          }
        );
      } else {
        toast.success(
          `Current ${result.platform.toUpperCase()} runtime v${result.currentVersion} is up to date.`,
          {
            description: `Channel: ${result.channel} • Source: ${result.source}`,
          }
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update check failed.');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const tooltipContentStyle = {
    backgroundColor: isDark ? '#0f172a' : '#ffffff',
    borderColor: isDark ? '#1e293b' : '#e2e8f0',
    borderRadius: '0.75rem',
    color: isDark ? '#f8fafc' : '#0f172a',
    fontSize: '12px',
    boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.15)',
  };

  if (isLoading) {
    return (
      <div className="space-y-6 pb-16">
        <Skeleton className="h-36 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-32 rounded-2xl" />
          ))}
        </div>
        {/* Near-Quota / Expiring Trial & Grace Campuses Strip */}
      {atRiskCampuses.length > 0 && (
        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-extrabold text-indigo-950 dark:text-indigo-100">
                Near-Quota / Expiring Trial &amp; Grace Campuses ({atRiskCampuses.length})
              </h2>
              <p className="text-xs text-indigo-800/80 dark:text-indigo-300 mt-0.5">
                Campuses at &ge;85% student or AI quota, or with trial/grace ending within 3 days.
              </p>
            </div>
            <Link
              to="/superadmin/plans?tab=invoices"
              className="inline-flex items-center gap-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100/60 text-xs font-bold shrink-0 transition-colors"
            >
              Open Billing Ledger <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {atRiskCampuses.slice(0, 6).map(({ tenant, reasons }) => (
              <Link
                key={tenant.id}
                to={`/superadmin/tenants?tenant=${encodeURIComponent(tenant.id)}`}
                className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-indigo-100 dark:border-indigo-800/60 hover:border-indigo-300 dark:hover:border-indigo-600 transition-colors min-h-[44px]"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {tenant.schoolName || tenant.schoolCode}
                  </p>
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 truncate mt-0.5">
                    {reasons.join(' • ')}
                  </p>
                </div>
                <ArrowUpRight className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="lg:col-span-2 h-80 rounded-2xl" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Executive Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                <ShieldCheck className="h-3.5 w-3.5" />
                Platform SuperAdmin
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl lg:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              SaaS Multi-Tenant Command Center
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm">
              Welcome back, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name || 'Platform Admin'}</span>. Monitor campus tenants, recurring billing, AI quotas, and cross-platform OTA builds.
            </p>
          </div>
        </div>

        {/* Quick Action Strip */}
        <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 min-[420px]:grid-cols-2 sm:flex sm:flex-wrap gap-2">
          <Button
            type="button"
            onClick={() => navigate('/superadmin/tenants?action=onboard')}
            className="min-h-[44px] h-auto px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm justify-center whitespace-normal text-center"
          >
            <Plus className="h-4 w-4 mr-1.5 shrink-0" />
            <span>Onboard New School</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate('/superadmin/plans')}
            className="min-h-[44px] h-auto px-3.5 py-2 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center"
          >
            <Layers className="h-4 w-4 mr-1.5 text-slate-500 dark:text-slate-400 shrink-0" />
            <span>Manage Plans &amp; Billing</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate('/superadmin/releases?action=publish')}
            className="min-h-[44px] h-auto px-3.5 py-2 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center"
          >
            <Rocket className="h-4 w-4 mr-1.5 text-slate-500 dark:text-slate-400 shrink-0" />
            <span>Publish App Release</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleRefreshAll}
            disabled={isRefreshing}
            className="min-h-[44px] h-auto px-3.5 py-2 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center"
          >
            <RefreshCw
              className={cn(
                'h-4 w-4 mr-1.5 text-slate-500 dark:text-slate-400 shrink-0',
                isRefreshing && 'animate-spin'
              )}
            />
            <span>Refresh Platform Data</span>
          </Button>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-2 text-[11px] font-medium text-slate-500 dark:text-slate-400 self-center tabular-nums">
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            Last synced {lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
      </div>

      {/* Executive KPI Bento */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* KPI 1: Total Registered Schools */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                Registered Schools
              </p>
              <h3 className="text-xl sm:text-2xl xl:text-3xl font-extrabold text-slate-900 dark:text-white mt-1">
                {metrics.totalTenants}
              </h3>
            </div>
            <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
            <Link
              to="/superadmin/tenants?status=active"
              className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 border border-emerald-200/70 dark:border-emerald-800/60 hover:underline"
            >
              {metrics.activeCount} Active
            </Link>
            <Link
              to={metrics.graceCount > 0 ? '/superadmin/tenants?status=grace_period' : '/superadmin/tenants?status=trial'}
              className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400 border border-amber-200/70 dark:border-amber-800/60 hover:underline"
            >
              {metrics.trialCount + metrics.graceCount} Trial/Grace
            </Link>
            {metrics.suspendedCount > 0 && (
              <Link
                to="/superadmin/tenants?status=suspended"
                className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400 border border-rose-200/70 dark:border-rose-800/60 hover:underline"
              >
                {metrics.suspendedCount} Suspended
              </Link>
            )}
          </div>
        </div>

        {/* KPI 2: Estimated Platform MRR & Collection Rate */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                  Estimated MRR
                </p>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums',
                    metrics.collectionRatePct >= 85
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : metrics.collectionRatePct >= 60
                        ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                  )}
                >
                  {metrics.collectionRatePct}% Collected
                </span>
              </div>
              <h3 className="text-xl sm:text-2xl xl:text-3xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1 truncate tabular-nums">
                PKR {metrics.estimatedPlanMrrPkr.toLocaleString()}
              </h3>
            </div>
            <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <CreditCard className="h-5 w-5" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400 font-medium tabular-nums">
            <span className="truncate">
              Collected: <strong className="text-slate-700 dark:text-slate-200">PKR {metrics.paidInvoicesTotalPkr.toLocaleString()}</strong>
            </span>
            <Link
              to="/superadmin/plans?tab=invoices"
              className="text-amber-600 dark:text-amber-400 font-semibold shrink-0 hover:underline"
            >
              {metrics.pendingInvoicesCount} open (PKR {metrics.openReceivablesPkr.toLocaleString()})
            </Link>
          </div>
        </div>

        {/* KPI 3: Active AI Calls / Tenant Health */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-3 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                AI Calls / Health
              </p>
              <h3 className="text-xl sm:text-2xl xl:text-3xl font-extrabold text-slate-900 dark:text-white mt-1">
                {metrics.totalAiCalls.toLocaleString()}
              </h3>
            </div>
            <div className="h-11 w-11 rounded-xl bg-violet-50 dark:bg-violet-900/30 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
              <Cpu className="h-5 w-5" />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400 truncate">
              Quota: {metrics.totalAiQuota.toLocaleString()} / mo
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1 font-bold shrink-0',
                metrics.healthPct >= 80
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              )}
            >
              {metrics.healthPct >= 80 ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5" />
              )}
              {metrics.healthPct}% Healthy
            </span>
          </div>
        </div>

        {/* KPI 4: Latest Windows & Android Version + Quick Update Check */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between gap-2.5 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                OTA App Builds
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold text-slate-900 dark:text-white">
                <span className="inline-flex items-center gap-1">
                  <Monitor className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                  v{latestReleasesByPlatform.windows?.version || CURRENT_APP_VERSION}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Smartphone className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  v{latestReleasesByPlatform.android?.version || CURRENT_APP_VERSION}
                </span>
                <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                  <Globe className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                  v{latestReleasesByPlatform.pwa?.version || CURRENT_APP_VERSION}
                </span>
              </div>
            </div>
            <div className="h-10 w-10 rounded-xl bg-sky-50 dark:bg-sky-900/30 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <DownloadCloud className="h-5 w-5" />
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={handleQuickUpdateCheck}
            disabled={isCheckingUpdate}
            className="w-full min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 whitespace-normal text-center"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5 shrink-0', isCheckingUpdate && 'animate-spin')} />
            {isCheckingUpdate ? 'Checking Releases...' : 'Quick Update Check'}
          </Button>
        </div>
      </div>

      {/* Analytics Charts Grid */}
      {(metrics.suspendedCount > 0 || metrics.graceCount > 0 || metrics.overdueInvoicesCount > 0) && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-extrabold text-amber-950 dark:text-amber-100">
                Executive Attention Required
              </h2>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                {[
                  metrics.suspendedCount > 0 && `${metrics.suspendedCount} suspended campus(es)`,
                  metrics.graceCount > 0 && `${metrics.graceCount} campus(es) in grace period`,
                  metrics.overdueInvoicesCount > 0 && `${metrics.overdueInvoicesCount} overdue SaaS invoice(s)`,
                ]
                  .filter(Boolean)
                  .join(' • ')}{' '}
                require review.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {metrics.suspendedCount > 0 && (
              <Link
                to="/superadmin/tenants?status=suspended"
                className="inline-flex items-center gap-1 min-h-[44px] px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors"
              >
                Suspended ({metrics.suspendedCount}) <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            )}
            {metrics.graceCount > 0 && (
              <Link
                to="/superadmin/tenants?status=grace_period"
                className="inline-flex items-center gap-1 min-h-[44px] px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition-colors"
              >
                Grace Period ({metrics.graceCount}) <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            )}
            {metrics.overdueInvoicesCount > 0 && (
              <Link
                to="/superadmin/plans?tab=invoices&status=overdue"
                className="inline-flex items-center gap-1 min-h-[44px] px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 text-xs font-bold transition-colors"
              >
                Overdue Invoices ({metrics.overdueInvoicesCount}) <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Near-Quota / Expiring Trial & Grace Campuses Strip */}
      {atRiskCampuses.length > 0 && (
        <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-extrabold text-indigo-950 dark:text-indigo-100">
                Near-Quota / Expiring Trial &amp; Grace Campuses ({atRiskCampuses.length})
              </h2>
              <p className="text-xs text-indigo-800/80 dark:text-indigo-300 mt-0.5">
                Campuses at &ge;85% student or AI quota, or with trial/grace ending within 3 days.
              </p>
            </div>
            <Link
              to="/superadmin/plans?tab=invoices"
              className="inline-flex items-center gap-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100/60 text-xs font-bold shrink-0 transition-colors"
            >
              Open Billing Ledger <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
            {atRiskCampuses.slice(0, 6).map(({ tenant, reasons }) => (
              <Link
                key={tenant.id}
                to={`/superadmin/tenants?tenant=${encodeURIComponent(tenant.id)}`}
                className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-indigo-100 dark:border-indigo-800/60 hover:border-indigo-300 dark:hover:border-indigo-600 transition-colors min-h-[44px]"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {tenant.schoolName || tenant.schoolCode}
                  </p>
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 truncate mt-0.5">
                    {reasons.join(' • ')}
                  </p>
                </div>
                <ArrowUpRight className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Schools by Plan Tier Bar Chart */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 mb-4 sm:mb-6">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Schools by Subscription Plan Tier
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Active tenant distribution across SaaS tiers
              </p>
            </div>
            <div className="p-2 bg-slate-50 dark:bg-slate-800 text-slate-400 rounded-xl shrink-0">
              <TrendingUp className="h-4 w-4" />
            </div>
          </div>

          {planDistributionData.length === 0 ? (
            <EmptyState
              icon={Layers}
              title="No Plan Data"
              description="Create subscription plans and onboard campuses to view distribution."
              className="py-8"
            />
          ) : (
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={planDistributionData} margin={{ top: 8, right: 8, left: 0, bottom: 16 }}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke={isDark ? '#1e293b' : '#f1f5f9'}
                  />
                  <XAxis
                    dataKey="name"
                    axisLine={false}
                    tickLine={false}
                    interval={0}
                    angle={isCompactChart ? -30 : -20}
                    textAnchor="end"
                    height={64}
                    tickFormatter={(val: string) =>
                      isCompactChart && val.length > 10 ? `${val.slice(0, 9)}…` : val
                    }
                    tick={{ fill: isDark ? '#94a3b8' : '#64748b', fontSize: 10 }}
                  />
                  <YAxis
                    width={32}
                    axisLine={false}
                    tickLine={false}
                    allowDecimals={false}
                    tick={{ fill: isDark ? '#94a3b8' : '#64748b', fontSize: 10 }}
                  />
                  <Tooltip
                    cursor={{
                      fill: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.04)',
                    }}
                    contentStyle={tooltipContentStyle}
                  />
                  <Bar
                    dataKey="schools"
                    name="Schools"
                    fill="#4f46e5"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={56}
                    className="cursor-pointer"
                    onClick={(data: unknown) => {
                      const entry = data as { planId?: string; payload?: { planId?: string } } | null;
                      const targetPlanId = entry?.planId || entry?.payload?.planId;
                      if (targetPlanId) {
                        navigate(`/superadmin/tenants?plan=${encodeURIComponent(targetPlanId)}`);
                      }
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Tenant Status Breakdown Donut Chart */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between min-w-0">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              Tenant Lifecycle Status
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Active, trial, grace period &amp; suspended split
            </p>
          </div>

          {statusBreakdownData.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No Campuses Yet"
              description="Onboard your first school campus to track lifecycle health."
              className="py-8"
            />
          ) : (
            <>
              <div className="h-48 w-full relative my-2">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusBreakdownData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={74}
                      paddingAngle={3}
                      className="cursor-pointer"
                      onClick={(data: unknown) => {
                        const entry = data as { key?: string; payload?: { key?: string } } | null;
                        const statusKey = entry?.key || entry?.payload?.key;
                        if (statusKey) {
                          navigate(`/superadmin/tenants?status=${encodeURIComponent(statusKey)}`);
                        }
                      }}
                    >
                      {statusBreakdownData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} className="cursor-pointer" />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipContentStyle} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-xl font-extrabold text-slate-900 dark:text-white">
                    {metrics.totalTenants}
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Campuses
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                {statusBreakdownData.map((entry) => (
                  <Link
                    key={entry.key}
                    to={`/superadmin/tenants?status=${encodeURIComponent(entry.key)}`}
                    className="flex items-center justify-between gap-2 text-xs min-w-0 rounded-lg px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                  >
                    <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: entry.color }}
                      />
                      <span className="truncate">{entry.name}</span>
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white shrink-0 tabular-nums">
                      {entry.value}
                    </span>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Recent Onboarded Schools & Recent Invoices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Onboarded Schools */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-6 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Recent Onboarded Schools
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Latest campus deployments across the platform
              </p>
            </div>
            <Link
              to="/superadmin/tenants"
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline min-h-[44px] px-2 shrink-0"
            >
              View All <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {recentTenants.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No Campuses Found"
              description="Onboard a school campus to see it listed here."
              className="py-6"
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentTenants.map((tenant) => {
                const planName = planLookup.get(tenant.planId)?.name || tenant.planId;
                return (
                  <Link
                    key={tenant.id}
                    to={`/superadmin/tenants?tenant=${encodeURIComponent(tenant.id)}`}
                    className="flex items-center justify-between gap-3 py-3 min-h-[52px] hover:bg-slate-50 dark:hover:bg-slate-800/40 -mx-2 px-2 rounded-xl transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {tenant.schoolName || tenant.schoolCode}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Code: {tenant.schoolCode} • {planName}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize shrink-0',
                        tenant.status === 'active' &&
                          'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400',
                        tenant.status === 'trial' &&
                          'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400',
                        tenant.status === 'grace_period' &&
                          'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400',
                        (tenant.status === 'suspended' || tenant.status === 'archived') &&
                          'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400'
                      )}
                    >
                      {STATUS_LABELS[tenant.status] || tenant.status}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        {/* Recent Subscription Invoices */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-6 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                Recent Subscription Invoices
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Latest SaaS billing cycles &amp; payments
              </p>
            </div>
            <Link
              to="/superadmin/plans?tab=invoices"
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline min-h-[44px] px-2 shrink-0"
            >
              Billing Ledger <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {recentInvoices.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title="No Invoices Recorded"
              description="Generate a campus subscription invoice in Plans & Billing."
              className="py-6"
              action={
                <Button
                  type="button"
                  size="sm"
                  onClick={() => navigate('/superadmin/plans?tab=invoices')}
                  className="min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4"
                >
                  Open Plans &amp; Billing
                </Button>
              }
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentInvoices.map((inv) => {
                const schoolName = tenantNameLookup.get(inv.tenantId) || inv.tenantId;
                return (
                  <Link
                    key={inv.id}
                    to="/superadmin/plans?tab=invoices"
                    className="flex items-center justify-between gap-3 py-3 min-h-[52px] hover:bg-slate-50 dark:hover:bg-slate-800/40 -mx-2 px-2 rounded-xl transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                        {schoolName}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {inv.billingPeriod || 'Cycle'} • Due {inv.dueDate || '—'}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                        PKR {Number(inv.amountPkr || 0).toLocaleString()}
                      </p>
                      <span
                        className={cn(
                          'inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide',
                          inv.status === 'paid' &&
                            'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400',
                          inv.status === 'pending' &&
                            'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400',
                          inv.status === 'overdue' &&
                            'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400',
                          inv.status === 'waived' &&
                            'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        )}
                      >
                        {inv.status}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
