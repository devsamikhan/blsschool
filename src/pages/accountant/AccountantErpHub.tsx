import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  BookOpen,
  Building2,
  CheckCircle2,
  CreditCard,
  DollarSign,
  Landmark,
  Package,
  PieChart,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { getAllExpenses, getAllFeeRecords, syncOperationsToErpGl } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { roundMoney, sanitizeMoney } from '@/lib/financeEngine';
import type { Expense, FeeRecord } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { useAccountingErp } from '@/components/accounting/useAccountingErp';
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

function formatMoney(value: number, currency: string): string {
  const safe = roundMoney(sanitizeMoney(value));
  const isWhole = Math.abs(safe - Math.round(safe)) < 0.005;
  const displayCurrency = currency === 'PKR' ? 'Rs.' : currency;
  return `${displayCurrency} ${safe.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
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
  ];
  if (candidates.some((key) => postedKeys.has(key))) {
    return true;
  }
  const restorePrefix = `op-fee-restore-${primaryRef}-${fee.id}-`;
  return restoreKeys.some((key) => key.startsWith(restorePrefix));
}

export function AccountantErpHub() {
  const erp = useAccountingErp();
  const { bundle, statements, isLoading, refresh, fromDate, toDate } = erp;
  const [searchParams, setSearchParams] = useSearchParams();
  const [isSyncingOps, setIsSyncingOps] = useState(false);
  const [opFees, setOpFees] = useState<FeeRecord[]>([]);
  const [opExpenses, setOpExpenses] = useState<Expense[]>([]);

  const loadOperationalCounts = useCallback(async () => {
    try {
      const [f, e] = await Promise.all([getAllFeeRecords(), getAllExpenses()]);
      setOpFees(f);
      setOpExpenses(e);
    } catch {
      // Non-blocking reconciliation banner
    }
  }, []);

  useEffect(() => {
    void loadOperationalCounts();
  }, [loadOperationalCounts]);

  const handleFeeChange = useCallback(() => {
    void loadOperationalCounts();
    void refresh();
  }, [loadOperationalCounts, refresh]);

  useEventListener(EVENTS.FEE_CHANGE, handleFeeChange);
  useEventListener(EVENTS.EXPENSE_CHANGE, loadOperationalCounts);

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

  const handleTabChange = (tab: HubTabKey) => {
    const next = new URLSearchParams(searchParams);
    next.delete('sub');
    if (tab === 'overview') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  const handleSubTabChange = (sub: string) => {
    const next = new URLSearchParams(searchParams);
    if (activeTab !== 'overview') {
      next.set('tab', activeTab);
    }
    next.set('sub', sub);
    setSearchParams(next, { replace: true });
  };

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
      if (exp.isDeleted || exp.approvedBy === 'Rejected' || sanitizeMoney(exp.amount) <= 0) continue;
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

  const handleSyncOpsToGl = async () => {
    setIsSyncingOps(true);
    try {
      const res = await syncOperationsToErpGl(erp.tenantId, erp.user?.name || 'Accountant');
      await Promise.all([refresh(), loadOperationalCounts()]);
      if (res.syncedFees + res.syncedExpenses === 0) {
        toast.info('Operational fees & expenses are already in sync with the General Ledger.');
      } else {
        toast.success(
          `Synced ${res.syncedFees} fee receipt(s) and ${res.syncedExpenses} expense(s) to General Ledger.`
        );
      }
    } catch {
      toast.error('Failed to sync operational vouchers to GL.');
    } finally {
      setIsSyncingOps(false);
    }
  };

  // Derive all KPI metrics strictly from `statements`
  const kpis = useMemo(() => {
    const totalIncome = roundMoney(sanitizeMoney(statements.income_statement.total_income));
    const totalExpenses = roundMoney(sanitizeMoney(statements.income_statement.total_expense));
    const netSurplus = roundMoney(statements.income_statement.net_surplus);

    const cashAndBank = roundMoney(
      statements.accounts
        .filter(
          (acc) =>
            acc.code === '1110' ||
            acc.code === '1120' ||
            (acc.account_type === 'asset' && /\b(cash|bank)\b/i.test(acc.name))
        )
        .reduce((sum, acc) => sum + acc.net_balance, 0)
    );

    const studentReceivables = roundMoney(
      statements.accounts
        .filter((acc) => acc.code === '1130')
        .reduce((sum, acc) => sum + acc.net_balance, 0)
    );

    return {
      totalIncome,
      totalExpenses,
      netSurplus,
      cashAndBank,
      studentReceivables,
      isBalanced: statements.trial_balance.is_balanced,
      tbDebit: statements.trial_balance.total_debit,
      tbCredit: statements.trial_balance.total_credit,
    };
  }, [statements]);

  const tabs: Array<{
    key: HubTabKey;
    label: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      key: 'overview',
      label: 'Summary',
      subtitle: 'Profit, Loss & Balance Sheet',
      icon: PieChart,
    },
    {
      key: 'student_fees',
      label: 'Fees',
      subtitle: 'Invoices, payments & balance',
      icon: Users,
    },
    {
      key: 'ledger_coa',
      label: 'Ledger',
      subtitle: 'Accounts & manual entries',
      icon: BookOpen,
    },
    {
      key: 'cash_bank_ap',
      label: 'Cash & Bills',
      subtitle: 'Income, expenses, cash & banks',
      icon: CreditCard,
    },
    {
      key: 'payroll_assets_periods',
      label: 'Payroll',
      subtitle: 'Salaries, assets & closing',
      icon: Building2,
    },
    {
      key: 'inventory',
      label: 'Inventory',
      subtitle: 'Supplies, books & equipment',
      icon: Package,
    },
  ];

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Accounting &amp; Inventory
            </h1>
            <Badge
              variant="outline"
              className={cn(
                'text-[11px] font-medium',
                kpis.isBalanced
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              )}
            >
              {kpis.isBalanced ? (
                <>
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Balanced
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3 w-3 mr-1" />
                  Out of Balance
                </>
              )}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="capitalize">{bundle?.settings?.accounting_basis || 'accrual'} basis</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">
              {fromDate} – {toDate}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {glReconStats.unpostedTotal === 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleSyncOpsToGl()}
              disabled={isSyncingOps || isLoading}
              className="min-h-[44px] sm:min-h-[38px] text-xs"
            >
              <ArrowUpDown className={cn('h-3.5 w-3.5 mr-1.5', isSyncingOps && 'animate-pulse')} />
              {isSyncingOps ? 'Syncing...' : 'Sync Operations to GL'}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => refresh()}
            disabled={isLoading}
            className="min-h-[44px] sm:min-h-[38px] text-xs"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5', isLoading && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* GL Reconciliation Status Strip */}
      <div
        className={cn(
          'rounded-xl border px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs print:hidden',
          glReconStats.unpostedTotal === 0
            ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
            : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          {glReconStats.unpostedTotal === 0 ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          )}
          <div className="min-w-0">
            <span className="font-bold">GL Reconciliation Status: </span>
            {glReconStats.unpostedTotal === 0 ? (
              <span>
                Operational fees &amp; expenses ({glReconStats.totalOpsCount} items) are fully reconciled with {glReconStats.journalCount} GL journal entry(s).
              </span>
            ) : (
              <span>
                {glReconStats.unpostedTotal} unposted operational item(s) ({glReconStats.unpostedFees} fee receipt(s), {glReconStats.unpostedExpenses} expense(s)) pending GL posting.
              </span>
            )}
          </div>
        </div>
        {glReconStats.unpostedTotal > 0 && (
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={() => void handleSyncOpsToGl()}
            disabled={isSyncingOps || isLoading}
            className="min-h-[44px] md:min-h-[32px] md:h-8 px-3 rounded-lg text-xs font-semibold shrink-0 bg-amber-600 hover:bg-amber-500 text-white"
          >
            <ArrowUpDown className={cn('h-3.5 w-3.5 mr-1.5', isSyncingOps && 'animate-pulse')} />
            {isSyncingOps ? 'Syncing...' : 'Sync Operations to GL'}
          </Button>
        )}
      </div>

      {/* Top KPI Bar (Strictly derived from `statements`) */}
      {isLoading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3 print:hidden">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton
              key={i}
              className={cn('h-[96px] rounded-xl', i === 5 && 'col-span-2 sm:col-span-1')}
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-3 print:hidden">
          <Card className="min-w-0 border-slate-200/80 dark:border-slate-800">
            <CardContent className="p-3 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-medium text-muted-foreground truncate">Total Income</span>
                <TrendingUp className="h-4 w-4 text-emerald-600 shrink-0" />
              </div>
              <p
                title={formatMoney(kpis.totalIncome, currency)}
                className="text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5 text-slate-900 dark:text-white"
              >
                {formatMoney(kpis.totalIncome, currency)}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 truncate">Fees &amp; revenue</p>
            </CardContent>
          </Card>

          <Card className="min-w-0 border-slate-200/80 dark:border-slate-800">
            <CardContent className="p-3 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-medium text-muted-foreground truncate">Total Expenses</span>
                <TrendingDown className="h-4 w-4 text-rose-600 shrink-0" />
              </div>
              <p
                title={formatMoney(kpis.totalExpenses, currency)}
                className="text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5 text-slate-900 dark:text-white"
              >
                {formatMoney(kpis.totalExpenses, currency)}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 truncate">Bills &amp; payroll</p>
            </CardContent>
          </Card>

          <Card className="min-w-0 border-slate-200/80 dark:border-slate-800">
            <CardContent className="p-3 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-medium text-muted-foreground truncate">
                  {kpis.netSurplus >= 0 ? 'Net Surplus' : 'Net Deficit'}
                </span>
                <DollarSign
                  className={cn('h-4 w-4 shrink-0', kpis.netSurplus >= 0 ? 'text-emerald-600' : 'text-rose-600')}
                />
              </div>
              <p
                title={`${kpis.netSurplus < 0 ? '-' : ''}${formatMoney(Math.abs(kpis.netSurplus), currency)}`}
                className={cn(
                  'text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5',
                  kpis.netSurplus >= 0 ? 'text-emerald-600' : 'text-rose-600'
                )}
              >
                {kpis.netSurplus < 0 ? '-' : ''}
                {formatMoney(Math.abs(kpis.netSurplus), currency)}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 truncate">Net result</p>
            </CardContent>
          </Card>

          <Card className="min-w-0 border-slate-200/80 dark:border-slate-800">
            <CardContent className="p-3 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-medium text-muted-foreground truncate">Cash &amp; Bank</span>
                <Landmark className="h-4 w-4 text-sky-600 shrink-0" />
              </div>
              <p
                title={formatMoney(kpis.cashAndBank, currency)}
                className="text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5 text-slate-900 dark:text-white"
              >
                {formatMoney(kpis.cashAndBank, currency)}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 truncate">Available funds</p>
            </CardContent>
          </Card>

          <Card className="col-span-2 sm:col-span-1 min-w-0 border-slate-200/80 dark:border-slate-800">
            <CardContent className="p-3 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-medium text-muted-foreground truncate">Unpaid Fees</span>
                <Users className="h-4 w-4 text-amber-600 shrink-0" />
              </div>
              <p
                title={formatMoney(kpis.studentReceivables, currency)}
                className="text-sm sm:text-base xl:text-lg font-bold tracking-tight tabular-nums truncate mt-1.5 text-slate-900 dark:text-white"
              >
                {formatMoney(kpis.studentReceivables, currency)}
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5 truncate">Fee receivables</p>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Responsive Touch-Friendly Tab Strip with subtle mobile scroll indicator */}
      <div className="relative print:hidden">
        <nav
          aria-label="Accounting sections"
          className="flex items-center gap-1.5 overflow-x-auto pb-2 pr-6 border-b border-slate-200 dark:border-slate-800 snap-x scroll-smooth"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                title={tab.subtitle}
                aria-current={active ? 'page' : undefined}
                onClick={() => handleTabChange(tab.key)}
                className={cn(
                  'snap-start inline-flex items-center gap-2 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold whitespace-nowrap transition-colors touch-manipulation shrink-0',
                  active
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/60'
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 bottom-2 w-8 bg-gradient-to-l from-slate-50/95 dark:from-slate-950/95 to-transparent xl:hidden"
        />
      </div>

      {/* Active Tab Panel */}
      <div>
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
