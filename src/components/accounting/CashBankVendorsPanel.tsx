import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  Clock,
  DollarSign,
  FilePlus2,
  Landmark,
  Plus,
  Receipt,
  Scale,
  Search,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Wallet,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatRs, roundMoney, sanitizeMoney, todayLocalYmd } from '@/lib/financeEngine';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  approveExpenseEntry,
  completeBankReconciliation,
  createBankAccount,
  createVendor,
  createVendorBill,
  type ErpAccountingBundle,
  payVendorBill,
  recordBankContraTransfer,
  recordExpenseWithJournal,
  recordOtherIncome,
  rejectExpenseEntry,
} from '@/lib/accounting/erpService';
import {
  type ApprovalStatus,
  type ExpensePaymentMethod,
  hasAccountingPermission,
  type VendorBill,
  type VendorBillStatus,
} from '@/lib/accounting/erpTypes';
import type { UserRole } from '@/types';
import type { UseAccountingErpResult } from './useAccountingErp';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export type CashBankSubTab = 'income_expense' | 'cash_bank' | 'vendors';

export interface CashBankVendorsPanelProps {
  erp?: UseAccountingErpResult;
  tenantId?: string;
  currentUserId?: string;
  currentUserRole?: UserRole | string;
  bundle?: ErpAccountingBundle;
  onRefresh?: () => void | Promise<void>;
  currency?: string;
  activeSubTab?: CashBankSubTab;
  onSubTabChange?: (tab: CashBankSubTab) => void;
  autoOpenAction?: 'expense' | 'income' | null;
  onAutoOpenHandled?: () => void;
  launchStartDate?: string;
  showPreLaunch?: boolean;
  onEnablePreLaunch?: () => void;
}

function todayIso(): string {
  return todayLocalYmd();
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return todayLocalYmd(d);
}

function parseSignedMoney(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return 0;
  return roundMoney(Math.max(-1e12, Math.min(1e12, n)));
}

function isValidIsoDate(val: string | null | undefined): boolean {
  if (!val || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function resolveTxDate(val: string | null | undefined): string {
  return isValidIsoDate(val) ? (val as string) : todayIso();
}

function formatPaymentMethod(method: string | null | undefined): string {
  const key = String(method ?? '').toLowerCase().trim();
  switch (key) {
    case 'cash':
      return 'Cash Box';
    case 'bank':
      return 'Bank Deposit';
    case 'payable':
      return 'Pay Later (Unpaid)';
    case 'cheque':
      return 'Cheque';
    case 'online':
      return 'Online';
    default:
      return key ? key.charAt(0).toUpperCase() + key.slice(1) : '—';
  }
}

function isBankInflow(txType: string | null | undefined): boolean {
  return txType === 'deposit' || txType === 'transfer_in' || txType === 'fee_receipt';
}

function renderInlineError(msg: string | null): React.ReactNode {
  if (!msg) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
    >
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{msg}</span>
    </div>
  );
}

function formatCurrency(amount: number, currency: string): string {
  if (!currency || currency.toUpperCase() === 'PKR') {
    return formatRs(amount);
  }
  const safe = parseSignedMoney(amount);
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const isWhole = Math.abs(abs - Math.round(abs)) < 0.005;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  });
  return isNeg ? `-${currency} ${formatted}` : `${currency} ${formatted}`;
}

function approvalBadge(status: ApprovalStatus): React.ReactNode {
  switch (status) {
    case 'approved':
      return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Approved</Badge>;
    case 'pending':
      return (
        <Badge
          variant="outline"
          className="bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-500/20"
        >
          Pending Approval
        </Badge>
      );
    case 'rejected':
      return <Badge variant="destructive">Rejected</Badge>;
  }
}

function billStatusBadge(status: VendorBillStatus): React.ReactNode {
  switch (status) {
    case 'paid':
      return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Paid</Badge>;
    case 'partial':
      return (
        <Badge
          variant="outline"
          className="bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-500/20"
        >
          Partial
        </Badge>
      );
    case 'unpaid':
      return <Badge variant="secondary">Unpaid</Badge>;
    case 'cancelled':
      return <Badge variant="destructive">Cancelled</Badge>;
  }
}

export const CashBankVendorsPanel: React.FC<CashBankVendorsPanelProps> = ({
  erp,
  tenantId,
  currentUserId,
  currentUserRole,
  bundle,
  onRefresh,
  currency,
  activeSubTab,
  onSubTabChange,
  autoOpenAction,
  onAutoOpenHandled,
  launchStartDate,
  showPreLaunch,
  onEnablePreLaunch,
}) => {
  const resolvedBundle = bundle ?? erp?.bundle;
  const resolvedTenantId = tenantId || erp?.tenantId || 'bls-esakhel-main';
  const resolvedCurrentUserId = currentUserId || erp?.user?.schoolId || erp?.user?.id || 'ADM001';
  const resolvedUserRole = currentUserRole ?? erp?.user?.role;
  const resolvedOnRefresh = onRefresh ?? erp?.refresh ?? (async () => {});
  const resolvedLaunchDate = launchStartDate || erp?.launchStartDate || '2027-01-01';
  const resolvedShowPreLaunch = showPreLaunch ?? erp?.showPreLaunch ?? true;
  const triggerEnablePreLaunch = onEnablePreLaunch ?? (() => erp?.setShowPreLaunch(true));

  const activeCurrency = currency || resolvedBundle?.settings?.base_currency || 'PKR';
  const canApproveExpenses = hasAccountingPermission(resolvedUserRole, 'accounting.expenses.approve');
  const isAdminRole = ['superadmin', 'admin', 'principal'].includes(
    String(resolvedUserRole ?? '').toLowerCase()
  );

  const [internalTab, setInternalTab] = useState<CashBankSubTab>('income_expense');
  const activeTab = activeSubTab ?? internalTab;
  const handleTabChange = (next: CashBankSubTab) => {
    if (onSubTabChange) {
      onSubTabChange(next);
    } else {
      setInternalTab(next);
    }
  };

  const safeAccounts = useMemo(
    () => (resolvedBundle?.accounts ?? []).filter((a) => Boolean(a?.id)),
    [resolvedBundle?.accounts]
  );
  const safeVendors = useMemo(
    () => (resolvedBundle?.vendors ?? []).filter((v) => Boolean(v?.id)),
    [resolvedBundle?.vendors]
  );
  const safeBankAccounts = useMemo(
    () => (resolvedBundle?.bankAccounts ?? []).filter((b) => Boolean(b?.id)),
    [resolvedBundle?.bankAccounts]
  );
  const safeBankTransactions = useMemo(
    () => resolvedBundle?.bankTransactions ?? [],
    [resolvedBundle?.bankTransactions]
  );
  const safeBankReconciliations = useMemo(
    () => resolvedBundle?.bankReconciliations ?? [],
    [resolvedBundle?.bankReconciliations]
  );
  const safeIncomeEntries = useMemo(
    () =>
      (resolvedBundle?.incomeEntries ?? []).slice().sort((a, b) => {
        if (a.income_date !== b.income_date) {
          return (b.income_date || '').localeCompare(a.income_date || '');
        }
        return (b.created_at || '').localeCompare(a.created_at || '');
      }),
    [resolvedBundle?.incomeEntries]
  );
  const safeExpenseEntries = useMemo(
    () =>
      (resolvedBundle?.expenseEntries ?? []).slice().sort((a, b) => {
        if (a.expense_date !== b.expense_date) {
          return (b.expense_date || '').localeCompare(a.expense_date || '');
        }
        return (b.created_at || '').localeCompare(a.created_at || '');
      }),
    [resolvedBundle?.expenseEntries]
  );
  const safeVendorBills = useMemo(
    () => resolvedBundle?.vendorBills ?? [],
    [resolvedBundle?.vendorBills]
  );
  const safeVendorPayments = useMemo(
    () => resolvedBundle?.vendorPayments ?? [],
    [resolvedBundle?.vendorPayments]
  );
  const safeJournalEntries = useMemo(
    () => resolvedBundle?.journalEntries ?? [],
    [resolvedBundle?.journalEntries]
  );
  const safeJournalLines = useMemo(
    () => resolvedBundle?.journalLines ?? [],
    [resolvedBundle?.journalLines]
  );

  // Executive KPIs computed without clamping legally negative values (net flow, overdraft, payables)
  const todayStr = todayIso();

  const totalOtherIncome = useMemo(
    () => roundMoney(safeIncomeEntries.reduce((sum, inc) => sum + parseSignedMoney(inc.amount), 0)),
    [safeIncomeEntries]
  );

  const totalNonRejectedExpenses = useMemo(
    () =>
      roundMoney(
        safeExpenseEntries
          .filter((e) => e.approval_status !== 'rejected')
          .reduce((sum, e) => sum + parseSignedMoney(e.amount), 0)
      ),
    [safeExpenseEntries]
  );

  const netIncomeExpenseFlow = useMemo(
    () => roundMoney(totalOtherIncome - totalNonRejectedExpenses),
    [totalOtherIncome, totalNonRejectedExpenses]
  );

  const cashInHandBalance = useMemo(() => {
    const cashAcc = safeAccounts.find((a) => a.code === '1110');
    if (!cashAcc) return 0;
    const postedIds = new Set(
      safeJournalEntries.filter((je) => je.status === 'posted').map((je) => je.id)
    );
    let bal = 0;
    for (const line of safeJournalLines) {
      if (line.account_id !== cashAcc.id || !postedIds.has(line.journal_entry_id)) continue;
      bal = roundMoney(bal + parseSignedMoney(line.debit) - parseSignedMoney(line.credit));
    }
    return bal;
  }, [safeAccounts, safeJournalEntries, safeJournalLines]);

  const unreconciledTxCount = useMemo(
    () => safeBankTransactions.filter((t) => !t.is_reconciled).length,
    [safeBankTransactions]
  );

  const openVendorBills = useMemo(
    () => safeVendorBills.filter((b) => b.status !== 'cancelled' && parseSignedMoney(b.balance_amount) > 0),
    [safeVendorBills]
  );

  const totalVendorPayables = useMemo(
    () => roundMoney(openVendorBills.reduce((sum, b) => sum + parseSignedMoney(b.balance_amount), 0)),
    [openVendorBills]
  );

  const overdueBillCount = useMemo(
    () => openVendorBills.filter((b) => isValidIsoDate(b.due_date) && b.due_date < todayStr).length,
    [openVendorBills, todayStr]
  );

  const totalVendorPayments = useMemo(
    () => roundMoney(safeVendorPayments.reduce((sum, vp) => sum + parseSignedMoney(vp.amount), 0)),
    [safeVendorPayments]
  );

  const vendorOpenBalanceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const bill of openVendorBills) {
      const prev = map.get(bill.vendor_id) ?? 0;
      map.set(bill.vendor_id, roundMoney(prev + parseSignedMoney(bill.balance_amount)));
    }
    return map;
  }, [openVendorBills]);

  // Lookup maps
  const accountMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of safeAccounts) {
      map.set(acc.id, `${acc.code} — ${acc.name}`);
    }
    return map;
  }, [safeAccounts]);

  const vendorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of safeVendors) {
      map.set(v.id, v.name);
    }
    return map;
  }, [safeVendors]);

  const incomeAccounts = useMemo(
    () => safeAccounts.filter((a) => a.account_type === 'income' && a.is_active),
    [safeAccounts]
  );

  const expenseAccounts = useMemo(
    () => safeAccounts.filter((a) => a.account_type === 'expense' && a.is_active),
    [safeAccounts]
  );

  const bankCoaAccounts = useMemo(
    () => safeAccounts.filter((a) => a.account_type === 'asset' && a.is_active),
    [safeAccounts]
  );

  const activeBankAccounts = useMemo(
    () => safeBankAccounts.filter((b) => b.is_active),
    [safeBankAccounts]
  );

  const defaultBankId = useMemo(
    () => activeBankAccounts.find((b) => b.is_default)?.id || activeBankAccounts[0]?.id || '',
    [activeBankAccounts]
  );

  // =========================================================================
  // Tab 1: Income & Expenses Modals State
  // =========================================================================
  const [incomeModalOpen, setIncomeModalOpen] = useState<boolean>(false);
  const [incDate, setIncDate] = useState<string>(todayIso());
  const [incAccountId, setIncAccountId] = useState<string>('');
  const [incPayerName, setIncPayerName] = useState<string>('');
  const [incAmount, setIncAmount] = useState<string>('');
  const [incMethod, setIncMethod] = useState<'cash' | 'bank'>('cash');
  const [incBankId, setIncBankId] = useState<string>('');
  const [incDescription, setIncDescription] = useState<string>('');
  const [submittingIncome, setSubmittingIncome] = useState<boolean>(false);

  const [expenseModalOpen, setExpenseModalOpen] = useState<boolean>(false);
  const [expDate, setExpDate] = useState<string>(todayIso());
  const [expAccountId, setExpAccountId] = useState<string>('');
  const [expTitle, setExpTitle] = useState<string>('');
  const [expVendorId, setExpVendorId] = useState<string>('__none__');
  const [expAmount, setExpAmount] = useState<string>('');
  const [expMethod, setExpMethod] = useState<ExpensePaymentMethod>('cash');
  const [expBankId, setExpBankId] = useState<string>('');
  const [expDescription, setExpDescription] = useState<string>('');
  const [submittingExpense, setSubmittingExpense] = useState<boolean>(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<(typeof safeExpenseEntries)[number] | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  const pendingExpenses = useMemo(
    () => safeExpenseEntries.filter((e) => e.approval_status === 'pending'),
    [safeExpenseEntries]
  );

  const pendingExpenseTotal = useMemo(
    () => roundMoney(pendingExpenses.reduce((sum, e) => sum + parseSignedMoney(e.amount), 0)),
    [pendingExpenses]
  );

  const [incomeError, setIncomeError] = useState<string | null>(null);
  const [expenseError, setExpenseError] = useState<string | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [ieSearch, setIeSearch] = useState<string>('');
  const [ieStatusFilter, setIeStatusFilter] = useState<'all' | ApprovalStatus>('all');
  const [showAllExpenses, setShowAllExpenses] = useState<boolean>(false);
  const [showAllIncomes, setShowAllIncomes] = useState<boolean>(false);

  const filteredExpenseEntries = useMemo(() => {
    const q = ieSearch.trim().toLowerCase();
    return safeExpenseEntries.filter((exp) => {
      if (ieStatusFilter !== 'all' && exp.approval_status !== ieStatusFilter) return false;
      if (!q) return true;
      const head = accountMap.get(exp.expense_account_id) || '';
      return (
        (exp.title || '').toLowerCase().includes(q) ||
        (exp.expense_no || '').toLowerCase().includes(q) ||
        (exp.description || '').toLowerCase().includes(q) ||
        head.toLowerCase().includes(q) ||
        (exp.expense_date || '').includes(q)
      );
    });
  }, [safeExpenseEntries, ieSearch, ieStatusFilter, accountMap]);

  const filteredIncomeEntries = useMemo(() => {
    const q = ieSearch.trim().toLowerCase();
    return safeIncomeEntries.filter((inc) => {
      if (!q) return true;
      const head = accountMap.get(inc.income_account_id) || '';
      return (
        (inc.payer_name || '').toLowerCase().includes(q) ||
        (inc.income_no || '').toLowerCase().includes(q) ||
        (inc.description || '').toLowerCase().includes(q) ||
        head.toLowerCase().includes(q) ||
        (inc.income_date || '').includes(q)
      );
    });
  }, [safeIncomeEntries, ieSearch, accountMap]);

  const visibleExpenses = showAllExpenses ? filteredExpenseEntries : filteredExpenseEntries.slice(0, 25);
  const visibleIncomes = showAllIncomes ? filteredIncomeEntries : filteredIncomeEntries.slice(0, 25);

  const openIncomeModal = () => {
    setIncomeError(null);
    setIncDate(todayIso());
    setIncAccountId(incomeAccounts.find((a) => a.code === '4400')?.id || incomeAccounts[0]?.id || '');
    setIncPayerName('');
    setIncAmount('');
    setIncMethod('cash');
    setIncBankId(defaultBankId);
    setIncDescription('');
    setIncomeModalOpen(true);
  };

  const handleRecordIncome = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingIncome) return;
    setIncomeError(null);
    const rawAmount = parseSignedMoney(incAmount);
    if (!incAmount.trim() || !Number.isFinite(Number(incAmount))) {
      const msg = 'Please enter a valid income amount.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount < 0) {
      const msg = 'Income amount cannot be negative.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount <= 0) {
      const msg = 'Income amount must be greater than zero.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    if (!incAccountId) {
      const msg = 'Please select an income head.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    if (!incPayerName.trim()) {
      const msg = 'Payer name is required.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    if (incMethod === 'bank' && !incBankId) {
      const msg = 'Please select a bank account (or add one under Cash & Banks first).';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    const safeDate = resolveTxDate(incDate);
    if (safeDate > todayIso()) {
      const msg = 'Income date cannot be in the future.';
      setIncomeError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingIncome(true);
    try {
      const entry = await recordOtherIncome(resolvedTenantId, {
        incomeDate: safeDate,
        incomeAccountId: incAccountId,
        amount: rawAmount,
        paymentMethod: incMethod,
        bankAccountId: incMethod === 'bank' ? incBankId : null,
        payerName: incPayerName.trim(),
        description: incDescription.trim() || `Other income from ${incPayerName.trim()}`,
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Income ${entry.income_no} recorded.`);
      if (!resolvedShowPreLaunch && safeDate < resolvedLaunchDate) {
        triggerEnablePreLaunch();
      }
      setIncomeModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to record income.';
      setIncomeError(msg);
      toast.error(msg);
    } finally {
      setSubmittingIncome(false);
    }
  };

  const openExpenseModal = () => {
    setExpenseError(null);
    setExpDate(todayIso());
    setExpAccountId(expenseAccounts.find((a) => a.code === '5200')?.id || expenseAccounts[0]?.id || '');
    setExpTitle('');
    setExpVendorId('__none__');
    setExpAmount('');
    setExpMethod('cash');
    setExpBankId(defaultBankId);
    setExpDescription('');
    setExpenseModalOpen(true);
  };

  const handleRecordExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingExpense) return;
    setExpenseError(null);
    const rawAmount = parseSignedMoney(expAmount);
    if (!expAmount.trim() || !Number.isFinite(Number(expAmount))) {
      const msg = 'Please enter a valid expense amount.';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount < 0) {
      const msg = 'Expense amount cannot be negative.';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount <= 0) {
      const msg = 'Expense amount must be greater than zero.';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    if (!expAccountId || !expTitle.trim()) {
      const msg = 'Expense head and title are required.';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    if (expMethod === 'bank' && !expBankId) {
      const msg = 'Please select a bank account (or add one under Cash & Banks first).';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    const safeDate = resolveTxDate(expDate);
    if (safeDate > todayIso()) {
      const msg = 'Expense date cannot be in the future.';
      setExpenseError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingExpense(true);
    try {
      const entry = await recordExpenseWithJournal(resolvedTenantId, {
        expenseDate: safeDate,
        expenseAccountId: expAccountId,
        vendorId: expVendorId === '__none__' ? null : expVendorId,
        amount: rawAmount,
        paymentMethod: expMethod,
        bankAccountId: expMethod === 'bank' ? expBankId : null,
        title: expTitle.trim(),
        description: expDescription.trim(),
        createdBy: resolvedCurrentUserId,
        isAdmin: isAdminRole,
      });
      if (entry.approval_status === 'pending') {
        toast.info(`Expense ${entry.expense_no} submitted for approval.`);
      } else {
        toast.success(`Expense ${entry.expense_no} recorded.`);
      }
      if (!resolvedShowPreLaunch && safeDate < resolvedLaunchDate) {
        triggerEnablePreLaunch();
      }
      setExpenseModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to record expense.';
      setExpenseError(msg);
      toast.error(msg);
    } finally {
      setSubmittingExpense(false);
    }
  };

  const handleApproveExpense = async (expenseId: string) => {
    if (approvingId || rejectingId) return;
    setApprovingId(expenseId);
    try {
      const updated = await approveExpenseEntry(resolvedTenantId, expenseId, resolvedCurrentUserId);
      toast.success(`Expense ${updated.expense_no} approved.`);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve expense.');
    } finally {
      setApprovingId(null);
    }
  };

  const handleConfirmRejectExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget || rejectingId) return;
    setRejectError(null);
    if (!canApproveExpenses) {
      const msg = 'Permission denied: Only Admin, Principal, or SuperAdmin can reject expenses.';
      setRejectError(msg);
      toast.error(msg);
      return;
    }
    const reason = rejectReason.trim();
    if (!reason) {
      const msg = 'Please enter a rejection reason.';
      setRejectError(msg);
      toast.error(msg);
      return;
    }
    setRejectingId(rejectTarget.id);
    try {
      const updated = await rejectExpenseEntry(
        resolvedTenantId,
        rejectTarget.id,
        resolvedCurrentUserId,
        reason
      );
      toast.success(`Expense ${updated.expense_no || rejectTarget.expense_no} rejected.`);
      setRejectTarget(null);
      setRejectReason('');
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reject expense.';
      setRejectError(msg);
      toast.error(msg);
    } finally {
      setRejectingId(null);
    }
  };

  // =========================================================================
  // Tab 2: Cash & Bank Reconciliation State
  // =========================================================================
  const [bankModalOpen, setBankModalOpen] = useState<boolean>(false);
  const [bkAccountName, setBkAccountName] = useState<string>('');
  const [bkBankName, setBkBankName] = useState<string>('');
  const [bkAccountNumber, setBkAccountNumber] = useState<string>('');
  const [bkIban, setBkIban] = useState<string>('');
  const [bkCoaId, setBkCoaId] = useState<string>('');
  const [bkOpeningBal, setBkOpeningBal] = useState<string>('0');
  const [bkIsDefault, setBkIsDefault] = useState<boolean>(false);
  const [submittingBank, setSubmittingBank] = useState<boolean>(false);

  const [contraModalOpen, setContraModalOpen] = useState<boolean>(false);
  const [ctBankId, setCtBankId] = useState<string>('');
  const [ctDate, setCtDate] = useState<string>(todayIso());
  const [ctDirection, setCtDirection] = useState<'cash_to_bank' | 'bank_to_cash'>('cash_to_bank');
  const [ctAmount, setCtAmount] = useState<string>('');
  const [ctReference, setCtReference] = useState<string>('');
  const [ctDescription, setCtDescription] = useState<string>('');
  const [submittingContra, setSubmittingContra] = useState<boolean>(false);

  const [reconModalOpen, setReconModalOpen] = useState<boolean>(false);
  const [rcBankId, setRcBankId] = useState<string>('');
  const [rcDate, setRcDate] = useState<string>(todayIso());
  const [rcStatementBal, setRcStatementBal] = useState<string>('');
  const [rcBookBal, setRcBookBal] = useState<string>('0');
  const [rcSelectedTxIds, setRcSelectedTxIds] = useState<string[]>([]);
  const [submittingRecon, setSubmittingRecon] = useState<boolean>(false);

  const [bankError, setBankError] = useState<string | null>(null);
  const [contraError, setContraError] = useState<string | null>(null);
  const [reconError, setReconError] = useState<string | null>(null);

  const computeBookBalanceForBank = (bankId: string): number => {
    const bank = safeBankAccounts.find((b) => b.id === bankId);
    if (!bank) return 0;
    let bal = parseSignedMoney(bank.opening_balance);
    for (const tx of safeBankTransactions) {
      if (tx.bank_account_id !== bankId) continue;
      const amt = sanitizeMoney(tx.amount);
      if (isBankInflow(tx.tx_type)) {
        bal = roundMoney(bal + amt);
      } else {
        bal = roundMoney(bal - amt);
      }
    }
    return bal;
  };

  const totalBankBookBalance = useMemo(
    () =>
      roundMoney(
        activeBankAccounts.reduce((sum, bk) => sum + computeBookBalanceForBank(bk.id), 0)
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeBankAccounts, safeBankTransactions]
  );

  const totalLiquidity = useMemo(
    () => roundMoney(cashInHandBalance + totalBankBookBalance),
    [cashInHandBalance, totalBankBookBalance]
  );

  const openAddBankModal = () => {
    setBankError(null);
    setBkAccountName('');
    setBkBankName('');
    setBkAccountNumber('');
    setBkIban('');
    setBkCoaId(bankCoaAccounts.find((a) => a.code === '1120')?.id || bankCoaAccounts[0]?.id || '');
    setBkOpeningBal('0');
    setBkIsDefault(safeBankAccounts.length === 0);
    setBankModalOpen(true);
  };

  const handleCreateBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingBank) return;
    setBankError(null);
    if (!bkAccountName.trim() || !bkBankName.trim() || !bkAccountNumber.trim()) {
      const msg = 'Account title, bank name, and account number are required.';
      setBankError(msg);
      toast.error(msg);
      return;
    }
    const rawOpening = bkOpeningBal.trim() === '' ? 0 : Number(bkOpeningBal);
    if (!Number.isFinite(rawOpening)) {
      const msg = 'Please enter a valid opening balance.';
      setBankError(msg);
      toast.error(msg);
      return;
    }
    if (rawOpening < 0) {
      const msg = 'Negative opening balances are not supported when adding a new bank account yet. Enter 0 or a positive amount.';
      setBankError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingBank(true);
    try {
      await createBankAccount(resolvedTenantId, {
        accountName: bkAccountName.trim(),
        bankName: bkBankName.trim(),
        accountNumber: bkAccountNumber.trim(),
        iban: bkIban.trim(),
        coaAccountId: bkCoaId || undefined,
        openingBalance: parseSignedMoney(rawOpening),
        isDefault: bkIsDefault,
      });
      toast.success('Bank account added.');
      setBankModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create bank account.';
      setBankError(msg);
      toast.error(msg);
    } finally {
      setSubmittingBank(false);
    }
  };

  const openContraModal = () => {
    if (activeBankAccounts.length === 0) {
      toast.error('Please add a bank account first.');
      return;
    }
    setContraError(null);
    setCtBankId(defaultBankId);
    setCtDate(todayIso());
    setCtDirection('cash_to_bank');
    setCtAmount('');
    setCtReference('');
    setCtDescription('');
    setContraModalOpen(true);
  };

  const handleContraSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingContra) return;
    setContraError(null);
    if (!ctBankId) {
      const msg = 'Please select a bank account.';
      setContraError(msg);
      toast.error(msg);
      return;
    }
    const rawAmount = parseSignedMoney(ctAmount);
    if (!ctAmount.trim() || !Number.isFinite(Number(ctAmount))) {
      const msg = 'Please enter a valid transfer amount.';
      setContraError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount < 0) {
      const msg = 'Transfer amount cannot be negative.';
      setContraError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount <= 0) {
      const msg = 'Transfer amount must be greater than zero.';
      setContraError(msg);
      toast.error(msg);
      return;
    }
    const safeDate = resolveTxDate(ctDate);
    if (safeDate > todayIso()) {
      const msg = 'Transfer date cannot be in the future.';
      setContraError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingContra(true);
    try {
      await recordBankContraTransfer(resolvedTenantId, {
        bankAccountId: ctBankId,
        txDate: safeDate,
        direction: ctDirection,
        amount: rawAmount,
        reference: ctReference.trim(),
        description: ctDescription.trim() || undefined,
        createdBy: resolvedCurrentUserId,
      });
      toast.success('Transfer saved between Cash and Bank.');
      setContraModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to post contra transfer.';
      setContraError(msg);
      toast.error(msg);
    } finally {
      setSubmittingContra(false);
    }
  };

  const openReconModal = (bankIdOverride?: string) => {
    const targetBankId = bankIdOverride || defaultBankId;
    if (!targetBankId) {
      toast.error('Please add a bank account first.');
      return;
    }
    const bookBal = computeBookBalanceForBank(targetBankId);
    const unreconciled = safeBankTransactions
      .filter((t) => t.bank_account_id === targetBankId && !t.is_reconciled)
      .map((t) => t.id);

    setReconError(null);
    setRcBankId(targetBankId);
    setRcDate(todayIso());
    setRcBookBal(String(bookBal));
    setRcStatementBal(String(bookBal));
    setRcSelectedTxIds(unreconciled);
    setReconModalOpen(true);
  };

  const unreconciledForReconBank = useMemo(
    () => safeBankTransactions.filter((t) => t.bank_account_id === rcBankId && !t.is_reconciled),
    [safeBankTransactions, rcBankId]
  );

  const reconDiff = useMemo(() => {
    const stmt = parseSignedMoney(rcStatementBal);
    const book = parseSignedMoney(rcBookBal);
    return roundMoney(stmt - book);
  }, [rcStatementBal, rcBookBal]);

  const handleCompleteRecon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRecon) return;
    setReconError(null);
    if (!rcBankId) {
      const msg = 'Please select a bank account to reconcile.';
      setReconError(msg);
      toast.error(msg);
      return;
    }
    if (rcStatementBal.trim() === '' || !Number.isFinite(Number(rcStatementBal))) {
      const msg = 'Please enter a valid statement ending balance.';
      setReconError(msg);
      toast.error(msg);
      return;
    }
    if (rcBookBal.trim() === '' || !Number.isFinite(Number(rcBookBal))) {
      const msg = 'Please enter a valid book balance.';
      setReconError(msg);
      toast.error(msg);
      return;
    }
    const safeDate = resolveTxDate(rcDate);
    if (safeDate > todayIso()) {
      const msg = 'Statement date cannot be in the future.';
      setReconError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingRecon(true);
    try {
      const rec = await completeBankReconciliation(resolvedTenantId, {
        bankAccountId: rcBankId,
        statementDate: safeDate,
        statementEndingBalance: parseSignedMoney(rcStatementBal),
        bookBalance: parseSignedMoney(rcBookBal),
        reconciledTransactionIds: rcSelectedTxIds,
        reconciledBy: resolvedCurrentUserId,
      });
      toast.success(
        `Bank reconciliation completed. Difference: ${formatCurrency(rec.difference, activeCurrency)}`
      );
      setReconModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to complete reconciliation.';
      setReconError(msg);
      toast.error(msg);
    } finally {
      setSubmittingRecon(false);
    }
  };

  // =========================================================================
  // Tab 3: Vendors & Accounts Payable State
  // =========================================================================
  const [vendorModalOpen, setVendorModalOpen] = useState<boolean>(false);
  const [vnName, setVnName] = useState<string>('');
  const [vnCategory, setVnCategory] = useState<string>('Supplies');
  const [vnPhone, setVnPhone] = useState<string>('');
  const [vnEmail, setVnEmail] = useState<string>('');
  const [vnAddress, setVnAddress] = useState<string>('');
  const [vnNtn, setVnNtn] = useState<string>('');
  const [vnOpeningBal, setVnOpeningBal] = useState<string>('0');
  const [submittingVendor, setSubmittingVendor] = useState<boolean>(false);

  const [billModalOpen, setBillModalOpen] = useState<boolean>(false);
  const [blVendorId, setBlVendorId] = useState<string>('');
  const [blDate, setBlDate] = useState<string>(todayIso());
  const [blDueDate, setBlDueDate] = useState<string>(addDaysIso(15));
  const [blExpenseAccountId, setBlExpenseAccountId] = useState<string>('');
  const [blDescription, setBlDescription] = useState<string>('');
  const [blTotalAmount, setBlTotalAmount] = useState<string>('');
  const [submittingBill, setSubmittingBill] = useState<boolean>(false);

  const [payBillModalOpen, setPayBillModalOpen] = useState<boolean>(false);
  const [selectedBill, setSelectedBill] = useState<VendorBill | null>(null);
  const [vpDate, setVpDate] = useState<string>(todayIso());
  const [vpAmount, setVpAmount] = useState<string>('');
  const [vpMethod, setVpMethod] = useState<'cash' | 'bank'>('cash');
  const [vpBankId, setVpBankId] = useState<string>('');
  const [vpReference, setVpReference] = useState<string>('');
  const [submittingPayBill, setSubmittingPayBill] = useState<boolean>(false);

  const [vendorError, setVendorError] = useState<string | null>(null);
  const [billError, setBillError] = useState<string | null>(null);
  const [payBillError, setPayBillError] = useState<string | null>(null);

  const openVendorModal = () => {
    setVendorError(null);
    setVnName('');
    setVnCategory('Supplies');
    setVnPhone('');
    setVnEmail('');
    setVnAddress('');
    setVnNtn('');
    setVnOpeningBal('0');
    setVendorModalOpen(true);
  };

  const handleCreateVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingVendor) return;
    setVendorError(null);
    if (!vnName.trim()) {
      const msg = 'Vendor name is required.';
      setVendorError(msg);
      toast.error(msg);
      return;
    }
    const rawOpening = vnOpeningBal.trim() === '' ? 0 : Number(vnOpeningBal);
    if (!Number.isFinite(rawOpening)) {
      const msg = 'Please enter a valid opening balance.';
      setVendorError(msg);
      toast.error(msg);
      return;
    }
    if (rawOpening < 0) {
      const msg = 'Vendor opening balance cannot be negative.';
      setVendorError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingVendor(true);
    try {
      const v = await createVendor(resolvedTenantId, {
        name: vnName.trim(),
        category: vnCategory.trim() || 'General',
        phone: vnPhone.trim() ? formatPkPhone(vnPhone.trim()) : '',
        email: vnEmail.trim(),
        address: vnAddress.trim(),
        ntnCnic: vnNtn.trim(),
        openingBalance: roundMoney(sanitizeMoney(rawOpening)),
      });
      toast.success(`Vendor ${v.name} (${v.vendor_code}) added.`);
      setVendorModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create vendor.';
      setVendorError(msg);
      toast.error(msg);
    } finally {
      setSubmittingVendor(false);
    }
  };

  const openBillModal = () => {
    if (safeVendors.length === 0) {
      toast.error('Please register a vendor first.');
      return;
    }
    setBillError(null);
    setBlVendorId(safeVendors[0].id);
    setBlDate(todayIso());
    setBlDueDate(addDaysIso(15));
    setBlExpenseAccountId(expenseAccounts.find((a) => a.code === '5600')?.id || expenseAccounts[0]?.id || '');
    setBlDescription('');
    setBlTotalAmount('');
    setBillModalOpen(true);
  };

  const handleCreateBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingBill) return;
    setBillError(null);
    const rawAmount = parseSignedMoney(blTotalAmount);
    if (!blTotalAmount.trim() || !Number.isFinite(Number(blTotalAmount))) {
      const msg = 'Please enter a valid bill amount.';
      setBillError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount < 0) {
      const msg = 'Bill amount cannot be negative.';
      setBillError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount <= 0) {
      const msg = 'Bill amount must be greater than zero.';
      setBillError(msg);
      toast.error(msg);
      return;
    }
    if (!blVendorId || !blExpenseAccountId || !blDescription.trim()) {
      const msg = 'Vendor, expense head, and description are required.';
      setBillError(msg);
      toast.error(msg);
      return;
    }
    const safeBillDate = resolveTxDate(blDate);
    const safeDueDate = isValidIsoDate(blDueDate) ? blDueDate : safeBillDate;
    if (safeDueDate < safeBillDate) {
      const msg = 'Due date cannot be earlier than the bill date.';
      setBillError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingBill(true);
    try {
      const bill = await createVendorBill(resolvedTenantId, {
        vendorId: blVendorId,
        billDate: safeBillDate,
        dueDate: safeDueDate,
        expenseAccountId: blExpenseAccountId,
        description: blDescription.trim(),
        totalAmount: rawAmount,
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Vendor Bill ${bill.bill_no} created.`);
      setBillModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create vendor bill.';
      setBillError(msg);
      toast.error(msg);
    } finally {
      setSubmittingBill(false);
    }
  };

  const openPayBillModal = (bill: VendorBill) => {
    setPayBillError(null);
    setSelectedBill(bill);
    setVpDate(todayIso());
    setVpAmount(String(bill.balance_amount));
    setVpMethod('cash');
    setVpBankId(defaultBankId);
    setVpReference('');
    setPayBillModalOpen(true);
  };

  const handlePayBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBill || submittingPayBill) return;
    setPayBillError(null);
    const rawAmount = parseSignedMoney(vpAmount);
    const billBalance = roundMoney(sanitizeMoney(selectedBill.balance_amount));
    if (billBalance <= 0) {
      const msg = 'This bill has no remaining balance.';
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    if (!vpAmount.trim() || !Number.isFinite(Number(vpAmount))) {
      const msg = 'Please enter a valid payment amount.';
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount < 0) {
      const msg = 'Payment amount cannot be negative.';
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    if (rawAmount <= 0 || rawAmount > billBalance) {
      const msg = `Payment must be between 0.01 and ${formatCurrency(billBalance, activeCurrency)}.`;
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    if (vpMethod === 'bank' && !vpBankId) {
      const msg = 'Please select a bank account (or add one under Cash & Banks first).';
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    const safeDate = resolveTxDate(vpDate);
    if (safeDate > todayIso()) {
      const msg = 'Payment date cannot be in the future.';
      setPayBillError(msg);
      toast.error(msg);
      return;
    }
    setSubmittingPayBill(true);
    try {
      const pay = await payVendorBill(resolvedTenantId, {
        vendorId: selectedBill.vendor_id,
        billId: selectedBill.id,
        paymentDate: safeDate,
        amount: rawAmount,
        paymentMethod: vpMethod,
        bankAccountId: vpMethod === 'bank' ? vpBankId : null,
        reference: vpReference.trim(),
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Vendor payment ${pay.payment_no} recorded.`);
      setPayBillModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to pay vendor bill.';
      setPayBillError(msg);
      toast.error(msg);
    } finally {
      setSubmittingPayBill(false);
    }
  };

  useEffect(() => {
    if (!autoOpenAction) return;
    if (autoOpenAction === 'expense') {
      openExpenseModal();
    } else if (autoOpenAction === 'income') {
      openIncomeModal();
    }
    onAutoOpenHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenAction]);

  return (
    <div className="space-y-6">
      <Tabs
        value={activeTab}
        onValueChange={(v) => handleTabChange(v as CashBankSubTab)}
        className="space-y-4"
      >
        <TabsList className="grid w-full grid-cols-1 sm:grid-cols-3 h-auto">
          <TabsTrigger value="income_expense" className="gap-2 py-2.5 min-h-[44px] md:min-h-[36px]">
            <Receipt className="h-4 w-4" />
            Income &amp; Expenses
          </TabsTrigger>
          <TabsTrigger value="cash_bank" className="gap-2 py-2.5 min-h-[44px] md:min-h-[36px]">
            <Landmark className="h-4 w-4" />
            Cash &amp; Banks
          </TabsTrigger>
          <TabsTrigger value="vendors" className="gap-2 py-2.5 min-h-[44px] md:min-h-[36px]">
            <Building2 className="h-4 w-4" />
            Vendors &amp; Bills
          </TabsTrigger>
        </TabsList>

        {/* ================================================================= */}
        {/* SUB-TAB 1: INCOME & EXPENSES                                      */}
        {/* ================================================================= */}
        <TabsContent value="income_expense" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Income &amp; Expenses</h3>
              <p className="text-xs text-muted-foreground">Non-fee income, campus expenses &amp; approvals</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openIncomeModal}>
                <TrendingUp className="mr-1.5 h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Record Income
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openExpenseModal}>
                <TrendingDown className="mr-1.5 h-4 w-4" />
                Record Expense
              </Button>
            </div>
          </div>

          {/* Executive Summary Strip — Income & Expenses */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Other Income</span>
                <TrendingUp className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="mt-1.5 text-base sm:text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400 truncate">
                {formatCurrency(totalOtherIncome, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">{safeIncomeEntries.length} entries</p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Expenses</span>
                <TrendingDown className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
              </div>
              <p className="mt-1.5 text-base sm:text-lg font-bold tabular-nums text-foreground truncate">
                {formatCurrency(totalNonRejectedExpenses, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">Excl. rejected vouchers</p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Net Flow</span>
                <Scale className="h-3.5 w-3.5 text-muted-foreground" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  netIncomeExpenseFlow >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(netIncomeExpenseFlow, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {netIncomeExpenseFlow >= 0 ? 'Net surplus' : 'Net outflow'}
              </p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Pending Approvals</span>
                <Clock className="h-3.5 w-3.5 text-amber-500" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  pendingExpenses.length > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-muted-foreground'
                }`}
              >
                {pendingExpenses.length}
              </p>
              <p className="text-[11px] text-muted-foreground tabular-nums truncate">
                {pendingExpenses.length > 0
                  ? formatCurrency(pendingExpenseTotal, activeCurrency)
                  : 'All caught up'}
              </p>
            </Card>
          </div>

          {/* Pending Approval Queue — slim 1-line strip when empty, full queue when items await review */}
          {pendingExpenses.length === 0 ? (
            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>No pending approvals — all expenses are up to date</span>
              </div>
              <span className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80">
                Approval limit: {formatCurrency(resolvedBundle?.settings?.expense_approval_threshold ?? 25000, activeCurrency)}
              </span>
            </div>
          ) : (
            <Card>
              <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Clock className="h-4 w-4 text-amber-500" />
                    Pending Approvals
                  </CardTitle>
                  <CardDescription>
                    Over {formatCurrency(resolvedBundle?.settings?.expense_approval_threshold ?? 25000, activeCurrency)} requires approval
                  </CardDescription>
                </div>
                <Badge variant="destructive">
                  {pendingExpenses.length} pending
                </Badge>
              </CardHeader>
              <CardContent>
                {/* Mobile Pending Cards */}
                <div className="md:hidden space-y-2.5">
                  {pendingExpenses.map((exp) => (
                    <div key={exp.id} className="rounded-xl border p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">
                            {exp.expense_no} &bull; {exp.expense_date}
                          </span>
                          <p className="font-semibold text-sm">{exp.title}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {accountMap.get(exp.expense_account_id) || exp.expense_account_id} &bull; {formatPaymentMethod(exp.payment_method)}
                          </p>
                        </div>
                        <span className="font-bold tabular-nums whitespace-nowrap">
                          {formatCurrency(exp.amount, activeCurrency)}
                        </span>
                      </div>
                      {canApproveExpenses ? (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <Button
                            size="sm"
                            className="min-h-[44px] text-xs"
                            disabled={approvingId === exp.id || rejectingId === exp.id}
                            onClick={() => void handleApproveExpense(exp.id)}
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                            {approvingId === exp.id ? 'Approving...' : 'Approve'}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="min-h-[44px] text-xs border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
                            disabled={approvingId === exp.id || rejectingId === exp.id}
                            onClick={() => {
                              setRejectError(null);
                              setRejectTarget(exp);
                              setRejectReason('');
                            }}
                          >
                            <XCircle className="mr-1 h-3.5 w-3.5" />
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground pt-1">Admin / Principal required</p>
                      )}
                    </div>
                  ))}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Voucher</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Paid Via</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pendingExpenses.map((exp) => (
                        <TableRow key={exp.id}>
                          <TableCell className="font-mono text-xs">{exp.expense_no}</TableCell>
                          <TableCell className="whitespace-nowrap">{exp.expense_date}</TableCell>
                          <TableCell className="font-medium">{exp.title}</TableCell>
                          <TableCell className="text-xs">
                            {accountMap.get(exp.expense_account_id) || exp.expense_account_id}
                          </TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{formatPaymentMethod(exp.payment_method)}</TableCell>
                          <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                            {formatCurrency(exp.amount, activeCurrency)}
                          </TableCell>
                          <TableCell className="text-right">
                            {canApproveExpenses ? (
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  className="min-h-[32px] h-8 text-xs"
                                  disabled={approvingId === exp.id || rejectingId === exp.id}
                                  onClick={() => void handleApproveExpense(exp.id)}
                                >
                                  <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                                  {approvingId === exp.id ? 'Approving...' : 'Approve'}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="min-h-[32px] h-8 text-xs border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
                                  disabled={approvingId === exp.id || rejectingId === exp.id}
                                  onClick={() => {
                                    setRejectError(null);
                                    setRejectTarget(exp);
                                    setRejectReason('');
                                  }}
                                >
                                  <XCircle className="mr-1 h-3.5 w-3.5" />
                                  Reject
                                </Button>
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">Admin / Principal Required</span>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Clean Search & Status Filter Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={ieSearch}
                onChange={(e) => setIeSearch(e.target.value)}
                placeholder="Search title, voucher #, category, payer, date..."
                className="pl-9 min-h-[42px] sm:min-h-[36px] text-xs"
              />
            </div>
            <div
              role="tablist"
              aria-label="Filter expenses by status"
              className="flex flex-wrap items-center gap-1.5"
            >
              {(['all', 'approved', 'pending', 'rejected'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  role="tab"
                  aria-selected={ieStatusFilter === st}
                  onClick={() => setIeStatusFilter(st)}
                  className={`px-3 min-h-[36px] sm:min-h-[32px] rounded-lg text-xs font-semibold capitalize transition-colors ${
                    ieStatusFilter === st
                      ? 'bg-slate-900 text-white dark:bg-emerald-600 dark:text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Full-Width Stacked Tables — Expenses First, Other Income Second */}
          <div className="space-y-5">
            {/* Expenses (Full Width) */}
            <Card>
              <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="text-base flex items-center gap-2">
                    Expenses
                    <Badge variant="secondary" className="text-[11px] font-semibold tabular-nums">
                      {filteredExpenseEntries.length}
                    </Badge>
                  </CardTitle>
                </div>
                <Button size="sm" className="min-h-[36px] h-8 text-xs shrink-0" onClick={openExpenseModal}>
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add Expense
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="md:hidden space-y-2">
                  {filteredExpenseEntries.length === 0 ? (
                    <div className="py-6 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">
                        {ieSearch || ieStatusFilter !== 'all'
                          ? 'No expenses match your filter.'
                          : 'No expenses recorded yet.'}
                      </p>
                      {!ieSearch && ieStatusFilter === 'all' && (
                        <Button size="sm" className="min-h-[40px] text-xs" onClick={openExpenseModal}>
                          <Plus className="mr-1 h-3.5 w-3.5" />
                          Record Expense
                        </Button>
                      )}
                    </div>
                  ) : (
                    visibleExpenses.map((exp) => {
                      const isPreLaunch = Boolean(exp.expense_date && exp.expense_date < resolvedLaunchDate);
                      return (
                        <div key={exp.id} className="rounded-xl border p-3 space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-[11px] text-muted-foreground">{exp.expense_no}</span>
                                <span className="text-[11px] text-muted-foreground">&bull; {exp.expense_date}</span>
                                {isPreLaunch && (
                                  <Badge variant="outline" className="text-[10px] py-0 px-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                                    Pre-launch
                                  </Badge>
                                )}
                              </div>
                              <p className="font-semibold text-sm mt-0.5">{exp.title}</p>
                              <p className="text-[11px] text-muted-foreground truncate">
                                {accountMap.get(exp.expense_account_id) || exp.expense_account_id} &bull; {formatPaymentMethod(exp.payment_method)}
                              </p>
                            </div>
                            <span className="font-bold tabular-nums whitespace-nowrap text-rose-600 dark:text-rose-400">
                              {formatCurrency(exp.amount, activeCurrency)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {approvalBadge(exp.approval_status)}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Voucher</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead>Paid Via</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredExpenseEntries.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={7} className="py-6 text-center space-y-2">
                            <p className="text-muted-foreground text-xs">
                              {ieSearch || ieStatusFilter !== 'all'
                                ? 'No expenses match your filter.'
                                : 'No expenses recorded yet.'}
                            </p>
                            {!ieSearch && ieStatusFilter === 'all' && (
                              <Button size="sm" className="h-8 text-xs" onClick={openExpenseModal}>
                                <Plus className="mr-1 h-3.5 w-3.5" />
                                Record Expense
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ) : (
                        visibleExpenses.map((exp) => {
                          const isPreLaunch = Boolean(exp.expense_date && exp.expense_date < resolvedLaunchDate);
                          return (
                            <TableRow key={exp.id}>
                              <TableCell className="font-mono text-xs">{exp.expense_no}</TableCell>
                              <TableCell className="text-xs whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span>{exp.expense_date}</span>
                                  {isPreLaunch && (
                                    <Badge variant="outline" className="text-[10px] py-0 px-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                                      Pre-launch
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-xs">
                                {accountMap.get(exp.expense_account_id) || exp.expense_account_id}
                              </TableCell>
                              <TableCell className="text-xs font-medium">
                                {exp.title}
                                {exp.description && (
                                  <span className="block text-[11px] font-normal text-muted-foreground truncate max-w-[260px]">
                                    {exp.description}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="text-xs whitespace-nowrap">{formatPaymentMethod(exp.payment_method)}</TableCell>
                              <TableCell className="text-right font-semibold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                                {formatCurrency(exp.amount, activeCurrency)}
                              </TableCell>
                              <TableCell>{approvalBadge(exp.approval_status)}</TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
                {filteredExpenseEntries.length > 25 && (
                  <div className="flex justify-center">
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs"
                      onClick={() => setShowAllExpenses((prev) => !prev)}
                    >
                      {showAllExpenses
                        ? 'Show Latest 25'
                        : `Show All (${filteredExpenseEntries.length})`}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Other Income (Full Width) */}
            <Card>
              <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
                <div className="min-w-0">
                  <CardTitle className="text-base flex items-center gap-2">
                    Other Income
                    <Badge variant="secondary" className="text-[11px] font-semibold tabular-nums">
                      {filteredIncomeEntries.length}
                    </Badge>
                  </CardTitle>
                </div>
                <Button variant="outline" size="sm" className="min-h-[36px] h-8 text-xs shrink-0" onClick={openIncomeModal}>
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add Income
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="md:hidden space-y-2">
                  {filteredIncomeEntries.length === 0 ? (
                    <div className="py-6 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">
                        {ieSearch ? 'No income entries match your search.' : 'No other income entries recorded yet.'}
                      </p>
                      {!ieSearch && (
                        <Button variant="outline" size="sm" className="min-h-[40px] text-xs" onClick={openIncomeModal}>
                          <Plus className="mr-1 h-3.5 w-3.5" />
                          Record Income
                        </Button>
                      )}
                    </div>
                  ) : (
                    visibleIncomes.map((inc) => {
                      const isPreLaunch = Boolean(inc.income_date && inc.income_date < resolvedLaunchDate);
                      return (
                        <div key={inc.id} className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px] text-muted-foreground">{inc.income_no}</span>
                              <span className="text-[11px] text-muted-foreground">&bull; {inc.income_date}</span>
                              {isPreLaunch && (
                                <Badge variant="outline" className="text-[10px] py-0 px-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                                  Pre-launch
                                </Badge>
                              )}
                            </div>
                            <p className="font-semibold text-sm truncate mt-0.5">{inc.payer_name}</p>
                            <p className="text-[11px] text-muted-foreground truncate">
                              {accountMap.get(inc.income_account_id) || inc.income_account_id} &bull; {formatPaymentMethod(inc.payment_method)}
                            </p>
                          </div>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatCurrency(inc.amount, activeCurrency)}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Voucher</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Payer</TableHead>
                        <TableHead>Received In</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredIncomeEntries.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={6} className="py-6 text-center space-y-2">
                            <p className="text-muted-foreground text-xs">
                              {ieSearch ? 'No income entries match your search.' : 'No other income entries recorded yet.'}
                            </p>
                            {!ieSearch && (
                              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={openIncomeModal}>
                                <Plus className="mr-1 h-3.5 w-3.5" />
                                Record Income
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ) : (
                        visibleIncomes.map((inc) => {
                          const isPreLaunch = Boolean(inc.income_date && inc.income_date < resolvedLaunchDate);
                          return (
                            <TableRow key={inc.id}>
                              <TableCell className="font-mono text-xs">{inc.income_no}</TableCell>
                              <TableCell className="text-xs whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span>{inc.income_date}</span>
                                  {isPreLaunch && (
                                    <Badge variant="outline" className="text-[10px] py-0 px-1.5 border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
                                      Pre-launch
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-xs">
                                {accountMap.get(inc.income_account_id) || inc.income_account_id}
                              </TableCell>
                              <TableCell className="text-xs font-medium">{inc.payer_name}</TableCell>
                              <TableCell className="text-xs whitespace-nowrap">{formatPaymentMethod(inc.payment_method)}</TableCell>
                              <TableCell className="text-right font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                                {formatCurrency(inc.amount, activeCurrency)}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
                {filteredIncomeEntries.length > 25 && (
                  <div className="flex justify-center">
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs"
                      onClick={() => setShowAllIncomes((prev) => !prev)}
                    >
                      {showAllIncomes
                        ? 'Show Latest 25'
                        : `Show All (${filteredIncomeEntries.length})`}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ================================================================= */}
        {/* SUB-TAB 2: CASH & BANK RECONCILIATION                             */}
        {/* ================================================================= */}
        <TabsContent value="cash_bank" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Cash &amp; Banks</h3>
              <p className="text-xs text-muted-foreground">Cash box, bank balances, transfers &amp; reconciliation</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openAddBankModal}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add Bank
              </Button>
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openContraModal}>
                <ArrowLeftRight className="mr-1.5 h-4 w-4" />
                Transfer Funds
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => openReconModal()}>
                <Scale className="mr-1.5 h-4 w-4" />
                Reconcile
              </Button>
            </div>
          </div>

          {/* Executive Summary Strip — Cash & Banks */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Cash in Hand</span>
                <Wallet className="h-3.5 w-3.5 text-muted-foreground" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  cashInHandBalance < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'
                }`}
              >
                {formatCurrency(cashInHandBalance, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">GL 1110 balance</p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Total Bank Balance</span>
                <Landmark className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  totalBankBookBalance < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'
                }`}
              >
                {formatCurrency(totalBankBookBalance, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {activeBankAccounts.length} active {activeBankAccounts.length === 1 ? 'bank' : 'banks'}
              </p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Combined Liquidity</span>
                <DollarSign className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  totalLiquidity < 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {formatCurrency(totalLiquidity, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {totalLiquidity < 0 ? 'Overdraft alert' : 'Cash + Bank book'}
              </p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Unreconciled</span>
                <Scale className="h-3.5 w-3.5 text-amber-500" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  unreconciledTxCount > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {unreconciledTxCount}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {unreconciledTxCount > 0 ? 'Transactions pending' : 'All matched'}
              </p>
            </Card>
          </div>

          {/* Bank Accounts Table */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Bank Accounts</CardTitle>
            </CardHeader>
            <CardContent>
              {/* Mobile Bank Accounts Cards */}
              <div className="md:hidden space-y-2.5">
                {safeBankAccounts.length === 0 ? (
                  <div className="py-5 text-center space-y-2">
                    <p className="text-xs text-muted-foreground">
                      No bank accounts configured yet.
                    </p>
                    <Button variant="outline" size="sm" className="min-h-[40px] text-xs" onClick={openAddBankModal}>
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      Add Bank
                    </Button>
                  </div>
                ) : (
                  safeBankAccounts.map((bk) => {
                    const bookBal = computeBookBalanceForBank(bk.id);
                    return (
                      <div key={bk.id} className="rounded-xl border p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold">
                              {bk.bank_name}{' '}
                              {bk.is_default && (
                                <Badge variant="secondary" className="ml-1 text-[10px]">
                                  Default
                                </Badge>
                              )}
                            </div>
                            <p className="text-muted-foreground">{bk.account_name}</p>
                            <p className="font-mono text-[11px] text-muted-foreground">
                              {bk.account_number}
                              {bk.iban ? ` (${bk.iban})` : ''}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-[10px] text-muted-foreground block">Book Balance</span>
                            <span
                              className={`font-bold tabular-nums whitespace-nowrap ${
                                bookBal < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatCurrency(bookBal, activeCurrency)}
                            </span>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full min-h-[44px] text-xs"
                          onClick={() => openReconModal(bk.id)}
                        >
                          <Scale className="mr-1.5 h-3.5 w-3.5" /> Reconcile
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Bank Name</TableHead>
                      <TableHead>Account Title</TableHead>
                      <TableHead>Account No / IBAN</TableHead>
                      <TableHead className="text-right">Opening Balance</TableHead>
                      <TableHead className="text-right">Computed Book Balance</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {safeBankAccounts.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-6 text-center space-y-2">
                          <p className="text-muted-foreground text-xs">No bank accounts configured yet.</p>
                          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={openAddBankModal}>
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add Bank
                          </Button>
                        </TableCell>
                      </TableRow>
                    ) : (
                      safeBankAccounts.map((bk) => {
                        const bookBal = computeBookBalanceForBank(bk.id);
                        return (
                          <TableRow key={bk.id}>
                            <TableCell className="font-medium">
                              {bk.bank_name}{' '}
                              {bk.is_default && (
                                <Badge variant="secondary" className="ml-1 text-[10px]">
                                  Default
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell>{bk.account_name}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {bk.account_number}
                              {bk.iban ? ` (${bk.iban})` : ''}
                            </TableCell>
                            <TableCell className="text-right tabular-nums whitespace-nowrap">
                              {formatCurrency(bk.opening_balance, activeCurrency)}
                            </TableCell>
                            <TableCell
                              className={`text-right font-semibold tabular-nums whitespace-nowrap ${
                                bookBal < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatCurrency(bookBal, activeCurrency)}
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                className="min-h-[32px] h-8 text-xs"
                                onClick={() => openReconModal(bk.id)}
                              >
                                Reconcile
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Bank Transactions */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Bank Transactions</CardTitle>
              </CardHeader>
              <CardContent>
                {/* Mobile Bank Transactions Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeBankTransactions.length === 0 ? (
                    <div className="py-5 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">No bank transactions recorded.</p>
                      {activeBankAccounts.length > 0 && (
                        <Button variant="outline" size="sm" className="min-h-[40px] text-xs" onClick={openContraModal}>
                          <ArrowLeftRight className="mr-1 h-3.5 w-3.5" />
                          Transfer Funds
                        </Button>
                      )}
                    </div>
                  ) : (
                    safeBankTransactions.slice(0, 20).map((tx) => {
                      const inflow = isBankInflow(tx.tx_type);
                      return (
                        <div key={tx.id} className="rounded-xl border p-3 space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground block">
                                {tx.tx_date} &bull; <span className="capitalize">{(tx.tx_type ?? '').replace(/_/g, ' ')}</span>
                              </span>
                              <p className="font-medium break-words">{tx.description || '—'}</p>
                            </div>
                            <span
                              className={`font-semibold font-mono tabular-nums whitespace-nowrap shrink-0 ${
                                inflow
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {inflow ? '+' : '−'}
                              {formatCurrency(Math.abs(parseSignedMoney(tx.amount)), activeCurrency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between pt-1">
                            {tx.is_reconciled ? (
                              <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 text-[10px]">
                                Reconciled
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px]">
                                Pending
                              </Badge>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead>Reconciled</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeBankTransactions.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center space-y-2">
                            <p className="text-muted-foreground text-xs">No bank transactions recorded.</p>
                            {activeBankAccounts.length > 0 && (
                              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={openContraModal}>
                                <ArrowLeftRight className="mr-1 h-3.5 w-3.5" />
                                Transfer Funds
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeBankTransactions.slice(0, 20).map((tx) => {
                          const inflow = isBankInflow(tx.tx_type);
                          return (
                            <TableRow key={tx.id}>
                              <TableCell className="text-xs whitespace-nowrap">{tx.tx_date}</TableCell>
                              <TableCell className="capitalize text-xs whitespace-nowrap">{(tx.tx_type ?? '').replace(/_/g, ' ')}</TableCell>
                              <TableCell className="text-xs">{tx.description}</TableCell>
                              <TableCell
                                className={`text-right font-medium tabular-nums whitespace-nowrap ${
                                  inflow
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {inflow ? '+' : '−'}
                                {formatCurrency(Math.abs(parseSignedMoney(tx.amount)), activeCurrency)}
                              </TableCell>
                              <TableCell>
                                {tx.is_reconciled ? (
                                  <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 text-[10px]">
                                    Yes
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="text-[10px]">
                                    Pending
                                  </Badge>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Completed Bank Reconciliations */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Reconciliation History</CardTitle>
              </CardHeader>
              <CardContent>
                {/* Mobile Reconciliation History Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeBankReconciliations.length === 0 ? (
                    <div className="py-5 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">No bank reconciliations completed yet.</p>
                      {activeBankAccounts.length > 0 && (
                        <Button variant="outline" size="sm" className="min-h-[40px] text-xs" onClick={() => openReconModal()}>
                          <Scale className="mr-1 h-3.5 w-3.5" />
                          Reconcile
                        </Button>
                      )}
                    </div>
                  ) : (
                    safeBankReconciliations.map((rec) => (
                      <div key={rec.id} className="rounded-xl border p-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold">{rec.statement_date}</span>
                          <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 text-[10px]">
                            {rec.status}
                          </Badge>
                        </div>
                        <div className="space-y-1 pt-1.5 border-t tabular-nums text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Statement Balance</span>
                            <span className="font-mono font-medium">{formatCurrency(rec.statement_ending_balance, activeCurrency)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Book Balance</span>
                            <span className="font-mono font-medium">{formatCurrency(rec.book_balance, activeCurrency)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Difference</span>
                            <span
                              className={`font-mono font-semibold ${
                                rec.difference === 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {formatCurrency(rec.difference, activeCurrency)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Statement Date</TableHead>
                        <TableHead className="text-right">Statement Bal</TableHead>
                        <TableHead className="text-right">Book Bal</TableHead>
                        <TableHead className="text-right">Difference</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeBankReconciliations.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center space-y-2">
                            <p className="text-muted-foreground text-xs">No bank reconciliations completed yet.</p>
                            {activeBankAccounts.length > 0 && (
                              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => openReconModal()}>
                                <Scale className="mr-1 h-3.5 w-3.5" />
                                Reconcile
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeBankReconciliations.map((rec) => (
                          <TableRow key={rec.id}>
                            <TableCell className="text-xs whitespace-nowrap">{rec.statement_date}</TableCell>
                            <TableCell className="text-right text-xs tabular-nums whitespace-nowrap">
                              {formatCurrency(rec.statement_ending_balance, activeCurrency)}
                            </TableCell>
                            <TableCell className="text-right text-xs tabular-nums whitespace-nowrap">
                              {formatCurrency(rec.book_balance, activeCurrency)}
                            </TableCell>
                            <TableCell
                              className={`text-right text-xs font-semibold tabular-nums whitespace-nowrap ${
                                rec.difference === 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                              }`}
                            >
                              {formatCurrency(rec.difference, activeCurrency)}
                            </TableCell>
                            <TableCell>
                              <Badge className="bg-emerald-600 text-white hover:bg-emerald-600 text-[10px]">
                                {rec.status}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ================================================================= */}
        {/* SUB-TAB 3: VENDORS & ACCOUNTS PAYABLE                             */}
        {/* ================================================================= */}
        <TabsContent value="vendors" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Vendors &amp; Bills</h3>
              <p className="text-xs text-muted-foreground">Supplier accounts, unpaid bills &amp; payments</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openVendorModal}>
                <UserPlus className="mr-1.5 h-4 w-4" />
                Add Vendor
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openBillModal}>
                <FilePlus2 className="mr-1.5 h-4 w-4" />
                Record Bill
              </Button>
            </div>
          </div>

          {/* Executive Summary Strip — Vendors & Payables */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Total Payables</span>
                <Receipt className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  totalVendorPayables > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {formatCurrency(totalVendorPayables, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {totalVendorPayables > 0 ? 'Unpaid bill balances' : 'No dues pending'}
              </p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Open Bills</span>
                <Clock className="h-3.5 w-3.5 text-amber-500" />
              </div>
              <p
                className={`mt-1.5 text-base sm:text-lg font-bold tabular-nums truncate ${
                  overdueBillCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'
                }`}
              >
                {openVendorBills.length}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {overdueBillCount > 0 ? `${overdueBillCount} overdue` : 'None overdue'}
              </p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Paid to Vendors</span>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="mt-1.5 text-base sm:text-lg font-bold tabular-nums text-foreground truncate">
                {formatCurrency(totalVendorPayments, activeCurrency)}
              </p>
              <p className="text-[11px] text-muted-foreground">{safeVendorPayments.length} payments</p>
            </Card>
            <Card className="p-3.5 sm:p-4 min-w-0 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Vendors</span>
                <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              </div>
              <p className="mt-1.5 text-base sm:text-lg font-bold tabular-nums text-foreground truncate">
                {safeVendors.length}
              </p>
              <p className="text-[11px] text-muted-foreground">Registered suppliers</p>
            </Card>
          </div>

          {/* Vendor Bills Table */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Vendor Bills</CardTitle>
            </CardHeader>
            <CardContent>
              {/* Mobile Vendor Bills Cards */}
              <div className="md:hidden space-y-2.5">
                {safeVendorBills.length === 0 ? (
                  <div className="py-5 text-center space-y-2">
                    <p className="text-xs text-muted-foreground">No vendor bills created yet.</p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-[40px] text-xs"
                      onClick={safeVendors.length === 0 ? openVendorModal : openBillModal}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      {safeVendors.length === 0 ? 'Add Vendor' : 'Record Bill'}
                    </Button>
                  </div>
                ) : (
                  safeVendorBills.map((bill) => {
                    const isOverdue =
                      bill.balance_amount > 0 &&
                      bill.status !== 'cancelled' &&
                      isValidIsoDate(bill.due_date) &&
                      bill.due_date < todayStr;
                    return (
                      <div key={bill.id} className="rounded-xl border p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono font-semibold block">{bill.bill_no}</span>
                            <p className="font-medium break-words">{vendorMap.get(bill.vendor_id) || bill.vendor_id}</p>
                            <p className="text-[11px] text-muted-foreground">
                              {bill.bill_date} &rarr; {bill.due_date}
                              {isOverdue && (
                                <span className="ml-1.5 font-semibold text-rose-600 dark:text-rose-400">
                                  Overdue
                                </span>
                              )}
                            </p>
                          </div>
                          {billStatusBadge(bill.status)}
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1.5 border-t tabular-nums">
                          <span className="text-muted-foreground">
                            Total: <strong className="text-foreground whitespace-nowrap">{formatCurrency(bill.total_amount, activeCurrency)}</strong>
                          </span>
                          <span
                            className={`font-bold whitespace-nowrap ${
                              bill.balance_amount > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            Bal: {formatCurrency(bill.balance_amount, activeCurrency)}
                          </span>
                        </div>
                        {bill.balance_amount > 0 && bill.status !== 'cancelled' && (
                          <Button
                            size="sm"
                            className="w-full min-h-[44px] text-xs"
                            onClick={() => openPayBillModal(bill)}
                          >
                            <DollarSign className="mr-1 h-3.5 w-3.5" />
                            Pay Bill
                          </Button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Bill No</TableHead>
                      <TableHead>Vendor</TableHead>
                      <TableHead>Expense Head</TableHead>
                      <TableHead>Bill / Due Date</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {safeVendorBills.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="py-6 text-center space-y-2">
                          <p className="text-muted-foreground text-xs">No vendor bills created yet.</p>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs"
                            onClick={safeVendors.length === 0 ? openVendorModal : openBillModal}
                          >
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            {safeVendors.length === 0 ? 'Add Vendor' : 'Record Bill'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ) : (
                      safeVendorBills.map((bill) => {
                        const isOverdue =
                          bill.balance_amount > 0 &&
                          bill.status !== 'cancelled' &&
                          isValidIsoDate(bill.due_date) &&
                          bill.due_date < todayStr;
                        return (
                          <TableRow key={bill.id}>
                            <TableCell className="font-mono text-xs font-medium">{bill.bill_no}</TableCell>
                            <TableCell className="font-medium">
                              {vendorMap.get(bill.vendor_id) || bill.vendor_id}
                            </TableCell>
                            <TableCell className="text-xs">
                              {accountMap.get(bill.expense_account_id) || bill.expense_account_id}
                            </TableCell>
                            <TableCell className="text-xs whitespace-nowrap">
                              {bill.bill_date} → {bill.due_date}
                              {isOverdue && (
                                <Badge variant="destructive" className="ml-1.5 text-[10px]">
                                  Overdue
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums whitespace-nowrap">
                              {formatCurrency(bill.total_amount, activeCurrency)}
                            </TableCell>
                            <TableCell
                              className={`text-right font-semibold tabular-nums whitespace-nowrap ${
                                bill.balance_amount > 0 ? 'text-rose-600 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatCurrency(bill.balance_amount, activeCurrency)}
                            </TableCell>
                            <TableCell>{billStatusBadge(bill.status)}</TableCell>
                            <TableCell className="text-right">
                              {bill.balance_amount > 0 && bill.status !== 'cancelled' ? (
                                <Button
                                  size="sm"
                                  className="min-h-[32px] h-8 text-xs"
                                  onClick={() => openPayBillModal(bill)}
                                >
                                  <DollarSign className="mr-1 h-3.5 w-3.5" />
                                  Pay Bill
                                </Button>
                              ) : (
                                <span className="text-xs text-muted-foreground">Settled</span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Vendors Directory */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Vendors ({safeVendors.length})</CardTitle>
              </CardHeader>
              <CardContent>
                {/* Mobile Vendors Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeVendors.length === 0 ? (
                    <div className="py-5 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">No vendors registered.</p>
                      <Button variant="outline" size="sm" className="min-h-[40px] text-xs" onClick={openVendorModal}>
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Add Vendor
                      </Button>
                    </div>
                  ) : (
                    safeVendors.map((v) => {
                      const openBal = vendorOpenBalanceMap.get(v.id) ?? 0;
                      return (
                        <div key={v.id} className="rounded-xl border p-3 space-y-1 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground block">
                                {v.vendor_code}
                              </span>
                              <p className="font-semibold text-sm">{v.name}</p>
                            </div>
                            <Badge variant="outline" className="text-[10px] shrink-0">
                              {v.category}
                            </Badge>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {v.phone ? formatPkPhone(v.phone) : '—'}
                            </span>
                            {openBal > 0 && (
                              <span className="font-semibold text-[11px] text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                                Due: {formatCurrency(openBal, activeCurrency)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Vendor Name</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Phone</TableHead>
                        <TableHead className="text-right">Open Due</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeVendors.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center space-y-2">
                            <p className="text-muted-foreground text-xs">No vendors registered.</p>
                            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={openVendorModal}>
                              <Plus className="mr-1 h-3.5 w-3.5" />
                              Add Vendor
                            </Button>
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeVendors.map((v) => {
                          const openBal = vendorOpenBalanceMap.get(v.id) ?? 0;
                          return (
                            <TableRow key={v.id}>
                              <TableCell className="font-mono text-xs">{v.vendor_code}</TableCell>
                              <TableCell className="font-medium">{v.name}</TableCell>
                              <TableCell className="text-xs">{v.category}</TableCell>
                              <TableCell className="font-mono text-xs whitespace-nowrap">
                                {v.phone ? formatPkPhone(v.phone) : '—'}
                              </TableCell>
                              <TableCell
                                className={`text-right text-xs font-semibold tabular-nums whitespace-nowrap ${
                                  openBal > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'
                                }`}
                              >
                                {openBal > 0 ? formatCurrency(openBal, activeCurrency) : '—'}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Recent Vendor Payments */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Vendor Payments</CardTitle>
              </CardHeader>
              <CardContent>
                {/* Mobile Vendor Payments Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeVendorPayments.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">
                      No vendor payments recorded.
                    </p>
                  ) : (
                    safeVendorPayments.slice(0, 20).map((vp) => (
                      <div key={vp.id} className="rounded-xl border p-3 flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">
                            {vp.payment_no} &bull; {vp.payment_date}
                          </span>
                          <p className="font-medium truncate">
                            {vendorMap.get(vp.vendor_id) || vp.vendor_id}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {formatPaymentMethod(vp.payment_method)}
                            {vp.reference ? ` • ${vp.reference}` : ''}
                          </p>
                        </div>
                        <span className="font-semibold font-mono tabular-nums whitespace-nowrap shrink-0">
                          {formatCurrency(vp.amount, activeCurrency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Payment No</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Vendor</TableHead>
                        <TableHead>Method</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeVendorPayments.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                            No vendor payments recorded.
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeVendorPayments.slice(0, 20).map((vp) => (
                          <TableRow key={vp.id}>
                            <TableCell className="font-mono text-xs">{vp.payment_no}</TableCell>
                            <TableCell className="text-xs whitespace-nowrap">{vp.payment_date}</TableCell>
                            <TableCell className="text-xs">
                              {vendorMap.get(vp.vendor_id) || vp.vendor_id}
                            </TableCell>
                            <TableCell className="text-xs whitespace-nowrap">{formatPaymentMethod(vp.payment_method)}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                              {formatCurrency(vp.amount, activeCurrency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* =================================================================== */}
      {/* MODALS                                                              */}
      {/* =================================================================== */}

      {/* Record Other Income Modal */}
      <Dialog open={incomeModalOpen} onOpenChange={(open) => { if (!submittingIncome) setIncomeModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record Other Income</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleRecordIncome} className="space-y-4">
            {renderInlineError(incomeError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="inc-date">Date</Label>
                <Input id="inc-date" type="date" max={todayStr} value={incDate} onChange={(e) => setIncDate(e.target.value)} required />
                {incDate && incDate < resolvedLaunchDate && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Pre-launch date (before {resolvedLaunchDate}) — shown with Pre-launch badge.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inc-amt">Amount ({activeCurrency})</Label>
                <Input
                  id="inc-amt"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={incAmount}
                  onChange={(e) => setIncAmount(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inc-head">Category</Label>
              <Select value={incAccountId || undefined} onValueChange={setIncAccountId}>
                <SelectTrigger id="inc-head">
                  <SelectValue placeholder="Select income head" />
                </SelectTrigger>
                <SelectContent>
                  {incomeAccounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.code} — {acc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="inc-payer">Payer Name</Label>
                <Input
                  id="inc-payer"
                  placeholder="Donor / Payer"
                  value={incPayerName}
                  onChange={(e) => setIncPayerName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inc-method">Method</Label>
                <Select value={incMethod} onValueChange={(v) => setIncMethod(v as 'cash' | 'bank')}>
                  <SelectTrigger id="inc-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash Box</SelectItem>
                    <SelectItem value="bank">Bank Deposit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {incMethod === 'bank' && (
              <div className="space-y-1.5">
                <Label htmlFor="inc-bank">Bank Account</Label>
                <Select value={incBankId || undefined} onValueChange={setIncBankId} disabled={activeBankAccounts.length === 0}>
                  <SelectTrigger id="inc-bank">
                    <SelectValue placeholder={activeBankAccounts.length === 0 ? 'No active bank accounts' : 'Select bank account'} />
                  </SelectTrigger>
                  <SelectContent>
                    {activeBankAccounts.map((bk) => (
                      <SelectItem key={bk.id} value={bk.id}>
                        {bk.bank_name} — {bk.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="inc-desc">Description</Label>
              <Input
                id="inc-desc"
                placeholder="Details of receipt"
                value={incDescription}
                onChange={(e) => setIncDescription(e.target.value)}
              />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingIncome} onClick={() => setIncomeModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingIncome || incomeAccounts.length === 0}>
                {submittingIncome ? 'Saving...' : 'Record Income'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record Expense Modal */}
      <Dialog open={expenseModalOpen} onOpenChange={(open) => { if (!submittingExpense) setExpenseModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record Expense</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleRecordExpense} className="space-y-4">
            {renderInlineError(expenseError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="exp-date">Date</Label>
                <Input id="exp-date" type="date" max={todayStr} value={expDate} onChange={(e) => setExpDate(e.target.value)} required />
                {expDate && expDate < resolvedLaunchDate && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    Pre-launch date (before {resolvedLaunchDate}) — shown with Pre-launch badge.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="exp-amt">Amount ({activeCurrency})</Label>
                <Input
                  id="exp-amt"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-head">Category</Label>
              <Select value={expAccountId || undefined} onValueChange={setExpAccountId}>
                <SelectTrigger id="exp-head">
                  <SelectValue placeholder="Select expense head" />
                </SelectTrigger>
                <SelectContent>
                  {expenseAccounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.code} — {acc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-title">Expense Title</Label>
              <Input
                id="exp-title"
                placeholder="e.g., Campus Electricity Bill Dec"
                value={expTitle}
                onChange={(e) => setExpTitle(e.target.value)}
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="exp-method">Paid From</Label>
                <Select value={expMethod} onValueChange={(v) => setExpMethod(v as ExpensePaymentMethod)}>
                  <SelectTrigger id="exp-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash Box</SelectItem>
                    <SelectItem value="bank">Bank Deposit</SelectItem>
                    <SelectItem value="payable">Pay Later (Unpaid)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="exp-vendor">Vendor (Optional)</Label>
                <Select value={expVendorId} onValueChange={setExpVendorId}>
                  <SelectTrigger id="exp-vendor">
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None</SelectItem>
                    {safeVendors.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {expMethod === 'bank' && (
              <div className="space-y-1.5">
                <Label htmlFor="exp-bank">Bank Account</Label>
                <Select value={expBankId || undefined} onValueChange={setExpBankId} disabled={activeBankAccounts.length === 0}>
                  <SelectTrigger id="exp-bank">
                    <SelectValue placeholder={activeBankAccounts.length === 0 ? 'No active bank accounts' : 'Select bank account'} />
                  </SelectTrigger>
                  <SelectContent>
                    {activeBankAccounts.map((bk) => (
                      <SelectItem key={bk.id} value={bk.id}>
                        {bk.bank_name} — {bk.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="exp-desc">Notes / Description</Label>
              <Input
                id="exp-desc"
                placeholder="Optional voucher details"
                value={expDescription}
                onChange={(e) => setExpDescription(e.target.value)}
              />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingExpense} onClick={() => setExpenseModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingExpense || expenseAccounts.length === 0}>
                {submittingExpense ? 'Posting...' : 'Record Expense'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Bank Account Modal */}
      <Dialog open={bankModalOpen} onOpenChange={(open) => { if (!submittingBank) setBankModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add Bank Account</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateBank} className="space-y-4">
            {renderInlineError(bankError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="bk-bank">Bank Name</Label>
                <Input
                  id="bk-bank"
                  placeholder="e.g., Meezan Bank"
                  value={bkBankName}
                  onChange={(e) => setBkBankName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bk-name">Account Title</Label>
                <Input
                  id="bk-name"
                  placeholder="e.g., Main School Account"
                  value={bkAccountName}
                  onChange={(e) => setBkAccountName(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="bk-num">Account Number</Label>
                <Input
                  id="bk-num"
                  value={bkAccountNumber}
                  onChange={(e) => setBkAccountNumber(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bk-iban">IBAN (Optional)</Label>
                <Input id="bk-iban" value={bkIban} onChange={(e) => setBkIban(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="bk-coa">Linked COA Head</Label>
                <Select value={bkCoaId || undefined} onValueChange={setBkCoaId}>
                  <SelectTrigger id="bk-coa">
                    <SelectValue placeholder="1120 Bank Account" />
                  </SelectTrigger>
                  <SelectContent>
                    {bankCoaAccounts.map((acc) => (
                      <SelectItem key={acc.id} value={acc.id}>
                        {acc.code} — {acc.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bk-open">Opening Balance</Label>
                <Input
                  id="bk-open"
                  type="number"
                  min="0"
                  step="0.01"
                  value={bkOpeningBal}
                  onChange={(e) => setBkOpeningBal(e.target.value)}
                />
              </div>
            </div>
            <div className="flex items-center space-x-2">
              <Checkbox
                id="bk-def"
                checked={bkIsDefault}
                onCheckedChange={(c) => setBkIsDefault(Boolean(c))}
              />
              <Label htmlFor="bk-def" className="text-sm font-normal cursor-pointer">
                Set as default bank account
              </Label>
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingBank} onClick={() => setBankModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingBank}>
                {submittingBank ? 'Saving...' : 'Create Bank Account'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cash <-> Bank Contra Transfer Modal */}
      <Dialog open={contraModalOpen} onOpenChange={(open) => { if (!submittingContra) setContraModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Cash &amp; Bank Transfer</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleContraSubmit} className="space-y-4">
            {renderInlineError(contraError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ct-dir">Transfer Direction</Label>
                <Select
                  value={ctDirection}
                  onValueChange={(v) => setCtDirection(v as 'cash_to_bank' | 'bank_to_cash')}
                >
                  <SelectTrigger id="ct-dir">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash_to_bank">Cash Box → Bank (Deposit)</SelectItem>
                    <SelectItem value="bank_to_cash">Bank → Cash Box (Withdrawal)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ct-bank">Bank Account</Label>
                <Select value={ctBankId || undefined} onValueChange={setCtBankId}>
                  <SelectTrigger id="ct-bank">
                    <SelectValue placeholder="Select bank account" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeBankAccounts.map((bk) => (
                      <SelectItem key={bk.id} value={bk.id}>
                        {bk.bank_name} — {bk.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ct-date">Date</Label>
                <Input id="ct-date" type="date" max={todayStr} value={ctDate} onChange={(e) => setCtDate(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ct-amt">Amount ({activeCurrency})</Label>
                <Input
                  id="ct-amt"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={ctAmount}
                  onChange={(e) => setCtAmount(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-ref">Reference / Slip No</Label>
              <Input id="ct-ref" value={ctReference} onChange={(e) => setCtReference(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ct-desc">Description</Label>
              <Input
                id="ct-desc"
                placeholder="Optional memo"
                value={ctDescription}
                onChange={(e) => setCtDescription(e.target.value)}
              />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingContra} onClick={() => setContraModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingContra}>
                {submittingContra ? 'Posting...' : 'Transfer Funds'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bank Reconciliation Modal */}
      <Dialog open={reconModalOpen} onOpenChange={(open) => { if (!submittingRecon) setReconModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Reconcile Bank Statement</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCompleteRecon} className="space-y-4">
            {renderInlineError(reconError)}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rc-bank">Bank Account</Label>
                <Select
                  value={rcBankId || undefined}
                  onValueChange={(val) => {
                    setRcBankId(val);
                    const b = computeBookBalanceForBank(val);
                    setRcBookBal(String(b));
                    setRcStatementBal(String(b));
                    setRcSelectedTxIds(
                      safeBankTransactions
                        .filter((t) => t.bank_account_id === val && !t.is_reconciled)
                        .map((t) => t.id)
                    );
                  }}
                >
                  <SelectTrigger id="rc-bank">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {activeBankAccounts.map((bk) => (
                      <SelectItem key={bk.id} value={bk.id}>
                        {bk.bank_name} — {bk.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rc-date">Statement Date</Label>
                <Input id="rc-date" type="date" max={todayStr} value={rcDate} onChange={(e) => setRcDate(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rc-stmt">Statement Ending Balance</Label>
                <Input
                  id="rc-stmt"
                  type="number"
                  step="0.01"
                  value={rcStatementBal}
                  onChange={(e) => setRcStatementBal(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rc-book">Book Balance</Label>
                <Input
                  id="rc-book"
                  type="number"
                  step="0.01"
                  value={rcBookBal}
                  onChange={(e) => setRcBookBal(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="rounded-md bg-muted p-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2">
                <span>Difference (Statement − Book):</span>
                <Badge
                  className={
                    reconDiff === 0
                      ? 'bg-emerald-600 text-white hover:bg-emerald-600 text-[10px]'
                      : 'bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-500/20 text-[10px]'
                  }
                >
                  {reconDiff === 0 ? 'Balanced' : 'Variance'}
                </Badge>
              </div>
              <span className={`font-bold tabular-nums ${reconDiff === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {formatCurrency(reconDiff, activeCurrency)}
              </span>
            </div>

            <div className="space-y-2">
              <Label>Unreconciled Bank Transactions ({unreconciledForReconBank.length})</Label>
              {unreconciledForReconBank.length > 0 && (
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-[44px] md:min-h-[28px] px-2.5 text-xs"
                    onClick={() => setRcSelectedTxIds(unreconciledForReconBank.map((t) => t.id))}
                  >
                    Select All
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-h-[44px] md:min-h-[28px] px-2.5 text-xs"
                    onClick={() => setRcSelectedTxIds([])}
                  >
                    Clear All
                  </Button>
                </div>
              )}
              <div className="rounded-md border max-h-48 overflow-x-auto overscroll-x-contain overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12">Clear</TableHead>
                      <TableHead className="whitespace-nowrap">Date</TableHead>
                      <TableHead className="min-w-[160px]">Description</TableHead>
                      <TableHead className="text-right whitespace-nowrap">Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unreconciledForReconBank.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-4">
                          All transactions for this account are reconciled.
                        </TableCell>
                      </TableRow>
                    ) : (
                      unreconciledForReconBank.map((tx) => {
                        const checked = rcSelectedTxIds.includes(tx.id);
                        const inflow = isBankInflow(tx.tx_type);
                        return (
                          <TableRow key={tx.id}>
                            <TableCell className="p-2">
                              <div className="flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[28px] md:min-w-[28px]">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(c) =>
                                    setRcSelectedTxIds((prev) =>
                                      c ? [...prev, tx.id] : prev.filter((id) => id !== tx.id)
                                    )
                                  }
                                />
                              </div>
                            </TableCell>
                            <TableCell className="text-xs whitespace-nowrap">{tx.tx_date}</TableCell>
                            <TableCell className="text-xs">{tx.description}</TableCell>
                            <TableCell
                              className={`text-right text-xs font-medium tabular-nums whitespace-nowrap ${
                                inflow
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {inflow ? '+' : '−'}
                              {formatCurrency(Math.abs(parseSignedMoney(tx.amount)), activeCurrency)}
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>

            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingRecon} onClick={() => setReconModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingRecon}>
                {submittingRecon ? 'Completing...' : 'Complete Reconciliation'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Register Vendor Modal */}
      <Dialog open={vendorModalOpen} onOpenChange={(open) => { if (!submittingVendor) setVendorModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add Vendor</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateVendor} className="space-y-4">
            {renderInlineError(vendorError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vn-name">Vendor Name</Label>
                <Input id="vn-name" value={vnName} onChange={(e) => setVnName(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vn-cat">Category</Label>
                <Input id="vn-cat" value={vnCategory} onChange={(e) => setVnCategory(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vn-phone">Phone</Label>
                <Input id="vn-phone" placeholder="0300-1234567" value={vnPhone} onChange={(e) => setVnPhone(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vn-email">Email</Label>
                <Input id="vn-email" type="email" value={vnEmail} onChange={(e) => setVnEmail(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vn-ntn">NTN / CNIC</Label>
                <Input id="vn-ntn" value={vnNtn} onChange={(e) => setVnNtn(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vn-open">Opening Balance</Label>
                <Input
                  id="vn-open"
                  type="number"
                  min="0"
                  step="0.01"
                  value={vnOpeningBal}
                  onChange={(e) => setVnOpeningBal(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vn-addr">Address</Label>
              <Input id="vn-addr" value={vnAddress} onChange={(e) => setVnAddress(e.target.value)} />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingVendor} onClick={() => setVendorModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingVendor}>
                {submittingVendor ? 'Saving...' : 'Add Vendor'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Vendor Bill Modal */}
      <Dialog open={billModalOpen} onOpenChange={(open) => { if (!submittingBill) setBillModalOpen(open); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record Vendor Bill</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateBill} className="space-y-4">
            {renderInlineError(billError)}
            <div className="space-y-1.5">
              <Label htmlFor="bl-vendor">Vendor</Label>
              <Select value={blVendorId || undefined} onValueChange={setBlVendorId}>
                <SelectTrigger id="bl-vendor">
                  <SelectValue placeholder="Select vendor" />
                </SelectTrigger>
                <SelectContent>
                  {safeVendors.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.vendor_code} — {v.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="bl-date">Bill Date</Label>
                <Input id="bl-date" type="date" value={blDate} onChange={(e) => setBlDate(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bl-due">Due Date</Label>
                <Input id="bl-due" type="date" min={blDate || undefined} value={blDueDate} onChange={(e) => setBlDueDate(e.target.value)} required />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bl-exp">Expense Head</Label>
              <Select value={blExpenseAccountId || undefined} onValueChange={setBlExpenseAccountId}>
                <SelectTrigger id="bl-exp">
                  <SelectValue placeholder="Select expense head" />
                </SelectTrigger>
                <SelectContent>
                  {expenseAccounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      {acc.code} — {acc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="bl-amt">Total Amount ({activeCurrency})</Label>
                <Input
                  id="bl-amt"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={blTotalAmount}
                  onChange={(e) => setBlTotalAmount(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bl-desc">Description</Label>
                <Input
                  id="bl-desc"
                  placeholder="e.g., Stationery purchase"
                  value={blDescription}
                  onChange={(e) => setBlDescription(e.target.value)}
                  required
                />
              </div>
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingBill} onClick={() => setBillModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingBill || expenseAccounts.length === 0}>
                {submittingBill ? 'Posting...' : 'Record Bill'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Pay Vendor Bill Modal */}
      <Dialog open={payBillModalOpen} onOpenChange={(open) => { if (!submittingPayBill) setPayBillModalOpen(open); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pay Bill — {selectedBill?.bill_no}</DialogTitle>
            <DialogDescription>
              Balance due: {formatCurrency(selectedBill?.balance_amount ?? 0, activeCurrency)}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePayBill} className="space-y-4">
            {renderInlineError(payBillError)}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vp-date">Payment Date</Label>
                <Input id="vp-date" type="date" max={todayStr} value={vpDate} onChange={(e) => setVpDate(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="vp-amt">Amount ({activeCurrency})</Label>
                <Input
                  id="vp-amt"
                  type="number"
                  min="0.01"
                  max={selectedBill?.balance_amount}
                  step="0.01"
                  value={vpAmount}
                  onChange={(e) => setVpAmount(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vp-method">Payment Method</Label>
                <Select value={vpMethod} onValueChange={(v) => setVpMethod(v as 'cash' | 'bank')}>
                  <SelectTrigger id="vp-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash Box</SelectItem>
                    <SelectItem value="bank">Bank Deposit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {vpMethod === 'bank' && (
                <div className="space-y-1.5">
                  <Label htmlFor="vp-bank">Bank Account</Label>
                  <Select value={vpBankId || undefined} onValueChange={setVpBankId} disabled={activeBankAccounts.length === 0}>
                    <SelectTrigger id="vp-bank">
                      <SelectValue placeholder={activeBankAccounts.length === 0 ? 'No active bank accounts' : 'Select bank account'} />
                    </SelectTrigger>
                    <SelectContent>
                      {activeBankAccounts.map((bk) => (
                        <SelectItem key={bk.id} value={bk.id}>
                          {bk.bank_name} — {bk.account_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-ref">Reference / Slip No</Label>
              <Input id="vp-ref" value={vpReference} onChange={(e) => setVpReference(e.target.value)} />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" disabled={submittingPayBill} onClick={() => setPayBillModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px] md:min-h-[36px]" disabled={submittingPayBill}>
                {submittingPayBill ? 'Paying...' : 'Pay Bill'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reject Pending Expense Modal */}
      <Dialog open={Boolean(rejectTarget)} onOpenChange={(open) => { if (!open && !rejectingId) { setRejectTarget(null); setRejectError(null); } }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Reject Expense — {rejectTarget?.expense_no}</DialogTitle>
            <DialogDescription>
              Provide a reason for rejecting {rejectTarget?.title} ({formatCurrency(rejectTarget?.amount ?? 0, activeCurrency)}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmRejectExpense} className="space-y-4">
            {renderInlineError(rejectError)}
            <div className="space-y-1.5">
              <Label htmlFor="reject-reason">Rejection Reason *</Label>
              <Input
                id="reject-reason"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Missing vendor invoice / exceeds budget..."
                required
              />
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] md:min-h-[36px]"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectError(null);
                }}
                disabled={Boolean(rejectingId)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="destructive" className="min-h-[44px] md:min-h-[36px]" disabled={Boolean(rejectingId)}>
                {rejectingId ? 'Rejecting...' : 'Confirm Rejection'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CashBankVendorsPanel;
