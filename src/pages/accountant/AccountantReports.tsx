import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  fetchFinancialReportFromRust,
  FinancialAuditReport,
  exportToCSV,
} from '@/lib/rustReports';
import {
  getAllClasses,
  getAllFeeRecords,
  getAllUsers,
  getAllExpenses,
  createParentNotification,
} from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  buildWhatsAppReminderUrl,
  computeDualWalletStats,
  isAdvanceFeeRecord,
  sanitizeMoney,
  todayLocalYmd,
} from '@/lib/financeEngine';
import { Class, Expense, FeeRecord, User } from '@/types';
import { Button } from '@/components/ui/button';
import { Link } from 'react-router-dom';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
  Search,
  X,
  CheckCircle2,
  FileDown,
  MessageCircle,
  CreditCard,
  ChevronDown,
  Copy,
  BellRing,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EVENTS, useEventListener } from '@/lib/events';
import { toast } from 'sonner';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';

export function AccountantReports() {
  const { user } = useAuth();
  const [report, setReport] = useState<FinancialAuditReport | null>(null);
  const [classes, setClasses] = useState<Class[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [selectedClassId, setSelectedClassId] = useState<string>('__ALL__');
  const [defaulterSearch, setDefaulterSearch] = useState('');
  const [mobileDefaulterPage, setMobileDefaulterPage] = useState(1);
  const [selectedDefaulterIds, setSelectedDefaulterIds] = useState<string[]>([]);
  const [isSendingBatchPush, setIsSendingBatchPush] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);
  const printedTimestamp = new Date().toLocaleString('en-GB');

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
  const billableFees = useMemo(() => fees.filter((f) => !isAdvanceFeeRecord(f)), [fees]);

  const classRecoveryRows = useMemo(() => {
    return classes.map((cls) => {
      const clsFees = billableFees.filter((f) => f.classId === cls.id);
      const billed = clsFees.reduce((s, f) => s + sanitizeMoney(f.totalFee), 0);
      const collected = computeDualWalletStats(clsFees, []).totalIncome;
      const pending = clsFees.reduce((s, f) => s + sanitizeMoney(f.balance), 0);
      const rate = billed > 0 ? Math.min(100, Math.round((collected / billed) * 100)) : 0;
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
  }, [classes, billableFees]);

  const visibleClassRecoveryRows = useMemo(() => {
    if (selectedClassId === '__ALL__') return classRecoveryRows;
    return classRecoveryRows.filter((row) => row.classId === selectedClassId);
  }, [classRecoveryRows, selectedClassId]);

  const defaultersList = useMemo(() => {
    const byStudent = new Map<
      string,
      {
        studentId: string;
        classId: string;
        studentName: string;
        fatherName?: string;
        regNo: string;
        className: string;
        phone: string;
        dueAmount: number;
        unpaidCount: number;
      }
    >();
    for (const f of billableFees) {
      if (sanitizeMoney(f.balance) <= 0) continue;
      const stu = students.find((s) => s.id === f.studentId);
      const rawPhone = stu?.whatsappPhone || stu?.phone || '';
      const normalizedPhone = formatPkPhone(rawPhone) || rawPhone || 'N/A';
      const current = byStudent.get(f.studentId) || {
        studentId: f.studentId,
        classId: f.classId || stu?.classId || '',
        studentName: f.studentName,
        fatherName: stu?.fatherName,
        regNo: stu?.regNo || stu?.schoolId || 'N/A',
        className: f.className,
        phone: normalizedPhone,
        dueAmount: 0,
        unpaidCount: 0,
      };
      current.dueAmount += sanitizeMoney(f.balance);
      current.unpaidCount += 1;
      byStudent.set(f.studentId, current);
    }
    return Array.from(byStudent.values()).sort((a, b) => b.dueAmount - a.dueAmount);
  }, [billableFees, students]);

  const filteredDefaulters = useMemo(() => {
    const q = defaulterSearch.trim().toLowerCase();
    return defaultersList.filter((d) => {
      if (selectedClassId !== '__ALL__' && d.classId !== selectedClassId) {
        return false;
      }
      if (!q) return true;
      return (
        d.studentName.toLowerCase().includes(q) ||
        d.regNo.toLowerCase().includes(q) ||
        d.className.toLowerCase().includes(q) ||
        d.phone.toLowerCase().includes(q)
      );
    });
  }, [defaultersList, defaulterSearch, selectedClassId]);

  const mobileDefaulterPageSize = 15;
  const mobileDefaulterTotalPages = Math.max(1, Math.ceil(filteredDefaulters.length / mobileDefaulterPageSize));
  const safeMobileDefaulterPage = Math.min(mobileDefaulterPage, mobileDefaulterTotalPages);
  const mobilePaginatedDefaulters = useMemo(() => {
    const start = (safeMobileDefaulterPage - 1) * mobileDefaulterPageSize;
    return filteredDefaulters.slice(start, start + mobileDefaulterPageSize);
  }, [filteredDefaulters, safeMobileDefaulterPage]);

  const selectedDefaulterSet = useMemo(() => new Set(selectedDefaulterIds), [selectedDefaulterIds]);
  const selectedDefaulters = useMemo(
    () => defaultersList.filter((d) => selectedDefaulterSet.has(d.studentId)),
    [defaultersList, selectedDefaulterSet]
  );
  const selectedDefaultersTotal = useMemo(
    () => selectedDefaulters.reduce((sum, d) => sum + d.dueAmount, 0),
    [selectedDefaulters]
  );
  const allFilteredSelected =
    filteredDefaulters.length > 0 &&
    filteredDefaulters.every((d) => selectedDefaulterSet.has(d.studentId));

  const toggleDefaulterSelection = (studentId: string) => {
    setSelectedDefaulterIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId]
    );
  };

  const toggleSelectAllFiltered = () => {
    const visibleIds = filteredDefaulters.map((d) => d.studentId);
    if (allFilteredSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedDefaulterIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedDefaulterIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleCopySelectedDefaultersSummary = async () => {
    if (selectedDefaulters.length === 0) return;
    const lines = [
      `BLS Fee Defaulters Summary (${todayLocalYmd()})`,
      `Selected: ${selectedDefaulters.length} Student(s) | Total Due: Rs. ${selectedDefaultersTotal.toLocaleString()}`,
      '----------------------------------------',
      ...selectedDefaulters.map(
        (d, idx) =>
          `${idx + 1}. ${d.studentName} (${d.regNo}) — ${d.className} | ${d.unpaidCount} challan(s) | Due: Rs. ${d.dueAmount.toLocaleString()} | Phone: ${d.phone}`
      ),
    ];
    const summaryText = lines.join('\n');
    try {
      await navigator.clipboard.writeText(summaryText);
      toast.success(`Copied summary for ${selectedDefaulters.length} defaulter(s) to clipboard.`);
    } catch {
      toast.error('Clipboard copy unavailable on this device.');
    }
  };

  const handleQueueBatchAppPushReminder = async () => {
    if (selectedDefaulters.length === 0) return;
    setIsSendingBatchPush(true);
    try {
      const nowIso = new Date().toISOString();
      await Promise.all(
        selectedDefaulters.map((d) =>
          createParentNotification({
            studentId: d.studentId,
            studentName: d.studentName,
            studentRegNo: d.regNo !== 'N/A' ? d.regNo : undefined,
            classId: d.classId,
            className: d.className,
            title: 'Fee Reminder: Outstanding Dues',
            message: `Assalam-o-Alaikum, gentle reminder that Rs. ${d.dueAmount.toLocaleString()} (${d.unpaidCount} unpaid challan${d.unpaidCount === 1 ? '' : 's'}) is pending for ${d.studentName}. Please clear dues at the Accounts Office.`,
            type: 'fee',
            senderName: user?.name || 'Accounts Office',
            senderRole: user?.role || 'accountant',
            channel: 'push',
            isRead: false,
            createdAt: nowIso,
          })
        )
      );
      toast.success(`Queued batch App Push reminder for ${selectedDefaulters.length} defaulter(s).`);
      setSelectedDefaulterIds([]);
    } catch {
      toast.error('Failed to queue batch app push reminders.');
    } finally {
      setIsSendingBatchPush(false);
    }
  };

  const handleDownloadA4Pdf = async () => {
    setIsDownloadingPdf(true);
    try {
      const schoolName =
        (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
        'BLS School System';
      const selectedCls = classes.find((c) => c.id === selectedClassId);
      const scopeLabel = selectedCls
        ? `${selectedCls.name}${selectedCls.section ? ` (${selectedCls.section})` : ''}`
        : 'All Classes';

      const downloaded = await downloadA4ReportViaPythonOrPrint(
        {
          title: 'Institutional Financial Audit & Recovery Report',
          subtitle: `Class-Wise Fee Recovery, Defaulters Master List & Dual-Wallet Reconciliation (${scopeLabel})`,
          docRef: `FIN-AUDIT-${todayLocalYmd()}`,
          schoolName,
          filename: `BLS_Financial_Audit_${todayLocalYmd()}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt: printedTimestamp,
          summary: [
            { label: 'Total Invoiced', value: `Rs. ${(report?.total_invoiced || 0).toLocaleString()}` },
            { label: 'Recovered Fees', value: `Rs. ${(report?.total_collected || 0).toLocaleString()}` },
            { label: 'Outstanding Dues', value: `Rs. ${(report?.total_pending || 0).toLocaleString()}` },
            { label: 'Cash + Bank Net', value: `Rs. ${dualWallet.netBalance.toLocaleString()}` },
          ],
          sections: [
            {
              heading: 'Class-Wise Fee Recovery Audit',
              headers: ['Class', 'Invoices', 'Billed (Rs)', 'Collected (Rs)', 'Pending (Rs)', 'Recovery %'],
              rows: visibleClassRecoveryRows.map((row) => [
                row.className,
                row.invoicesCount,
                row.billed.toLocaleString(),
                row.collected.toLocaleString(),
                row.pending.toLocaleString(),
                `${row.rate}%`,
              ]),
            },
            {
              heading: 'Defaulters Master List',
              headers: ['Reg No', 'Student Name', 'Class', 'Contact (+923...)', 'Unpaid Challans', 'Due (Rs)'],
              rows: filteredDefaulters.map((d) => [
                d.regNo,
                d.studentName,
                d.className,
                formatPkPhone(d.phone) || d.phone || 'N/A',
                d.unpaidCount,
                d.dueAmount.toLocaleString(),
              ]),
            },
            {
              heading: 'Fee Collection Breakdown',
              headers: ['Status Category', 'Records Count', 'Aggregated Amount (Rs)'],
              rows: (report?.fee_status_breakdown || []).map((row) => [
                row.status,
                row.count,
                row.total_amount.toLocaleString(),
              ]),
            },
          ],
        },
        () => {
          toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
          window.print();
        }
      );

      if (downloaded) {
        toast.success('Official Financial Audit A4 PDF downloaded.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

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
    exportToCSV(`financial_audit_${todayLocalYmd()}.csv`, headers, rows);
    toast.success('Financial Audit CSV Exported');
  };

  const handleExportDefaultersCSV = () => {
    const headers = ['RegNo', 'Student Name', 'Class', 'Contact', 'Unpaid Challans', 'Total Due (Rs)'];
    const rows = filteredDefaulters.map((d) => [
      d.regNo,
      d.studentName,
      d.className,
      formatPkPhone(d.phone) || d.phone || 'N/A',
      String(d.unpaidCount),
      String(d.dueAmount),
    ]);
    exportToCSV(`defaulters_master_list_${todayLocalYmd()}.csv`, headers, rows);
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
        <Skeleton className="h-64 w-full rounded-2xl" />
        <Skeleton className="h-72 w-full rounded-2xl" />
        <Skeleton className="h-52 w-full rounded-2xl" />
        <Skeleton className="h-14 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 print:space-y-4 print:pb-0 print:bg-white print:text-slate-900">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col gap-4 print:hidden">
        <div className="min-w-0 w-full">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Institutional Financial Audit &amp; Recovery Report
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1 shrink-0">
              <Sparkles className="h-3 w-3" /> Live Reconciled
            </span>
          </div>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Class-wise fee recovery %, defaulters master list, dual-wallet balances, and audit breakdown.
          </p>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full">
          <select
            aria-label="Filter report by class"
            value={selectedClassId}
            onChange={(e) => {
              setSelectedClassId(e.target.value);
              setMobileDefaulterPage(1);
            }}
            className="col-span-2 sm:w-44 min-h-[44px] h-11 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="__ALL__">All Classes</option>
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.name}{cls.section ? ` (${cls.section})` : ''}
              </option>
            ))}
          </select>

          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setIsRefreshing(true);
              loadReport();
            }}
            disabled={isRefreshing}
            className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isRefreshing && 'animate-spin')} />
            <span>Refresh</span>
          </Button>

          {/* Clean 4-Control Toolbar: Export Dropdown on Mobile & Desktop */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                <span>Export</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={handleExportCSV} className="min-h-[40px] text-xs font-medium">
                <Download className="h-3.5 w-3.5 mr-2" /> Audit Summary CSV
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportDefaultersCSV} className="min-h-[40px] text-xs font-medium">
                <Download className="h-3.5 w-3.5 mr-2" /> Defaulters CSV
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            size="sm"
            variant="outline"
            disabled={isDownloadingPdf}
            onClick={() => void handleDownloadA4Pdf()}
            className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-bold border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <FileDown className="h-3.5 w-3.5 shrink-0" />
            <span>{isDownloadingPdf ? 'Generating...' : 'Download A4 PDF'}</span>
          </Button>

          <Button
            size="sm"
            onClick={() => window.print()}
            className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <Printer className="h-3.5 w-3.5 shrink-0" /> <span>Print Official Report</span>
          </Button>
        </div>
      </div>

      {/* Print-Only Institutional Letterhead */}
      <div className="hidden print:flex items-center justify-between gap-4 pb-3 border-b-2 border-slate-800">
        <div className="min-w-0">
          <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">
            Institutional Financial Audit &amp; Recovery Report
          </h1>
          <p className="text-[11px] text-slate-600 font-medium">
            Class-Wise Fee Recovery, Defaulters Master List &amp; Dual-Wallet Reconciliation
          </p>
        </div>
        <div className="text-right text-[11px] text-slate-700 shrink-0 tabular-nums">
          <p className="font-bold">
            Printed By: {printActor.label}
          </p>
          <p className="font-mono text-[10px]">
            Printed: {printedTimestamp}
          </p>
          <p className="font-mono text-[10px]">
            Audited: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : new Date().toLocaleTimeString()}
          </p>
        </div>
      </div>

      {/* 4 Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 print:grid-cols-4 print:gap-3">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-xs font-bold uppercase tracking-wider">Total Invoiced</span>
            <Receipt className="h-4 w-4 text-indigo-600 dark:text-indigo-400 print:text-indigo-700 shrink-0" />
          </div>
          <h3 className="text-xl xl:text-2xl print:text-base font-extrabold text-slate-900 dark:text-white print:text-slate-900 mt-2 tabular-nums">
            Rs. {(report?.total_invoiced || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-0.5">Total Billed Fees</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-xs font-bold uppercase tracking-wider">Recovered Fees</span>
            <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400 print:text-emerald-700 shrink-0" />
          </div>
          <h3 className="text-xl xl:text-2xl print:text-base font-extrabold text-emerald-600 dark:text-emerald-400 print:text-emerald-700 mt-2 tabular-nums">
            Rs. {(report?.total_collected || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-semibold mt-0.5 tabular-nums">
            {report?.collection_rate_pct || 0}% Recovery Rate
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-xs font-bold uppercase tracking-wider">Outstanding Dues</span>
            <TrendingDown className="h-4 w-4 text-rose-600 dark:text-rose-400 print:text-rose-700 shrink-0" />
          </div>
          <h3 className="text-xl xl:text-2xl print:text-base font-extrabold text-rose-600 dark:text-rose-400 print:text-rose-700 mt-2 tabular-nums">
            Rs. {(report?.total_pending || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-0.5 tabular-nums">{defaultersList.length} Pending Students</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-xs font-bold uppercase tracking-wider">Cash + Bank Net</span>
            <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-400 print:text-blue-700 shrink-0" />
          </div>
          <h3 className="text-xl xl:text-2xl print:text-base font-extrabold text-slate-900 dark:text-white print:text-slate-900 mt-2 tabular-nums">
            Rs. {dualWallet.netBalance.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
            <span className="whitespace-nowrap">Cash: {dualWallet.cashBalance.toLocaleString()}</span>
            <span className="text-slate-300 dark:text-slate-600 print:text-slate-400" aria-hidden="true">|</span>
            <span className="whitespace-nowrap">Bank: {dualWallet.bankBalance.toLocaleString()}</span>
          </p>
        </div>
      </div>

      {/* Class-Wise Fee Recovery Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:bg-white print:border-slate-300 print:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 print:text-slate-800 flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400 print:text-indigo-700 shrink-0" /> Class-Wise Fee Recovery Audit
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600 tabular-nums">{visibleClassRecoveryRows.length} Classes</span>
        </div>

        {/* Batch Defaulter Action Bar */}
        {selectedDefaulters.length > 0 && (
          <div className="sticky top-2 z-20 p-3 sm:p-3.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold tabular-nums">
                {selectedDefaulters.length} Selected
              </span>
              <span className="text-slate-200 font-medium tabular-nums">
                Total Due: <strong>Rs. {selectedDefaultersTotal.toLocaleString()}</strong>
              </span>
              <button
                type="button"
                onClick={() => setSelectedDefaulterIds([])}
                className="text-[11px] text-slate-300 hover:text-white underline ml-1"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopySelectedDefaultersSummary()}
                className="min-h-[44px] md:min-h-[34px] px-3 rounded-lg border-slate-600 bg-slate-800/80 hover:bg-slate-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span>Copy Selected Defaulters Summary</span>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSendingBatchPush}
                onClick={() => void handleQueueBatchAppPushReminder()}
                className="min-h-[44px] md:min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <BellRing className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isSendingBatchPush
                    ? 'Queuing Reminders...'
                    : 'Queue Batch App Push Reminder'}
                </span>
              </Button>
            </div>
          </div>
        )}

        {/* Mobile Stacked Cards */}
        <div className="md:hidden print:hidden space-y-2.5">
          {filteredDefaulters.length > 0 && (
            <div className="flex items-center justify-between gap-2 px-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Select all matching ({filteredDefaulters.length})</span>
              </label>
              {selectedDefaulters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDefaulterIds([])}
                  className="text-xs font-semibold text-slate-500 dark:text-slate-400 underline"
                >
                  Clear ({selectedDefaulters.length})
                </button>
              )}
            </div>
          )}
          {visibleClassRecoveryRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
              No classes available yet.
            </div>
          ) : (
            visibleClassRecoveryRows.map((row) => (
              <div
                key={row.classId}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white truncate min-w-0">{row.className}</span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0 tabular-nums whitespace-nowrap">
                    {row.rate}% Recovery
                  </span>
                </div>
                <div className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                  <div className="flex items-center justify-between min-[420px]:block gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Billed</span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">
                      Rs {row.billed.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between min-[420px]:block gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Recovered</span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      Rs {row.collected.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between min-[420px]:block min-[420px]:text-right gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Pending</span>
                    <span className="font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                      Rs {row.pending.toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop & Print Table */}
        <div className="hidden md:block print:block overflow-x-auto print:overflow-visible rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="print:table-header-group">
              <tr className="bg-slate-50 dark:bg-slate-800/80 print:bg-slate-100 border-b border-slate-200 dark:border-slate-700 print:border-slate-300 text-slate-600 dark:text-slate-300 print:text-slate-800 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5">Class</th>
                <th className="p-3.5 text-right">Billed (Rs)</th>
                <th className="p-3.5 text-right">Recovered (Rs)</th>
                <th className="p-3.5 text-right">Pending (Rs)</th>
                <th className="p-3.5 text-right">Recovery %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200">
              {visibleClassRecoveryRows.map((row) => (
                <tr key={row.classId} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 print:break-inside-avoid">
                  <td className="p-3.5 font-bold text-slate-900 dark:text-white print:text-slate-900">{row.className}</td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 print:text-slate-800">
                    {row.billed.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-bold">
                    {row.collected.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400 print:text-rose-700 font-bold">
                    {row.pending.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-extrabold tabular-nums text-slate-900 dark:text-slate-200 print:text-slate-900">
                    {row.rate}%
                  </td>
                </tr>
              ))}
              {visibleClassRecoveryRows.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500 dark:text-slate-400 print:text-slate-600">
                    No classes available yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Defaulters Master List */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:bg-white print:border-slate-300 print:shadow-none">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 print:text-slate-800 flex items-center gap-2 tabular-nums">
            <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 print:text-rose-700 shrink-0" /> Defaulters Master List (
            {defaulterSearch.trim() || selectedClassId !== '__ALL__'
              ? `${filteredDefaulters.length} / ${defaultersList.length}`
              : defaultersList.length})
          </h2>

          <div className="relative w-full sm:w-72 print:hidden">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={defaulterSearch}
              onChange={(e) => {
                setDefaulterSearch(e.target.value);
                setMobileDefaulterPage(1);
              }}
              placeholder="Search student, RegNo, class, phone..."
              className="w-full min-h-[44px] pl-9 pr-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            {defaulterSearch && (
              <button
                type="button"
                data-compact="true"
                onClick={() => {
                  setDefaulterSearch('');
                  setMobileDefaulterPage(1);
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-9 w-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                title="Clear search"
                aria-label="Clear defaulter search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Batch Defaulter Action Bar */}
        {selectedDefaulters.length > 0 && (
          <div className="sticky top-2 z-20 p-3 sm:p-3.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold tabular-nums">
                {selectedDefaulters.length} Selected
              </span>
              <span className="text-slate-200 font-medium tabular-nums">
                Total Due: <strong>Rs. {selectedDefaultersTotal.toLocaleString()}</strong>
              </span>
              <button
                type="button"
                onClick={() => setSelectedDefaulterIds([])}
                className="text-[11px] text-slate-300 hover:text-white underline ml-1"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopySelectedDefaultersSummary()}
                className="min-h-[44px] md:min-h-[34px] px-3 rounded-lg border-slate-600 bg-slate-800/80 hover:bg-slate-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span>Copy Selected Defaulters Summary</span>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSendingBatchPush}
                onClick={() => void handleQueueBatchAppPushReminder()}
                className="min-h-[44px] md:min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <BellRing className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isSendingBatchPush
                    ? 'Queuing Reminders...'
                    : 'Queue Batch App Push Reminder'}
                </span>
              </Button>
            </div>
          </div>
        )}

        {/* Mobile Stacked Cards */}
        <div className="md:hidden print:hidden space-y-2.5">
          {filteredDefaulters.length > 0 && (
            <div className="flex items-center justify-between gap-2 px-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Select all matching ({filteredDefaulters.length})</span>
              </label>
              {selectedDefaulters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDefaulterIds([])}
                  className="text-xs font-semibold text-slate-500 dark:text-slate-400 underline"
                >
                  Clear ({selectedDefaulters.length})
                </button>
              )}
            </div>
          )}
          {defaultersList.length === 0 ? (
            <div className="p-6 text-center text-emerald-600 dark:text-emerald-400 font-semibold text-xs rounded-xl border border-dashed border-emerald-200 dark:border-emerald-800 flex flex-col items-center justify-center gap-1.5">
              <CheckCircle2 className="h-6 w-6" />
              <span>Zero defaulters — 100% fee clearance!</span>
            </div>
          ) : filteredDefaulters.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
              No defaulters match &ldquo;{defaulterSearch}&rdquo;.
            </div>
          ) : (
            <>
              {mobilePaginatedDefaulters.map((d, i) => {
                const isChecked = selectedDefaulterSet.has(d.studentId);
                return (
                <div
                  key={`${d.studentId}-${i}`}
                  className={cn(
                    'p-3.5 rounded-xl border space-y-2.5 text-xs transition-colors',
                    isChecked
                      ? 'border-emerald-400 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40'
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex items-start gap-2.5 flex-1 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleDefaulterSelection(d.studentId)}
                        aria-label={`Select ${d.studentName}`}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white truncate">{d.studentName}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          <span className="font-mono">{d.regNo}</span> &bull; {d.className}
                        </p>
                      </div>
                    </label>
                    <span className="font-extrabold text-rose-600 dark:text-rose-400 shrink-0 tabular-nums whitespace-nowrap">
                      Rs {d.dueAmount.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px] text-slate-600 dark:text-slate-300">
                    <span className="font-mono truncate min-w-0 flex-1">{d.phone}</span>
                    <span className="font-semibold shrink-0 tabular-nums whitespace-nowrap">{d.unpaidCount} Unpaid Challans</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Button
                      asChild
                      size="sm"
                      className={cn(
                        'min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5',
                        d.phone === 'N/A' && 'col-span-2'
                      )}
                    >
                      <Link to={`/accountant/fees?student=${encodeURIComponent(d.studentId)}`}>
                        <CreditCard className="h-4 w-4 shrink-0" /> Collect
                      </Link>
                    </Button>
                    {d.phone !== 'N/A' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          window.open(
                            buildWhatsAppReminderUrl(
                              d.phone,
                              d.studentName,
                              d.fatherName,
                              d.dueAmount,
                              'Outstanding Dues'
                            ),
                            '_blank'
                          )
                        }
                        className="min-h-[44px] rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <MessageCircle className="h-4 w-4 shrink-0" /> WhatsApp
                      </Button>
                    )}
                  </div>
                </div>
                );
              })}
              {filteredDefaulters.length > mobileDefaulterPageSize && (
                <div className="flex items-center justify-between gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={safeMobileDefaulterPage <= 1}
                    onClick={() => setMobileDefaulterPage(Math.max(1, safeMobileDefaulterPage - 1))}
                    className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
                  >
                    Previous
                  </Button>
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                    Page {safeMobileDefaulterPage} of {mobileDefaulterTotalPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={safeMobileDefaulterPage >= mobileDefaulterTotalPages}
                    onClick={() => setMobileDefaulterPage(Math.min(mobileDefaulterTotalPages, safeMobileDefaulterPage + 1))}
                    className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Desktop & Print Table */}
        <div className="hidden md:block print:block overflow-x-auto print:overflow-visible rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="print:table-header-group">
              <tr className="bg-slate-50 dark:bg-slate-800/80 print:bg-slate-100 border-b border-slate-200 dark:border-slate-700 print:border-slate-300 text-slate-600 dark:text-slate-300 print:text-slate-800 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5 w-10 print:hidden">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    aria-label="Select all visible defaulters"
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                  />
                </th>
                <th className="p-3.5">RegNo</th>
                <th className="p-3.5">Student Name</th>
                <th className="p-3.5">Class</th>
                <th className="p-3.5">Contact</th>
                <th className="p-3.5 text-right">Challans</th>
                <th className="p-3.5 text-right">Balance Due (Rs)</th>
                <th className="p-3.5 text-right print:hidden">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200">
              {filteredDefaulters.map((d, i) => {
                const isChecked = selectedDefaulterSet.has(d.studentId);
                return (
                <tr
                  key={`${d.studentId}-${i}`}
                  className={cn(
                    'hover:bg-slate-50/50 dark:hover:bg-slate-800/40 print:break-inside-avoid transition-colors',
                    isChecked && 'bg-emerald-50/40 dark:bg-emerald-950/20'
                  )}
                >
                  <td className="p-3.5 print:hidden">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleDefaulterSelection(d.studentId)}
                      aria-label={`Select ${d.studentName}`}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                    />
                  </td>
                  <td className="p-3.5 font-mono text-slate-500 dark:text-slate-400 print:text-slate-600">{d.regNo}</td>
                  <td className="p-3.5 font-bold text-slate-900 dark:text-white print:text-slate-900">{d.studentName}</td>
                  <td className="p-3.5 text-slate-700 dark:text-slate-200 print:text-slate-700">{d.className}</td>
                  <td className="p-3.5 font-mono text-slate-500 dark:text-slate-400 print:text-slate-600">{d.phone}</td>
                  <td className="p-3.5 text-right text-slate-700 dark:text-slate-200 print:text-slate-800 font-semibold tabular-nums">
                    {d.unpaidCount}
                  </td>
                  <td className="p-3.5 text-right font-extrabold text-rose-600 dark:text-rose-400 print:text-rose-700 tabular-nums whitespace-nowrap">
                    Rs {d.dueAmount.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right print:hidden">
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        asChild
                        size="sm"
                        className="min-h-[32px] h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                      >
                        <Link to={`/accountant/fees?student=${encodeURIComponent(d.studentId)}`}>
                          Collect
                        </Link>
                      </Button>
                      {d.phone !== 'N/A' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          title="Send WhatsApp Reminder"
                          onClick={() =>
                            window.open(
                              buildWhatsAppReminderUrl(
                                d.phone,
                                d.studentName,
                                d.fatherName,
                                d.dueAmount,
                                'Outstanding Dues'
                              ),
                              '_blank'
                            )
                          }
                          className="min-h-[32px] h-8 w-8 p-0 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
                );
              })}
              {defaultersList.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-semibold">
                    <div className="flex flex-col items-center justify-center gap-1.5">
                      <CheckCircle2 className="h-6 w-6" />
                      <span>Zero defaulters — 100% fee clearance!</span>
                    </div>
                  </td>
                </tr>
              ) : filteredDefaulters.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-slate-500 dark:text-slate-400 print:text-slate-600">
                    No defaulters match &ldquo;{defaulterSearch}&rdquo;.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Fee Status Breakdown Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4 print:bg-white print:border-slate-300 print:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 print:text-slate-800 flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-emerald-600 dark:text-emerald-400 print:text-emerald-700 shrink-0" /> Fee Collection Breakdown
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600 font-mono">
            Audited: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
          </span>
        </div>

        {/* Batch Defaulter Action Bar */}
        {selectedDefaulters.length > 0 && (
          <div className="sticky top-2 z-20 p-3 sm:p-3.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold tabular-nums">
                {selectedDefaulters.length} Selected
              </span>
              <span className="text-slate-200 font-medium tabular-nums">
                Total Due: <strong>Rs. {selectedDefaultersTotal.toLocaleString()}</strong>
              </span>
              <button
                type="button"
                onClick={() => setSelectedDefaulterIds([])}
                className="text-[11px] text-slate-300 hover:text-white underline ml-1"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopySelectedDefaultersSummary()}
                className="min-h-[44px] md:min-h-[34px] px-3 rounded-lg border-slate-600 bg-slate-800/80 hover:bg-slate-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Copy className="h-3.5 w-3.5 shrink-0" />
                <span>Copy Selected Defaulters Summary</span>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isSendingBatchPush}
                onClick={() => void handleQueueBatchAppPushReminder()}
                className="min-h-[44px] md:min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <BellRing className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isSendingBatchPush
                    ? 'Queuing Reminders...'
                    : 'Queue Batch App Push Reminder'}
                </span>
              </Button>
            </div>
          </div>
        )}

        {/* Mobile Stacked Cards */}
        <div className="md:hidden print:hidden space-y-2.5">
          {filteredDefaulters.length > 0 && (
            <div className="flex items-center justify-between gap-2 px-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Select all matching ({filteredDefaulters.length})</span>
              </label>
              {selectedDefaulters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedDefaulterIds([])}
                  className="text-xs font-semibold text-slate-500 dark:text-slate-400 underline"
                >
                  Clear ({selectedDefaulters.length})
                </button>
              )}
            </div>
          )}
          {report?.fee_status_breakdown && report.fee_status_breakdown.length > 0 ? (
            report.fee_status_breakdown.map((row) => (
              <div
                key={row.status}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <span
                      className={cn(
                        'w-2 h-2 rounded-full shrink-0',
                        row.status.includes('Paid') ? 'bg-emerald-500' : 'bg-rose-500'
                      )}
                    />
                    <span className="truncate">{row.status}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 pl-4 tabular-nums">
                    {row.count} Invoices
                  </p>
                </div>
                <span className="font-extrabold text-slate-900 dark:text-white shrink-0 tabular-nums whitespace-nowrap">
                  Rs. {row.total_amount.toLocaleString()}
                </span>
              </div>
            ))
          ) : (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
              No fee records in database.
            </div>
          )}
        </div>

        {/* Desktop & Print Table */}
        <div className="hidden md:block print:block overflow-x-auto print:overflow-visible rounded-xl border border-slate-200 dark:border-slate-800 print:border-slate-300">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="print:table-header-group">
              <tr className="bg-slate-50 dark:bg-slate-800/80 print:bg-slate-100 border-b border-slate-200 dark:border-slate-700 print:border-slate-300 text-slate-600 dark:text-slate-300 print:text-slate-800 font-bold uppercase text-[10px] tracking-wider">
                <th className="p-3.5">Payment Status Category</th>
                <th className="p-3.5">Records Count</th>
                <th className="p-3.5 text-right">Aggregated Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200 font-medium">
              {report?.fee_status_breakdown && report.fee_status_breakdown.length > 0 ? (
                report.fee_status_breakdown.map((row) => (
                  <tr key={row.status} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition-colors print:break-inside-avoid">
                    <td className="p-3.5 font-bold text-slate-900 dark:text-white print:text-slate-900 flex items-center gap-2">
                      <span
                        className={cn(
                          'w-2 h-2 rounded-full shrink-0',
                          row.status.includes('Paid') ? 'bg-emerald-500' : 'bg-rose-500'
                        )}
                      />
                      {row.status}
                    </td>
                    <td className="p-3.5 font-semibold text-slate-700 dark:text-slate-200 print:text-slate-800 tabular-nums">
                      {row.count} Invoices
                    </td>
                    <td className="p-3.5 text-right font-extrabold text-slate-900 dark:text-white print:text-slate-900 tabular-nums whitespace-nowrap">
                      Rs. {row.total_amount.toLocaleString()}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="p-8 text-center text-slate-500 dark:text-slate-400 print:text-slate-600">
                    No fee records in database.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Official Audit Security Footer */}
      <div className="p-4 bg-slate-50 dark:bg-slate-800/40 print:bg-slate-50 border border-slate-200 dark:border-slate-800 print:border-slate-300 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 print:text-slate-700 print:break-inside-avoid">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 print:text-emerald-700 shrink-0" />
          <span>BLS Institutional Finance Auditor &bull; Supabase Cloud + Local Cache Reconciled</span>
        </div>
        <span className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300 print:text-slate-800">
          Printed By: {printActor.label} &bull; {printedTimestamp} &bull; Ledger Reconciled
        </span>
      </div>
    </div>
  );
}
