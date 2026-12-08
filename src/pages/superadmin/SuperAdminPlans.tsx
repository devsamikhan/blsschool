import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Layers,
  CreditCard,
  Plus,
  Edit3,
  CheckCircle2,
  Clock,
  AlertCircle,
  Ban,
  Users,
  GraduationCap,
  Cpu,
  Wifi,
  ReceiptText,
  RefreshCw,
  LayoutGrid,
  Table as TableIcon,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  fetchSaasPlans,
  upsertSaasPlan,
  fetchSaasInvoices,
  createSaasInvoice,
  updateSaasInvoiceStatus,
  fetchAllSaasTenants,
  getDefaultSaasPlans,
} from '@/lib/saas/tenantManager';
import { DataTable, type Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';
import type { SaaSInvoice, SaaSModuleKey, SaaSPlan } from '@/types';

const MODULE_OPTIONS: Array<{ key: SaaSModuleKey; label: string }> = [
  { key: 'fees', label: 'Fee Challans & Ledger' },
  { key: 'diaries', label: 'Daily Class Diaries' },
  { key: 'attendance', label: 'Attendance Register' },
  { key: 'inventory', label: 'Campus Inventory' },
  { key: 'p2p_mesh', label: 'LAN P2P Mesh Sync' },
  { key: 'cloud_sync', label: 'Cloud Postgres Sync' },
  { key: 'ai_agents', label: 'AI Governance Agents' },
  { key: 'pro_print', label: 'Pro 3-Part Print Engine' },
];

type InvoiceFilterStatus = 'all' | SaaSInvoice['status'];

const INVOICE_STATUS_TABS: Array<{ id: InvoiceFilterStatus; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'paid', label: 'Paid' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'waived', label: 'Waived' },
];

const VALID_INVOICE_STATUSES: InvoiceFilterStatus[] = ['all', 'pending', 'paid', 'overdue', 'waived'];

const INVOICE_BADGE_MAP: Record<SaaSInvoice['status'], string> = {
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800/60',
  pending: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-800/60',
  overdue: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-800/60',
  waived: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

function slugifyPlanId(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function SuperAdminPlans() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialStatusParam = searchParams.get('status') as InvoiceFilterStatus | null;
  const initialTabParam = searchParams.get('tab');

  const [activeTab, setActiveTab] = useState<'plans' | 'invoices'>(() => {
    if (initialTabParam === 'invoices') return 'invoices';
    if (initialStatusParam && VALID_INVOICE_STATUSES.includes(initialStatusParam)) return 'invoices';
    return 'plans';
  });
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<InvoiceFilterStatus>(() =>
    initialStatusParam && VALID_INVOICE_STATUSES.includes(initialStatusParam)
      ? initialStatusParam
      : 'all'
  );

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const statusParam = searchParams.get('status') as InvoiceFilterStatus | null;
    if (tabParam === 'invoices' || tabParam === 'plans') {
      setActiveTab(tabParam);
    } else if (statusParam && VALID_INVOICE_STATUSES.includes(statusParam)) {
      setActiveTab('invoices');
    }
    if (statusParam && VALID_INVOICE_STATUSES.includes(statusParam)) {
      setInvoiceStatusFilter(statusParam);
    }
  }, [searchParams]);

  const handleSelectTab = (tab: 'plans' | 'invoices') => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams);
    if (tab === 'invoices') {
      next.set('tab', 'invoices');
    } else {
      next.delete('tab');
      next.delete('status');
    }
    setSearchParams(next, { replace: true });
  };

  const handleSelectInvoiceStatus = (status: InvoiceFilterStatus) => {
    setInvoiceStatusFilter(status);
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'invoices');
    if (status === 'all') {
      next.delete('status');
    } else {
      next.set('status', status);
    }
    setSearchParams(next, { replace: true });
  };
  const [invoiceViewMode, setInvoiceViewMode] = useState<'cards' | 'table'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'table'
  );

  // Plan Create / Edit Modal
  const [isPlanModalOpen, setIsPlanModalOpen] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [planIdInput, setPlanIdInput] = useState('');
  const [planName, setPlanName] = useState('');
  const [planDescription, setPlanDescription] = useState('');
  const [monthlyPricePkr, setMonthlyPricePkr] = useState('0');
  const [annualPricePkr, setAnnualPricePkr] = useState('0');
  const [maxStudents, setMaxStudents] = useState('500');
  const [maxTeachers, setMaxTeachers] = useState('40');
  const [maxLanPeers, setMaxLanPeers] = useState('25');
  const [aiMonthlyCallQuota, setAiMonthlyCallQuota] = useState('200');
  const [planActive, setPlanActive] = useState(true);
  const [planModules, setPlanModules] = useState<Partial<Record<SaaSModuleKey, boolean>>>({});
  const [isSavingPlan, setIsSavingPlan] = useState(false);

  // Create Invoice Modal
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);
  const [invTenantId, setInvTenantId] = useState('');
  const [invPlanId, setInvPlanId] = useState('finance_pro');
  const [invBillingPeriod, setInvBillingPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [invAmountPkr, setInvAmountPkr] = useState('4500');
  const [invDueDate, setInvDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().slice(0, 10);
  });
  const [invStatus, setInvStatus] = useState<SaaSInvoice['status']>('pending');
  const [invPaymentMethod, setInvPaymentMethod] = useState('');
  const [invReferenceNo, setInvReferenceNo] = useState('');
  const [invNotes, setInvNotes] = useState('');
  const [isCreatingInvoice, setIsCreatingInvoice] = useState(false);

  // Mark Paid Modal
  const [payingInvoice, setPayingInvoice] = useState<SaaSInvoice | null>(null);
  const [payMethod, setPayMethod] = useState('Bank Transfer / IBFT');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [updatingInvoiceId, setUpdatingInvoiceId] = useState<string | null>(null);

  const { data: plans = [], isLoading: plansLoading } = useQuery({
    queryKey: ['saas-plans'],
    queryFn: fetchSaasPlans,
  });

  const { data: invoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ['saas-invoices'],
    queryFn: () => fetchSaasInvoices(),
  });

  const { data: tenants = [] } = useQuery({
    queryKey: ['saas-tenants'],
    queryFn: fetchAllSaasTenants,
  });

  const effectivePlans = useMemo(
    () => (plans.length > 0 ? plans : getDefaultSaasPlans()),
    [plans]
  );

  const tenantMap = useMemo(() => {
    const map = new Map<string, { schoolName: string; schoolCode: string }>();
    for (const t of tenants) {
      map.set(t.id, { schoolName: t.schoolName || t.schoolCode, schoolCode: t.schoolCode });
    }
    return map;
  }, [tenants]);

  const planNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of effectivePlans) {
      map.set(p.id, p.name);
    }
    return map;
  }, [effectivePlans]);

  const billingStats = useMemo(() => {
    const paidTotal = invoices
      .filter((i) => i.status === 'paid')
      .reduce((acc, i) => acc + (Number(i.amountPkr) || 0), 0);
    const pendingTotal = invoices
      .filter((i) => i.status === 'pending' || i.status === 'overdue')
      .reduce((acc, i) => acc + (Number(i.amountPkr) || 0), 0);
    const overdueCount = invoices.filter((i) => i.status === 'overdue').length;
    return {
      activePlansCount: effectivePlans.filter((p) => p.isActive).length,
      paidTotal,
      pendingTotal,
      overdueCount,
    };
  }, [effectivePlans, invoices]);

  const invoiceCounts = useMemo(() => {
    return {
      all: invoices.length,
      pending: invoices.filter((i) => i.status === 'pending').length,
      paid: invoices.filter((i) => i.status === 'paid').length,
      overdue: invoices.filter((i) => i.status === 'overdue').length,
      waived: invoices.filter((i) => i.status === 'waived').length,
    };
  }, [invoices]);

  const filteredInvoices = useMemo(() => {
    if (invoiceStatusFilter === 'all') return invoices;
    return invoices.filter((inv) => inv.status === invoiceStatusFilter);
  }, [invoices, invoiceStatusFilter]);

  const openCreatePlanModal = () => {
    setEditingPlanId(null);
    setPlanIdInput('');
    setPlanName('');
    setPlanDescription('');
    setMonthlyPricePkr('0');
    setAnnualPricePkr('0');
    setMaxStudents('500');
    setMaxTeachers('40');
    setMaxLanPeers('25');
    setAiMonthlyCallQuota('500');
    setPlanActive(true);
    const defaults: Partial<Record<SaaSModuleKey, boolean>> = {};
    for (const m of MODULE_OPTIONS) defaults[m.key] = true;
    setPlanModules(defaults);
    setIsPlanModalOpen(true);
  };

  const openEditPlanModal = (plan: SaaSPlan) => {
    setEditingPlanId(plan.id);
    setPlanIdInput(plan.id);
    setPlanName(plan.name);
    setPlanDescription(plan.description || '');
    setMonthlyPricePkr(String(plan.monthlyPricePkr ?? 0));
    setAnnualPricePkr(String(plan.annualPricePkr ?? 0));
    setMaxStudents(String(plan.maxStudents ?? 500));
    setMaxTeachers(String(plan.maxTeachers ?? 40));
    setMaxLanPeers(String(plan.maxLanPeers ?? 25));
    setAiMonthlyCallQuota(String(plan.aiMonthlyCallQuota ?? 200));
    setPlanActive(plan.isActive);
    const mods: Partial<Record<SaaSModuleKey, boolean>> = {};
    for (const m of MODULE_OPTIONS) {
      mods[m.key] = plan.defaultModules?.[m.key] !== false;
    }
    setPlanModules(mods);
    setIsPlanModalOpen(true);
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedId = editingPlanId || slugifyPlanId(planIdInput || planName);
    if (!resolvedId || !planName.trim()) {
      toast.error('Plan ID and Plan Name are required.');
      return;
    }

    setIsSavingPlan(true);
    try {
      await upsertSaasPlan({
        id: resolvedId,
        name: planName.trim(),
        description: planDescription.trim(),
        monthlyPricePkr: Math.max(0, Number(monthlyPricePkr) || 0),
        annualPricePkr: Math.max(0, Number(annualPricePkr) || 0),
        maxStudents: Math.max(1, Number(maxStudents) || 500),
        maxTeachers: Math.max(1, Number(maxTeachers) || 40),
        maxLanPeers: Math.max(1, Number(maxLanPeers) || 25),
        aiMonthlyCallQuota: Math.max(0, Number(aiMonthlyCallQuota) || 0),
        defaultModules: planModules,
        isActive: planActive,
      });

      await queryClient.invalidateQueries({ queryKey: ['saas-plans'] });
      toast.success(`Subscription tier "${planName.trim()}" saved.`);
      setIsPlanModalOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save subscription plan.');
    } finally {
      setIsSavingPlan(false);
    }
  };

  const openCreateInvoiceModal = () => {
    const defaultTenant = tenants[0]?.id || '';
    const defaultTenantPlan = tenants[0]?.planId || effectivePlans[0]?.id || 'finance_pro';
    const matchedPlan = effectivePlans.find((p) => p.id === defaultTenantPlan);

    setInvTenantId(defaultTenant);
    setInvPlanId(defaultTenantPlan);
    setInvAmountPkr(String(matchedPlan?.monthlyPricePkr ?? 4500));
    setInvBillingPeriod(new Date().toISOString().slice(0, 7));
    const due = new Date();
    due.setDate(due.getDate() + 14);
    setInvDueDate(due.toISOString().slice(0, 10));
    setInvStatus('pending');
    setInvPaymentMethod('');
    setInvReferenceNo('');
    setInvNotes('');
    setIsInvoiceModalOpen(true);
  };

  const handleInvoiceTenantChange = (tenantId: string) => {
    setInvTenantId(tenantId);
    const tenant = tenants.find((t) => t.id === tenantId);
    if (tenant) {
      setInvPlanId(tenant.planId);
      const matched = effectivePlans.find((p) => p.id === tenant.planId);
      if (matched) {
        setInvAmountPkr(String(matched.monthlyPricePkr));
      }
    }
  };

  const handleInvoicePlanChange = (nextPlanId: string) => {
    setInvPlanId(nextPlanId);
    const matched = effectivePlans.find((p) => p.id === nextPlanId);
    if (matched) {
      setInvAmountPkr(String(matched.monthlyPricePkr));
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invTenantId) {
      toast.error('Please select a school campus.');
      return;
    }

    setIsCreatingInvoice(true);
    try {
      await createSaasInvoice({
        tenantId: invTenantId,
        planId: invPlanId,
        billingPeriod: invBillingPeriod.trim() || new Date().toISOString().slice(0, 7),
        amountPkr: Math.max(0, Number(invAmountPkr) || 0),
        status: invStatus,
        dueDate: invDueDate,
        paidAt: invStatus === 'paid' ? new Date().toISOString() : null,
        paymentMethod: invPaymentMethod.trim(),
        referenceNo: invReferenceNo.trim(),
        notes: invNotes.trim(),
      });

      await queryClient.invalidateQueries({ queryKey: ['saas-invoices'] });
      toast.success('SaaS subscription invoice created.');
      setIsInvoiceModalOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create invoice.');
    } finally {
      setIsCreatingInvoice(false);
    }
  };

  const handleQuickInvoiceStatus = async (
    invoice: SaaSInvoice,
    nextStatus: SaaSInvoice['status'],
    meta?: { paymentMethod?: string; referenceNo?: string; notes?: string }
  ) => {
    setUpdatingInvoiceId(invoice.id);
    try {
      await updateSaasInvoiceStatus(invoice.id, nextStatus, meta);
      await queryClient.invalidateQueries({ queryKey: ['saas-invoices'] });
      toast.success(`Invoice marked as ${nextStatus.toUpperCase()}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update invoice status.');
    } finally {
      setUpdatingInvoiceId(null);
    }
  };

  const handleConfirmMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingInvoice) return;
    await handleQuickInvoiceStatus(payingInvoice, 'paid', {
      paymentMethod: payMethod.trim(),
      referenceNo: payRef.trim(),
      notes: payNotes.trim(),
    });
    setPayingInvoice(null);
  };

  const invoiceColumns: Column<SaaSInvoice>[] = [
    {
      header: 'School',
      accessorKey: 'tenantId',
      sortable: true,
      cell: (row) => {
        const info = tenantMap.get(row.tenantId);
        return (
          <div className="min-w-0 md:min-w-[160px] max-w-full md:max-w-[230px]">
            <p className="font-bold text-slate-900 dark:text-white truncate">
              {info?.schoolName || row.tenantId}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {info?.schoolCode || row.tenantId} • {planNameMap.get(row.planId) || row.planId}
            </p>
          </div>
        );
      },
    },
    {
      header: 'Period & Due',
      accessorKey: 'billingPeriod',
      sortable: true,
      cell: (row) => (
        <div className="text-xs whitespace-nowrap">
          <p className="font-semibold text-slate-800 dark:text-slate-200">{row.billingPeriod || '—'}</p>
          <p className="text-[11px] text-slate-400">Due: {row.dueDate || '—'}</p>
        </div>
      ),
    },
    {
      header: 'Amount',
      accessorKey: 'amountPkr',
      sortable: true,
      cell: (row) => (
        <span className="font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
          PKR {Number(row.amountPkr || 0).toLocaleString()}
        </span>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => (
        <span
          className={cn(
            'inline-flex items-center px-2.5 py-1 rounded-lg border text-xs font-bold uppercase tracking-wide whitespace-nowrap',
            INVOICE_BADGE_MAP[row.status]
          )}
        >
          {row.status}
        </span>
      ),
    },
    {
      header: 'Reference',
      accessorKey: 'referenceNo',
      cell: (row) => (
        <div className="min-w-0 md:min-w-[110px] max-w-full md:max-w-[180px] text-[11px] text-slate-500 dark:text-slate-400">
          <p className="break-all">{row.paymentMethod || '—'}</p>
          <p className="break-all font-mono">{row.referenceNo || '—'}</p>
        </div>
      ),
    },
    {
      header: 'Actions',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          {row.status !== 'paid' && (
            <Button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPayingInvoice(row);
                setPayMethod(row.paymentMethod || 'Bank Transfer / IBFT');
                setPayRef(row.referenceNo || '');
                setPayNotes(row.notes || '');
              }}
              disabled={updatingInvoiceId === row.id}
              className="min-h-[44px] h-auto py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              Mark Paid
            </Button>
          )}
          {row.status !== 'overdue' && row.status !== 'paid' && (
            <Button
              type="button"
              variant="outline"
              onClick={(e) => {
                e.stopPropagation();
                void handleQuickInvoiceStatus(row, 'overdue');
              }}
              disabled={updatingInvoiceId === row.id}
              className="min-h-[44px] h-auto py-2 px-2.5 rounded-xl text-xs font-semibold border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400"
            >
              Overdue
            </Button>
          )}
          {row.status !== 'waived' && row.status !== 'paid' && (
            <Button
              type="button"
              variant="outline"
              onClick={(e) => {
                e.stopPropagation();
                void handleQuickInvoiceStatus(row, 'waived');
              }}
              disabled={updatingInvoiceId === row.id}
              className="min-h-[44px] h-auto py-2 px-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              Waive
            </Button>
          )}
        </div>
      ),
    },
  ];

  const renderInvoiceCard = (inv: SaaSInvoice) => {
    const tInfo = tenantMap.get(inv.tenantId);
    return (
      <div
        key={inv.id}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3 min-w-0"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white break-words">
              {tInfo?.schoolName || inv.tenantId}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
              {planNameMap.get(inv.planId) || inv.planId} • Period {inv.billingPeriod || '—'}
            </p>
          </div>
          <span
            className={cn(
              'px-2.5 py-1 rounded-lg border text-[11px] font-bold uppercase shrink-0',
              INVOICE_BADGE_MAP[inv.status]
            )}
          >
            {inv.status}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 text-xs">
          <div>
            <span className="text-[10px] font-bold uppercase text-slate-400 block">Amount</span>
            <span className="text-base font-extrabold text-slate-900 dark:text-white">
              PKR {Number(inv.amountPkr || 0).toLocaleString()}
            </span>
          </div>
          <div className="text-left min-[360px]:text-right">
            <span className="text-[10px] font-bold uppercase text-slate-400 block">Due Date</span>
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              {inv.dueDate || '—'}
            </span>
          </div>
        </div>

        {(inv.paymentMethod || inv.referenceNo || inv.notes) && (
          <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 min-w-0">
            {inv.paymentMethod && <p className="break-all">Method: {inv.paymentMethod}</p>}
            {inv.referenceNo && <p className="font-mono break-all">Ref: {inv.referenceNo}</p>}
            {inv.notes && <p className="break-words">Note: {inv.notes}</p>}
          </div>
        )}

        {inv.status !== 'paid' && (
          <div className="grid grid-cols-1 min-[380px]:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              onClick={() => {
                setPayingInvoice(inv);
                setPayMethod(inv.paymentMethod || 'Bank Transfer / IBFT');
                setPayRef(inv.referenceNo || '');
                setPayNotes(inv.notes || '');
              }}
              disabled={updatingInvoiceId === inv.id}
              className="min-h-[44px] h-auto py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-2"
            >
              <CheckCircle2 className="h-3.5 w-3.5 mr-1 shrink-0" />
              Paid
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleQuickInvoiceStatus(inv, 'overdue')}
              disabled={updatingInvoiceId === inv.id || inv.status === 'overdue'}
              className="min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 px-2"
            >
              <AlertCircle className="h-3.5 w-3.5 mr-1 shrink-0" />
              Overdue
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleQuickInvoiceStatus(inv, 'waived')}
              disabled={updatingInvoiceId === inv.id || inv.status === 'waived'}
              className="min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 px-2"
            >
              <Ban className="h-3.5 w-3.5 mr-1 shrink-0" />
              Waive
            </Button>
          </div>
        )}
      </div>
    );
  };

  if (plansLoading || invoicesLoading) {
    return (
      <div className="space-y-6 pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-64 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-16 min-w-0">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="space-y-1 min-w-0">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
              <Layers className="h-3.5 w-3.5" />
              SaaS Monetization &amp; Ledger
            </span>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Subscription Plans &amp; Billing Ledger
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Configure PKR pricing tiers, campus quotas, default feature flags, and school billing invoices.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void queryClient.invalidateQueries({ queryKey: ['saas-plans'] });
                void queryClient.invalidateQueries({ queryKey: ['saas-invoices'] });
              }}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <RefreshCw className="h-4 w-4 mr-1.5 shrink-0" />
              Refresh
            </Button>
            {activeTab === 'plans' ? (
              <Button
                type="button"
                onClick={openCreatePlanModal}
                className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <Plus className="h-4 w-4 mr-1.5 shrink-0" />
                Create Plan Tier
              </Button>
            ) : (
              <Button
                type="button"
                onClick={openCreateInvoiceModal}
                className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <Plus className="h-4 w-4 mr-1.5 shrink-0" />
                Create Invoice
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
            Active Tiers
          </p>
          <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
            {billingStats.activePlansCount} <span className="text-xs font-semibold text-slate-400">/ {effectivePlans.length}</span>
          </p>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
            Collected Revenue
          </p>
          <p className="text-xl sm:text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1 truncate">
            PKR {billingStats.paidTotal.toLocaleString()}
          </p>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
            Open Receivables
          </p>
          <p className="text-xl sm:text-2xl font-extrabold text-amber-600 dark:text-amber-400 mt-1 truncate">
            PKR {billingStats.pendingTotal.toLocaleString()}
          </p>
        </div>
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
            Overdue Invoices
          </p>
          <p className="text-xl sm:text-2xl font-extrabold text-rose-600 dark:text-rose-400 mt-1">
            {billingStats.overdueCount}
          </p>
        </div>
      </div>

      {/* Main Section Tabs */}
      <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:inline-flex gap-2 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <button
          type="button"
          onClick={() => handleSelectTab('plans')}
          className={cn(
            'inline-flex items-center justify-center gap-2 min-h-[44px] h-auto px-4 py-2 rounded-xl text-xs font-bold transition-all',
            activeTab === 'plans'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          )}
        >
          <Layers className="h-4 w-4 shrink-0" />
          <span>Plans ({effectivePlans.length})</span>
        </button>
        <button
          type="button"
          onClick={() => handleSelectTab('invoices')}
          className={cn(
            'inline-flex items-center justify-center gap-2 min-h-[44px] h-auto px-4 py-2 rounded-xl text-xs font-bold transition-all',
            activeTab === 'invoices'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          )}
        >
          <ReceiptText className="h-4 w-4 shrink-0" />
          <span>Invoices ({invoices.length})</span>
        </button>
      </div>

      {/* TAB 1: SUBSCRIPTION PLANS */}
      {activeTab === 'plans' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
          {effectivePlans.map((plan) => {
            const enabledModulesCount = MODULE_OPTIONS.filter(
              (m) => plan.defaultModules?.[m.key] !== false
            ).length;
            return (
              <div
                key={plan.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col justify-between gap-4 min-w-0"
              >
                <div className="space-y-3 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[11px] font-mono font-bold uppercase text-indigo-600 dark:text-indigo-400">
                        {plan.id}
                      </span>
                      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white truncate">
                        {plan.name}
                      </h3>
                    </div>
                    <span
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0',
                        plan.isActive
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      )}
                    >
                      {plan.isActive ? 'Active' : 'Archived'}
                    </span>
                  </div>

                  {plan.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {plan.description}
                    </p>
                  )}

                  {/* Pricing Box */}
                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <span className="text-xl font-extrabold text-slate-900 dark:text-white">
                        PKR {Number(plan.monthlyPricePkr || 0).toLocaleString()}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400"> / mo</span>
                    </div>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      PKR {Number(plan.annualPricePkr || 0).toLocaleString()} / yr
                    </span>
                  </div>

                  {/* Quotas Grid */}
                  <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 text-xs">
                    <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800">
                      <GraduationCap className="h-4 w-4 text-indigo-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 block">Max Students</span>
                        <span className="font-bold text-slate-900 dark:text-white">
                          {plan.maxStudents.toLocaleString()}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800">
                      <Users className="h-4 w-4 text-emerald-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 block">Max Teachers</span>
                        <span className="font-bold text-slate-900 dark:text-white">
                          {plan.maxTeachers.toLocaleString()}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800">
                      <Wifi className="h-4 w-4 text-sky-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 block">LAN Peers</span>
                        <span className="font-bold text-slate-900 dark:text-white">
                          {plan.maxLanPeers.toLocaleString()}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800">
                      <Cpu className="h-4 w-4 text-violet-500 shrink-0" />
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-400 block">AI Calls / Mo</span>
                        <span className="font-bold text-slate-900 dark:text-white">
                          {plan.aiMonthlyCallQuota.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Modules summary */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {MODULE_OPTIONS.map((mod) => {
                      const on = plan.defaultModules?.[mod.key] !== false;
                      return (
                        <span
                          key={mod.key}
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10px] font-semibold border',
                            on
                              ? 'bg-indigo-50/70 text-indigo-700 border-indigo-200/70 dark:bg-indigo-500/10 dark:text-indigo-300 dark:border-indigo-800/60'
                              : 'bg-slate-100 text-slate-400 border-slate-200 dark:bg-slate-800/40 dark:text-slate-500 dark:border-slate-800 line-through'
                          )}
                        >
                          {mod.key}
                        </span>
                      );
                    })}
                    <span className="text-[10px] font-semibold text-slate-400 self-center ml-auto">
                      {enabledModulesCount}/8
                    </span>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openEditPlanModal(plan)}
                  className="w-full min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                >
                  <Edit3 className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  Edit Tier &amp; Quotas
                </Button>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 2: INVOICES LEDGER */}
      {activeTab === 'invoices' && (
        <div className="space-y-4">
          {/* Status Filter & View Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {INVOICE_STATUS_TABS.map((tab) => {
                const active = invoiceStatusFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleSelectInvoiceStatus(tab.id)}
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
                      {invoiceCounts[tab.id]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between md:justify-end gap-2 self-start md:self-auto w-full md:w-auto">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setInvoiceViewMode('cards')}
                  className={cn(
                    'inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                    invoiceViewMode === 'cards'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  )}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  Cards
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceViewMode('table')}
                  className={cn(
                    'inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                    invoiceViewMode === 'table'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  )}
                >
                  <TableIcon className="h-3.5 w-3.5" />
                  Table
                </button>
              </div>
              <Button
                type="button"
                onClick={openCreateInvoiceModal}
                className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <Plus className="h-4 w-4 mr-1 shrink-0" />
                New Invoice
              </Button>
            </div>
          </div>

          {invoiceViewMode === 'cards' ? (
            filteredInvoices.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
                <EmptyState
                  icon={CreditCard}
                  title="No Invoices Found"
                  description="Create a SaaS billing invoice for any onboarded campus."
                  action={
                    <Button
                      type="button"
                      onClick={openCreateInvoiceModal}
                      className="min-h-[44px] h-auto py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4"
                    >
                      <Plus className="h-4 w-4 mr-1.5 shrink-0" />
                      Create Invoice
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredInvoices.map((inv) => renderInvoiceCard(inv))}
              </div>
            )
          ) : (
            <DataTable
              data={filteredInvoices}
              columns={invoiceColumns}
              searchKeys={['tenantId', 'planId', 'billingPeriod', 'referenceNo', 'status']}
              searchPlaceholder="Search invoices by school, period, or ref..."
              exportFilename="bls_saas_invoices"
              pageSize={10}
              mobileCardRender={(row) => renderInvoiceCard(row)}
              emptyState={
                <EmptyState
                  icon={CreditCard}
                  title="No Matching Invoices"
                  description="Create an invoice or clear the active status filter."
                />
              }
            />
          )}
        </div>
      )}

      {/* Create / Edit Plan Modal */}
      <AppModal
        isOpen={isPlanModalOpen}
        onClose={() => setIsPlanModalOpen(false)}
        title={editingPlanId ? `Edit Plan: ${planName || editingPlanId}` : 'Create Subscription Tier'}
        subtitle="Define PKR pricing, student/staff limits, AI quotas, and default enabled modules."
        maxWidth="2xl"
      >
        <form onSubmit={handleSavePlan} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="form-label" htmlFor="plan-id">
                Tier ID Slug *
              </label>
              <input
                id="plan-id"
                type="text"
                required
                disabled={Boolean(editingPlanId)}
                value={planIdInput}
                onChange={(e) => setPlanIdInput(e.target.value)}
                placeholder="e.g. growth_campus"
                className="form-input disabled:opacity-60 font-mono"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-name">
                Display Name *
              </label>
              <input
                id="plan-name"
                type="text"
                required
                value={planName}
                onChange={(e) => {
                  setPlanName(e.target.value);
                  if (!editingPlanId && !planIdInput) {
                    setPlanIdInput(slugifyPlanId(e.target.value));
                  }
                }}
                placeholder="e.g. Growth Campus Pro"
                className="form-input"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="plan-desc">
                Description
              </label>
              <textarea
                id="plan-desc"
                value={planDescription}
                onChange={(e) => setPlanDescription(e.target.value)}
                placeholder="Summary of included capabilities..."
                className="form-textarea h-20"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-monthly">
                Monthly Price (PKR)
              </label>
              <input
                id="plan-monthly"
                type="number"
                min={0}
                value={monthlyPricePkr}
                onChange={(e) => setMonthlyPricePkr(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-annual">
                Annual Price (PKR)
              </label>
              <input
                id="plan-annual"
                type="number"
                min={0}
                value={annualPricePkr}
                onChange={(e) => setAnnualPricePkr(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-students">
                Max Students
              </label>
              <input
                id="plan-students"
                type="number"
                min={1}
                value={maxStudents}
                onChange={(e) => setMaxStudents(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-teachers">
                Max Teachers
              </label>
              <input
                id="plan-teachers"
                type="number"
                min={1}
                value={maxTeachers}
                onChange={(e) => setMaxTeachers(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-peers">
                Max LAN Peers
              </label>
              <input
                id="plan-peers"
                type="number"
                min={1}
                value={maxLanPeers}
                onChange={(e) => setMaxLanPeers(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="plan-ai">
                AI Monthly Call Quota
              </label>
              <input
                id="plan-ai"
                type="number"
                min={0}
                value={aiMonthlyCallQuota}
                onChange={(e) => setAiMonthlyCallQuota(e.target.value)}
                className="form-input"
              />
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 p-3.5 min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
            <div>
              <p className="text-xs font-bold text-slate-900 dark:text-white">Plan Active for New Signups</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Visible in onboarding &amp; upgrade selectors
              </p>
            </div>
            <Switch checked={planActive} onCheckedChange={setPlanActive} />
          </label>

          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Default Module Entitlements
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {MODULE_OPTIONS.map((mod) => (
                <label
                  key={mod.key}
                  className="flex items-center justify-between gap-3 p-3 min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer"
                >
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {mod.label}
                  </span>
                  <Switch
                    checked={Boolean(planModules[mod.key])}
                    onCheckedChange={(val) =>
                      setPlanModules((prev) => ({ ...prev, [mod.key]: val }))
                    }
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsPlanModalOpen(false)}
              className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSavingPlan}
              className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
            >
              {isSavingPlan ? 'Saving Tier...' : 'Save Subscription Tier'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Create Invoice Modal */}
      <AppModal
        isOpen={isInvoiceModalOpen}
        onClose={() => setIsInvoiceModalOpen(false)}
        title="Create SaaS Subscription Invoice"
        subtitle="Issue a billing invoice to an onboarded school campus."
        maxWidth="lg"
      >
        <form onSubmit={handleCreateInvoice} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="inv-tenant">
                School Campus *
              </label>
              <select
                id="inv-tenant"
                required
                value={invTenantId}
                onChange={(e) => handleInvoiceTenantChange(e.target.value)}
                className="form-select"
              >
                <option value="">Select campus...</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.schoolName || t.schoolCode} ({t.schoolCode})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label" htmlFor="inv-plan">
                Plan Tier
              </label>
              <select
                id="inv-plan"
                value={invPlanId}
                onChange={(e) => handleInvoicePlanChange(e.target.value)}
                className="form-select"
              >
                {effectivePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label" htmlFor="inv-amount">
                Amount (PKR) *
              </label>
              <input
                id="inv-amount"
                type="number"
                required
                min={0}
                value={invAmountPkr}
                onChange={(e) => setInvAmountPkr(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="inv-period">
                Billing Period *
              </label>
              <input
                id="inv-period"
                type="text"
                required
                value={invBillingPeriod}
                onChange={(e) => setInvBillingPeriod(e.target.value)}
                placeholder="e.g. 2026-12"
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="inv-due">
                Due Date *
              </label>
              <input
                id="inv-due"
                type="date"
                required
                value={invDueDate}
                onChange={(e) => setInvDueDate(e.target.value)}
                className="form-input"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="inv-status">
                Initial Status
              </label>
              <select
                id="inv-status"
                value={invStatus}
                onChange={(e) => setInvStatus(e.target.value as SaaSInvoice['status'])}
                className="form-select"
              >
                <option value="pending">Pending</option>
                <option value="paid">Paid</option>
                <option value="overdue">Overdue</option>
                <option value="waived">Waived</option>
              </select>
            </div>

            <div>
              <label className="form-label" htmlFor="inv-method">
                Payment Method (optional)
              </label>
              <input
                id="inv-method"
                type="text"
                value={invPaymentMethod}
                onChange={(e) => setInvPaymentMethod(e.target.value)}
                placeholder="IBFT / JazzCash / Cash"
                className="form-input"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="inv-ref">
                Reference No. (optional)
              </label>
              <input
                id="inv-ref"
                type="text"
                value={invReferenceNo}
                onChange={(e) => setInvReferenceNo(e.target.value)}
                placeholder="TXN / Receipt Reference"
                className="form-input font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="inv-notes">
                Notes
              </label>
              <input
                id="inv-notes"
                type="text"
                value={invNotes}
                onChange={(e) => setInvNotes(e.target.value)}
                placeholder="Optional billing remarks"
                className="form-input"
              />
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsInvoiceModalOpen(false)}
              className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isCreatingInvoice}
              className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
            >
              {isCreatingInvoice ? 'Creating...' : 'Create Invoice'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Mark Invoice Paid Modal */}
      <AppModal
        isOpen={Boolean(payingInvoice)}
        onClose={() => setPayingInvoice(null)}
        title="Record Invoice Payment"
        subtitle={
          payingInvoice
            ? `${tenantMap.get(payingInvoice.tenantId)?.schoolName || payingInvoice.tenantId} • PKR ${Number(payingInvoice.amountPkr).toLocaleString()}`
            : undefined
        }
        maxWidth="md"
      >
        {payingInvoice && (
          <form onSubmit={handleConfirmMarkPaid} className="space-y-4">
            <div>
              <label className="form-label" htmlFor="pay-method">
                Payment Method
              </label>
              <input
                id="pay-method"
                type="text"
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                placeholder="Bank Transfer / IBFT / Easypaisa"
                className="form-input"
              />
            </div>
            <div>
              <label className="form-label" htmlFor="pay-ref">
                Transaction / Receipt Reference
              </label>
              <input
                id="pay-ref"
                type="text"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="e.g. IBFT-984321"
                className="form-input font-mono"
              />
            </div>
            <div>
              <label className="form-label" htmlFor="pay-notes">
                Notes
              </label>
              <input
                id="pay-notes"
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="Optional confirmation note"
                className="form-input"
              />
            </div>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPayingInvoice(null)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={updatingInvoiceId === payingInvoice.id}
                className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                <Clock className={cn('h-4 w-4 mr-1.5 hidden', updatingInvoiceId === payingInvoice.id && 'inline animate-spin')} />
                Confirm Paid
              </Button>
            </div>
          </form>
        )}
      </AppModal>
    </div>
  );
}
