import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  type ErpAccountingBundle,
  fetchAccountingBundle,
  filterBundleByLaunch,
  subscribeToAccountingRealtime,
} from '@/lib/accounting/erpService';
import type { FinancialStatementsResponse } from '@/lib/accounting/erpTypes';
import { buildDefaultCoa, computeFinancialStatementsFromLedger } from '@/lib/accounting/ledgerEngine';
import { getSupabaseClient } from '@/lib/supabase/client';
import {
  getFinanceLaunchConfig,
  isDateOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import type { SaaSTenant, User } from '@/types';

const DEFAULT_TENANT_ID = 'bls-esakhel-main';

function createEmptyBundle(tenantId: string): ErpAccountingBundle {
  return {
    settings: null,
    fiscalYears: [],
    periods: [],
    accounts: buildDefaultCoa(tenantId),
    journalEntries: [],
    journalLines: [],
    feeStructures: [],
    feeInvoices: [],
    feeInvoiceItems: [],
    payments: [],
    paymentAllocations: [],
    refunds: [],
    vendors: [],
    vendorBills: [],
    vendorPayments: [],
    incomeEntries: [],
    expenseEntries: [],
    bankAccounts: [],
    bankTransactions: [],
    bankReconciliations: [],
    payrollRuns: [],
    payrollItems: [],
    assets: [],
    depreciationEntries: [],
    budgets: [],
    budgetLines: [],
    auditLogs: [],
  };
}

function createEmptyStatements(fromDate: string, toDate: string): FinancialStatementsResponse {
  return {
    ok: true,
    from_date: fromDate,
    to_date: toDate,
    accounts: [],
    trial_balance: { total_debit: 0, total_credit: 0, is_balanced: true },
    income_statement: { total_income: 0, total_expense: 0, net_surplus: 0 },
    balance_sheet: {
      total_assets: 0,
      total_liabilities: 0,
      total_equity_and_surplus: 0,
      is_balanced: true,
    },
  };
}

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultDateRange(launchStartDate: string): { fromDate: string; toDate: string } {
  const now = new Date();
  const todayYmd = formatLocalYmd(now);
  if (todayYmd < launchStartDate) {
    const [yStr, mStr] = launchStartDate.split('-');
    const y = Number(yStr) || 2027;
    const m = Number(mStr) || 1;
    const endOfMonth = new Date(y, m, 0);
    return {
      fromDate: launchStartDate,
      toDate: formatLocalYmd(endOfMonth),
    };
  }
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  return {
    fromDate: formatLocalYmd(startOfMonth),
    toDate: todayYmd,
  };
}

export interface UseAccountingErpResult {
  tenantId: string;
  activeTenant: SaaSTenant | null;
  user: User | null;
  bundle: ErpAccountingBundle;
  statements: FinancialStatementsResponse;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  silentRefresh: () => Promise<void>;
  fromDate: string;
  toDate: string;
  setDateRange: (fromDate: string, toDate: string) => void;
  launchStartDate: string;
  preLaunchCount: number;
  showPreLaunch: boolean;
  setShowPreLaunch: (show: boolean) => void;
}

function countPreLaunchEntries(bundle: ErpAccountingBundle, launchStartDate: string): number {
  let count = 0;
  for (const exp of bundle.expenseEntries ?? []) {
    if (!isDateOnOrAfterLaunch(exp.expense_date || exp.created_at, { ...getFinanceLaunchConfig(null), launchStartDate })) {
      count += 1;
    }
  }
  for (const inc of bundle.incomeEntries ?? []) {
    if (!isDateOnOrAfterLaunch(inc.income_date || inc.created_at, { ...getFinanceLaunchConfig(null), launchStartDate })) {
      count += 1;
    }
  }
  for (const bill of bundle.vendorBills ?? []) {
    if (!isDateOnOrAfterLaunch(bill.bill_date || bill.created_at, { ...getFinanceLaunchConfig(null), launchStartDate })) {
      count += 1;
    }
  }
  for (const run of bundle.payrollRuns ?? []) {
    if (!isDateOnOrAfterLaunch(run.run_date || run.created_at, { ...getFinanceLaunchConfig(null), launchStartDate })) {
      count += 1;
    }
  }
  return count;
}

/**
 * React hook for loading, refreshing, and subscribing to real-time updates
 * for the school Accounting ERP bundle and derived financial statements.
 */
export function useAccountingErp(): UseAccountingErpResult {
  const { user, activeTenantId, activeTenant } = useAuth();
  const tenantId = activeTenantId?.trim() || DEFAULT_TENANT_ID;
  const launchConfig = getFinanceLaunchConfig(activeTenant);
  const todayYmd = formatLocalYmd(new Date());

  const initialRange = getDefaultDateRange(launchConfig.launchStartDate);
  const [fromDate, setFromDate] = useState<string>(initialRange.fromDate);
  const [toDate, setToDate] = useState<string>(initialRange.toDate);
  // Before launch day (e.g. Dec 30, 2026), default to showing pre-launch entries so newly
  // saved expenses/income never vanish silently. Starting launch day (Jan 1, 2027), default
  // to clean launch-cycle books with a 1-click toggle if pre-launch history exists.
  const [showPreLaunch, setShowPreLaunch] = useState<boolean>(
    () => todayYmd < launchConfig.launchStartDate
  );
  const [preLaunchCount, setPreLaunchCount] = useState<number>(0);
  const [bundle, setBundle] = useState<ErpAccountingBundle>(() => createEmptyBundle(tenantId));
  const [statements, setStatements] = useState<FinancialStatementsResponse>(() =>
    createEmptyStatements(initialRange.fromDate, initialRange.toDate)
  );
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef<number>(0);

  const setDateRange = useCallback((nextFrom: string, nextTo: string) => {
    setFromDate(nextFrom);
    setToDate(nextTo);
  }, []);

  const runRefresh = useCallback(
    async (options?: { silent?: boolean }) => {
      const seq = ++requestSeqRef.current;
      if (!options?.silent) {
        setIsLoading(true);
      }
      setError(null);

      try {
        const nextBundle = await fetchAccountingBundle(tenantId);

        if (seq !== requestSeqRef.current) return;
        setPreLaunchCount(countPreLaunchEntries(nextBundle, launchConfig.launchStartDate));
        const activeBundle = showPreLaunch
          ? nextBundle
          : filterBundleByLaunch(tenantId, nextBundle);
        // Include pre-launch collection/entry dates (e.g. Dec 2026 payments for Jan 2027 challans
        // or pre-launch expenses when showPreLaunch is active) so KPI totals always reconcile.
        let statementFromDate = fromDate;
        if (fromDate <= launchConfig.launchStartDate || showPreLaunch) {
          for (const je of activeBundle.journalEntries) {
            const entryYmd = (je.entry_date || '').slice(0, 10);
            if (
              /^\d{4}-\d{2}-\d{2}$/.test(entryYmd) &&
              entryYmd < statementFromDate &&
              (showPreLaunch || entryYmd <= toDate)
            ) {
              statementFromDate = entryYmd;
            }
          }
        }
        const nextStatements = computeFinancialStatementsFromLedger(
          activeBundle.accounts,
          activeBundle.journalEntries,
          activeBundle.journalLines,
          statementFromDate,
          toDate
        );
        setBundle(activeBundle);
        setStatements(nextStatements);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        const message = err instanceof Error ? err.message : 'Failed to load accounting data.';
        setError(message);
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    },
    [tenantId, fromDate, toDate, launchConfig.launchStartDate, showPreLaunch]
  );

  const refresh = useCallback(() => runRefresh({ silent: false }), [runRefresh]);
  const silentRefresh = useCallback(() => runRefresh({ silent: true }), [runRefresh]);

  const silentRefreshRef = useRef<() => Promise<void>>(silentRefresh);
  silentRefreshRef.current = silentRefresh;

  useEffect(() => {
    void runRefresh({ silent: false });
  }, [runRefresh]);

  useEffect(() => {
    const unsubscribe = subscribeToAccountingRealtime(tenantId, () => {
      void silentRefreshRef.current();
    });

    const cacheKey = `bls_erp_cache_${tenantId}`;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === cacheKey) {
        void silentRefreshRef.current();
      }
    };

    const handleVisibilityFallback = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        !getSupabaseClient()
      ) {
        void silentRefreshRef.current();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorage);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityFallback);
    }

    return () => {
      unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorage);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityFallback);
      }
    };
  }, [tenantId]);

  return {
    tenantId,
    activeTenant: activeTenant ?? null,
    user,
    bundle,
    statements,
    isLoading,
    error,
    refresh,
    silentRefresh,
    fromDate,
    toDate,
    setDateRange,
    launchStartDate: launchConfig.launchStartDate,
    preLaunchCount,
    showPreLaunch,
    setShowPreLaunch,
  };
}
