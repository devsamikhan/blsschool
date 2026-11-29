import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  fetchFinancialReportFromRust,
  FinancialAuditReport,
  exportToCSV,
} from '@/lib/rustReports';
import { getAllClasses, getAllFeeRecords, getAllUsers, getAllExpenses } from '@/lib/api';
import { computeDualWalletStats } from '@/lib/financeEngine';
import { Class, Expense, FeeRecord, User } from '@/types';
import { Button } from '@/components/ui/button';
import {
  Printer,
  BarChart3,
  TrendingUp,
  TrendingDown,
  DollarSign,
  Download,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Receipt,
  Users,
  AlertTriangle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EVENTS, useEventListener } from '@/lib/events';
import { toast } from 'sonner';

export function AccountantReports() {
  const [report, setReport] = useState<FinancialAuditReport | null>(null);
  const [classes, setClasses] = useState<Class[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadReport = useCallback(async () => {
    setIsLoading(true);
    try {
      const [data, allCls, allFees, allUsers, allExp] = await Promise.all([
        fetchFinancialReportFromRust(),
        getAllClasses(),
        getAllFeeRecords(),
        getAllUsers(),
        getAllExpenses(),
      ]);
      setReport(data);
      setClasses(allCls);
      setFees(allFees);
      setStudents(allUsers.filter((u) => u.role === 'student'));
      setExpenses(allExp);
    } catch {
      toast.error('Failed to compute financial audit report.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  useEventListener(EVENTS.FEE_CHANGE, loadReport);
  useEventListener(EVENTS.EXPENSE_CHANGE, loadReport);

  const dualWallet = useMemo(() => computeDualWalletStats(fees, expenses), [fees, expenses]);

  const classRecoveryRows = useMemo(() => {
    return classes.map((cls) => {
      const clsFees = fees.filter((f) => f.classId === cls.id);
      const billed = clsFees.reduce((s, f) => s + (Number(f.totalFee) || 0), 0);
      const collected = clsFees.reduce((s, f) => s + (Number(f.paid) || 0), 0);
      const pending = clsFees.reduce((s, f) => s + (Number(f.balance) || 0), 0);
      const rate = billed > 0 ? Math.round((collected / billed) * 100) : 0;
      return {
        classId: cls.id,
        className: `${cls.name}${cls.section ? ` (${cls.section})` : ''}`,
        invoicesCount: clsFees.length,
        billed,
        collected,
        pending,
        rate,
      };
    });
  }, [classes, fees]);

  const defaultersList = useMemo(() => {
    const byStudent = new Map<string, { studentName: string; regNo: string; className: string; phone: string; dueAmount: number; unpaidCount: number }>();
    for (const f of fees) {
      if ((Number(f.balance) || 0) <= 0) continue;
      const stu = students.find((s) => s.id === f.studentId);
      const current = byStudent.get(f.studentId) || {
        studentName: f.studentName,
        regNo: stu?.regNo || stu?.schoolId || 'N/A',
        className: f.className,
        phone: stu?.whatsappPhone || stu?.phone || 'N/A',
        dueAmount: 0,
        unpaidCount: 0,
      };
      current.dueAmount += Number(f.balance) || 0;
      current.unpaidCount += 1;
      byStudent.set(f.studentId, current);
    }
    return Array.from(byStudent.values()).sort((a, b) => b.dueAmount - a.dueAmount);
  }, [fees, students]);

  const handleExportCSV = () => {
    if (!report) return;
    const headers = ['Financial Metric', 'Value'];
    const rows = [
      ['Total Invoiced Revenue', `Rs. ${report.total_invoiced.toLocaleString()}`],
      ['Total Collected Amount', `Rs. ${report.total_collected.toLocaleString()}`],
      ['Total Outstanding Dues', `Rs. ${report.total_pending.toLocaleString()}`],
      ['Fee Recovery Rate', `${report.collection_rate_pct}%`],
      ['Cash Box Balance (Net)', `Rs. ${dualWallet.cashBalance.toLocaleString()}`],
      ['Bank Balance (Net)', `Rs. ${dualWallet.bankBalance.toLocaleString()}`],
      ['Pure Expenses (Excl. Contra)', `Rs. ${dualWallet.totalExpense.toLocaleString()}`],
    ];
    exportToCSV(`financial_audit_${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    toast.success('Financial Audit CSV Exported');
  };

  const handleExportDefaultersCSV = () => {
    const headers = ['RegNo', 'Student Name', 'Class', 'Contact', 'Unpaid Challans', 'Total Due (Rs)'];
    const rows = defaultersList.map((d) => [
      d.regNo,
      d.studentName,
      d.className,
      d.phone,
      String(d.unpaidCount),
      String(d.dueAmount),
    ]);
    exportToCSV(`defaulters_master_list_${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    toast.success('Defaulters Master List CSV Exported');
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 print:hidden">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Institutional Financial Audit &amp; Recovery Report
            </h1>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
              <Sparkles className="h-3 w-3" /> Live Reconciled
            </span>
          </div>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Class-wise fee recovery %, defaulters master list, dual-wallet balances, and audit breakdown.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setIsRefreshing(true);
              loadReport();
            }}
            disabled={isRefreshing}
            className="h-9 px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
            Refresh
          </Button>

          <Button
            size="sm"
            variant="outline"
            onClick={handleExportCSV}
            className="h-9 px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="h-3.5 w-3.5" /> Audit CSV
          </Button>

          <Button
            size="sm"
            variant="outline"
            onClick={handleExportDefaultersCSV}
            className="h-9 px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="h-3.5 w-3.5" /> Defaulters CSV
          </Button>

          <Button
            size="sm"
            onClick={() => window.print()}
            className="h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs flex items-center gap-1.5"
          >
            <Printer className="h-3.5 w-3.5" /> Print Report
          </Button>
        </div>
      </div>

      {/* 4 Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 print:grid-cols-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Total Invoiced</span>
            <Receipt className="h-4 w-4 text-indigo-600" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            Rs. {(report?.total_invoiced || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Total Billed Fees</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Recovered Fees</span>
            <TrendingUp className="h-4 w-4 text-emerald-600" />
          </div>
          <h3 className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-2">
            Rs. {(report?.total_collected || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
            {report?.collection_rate_pct || 0}% Recovery Rate
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Outstanding Dues</span>
            <TrendingDown className="h-4 w-4 text-rose-600" />
          </div>
          <h3 className="text-2xl font-extrabold text-rose-600 dark:text-rose-400 mt-2">
            Rs. {(report?.total_pending || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">{defaultersList.length} Pending Students</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-bold uppercase tracking-wider">Cash + Bank Net</span>
            <BarChart3 className="h-4 w-4 text-blue-600" />
          </div>
          <h3 className="text-2xl font-extrabold text-slate-900 dark:text-white mt-2">
            Rs. {dualWallet.netBalance.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Cash: {dualWallet.cashBalance.toLocaleString()} | Bank: {dualWallet.bankBalance.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Class-Wise Fee Recovery Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-600" /> Class-Wise Fee Recovery Audit
          </h2>
          <span className="text-xs text-slate-400">{classRecoveryRows.length} Classes</span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5">Class</th>
                <th className="p-3.5 text-right">Billed (Rs)</th>
                <th className="p-3.5 text-right">Recovered (Rs)</th>
                <th className="p-3.5 text-right">Pending (Rs)</th>
                <th className="p-3.5 text-right">Recovery %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {classRecoveryRows.map((row) => (
                <tr key={row.classId}>
                  <td className="p-3.5 font-bold text-slate-900 dark:text-white">{row.className}</td>
                  <td className="p-3.5 text-right font-mono">{row.billed.toLocaleString()}</td>
                  <td className="p-3.5 text-right font-mono text-emerald-600 font-bold">{row.collected.toLocaleString()}</td>
                  <td className="p-3.5 text-right font-mono text-rose-600 font-bold">{row.pending.toLocaleString()}</td>
                  <td className="p-3.5 text-right font-extrabold">{row.rate}%</td>
                </tr>
              ))}
              {classRecoveryRows.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-slate-400">
                    No classes available yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Defaulters Master List */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-rose-600" /> Defaulters Master List ({defaultersList.length})
          </h2>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5">RegNo</th>
                <th className="p-3.5">Student Name</th>
                <th className="p-3.5">Class</th>
                <th className="p-3.5">Contact</th>
                <th className="p-3.5 text-right">Challans</th>
                <th className="p-3.5 text-right">Balance Due (Rs)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {defaultersList.map((d, i) => (
                <tr key={`${d.regNo}-${i}`}>
                  <td className="p-3.5 font-mono text-slate-500">{d.regNo}</td>
                  <td className="p-3.5 font-bold text-slate-900 dark:text-white">{d.studentName}</td>
                  <td className="p-3.5 text-slate-600 dark:text-slate-300">{d.className}</td>
                  <td className="p-3.5 font-mono text-slate-500">{d.phone}</td>
                  <td className="p-3.5 text-right">{d.unpaidCount}</td>
                  <td className="p-3.5 text-right font-extrabold text-rose-600">Rs {d.dueAmount.toLocaleString()}</td>
                </tr>
              ))}
              {defaultersList.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-emerald-600 font-semibold">
                    Zero defaulters — 100% fee clearance!
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Fee Status Breakdown Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-emerald-600" /> Fee Collection Breakdown
          </h2>
          <span className="text-xs text-slate-400 font-mono">
            Audited: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
          </span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5">Payment Status Category</th>
                <th className="p-3.5">Records Count</th>
                <th className="p-3.5 text-right">Aggregated Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-medium">
              {report?.fee_status_breakdown && report.fee_status_breakdown.length > 0 ? (
                report.fee_status_breakdown.map((row) => (
                  <tr key={row.status} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="p-3.5 font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <span
                        className={cn(
                          'w-2 h-2 rounded-full',
                          row.status.includes('Paid') ? 'bg-emerald-500' : 'bg-rose-500'
                        )}
                      />
                      {row.status}
                    </td>
                    <td className="p-3.5 font-semibold text-slate-700 dark:text-slate-300">{row.count} Invoices</td>
                    <td className="p-3.5 text-right font-extrabold text-slate-900 dark:text-white">
                      Rs. {row.total_amount.toLocaleString()}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="p-8 text-center text-slate-400">
                    No fee records in database.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Official Audit Security Footer */}
      <div className="p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl flex items-center justify-between text-xs text-slate-500">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <span>BLS Institutional Finance Auditor &bull; Supabase Cloud + Local Cache Reconciled</span>
        </div>
        <span className="font-mono text-[11px]">Ledger Reconciled</span>
      </div>
    </div>
  );
}
