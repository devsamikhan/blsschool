import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { Link } from 'react-router-dom';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import {
  TrendingDown,
  TrendingUp,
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
  Calendar,
} from 'lucide-react';
import { toast } from 'sonner';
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
  subscribeToAccountingRealtime,
  type ErpAccountingBundle,
} from '../../lib/accounting/erpService';
import { hasAccountingPermission } from '../../lib/accounting/erpTypes';
import {
  computeDualWalletStats,
  calculateDailyClosingState,
  formatRs,
  isAdvanceFeeRecord,
  parseSignedPaymentAmount,
  resolveReceivedAmount,
  roundMoney,
  sanitizeMoney,
  todayLocalYmd,
  buildWhatsAppReminderMessage,
} from '../../lib/financeEngine';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import {
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import { agentPolicyEngine } from '../../lib/agents/agentPolicyEngine';
import { applyDeltaToList, useCollectionSync, useResourceDelta } from '../../lib/events';
import { assertTenantIsolation, normalizeTenantId } from '../../lib/saas/tenantManager';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { AppModal } from '../../components/common/AppModal';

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

function toLocalYmd(raw?: string): string {
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatCompactAxis(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${Math.round(val / 1_000)}k`;
  return String(val);
}

export function AccountantDashboard() {
  const { user, activeTenant } = useAuth();
  const [rawFees, setRawFees] = useState<FeeRecord[]>([]);
  const [rawExpenses, setRawExpenses] = useState<Expense[]>([]);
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
  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );
  const hasLoadedRef = useRef(false);
  const erpRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const todayPretty = useMemo(() => {
    try {
      return new Date().toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      return todayStr;
    }
  }, [todayStr]);

  const fetchData = useCallback(async (silent = false) => {
    try {
      if (!silent && !hasLoadedRef.current) {
        setIsLoading(true);
      }
      const [f, e, c, u, bundle] = await Promise.all([
        getAllFeeRecords(),
        getAllExpenses(),
        getAllDailyClosings(),
        getAllUsers(),
        fetchAccountingBundle(targetTenantId).catch(() => null),
      ]);
      setRawFees(f);
      setRawExpenses(e);
      setClosings(c);
      setStudents(u.filter((usr) => usr.role === 'student'));
      setErpBundle(bundle);
    } catch {
      toast.error('Failed to sync financial ledger.');
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
    }
  }, [targetTenantId]);

  const scheduleErpBundleRefresh = useCallback(() => {
    if (erpRefreshTimerRef.current) {
      clearTimeout(erpRefreshTimerRef.current);
    }
    erpRefreshTimerRef.current = setTimeout(() => {
      erpRefreshTimerRef.current = null;
      void fetchAccountingBundle(targetTenantId)
        .then((bundle) => setErpBundle(bundle))
        .catch(() => {});
    }, 350);
  }, [targetTenantId]);

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  useEffect(() => {
    return () => {
      if (erpRefreshTimerRef.current) {
        clearTimeout(erpRefreshTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return subscribeToAccountingRealtime(targetTenantId, scheduleErpBundleRefresh);
  }, [targetTenantId, scheduleErpBundleRefresh]);

  // Surgical row-level real-time patching (zero full-page reloads or skeleton flashes)
  useResourceDelta<FeeRecord>('feeRecords', (delta) => {
    const incomingTenant = delta.tenantId || delta.item?.tenantId;
    if (incomingTenant && !assertTenantIsolation(incomingTenant, targetTenantId)) return;
    setRawFees((prev) => {
      if (delta.mutationType !== 'DELETE' && delta.item?.isDeleted) {
        return applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' });
      }
      return applyDeltaToList(prev, delta);
    });
    scheduleErpBundleRefresh();
  });

  useResourceDelta<Expense>('expenses', (delta) => {
    const incomingTenant = delta.tenantId || delta.item?.tenantId;
    if (incomingTenant && !assertTenantIsolation(incomingTenant, targetTenantId)) return;
    setRawExpenses((prev) => {
      if (delta.mutationType !== 'DELETE' && delta.item?.isDeleted) {
        return applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' });
      }
      return applyDeltaToList(prev, delta);
    });
    scheduleErpBundleRefresh();
  });

  useResourceDelta<DailyClosing>('dailyClosings', (delta) => {
    const incomingTenant = delta.tenantId || delta.item?.tenantId;
    if (incomingTenant && !assertTenantIsolation(incomingTenant, targetTenantId)) return;
    setClosings((prev) => applyDeltaToList(prev, delta));
  });

  useResourceDelta<User>('users', (delta) => {
    const incomingTenant = delta.tenantId || delta.item?.tenantId;
    if (incomingTenant && !assertTenantIsolation(incomingTenant, targetTenantId)) return;
    if (delta.mutationType !== 'DELETE' && delta.item && delta.item.role !== 'student') {
      setStudents((prev) => applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' }));
      return;
    }
    setStudents((prev) => applyDeltaToList(prev, delta));
  });

  const handleCollectionSyncRefresh = useCallback(
    (payload?: { tenantId?: string }) => {
      if (payload?.tenantId && !assertTenantIsolation(payload.tenantId, targetTenantId)) return;
      void fetchData(true);
    },
    [fetchData, targetTenantId]
  );

  useCollectionSync('feeRecords', handleCollectionSyncRefresh);
  useCollectionSync('expenses', handleCollectionSyncRefresh);
  useCollectionSync('dailyClosings', handleCollectionSyncRefresh);
  useCollectionSync('users', handleCollectionSyncRefresh);

  useEffect(() => {
    const handleTenantReset = () => {
      void fetchData(true);
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
  }, [fetchData]);

  const launchConfig = useMemo(() => getFinanceLaunchConfig(activeTenant), [activeTenant]);
  const launchBadgeLabel = useMemo(() => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `From ${months[launchConfig.startMonth - 1] || 'Jan'} ${launchConfig.startYear}`;
  }, [launchConfig.startMonth, launchConfig.startYear]);

  const fees = useMemo(
    () => rawFees.filter((f) => isFeeRecordOnOrAfterLaunch(f, launchConfig)),
    [rawFees, launchConfig]
  );
  const expenses = useMemo(
    () => rawExpenses.filter((e) => isExpenseOnOrAfterLaunch(e, launchConfig)),
    [rawExpenses, launchConfig]
  );

  const wallet = useMemo(() => computeDualWalletStats(fees, expenses), [fees, expenses]);
  const totalLiquidity = wallet.cashBalance + wallet.bankBalance;
  const cashPositive = Math.max(0, wallet.cashBalance);
  const bankPositive = Math.max(0, wallet.bankBalance);
  const positiveSum = cashPositive + bankPositive;
  const cashSharePct = positiveSum > 0 ? Math.round((cashPositive / positiveSum) * 100) : 50;
  const bankSharePct = positiveSum > 0 ? 100 - cashSharePct : 50;

  const billableFees = useMemo(() => fees.filter((f) => !f.isDeleted && !isAdvanceFeeRecord(f)), [fees]);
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
  const resolveFeeBalance = useCallback((f: FeeRecord): number => {
    const totalFee = roundMoney(sanitizeMoney(f.totalFee));
    const appliedPaid = roundMoney(Math.min(totalFee, resolveReceivedAmount(f)));
    return Math.max(0, roundMoney(totalFee - appliedPaid));
  }, []);
  const totalPending = useMemo(
    () => roundMoney(billableFees.reduce((sum, f) => sum + resolveFeeBalance(f), 0)),
    [billableFees, resolveFeeBalance]
  );
  const overdueAlerts = useMemo(
    () =>
      getOverdueRecords(billableFees, todayStr).sort(
        (a, b) => resolveFeeBalance(b) - resolveFeeBalance(a)
      ),
    [billableFees, todayStr, resolveFeeBalance]
  );
  const overdueArrearsTotal = useMemo(
    () => roundMoney(overdueAlerts.reduce((sum, f) => sum + resolveFeeBalance(f), 0)),
    [overdueAlerts, resolveFeeBalance]
  );

  // 7-Day Inflow vs Outflow Trend Data (Recharts)
  const cashflowTrend = useMemo(() => {
    const days: Array<{ key: string; label: string; inflow: number; outflow: number }> = [];
    const dayMap = new Map<string, { inflow: number; outflow: number }>();
    const now = new Date();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const key = `${y}-${m}-${day}`;
      const label = d.toLocaleDateString('en-US', { weekday: 'short' });
      days.push({ key, label, inflow: 0, outflow: 0 });
      dayMap.set(key, { inflow: 0, outflow: 0 });
    }

    for (const f of fees) {
      if (f.isDeleted) continue;
      for (const p of f.payments || []) {
        if (p.method === 'advance') continue;
        const k = toLocalYmd(p.date);
        const bucket = dayMap.get(k);
        if (bucket) {
          bucket.inflow = roundMoney(bucket.inflow + parseSignedPaymentAmount(p.amount));
        }
      }
    }
    for (const exp of expenses) {
      if (exp.isDeleted || exp.approvedBy === 'Rejected' || exp.isContra) continue;
      const k = toLocalYmd(exp.date || exp.createdAt);
      const bucket = dayMap.get(k);
      if (bucket) {
        bucket.outflow = roundMoney(bucket.outflow + sanitizeMoney(exp.amount));
      }
    }

    let totalIn = 0;
    let totalOut = 0;
    const rows = days.map((d) => {
      const b = dayMap.get(d.key)!;
      totalIn = roundMoney(totalIn + b.inflow);
      totalOut = roundMoney(totalOut + b.outflow);
      return { day: d.label, fullDate: d.key, inflow: b.inflow, outflow: b.outflow };
    });
    return { rows, totalIn, totalOut, net: roundMoney(totalIn - totalOut) };
  }, [fees, expenses]);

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
    const pending = expenses.filter((e) => {
      if (e.isDeleted) return false;
      const status = String(e.approvedBy || '').trim().toLowerCase();
      return status === 'pending approval' || status === 'pending';
    });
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
    const restoreKeys = Array.from(postedKeys).filter((k) => k.startsWith('op-fee-restore-'));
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
          if (!isFeePaymentPostedToGl(fee, p, postedKeys, restoreKeys)) {
            unposted += 1;
          }
        }
      } else if (resolveReceivedAmount(fee) > 0) {
        if (!isLegacyFeePostedToGl(fee, postedKeys, restoreKeys)) {
          unposted += 1;
        }
      }
    }

    for (const exp of expenses) {
      if (
        exp.isDeleted ||
        String(exp.approvedBy || '').trim().toLowerCase() === 'rejected' ||
        sanitizeMoney(exp.amount) <= 0
      ) continue;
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
      const res = await syncOperationsToErpGl(targetTenantId, user?.name || 'Accountant');
      await fetchData(true);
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
      .filter((f) => !f.isDeleted && (f.status === 'paid' || f.status === 'partial'))
      .flatMap((f) =>
        (f.payments || [])
          .filter((p) => p.method !== 'advance' && sanitizeMoney(p.amount) > 0)
          .map((p) => ({
            ...p,
            studentId: f.studentId,
            studentName: f.studentName,
            feeType: f.feeType,
            className: f.className,
          }))
      )
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 6);
  }, [fees]);

  const handleContraSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(contraAmount);
    if (!amt || amt <= 0) {
      toast.error('Enter a valid positive transfer amount.');
      return;
    }
    if (contraDirection === 'cash_to_bank' && amt > wallet.cashBalance) {
      toast.error(`Insufficient Cash Box balance (Available: ${formatRs(wallet.cashBalance)}).`);
      return;
    }
    if (contraDirection === 'bank_to_cash' && amt > wallet.bankBalance) {
      toast.error(`Insufficient Bank balance (Available: ${formatRs(wallet.bankBalance)}).`);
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
        action: `Recorded Contra Transfer (${contraDirection === 'cash_to_bank' ? 'Cash → Bank' : 'Bank → Cash'}): ${formatRs(amt)}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success('Contra wallet transfer recorded & synced.');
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
        action: `Closed Daily Business Ledger for ${todayStr} (Cash: ${formatRs(closedRecord.closingCash)}, Bank: ${formatRs(closedRecord.closingBank)})`,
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
      toast.success('Pre-Closing Audit Complete');
    } else {
      toast.error(res.summary || resWallet.summary);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4 sm:space-y-5 animate-pulse pb-16">
        <Skeleton className="h-20 w-full rounded-2xl" />
        <Skeleton className="h-40 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 sm:h-28 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 sm:gap-5">
          <Skeleton className="xl:col-span-2 h-72 rounded-2xl" />
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      </div>
    );
  }

  const controlsClear = unpostedGlCount === 0 && pendingApprovalStats.count === 0;

  return (
    <div className="space-y-4 sm:space-y-5 pb-16">
      {/* Tier 1: Compact Executive Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
              Finance Overview
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                <Calendar className="h-3.5 w-3.5 shrink-0" />
                {todayPretty}
              </span>
              <span
                className={cn(
                  'px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold rounded-full border whitespace-nowrap',
                  wallet.netBalance >= 0
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800'
                    : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-800'
                )}
              >
                {wallet.netBalance >= 0 ? 'Balanced' : 'Deficit'}
              </span>
              <span
                className={cn(
                  'px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold rounded-full border whitespace-nowrap',
                  dailyClosing.isClosed
                    ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
                    : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                )}
              >
                {dailyClosing.isClosed ? 'Day Closed' : 'Day Open'}
              </span>
              <span className="px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold rounded-full border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                {launchBadgeLabel}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-nowrap items-center gap-2 w-full lg:w-auto min-w-0">
            <Button
              asChild
              className="min-h-[44px] lg:min-h-[40px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm whitespace-nowrap"
            >
              <Link to="/accountant/fees">
                <CreditCard className="h-4 w-4 shrink-0" /> Collect Fee
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsContraOpen(true)}
              className="min-h-[44px] lg:min-h-[40px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 whitespace-nowrap"
            >
              <ArrowLeftRight className="h-4 w-4 shrink-0" /> Transfer
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] lg:min-h-[40px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 whitespace-nowrap"
            >
              <Link to="/accountant/expenses">
                <Receipt className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> Expenses
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] lg:min-h-[40px] h-auto py-2 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 whitespace-nowrap"
            >
              <Link to="/accountant/reports">
                <FileText className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> Reports
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {/* Tier 2: Total Liquidity & Dual-Wallet Hero */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 text-white border border-slate-800 p-4 sm:p-6 shadow-md">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-center">
          <div className="lg:col-span-5 space-y-2 min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-300">
              Total Liquidity
            </p>
            <h2
              title={formatRs(totalLiquidity)}
              className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight tabular-nums break-words"
            >
              {formatRs(totalLiquidity)}
            </h2>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-semibold tabular-nums border whitespace-nowrap',
                  todayNetCashFlow >= 0
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                )}
              >
                {todayNetCashFlow >= 0 ? (
                  <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <TrendingDown className="h-3.5 w-3.5 shrink-0" />
                )}
                Today {todayNetCashFlow >= 0 ? '+' : ''}
                {formatRs(todayNetCashFlow)}
              </span>
              <span className="text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                In {formatRs(todayInflow)} &bull; Out {formatRs(todayOutflow)}
              </span>
            </div>
          </div>

          <div className="lg:col-span-7 space-y-2.5 min-w-0">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <div className="rounded-xl bg-white/5 border border-white/10 p-3 sm:p-3.5 min-w-0">
                <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1 truncate">
                  <Wallet className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Cash ({cashSharePct}%)</span>
                </p>
                <p
                  title={formatRs(wallet.cashBalance)}
                  className="text-sm sm:text-lg lg:text-xl font-bold tabular-nums truncate mt-1"
                >
                  {formatRs(wallet.cashBalance)}
                </p>
                <p className="text-[10px] sm:text-[11px] text-slate-400 tabular-nums truncate mt-0.5">
                  Inflow: {formatRs(wallet.totalCashIncome)}
                </p>
              </div>

              <div className="rounded-xl bg-white/5 border border-white/10 p-3 sm:p-3.5 min-w-0">
                <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1 truncate">
                  <Landmark className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Bank ({bankSharePct}%)</span>
                </p>
                <p
                  title={formatRs(wallet.bankBalance)}
                  className="text-sm sm:text-lg lg:text-xl font-bold tabular-nums truncate mt-1"
                >
                  {formatRs(wallet.bankBalance)}
                </p>
                <p className="text-[10px] sm:text-[11px] text-slate-400 tabular-nums truncate mt-0.5">
                  Inflow: {formatRs(wallet.totalBankIncome)}
                </p>
              </div>
            </div>

            <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden flex" aria-hidden="true">
              <div
                className="h-full bg-emerald-400 transition-all duration-700"
                style={{ width: `${cashSharePct}%` }}
              />
              <div
                className="h-full bg-sky-400 transition-all duration-700"
                style={{ width: `${bankSharePct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Tier 3: 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3.5 sm:p-4 lg:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-2 min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Fee Collection
            </span>
            <span className="text-[11px] sm:text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
              {collectionRate.toFixed(0)}%
            </span>
          </div>
          <p
            title={formatRs(totalCollectedBillable)}
            className="text-base sm:text-lg lg:text-xl font-bold text-slate-900 dark:text-white tabular-nums truncate"
          >
            {formatRs(totalCollectedBillable)}
          </p>
          <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all duration-700"
              style={{ width: `${Math.min(100, Math.max(0, collectionRate))}%` }}
            />
          </div>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            of {formatRs(totalProjected)}
          </p>
        </div>

        <Link
          to="/accountant/expenses"
          className="p-3.5 sm:p-4 lg:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-rose-300 dark:hover:border-rose-800 shadow-sm flex flex-col justify-between gap-2 min-w-0 overflow-hidden transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Expenses
            </span>
            <div className="h-7 w-7 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <TrendingDown className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <p
            title={formatRs(wallet.totalExpense)}
            className="text-base sm:text-lg lg:text-xl font-bold text-rose-600 dark:text-rose-400 tabular-nums truncate"
          >
            {formatRs(wallet.totalExpense)}
          </p>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
            <span className="truncate">Payroll &amp; bills</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </p>
        </Link>

        <Link
          to="/accountant/reports"
          className="p-3.5 sm:p-4 lg:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-amber-200/80 dark:border-amber-900/60 hover:border-amber-400 dark:hover:border-amber-700 shadow-sm flex flex-col justify-between gap-2 min-w-0 overflow-hidden transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 truncate">
              Overdue
            </span>
            <div className="h-7 w-7 rounded-lg bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <AlertCircle className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </div>
          <p
            title={formatRs(overdueArrearsTotal)}
            className="text-base sm:text-lg lg:text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums truncate"
          >
            {formatRs(overdueArrearsTotal)}
          </p>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
            {overdueAlerts.length} overdue &bull; {formatRs(totalPending)}
          </p>
        </Link>

        <div
          className={cn(
            'p-3.5 sm:p-4 lg:p-5 rounded-2xl bg-white dark:bg-slate-900 border shadow-sm flex flex-col justify-between gap-2 min-w-0 overflow-hidden',
            controlsClear
              ? 'border-emerald-200/80 dark:border-emerald-900/60'
              : 'border-amber-200 dark:border-amber-800'
          )}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              Controls
            </span>
            {controlsClear ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
          </div>
          <div className="space-y-1 text-[11px] sm:text-xs">
            <div className="flex items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-500 dark:text-slate-400 truncate">GL Sync</span>
              {unpostedGlCount === 0 ? (
                <Link
                  to="/accountant/erp"
                  className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0"
                >
                  Synced
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSyncToGl()}
                  disabled={isSyncingGl}
                  className="inline-flex items-center gap-1 min-h-[36px] sm:min-h-0 -my-1 px-1 -mx-1 font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={cn('h-3 w-3 shrink-0', isSyncingGl && 'animate-spin')} />
                  {isSyncingGl ? 'Syncing' : `Sync ${unpostedGlCount}`}
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800 min-w-0">
              <span className="text-slate-500 dark:text-slate-400 truncate">Approvals</span>
              <Link
                to="/accountant/expenses?filter=pending"
                className={cn(
                  'inline-flex items-center min-h-[36px] sm:min-h-0 -my-1 font-semibold hover:underline tabular-nums whitespace-nowrap shrink-0',
                  pendingApprovalStats.count > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                )}
              >
                {pendingApprovalStats.count === 0
                  ? 'Clear'
                  : `${pendingApprovalStats.count} Pending`}
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* Tier 4: 7-Day Cashflow Chart & Daily Closing Console */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 sm:gap-5">
        <div className="xl:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                7-Day Cashflow
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500 shrink-0" />
                In: {formatRs(cashflowTrend.totalIn)}
              </span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-400 whitespace-nowrap">
                <span className="h-2.5 w-2.5 rounded-sm bg-rose-500 shrink-0" />
                Out: {formatRs(cashflowTrend.totalOut)}
              </span>
            </div>
          </div>

          <div className="h-56 sm:h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={cashflowTrend.rows} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#94a3b8" strokeOpacity={0.18} />
                <XAxis
                  dataKey="day"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 11, fontWeight: 600 }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={formatCompactAxis}
                  tick={{ fill: '#64748b', fontSize: 11 }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid rgba(148, 163, 184, 0.25)',
                    backgroundColor: '#0f172a',
                    color: '#f8fafc',
                    fontSize: '12px',
                    fontWeight: 600,
                  }}
                  formatter={(value: number, name: string) => [
                    formatRs(value),
                    name === 'inflow' ? 'Inflow' : 'Outflow',
                  ]}
                  labelFormatter={(label, payload) => {
                    const row = payload?.[0]?.payload as { fullDate?: string } | undefined;
                    return row?.fullDate ? `${label} (${row.fullDate})` : String(label);
                  }}
                />
                <Bar dataKey="inflow" name="inflow" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={26} />
                <Bar dataKey="outflow" name="outflow" fill="#f43f5e" radius={[6, 6, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Daily Closing Console */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4 min-w-0">
          <div className="space-y-3 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  Daily Closing
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                  {todayStr}
                </p>
              </div>
              <span
                className={cn(
                  'px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border shrink-0',
                  dailyClosing.isClosed
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                    : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                )}
              >
                {dailyClosing.isClosed ? 'Locked' : 'Live'}
              </span>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 divide-y divide-slate-200/70 dark:divide-slate-700/60 text-[11px] sm:text-xs tabular-nums">
              <div className="grid grid-cols-[auto_1fr_1fr] gap-2 px-2.5 sm:px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <span className="min-w-[54px]">Ledger</span>
                <span className="text-right">Cash</span>
                <span className="text-right">Bank</span>
              </div>
              <div className="grid grid-cols-[auto_1fr_1fr] gap-2 px-2.5 sm:px-3 py-2.5 items-center">
                <span className="min-w-[54px] text-slate-600 dark:text-slate-300 font-medium">Open</span>
                <span className="text-right font-semibold text-slate-900 dark:text-white truncate">
                  {formatRs(dailyClosing.openingCash)}
                </span>
                <span className="text-right font-semibold text-slate-900 dark:text-white truncate">
                  {formatRs(dailyClosing.openingBank)}
                </span>
              </div>
              <div className="grid grid-cols-[auto_1fr_1fr] gap-2 px-2.5 sm:px-3 py-2.5 items-center">
                <span className="min-w-[54px] text-emerald-700 dark:text-emerald-400 font-medium">+ In</span>
                <span className="text-right font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                  {formatRs(dailyClosing.totalIncomeCash)}
                </span>
                <span className="text-right font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                  {formatRs(dailyClosing.totalIncomeBank)}
                </span>
              </div>
              <div className="grid grid-cols-[auto_1fr_1fr] gap-2 px-2.5 sm:px-3 py-2.5 items-center">
                <span className="min-w-[54px] text-rose-700 dark:text-rose-400 font-medium">&minus; Out</span>
                <span className="text-right font-semibold text-rose-700 dark:text-rose-400 truncate">
                  {formatRs(dailyClosing.totalExpenseCash)}
                </span>
                <span className="text-right font-semibold text-rose-700 dark:text-rose-400 truncate">
                  {formatRs(dailyClosing.totalExpenseBank)}
                </span>
              </div>
              <div className="grid grid-cols-[auto_1fr_1fr] gap-2 px-2.5 sm:px-3 py-2.5 items-center bg-indigo-50/70 dark:bg-indigo-950/30 rounded-b-xl">
                <span className="min-w-[54px] text-indigo-800 dark:text-indigo-300 font-bold">Close</span>
                <span className="text-right font-bold text-indigo-950 dark:text-white truncate">
                  {formatRs(dailyClosing.closingCash)}
                </span>
                <span className="text-right font-bold text-indigo-950 dark:text-white truncate">
                  {formatRs(dailyClosing.closingBank)}
                </span>
              </div>
            </div>

            {auditReport && (
              <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-[11px] text-indigo-800 dark:text-indigo-200 font-medium break-words">
                {auditReport}
              </div>
            )}
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            {!dailyClosing.isClosed ? (
              <Button
                type="button"
                onClick={() => setIsCloseConfirmOpen(true)}
                className="w-full min-h-[44px] rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                <Lock className="h-4 w-4 shrink-0" /> Close Day &amp; Backup
              </Button>
            ) : canReopenDailyClosing ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleReopenDay}
                className="w-full min-h-[44px] rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold"
              >
                <Unlock className="h-4 w-4 shrink-0" /> Reopen Day
              </Button>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsClosingHistoryOpen(true)}
                className="min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-semibold"
              >
                <History className="h-3.5 w-3.5 shrink-0" /> Logs ({closings.length})
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRunPreClosingAudit}
                className="min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-semibold"
              >
                <Bot className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> Audit
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Tier 5: Actionable Worklists */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 sm:gap-5">
        <div className="xl:col-span-2 bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
              Recent Receipts
            </h2>
            <Button asChild variant="ghost" className="min-h-[44px] sm:min-h-[36px] px-3 text-xs text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">
              <Link to="/accountant/fees">View All &rarr;</Link>
            </Button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recentPayments.length === 0 ? (
              <div className="py-10 flex flex-col items-center justify-center text-center gap-2 text-slate-500 dark:text-slate-400">
                <Receipt className="h-7 w-7 text-slate-300 dark:text-slate-600" />
                <p className="text-xs font-medium">No recent receipts.</p>
              </div>
            ) : (
              recentPayments.map((p, idx) => (
                <div
                  key={p.id || idx}
                  className="py-3 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 px-2 -mx-2 rounded-xl transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
                      Rs
                    </div>
                    <div className="min-w-0 flex-1">
                      <Link
                        to={`/accountant/student-ledger/${encodeURIComponent(p.studentId)}`}
                        className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 truncate block"
                      >
                        {p.studentName}
                      </Link>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {p.receiptNo ? `${p.receiptNo} • ` : ''}
                        {p.feeType || 'Tuition'} &bull; {p.className}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      +{formatRs(p.amount)}
                    </div>
                    <div className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-mono mt-0.5 whitespace-nowrap">
                      {p.method || 'Cash'} &bull; {new Date(p.date).toLocaleDateString('en-GB')}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3 flex flex-col justify-between min-w-0">
          <div className="space-y-3 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                Overdue Fees
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200 dark:border-rose-800 shrink-0 tabular-nums">
                {overdueAlerts.length}
              </span>
            </div>

            <div className="space-y-2">
              {overdueAlerts.length === 0 ? (
                <div className="py-10 text-center text-xs text-emerald-600 dark:text-emerald-400 font-semibold flex flex-col items-center justify-center gap-2">
                  <CheckCircle2 className="h-7 w-7" />
                  <span>No overdue fees.</span>
                </div>
              ) : (
                overdueAlerts.slice(0, 5).map((record) => {
                  const stu = students.find((s) => s.id === record.studentId);
                  const phone = stu?.whatsappPhone || stu?.phone || '';
                  return (
                    <div
                      key={record.id}
                      className="p-3 rounded-xl bg-slate-50/80 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <Link
                            to={`/accountant/student-ledger/${encodeURIComponent(record.studentId)}`}
                            className="text-xs font-semibold text-slate-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 truncate block"
                          >
                            {record.studentName}
                          </Link>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {record.className} &bull; Due {record.dueDate}
                          </p>
                        </div>
                        <p className="text-xs font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap shrink-0">
                          {formatRs(record.balance)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60">
                        <Button
                          asChild
                          size="sm"
                          className="flex-1 min-h-[44px] sm:min-h-[36px] rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                        >
                          <Link
                            to={`/accountant/fees?collect=${encodeURIComponent(record.id)}`}
                            aria-label={`Collect overdue fee for ${record.studentName}`}
                          >
                            <CreditCard className="h-3.5 w-3.5 shrink-0" /> Collect
                          </Link>
                        </Button>
                        {phone && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={`Send WhatsApp fee reminder to ${record.studentName}`}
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
                            className="flex-1 min-h-[44px] sm:min-h-[36px] rounded-lg border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold"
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

          <Button
            asChild
            variant="outline"
            className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-semibold"
          >
            <Link to="/accountant/fees">
              Fee Ledger <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      </div>

      {/* Daily Closing Confirmation Modal */}
      <AppModal
        isOpen={isCloseConfirmOpen}
        onClose={() => setIsCloseConfirmOpen(false)}
        title="Close Daily Ledger"
        subtitle={todayStr}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400 font-medium">Cash Box:</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                {formatRs(dailyClosing.closingCash)}
              </span>
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400 font-medium">Bank Account:</span>
              <span className="font-bold text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">
                {formatRs(dailyClosing.closingBank)}
              </span>
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2 pt-1.5 border-t border-slate-200 dark:border-slate-700">
              <span className="text-slate-700 dark:text-slate-200 font-bold">Total Verified:</span>
              <span className="font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                {formatRs(dailyClosing.closingCash + dailyClosing.closingBank)}
              </span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Checklist
            </p>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                {pendingApprovalStats.count === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                Approvals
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
                  ? 'Clear'
                  : `${pendingApprovalStats.count} (${formatRs(pendingApprovalStats.amount)})`}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Net Flow
              </span>
              <span className="font-semibold tabular-nums text-slate-900 dark:text-white">
                {todayNetCashFlow >= 0 ? '+' : ''}
                {formatRs(todayNetCashFlow)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                {unpostedGlCount === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                )}
                GL Sync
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
                  {isSyncingGl ? 'Syncing...' : `Sync ${unpostedGlCount}`}
                </button>
              )}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <span>
              Locks {todayStr} under <strong>{user?.name}</strong> and downloads a JSON backup. Admin required to reopen.
            </span>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsCloseConfirmOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isClosingDay}
              onClick={handleConfirmCloseDay}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold"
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
        title="Closing Logs"
        maxWidth="lg"
      >
        <div className="space-y-3">
          {sortedClosings.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No saved closing logs.
            </div>
          ) : (
            <div className="space-y-2.5">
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
                            'px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border',
                            closing.isClosed
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          )}
                        >
                          {closing.isClosed ? 'Closed' : 'Reopened'}
                        </span>
                        {liveState.tamperDetected && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800">
                            Modified Post-Close
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void exportClosingSnapshotNativeSafe(closing)}
                        className="min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0" /> Backup JSON
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 tabular-nums">
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Cash:</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                          {formatRs(closing.closingCash)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">Bank:</span>
                        <span className="font-bold text-blue-700 dark:text-blue-300 whitespace-nowrap">
                          {formatRs(closing.closingBank)}
                        </span>
                      </div>
                    </div>
                    {closing.closedBy && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        By <strong className="text-slate-700 dark:text-slate-200">{closing.closedBy}</strong>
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
        title="Cash ↔ Bank Transfer"
        maxWidth="sm"
      >
        <form onSubmit={handleContraSubmit} className="space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">
              Cash: <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">{formatRs(wallet.cashBalance)}</strong>
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              Bank: <strong className="text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">{formatRs(wallet.bankBalance)}</strong>
            </span>
          </div>

          <div>
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Direction
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setContraDirection('cash_to_bank')}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all text-center whitespace-nowrap',
                  contraDirection === 'cash_to_bank'
                    ? 'bg-blue-50 border-blue-400 text-blue-700 dark:bg-blue-950/50 dark:border-blue-600 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                Cash &rarr; Bank
              </button>
              <button
                type="button"
                onClick={() => setContraDirection('bank_to_cash')}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-all text-center whitespace-nowrap',
                  contraDirection === 'bank_to_cash'
                    ? 'bg-emerald-50 border-emerald-400 text-emerald-700 dark:bg-emerald-950/50 dark:border-emerald-600 dark:text-emerald-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                )}
              >
                Bank &rarr; Cash
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="contra-amount" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Amount (Rs)
            </label>
            <input
              id="contra-amount"
              type="number"
              required
              min={1}
              value={contraAmount}
              onChange={(e) => setContraAmount(e.target.value)}
              placeholder="25000"
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400"
            />
          </div>

          <div>
            <label htmlFor="contra-remarks" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
              Reference
            </label>
            <input
              id="contra-remarks"
              type="text"
              value={contraRemarks}
              onChange={(e) => setContraRemarks(e.target.value)}
              placeholder="Deposit slip #"
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
            />
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsContraOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSavingContra}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
            >
              {isSavingContra ? 'Saving...' : 'Confirm Transfer'}
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
