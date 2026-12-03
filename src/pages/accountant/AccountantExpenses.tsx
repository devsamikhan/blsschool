import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Expense, User } from '@/types';
import {
  getAllExpensesWithDeleted,
  getAllTeachers,
  createExpense,
  softDeleteExpense,
  restoreExpense,
  recordActivityLog,
} from '@/lib/api';
import { EXPENSE_CATEGORIES, generateAtomicVoucherNo, isContraTransfer } from '@/lib/financeEngine';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  Plus,
  Trash2,
  Calendar,
  Receipt,
  Bot,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { agentPolicyEngine } from '@/lib/agents/agentPolicyEngine';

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
  bank_deposit: { label: 'Contra: Cash -> Bank', color: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800' },
  cash_withdrawal: { label: 'Contra: Bank -> Cash', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  other: { label: 'General / Other', color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700' },
};

export function AccountantExpenses() {
  const { user } = useAuth();
  const [allExpensesRaw, setAllExpensesRaw] = useState<Expense[]>([]);
  const [teachers, setTeachers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showTrash, setShowTrash] = useState(false);
  const [payrollAuditMsg, setPayrollAuditMsg] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [trashTargetExpense, setTrashTargetExpense] = useState<Expense | null>(null);
  const [isDeletingExpense, setIsDeletingExpense] = useState(false);

  // Mobile card list search / filter / pagination state
  const [mobileSearch, setMobileSearch] = useState('');
  const [mobileCategoryFilter, setMobileCategoryFilter] = useState('all');
  const [mobileWalletFilter, setMobileWalletFilter] = useState<'all' | 'cash' | 'bank' | 'online' | 'cheque'>('all');
  const [mobilePage, setMobilePage] = useState(1);

  const [formData, setFormData] = useState({
    date: new Date().toLocaleDateString('en-CA'),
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

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [e, t] = await Promise.all([getAllExpensesWithDeleted(), getAllTeachers()]);
      setAllExpensesRaw(e.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()));
      setTeachers(t.filter((teacher) => teacher.status === 'active'));
    } catch {
      toast.error('Failed to synchronize expense ledger.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.EXPENSE_CHANGE, fetchData);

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

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.amount || isNaN(Number(formData.amount)) || Number(formData.amount) <= 0 || !formData.description) {
      toast.error('Please provide a valid amount and description.');
      return;
    }

    try {
      setIsSubmitting(true);
      const isSalary = formData.category === 'salary' || formData.category === 'teachers_pay';
      const voucherNo = generateAtomicVoucherNo(isSalary ? 'BLS-SAL' : 'BLS-EXP', allExpensesRaw.length);

      const newExp: Omit<Expense, 'id'> = {
        date: formData.date,
        category: formData.category,
        amount: Number(formData.amount),
        description: formData.description.trim(),
        paidTo: formData.paidTo.trim() || 'Vendor / Payee',
        paymentMethod: formData.paymentMethod,
        receiptNo: voucherNo,
        approvedBy: user?.name || 'Finance Department',
        recordedBy: user?.name || 'Accountant',
        teacherId: formData.teacherId || undefined,
        invoiceNo: formData.invoiceNo.trim() || undefined,
        createdAt: new Date().toISOString(),
      };

      await createExpense(newExp);
      await recordActivityLog({
        action: `Recorded Expense ${voucherNo}: Rs. ${newExp.amount.toLocaleString()} (${newExp.category}) to ${newExp.paidTo}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success(`Voucher ${voucherNo} (Rs ${Number(formData.amount).toLocaleString()}) recorded.`);
      setIsModalOpen(false);
      setFormData({
        date: new Date().toLocaleDateString('en-CA'),
        category: 'maintenance',
        amount: '',
        description: '',
        paidTo: '',
        paymentMethod: 'cash',
        teacherId: '',
        invoiceNo: '',
      });
      fetchData();
    } catch {
      toast.error('Failed to commit expenditure to ledger.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!trashTargetExpense) return;
    try {
      setIsDeletingExpense(true);
      await softDeleteExpense(trashTargetExpense.id);
      await recordActivityLog({
        action: `Soft-deleted expense ${trashTargetExpense.receiptNo || trashTargetExpense.id} ("${trashTargetExpense.description}", Rs. ${Number(trashTargetExpense.amount || 0).toLocaleString()})`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success('Expenditure moved to soft-deleted audit log.');
      setTrashTargetExpense(null);
      fetchData();
    } catch {
      toast.error('Failed to soft-delete expenditure.');
    } finally {
      setIsDeletingExpense(false);
    }
  };

  const handleRestore = async (row: Expense) => {
    try {
      await restoreExpense(row.id);
      await recordActivityLog({
        action: `Restored expense ${row.receiptNo || row.id} ("${row.description}") from trash`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success(`Restored voucher ${row.receiptNo || row.description}.`);
      fetchData();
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

  const totalExpenditure = useMemo(
    () => expenses.filter((e) => !e.isContra && !isContraTransfer(e.category)).reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses]
  );
  const salaryExpenditure = useMemo(
    () => expenses.filter((e) => e.category === 'salary' || e.category === 'teachers_pay').reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses]
  );
  const utilityExpenditure = useMemo(
    () => expenses.filter((e) => ['electricity', 'water', 'maintenance', 'building_rent'].includes(e.category)).reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses]
  );

  const activeList = showTrash ? deletedExpenses : expenses;
  const mobileFilteredExpenses = useMemo(() => {
    const q = mobileSearch.trim().toLowerCase();
    return activeList.filter((exp) => {
      if (mobileCategoryFilter !== 'all' && exp.category !== mobileCategoryFilter) return false;
      if (mobileWalletFilter !== 'all' && exp.paymentMethod !== mobileWalletFilter) return false;
      if (!q) return true;
      return (
        exp.description.toLowerCase().includes(q) ||
        (exp.paidTo || '').toLowerCase().includes(q) ||
        exp.category.toLowerCase().includes(q) ||
        (exp.receiptNo || '').toLowerCase().includes(q)
      );
    });
  }, [activeList, mobileSearch, mobileCategoryFilter, mobileWalletFilter]);

  const hasActiveMobileFilters =
    Boolean(mobileSearch.trim()) || mobileCategoryFilter !== 'all' || mobileWalletFilter !== 'all';

  const resetMobileFilters = () => {
    setMobileSearch('');
    setMobileCategoryFilter('all');
    setMobileWalletFilter('all');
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
      header: 'Date & Voucher #',
      accessorKey: 'date',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="font-semibold text-slate-900 dark:text-white text-xs flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-slate-400" />
            {new Date(row.date).toLocaleDateString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">{row.receiptNo || 'EXP-REC'}</div>
        </div>
      ),
    },
    {
      header: 'Category & Description',
      accessorKey: 'description',
      sortable: true,
      cell: (row) => {
        const cat = CATEGORY_MAP[row.category] || CATEGORY_MAP.other;
        const isContra = Boolean(row.isContra || isContraTransfer(row.category));
        return (
          <div className="max-w-md">
            <div className="flex flex-wrap items-center gap-1.5 mb-1">
              <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border inline-block', cat.color)}>
                {cat.label}
              </span>
              {isContra && (
                <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 inline-block">
                  Contra
                </span>
              )}
            </div>
            <div className="font-medium text-slate-800 dark:text-slate-200 text-xs">{row.description}</div>
          </div>
        );
      },
    },
    {
      header: 'Paid To / Wallet',
      accessorKey: 'paidTo',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="font-semibold text-slate-900 dark:text-white text-xs">{row.paidTo || 'Vendor'}</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 capitalize mt-0.5">Via {row.paymentMethod}</div>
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
            Rs {Number(row.amount || 0).toLocaleString()}
          </span>
        );
      },
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) =>
        showTrash ? (
          <Button
            size="sm"
            onClick={() => handleRestore(row)}
            className="min-h-[44px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 ml-auto"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Restore
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setTrashTargetExpense(row)}
            className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 ml-auto"
            title="Soft-Delete Record"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-16 w-full rounded-2xl" />
        <Skeleton className="h-96 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Expense Registry &amp; Teacher Payroll
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Track operational expenses, utility bills, building rent, and teacher salary disbursements.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full lg:w-auto">
          <Button
            onClick={() => setShowTrash((v) => !v)}
            variant={showTrash ? 'default' : 'outline'}
            className={cn(
              'min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0',
              !showTrash && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            )}
          >
            <Trash2 className="h-4 w-4 shrink-0" /> <span>Trash ({deletedExpenses.length})</span>
          </Button>
          <Button
            variant="outline"
            onClick={handleRunPayrollAudit}
            className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <Bot className="h-4 w-4 text-indigo-500 shrink-0" /> <span>FIN-05 Payroll Preview</span>
          </Button>
          <Button
            onClick={() => setIsModalOpen(true)}
            className="col-span-2 sm:col-span-1 min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 whitespace-normal leading-tight text-center min-w-0"
          >
            <Plus className="h-4 w-4 shrink-0" /> <span>Record Expense / Salary</span>
          </Button>
        </div>
      </div>

      {payrollAuditMsg && (
        <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 font-medium">
          {payrollAuditMsg}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Gross Expenditures</p>
          <h3 className="text-xl xl:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums">
            Rs {totalExpenditure.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Excludes contra transfers</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Payroll &amp; Salaries</p>
          <h3 className="text-xl xl:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
            Rs {salaryExpenditure.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Staff &amp; teacher disbursements</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Rent &amp; Utilities</p>
          <h3 className="text-xl xl:text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums">
            Rs {utilityExpenditure.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Building &amp; facility bills</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Vouchers Logged</p>
          <h3 className="text-xl xl:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">{expenses.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Active ledger entries</p>
        </div>
      </div>

      {showTrash && (
        <div className="p-4 rounded-2xl bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-rose-900 dark:text-rose-200">
            <Trash2 className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0" />
            <div>
              <p className="font-bold">Trash Audit View Active ({deletedExpenses.length} soft-deleted vouchers)</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                Soft-deleted expenditures are excluded from wallet balances. Click Restore on any row to reinstate it.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowTrash(false)}
            className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 shrink-0"
          >
            Exit Trash View
          </Button>
        </div>
      )}

      {/* Mobile Expense Cards (md:hidden) */}
      <div className="md:hidden space-y-3">
        <div className="bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={mobileSearch}
              onChange={(e) => {
                setMobileSearch(e.target.value);
                setMobilePage(1);
              }}
              placeholder={showTrash ? 'Search trash expenses...' : 'Search description, payee, voucher #...'}
              className="w-full min-h-[44px] pl-9 pr-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            {mobileSearch && (
              <button
                type="button"
                data-compact="true"
                onClick={() => {
                  setMobileSearch('');
                  setMobilePage(1);
                }}
                aria-label="Clear expense search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2">
            <select
              aria-label="Filter expense category"
              value={mobileCategoryFilter}
              onChange={(e) => {
                setMobileCategoryFilter(e.target.value);
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">Category: All ({activeList.length})</option>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
              <option value="bank_deposit">Contra: Cash -&gt; Bank</option>
              <option value="cash_withdrawal">Contra: Bank -&gt; Cash</option>
            </select>

            <select
              aria-label="Filter payment wallet"
              value={mobileWalletFilter}
              onChange={(e) => {
                setMobileWalletFilter(e.target.value as 'all' | 'cash' | 'bank' | 'online' | 'cheque');
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Wallets</option>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
              <option value="online">Online</option>
              <option value="cheque">Cheque</option>
            </select>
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
            <p>No matching expense records found.</p>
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
                        <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border', cat.color)}>
                          {cat.label}
                        </span>
                        {isContra && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800">
                            Contra
                          </span>
                        )}
                      </div>
                      <p className="font-bold text-slate-900 dark:text-white text-xs break-words">
                        {row.description}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'text-sm font-extrabold shrink-0 tabular-nums whitespace-nowrap',
                        isContra ? 'text-indigo-600 dark:text-indigo-400' : 'text-rose-600 dark:text-rose-400'
                      )}
                    >
                      Rs {Number(row.amount || 0).toLocaleString()}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/50 rounded-xl p-2.5 border border-slate-100 dark:border-slate-800">
                    <div className="flex-1 min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 block truncate">
                        {row.paidTo || 'Vendor'} &bull; <span className="capitalize">Via {row.paymentMethod}</span>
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
                      className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="h-4 w-4 shrink-0" /> Restore Voucher
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setTrashTargetExpense(row)}
                      className="w-full min-h-[44px] px-3 rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="h-4 w-4 shrink-0" /> Delete
                    </Button>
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
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Page {safeMobilePage} of {mobileTotalPages}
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
          data={showTrash ? deletedExpenses : expenses}
          columns={columns}
          searchPlaceholder={showTrash ? 'Search soft-deleted expenses...' : 'Search expenses by description, payee, or receipt #...'}
          searchKeys={['description', 'paidTo', 'category', 'receiptNo']}
          exportFilename={showTrash ? 'accountant_expenses_trash' : 'accountant_expense_ledger'}
          pageSize={10}
          filters={[
            {
              key: 'category',
              label: 'Category',
              options: [
                ...EXPENSE_CATEGORIES.map((c) => ({ label: c.label, value: c.value })),
                { label: 'Contra: Cash -> Bank', value: 'bank_deposit' },
                { label: 'Contra: Bank -> Cash', value: 'cash_withdrawal' },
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
        onClose={() => setIsModalOpen(false)}
        title="Record Expense or Teacher Salary"
        subtitle="Log operational expenditure or link directly to a teacher payroll entry."
        maxWidth="lg"
      >
        <form onSubmit={handleAddExpense} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Expense Date *
              </label>
              <input
                required
                type="date"
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white font-medium"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Expense Category *
              </label>
              <select
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value as Expense['category'] })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Amount (Rs) *
              </label>
              <input
                required
                type="number"
                min="1"
                placeholder="e.g. 15000"
                value={formData.amount}
                onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Payment Wallet *
              </label>
              <select
                value={formData.paymentMethod}
                onChange={(e) => setFormData({ ...formData, paymentMethod: e.target.value as Expense['paymentMethod'] })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="cash">Cash in Hand (Cash Wallet)</option>
                <option value="bank">Bank Transfer (Bank Wallet)</option>
                <option value="cheque">Bank Cheque (Bank Wallet)</option>
                <option value="online">Online Payment (Bank Wallet)</option>
              </select>
            </div>

            {(formData.category === 'salary' || formData.category === 'teachers_pay') && teachers.length > 0 && (
              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 block mb-1.5">
                  Link Teacher (Auto-fills Monthly Salary)
                </label>
                <select
                  value={formData.teacherId}
                  onChange={(e) => handleTeacherSelect(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-emerald-50/50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value="">-- Select Teacher (Optional) --</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.designation || 'Teacher'}) — Salary: Rs {(t.monthlySalary || 0).toLocaleString()}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Paid To / Payee Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. WAPDA, Landlord, or Teacher Name"
                value={formData.paidTo}
                onChange={(e) => setFormData({ ...formData, paidTo: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Vendor Invoice / Bill #
              </label>
              <input
                type="text"
                placeholder="Optional bill reference"
                value={formData.invoiceNo}
                onChange={(e) => setFormData({ ...formData, invoiceNo: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5">
                Description &amp; Details *
              </label>
              <textarea
                required
                rows={2}
                placeholder="Details of expense or salary month..."
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                className="w-full min-h-[76px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 resize-none"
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
              {isSubmitting ? 'Recording...' : 'Record Voucher'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Soft-Delete Confirmation Modal */}
      <AppModal
        isOpen={!!trashTargetExpense}
        onClose={() => setTrashTargetExpense(null)}
        title="Move Expense to Trash?"
        subtitle="Soft-deleted entries are archived in the audit log and can be restored anytime"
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
                  Rs {Number(trashTargetExpense.amount || 0).toLocaleString()}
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
