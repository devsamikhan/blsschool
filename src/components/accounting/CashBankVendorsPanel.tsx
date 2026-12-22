import React, { useMemo, useState } from 'react';
import {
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
  TrendingDown,
  TrendingUp,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { roundMoney, sanitizeMoney, todayLocalYmd } from '@/lib/financeEngine';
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
}

function todayIso(): string {
  return todayLocalYmd();
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return todayLocalYmd(d);
}

function formatCurrency(amount: number, currency: string): string {
  const safe = roundMoney(sanitizeMoney(amount));
  const isWhole = Math.abs(safe - Math.round(safe)) < 0.005;
  const displayCurrency = currency === 'PKR' ? 'Rs.' : currency;
  return `${displayCurrency} ${safe.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
}

function approvalBadge(status: ApprovalStatus): React.ReactNode {
  switch (status) {
    case 'approved':
      return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Approved</Badge>;
    case 'pending':
      return <Badge className="bg-amber-500 text-white hover:bg-amber-500">Pending Approval</Badge>;
    case 'rejected':
      return <Badge variant="destructive">Rejected</Badge>;
  }
}

function billStatusBadge(status: VendorBillStatus): React.ReactNode {
  switch (status) {
    case 'paid':
      return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Paid</Badge>;
    case 'partial':
      return <Badge className="bg-amber-500 text-white hover:bg-amber-500">Partial</Badge>;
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
}) => {
  const resolvedBundle = bundle ?? erp?.bundle;
  const resolvedTenantId = tenantId || erp?.tenantId || 'bls-esakhel-main';
  const resolvedCurrentUserId = currentUserId || erp?.user?.schoolId || erp?.user?.id || 'ADM001';
  const resolvedUserRole = currentUserRole ?? erp?.user?.role;
  const resolvedOnRefresh = onRefresh ?? erp?.refresh ?? (async () => {});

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
    () => resolvedBundle?.incomeEntries ?? [],
    [resolvedBundle?.incomeEntries]
  );
  const safeExpenseEntries = useMemo(
    () => resolvedBundle?.expenseEntries ?? [],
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

  const openIncomeModal = () => {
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
    const amount = roundMoney(sanitizeMoney(incAmount));
    if (amount <= 0) {
      toast.error('Income amount must be greater than zero.');
      return;
    }
    if (!incAccountId) {
      toast.error('Please select an income head.');
      return;
    }
    setSubmittingIncome(true);
    try {
      const entry = await recordOtherIncome(resolvedTenantId, {
        incomeDate: incDate,
        incomeAccountId: incAccountId,
        amount,
        paymentMethod: incMethod,
        bankAccountId: incMethod === 'bank' ? incBankId || null : null,
        payerName: incPayerName.trim(),
        description: incDescription.trim() || `Other income from ${incPayerName.trim()}`,
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Income ${entry.income_no} recorded.`);
      setIncomeModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to record income.');
    } finally {
      setSubmittingIncome(false);
    }
  };

  const openExpenseModal = () => {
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
    const amount = roundMoney(sanitizeMoney(expAmount));
    if (amount <= 0) {
      toast.error('Expense amount must be greater than zero.');
      return;
    }
    if (!expAccountId || !expTitle.trim()) {
      toast.error('Expense head and title are required.');
      return;
    }
    setSubmittingExpense(true);
    try {
      const entry = await recordExpenseWithJournal(resolvedTenantId, {
        expenseDate: expDate,
        expenseAccountId: expAccountId,
        vendorId: expVendorId === '__none__' ? null : expVendorId,
        amount,
        paymentMethod: expMethod,
        bankAccountId: expMethod === 'bank' ? expBankId || null : null,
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
      setExpenseModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to record expense.');
    } finally {
      setSubmittingExpense(false);
    }
  };

  const handleApproveExpense = async (expenseId: string) => {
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
    if (!rejectTarget) return;
    if (!canApproveExpenses) {
      toast.error('Permission denied: Only Admin, Principal, or SuperAdmin can reject expenses.');
      return;
    }
    const reason = rejectReason.trim();
    if (!reason) {
      toast.error('Please enter a rejection reason.');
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
      toast.error(err instanceof Error ? err.message : 'Failed to reject expense.');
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

  const computeBookBalanceForBank = (bankId: string): number => {
    const bank = safeBankAccounts.find((b) => b.id === bankId);
    if (!bank) return 0;
    let bal = roundMoney(sanitizeMoney(bank.opening_balance));
    for (const tx of safeBankTransactions) {
      if (tx.bank_account_id !== bankId) continue;
      if (tx.tx_type === 'deposit' || tx.tx_type === 'transfer_in' || tx.tx_type === 'fee_receipt') {
        bal = roundMoney(bal + tx.amount);
      } else {
        bal = roundMoney(bal - tx.amount);
      }
    }
    return bal;
  };

  const openAddBankModal = () => {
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
    if (!bkAccountName.trim() || !bkBankName.trim() || !bkAccountNumber.trim()) {
      toast.error('Account name, bank name, and account number are required.');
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
        openingBalance: roundMoney(sanitizeMoney(bkOpeningBal)),
        isDefault: bkIsDefault,
      });
      toast.success('Bank account added.');
      setBankModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create bank account.');
    } finally {
      setSubmittingBank(false);
    }
  };

  const openContraModal = () => {
    if (activeBankAccounts.length === 0) {
      toast.error('Please add a bank account first.');
      return;
    }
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
    const amount = roundMoney(sanitizeMoney(ctAmount));
    if (amount <= 0) {
      toast.error('Transfer amount must be greater than zero.');
      return;
    }
    setSubmittingContra(true);
    try {
      await recordBankContraTransfer(resolvedTenantId, {
        bankAccountId: ctBankId,
        txDate: ctDate,
        direction: ctDirection,
        amount,
        reference: ctReference.trim(),
        description: ctDescription.trim() || undefined,
        createdBy: resolvedCurrentUserId,
      });
      toast.success('Transfer saved between Cash and Bank.');
      setContraModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post contra transfer.');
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
    const stmt = roundMoney(sanitizeMoney(rcStatementBal));
    const book = roundMoney(sanitizeMoney(rcBookBal));
    return roundMoney(stmt - book);
  }, [rcStatementBal, rcBookBal]);

  const handleCompleteRecon = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingRecon(true);
    try {
      const rec = await completeBankReconciliation(resolvedTenantId, {
        bankAccountId: rcBankId,
        statementDate: rcDate,
        statementEndingBalance: roundMoney(sanitizeMoney(rcStatementBal)),
        bookBalance: roundMoney(sanitizeMoney(rcBookBal)),
        reconciledTransactionIds: rcSelectedTxIds,
        reconciledBy: resolvedCurrentUserId,
      });
      toast.success(
        `Bank reconciliation completed. Difference: ${formatCurrency(rec.difference, activeCurrency)}`
      );
      setReconModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to complete reconciliation.');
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

  const openVendorModal = () => {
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
    if (!vnName.trim()) {
      toast.error('Vendor name is required.');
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
        openingBalance: roundMoney(sanitizeMoney(vnOpeningBal)),
      });
      toast.success(`Vendor ${v.name} (${v.vendor_code}) added.`);
      setVendorModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create vendor.');
    } finally {
      setSubmittingVendor(false);
    }
  };

  const openBillModal = () => {
    if (safeVendors.length === 0) {
      toast.error('Please register a vendor first.');
      return;
    }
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
    const totalAmount = roundMoney(sanitizeMoney(blTotalAmount));
    if (totalAmount <= 0) {
      toast.error('Bill amount must be greater than zero.');
      return;
    }
    if (!blVendorId || !blExpenseAccountId || !blDescription.trim()) {
      toast.error('Vendor, expense head, and description are required.');
      return;
    }
    setSubmittingBill(true);
    try {
      const bill = await createVendorBill(resolvedTenantId, {
        vendorId: blVendorId,
        billDate: blDate,
        dueDate: blDueDate,
        expenseAccountId: blExpenseAccountId,
        description: blDescription.trim(),
        totalAmount,
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Vendor Bill ${bill.bill_no} created.`);
      setBillModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create vendor bill.');
    } finally {
      setSubmittingBill(false);
    }
  };

  const openPayBillModal = (bill: VendorBill) => {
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
    if (!selectedBill) return;
    const amount = roundMoney(sanitizeMoney(vpAmount));
    if (amount <= 0 || amount > selectedBill.balance_amount) {
      toast.error(`Payment must be between 0.01 and ${selectedBill.balance_amount}.`);
      return;
    }
    setSubmittingPayBill(true);
    try {
      const pay = await payVendorBill(resolvedTenantId, {
        vendorId: selectedBill.vendor_id,
        billId: selectedBill.id,
        paymentDate: vpDate,
        amount,
        paymentMethod: vpMethod,
        bankAccountId: vpMethod === 'bank' ? vpBankId || null : null,
        reference: vpReference.trim(),
        createdBy: resolvedCurrentUserId,
      });
      toast.success(`Vendor payment ${pay.payment_no} recorded.`);
      setPayBillModalOpen(false);
      await resolvedOnRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to pay vendor bill.');
    } finally {
      setSubmittingPayBill(false);
    }
  };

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
              <p className="text-sm text-muted-foreground">
                Record non-fee income and expenses
              </p>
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

          {/* Pending Approval Queue */}
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Clock className="h-4 w-4 text-amber-500" />
                  Pending Approvals
                </CardTitle>
                <CardDescription>
                  Expenses over {formatCurrency(resolvedBundle?.settings?.expense_approval_threshold ?? 25000, activeCurrency)} need admin approval
                </CardDescription>
              </div>
              <Badge variant={pendingExpenses.length > 0 ? 'destructive' : 'secondary'}>
                {pendingExpenses.length} pending
              </Badge>
            </CardHeader>
            <CardContent>
              {/* Mobile Pending Cards */}
              <div className="md:hidden space-y-2.5">
                {pendingExpenses.length === 0 ? (
                  <p className="py-5 text-center text-xs text-muted-foreground">No expenses waiting for approval.</p>
                ) : (
                  pendingExpenses.map((exp) => (
                    <div key={exp.id} className="rounded-xl border p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">
                            {exp.expense_no} &bull; {exp.expense_date}
                          </span>
                          <p className="font-semibold text-sm">{exp.title}</p>
                          <p className="text-[11px] text-muted-foreground capitalize">
                            {accountMap.get(exp.expense_account_id) || exp.expense_account_id} &bull; {exp.payment_method}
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
                              setRejectTarget(exp);
                              setRejectReason('');
                            }}
                          >
                            <XCircle className="mr-1 h-3.5 w-3.5" />
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground pt-1">Admin approval required</p>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="hidden md:block rounded-md border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Expense No</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Title</TableHead>
                      <TableHead>Expense Head</TableHead>
                      <TableHead>Method</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pendingExpenses.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="py-6 text-center text-muted-foreground">
                          No expenses waiting for approval.
                        </TableCell>
                      </TableRow>
                    ) : (
                      pendingExpenses.map((exp) => (
                        <TableRow key={exp.id}>
                          <TableCell className="font-mono text-xs">{exp.expense_no}</TableCell>
                          <TableCell>{exp.expense_date}</TableCell>
                          <TableCell className="font-medium">{exp.title}</TableCell>
                          <TableCell className="text-xs">
                            {accountMap.get(exp.expense_account_id) || exp.expense_account_id}
                          </TableCell>
                          <TableCell className="capitalize">{exp.payment_method}</TableCell>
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
                                    setRejectTarget(exp);
                                    setRejectReason('');
                                  }}
                                >
                                  <XCircle className="mr-1 h-3.5 w-3.5" />
                                  Reject
                                </Button>
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">Admin Required</span>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Recent Other Income */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Other Income</CardTitle>
                <CardDescription>Donations, grants &amp; other receipts</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="md:hidden space-y-2">
                  {safeIncomeEntries.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">No other income entries recorded.</p>
                  ) : (
                    safeIncomeEntries.slice(0, 20).map((inc) => (
                      <div key={inc.id} className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">{inc.income_no} &bull; {inc.income_date}</span>
                          <p className="font-medium truncate">{inc.payer_name}</p>
                          <p className="text-[11px] text-muted-foreground truncate">{accountMap.get(inc.income_account_id) || inc.income_account_id}</p>
                        </div>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                          {formatCurrency(inc.amount, activeCurrency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>No</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Income Head</TableHead>
                        <TableHead>Payer</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeIncomeEntries.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                            No other income entries recorded.
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeIncomeEntries.slice(0, 20).map((inc) => (
                          <TableRow key={inc.id}>
                            <TableCell className="font-mono text-xs">{inc.income_no}</TableCell>
                            <TableCell className="text-xs">{inc.income_date}</TableCell>
                            <TableCell className="text-xs">
                              {accountMap.get(inc.income_account_id) || inc.income_account_id}
                            </TableCell>
                            <TableCell className="text-xs">{inc.payer_name}</TableCell>
                            <TableCell className="text-right font-medium text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                              {formatCurrency(inc.amount, activeCurrency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Recent Expenses */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Expenses</CardTitle>
                <CardDescription>Recorded expenses by category</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="md:hidden space-y-2">
                  {safeExpenseEntries.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">No expenses recorded yet.</p>
                  ) : (
                    safeExpenseEntries.slice(0, 20).map((exp) => (
                      <div key={exp.id} className="rounded-xl border p-3 space-y-1.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground block">{exp.expense_no} &bull; {exp.expense_date}</span>
                            <p className="font-medium">{exp.title}</p>
                            <p className="text-[11px] text-muted-foreground truncate">{accountMap.get(exp.expense_account_id) || exp.expense_account_id}</p>
                          </div>
                          <span className="font-semibold tabular-nums whitespace-nowrap">
                            {formatCurrency(exp.amount, activeCurrency)}
                          </span>
                        </div>
                        <div>{approvalBadge(exp.approval_status)}</div>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>No</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Expense Head</TableHead>
                        <TableHead>Title</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeExpenseEntries.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                            No expenses recorded yet.
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeExpenseEntries.slice(0, 20).map((exp) => (
                          <TableRow key={exp.id}>
                            <TableCell className="font-mono text-xs">{exp.expense_no}</TableCell>
                            <TableCell className="text-xs">{exp.expense_date}</TableCell>
                            <TableCell className="text-xs">
                              {accountMap.get(exp.expense_account_id) || exp.expense_account_id}
                            </TableCell>
                            <TableCell className="text-xs font-medium">{exp.title}</TableCell>
                            <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                              {formatCurrency(exp.amount, activeCurrency)}
                            </TableCell>
                            <TableCell>{approvalBadge(exp.approval_status)}</TableCell>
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
        {/* SUB-TAB 2: CASH & BANK RECONCILIATION                             */}
        {/* ================================================================= */}
        <TabsContent value="cash_bank" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold">Cash &amp; Banks</h3>
              <p className="text-sm text-muted-foreground">
                Bank accounts, transfers &amp; reconciliation
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openAddBankModal}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add Bank
              </Button>
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openContraModal}>
                <ArrowLeftRight className="mr-1.5 h-4 w-4" />
                Cash / Bank Transfer
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => openReconModal()}>
                <Scale className="mr-1.5 h-4 w-4" />
                Reconcile
              </Button>
            </div>
          </div>

          {/* Bank Accounts Table */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Bank Accounts</CardTitle>
              <CardDescription>School bank accounts &amp; balances</CardDescription>
            </CardHeader>
            <CardContent>
              {/* Mobile Bank Accounts Cards */}
              <div className="md:hidden space-y-2.5">
                {safeBankAccounts.length === 0 ? (
                  <p className="py-5 text-center text-xs text-muted-foreground">
                    No bank accounts configured yet. Click &quot;Add Bank&quot; to get started.
                  </p>
                ) : (
                  safeBankAccounts.map((bk) => (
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
                          <span className="font-bold tabular-nums whitespace-nowrap">
                            {formatCurrency(computeBookBalanceForBank(bk.id), activeCurrency)}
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
                  ))
                )}
              </div>

              <div className="hidden md:block rounded-md border overflow-x-auto">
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
                        <TableCell colSpan={6} className="py-6 text-center text-muted-foreground">
                          No bank accounts configured yet. Click "Add Bank Account" to get started.
                        </TableCell>
                      </TableRow>
                    ) : (
                      safeBankAccounts.map((bk) => (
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
                          <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                            {formatCurrency(computeBookBalanceForBank(bk.id), activeCurrency)}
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
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Bank Transactions */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Bank Transactions</CardTitle>
                <CardDescription>Deposits, withdrawals &amp; transfers</CardDescription>
              </CardHeader>
              <CardContent>
                {/* Mobile Bank Transactions Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeBankTransactions.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">
                      No bank transactions recorded.
                    </p>
                  ) : (
                    safeBankTransactions.slice(0, 20).map((tx) => (
                      <div key={tx.id} className="rounded-xl border p-3 space-y-1.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground block">
                              {tx.tx_date} &bull; <span className="capitalize">{(tx.tx_type ?? '').replace(/_/g, ' ')}</span>
                            </span>
                            <p className="font-medium break-words">{tx.description || '—'}</p>
                          </div>
                          <span className="font-semibold font-mono tabular-nums whitespace-nowrap shrink-0">
                            {formatCurrency(tx.amount, activeCurrency)}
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
                    ))
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto">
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
                          <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                            No bank transactions recorded.
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeBankTransactions.slice(0, 20).map((tx) => (
                          <TableRow key={tx.id}>
                            <TableCell className="text-xs whitespace-nowrap">{tx.tx_date}</TableCell>
                            <TableCell className="capitalize text-xs">{(tx.tx_type ?? '').replace(/_/g, ' ')}</TableCell>
                            <TableCell className="text-xs">{tx.description}</TableCell>
                            <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                              {formatCurrency(tx.amount, activeCurrency)}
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
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Completed Bank Reconciliations */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Reconciliation History</CardTitle>
                <CardDescription>Matched bank statement records</CardDescription>
              </CardHeader>
              <CardContent>
                {/* Mobile Reconciliation History Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeBankReconciliations.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">
                      No bank reconciliations completed yet.
                    </p>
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

                <div className="hidden md:block rounded-md border overflow-x-auto">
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
                          <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                            No bank reconciliations completed yet.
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
              <p className="text-sm text-muted-foreground">
                Suppliers, unpaid bills &amp; payments
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openVendorModal}>
                <UserPlus className="mr-1.5 h-4 w-4" />
                Add Vendor
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openBillModal}>
                <FilePlus2 className="mr-1.5 h-4 w-4" />
                New Vendor Bill
              </Button>
            </div>
          </div>

          {/* Vendor Bills Table */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Vendor Bills</CardTitle>
              <CardDescription>Open and paid supplier bills</CardDescription>
            </CardHeader>
            <CardContent>
              {/* Mobile Vendor Bills Cards */}
              <div className="md:hidden space-y-2.5">
                {safeVendorBills.length === 0 ? (
                  <p className="py-5 text-center text-xs text-muted-foreground">No vendor bills created yet.</p>
                ) : (
                  safeVendorBills.map((bill) => (
                    <div key={bill.id} className="rounded-xl border p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-semibold block">{bill.bill_no}</span>
                          <p className="font-medium">{vendorMap.get(bill.vendor_id) || bill.vendor_id}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {bill.bill_date} &rarr; {bill.due_date}
                          </p>
                        </div>
                        {billStatusBadge(bill.status)}
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t tabular-nums">
                        <span className="text-muted-foreground">
                          Total: <strong className="text-foreground whitespace-nowrap">{formatCurrency(bill.total_amount, activeCurrency)}</strong>
                        </span>
                        <span className="font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap">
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
                  ))
                )}
              </div>

              <div className="hidden md:block rounded-md border overflow-x-auto">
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
                        <TableCell colSpan={8} className="py-6 text-center text-muted-foreground">
                          No vendor bills created yet.
                        </TableCell>
                      </TableRow>
                    ) : (
                      safeVendorBills.map((bill) => (
                        <TableRow key={bill.id}>
                          <TableCell className="font-mono text-xs font-medium">{bill.bill_no}</TableCell>
                          <TableCell className="font-medium">
                            {vendorMap.get(bill.vendor_id) || bill.vendor_id}
                          </TableCell>
                          <TableCell className="text-xs">
                            {accountMap.get(bill.expense_account_id) || bill.expense_account_id}
                          </TableCell>
                          <TableCell className="text-xs">
                            {bill.bill_date} → {bill.due_date}
                          </TableCell>
                          <TableCell className="text-right tabular-nums whitespace-nowrap">
                            {formatCurrency(bill.total_amount, activeCurrency)}
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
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
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Vendors Directory */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Vendors ({safeVendors.length})</CardTitle>
                <CardDescription>Registered suppliers</CardDescription>
              </CardHeader>
              <CardContent>
                {/* Mobile Vendors Cards */}
                <div className="md:hidden space-y-2.5">
                  {safeVendors.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">
                      No vendors registered.
                    </p>
                  ) : (
                    safeVendors.map((v) => (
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
                        <div className="font-mono text-[11px] text-muted-foreground pt-0.5">
                          {v.phone ? formatPkPhone(v.phone) : '—'}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Code</TableHead>
                        <TableHead>Vendor Name</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead>Phone</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {safeVendors.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="py-6 text-center text-muted-foreground">
                            No vendors registered.
                          </TableCell>
                        </TableRow>
                      ) : (
                        safeVendors.map((v) => (
                          <TableRow key={v.id}>
                            <TableCell className="font-mono text-xs">{v.vendor_code}</TableCell>
                            <TableCell className="font-medium">{v.name}</TableCell>
                            <TableCell className="text-xs">{v.category}</TableCell>
                            <TableCell className="font-mono text-xs whitespace-nowrap">
                              {v.phone ? formatPkPhone(v.phone) : '—'}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Recent Vendor Payments */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Vendor Payments</CardTitle>
                <CardDescription>Payments made to suppliers</CardDescription>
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
                          <p className="text-[11px] text-muted-foreground capitalize">
                            {vp.payment_method}
                          </p>
                        </div>
                        <span className="font-semibold font-mono tabular-nums whitespace-nowrap shrink-0">
                          {formatCurrency(vp.amount, activeCurrency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                <div className="hidden md:block rounded-md border overflow-x-auto">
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
                            <TableCell className="capitalize text-xs">{vp.payment_method}</TableCell>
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
      <Dialog open={incomeModalOpen} onOpenChange={setIncomeModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Other Income</DialogTitle>
            <DialogDescription>
              Add non-fee cash or bank receipt.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRecordIncome} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="inc-date">Date</Label>
                <Input id="inc-date" type="date" value={incDate} onChange={(e) => setIncDate(e.target.value)} required />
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
              <Label htmlFor="inc-head">Income Head</Label>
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
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank">Bank Account</SelectItem>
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIncomeModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingIncome}>
                {submittingIncome ? 'Saving...' : 'Record Income'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record Expense Modal */}
      <Dialog open={expenseModalOpen} onOpenChange={setExpenseModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Expense</DialogTitle>
            <DialogDescription>
              Select an expense category and payment method.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRecordExpense} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="exp-date">Date</Label>
                <Input id="exp-date" type="date" value={expDate} onChange={(e) => setExpDate(e.target.value)} required />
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
              <Label htmlFor="exp-head">Expense Head</Label>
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
                <Label htmlFor="exp-method">Payment Method</Label>
                <Select value={expMethod} onValueChange={(v) => setExpMethod(v as ExpensePaymentMethod)}>
                  <SelectTrigger id="exp-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank">Bank Account</SelectItem>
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setExpenseModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingExpense}>
                {submittingExpense ? 'Posting...' : 'Record Expense'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Add Bank Account Modal */}
      <Dialog open={bankModalOpen} onOpenChange={setBankModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Bank Account</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateBank} className="space-y-4">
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBankModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingBank}>
                {submittingBank ? 'Saving...' : 'Create Bank Account'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cash <-> Bank Contra Transfer Modal */}
      <Dialog open={contraModalOpen} onOpenChange={setContraModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cash &amp; Bank Transfer</DialogTitle>
            <DialogDescription>
              Move funds between cash and bank.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleContraSubmit} className="space-y-4">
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
                    <SelectItem value="cash_to_bank">Cash → Bank (Deposit)</SelectItem>
                    <SelectItem value="bank_to_cash">Bank → Cash (Withdrawal)</SelectItem>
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
                <Input id="ct-date" type="date" value={ctDate} onChange={(e) => setCtDate(e.target.value)} required />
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setContraModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingContra}>
                {submittingContra ? 'Posting...' : 'Post Contra Transfer'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bank Reconciliation Modal */}
      <Dialog open={reconModalOpen} onOpenChange={setReconModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Reconcile Bank Statement</DialogTitle>
            <DialogDescription>
              Match statement ending balance with book balance.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCompleteRecon} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rc-bank">Bank Account</Label>
                <Select
                  value={rcBankId || undefined}
                  onValueChange={(val) => {
                    setRcBankId(val);
                    const b = computeBookBalanceForBank(val);
                    setRcBookBal(String(b));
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
                <Input id="rc-date" type="date" value={rcDate} onChange={(e) => setRcDate(e.target.value)} required />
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

            <div className="rounded-md bg-muted p-3 flex items-center justify-between text-sm">
              <span>Difference (Statement − Book):</span>
              <span className={`font-bold ${reconDiff === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {formatCurrency(reconDiff, activeCurrency)}
              </span>
            </div>

            <div className="space-y-2">
              <Label>Unreconciled Bank Transactions ({unreconciledForReconBank.length})</Label>
              <div className="rounded-md border max-h-48 overflow-x-auto overflow-y-auto">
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
                            <TableCell className="text-right text-xs font-medium tabular-nums whitespace-nowrap">
                              {formatCurrency(tx.amount, activeCurrency)}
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
              <Button type="button" variant="outline" className="min-h-[44px] md:min-h-[36px]" onClick={() => setReconModalOpen(false)}>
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
      <Dialog open={vendorModalOpen} onOpenChange={setVendorModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Register Vendor</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateVendor} className="space-y-4">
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
                <Input id="vn-phone" value={vnPhone} onChange={(e) => setVnPhone(e.target.value)} />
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setVendorModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingVendor}>
                {submittingVendor ? 'Saving...' : 'Register Vendor'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Vendor Bill Modal */}
      <Dialog open={billModalOpen} onOpenChange={setBillModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Vendor Bill</DialogTitle>
            <DialogDescription>
              Record an unpaid bill from a supplier.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateBill} className="space-y-4">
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
                <Input id="bl-due" type="date" value={blDueDate} onChange={(e) => setBlDueDate(e.target.value)} required />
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
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBillModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingBill}>
                {submittingBill ? 'Posting...' : 'Create Vendor Bill'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Pay Vendor Bill Modal */}
      <Dialog open={payBillModalOpen} onOpenChange={setPayBillModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pay Bill — {selectedBill?.bill_no}</DialogTitle>
            <DialogDescription>
              Balance due: {formatCurrency(selectedBill?.balance_amount ?? 0, activeCurrency)}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePayBill} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="vp-date">Payment Date</Label>
                <Input id="vp-date" type="date" value={vpDate} onChange={(e) => setVpDate(e.target.value)} required />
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
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank">Bank Account</SelectItem>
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
              <Label htmlFor="vp-ref">Reference / Cheque No</Label>
              <Input id="vp-ref" value={vpReference} onChange={(e) => setVpReference(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayBillModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingPayBill}>
                {submittingPayBill ? 'Paying...' : 'Post Vendor Payment'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reject Pending Expense Modal */}
      <Dialog open={Boolean(rejectTarget)} onOpenChange={(open) => !open && setRejectTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Expense — {rejectTarget?.expense_no}</DialogTitle>
            <DialogDescription>
              Provide a reason for rejecting {rejectTarget?.title} ({formatCurrency(rejectTarget?.amount ?? 0, activeCurrency)}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmRejectExpense} className="space-y-4">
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
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectTarget(null)}
                disabled={Boolean(rejectingId)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={Boolean(rejectingId)}>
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
