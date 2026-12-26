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
  fromDate: string;
  toDate: string;
  setDateRange: (fromDate: string, toDate: string) => void;
}

/**
 * React hook for loading, refreshing, and subscribing to real-time updates
 * for the school Accounting ERP bundle and derived financial statements.
 */
export function useAccountingErp(): UseAccountingErpResult {
  const { user, activeTenantId, activeTenant } = useAuth();
  const tenantId = activeTenantId?.trim() || DEFAULT_TENANT_ID;
  const launchConfig = getFinanceLaunchConfig(activeTenant);

  const initialRange = getDefaultDateRange(launchConfig.launchStartDate);
  const [fromDate, setFromDate] = useState<string>(initialRange.fromDate);
  const [toDate, setToDate] = useState<string>(initialRange.toDate);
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
        const filteredBundle = filterBundleByLaunch(tenantId, nextBundle);
        // Include pre-launch collection dates (e.g. Dec 2026 payments for Jan 2027 challans)
        // when viewing the period starting at launchStartDate so Total Income reconciles.
        let statementFromDate = fromDate;
        if (fromDate <= launchConfig.launchStartDate) {
          for (const je of filteredBundle.journalEntries) {
            const entryYmd = (je.entry_date || '').slice(0, 10);
            if (
              /^\d{4}-\d{2}-\d{2}$/.test(entryYmd) &&
              entryYmd < statementFromDate &&
              entryYmd <= toDate
            ) {
              statementFromDate = entryYmd;
            }
          }
        }
        const nextStatements = computeFinancialStatementsFromLedger(
          filteredBundle.accounts,
          filteredBundle.journalEntries,
          filteredBundle.journalLines,
          statementFromDate,
          toDate
        );
        setBundle(filteredBundle);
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
    [tenantId, fromDate, toDate, launchConfig.launchStartDate]
  );

  const refresh = useCallback(() => runRefresh({ silent: false }), [runRefresh]);

  const silentRefreshRef = useRef<() => Promise<void>>(() => runRefresh({ silent: true }));
  silentRefreshRef.current = () => runRefresh({ silent: true });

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
    fromDate,
    toDate,
    setDateRange,
  };
}
