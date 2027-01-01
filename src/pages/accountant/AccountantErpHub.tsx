import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  ArrowUpRight,
  BookOpen,
  Building2,
  Calendar,
  CheckCircle2,
  CreditCard,
  DollarSign,
  Landmark,
  Package,
  PieChart,
  Plus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { getAllExpenses, getAllFeeRecords, syncOperationsToErpGl } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { formatRs, reconcileFeeTotals, roundMoney, sanitizeMoney } from '@/lib/financeEngine';
import type { Expense, FeeRecord } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { useAccountingErp } from '@/components/accounting/useAccountingErp';
import {
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import {
  FinancialStatementsPanel,
  type StatementTab,
} from '@/components/accounting/FinancialStatementsPanel';
import { StudentFeeHistoryPanel } from '@/components/accounting/StudentFeeHistoryPanel';
import {
  GeneralLedgerPanel,
  type GeneralLedgerSubTab,
} from '@/components/accounting/GeneralLedgerPanel';
import {
  CashBankVendorsPanel,
  type CashBankSubTab,
} from '@/components/accounting/CashBankVendorsPanel';
import {
  PayrollAssetsPeriodsPanel,
  type PayrollSubTabKey,
} from '@/components/accounting/PayrollAssetsPeriodsPanel';
import { InventoryDashboard } from '@/pages/admin/InventoryDashboard';

type HubTabKey =
  | 'overview'
  | 'student_fees'
  | 'ledger_coa'
  | 'cash_bank_ap'
  | 'payroll_assets_periods'
  | 'inventory';

type PeriodPresetKey = 'this_month' | 'last_month' | 'this_quarter' | 'this_year';

const VALID_TABS: ReadonlySet<HubTabKey> = new Set<HubTabKey>([
  'overview',
  'student_fees',
  'ledger_coa',
  'cash_bank_ap',
  'payroll_assets_periods',
  'inventory',
]);

const STATEMENT_SUBS: ReadonlySet<StatementTab> = new Set<StatementTab>([
  'income',
  'balance',
  'trial',
  'cashflow',
]);
const LEDGER_SUBS: ReadonlySet<GeneralLedgerSubTab> = new Set<GeneralLedgerSubTab>([
  'coa',
  'ledger',
  'journals',
]);
const CASH_BANK_SUBS: ReadonlySet<CashBankSubTab> = new Set<CashBankSubTab>([
  'income_expense',
  'cash_bank',
  'vendors',
]);
const PAYROLL_SUBS: ReadonlySet<PayrollSubTabKey> = new Set<PayrollSubTabKey>([
  'payroll',
  'assets',
  'budgets',
  'periods',
]);

function resolveHubTab(value: string | null): HubTabKey {
  if (value === 'cash_bank') return 'cash_bank_ap';
  if (value === 'payroll') return 'payroll_assets_periods';
  if (value !== null && VALID_TABS.has(value as HubTabKey)) return value as HubTabKey;
  return 'overview';
}

/** Parses finite monetary values while preserving negative signs (deficits, overdrafts, credit balances). */
function parseSignedMoney(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return roundMoney(n);
}

function formatMoney(value: number, currency: string): string {
  const safe = parseSignedMoney(value);
  if (currency === 'PKR') return formatRs(safe);
  const abs = Math.abs(safe);
  const isWhole = Math.abs(abs - Math.round(abs)) < 0.005;
  return `${safe < 0 ? '-' : ''}${currency} ${abs.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
}

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getPresetRange(
  preset: PeriodPresetKey,
  launchStartDate?: string
): { fromDate: string; toDate: string } {
  const now = new Date();
  const todayYmd = toLocalYmd(now);
  const year = now.getFullYear();
  const month = now.getMonth();
  if (preset === 'this_month') {
    if (launchStartDate && todayYmd < launchStartDate) {
      const [yStr, mStr] = launchStartDate.split('-');
      const ly = Number(yStr) || 2027;
      const lm = Number(mStr) || 1;
      return {
        fromDate: launchStartDate,
        toDate: toLocalYmd(new Date(ly, lm, 0)),
      };
    }
    return {
      fromDate: toLocalYmd(new Date(year, month, 1)),
      toDate: todayYmd,
    };
  }
  if (preset === 'last_month') {
    return {
      fromDate: toLocalYmd(new Date(year, month - 1, 1)),
      toDate: toLocalYmd(new Date(year, month, 0)),
    };
  }
  if (preset === 'this_quarter') {
    const qStart = Math.floor(month / 3) * 3;
    return {
      fromDate: toLocalYmd(new Date(year, qStart, 1)),
      toDate: todayYmd,
    };
  }
  return {
    fromDate: toLocalYmd(new Date(year, 0, 1)),
    toDate: todayYmd,
  };
}

function isFeePaymentPostedToGl(
  fee: FeeRecord,
  payment: NonNullable<FeeRecord['payments']>[number],
  postedKeys: ReadonlySet<string>,
  restoreKeys: readonly string[]
): boolean {
  const candidates = [
    `op-fee-${payment.id}-${fee.id}`,
    ...(payment.receiptNo
      ? [
          `op-fee-${payment.receiptNo}-${fee.id}`,
          `op-fam-${payment.receiptNo}-${fee.id}`,
          `op-fam-adv-${payment.receiptNo}-${fee.id}`,
          `op-fee-adv-${payment.receiptNo}-${fee.id}`,
        ]
      : []),
  ];
  if (candidates.some((key) => postedKeys.has(key))) {
    return true;
  }
  const restorePrefix = `op-fee-restore-${payment.id}-${fee.id}-`;
  return restoreKeys.some((key) => key.startsWith(restorePrefix));
}

function isLegacyFeePostedToGl(
  fee: FeeRecord,
  postedKeys: ReadonlySet<string>,
  restoreKeys: readonly string[]
): boolean {
  const primaryRef = fee.voucherNo || fee.id;
  const candidates = [
    `op-fee-${primaryRef}-${fee.id}`,
    `op-fam-${primaryRef}-${fee.id}`,
    `op-fam-adv-${primaryRef}-${fee.id}`,
    `op-fee-${fee.id}-${fee.id}`,
  ];
  if (candidates.some((key) => postedKeys.has(key))) {
    return true;
  }
  const restorePrefixes = [
    `op-fee-restore-${primaryRef}-${fee.id}-`,
    `op-fee-restore-${fee.id}-`,
  ];
  return restoreKeys.some((key) => restorePrefixes.some((p) => key.startsWith(p)));
}

const PERIOD_PRESETS: Array<{ key: PeriodPresetKey; label: string }> = [
  { key: 'this_month', label: 'This Month' },
  { key: 'last_month', label: 'Last Month' },
  { key: 'this_quarter', label: 'Quarter' },
  { key: 'this_year', label: 'This Year' },
];

export function AccountantErpHub() {
  const erp = useAccountingErp();
  const { bundle, statements, isLoading, error: erpError, refresh, silentRefresh, fromDate, toDate, setDateRange } = erp;
  const financeLaunchKey = JSON.stringify(erp.activeTenant?.metadata?.financeLaunch ?? null);
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(erp.activeTenant),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [financeLaunchKey]
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const [isSyncingOps, setIsSyncingOps] = useState(false);
  const [quickOpenAction, setQuickOpenAction] = useState<'expense' | 'income' | null>(null);
  const [opFees, setOpFees] = useState<FeeRecord[]>([]);
  const [opExpenses, setOpExpenses] = useState<Expense[]>([]);
  const [reconLoadFailed, setReconLoadFailed] = useState(false);

  const loadOperationalCounts = useCallback(async () => {
    try {
      const [f, e] = await Promise.all([getAllFeeRecords(), getAllExpenses()]);
      setOpFees(f.filter((row) => isFeeRecordOnOrAfterLaunch(row, launchConfig)));
      setOpExpenses(e.filter((row) => isExpenseOnOrAfterLaunch(row, launchConfig)));
      setReconLoadFailed(false);
    } catch {
      setReconLoadFailed(true);
    }
  }, [launchConfig]);

  useEffect(() => {
    void loadOperationalCounts();
  }, [loadOperationalCounts]);

  const handleFeeChange = useCallback(() => {
    void loadOperationalCounts();
    void silentRefresh();
  }, [loadOperationalCounts, silentRefresh]);

  const handleExpenseChange = useCallback(() => {
    void loadOperationalCounts();
    void silentRefresh();
  }, [loadOperationalCounts, silentRefresh]);

  const handleFullRefresh = useCallback(async () => {
    await Promise.all([refresh(), loadOperationalCounts()]);
  }, [refresh, loadOperationalCounts]);

  useEventListener(EVENTS.FEE_CHANGE, handleFeeChange);
  useEventListener(EVENTS.EXPENSE_CHANGE, handleExpenseChange);

  const rawTab = searchParams.get('tab');
  const rawSub = searchParams.get('sub');
  const activeTab: HubTabKey = resolveHubTab(rawTab);

  const overviewSubTab: StatementTab =
    rawSub && STATEMENT_SUBS.has(rawSub as StatementTab) ? (rawSub as StatementTab) : 'income';
  const ledgerSubTab: GeneralLedgerSubTab =
    rawSub && LEDGER_SUBS.has(rawSub as GeneralLedgerSubTab)
      ? (rawSub as GeneralLedgerSubTab)
      : 'coa';
  const cashBankSubTab: CashBankSubTab =
    rawSub && CASH_BANK_SUBS.has(rawSub as CashBankSubTab)
      ? (rawSub as CashBankSubTab)
      : rawTab === 'cash_bank'
        ? 'cash_bank'
        : 'income_expense';
  const payrollSubTab: PayrollSubTabKey =
    rawSub && PAYROLL_SUBS.has(rawSub as PayrollSubTabKey)
      ? (rawSub as PayrollSubTabKey)
      : 'payroll';

  const navigateToSection = (tab: HubTabKey, sub?: string) => {
    const next = new URLSearchParams(searchParams);
    if (tab === 'overview') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    if (sub) {
      next.set('sub', sub);
    } else {
      next.delete('sub');
    }
    setSearchParams(next, { replace: true });
  };

  const handleTabChange = (tab: HubTabKey) => navigateToSection(tab);

  const handleQuickAction = (action: 'expense' | 'income') => {
    setQuickOpenAction(action);
    navigateToSection('cash_bank_ap', 'income_expense');
  };

  const handleSubTabChange = (sub: string) => {
    const next = new URLSearchParams(searchParams);
    if (activeTab !== 'overview') {
      next.set('tab', activeTab);
    }
    next.set('sub', sub);
    setSearchParams(next, { replace: true });
  };

  const activePreset = useMemo<PeriodPresetKey | null>(() => {
    for (const preset of PERIOD_PRESETS) {
      const r = getPresetRange(preset.key, launchConfig.launchStartDate);
      if (r.fromDate === fromDate && r.toDate === toDate) return preset.key;
    }
    return null;
  }, [fromDate, toDate, launchConfig.launchStartDate]);

  const currency = bundle?.settings?.base_currency || 'PKR';
  const currentUserId = erp.user?.schoolId || erp.user?.id || 'ADM001';

  const glReconStats = useMemo(() => {
    const postedKeys = new Set(
      (bundle?.journalEntries ?? [])
        .map((je) => je.idempotency_key)
        .filter((k): k is string => Boolean(k))
    );
    const restoreKeys = Array.from(postedKeys).filter((k) => k.startsWith('op-fee-restore-'));
    const syncedOpExpenseIds = new Set<string>();
    for (const ee of bundle?.expenseEntries ?? []) {
      const match = (ee.description || '').match(/\[op:([^\]]+)\]/);
      if (match?.[1]) syncedOpExpenseIds.add(match[1]);
    }

    let unpostedFees = 0;
    let totalFeeEvents = 0;
    for (const fee of opFees) {
      if (fee.isDeleted) continue;
      if (fee.payments && fee.payments.length > 0) {
        for (const p of fee.payments) {
          if (p.method === 'advance' || sanitizeMoney(p.amount) <= 0) continue;
          totalFeeEvents += 1;
          if (!isFeePaymentPostedToGl(fee, p, postedKeys, restoreKeys)) {
            unpostedFees += 1;
          }
        }
      } else if (sanitizeMoney(fee.paid) > 0) {
        totalFeeEvents += 1;
        if (!isLegacyFeePostedToGl(fee, postedKeys, restoreKeys)) {
          unpostedFees += 1;
        }
      }
    }

    let unpostedExpenses = 0;
    let totalExpenseEvents = 0;
    for (const exp of opExpenses) {
      if (
        exp.isDeleted ||
        String(exp.approvedBy || '').trim().toLowerCase() === 'rejected' ||
        sanitizeMoney(exp.amount) <= 0
      ) continue;
      totalExpenseEvents += 1;
      const key = `op-exp-${exp.receiptNo || exp.id}`;
      if (!postedKeys.has(key) && !syncedOpExpenseIds.has(exp.id)) {
        unpostedExpenses += 1;
      }
    }

    return {
      unpostedFees,
      unpostedExpenses,
      unpostedTotal: unpostedFees + unpostedExpenses,
      totalOpsCount: totalFeeEvents + totalExpenseEvents,
      journalCount: bundle?.journalEntries?.length ?? 0,
    };
  }, [bundle?.journalEntries, bundle?.expenseEntries, opFees, opExpenses]);

  const tabAttentionCounts = useMemo(() => {
    const pendingExpenses = (bundle?.expenseEntries ?? []).filter(
      (e) => e.approval_status === 'pending'
    ).length;
    const openBills = (bundle?.vendorBills ?? []).filter(
      (b) => b.status === 'unpaid' || b.status === 'partial'
    ).length;
    const openPayroll = (bundle?.payrollRuns ?? []).filter(
      (r) => r.status === 'draft' || r.status === 'approved'
    ).length;
    return {
      cashAndBills: pendingExpenses + openBills,
      payroll: openPayroll,
    };
  }, [bundle?.expenseEntries, bundle?.vendorBills, bundle?.payrollRuns]);

  const handleSyncOpsToGl = async () => {
    const pendingBefore = glReconStats.unpostedTotal;
    setIsSyncingOps(true);
    try {
      const res = await syncOperationsToErpGl(erp.tenantId, erp.user?.name || 'Accountant');
      await Promise.all([refresh(), loadOperationalCounts()]);
      if (res.syncedFees + res.syncedExpenses === 0) {
        if (pendingBefore > 0) {
          toast.warning(
            'No pending entries could be posted. Verify accounting periods are open and check console logs.'
          );
        } else {
          toast.info('Operational fees & expenses are already in sync with the General Ledger.');
        }
      } else {
        toast.success(
          `Synced ${res.syncedFees} fee receipt(s) and ${res.syncedExpenses} expense(s) to General Ledger.`
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync operational vouchers to GL.');
    } finally {
      setIsSyncingOps(false);
    }
  };

  const operationalFeeSummary = useMemo(() => reconcileFeeTotals(opFees), [opFees]);

  // Derive all KPI metrics from `statements`, preserving negative signs (deficits/overdrafts).
  // When operational challans exist without accrual 1130 invoices, surface reconciled pending dues.
  const kpis = useMemo(() => {
    const totalIncome = parseSignedMoney(statements.income_statement.total_income);
    const totalExpenses = parseSignedMoney(statements.income_statement.total_expense);
    const netSurplus = parseSignedMoney(statements.income_statement.net_surplus);

    const cashAndBank = roundMoney(
      statements.accounts
        .filter(
          (acc) =>
            acc.code === '1110' ||
            acc.code === '1120' ||
            (acc.account_type === 'asset' && /\b(cash|bank)\b/i.test(acc.name))
        )
        .reduce((sum, acc) => sum + parseSignedMoney(acc.net_balance), 0)
    );

    const glReceivables = roundMoney(
      statements.accounts
        .filter((acc) => acc.code === '1130')
        .reduce((sum, acc) => sum + parseSignedMoney(acc.net_balance), 0)
    );

    const studentReceivables =
      Math.abs(glReceivables) > 0.005
        ? glReceivables
        : operationalFeeSummary.totalPending;

    return {
      totalIncome,
      totalExpenses,
      netSurplus,
      cashAndBank,
      studentReceivables,
      isBalanced: Boolean(statements.trial_balance.is_balanced),
      tbDebit: parseSignedMoney(statements.trial_balance.total_debit),
      tbCredit: parseSignedMoney(statements.trial_balance.total_credit),
    };
  }, [statements, operationalFeeSummary.totalPending]);

  const isInventoryTab = activeTab === 'inventory';

  const tabs: Array<{
    key: HubTabKey;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { key: 'overview', label: 'Summary', icon: PieChart },
    { key: 'student_fees', label: 'Fees', icon: Users },
    { key: 'ledger_coa', label: 'Ledger', icon: BookOpen },
    {
      key: 'cash_bank_ap',
      label: 'Cash & Bills',
      icon: CreditCard,
      badge: tabAttentionCounts.cashAndBills,
    },
    {
      key: 'payroll_assets_periods',
      label: 'Payroll',
      icon: Building2,
      badge: tabAttentionCounts.payroll,
    },
    { key: 'inventory', label: 'Inventory', icon: Package },
  ];

  const kpiCards: Array<{
    key: string;
    label: string;
    value: number;
    icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
    valueClass?: string;
    targetTab: HubTabKey;
    targetSub?: string;
    isActive: boolean;
  }> = [
    {
      key: 'income',
      label: 'Total Income',
      value: kpis.totalIncome,
      icon: TrendingUp,
      iconClass: 'text-emerald-600 dark:text-emerald-400',
      targetTab: 'overview',
      targetSub: 'income',
      isActive: activeTab === 'overview' && overviewSubTab === 'income',
    },
    {
      key: 'expense',
      label: 'Total Expenses',
      value: kpis.totalExpenses,
      icon: TrendingDown,
      iconClass: 'text-rose-600 dark:text-rose-400',
      targetTab: 'cash_bank_ap',
      targetSub: 'income_expense',
      isActive: activeTab === 'cash_bank_ap' && cashBankSubTab === 'income_expense',
    },
    {
      key: 'net',
      label: kpis.netSurplus >= 0 ? 'Net Surplus' : 'Net Deficit',
      value: kpis.netSurplus,
      icon: DollarSign,
      iconClass:
        kpis.netSurplus >= 0
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-rose-600 dark:text-rose-400',
      valueClass:
        kpis.netSurplus >= 0
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-rose-600 dark:text-rose-400',
      targetTab: 'overview',
      targetSub: 'balance',
      isActive: activeTab === 'overview' && overviewSubTab === 'balance',
    },
    {
      key: 'cash',
      label: 'Cash & Bank',
      value: kpis.cashAndBank,
      icon: Landmark,
      iconClass:
        kpis.cashAndBank < 0
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-sky-600 dark:text-sky-400',
      valueClass: kpis.cashAndBank < 0 ? 'text-rose-600 dark:text-rose-400' : undefined,
      targetTab: 'cash_bank_ap',
      targetSub: 'cash_bank',
      isActive: activeTab === 'cash_bank_ap' && cashBankSubTab === 'cash_bank',
    },
    {
      key: 'receivables',
      label: 'Unpaid Fees',
      value: kpis.studentReceivables,
      icon: Users,
      iconClass: 'text-amber-600 dark:text-amber-400',
      targetTab: 'student_fees',
      isActive: activeTab === 'student_fees',
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-5 pb-10 min-w-0">
      {/* Compact Executive Header */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 sm:p-5 space-y-3 print:hidden min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Accounting &amp; Inventory
              </h1>
              {!kpis.isBalanced ? (
                <Badge
                  variant="outline"
                  className="text-[11px] font-semibold shrink-0 border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                >
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  Out of Balance
                </Badge>
              ) : glReconStats.unpostedTotal > 0 ? (
                <Badge
                  variant="outline"
                  className="text-[11px] font-semibold shrink-0 border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  Sync Pending ({glReconStats.unpostedTotal})
                </Badge>
              ) : reconLoadFailed ? (
                <Badge
                  variant="outline"
                  className="text-[11px] font-semibold shrink-0 border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300"
                >
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  Sync Unverified
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="text-[11px] font-semibold shrink-0 border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                >
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Balanced
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
              <span className="capitalize">{bundle?.settings?.accounting_basis || 'accrual'}</span>
              <span aria-hidden="true">&middot;</span>
              <span className="inline-flex items-center gap-1 font-mono text-slate-600 dark:text-slate-300">
                <Calendar className="h-3 w-3 shrink-0" />
                {fromDate} &ndash; {toDate}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!isInventoryTab && (
              <>
                <Button
                  size="sm"
                  onClick={() => handleQuickAction('expense')}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Expense
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleQuickAction('income')}
                  className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-semibold border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Income
                </Button>
              </>
            )}
            {!isInventoryTab && glReconStats.unpostedTotal === 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleSyncOpsToGl()}
                disabled={isSyncingOps || isLoading}
                className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-semibold"
              >
                <ArrowUpDown className={cn('h-3.5 w-3.5 mr-1.5', isSyncingOps && 'animate-pulse')} />
                {isSyncingOps ? 'Syncing...' : 'Sync GL'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleFullRefresh()}
              disabled={isLoading}
              className="min-h-[44px] sm:min-h-[38px] px-3.5 text-xs font-semibold"
            >
              <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5', isLoading && 'animate-spin')} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Period Quick Presets & Pre-Launch Filter (Financial tabs only) */}
        {!isInventoryTab && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain no-scrollbar">
              {PERIOD_PRESETS.map((preset) => {
                const isSelected = activePreset === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => {
                      const next = getPresetRange(preset.key, launchConfig.launchStartDate);
                      setDateRange(next.fromDate, next.toDate);
                    }}
                    className={cn(
                      'px-3 min-h-[44px] sm:min-h-[34px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors shrink-0 touch-manipulation',
                      isSelected
                        ? 'bg-slate-900 text-white dark:bg-emerald-600 dark:text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            {erp.preLaunchCount > 0 && (
              <button
                type="button"
                onClick={() => erp.setShowPreLaunch(!erp.showPreLaunch)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 min-h-[44px] sm:min-h-[34px] rounded-lg text-xs font-semibold border transition-colors shrink-0 whitespace-nowrap',
                  erp.showPreLaunch
                    ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                )}
                title={`Entries dated before ${erp.launchStartDate}`}
              >
                <Calendar className="h-3.5 w-3.5 shrink-0" />
                {erp.showPreLaunch
                  ? `All Dates (${erp.preLaunchCount} pre-launch)`
                  : `2027+ Only (${erp.preLaunchCount} hidden)`}
              </button>
            )}
          </div>
        )}
      </div>

      {/* ERP Load Error Banner */}
      {erpError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800/80 bg-rose-50 dark:bg-rose-950/35 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rose-900 dark:text-rose-200 print:hidden"
        >
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
            <span className="break-words min-w-0">{erpError}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleFullRefresh()}
            disabled={isLoading}
            className="min-h-[44px] sm:min-h-[34px] text-xs font-semibold border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/50 shrink-0 w-fit"
          >
            Retry
          </Button>
        </div>
      )}

      {/* GL Reconciliation Status Strip (Financial tabs only) */}
      {!isInventoryTab && (
        <div
          className={cn(
            'rounded-xl border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs print:hidden',
            reconLoadFailed
              ? 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
              : glReconStats.unpostedTotal === 0
                ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/80 text-emerald-900 dark:text-emerald-200'
                : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            {reconLoadFailed ? (
              <AlertTriangle className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
            ) : glReconStats.unpostedTotal === 0 ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <div className="min-w-0 tabular-nums">
              {reconLoadFailed ? (
                <span>Unable to check GL sync status.</span>
              ) : glReconStats.unpostedTotal === 0 ? (
                <span>
                  <span className="font-semibold">GL Reconciled</span>
                  <span className="mx-1.5 opacity-60">&middot;</span>
                  {glReconStats.totalOpsCount} {glReconStats.totalOpsCount === 1 ? 'item' : 'items'}
                  <span className="mx-1.5 opacity-60">&middot;</span>
                  {glReconStats.journalCount} {glReconStats.journalCount === 1 ? 'journal' : 'journals'}
                  {operationalFeeSummary.totalInvoiced > 0 && (
                    <>
                      <span className="mx-1.5 opacity-60">&middot;</span>
                      <span>
                        Invoiced {formatMoney(operationalFeeSummary.totalInvoiced, currency)} = Collected{' '}
                        {formatMoney(operationalFeeSummary.totalCollected, currency)} + Pending{' '}
                        {formatMoney(operationalFeeSummary.totalPending, currency)}
                      </span>
                    </>
                  )}
                </span>
              ) : (
                <span>
                  <span className="font-semibold">{glReconStats.unpostedTotal} pending GL sync</span>{' '}
                  <span className="opacity-80">
                    ({glReconStats.unpostedFees} {glReconStats.unpostedFees === 1 ? 'fee' : 'fees'},{' '}
                    {glReconStats.unpostedExpenses} {glReconStats.unpostedExpenses === 1 ? 'expense' : 'expenses'})
                  </span>
                </span>
              )}
            </div>
          </div>
          {reconLoadFailed ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadOperationalCounts()}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold shrink-0 w-fit"
            >
              Retry
            </Button>
          ) : glReconStats.unpostedTotal > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="default"
              onClick={() => void handleSyncOpsToGl()}
              disabled={isSyncingOps || isLoading}
              className="min-h-[44px] sm:min-h-[34px] px-3 rounded-lg text-xs font-semibold shrink-0 bg-amber-600 hover:bg-amber-500 text-white w-fit"
            >
              <ArrowUpDown className={cn('h-3.5 w-3.5 mr-1.5', isSyncingOps && 'animate-pulse')} />
              {isSyncingOps ? 'Syncing...' : 'Sync GL'}
            </Button>
          ) : null}
        </div>
      )}

      {/* Balanced Responsive KPI Grid — Summary tab only to keep operational tabs clean & uncluttered */}
      {activeTab === 'overview' && (
        isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-6 xl:grid-cols-5 gap-2.5 sm:gap-3 print:hidden">
            {[1, 2, 3, 4, 5].map((i) => (
              <Skeleton
                key={i}
                className={cn(
                  'h-[80px] rounded-xl',
                  i <= 3 ? 'sm:col-span-2 xl:col-span-1' : 'sm:col-span-3 xl:col-span-1',
                  i === 5 && 'col-span-2 sm:col-span-3 xl:col-span-1'
                )}
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-6 xl:grid-cols-5 gap-2.5 sm:gap-3 print:hidden">
            {kpiCards.map((card, idx) => {
              const Icon = card.icon;
              const formatted = formatMoney(card.value, currency);
              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => navigateToSection(card.targetTab, card.targetSub)}
                  className={cn(
                    'group text-left min-w-0 p-3.5 sm:p-4 rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 overflow-hidden',
                    idx < 3 ? 'sm:col-span-2 xl:col-span-1' : 'sm:col-span-3 xl:col-span-1',
                    idx === 4 && 'col-span-2 sm:col-span-3 xl:col-span-1',
                    card.isActive
                      ? 'border-emerald-500/70 bg-emerald-50/40 dark:bg-emerald-950/20 dark:border-emerald-600/70 shadow-sm'
                      : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/70 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/60 dark:hover:bg-slate-900'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="text-xs font-medium text-muted-foreground truncate">
                      {card.label}
                    </span>
                    <span className="inline-flex items-center gap-0.5 shrink-0">
                      <Icon className={cn('h-4 w-4', card.iconClass)} />
                      <ArrowUpRight className="h-3 w-3 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity hidden sm:block" />
                    </span>
                  </div>
                  <p
                    title={formatted}
                    className={cn(
                      'text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5',
                      card.valueClass || 'text-slate-900 dark:text-white'
                    )}
                  >
                    {formatted}
                  </p>
                </button>
              );
            })}
          </div>
        )
      )}

      {/* Responsive Touch-Friendly Section Tab Strip */}
      <div className="relative print:hidden">
        <nav
          aria-label="Accounting sections"
          className="flex flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain no-scrollbar pb-2 pr-6 lg:pr-0 border-b border-slate-200 dark:border-slate-800 snap-x"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => handleTabChange(tab.key)}
                className={cn(
                  'snap-start inline-flex items-center gap-2 px-3.5 py-2 min-h-[44px] rounded-xl text-xs font-semibold whitespace-nowrap transition-colors touch-manipulation shrink-0',
                  active
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/70'
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tab.label}</span>
                {typeof tab.badge === 'number' && tab.badge > 0 && (
                  <span
                    className={cn(
                      'inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums',
                      active
                        ? 'bg-white/25 text-white'
                        : 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                    )}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 bottom-2 w-8 bg-gradient-to-l from-slate-50/95 dark:from-slate-950/95 to-transparent lg:hidden"
        />
      </div>

      {/* Active Tab Panel */}
      <div className="min-w-0">
        {activeTab === 'overview' && (
          <FinancialStatementsPanel
            erp={erp}
            activeSubTab={overviewSubTab}
            onSubTabChange={(sub) => handleSubTabChange(sub)}
          />
        )}
        {activeTab === 'student_fees' && (
          <StudentFeeHistoryPanel
            erp={erp}
            tenantId={erp.tenantId}
            currentUserId={currentUserId}
            currentUserRole={erp.user?.role}
            bundle={erp.bundle}
            onRefresh={erp.refresh}
            currency={currency}
            initialStudentId={searchParams.get('student') || undefined}
          />
        )}
        {activeTab === 'ledger_coa' && (
          <GeneralLedgerPanel
            erp={erp}
            activeSubTab={ledgerSubTab}
            onSubTabChange={(sub) => handleSubTabChange(sub)}
          />
        )}
        {activeTab === 'cash_bank_ap' && (
          <CashBankVendorsPanel
            erp={erp}
            tenantId={erp.tenantId}
            currentUserId={currentUserId}
            currentUserRole={erp.user?.role}
            bundle={erp.bundle}
            onRefresh={erp.refresh}
            currency={currency}
            activeSubTab={cashBankSubTab}
            onSubTabChange={(sub) => handleSubTabChange(sub)}
            autoOpenAction={quickOpenAction}
            onAutoOpenHandled={() => setQuickOpenAction(null)}
            launchStartDate={erp.launchStartDate}
            showPreLaunch={erp.showPreLaunch}
            onEnablePreLaunch={() => erp.setShowPreLaunch(true)}
          />
        )}
        {activeTab === 'payroll_assets_periods' && (
          <PayrollAssetsPeriodsPanel
            erp={erp}
            activeSubTab={payrollSubTab}
            onSubTabChange={(sub) => handleSubTabChange(sub)}
          />
        )}
        {activeTab === 'inventory' && <InventoryDashboard />}
      </div>
    </div>
  );
}
