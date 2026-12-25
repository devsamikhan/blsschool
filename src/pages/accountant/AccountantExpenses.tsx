import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Expense, User } from '@/types';
import {
  getAllExpensesWithDeleted,
  getAllTeachers,
  createExpense,
  updateExpense,
  softDeleteExpense,
  restoreExpense,
  recordActivityLog,
  recordExpenseToErp,
} from '@/lib/api';
import {
  EXPENSE_CATEGORIES,
  convertNumberToWords,
  formatRs,
  generateAtomicVoucherNo,
  isContraTransfer,
  sanitizeMoney,
  todayLocalYmd,
} from '@/lib/financeEngine';
import {
  approveOperationalExpenseInErp,
  fetchAccountingBundle,
  restoreOperationalExpenseToErp,
  reverseOperationalSourceJournals,
  syncUpdatedOperationalExpenseToErp,
} from '@/lib/accounting/erpService';
import { exportToCSV } from '@/lib/rustReports';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import {
  Plus,
  Trash2,
  Calendar,
  Receipt,
  Bot,
  RotateCcw,
  Edit2,
  Printer,
  Download,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { agentPolicyEngine } from '@/lib/agents/agentPolicyEngine';
import { matchesSmartSearch } from '@/lib/search/smartSearch';

const CATEGORY_MAP: Record<string, { label: string; color: string }> = {
  salary: { label: 'Staff Salaries', color: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  teachers_pay: { label: 'Teachers Pay', color: 'bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 border-teal-200 dark:border-teal-800' },
  building_rent: { label: 'Building Rent', color: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800' },
  electricity: { label: 'Electricity Bill', color: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800' },
  water: { label: 'Water & Sanitation', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  maintenance: { label: 'Repair & Maintenance', color: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800' },
  supplies: { label: 'Stationery & Exam Papers', color: 'bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border-purple-200 dark:border-purple-800' },
  entertainment: { label: 'Entertainment', color: 'bg-pink-50 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300 border-pink-200 dark:border-pink-800' },
  transport: { label: 'Transport & Fuel', color: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/40 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800' },
  events: { label: 'School Events', color: 'bg-pink-50 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300 border-pink-200 dark:border-pink-800' },
  bank_deposit: { label: 'Contra: Cash → Bank', color: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800' },
  cash_withdrawal: { label: 'Contra: Bank → Cash', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  other: { label: 'General / Other', color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700' },
};

export function AccountantExpenses() {
  const { user, activeTenant } = useAuth();
  const launchConfig = useMemo(() => getFinanceLaunchConfig(activeTenant), [activeTenant]);
  const [searchParams, setSearchParams] = useSearchParams();
  const [allExpensesRaw, setAllExpensesRaw] = useState<Expense[]>([]);
  const [teachers, setTeachers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showTrash, setShowTrash] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(() => searchParams.get('filter') === 'pending');
  const [payrollAuditMsg, setPayrollAuditMsg] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [trashTargetExpense, setTrashTargetExpense] = useState<Expense | null>(null);
  const [isDeletingExpense, setIsDeletingExpense] = useState(false);
  const [approvalThreshold, setApprovalThreshold] = useState<number>(25000);

  // Shared Date Range Filter
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Mobile card list search / filter / sort / pagination state
  const [mobileSearch, setMobileSearch] = useState('');
  const [mobileCategoryFilter, setMobileCategoryFilter] = useState('all');
  const [mobileWalletFilter, setMobileWalletFilter] = useState<'all' | 'cash' | 'bank' | 'online' | 'cheque'>('all');
  const [mobileSortBy, setMobileSortBy] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'>('date_desc');
  const [mobilePage, setMobilePage] = useState(1);

  const isAdminOrPrincipal = ['admin', 'principal', 'superadmin'].includes(
    (user?.role || '').toLowerCase()
  );

  const isPendingApprovalStatus = useCallback((exp: Expense): boolean => {
    const status = String(exp.approvedBy || '').trim().toLowerCase();
    return status === 'pending approval' || status === 'pending';
  }, []);

  const isCreatorOfExpense = useCallback(
    (exp: Expense): boolean => {
      if (!user) return false;
      const creator = String(exp.recordedBy || '').trim().toLowerCase();
      if (!creator) return false;
      return [user.id, user.schoolId, user.name]
        .filter(Boolean)
        .some((v) => String(v).trim().toLowerCase() === creator);
    },
    [user]
  );

  const [formData, setFormData] = useState({
    date: todayLocalYmd(),
    category: 'maintenance' as Expense['category'],
    amount: '',
    description: '',
    paidTo: '',
    paymentMethod: 'cash' as Expense['paymentMethod'],
    teacherId: '',
    invoiceNo: '',
  });

  const expenses = useMemo(() => allExpensesRaw.filter((e) => !e.isDeleted), [allExpensesRaw]);
  const deletedExpenses = useMemo(() => allExpensesRaw.filter((e) => e.isDeleted), [allExpensesRaw]);
  const pendingApprovalExpenses = useMemo(
    () => expenses.filter((e) => isPendingApprovalStatus(e)),
    [expenses, isPendingApprovalStatus]
  );

  useEffect(() => {
    if (searchParams.get('filter') === 'pending') {
      setShowTrash(false);
      setPendingOnly(true);
    }
  }, [searchParams]);

  const hasLoadedRef = useRef(false);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchData = useCallback(async (silent = false) => {
    if (!silent && !hasLoadedRef.current) {
      setIsLoading(true);
    }
    try {
      const tenantId = user?.tenantId || 'bls-esakhel-main';
      const [e, t, erpBundle] = await Promise.all([
        getAllExpensesWithDeleted(),
        getAllTeachers(),
        fetchAccountingBundle(tenantId).catch(() => null),
      ]);
      setAllExpensesRaw(
        e
          .filter((row) => isExpenseOnOrAfterLaunch(row, launchConfig))
          .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      );
      setTeachers(t.filter((teacher) => teacher.status === 'active'));
      if (erpBundle?.settings?.expense_approval_threshold != null) {
        setApprovalThreshold(Number(erpBundle.settings.expense_approval_threshold) || 25000);
      }
    } catch {
      toast.error('Failed to synchronize expense ledger.');
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
    }
  }, [user?.tenantId, launchConfig]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const scheduleSilentRefresh = useCallback(() => {
    if (silentRefreshTimerRef.current) {
      clearTimeout(silentRefreshTimerRef.current);
    }
    silentRefreshTimerRef.current = setTimeout(() => {
      silentRefreshTimerRef.current = null;
      void fetchData(true);
    }, 150);
  }, [fetchData]);

  useEffect(() => {
    return () => {
      if (silentRefreshTimerRef.current) {
        clearTimeout(silentRefreshTimerRef.current);
      }
    };
  }, []);

  useEventListener(EVENTS.EXPENSE_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.USER_CHANGE, scheduleSilentRefresh);

  const handleTeacherSelect = (teacherId: string) => {
    const teacher = teachers.find((t) => t.id === teacherId);
    if (!teacher) {
      setFormData((prev) => ({ ...prev, teacherId: '' }));
      return;
    }
    setFormData((prev) => ({
      ...prev,
      teacherId: teacher.id,
      paidTo: teacher.name,
      amount: teacher.monthlySalary ? String(teacher.monthlySalary) : prev.amount,
      description: `Monthly Salary Disbursement - ${teacher.name} (${teacher.designation || 'Faculty'})`,
    }));
  };

  const openNewExpenseModal = () => {
    setEditingExpense(null);
    setFormData({
      date: todayLocalYmd(),
      category: 'maintenance',
      amount: '',
      description: '',
      paidTo: '',
      paymentMethod: 'cash',
      teacherId: '',
      invoiceNo: '',
    });
    setIsModalOpen(true);
  };

  const openEditExpenseModal = (row: Expense) => {
    setEditingExpense(row);
    setFormData({
      date: (row.date || todayLocalYmd()).slice(0, 10),
      category: row.category,
      amount: String(row.amount ?? ''),
      description: row.description || '',
      paidTo: row.paidTo || '',
      paymentMethod: row.paymentMethod || 'cash',
      teacherId: row.teacherId || '',
      invoiceNo: row.invoiceNo || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = sanitizeMoney(formData.amount);
    if (!formData.amount || !Number.isFinite(numericAmount) || numericAmount <= 0 || !formData.description.trim()) {
      toast.error('Please provide a valid amount and description.');
      return;
    }

    const requiresApproval = numericAmount > approvalThreshold && !isAdminOrPrincipal;

    try {
      setIsSubmitting(true);
      if (editingExpense) {
        const wasPending = isPendingApprovalStatus(editingExpense);
        const isSelf = isCreatorOfExpense(editingExpense);
        const updatedPayload: Partial<Expense> = {
          date: formData.date,
          category: formData.category,
          amount: numericAmount,
          description: formData.description.trim(),
          paidTo: formData.paidTo.trim() || 'Vendor / Payee',
          paymentMethod: formData.paymentMethod,
          teacherId: formData.teacherId || undefined,
          invoiceNo: formData.invoiceNo.trim() || undefined,
          approvedBy: requiresApproval
            ? 'Pending Approval'
            : wasPending && isAdminOrPrincipal && !isSelf
              ? (user?.name || 'Admin')
              : editingExpense.approvedBy,
        };
        const updated = await updateExpense(editingExpense.id, updatedPayload);
        const tenantId = user?.tenantId || editingExpense.tenantId || 'bls-esakhel-main';
        try {
          await syncUpdatedOperationalExpenseToErp(
            tenantId,
            editingExpense,
            updated,
            user?.schoolId || user?.id || user?.name || 'Accountant',
            user?.name || 'Accountant'
          );
        } catch (erpErr) {
          toast.warning(
            erpErr instanceof Error
              ? `Voucher updated, but ERP General Ledger sync failed: ${erpErr.message}`
              : 'Voucher updated, but ERP General Ledger sync failed.'
          );
        }
        await recordActivityLog({
          action: `Edited Expense ${editingExpense.receiptNo || editingExpense.id}: Rs. ${numericAmount.toLocaleString()} (${formData.category}) to ${updatedPayload.paidTo}`,
          user: user?.name || 'Accountant',
          role: user?.role || 'accountant',
          type: 'finance',
        });
        toast.success(`Voucher ${editingExpense.receiptNo || ''} updated.`);
      } else {
        const isSalary = formData.category === 'salary' || formData.category === 'teachers_pay';
        const voucherNo = generateAtomicVoucherNo(isSalary ? 'BLS-SAL' : 'BLS-EXP', allExpensesRaw.length);

        const newExp: Omit<Expense, 'id'> = {
          date: formData.date,
          category: formData.category,
          amount: numericAmount,
          description: formData.description.trim(),
          paidTo: formData.paidTo.trim() || 'Vendor / Payee',
          paymentMethod: formData.paymentMethod,
          receiptNo: voucherNo,
          approvedBy: requiresApproval ? 'Pending Approval' : (user?.name || 'Finance Department'),
          recordedBy: user?.name || 'Accountant',
          teacherId: formData.teacherId || undefined,
          invoiceNo: formData.invoiceNo.trim() || undefined,
          createdAt: new Date().toISOString(),
        };

        const created = await createExpense(newExp);
        void recordExpenseToErp({ expense: created, isAdmin: isAdminOrPrincipal });
        await recordActivityLog({
          action: `Recorded Expense ${voucherNo}: Rs. ${newExp.amount.toLocaleString()} (${newExp.category}) to ${newExp.paidTo}${requiresApproval ? ' [Pending Approval]' : ''}`,
          user: user?.name || 'Accountant',
          role: user?.role || 'accountant',
          type: 'finance',
        });
        if (requiresApproval) {
          toast.info(`Voucher ${voucherNo} recorded & flagged for Admin/Principal approval (> Rs. ${approvalThreshold.toLocaleString()}).`);
        } else {
          toast.success(`Voucher ${voucherNo} (Rs ${numericAmount.toLocaleString()}) recorded.`);
        }
      }

      setIsModalOpen(false);
      setEditingExpense(null);
      setFormData({
        date: todayLocalYmd(),
        category: 'maintenance',
        amount: '',
        description: '',
        paidTo: '',
        paymentMethod: 'cash',
        teacherId: '',
        invoiceNo: '',
      });
      fetchData(true);
    } catch {
      toast.error('Failed to commit expenditure to ledger.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApproveOperationalExpense = async (row: Expense) => {
    if (!isAdminOrPrincipal) {
      toast.error('Only Admin or Principal can approve high-value expenses.');
      return;
    }
    if (isCreatorOfExpense(row)) {
      toast.error('Maker-Checker violation: Expense creator cannot approve their own entry.');
      return;
    }
    try {
      const tenantId = user?.tenantId || row.tenantId || 'bls-esakhel-main';
      await approveOperationalExpenseInErp(
        tenantId,
        { ...row, approvedBy: user?.name || 'Admin' },
        user?.schoolId || user?.id || user?.name || 'Admin',
        user?.name || 'Admin'
      );
      await updateExpense(row.id, { approvedBy: user?.name || 'Admin' });
      await recordActivityLog({
        action: `Approved high-value expense ${row.receiptNo || row.id} (Rs. ${Number(row.amount || 0).toLocaleString()})`,
        user: user?.name || 'Admin',
        role: user?.role || 'admin',
        type: 'finance',
      });
      toast.success(`Expense ${row.receiptNo || ''} approved and posted to ERP.`);
      fetchData(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve expense.');
    }
  };

  const handlePrintVoucher = (row: Expense) => {
    const schoolName =
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
      'BLS School System';
    const catLabel = (CATEGORY_MAP[row.category] || CATEGORY_MAP.other).label;
    const printActor = resolveCurrentPrintActor();
    const printedAt = new Date().toLocaleString('en-GB');
    const amountNum = Number(row.amount || 0);
    const amountWords = convertNumberToWords(amountNum);
    const esc = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>Payment Voucher - ${esc(row.receiptNo || row.id)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; }
  .box { border: 2px solid #0f172a; border-radius: 10px; padding: 20px; max-width: 182mm; margin: 0 auto; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px; }
  .school { font-size: 18px; font-weight: 800; text-transform: uppercase; }
  .sub { font-size: 12px; color: #475569; margin-top: 2px; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; font-size: 12px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 14px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
  th { background: #e2e8f0; text-transform: uppercase; font-size: 10px; }
  .right { text-align: right; font-family: monospace; font-weight: 700; }
  .words { font-size: 11px; font-style: italic; color: #334155; margin-bottom: 28px; }
  .sigs { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px; margin-top: 32px; }
  .sig { border-top: 1px solid #64748b; padding-top: 4px; text-align: center; font-size: 10px; text-transform: uppercase; color: #475569; }
  .foot { margin-top: 16px; border-top: 1px dashed #cbd5e1; padding-top: 8px; font-size: 10px; color: #64748b; display: flex; justify-content: space-between; }
</style>
</head>
<body>
  <div class="box">
    <div class="head">
      <div>
        <div class="school">${esc(schoolName)}</div>
        <div class="sub">Official Payment / Expenditure Voucher</div>
      </div>
      <div style="text-align:right;font-size:12px;">
        <div><strong>Voucher #:</strong> <span style="font-family:monospace;">${esc(row.receiptNo || row.id)}</span></div>
        <div><strong>Date:</strong> ${esc(row.date)}</div>
        <div><strong>Wallet:</strong> ${esc((row.paymentMethod || 'cash').toUpperCase())}</div>
      </div>
    </div>
    <div class="meta">
      <div><strong>Paid To (Payee):</strong> ${esc(row.paidTo || 'Vendor')}</div>
      <div><strong>Category:</strong> ${esc(catLabel)}</div>
      <div><strong>Bill / Invoice #:</strong> ${esc(row.invoiceNo || 'N/A')}</div>
      <div><strong>Approval Status:</strong> ${esc(row.approvedBy || 'Approved')}</div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Particulars / Description</th>
          <th class="right">Amount (PKR)</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${esc(row.description)}</td>
          <td class="right">Rs. ${amountNum.toLocaleString()}</td>
        </tr>
        <tr style="background:#f1f5f9;">
          <td><strong>Total Paid</strong></td>
          <td class="right">Rs. ${amountNum.toLocaleString()}</td>
        </tr>
      </tbody>
    </table>
    <div class="words"><strong>Amount in Words:</strong> ${esc(amountWords)}</div>
    <div class="sigs">
      <div class="sig">Prepared By (${esc(row.recordedBy || 'Accountant')})</div>
      <div class="sig">Approved By (${esc(row.approvedBy || 'Principal / Admin')})</div>
      <div class="sig">Receiver Signature</div>
    </div>
    <div class="foot">
      <span>Printed By: ${esc(printActor.label)}</span>
      <span>Printed: ${esc(printedAt)}</span>
    </div>
  </div>
</body>
</html>`;

    const res = printHtmlContentSafely(html, {
      title: `Payment Voucher - ${row.receiptNo || row.id}`,
      downloadFallbackFilename: `Voucher_${row.receiptNo || row.id}.html`,
    });
    if (res.method === 'download') {
      toast.info('Direct print unavailable on this device — downloaded printable voucher HTML.');
    } else if (!res.ok) {
      toast.error('Unable to start printing on this device. Please try again.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!trashTargetExpense) return;
    try {
      setIsDeletingExpense(true);
      await softDeleteExpense(trashTargetExpense.id);
      const tenantId = user?.tenantId || trashTargetExpense.tenantId || 'bls-esakhel-main';
      try {
        await reverseOperationalSourceJournals(
          tenantId,
          trashTargetExpense.id,
          user?.name || 'Accountant',
          `Soft-deleted expense ${trashTargetExpense.receiptNo || trashTargetExpense.id}`
        );
      } catch (erpErr) {
        toast.warning(
          erpErr instanceof Error
            ? `Expense moved to trash, but ERP journal reversal failed: ${erpErr.message}`
            : 'Expense moved to trash, but ERP journal reversal failed.'
        );
      }
      await recordActivityLog({
        action: `Soft-deleted expense ${trashTargetExpense.receiptNo || trashTargetExpense.id} ("${trashTargetExpense.description}", Rs. ${Number(trashTargetExpense.amount || 0).toLocaleString()})`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success('Expenditure moved to soft-deleted audit log.');
      setTrashTargetExpense(null);
      fetchData(true);
    } catch {
      toast.error('Failed to soft-delete expenditure.');
    } finally {
      setIsDeletingExpense(false);
    }
  };

  const handleRestore = async (row: Expense) => {
    try {
      const restored = await restoreExpense(row.id);
      const tenantId = user?.tenantId || row.tenantId || 'bls-esakhel-main';
      try {
        await restoreOperationalExpenseToErp(
          tenantId,
          restored,
          user?.schoolId || user?.id || user?.name || 'Accountant',
          user?.name || 'Accountant'
        );
      } catch (erpErr) {
        toast.warning(
          erpErr instanceof Error
            ? `Expense restored, but ERP General Ledger sync failed: ${erpErr.message}`
            : 'Expense restored, but ERP General Ledger sync failed.'
        );
      }
      await recordActivityLog({
        action: `Restored expense ${row.receiptNo || row.id} ("${row.description}") from trash`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success(`Restored voucher ${row.receiptNo || row.description}.`);
      fetchData(true);
    } catch {
      toast.error('Failed to restore expenditure.');
    }
  };

  const handleRunPayrollAudit = () => {
    if (!user) return;
    const res = agentPolicyEngine.execute({
      agentId: 'FIN-05',
      action: 'prepare_payroll_compliance_summary',
      caller: user,
    });
    if (res.ok) {
      setPayrollAuditMsg(res.summary);
      toast.success('FIN-05 Payroll Audit Complete');
    } else {
      toast.error(res.summary);
    }
  };

  const hasDateFilter = Boolean(dateFrom || dateTo);

  const dateFilteredExpenses = useMemo(() => {
    if (!hasDateFilter) return expenses;
    return expenses.filter((exp) => {
      const ymd = (exp.date || '').slice(0, 10);
      if (dateFrom && ymd < dateFrom) return false;
      if (dateTo && ymd > dateTo) return false;
      return true;
    });
  }, [expenses, dateFrom, dateTo, hasDateFilter]);

  const isRejectedExpense = (e: Expense) =>
    String(e.approvedBy || '').trim().toLowerCase() === 'rejected';

  const totalExpenditure = useMemo(
    () =>
      dateFilteredExpenses
        .filter((e) => !e.isContra && !isContraTransfer(e.category) && !isRejectedExpense(e))
        .reduce((sum, e) => sum + sanitizeMoney(e.amount), 0),
    [dateFilteredExpenses]
  );
  const salaryExpenditure = useMemo(
    () =>
      dateFilteredExpenses
        .filter(
          (e) =>
            !e.isContra &&
            !isContraTransfer(e.category) &&
            !isRejectedExpense(e) &&
            (e.category === 'salary' || e.category === 'teachers_pay')
        )
        .reduce((sum, e) => sum + sanitizeMoney(e.amount), 0),
    [dateFilteredExpenses]
  );
  const utilityExpenditure = useMemo(
    () =>
      dateFilteredExpenses
        .filter(
          (e) =>
            !e.isContra &&
            !isContraTransfer(e.category) &&
            !isRejectedExpense(e) &&
            ['electricity', 'water', 'maintenance', 'building_rent'].includes(e.category)
        )
        .reduce((sum, e) => sum + sanitizeMoney(e.amount), 0),
    [dateFilteredExpenses]
  );

  const activeList = useMemo(() => {
    const base = showTrash ? deletedExpenses : expenses;
    return base.filter((exp) => {
      if (!showTrash && pendingOnly && !isPendingApprovalStatus(exp)) return false;
      const ymd = (exp.date || '').slice(0, 10);
      if (dateFrom && ymd < dateFrom) return false;
      if (dateTo && ymd > dateTo) return false;
      return true;
    });
  }, [showTrash, pendingOnly, deletedExpenses, expenses, dateFrom, dateTo, isPendingApprovalStatus]);

  const mobileFilteredExpenses = useMemo(() => {
    const filtered = activeList.filter((exp) => {
      if (mobileCategoryFilter !== 'all' && exp.category !== mobileCategoryFilter) return false;
      if (mobileWalletFilter !== 'all' && exp.paymentMethod !== mobileWalletFilter) return false;
      if (!mobileSearch.trim()) return true;
      return matchesSmartSearch(
        [
          { value: exp.description, weight: 1.25 },
          { value: exp.paidTo, weight: 1.3 },
          CATEGORY_MAP[exp.category]?.label,
          exp.category,
          { value: exp.receiptNo, weight: 1.4, isId: true },
          { value: exp.invoiceNo, weight: 1.35, isId: true },
          exp.paymentMethod,
        ],
        mobileSearch
      );
    });

    return [...filtered].sort((a, b) => {
      if (mobileSortBy === 'date_asc') return new Date(a.date).getTime() - new Date(b.date).getTime();
      if (mobileSortBy === 'amount_desc') return (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (mobileSortBy === 'amount_asc') return (Number(a.amount) || 0) - (Number(b.amount) || 0);
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  }, [activeList, mobileSearch, mobileCategoryFilter, mobileWalletFilter, mobileSortBy]);

  const handleMobileExportCsv = () => {
    if (mobileFilteredExpenses.length === 0) {
      toast.error('No expense records available to export.');
      return;
    }
    const headers = ['Date', 'Voucher #', 'Category', 'Description', 'Paid To', 'Wallet', 'Amount (Rs)', 'Approval'];
    const rows = mobileFilteredExpenses.map((e) => [
      e.date,
      e.receiptNo || e.id,
      e.category,
      e.description,
      e.paidTo || '',
      e.paymentMethod,
      String(e.amount || 0),
      e.approvedBy || '',
    ]);
    exportToCSV(`${showTrash ? 'accountant_expenses_trash' : 'accountant_expense_ledger'}_${todayLocalYmd()}.csv`, headers, rows);
    toast.success('Expense ledger CSV exported.');
  };

  const hasActiveMobileFilters =
    Boolean(mobileSearch.trim()) ||
    mobileCategoryFilter !== 'all' ||
    mobileWalletFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const resetMobileFilters = () => {
    setMobileSearch('');
    setMobileCategoryFilter('all');
    setMobileWalletFilter('all');
    setDateFrom('');
    setDateTo('');
    setMobilePage(1);
  };

  const mobilePageSize = 10;
  const mobileTotalPages = Math.max(1, Math.ceil(mobileFilteredExpenses.length / mobilePageSize));
  const safeMobilePage = Math.min(mobilePage, mobileTotalPages);
  const mobilePaginatedExpenses = useMemo(() => {
    const start = (safeMobilePage - 1) * mobilePageSize;
    return mobileFilteredExpenses.slice(start, start + mobilePageSize);
  }, [mobileFilteredExpenses, safeMobilePage]);

  const columns: Column<Expense>[] = [
    {
      header: 'Date / Voucher',
      accessorKey: 'date',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="font-semibold text-slate-900 dark:text-white text-xs flex items-center gap-1.5 whitespace-nowrap">
            <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            {new Date(row.date).toLocaleDateString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">{row.receiptNo || 'EXP-REC'}</div>
        </div>
      ),
    },
    {
      header: 'Details',
      accessorKey: 'description',
      sortable: true,
      cell: (row) => {
        const cat = CATEGORY_MAP[row.category] || CATEGORY_MAP.other;
        const isContra = Boolean(row.isContra || isContraTransfer(row.category));
        const isPendingApproval = isPendingApprovalStatus(row);
        return (
          <div className="max-w-md min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 mb-1">
              <span className={cn('px-2 py-0.5 rounded text-[10px] font-semibold uppercase border inline-block whitespace-nowrap', cat.color)}>
                {cat.label}
              </span>
              {isContra && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase border bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 inline-block whitespace-nowrap">
                  Contra
                </span>
              )}
              {isPendingApproval && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase border bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800 inline-block whitespace-nowrap">
                  Pending Approval
                </span>
              )}
            </div>
            <div className="font-medium text-slate-800 dark:text-slate-200 text-xs">{row.description}</div>
          </div>
        );
      },
    },
    {
      header: 'Payee / Wallet',
      accessorKey: 'paidTo',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="font-semibold text-slate-900 dark:text-white text-xs">{row.paidTo || 'Vendor'}</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 capitalize mt-0.5">{row.paymentMethod}</div>
        </div>
      ),
    },
    {
      header: 'Amount',
      accessorKey: 'amount',
      sortable: true,
      cell: (row) => {
        const isContra = Boolean(row.isContra || isContraTransfer(row.category));
        return (
          <span
            className={cn(
              'text-xs font-bold tabular-nums whitespace-nowrap',
              isContra ? 'text-indigo-600 dark:text-indigo-400' : 'text-rose-600 dark:text-rose-400'
            )}
          >
            {formatRs(row.amount)}
          </span>
        );
      },
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => {
        const isContra = Boolean(row.isContra || isContraTransfer(row.category));
        if (showTrash) {
          return (
            <Button
              size="sm"
              onClick={() => handleRestore(row)}
              className="min-h-[44px] md:min-h-[32px] md:h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 ml-auto"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Restore
            </Button>
          );
        }
        return (
          <div className="inline-flex items-center justify-end gap-1">
            {isPendingApprovalStatus(row) && isAdminOrPrincipal && !isCreatorOfExpense(row) && (
              <Button
                size="sm"
                onClick={() => handleApproveOperationalExpense(row)}
                className="min-h-[44px] md:min-h-[32px] md:h-8 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold gap-1"
                title="Approve High-Value Expense"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Print payment voucher for ${row.description || row.receiptNo || row.id}`}
              onClick={() => handlePrintVoucher(row)}
              className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              title="Print Payment Voucher"
            >
              <Printer className="h-4 w-4" />
            </Button>
            {!isContra && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Edit expense ${row.receiptNo || row.description || row.id}`}
                onClick={() => openEditExpenseModal(row)}
                className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                title="Edit Expense"
              >
                <Edit2 className="h-4 w-4" />
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Delete expense ${row.receiptNo || row.description || row.id}`}
              onClick={() => setTrashTargetExpense(row)}
              className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              title="Soft-Delete Record"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        );
      },
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-4 sm:space-y-5 animate-pulse pb-16">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 sm:h-28 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-16 w-full rounded-2xl" />
        <Skeleton className="h-96 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-16">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight whitespace-nowrap min-w-0">
            Expenses &amp; Payroll
          </h1>
          <div className="flex items-center gap-2 min-w-0">
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="hidden sm:inline-flex min-h-[40px] px-3 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Link to="/accountant/erp?tab=cash_bank">
                Cash &amp; Vendors <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </Link>
            </Button>
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="hidden sm:inline-flex min-h-[40px] px-3 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 whitespace-nowrap"
            >
              <Link to="/accountant/erp?tab=payroll">
                Batch Payroll <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </Link>
            </Button>
            <Button
              onClick={openNewExpenseModal}
              className="w-full sm:w-auto min-h-[44px] lg:min-h-[40px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4 shrink-0" /> <span>New Expense</span>
            </Button>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible pb-0.5 -mb-0.5">
          <Button
            onClick={() => {
              const next = !pendingOnly;
              setShowTrash(false);
              setPendingOnly(next);
              setMobilePage(1);
              if (!next && searchParams.get('filter') === 'pending') {
                const nextParams = new URLSearchParams(searchParams);
                nextParams.delete('filter');
                setSearchParams(nextParams, { replace: true });
              }
            }}
            variant={pendingOnly && !showTrash ? 'default' : 'outline'}
            className={cn(
              'min-h-[44px] lg:min-h-[36px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0',
              pendingOnly && !showTrash
                ? 'bg-amber-600 hover:bg-amber-500 text-white'
                : pendingApprovalExpenses.length > 0
                  ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100/70 dark:hover:bg-amber-900/40'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            )}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" />
            <span>Pending ({pendingApprovalExpenses.length})</span>
          </Button>
          <Button
            onClick={() => {
              setPendingOnly(false);
              setShowTrash((v) => !v);
              setMobilePage(1);
            }}
            variant={showTrash ? 'default' : 'outline'}
            className={cn(
              'min-h-[44px] lg:min-h-[36px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0',
              !showTrash && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            )}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" /> <span>Trash ({deletedExpenses.length})</span>
          </Button>
          <Button
            variant="outline"
            onClick={handleRunPayrollAudit}
            className="min-h-[44px] lg:min-h-[36px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Bot className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> <span>Payroll Check</span>
          </Button>
          <Link
            to="/accountant/erp?tab=payroll"
            className="sm:hidden inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 whitespace-nowrap shrink-0"
          >
            <span>Batch Payroll</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
          <Link
            to="/accountant/erp?tab=cash_bank"
            className="sm:hidden inline-flex items-center gap-1 min-h-[44px] px-3 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 whitespace-nowrap shrink-0"
          >
            <span>Cash &amp; Vendors</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
        </div>
      </div>

      {payrollAuditMsg && (
        <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 font-medium break-words">
          {payrollAuditMsg}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[10px] sm:text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Total Expenses</p>
          <h3 className="text-base sm:text-lg lg:text-xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums truncate">
            {formatRs(totalExpenditure)}
          </h3>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Excl. contra</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[10px] sm:text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Payroll</p>
          <h3 className="text-base sm:text-lg lg:text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums truncate">
            {formatRs(salaryExpenditure)}
          </h3>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Staff salaries</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[10px] sm:text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Rent &amp; Bills</p>
          <h3 className="text-base sm:text-lg lg:text-xl font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums truncate">
            {formatRs(utilityExpenditure)}
          </h3>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Facility bills</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[10px] sm:text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Vouchers</p>
          <h3 className="text-base sm:text-lg lg:text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums truncate">{dateFilteredExpenses.length}</h3>
          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
            {hasDateFilter ? 'In range' : 'Active'}
          </p>
        </div>
      </div>

      {pendingOnly && !showTrash && (
        <div className="p-3.5 sm:p-4 rounded-2xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200 min-w-0">
            <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <div className="min-w-0">
              <p className="font-bold">
                {pendingApprovalExpenses.length} pending approval (&gt; {formatRs(approvalThreshold)})
              </p>
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                {isAdminOrPrincipal ? 'Approve to post.' : 'Admin or Principal required.'}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setPendingOnly(false);
              const nextParams = new URLSearchParams(searchParams);
              nextParams.delete('filter');
              setSearchParams(nextParams, { replace: true });
            }}
            className="min-h-[44px] sm:min-h-[38px] px-4 rounded-xl text-xs font-semibold border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 shrink-0"
          >
            Show All
          </Button>
        </div>
      )}

      {showTrash && (
        <div className="p-3.5 sm:p-4 rounded-2xl bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-rose-900 dark:text-rose-200">
            <Trash2 className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <div>
              <p className="font-bold">Trash ({deletedExpenses.length})</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                Excluded from balances.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowTrash(false)}
            className="min-h-[44px] sm:min-h-[38px] px-4 rounded-xl text-xs font-semibold border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 shrink-0"
          >
            Exit Trash
          </Button>
        </div>
      )}

      {/* Date Range Filter Bar (Desktop & Mobile) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 sm:flex sm:items-end gap-2.5 sm:gap-3 flex-1 min-w-0">
          <div className="space-y-1 min-w-0">
            <label htmlFor="exp-filter-from" className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
              From
            </label>
            <input
              id="exp-filter-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setMobilePage(1);
              }}
              className="w-full sm:w-40 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white dark:[color-scheme:dark]"
            />
          </div>
          <div className="space-y-1 min-w-0">
            <label htmlFor="exp-filter-to" className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider block">
              To
            </label>
            <input
              id="exp-filter-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setMobilePage(1);
              }}
              className="w-full sm:w-40 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white dark:[color-scheme:dark]"
            />
          </div>
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <span
            className={cn(
              'px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap',
              hasDateFilter
                ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
                : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
            )}
          >
            {hasDateFilter
              ? `${dateFrom || 'Start'} → ${dateTo || 'Today'}`
              : 'All-Time'}
          </span>
          {hasDateFilter && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
                setMobilePage(1);
              }}
              className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl text-xs font-semibold shrink-0"
            >
              Clear
            </Button>
          )}
        </div>
      </div>

      {/* Mobile Expense Cards (md:hidden) */}
      <div className="md:hidden space-y-3">
        <div className="bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5">
          <SearchBar
            value={mobileSearch}
            onChange={(val) => {
              setMobileSearch(val);
              setMobilePage(1);
            }}
            placeholder={
              showTrash ? 'Search trash...' : 'Search payee, voucher, invoice...'
            }
            ariaLabel="Search expense records"
            accentColor="emerald"
            showResultCount
            resultCount={mobileFilteredExpenses.length}
            totalCount={activeList.length}
          />
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2">
            <select
              aria-label="Filter expense category"
              value={mobileCategoryFilter}
              onChange={(e) => {
                setMobileCategoryFilter(e.target.value);
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Categories</option>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
              <option value="bank_deposit">Contra: Cash → Bank</option>
              <option value="cash_withdrawal">Contra: Bank → Cash</option>
            </select>

            <select
              aria-label="Filter payment wallet"
              value={mobileWalletFilter}
              onChange={(e) => {
                setMobileWalletFilter(e.target.value as 'all' | 'cash' | 'bank' | 'online' | 'cheque');
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Wallets</option>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
              <option value="online">Online</option>
              <option value="cheque">Cheque</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Sort expenses"
              value={mobileSortBy}
              onChange={(e) => {
                setMobileSortBy(e.target.value as 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc');
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="date_desc">Newest</option>
              <option value="date_asc">Oldest</option>
              <option value="amount_desc">Highest Amount</option>
              <option value="amount_asc">Lowest Amount</option>
            </select>
            <Button
              type="button"
              variant="outline"
              onClick={handleMobileExportCsv}
              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
            >
              <Download className="h-4 w-4 shrink-0" /> CSV
            </Button>
          </div>
          {hasActiveMobileFilters && (
            <Button
              type="button"
              variant="outline"
              onClick={resetMobileFilters}
              className="w-full min-h-[44px] px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" /> Reset Filters
            </Button>
          )}
        </div>

        {mobilePaginatedExpenses.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-3">
            <p>No matching expenses.</p>
            {hasActiveMobileFilters && (
              <Button
                type="button"
                variant="outline"
                onClick={resetMobileFilters}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
              >
                Reset Filters
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {mobilePaginatedExpenses.map((row) => {
              const cat = CATEGORY_MAP[row.category] || CATEGORY_MAP.other;
              const isContra = Boolean(row.isContra || isContraTransfer(row.category));
              return (
                <div
                  key={row.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={cn('px-2 py-0.5 rounded text-[10px] font-semibold uppercase border', cat.color)}>
                          {cat.label}
                        </span>
                        {isContra && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase border bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800">
                            Contra
                          </span>
                        )}
                        {isPendingApprovalStatus(row) && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase border bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800">
                            Pending Approval
                          </span>
                        )}
                      </div>
                      <p className="font-semibold text-slate-900 dark:text-white text-xs break-words">
                        {row.description}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'text-sm font-bold shrink-0 tabular-nums whitespace-nowrap',
                        isContra ? 'text-indigo-600 dark:text-indigo-400' : 'text-rose-600 dark:text-rose-400'
                      )}
                    >
                      {formatRs(row.amount)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/50 rounded-xl p-2.5 border border-slate-100 dark:border-slate-800">
                    <div className="flex-1 min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 block truncate">
                        {row.paidTo || 'Vendor'} &bull; <span className="capitalize">{row.paymentMethod}</span>
                      </span>
                      <span className="font-mono block truncate">{row.receiptNo || 'EXP-REC'}</span>
                    </div>
                    <span className="inline-flex items-center gap-1 shrink-0 font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                      <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      {new Date(row.date).toLocaleDateString()}
                    </span>
                  </div>

                  {showTrash ? (
                    <Button
                      size="sm"
                      onClick={() => handleRestore(row)}
                      className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="h-4 w-4 shrink-0" /> Restore
                    </Button>
                  ) : (
                    <div className={cn('grid gap-2', isContra ? 'grid-cols-2' : 'grid-cols-3')}>
                      {isPendingApprovalStatus(row) && isAdminOrPrincipal && !isCreatorOfExpense(row) && (
                        <Button
                          size="sm"
                          onClick={() => handleApproveOperationalExpense(row)}
                          className={cn(
                            'min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5',
                            isContra ? 'col-span-2' : 'col-span-3'
                          )}
                        >
                          <CheckCircle2 className="h-4 w-4 shrink-0" /> Approve
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Print payment voucher for ${row.description || row.receiptNo || row.id}`}
                        onClick={() => handlePrintVoucher(row)}
                        className="min-h-[44px] px-2 rounded-xl border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1"
                      >
                        <Printer className="h-4 w-4 shrink-0" /> Voucher
                      </Button>
                      {!isContra && (
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Edit expense ${row.receiptNo || row.description || row.id}`}
                          onClick={() => openEditExpenseModal(row)}
                          className="min-h-[44px] px-2 rounded-xl border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center justify-center gap-1"
                        >
                          <Edit2 className="h-4 w-4 shrink-0" /> Edit
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Delete expense ${row.receiptNo || row.description || row.id}`}
                        onClick={() => setTrashTargetExpense(row)}
                        className="min-h-[44px] px-2 rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1"
                      >
                        <Trash2 className="h-4 w-4 shrink-0" /> Delete
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {mobileFilteredExpenses.length > mobilePageSize && (
          <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={safeMobilePage <= 1}
              onClick={() => setMobilePage(Math.max(1, safeMobilePage - 1))}
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
            >
              Previous
            </Button>
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
              {safeMobilePage} / {mobileTotalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={safeMobilePage >= mobileTotalPages}
              onClick={() => setMobilePage(Math.min(mobileTotalPages, safeMobilePage + 1))}
              className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
            >
              Next
            </Button>
          </div>
        )}
      </div>

      {/* Desktop DataTable */}
      <div className="hidden md:block">
        <DataTable
          data={activeList}
          columns={columns}
          searchPlaceholder={showTrash ? 'Search trash...' : 'Search payee, voucher, invoice...'}
          searchKeys={['description', 'paidTo', 'category', 'receiptNo', 'invoiceNo', 'paymentMethod']}
          exportFilename={showTrash ? 'accountant_expenses_trash' : 'accountant_expense_ledger'}
          pageSize={10}
          filters={[
            {
              key: 'category',
              label: 'Category',
              options: [
                ...EXPENSE_CATEGORIES.map((c) => ({ label: c.label, value: c.value })),
                { label: 'Contra: Cash → Bank', value: 'bank_deposit' },
                { label: 'Contra: Bank → Cash', value: 'cash_withdrawal' },
              ],
            },
            {
              key: 'paymentMethod',
              label: 'Wallet',
              options: [
                { label: 'Cash', value: 'cash' },
                { label: 'Bank', value: 'bank' },
                { label: 'Online', value: 'online' },
                { label: 'Cheque', value: 'cheque' },
              ],
            },
          ]}
        />
      </div>

      <AppModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingExpense(null);
        }}
        title={editingExpense ? `Edit Voucher (${editingExpense.receiptNo || editingExpense.id})` : 'New Expense / Salary'}
        subtitle={editingExpense ? undefined : 'Single entry. Use Batch Payroll for all staff.'}
        maxWidth="lg"
      >
        <form onSubmit={handleSaveExpense} className="space-y-4">
          {Number(formData.amount) > approvalThreshold && !isAdminOrPrincipal && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                Over <strong>{formatRs(approvalThreshold)}</strong> — requires Admin/Principal approval.
              </span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
            <div>
              <label htmlFor="exp-form-date" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Date *
              </label>
              <input
                id="exp-form-date"
                required
                type="date"
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white dark:[color-scheme:dark] font-medium"
              />
            </div>

            <div>
              <label htmlFor="exp-form-category" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Category *
              </label>
              <select
                id="exp-form-category"
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value as Expense['category'] })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-medium text-slate-900 dark:text-white"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="exp-form-amount" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Amount (Rs) *
              </label>
              <input
                id="exp-form-amount"
                required
                type="number"
                min="1"
                placeholder="15000"
                value={formData.amount}
                onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div>
              <label htmlFor="exp-form-method" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Wallet *
              </label>
              <select
                id="exp-form-method"
                value={formData.paymentMethod}
                onChange={(e) => setFormData({ ...formData, paymentMethod: e.target.value as Expense['paymentMethod'] })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-medium text-slate-900 dark:text-white"
              >
                <option value="cash">Cash Box</option>
                <option value="bank">Bank Deposit</option>
                {editingExpense && editingExpense.paymentMethod === 'cheque' && (
                  <option value="cheque">Cheque (Legacy)</option>
                )}
                {editingExpense && editingExpense.paymentMethod === 'online' && (
                  <option value="online">Online (Legacy)</option>
                )}
              </select>
            </div>

            {(formData.category === 'salary' || formData.category === 'teachers_pay') && teachers.length > 0 && (
              <div className="sm:col-span-2">
                <label htmlFor="exp-form-teacher" className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 block mb-1.5">
                  Link Teacher
                </label>
                <select
                  id="exp-form-teacher"
                  value={formData.teacherId}
                  onChange={(e) => handleTeacherSelect(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-emerald-50/50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 text-base sm:text-sm font-medium text-slate-900 dark:text-white"
                >
                  <option value="">Select teacher (optional)</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.designation || 'Teacher'}) — {formatRs(t.monthlySalary || 0)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="exp-form-paid-to" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Payee *
              </label>
              <input
                id="exp-form-paid-to"
                required
                type="text"
                placeholder="Payee or vendor name"
                value={formData.paidTo}
                onChange={(e) => setFormData({ ...formData, paidTo: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div>
              <label htmlFor="exp-form-invoice" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Invoice #
              </label>
              <input
                id="exp-form-invoice"
                type="text"
                placeholder="Optional"
                value={formData.invoiceNo}
                onChange={(e) => setFormData({ ...formData, invoiceNo: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="exp-form-description" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Description *
              </label>
              <textarea
                id="exp-form-description"
                required
                rows={2}
                placeholder="Expense or salary details"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="w-full min-h-[76px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 resize-none"
              />
            </div>
          </div>

          <div className="pt-4 flex flex-col-reverse sm:flex-row justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5"
            >
              <Receipt className="h-4 w-4" />
              {isSubmitting ? 'Saving...' : editingExpense ? 'Update Voucher' : 'Record Voucher'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Soft-Delete Confirmation Modal */}
      <AppModal
        isOpen={!!trashTargetExpense}
        onClose={() => setTrashTargetExpense(null)}
        title="Move to Trash?"
        subtitle="Restorable anytime."
        maxWidth="sm"
      >
        {trashTargetExpense && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Voucher #:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-right">
                  {trashTargetExpense.receiptNo || 'EXP-REC'}
                </span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Payee / Wallet:</span>
                <span className="font-semibold text-slate-900 dark:text-white capitalize text-right">
                  {trashTargetExpense.paidTo || 'Vendor'} ({trashTargetExpense.paymentMethod})
                </span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Amount:</span>
                <span className="font-extrabold text-rose-600 dark:text-rose-400 text-right tabular-nums whitespace-nowrap">
                  {formatRs(trashTargetExpense.amount)}
                </span>
              </div>
              <div className="pt-1.5 border-t border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 break-words">
                {trashTargetExpense.description}
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setTrashTargetExpense(null)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeletingExpense}
                onClick={handleConfirmDelete}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Trash2 className="h-4 w-4" />
                {isDeletingExpense ? 'Moving...' : 'Move to Trash'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
