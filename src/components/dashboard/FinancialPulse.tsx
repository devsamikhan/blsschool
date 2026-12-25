import { useState, useEffect, useCallback, useRef } from 'react';
import { ArrowUpRight, ArrowDownRight, Activity, Zap } from 'lucide-react';
import { Card } from '../ui/card';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { fetchAPI } from '../../lib/api';
import { computeDualWalletStats, isAdvanceFeeRecord, sanitizeMoney } from '../../lib/financeEngine';
import {
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
} from '../../lib/finance/launchConfig';
import { EVENTS, useEventListener } from '../../lib/events';
import { FeeRecord, Expense } from '../../types';
import { cn } from '../../lib/utils';

export function FinancialPulse() {
  const { activeTenant } = useAuth();
  const [data, setData] = useState({
    totalProjected: 0,
    totalRealized: 0,
    totalExpenses: 0,
    netLiquidity: 0,
    collectionRate: 0
  });
  const [isLoading, setIsLoading] = useState(true);
  const hasLoadedRef = useRef(false);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchFinancials = useCallback(async (silent = false) => {
    try {
      if (!silent && !hasLoadedRef.current) {
        setIsLoading(true);
      }
      const [rawFees, rawExpenses] = await Promise.all([
        fetchAPI<FeeRecord[]>('/feeRecords'),
        fetchAPI<Expense[]>('/expenses')
      ]);

      const launchConfig = getFinanceLaunchConfig(activeTenant);
      const fees = rawFees.filter((f) => isFeeRecordOnOrAfterLaunch(f, launchConfig));
      const expenses = rawExpenses.filter((e) => isExpenseOnOrAfterLaunch(e, launchConfig));

      const activeFees = fees.filter((f) => !f.isDeleted);
      const billableFees = activeFees.filter((f) => !isAdvanceFeeRecord(f));
      const billableWallet = computeDualWalletStats(billableFees, []);
      const fullWallet = computeDualWalletStats(activeFees, expenses);

      const totalProjected = billableFees.reduce((acc, curr) => acc + sanitizeMoney(curr.totalFee), 0);
      const totalRealized = billableWallet.totalIncome;
      const totalExpenses = fullWallet.totalExpense;
      const netLiquidity = fullWallet.netBalance;
      const collectionRate = totalProjected > 0 ? Math.min(100, (totalRealized / totalProjected) * 100) : 0;

      setData({
        totalProjected,
        totalRealized,
        totalExpenses,
        netLiquidity,
        collectionRate
      });
    } catch (error) {
      console.error('Financial Sync Error:', error);
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
    }
  }, [activeTenant]);

  useEffect(() => {
    void fetchFinancials(false);
  }, [fetchFinancials]);

  const scheduleSilentRefresh = useCallback(() => {
    if (silentRefreshTimerRef.current) {
      clearTimeout(silentRefreshTimerRef.current);
    }
    silentRefreshTimerRef.current = setTimeout(() => {
      silentRefreshTimerRef.current = null;
      void fetchFinancials(true);
    }, 150);
  }, [fetchFinancials]);

  useEffect(() => {
    return () => {
      if (silentRefreshTimerRef.current) {
        clearTimeout(silentRefreshTimerRef.current);
        silentRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEventListener(EVENTS.FEE_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.EXPENSE_CHANGE, scheduleSilentRefresh);

  if (isLoading) {
    return (
      <div className="space-y-3.5 animate-pulse min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="h-4 w-32 bg-slate-200 dark:bg-slate-800 rounded-md" />
          <div className="h-4 w-12 bg-slate-200 dark:bg-slate-800 rounded-md" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-[116px] sm:h-[124px] bg-slate-100 dark:bg-slate-800/80 rounded-2xl border border-slate-200 dark:border-slate-800" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3.5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-2 min-w-0">
          <Zap className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <span className="truncate">Financial Overview</span>
        </h2>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
          Live
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {/* Total Projected */}
        <Card className="p-4 sm:p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-2xl min-w-0">
          <div className="flex flex-col justify-between h-full min-w-0 gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Projected Fees</p>
              <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight tabular-nums break-words">
                Rs {data.totalProjected.toLocaleString()}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Activity className="h-3.5 w-3.5 shrink-0" />
              <span>Invoiced</span>
            </div>
          </div>
        </Card>

        {/* Realized Revenue */}
        <Card className="p-4 sm:p-5 bg-white dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-900/70 shadow-sm rounded-2xl min-w-0">
          <div className="flex flex-col justify-between h-full min-w-0 gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400 uppercase tracking-wider mb-1.5">Collected Fees</p>
              <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight tabular-nums break-words">
                Rs {data.totalRealized.toLocaleString()}
              </h3>
            </div>
            <div className="space-y-1.5 min-w-0">
              <div className="flex justify-between items-center text-xs font-medium gap-2">
                <span className="text-slate-500 dark:text-slate-400">Collection Rate</span>
                <span className="text-indigo-600 dark:text-indigo-400 font-semibold tabular-nums shrink-0">
                  {data.collectionRate.toFixed(0)}%
                </span>
              </div>
              <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-600 dark:bg-indigo-500 rounded-full transition-all duration-700"
                  style={{ width: `${Math.min(100, Math.max(0, data.collectionRate))}%` }}
                />
              </div>
            </div>
          </div>
        </Card>

        {/* Total Expenses */}
        <Card className="p-4 sm:p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-2xl min-w-0">
          <div className="flex flex-col justify-between h-full min-w-0 gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Total Expenses</p>
              <h3 className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 tracking-tight tabular-nums break-words">
                Rs {data.totalExpenses.toLocaleString()}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
              <ArrowDownRight className="h-3.5 w-3.5 shrink-0" />
              <span>Outflow</span>
            </div>
          </div>
        </Card>

        {/* Net Liquidity */}
        <Card className={cn(
          "p-4 sm:p-5 shadow-sm rounded-2xl border min-w-0",
          data.netLiquidity >= 0
            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/70'
            : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/70'
        )}>
          <div className="flex flex-col justify-between h-full min-w-0 gap-3">
            <div className="min-w-0">
              <p className={cn(
                "text-xs font-medium uppercase tracking-wider mb-1.5",
                data.netLiquidity >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
              )}>
                Net Balance
              </p>
              <h3 className={cn(
                "text-xl sm:text-2xl font-bold tracking-tight tabular-nums break-words",
                data.netLiquidity >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
              )}>
                Rs {data.netLiquidity.toLocaleString()}
              </h3>
            </div>
            <div className={cn(
              "flex items-center gap-1.5 text-xs",
              data.netLiquidity >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
            )}>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              <span>Available</span>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
