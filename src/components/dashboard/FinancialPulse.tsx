import { useState, useEffect, useCallback, useRef } from 'react';
import { ArrowUpRight, ArrowDownRight, Activity, Zap } from 'lucide-react';
import { Card } from '../ui/card';
import { fetchAPI } from '../../lib/api';
import { computeDualWalletStats, isAdvanceFeeRecord, sanitizeMoney } from '../../lib/financeEngine';
import { EVENTS, useEventListener } from '../../lib/events';
import { FeeRecord, Expense } from '../../types';
import { cn } from '../../lib/utils';

export function FinancialPulse() {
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
      const [fees, expenses] = await Promise.all([
        fetchAPI<FeeRecord[]>('/feeRecords'),
        fetchAPI<Expense[]>('/expenses')
      ]);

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
  }, []);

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
      <div className="space-y-4 animate-pulse min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="h-4 w-36 bg-slate-200 dark:bg-slate-800 rounded-md" />
          <div className="h-5 w-20 bg-slate-200 dark:bg-slate-800 rounded-md" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 bg-slate-100 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
         <h2 className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center gap-2">
           <Zap className="h-3.5 w-3.5 text-amber-500 fill-amber-500 shrink-0" /> Financial Overview
         </h2>
         <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800">
           Live Ledger
         </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-5">
        {/* Total Projected */}
        <Card className="p-4 sm:p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-2xl relative overflow-hidden min-w-0">
          <div className="relative z-10 min-w-0">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Projected Fees</p>
            <h3 className="text-lg min-[380px]:text-xl xl:text-2xl font-bold text-slate-900 dark:text-white tracking-tight tabular-nums break-words">Rs {data.totalProjected.toLocaleString()}</h3>
            <div className="mt-4 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
               <Activity className="h-3.5 w-3.5 shrink-0" /> Total Invoiced
            </div>
          </div>
        </Card>

        {/* Realized Revenue */}
        <Card className="p-4 sm:p-5 bg-slate-900 dark:bg-slate-800/90 text-white border border-slate-800 dark:border-slate-700 shadow-sm rounded-2xl relative overflow-hidden min-w-0">
          <div className="relative z-10 min-w-0">
            <p className="text-xs font-semibold text-indigo-300 uppercase tracking-wider mb-1">Collected Fees</p>
            <h3 className="text-lg min-[380px]:text-xl xl:text-2xl font-bold text-white tracking-tight tabular-nums break-words">Rs {data.totalRealized.toLocaleString()}</h3>
            <div className="mt-4 space-y-1.5">
               <div className="flex justify-between items-center text-xs font-medium gap-2">
                  <span className="text-indigo-200">Collection Rate</span>
                  <span className="text-white font-semibold tabular-nums shrink-0">{data.collectionRate.toFixed(0)}%</span>
               </div>
               <div className="h-1.5 bg-slate-800 dark:bg-slate-950 rounded-full overflow-hidden">
                  <div className="h-full bg-indigo-500 transition-all duration-700" style={{ width: `${Math.min(100, Math.max(0, data.collectionRate))}%` }} />
               </div>
            </div>
          </div>
        </Card>

        {/* Total Expenses */}
        <Card className="p-4 sm:p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm rounded-2xl relative overflow-hidden min-w-0">
          <div className="relative z-10 min-w-0">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">Total Expenses</p>
            <h3 className="text-lg min-[380px]:text-xl xl:text-2xl font-bold text-rose-600 dark:text-rose-400 tracking-tight tabular-nums break-words">Rs {data.totalExpenses.toLocaleString()}</h3>
            <div className="mt-4 flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
               <ArrowDownRight className="h-3.5 w-3.5 shrink-0" /> Institutional Spending
            </div>
          </div>
        </Card>

        {/* Net Liquidity */}
        <Card className={cn(
          "p-4 sm:p-5 shadow-sm rounded-2xl relative overflow-hidden border min-w-0",
          data.netLiquidity >= 0 ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-rose-600 text-white border-rose-500'
        )}>
          <div className="relative z-10 min-w-0">
            <p className="text-xs font-semibold text-white/80 uppercase tracking-wider mb-1">Net Balance</p>
            <h3 className="text-lg min-[380px]:text-xl xl:text-2xl font-bold text-white tracking-tight tabular-nums break-words">Rs {data.netLiquidity.toLocaleString()}</h3>
            <div className="mt-4 flex items-center gap-1.5 text-xs text-white/90">
               <ArrowUpRight className="h-3.5 w-3.5 shrink-0" /> Available Cashflow
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
