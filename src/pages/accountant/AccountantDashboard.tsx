import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { DailyClosing, FeeRecord, Expense, User } from '../../types';
import {
  getAllFeeRecords,
  getAllExpenses,
  getAllUsers,
  getOverdueRecords,
  getAllDailyClosings,
  saveDailyClosing,
  reopenDailyClosing,
  recordContraTransfer,
  recordActivityLog,
  syncOperationsToErpGl,
} from '../../lib/api';
import {
  fetchAccountingBundle,
  type ErpAccountingBundle,
} from '../../lib/accounting/erpService';
import { hasAccountingPermission } from '../../lib/accounting/erpTypes';
import {
  computeDualWalletStats,
  calculateDailyClosingState,
  isAdvanceFeeRecord,
  sanitizeMoney,
  todayLocalYmd,
  buildWhatsAppReminderMessage,
} from '../../lib/financeEngine';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { agentPolicyEngine } from '../../lib/agents/agentPolicyEngine';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  TrendingDown,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  CreditCard,
  Receipt,
  FileText,
  Landmark,
  Wallet,
  ArrowLeftRight,
  Lock,
  Unlock,
  Bot,
  Download,
  MessageCircle,
  History,
  Activity,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { AppModal } from '../../components/common/AppModal';
import { toast } from 'sonner';

export function AccountantDashboard() {
  const { user } = useAuth();
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [closings, setClosings] = useState<DailyClosing[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [erpBundle, setErpBundle] = useState<ErpAccountingBundle | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSyncingGl, setIsSyncingGl] = useState(false);

  // Contra Transfer Modal State
  const [isContraOpen, setIsContraOpen] = useState(false);
  const [contraDirection, setContraDirection] = useState<'cash_to_bank' | 'bank_to_cash'>('cash_to_bank');
  const [contraAmount, setContraAmount] = useState('');
  const [contraRemarks, setContraRemarks] = useState('');
  const [isSavingContra, setIsSavingContra] = useState(false);

  // Daily Closing Confirmation & History Modal State
  const [isCloseConfirmOpen, setIsCloseConfirmOpen] = useState(false);
  const [isClosingHistoryOpen, setIsClosingHistoryOpen] = useState(false);
  const [isClosingDay, setIsClosingDay] = useState(false);

  // AI Pre-Closing Audit Output
  const [auditReport, setAuditReport] = useState<string | null>(null);

  const todayStr = todayLocalYmd();

  const fetchData = useCallback(async () => {
    try {
      setIsLoading(true);
      const tenantId = user?.tenantId || 'bls-esakhel-main';
      const [f, e, c, u, bundle] = await Promise.all([
        getAllFeeRecords(),
        getAllExpenses(),
        getAllDailyClosings(),
        getAllUsers(),
        fetchAccountingBundle(tenantId).catch(() => null),
      ]);
      setFees(f);
      setExpenses(e);
      setClosings(c);
      setStudents(u.filter((usr) => usr.role === 'student'));
      setErpBundle(bundle);
    } catch {
      toast.error('Failed to sync financial ledger.');
    } finally {
      setIsLoading(false);
    }
  }, [user?.tenantId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.FEE_CHANGE, fetchData);
  useEventListener(EVENTS.EXPENSE_CHANGE, fetchData);
  useEventListener(EVENTS.DAILY_CLOSING_CHANGE, fetchData);

  const wallet = useMemo(() => computeDualWalletStats(fees, expenses), [fees, expenses]);
  const billableFees = useMemo(() => fees.filter((f) => !isAdvanceFeeRecord(f)), [fees]);
  const totalProjected = useMemo(
    () => billableFees.reduce((sum, f) => sum + sanitizeMoney(f.totalFee), 0),
    [billableFees]
  );
  const totalCollectedBillable = useMemo(
    () => computeDualWalletStats(billableFees, []).totalIncome,
    [billableFees]
  );
  const collectionRate = useMemo(
    () => (totalProjected > 0 ? Math.min(100, (totalCollectedBillable / totalProjected) * 100) : 0),
    [totalProjected, totalCollectedBillable]
  );
  const totalPending = useMemo(
    () => billableFees.reduce((sum, f) => sum + sanitizeMoney(f.balance), 0),
    [billableFees]
  );
  const overdueAlerts = useMemo(
    () =>
      getOverdueRecords(billableFees, todayStr).sort(
        (a, b) => sanitizeMoney(b.balance) - sanitizeMoney(a.balance)
      ),
    [billableFees, todayStr]
  );
  const overdueArrearsTotal = useMemo(
    () => overdueAlerts.reduce((sum, f) => sum + sanitizeMoney(f.balance), 0),
    [overdueAlerts]
  );

  const sortedClosings = useMemo(
    () =>
      [...closings].sort((a, b) => (b.dateString || '').localeCompare(a.dateString || '')),
    [closings]
  );

  const existingTodayClosing = useMemo(
    () => closings.find((c) => c.dateString === todayStr) || null,
    [closings, todayStr]
  );

  const dailyClosing = useMemo(
    () => calculateDailyClosingState(todayStr, fees, expenses, existingTodayClosing),
    [todayStr, fees, expenses, existingTodayClosing]
  );

  const todayInflow = useMemo(
    () => dailyClosing.totalIncomeCash + dailyClosing.totalIncomeBank,
    [dailyClosing.totalIncomeCash, dailyClosing.totalIncomeBank]
  );
  const todayOutflow = useMemo(
    () => dailyClosing.totalExpenseCash + dailyClosing.totalExpenseBank,
    [dailyClosing.totalExpenseCash, dailyClosing.totalExpenseBank]
  );
  const todayNetCashFlow = useMemo(() => todayInflow - todayOutflow, [todayInflow, todayOutflow]);

  const pendingApprovalStats = useMemo(() => {
    const pending = expenses.filter((e) => e.approvedBy === 'Pending Approval');
    return {
      count: pending.length,
      amount: pending.reduce((sum, e) => sum + sanitizeMoney(e.amount), 0),
    };
  }, [expenses]);

  const unpostedGlCount = useMemo(() => {
    if (!erpBundle) return 0;
    const postedKeys = new Set(
      (erpBundle.journalEntries || [])
        .map((je) => je.idempotency_key)
        .filter((k): k is string => Boolean(k))
    );
    const syncedOpExpenseIds = new Set<string>();
    for (const ee of erpBundle.expenseEntries || []) {
      const match = (ee.description || '').match(/\[op:([^\]]+)\]/);
      if (match?.[1]) syncedOpExpenseIds.add(match[1]);
    }

    let unposted = 0;
    for (const fee of fees) {
      if (fee.isDeleted) continue;
      if (fee.payments && fee.payments.length > 0) {
        for (const p of fee.payments) {
          if (p.method === 'advance' || sanitizeMoney(p.amount) <= 0) continue;
          const byPaymentId = `op-fee-${p.id}-${fee.id}`;
          const byReceiptNo = p.receiptNo ? `op-fee-${p.receiptNo}-${fee.id}` : '';
          if (!postedKeys.has(byPaymentId) && (!byReceiptNo || !postedKeys.has(byReceiptNo))) {
            unposted += 1;
          }
        }
      } else if (sanitizeMoney(fee.paid) > 0) {
        const key = `op-fee-${fee.voucherNo || fee.id}-${fee.id}`;
        if (!postedKeys.has(key)) unposted += 1;
      }
    }

    for (const exp of expenses) {
      if (exp.isDeleted || exp.approvedBy === 'Rejected' || sanitizeMoney(exp.amount) <= 0) continue;
      const key = `op-exp-${exp.receiptNo || exp.id}`;
      if (!postedKeys.has(key) && !syncedOpExpenseIds.has(exp.id)) {
        unposted += 1;
      }
    }
    return unposted;
  }, [erpBundle, fees, expenses]);

  const handleSyncToGl = async () => {
    try {
      setIsSyncingGl(true);
      const tenantId = user?.tenantId || 'bls-esakhel-main';
      const res = await syncOperationsToErpGl(tenantId, user?.name || 'Accountant');
      await fetchData();
      if (res.syncedFees + res.syncedExpenses === 0) {
        toast.info('All operational fees & expenses are already synced to the General Ledger.');
      } else {
        toast.success(
          `Synced ${res.syncedFees} fee receipt(s) and ${res.syncedExpenses} expense(s) to General Ledger.`
        );
      }
    } catch {
      toast.error('Failed to sync operational items to General Ledger.');
    } finally {
      setIsSyncingGl(false);
    }
  };

  const recentPayments = useMemo(() => {
    return fees
      .filter((f) => f.status === 'paid' || f.status === 'partial')
      .flatMap((f) =>
        (f.payments || []).map((p) => ({
          ...p,
          studentName: f.studentName,
          feeType: f.feeType,
          className: f.className,
        }))
      )
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 5);
  }, [fees]);

  const handleContraSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(contraAmount);
    if (!amt || amt <= 0) {
      toast.error('Enter a valid positive transfer amount.');
      return;
    }
    if (contraDirection === 'cash_to_bank' && amt > wallet.cashBalance) {
      toast.error(`Insufficient Cash Box balance (Available: Rs. ${wallet.cashBalance.toLocaleString()}).`);
      return;
    }
    if (contraDirection === 'bank_to_cash' && amt > wallet.bankBalance) {
      toast.error(`Insufficient Bank balance (Available: Rs. ${wallet.bankBalance.toLocaleString()}).`);
      return;
    }
    try {
      setIsSavingContra(true);
      await recordContraTransfer({
        direction: contraDirection,
        amount: amt,
        remarks: contraRemarks.trim(),
        recordedBy: user?.name || 'Accountant',
      });
      await recordActivityLog({
        action: `Recorded Contra Transfer (${contraDirection === 'cash_to_bank' ? 'Cash -> Bank' : 'Bank -> Cash'}): Rs. ${amt.toLocaleString()}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success('Contra wallet transfer recorded & synced across LAN.');
      setContraAmount('');
      setContraRemarks('');
      setIsContraOpen(false);
    } catch {
      toast.error('Failed to record contra transfer.');
    } finally {
      setIsSavingContra(false);
    }
  };

  const exportClosingSnapshotNativeSafe = async (closingRecord: DailyClosing) => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      closing: closingRecord,
      feesCount: fees.length,
      expensesCount: expenses.length,
    };
    const jsonStr = JSON.stringify(snapshot, null, 2);
    const filename = `BLS_Closing_Backup_${closingRecord.dateString}.json`;

    const isCapacitorNative = (() => {
      try {
        return typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform();
      } catch {
        return false;
      }
    })();

    if (isCapacitorNative && typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & {
        canShare?: (data?: ShareData) => boolean;
        share?: (data?: ShareData) => Promise<void>;
      };
      try {
        const file =
          typeof File !== 'undefined'
            ? new File([jsonStr], filename, { type: 'application/json' })
            : null;
        if (file && typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [file] }))) {
          await nav.share({ title: filename, text: `BLS Daily Closing ${closingRecord.dateString}`, files: [file] });
          return;
        }
        if (typeof nav.share === 'function') {
          await nav.share({ title: filename, text: jsonStr });
          return;
        }
      } catch {
        // User cancelled or native share unsupported; fall through to clipboard/download
      }
      try {
        await navigator.clipboard?.writeText(jsonStr);
        toast.info('Backup JSON copied to clipboard.');
      } catch {
        // Ignore clipboard failure
      }
    }

    if (typeof document !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  };

  const canCloseDailyClosing = Boolean(
    user &&
      user.status !== 'inactive' &&
      !user.isArchived &&
      (hasAccountingPermission(user.role, 'accounting.periods.close', user.permissions) ||
        ['admin', 'principal', 'accountant', 'superadmin'].includes(
          (user.role || '').toLowerCase()
        ))
  );

  const handleConfirmCloseDay = async () => {
    if (!user) return;
    if (!canCloseDailyClosing) {
      toast.error('Permission denied: Only Admin, Principal, or Accountant can close the daily ledger.');
      return;
    }
    try {
      setIsClosingDay(true);
      const closedRecord: DailyClosing = {
        ...dailyClosing,
        isClosed: true,
        closedBy: user.name,
        closedAt: new Date().toISOString(),
      };
      await saveDailyClosing(closedRecord);
      await recordActivityLog({
        action: `Closed Daily Business Ledger for ${todayStr} (Cash: Rs. ${closedRecord.closingCash}, Bank: Rs. ${closedRecord.closingBank})`,
        user: user.name,
        role: user.role,
        type: 'finance',
      });

      await exportClosingSnapshotNativeSafe(closedRecord);

      setIsCloseConfirmOpen(false);
      toast.success('Daily business closed & backup snapshot saved!');
    } catch {
      toast.error('Failed to close daily ledger.');
    } finally {
      setIsClosingDay(false);
    }
  };

  const canReopenDailyClosing = Boolean(
    user &&
      user.status !== 'inactive' &&
      !user.isArchived &&
      hasAccountingPermission(user.role, 'accounting.periods.close', user.permissions)
  );

  const handleReopenDay = async () => {
    if (!user || !canReopenDailyClosing) {
      toast.error('Permission denied: Only Admin, Principal, or SuperAdmin can reopen a closed day.');
      return;
    }
    try {
      await reopenDailyClosing(dailyClosing.id);
      await recordActivityLog({
        action: `Admin reopened Daily Closing for ${todayStr}`,
        user: user.name,
        role: user.role,
        type: 'security',
      });
      toast.success('Daily closing unlocked by Admin.');
    } catch {
      toast.error('Failed to reopen day.');
    }
  };

  const handleRunPreClosingAudit = () => {
    if (!user) return;
    const res = agentPolicyEngine.execute({
      agentId: 'FIN-04',
      action: 'pre_closing_audit',
      caller: user,
      params: { dateString: todayStr },
    });
    const resWallet = agentPolicyEngine.execute({
      agentId: 'FIN-03',
      action: 'verify_dual_wallet_invariants',
      caller: user,
    });
    if (res.ok && resWallet.ok) {
      setAuditReport(`${res.summary} • ${resWallet.summary}`);
      toast.success('FIN-03 & FIN-04 Audit Complete');
    } else {
      toast.error(res.summary || resWallet.summary);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-44 w-full rounded-2xl" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-32 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Skeleton className="lg:col-span-2 h-80 rounded-2xl" />
          <Skeleton className="h-80 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col gap-4">
          <div className="space-y-1 min-w-0 w-full">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                Dual-Wallet Finance &amp; Accounts
              </span>
              <span
                className={cn(
                  'px-2.5 py-0.5 text-xs font-semibold rounded-md border',
                  wallet.netBalance >= 0
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800'
                    : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-800'
                )}
              >
                {wallet.netBalance >= 0 ? 'Ledger Balanced' : 'Deficit Alert'}
              </span>
              {unpostedGlCount === 0 ? (
                <Link
                  to="/accountant/erp"
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/20 transition-colors"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>GL Synced</span>
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSyncToGl()}
                  disabled={isSyncingGl}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold rounded-md border bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-500/25 transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isSyncingGl && 'animate-spin')} />
                  <span>
                    {isSyncingGl
                      ? 'Syncing to GL...'
                      : `${unpostedGlCount} Unposted Item${unpostedGlCount === 1 ? '' : 's'} — Sync Now`}
                  </span>
                </button>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Finance &amp; Accounts Executive Center
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm">
              Welcome, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Dual Cash/Bank ledger, daily closing, and fee recovery.
            </p>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full">
            <Button
              asChild
              className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
            >
              <Link to="/accountant/fees">
                <CreditCard className="h-4 w-4 shrink-0" /> <span>Collect Fee</span>
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsContraOpen(true)}
              className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
            >
              <ArrowLeftRight className="h-4 w-4 shrink-0" /> <span>Cash &harr; Bank</span>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
            >
              <Link to="/accountant/expenses">
                <Receipt className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> <span>Expenses &amp; Payroll</span>
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
            >
              <Link to="/accountant/reports">
                <FileText className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> <span>Fiscal Reports</span>
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* 2-Card Dual Wallet Hero */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 sm:p-5 lg:p-6 rounded-2xl bg-white dark:bg-slate-900 border border-emerald-200/80 dark:border-emerald-900/60 shadow-sm flex items-center justify-between gap-3 sm:gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">
              Cash Box Balance
            </p>
            <h3 className="text-lg min-[380px]:text-2xl lg:text-[26px] xl:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1 tabular-nums whitespace-nowrap">
              Rs {wallet.cashBalance.toLocaleString()}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-words tabular-nums">
              Physical cash-in-hand &bull; Inflow Rs {wallet.totalCashIncome.toLocaleString()}
            </p>
          </div>
          <div className="h-11 w-11 sm:h-12 sm:w-12 rounded-2xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-800 flex items-center justify-center shrink-0">
            <Wallet className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>

        <div className="p-4 sm:p-5 lg:p-6 rounded-2xl bg-white dark:bg-slate-900 border border-blue-200/80 dark:border-blue-900/60 shadow-sm flex items-center justify-between gap-3 sm:gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-blue-700 dark:text-blue-400 uppercase tracking-wider">
              Bank Account Balance
            </p>
            <h3 className="text-lg min-[380px]:text-2xl lg:text-[26px] xl:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1 tabular-nums whitespace-nowrap">
              Rs {wallet.bankBalance.toLocaleString()}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 break-words tabular-nums">
              Bank / online deposits &bull; Inflow Rs {wallet.totalBankIncome.toLocaleString()}
            </p>
          </div>
          <div className="h-11 w-11 sm:h-12 sm:w-12 rounded-2xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-800 flex items-center justify-center shrink-0">
            <Landmark className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>
      </div>

      {/* Operational Pulse & GL Visibility Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              Today&apos;s Net Cash Flow (In &minus; Out)
            </p>
            <p
              className={cn(
                'text-base sm:text-lg font-extrabold mt-0.5 tabular-nums whitespace-nowrap',
                todayNetCashFlow >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
              )}
            >
              {todayNetCashFlow >= 0 ? '+' : '-'}Rs. {Math.abs(todayNetCashFlow).toLocaleString()}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              In: Rs. {todayInflow.toLocaleString()} &bull; Out: Rs. {todayOutflow.toLocaleString()}
            </p>
          </div>
          <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Activity className="h-4 w-4" />
          </div>
        </div>

        <Link
          to="/accountant/expenses?filter=pending"
          className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-amber-300 dark:hover:border-amber-700 shadow-sm flex items-center justify-between gap-3 transition-colors"
        >
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              Pending Approval Expenses
            </p>
            <p
              className={cn(
                'text-base sm:text-lg font-extrabold mt-0.5 tabular-nums whitespace-nowrap',
                pendingApprovalStats.count > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-900 dark:text-white'
              )}
            >
              {pendingApprovalStats.count} Voucher{pendingApprovalStats.count === 1 ? '' : 's'} &bull; Rs. {pendingApprovalStats.amount.toLocaleString()}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
              <span>{pendingApprovalStats.count > 0 ? 'Review > threshold vouchers' : 'All expense vouchers approved'}</span>
              <ArrowRight className="h-3 w-3 shrink-0" />
            </p>
          </div>
          <div
            className={cn(
              'h-9 w-9 rounded-xl flex items-center justify-center shrink-0',
              pendingApprovalStats.count > 0
                ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
            )}
          >
            <Clock className="h-4 w-4" />
          </div>
        </Link>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              Operational &harr; GL Sync
            </p>
            <p
              className={cn(
                'text-base sm:text-lg font-extrabold mt-0.5 tabular-nums truncate',
                unpostedGlCount === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
              )}
            >
              {unpostedGlCount === 0 ? 'Synced' : `${unpostedGlCount} Unposted Item${unpostedGlCount === 1 ? '' : 's'}`}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              <Link to="/accountant/erp" className="hover:underline text-indigo-600 dark:text-indigo-400 font-medium">
                Open ERP Hub &rarr;
              </Link>
            </p>
          </div>
          {unpostedGlCount > 0 ? (
            <Button
              type="button"
              size="sm"
              onClick={() => void handleSyncToGl()}
              disabled={isSyncingGl}
              className="min-h-[44px] md:min-h-[34px] px-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shrink-0"
            >
              <RefreshCw className={cn('h-3.5 w-3.5 mr-1', isSyncingGl && 'animate-spin')} />
              {isSyncingGl ? 'Syncing' : 'Sync Now'}
            </Button>
          ) : (
            <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-4 w-4" />
            </div>
          )}
        </div>
      </div>

      {/* Unified CEO Financial KPI Row (Deduplicated) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Projected Fees</p>
            <h3 className="text-lg min-[380px]:text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums whitespace-nowrap">
              Rs {totalProjected.toLocaleString()}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              Net Liquidity: Rs {wallet.netBalance.toLocaleString()}
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center shrink-0">
            <Activity className="h-5 w-5" />
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 dark:bg-slate-800/90 text-white border border-slate-800 dark:border-slate-700 shadow-sm space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-indigo-300 uppercase tracking-wider">Collected Fees</p>
              <h3 className="text-lg min-[380px]:text-xl font-bold text-white mt-1 tabular-nums whitespace-nowrap">
                Rs {totalCollectedBillable.toLocaleString()}
              </h3>
            </div>
            <div className="h-10 w-10 rounded-xl bg-indigo-500/20 text-indigo-300 flex items-center justify-center shrink-0">
              <CreditCard className="h-5 w-5" />
            </div>
          </div>
          <div className="space-y-1">
            <div className="flex justify-between items-center text-[11px] font-medium">
              <span className="text-indigo-200">Collection Rate</span>
              <span className="text-white font-bold tabular-nums">{collectionRate.toFixed(0)}%</span>
            </div>
            <div className="h-1.5 bg-slate-800 dark:bg-slate-950 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-400 transition-all duration-700" style={{ width: `${Math.min(100, Math.max(0, collectionRate))}%` }} />
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Gross Expenses</p>
            <h3 className="text-lg min-[380px]:text-xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums whitespace-nowrap">
              Rs {wallet.totalExpense.toLocaleString()}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Payroll &amp; institutional bills</p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <TrendingDown className="h-5 w-5" />
          </div>
        </div>

        <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-amber-200/80 dark:border-amber-900/60 shadow-sm flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 uppercase tracking-wider">True Overdue Arrears</p>
            <h3 className="text-lg min-[380px]:text-xl font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums whitespace-nowrap">
              Rs {overdueArrearsTotal.toLocaleString()}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {overdueAlerts.length} past-due &bull; All pending Rs {totalPending.toLocaleString()}
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <AlertCircle className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Daily Business Closing Card (Ported from BLS Cash Record) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Daily Business Closing ({todayStr})
              </h2>
              <span
                className={cn(
                  'px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border max-w-full truncate',
                  dailyClosing.isClosed
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                    : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                )}
              >
                {dailyClosing.isClosed ? `Closed by ${dailyClosing.closedBy}` : 'Active Business Hours'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Opening + Day Inflows &minus; Day Outflows = Verified Closing Balance
            </p>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2 w-full xl:w-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsClosingHistoryOpen(true)}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal text-center leading-snug min-w-0"
            >
              <History className="h-4 w-4 text-slate-500 shrink-0" /> <span>Closing Logs ({closings.length})</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleRunPreClosingAudit}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal text-center leading-snug min-w-0"
            >
              <Bot className="h-4 w-4 text-indigo-500 shrink-0" /> <span>FIN-04 Audit Check</span>
            </Button>
            {!dailyClosing.isClosed ? (
              <Button
                type="button"
                onClick={() => setIsCloseConfirmOpen(true)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-snug min-w-0"
              >
                <Lock className="h-4 w-4 shrink-0" /> <span>Sign &amp; Close Day + Backup</span>
              </Button>
            ) : canReopenDailyClosing ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleReopenDay}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-snug min-w-0"
              >
                <Unlock className="h-4 w-4 shrink-0" /> <span>Admin Reopen Day</span>
              </Button>
            ) : null}
          </div>
        </div>

        {auditReport && (
          <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 font-medium">
            {auditReport}
          </div>
        )}

        {/* Pre-Closing Readiness Checklist */}
        <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/80 space-y-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Pre-Closing Readiness Checklist
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700/70">
              <div className="flex items-center gap-2 min-w-0">
                {pendingApprovalStats.count === 0 ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                  {pendingApprovalStats.count === 0
                    ? 'No pending expense approvals'
                    : `${pendingApprovalStats.count} pending approval(s) (Rs. ${pendingApprovalStats.amount.toLocaleString()})`}
                </span>
              </div>
              {pendingApprovalStats.count > 0 && (
                <Link
                  to="/accountant/expenses?filter=pending"
                  className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:underline shrink-0"
                >
                  Review
                </Link>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700/70">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate font-medium text-slate-700 dark:text-slate-200 tabular-nums">
                  Logged: +Rs. {todayInflow.toLocaleString()} / -Rs. {todayOutflow.toLocaleString()}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-700/70">
              <div className="flex items-center gap-2 min-w-0">
                {unpostedGlCount === 0 ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                  {unpostedGlCount === 0
                    ? 'GL Sync: All items posted'
                    : `GL Sync: ${unpostedGlCount} unposted item(s)`}
                </span>
              </div>
              {unpostedGlCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSyncToGl()}
                  disabled={isSyncingGl}
                  className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:underline shrink-0"
                >
                  {isSyncingGl ? 'Syncing...' : 'Sync Now'}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 space-y-1.5">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold block">
              Opening Balance
            </span>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Cash:</span>
              <span className="font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">Rs {dailyClosing.openingCash.toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Bank:</span>
              <span className="font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">Rs {dailyClosing.openingBank.toLocaleString()}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/40 space-y-1.5">
            <span className="text-[11px] uppercase tracking-wider text-emerald-700 dark:text-emerald-400 font-semibold block">
              Today Inflow
            </span>
            <div className="flex items-center justify-between gap-2">
              <span className="text-emerald-700/80 dark:text-emerald-400">Cash:</span>
              <span className="font-bold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">+Rs {dailyClosing.totalIncomeCash.toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-emerald-700/80 dark:text-emerald-400">Bank:</span>
              <span className="font-bold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">+Rs {dailyClosing.totalIncomeBank.toLocaleString()}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200/70 dark:border-rose-900/40 space-y-1.5">
            <span className="text-[11px] uppercase tracking-wider text-rose-700 dark:text-rose-400 font-semibold block">
              Today Outflow
            </span>
            <div className="flex items-center justify-between gap-2">
              <span className="text-rose-700/80 dark:text-rose-400">Cash:</span>
              <span className="font-bold text-rose-700 dark:text-rose-300 tabular-nums whitespace-nowrap">-Rs {dailyClosing.totalExpenseCash.toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-rose-700/80 dark:text-rose-400">Bank:</span>
              <span className="font-bold text-rose-700 dark:text-rose-300 tabular-nums whitespace-nowrap">-Rs {dailyClosing.totalExpenseBank.toLocaleString()}</span>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 space-y-1.5">
            <span className="text-[11px] uppercase tracking-wider text-indigo-700 dark:text-indigo-300 font-semibold block">
              Closing Balance
            </span>
            <div className="flex items-center justify-between gap-2">
              <span className="text-indigo-700/80 dark:text-indigo-300">Cash:</span>
              <span className="font-extrabold text-indigo-950 dark:text-white tabular-nums whitespace-nowrap">Rs {dailyClosing.closingCash.toLocaleString()}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-indigo-700/80 dark:text-indigo-300">Bank:</span>
              <span className="font-extrabold text-indigo-950 dark:text-white tabular-nums whitespace-nowrap">Rs {dailyClosing.closingBank.toLocaleString()}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Transactions Feed & Overdue Arrears Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Recent Payment Receipts</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Real-time student fee collection vouchers</p>
            </div>
            <Button asChild variant="ghost" className="min-h-[44px] px-3 text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
              <Link to="/accountant/fees">View All Fees</Link>
            </Button>
          </div>

          <div className="space-y-2.5">
            {recentPayments.length === 0 ? (
              <div className="py-12 flex flex-col items-center justify-center text-center gap-2 text-slate-500 dark:text-slate-400">
                <Receipt className="h-8 w-8 text-slate-300 dark:text-slate-600" />
                <p className="text-xs font-medium">No recent transactions recorded yet.</p>
              </div>
            ) : (
              recentPayments.map((p, idx) => (
                <div
                  key={idx}
                  className="flex flex-wrap min-[380px]:flex-nowrap items-center justify-between gap-2.5 sm:gap-3 p-3 sm:p-3.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 hover:border-emerald-200 dark:hover:border-emerald-900/40 transition-all"
                >
                  <div className="flex items-center gap-3 sm:gap-3.5 min-w-0 flex-1">
                    <div className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
                      Rs
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">{p.studentName}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {p.feeType || 'Tuition'} Fee &bull; {p.className}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0 ml-auto">
                    <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      +Rs {Number(p.amount || 0).toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-mono mt-0.5">
                      {p.method || 'Cash'} &bull; {new Date(p.date).toLocaleDateString()}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Overdue Arrears</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Pending fee balance collection notices</p>
              </div>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800 shrink-0">
                {overdueAlerts.length} Alerts
              </span>
            </div>

            <div className="space-y-2 max-h-80 overflow-y-auto custom-scrollbar pr-1 mt-4">
              {overdueAlerts.length === 0 ? (
                <div className="py-12 text-center text-xs text-emerald-600 dark:text-emerald-400 font-semibold flex flex-col items-center justify-center gap-2">
                  <CheckCircle2 className="h-7 w-7" />
                  <span>All past-due fee accounts settled!</span>
                </div>
              ) : (
                overdueAlerts.slice(0, 6).map((record) => {
                  const stu = students.find((s) => s.id === record.studentId);
                  const phone = stu?.whatsappPhone || stu?.phone || '';
                  return (
                    <div
                      key={record.id}
                      className="p-3 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{record.studentName}</p>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {record.className} &bull; Due {record.dueDate}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                            Rs {record.balance.toLocaleString()}
                          </p>
                          <span className="text-[9px] font-semibold uppercase text-rose-500 dark:text-rose-400">Overdue</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                        <Button
                          asChild
                          size="sm"
                          className="flex-1 min-h-[44px] md:min-h-[32px] h-auto py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center justify-center gap-1"
                        >
                          <Link to={`/accountant/fees?collect=${encodeURIComponent(record.id)}`}>
                            <CreditCard className="h-3.5 w-3.5 shrink-0" /> Collect
                          </Link>
                        </Button>
                        {phone && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            title={getWhatsAppActionLabel('Send fee reminder via')}
                            onClick={() =>
                              void openWhatsApp({
                                phone,
                                message: buildWhatsAppReminderMessage(
                                  record.studentName,
                                  stu?.fatherName,
                                  record.balance,
                                  `${record.month} ${record.year}`
                                ),
                                recipientName: record.studentName,
                                requirePhone: true,
                              })
                            }
                            className="flex-1 min-h-[44px] md:min-h-[32px] h-auto py-1.5 px-2.5 rounded-lg border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold flex items-center justify-center gap-1"
                          >
                            <MessageCircle className="h-3.5 w-3.5 shrink-0" /> Remind
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
            <Button
              asChild
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5"
            >
              <Link to="/accountant/fees">
                Manage Fee Ledger <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* Daily Closing Confirmation Modal */}
      <AppModal
        isOpen={isCloseConfirmOpen}
        onClose={() => setIsCloseConfirmOpen(false)}
        title="Sign & Close Daily Ledger"
        subtitle={`Confirm verified wallet balances for ${todayStr}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400 font-medium">Closing Cash Box:</span>
              <span className="font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                Rs {dailyClosing.closingCash.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400 font-medium">Closing Bank Account:</span>
              <span className="font-extrabold text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">
                Rs {dailyClosing.closingBank.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-700">
              <span className="text-slate-700 dark:text-slate-200 font-bold">Total Verified Balance:</span>
              <span className="font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                Rs {(dailyClosing.closingCash + dailyClosing.closingBank).toLocaleString()}
              </span>
            </div>
          </div>

          {/* Pre-Closing Readiness Checklist */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Pre-Closing Readiness Checklist
            </p>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                {pendingApprovalStats.count === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                Pending Expense Approvals
              </span>
              <span
                className={cn(
                  'font-semibold tabular-nums',
                  pendingApprovalStats.count === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                )}
              >
                {pendingApprovalStats.count === 0
                  ? 'Clear (0)'
                  : `${pendingApprovalStats.count} (Rs. ${pendingApprovalStats.amount.toLocaleString()})`}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Today Net Flow (In &minus; Out)
              </span>
              <span className="font-semibold tabular-nums text-slate-900 dark:text-white">
                {todayNetCashFlow >= 0 ? '+' : '-'}Rs. {Math.abs(todayNetCashFlow).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                {unpostedGlCount === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                ERP GL Sync Status
              </span>
              {unpostedGlCount === 0 ? (
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">Synced</span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSyncToGl()}
                  disabled={isSyncingGl}
                  className="font-semibold text-amber-600 dark:text-amber-400 underline"
                >
                  {isSyncingGl ? 'Syncing...' : `${unpostedGlCount} Unposted — Sync Now`}
                </button>
              )}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <span>
              Closing signs off today&apos;s ledger under <strong>{user?.name}</strong> and downloads a JSON backup snapshot. Only an Admin can reopen a closed day.
            </span>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsCloseConfirmOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isClosingDay}
              onClick={handleConfirmCloseDay}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Download className="h-4 w-4" />
              {isClosingDay ? 'Closing...' : 'Confirm & Backup'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Saved Daily Closing Logs Modal */}
      <AppModal
        isOpen={isClosingHistoryOpen}
        onClose={() => setIsClosingHistoryOpen(false)}
        title="Saved Daily Closing Logs"
        subtitle="Verified daily cash & bank closing records with JSON backup export"
        maxWidth="lg"
      >
        <div className="space-y-3">
          {sortedClosings.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No daily closing snapshots have been saved yet.
            </div>
          ) : (
            <div className="max-h-[55dvh] overflow-y-auto space-y-2.5 pr-1">
              {sortedClosings.map((closing) => {
                const liveState = calculateDailyClosingState(
                  closing.dateString,
                  fees,
                  expenses,
                  closing
                );
                return (
                  <div
                    key={closing.id}
                    className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {closing.dateString}
                        </span>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                            closing.isClosed
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          )}
                        >
                          {closing.isClosed ? 'Closed' : 'Reopened'}
                        </span>
                        {liveState.tamperDetected && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border bg-rose-50 text-rose-700 border-rose-200">
                            Ledger Modified Post-Close
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void exportClosingSnapshotNativeSafe(closing)}
                        className="min-h-[44px] md:min-h-[32px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0" /> Backup JSON
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 tabular-nums">
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Closing Cash:</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                          Rs {Number(closing.closingCash || 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Closing Bank:</span>
                        <span className="font-bold text-blue-700 dark:text-blue-300 whitespace-nowrap">
                          Rs {Number(closing.closingBank || 0).toLocaleString()}
                        </span>
                      </div>
                    </div>
                    {closing.closedBy && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Signed by <strong className="text-slate-700 dark:text-slate-200">{closing.closedBy}</strong>
                        {closing.closedAt ? ` • ${new Date(closing.closedAt).toLocaleString()}` : ''}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </AppModal>

      {/* Contra Transfer Modal (Cash <-> Bank) */}
      <AppModal
        isOpen={isContraOpen}
        onClose={() => setIsContraOpen(false)}
        title="Dual-Wallet Contra Transfer"
        subtitle="Move funds between Physical Cash Box and Bank Account"
        maxWidth="sm"
      >
        <form onSubmit={handleContraSubmit} className="space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">
              Cash: <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">Rs {wallet.cashBalance.toLocaleString()}</strong>
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              Bank: <strong className="text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">Rs {wallet.bankBalance.toLocaleString()}</strong>
            </span>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Transfer Direction
            </label>
            <div className="grid grid-cols-1 min-[340px]:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setContraDirection('cash_to_bank')}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all whitespace-normal leading-tight text-center',
                  contraDirection === 'cash_to_bank'
                    ? 'bg-blue-50 border-blue-400 text-blue-700 dark:bg-blue-950/50 dark:border-blue-600 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                Cash Box &rarr; Bank
              </button>
              <button
                type="button"
                onClick={() => setContraDirection('bank_to_cash')}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all whitespace-normal leading-tight text-center',
                  contraDirection === 'bank_to_cash'
                    ? 'bg-emerald-50 border-emerald-400 text-emerald-700 dark:bg-emerald-950/50 dark:border-emerald-600 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                Bank &rarr; Cash Box
              </button>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Amount (PKR)
            </label>
            <input
              type="number"
              required
              min={1}
              value={contraAmount}
              onChange={(e) => setContraAmount(e.target.value)}
              placeholder="e.g. 25000"
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400"
            />
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Deposit Slip / Cheque Reference
            </label>
            <input
              type="text"
              value={contraRemarks}
              onChange={(e) => setContraRemarks(e.target.value)}
              placeholder="e.g. HBL Deposit Slip #4421"
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
            />
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsContraOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSavingContra} className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold">
              {isSavingContra ? 'Recording...' : 'Confirm Transfer'}
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
