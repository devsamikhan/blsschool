import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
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
  getFinanceLaunchConfig,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import {
  buildWhatsAppReminderMessage,
  calculateStudentAdvanceWallet,
  computeDualWalletStats,
  formatRs,
  isAdvanceFeeRecord,
  resolveReceivedAmount,
  roundMoney,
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
  Receipt,
  Users,
  AlertTriangle,
  CheckCircle2,
  FileDown,
  MessageCircle,
  MessageSquareText,
  CreditCard,
  ChevronDown,
  Copy,
  BellRing,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch } from '@/lib/search/smartSearch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EVENTS, useEventListener } from '@/lib/events';
import { toast } from 'sonner';
import { formatPkPhone } from '@/lib/phoneUtils';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { openSms } from '@/lib/sms';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';

export function AccountantReports() {
  const { user, activeTenant } = useAuth();
  const [report, setReport] = useState<FinancialAuditReport | null>(null);
  const [classes, setClasses] = useState<Class[]>([]);
  const [rawFees, setRawFees] = useState<FeeRecord[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [linkedParentStudentIds, setLinkedParentStudentIds] = useState<Set<string>>(() => new Set());
  const [rawExpenses, setRawExpenses] = useState<Expense[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [selectedClassId, setSelectedClassId] = useState<string>('__ALL__');
  const [defaulterSearch, setDefaulterSearch] = useState('');
  const [mobileDefaulterPage, setMobileDefaulterPage] = useState(1);
  const [selectedDefaulterIds, setSelectedDefaulterIds] = useState<string[]>([]);
  const [isSendingBatchPush, setIsSendingBatchPush] = useState(false);
  const [isDefaultersOpen, setIsDefaultersOpen] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const hasLoadedRef = useRef(false);
  const batchPushLockRef = useRef(false);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadReport = useCallback(async (silent = false) => {
    if (!silent && !hasLoadedRef.current) {
      setIsLoading(true);
    }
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
      setRawFees(allFees);
      setStudents(allUsers.filter((u) => u.role === 'student'));
      const linked = new Set<string>();
      for (const u of allUsers) {
        if (u.role === 'parent' && Array.isArray(u.studentIds)) {
          for (const sid of u.studentIds) {
            if (typeof sid === 'string' && sid.trim()) {
              linked.add(sid.trim());
            }
          }
        }
      }
      setLinkedParentStudentIds(linked);
      setRawExpenses(allExp);
    } catch {
      toast.error('Failed to compute financial audit report.');
    } finally {
      hasLoadedRef.current = true;
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const scheduleSilentRefresh = useCallback(() => {
    if (silentRefreshTimerRef.current) {
      clearTimeout(silentRefreshTimerRef.current);
    }
    silentRefreshTimerRef.current = setTimeout(() => {
      silentRefreshTimerRef.current = null;
      void loadReport(true);
    }, 150);
  }, [loadReport]);

  useEffect(() => {
    return () => {
      if (silentRefreshTimerRef.current) {
        clearTimeout(silentRefreshTimerRef.current);
      }
    };
  }, []);

  useEventListener(EVENTS.FEE_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.EXPENSE_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.USER_CHANGE, scheduleSilentRefresh);
  useEventListener(EVENTS.CLASS_CHANGE, scheduleSilentRefresh);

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

  const dualWallet = useMemo(() => computeDualWalletStats(fees, expenses), [fees, expenses]);
  const billableFees = useMemo(
    () => fees.filter((f) => !f.isDeleted && !isAdvanceFeeRecord(f)),
    [fees]
  );
  const scopedBillableFees = useMemo(() => {
    if (selectedClassId === '__ALL__') return billableFees;
    return billableFees.filter((f) => f.classId === selectedClassId);
  }, [billableFees, selectedClassId]);
  const scopedWallet = useMemo(() => {
    if (selectedClassId === '__ALL__') return dualWallet;
    return computeDualWalletStats(scopedBillableFees, []);
  }, [selectedClassId, dualWallet, scopedBillableFees]);

  const scopedStatusBreakdown = useMemo(() => {
    let paidCount = 0;
    let paidTotal = 0;
    let partialCount = 0;
    let partialBalance = 0;
    let pendingCount = 0;
    let pendingBalance = 0;

    for (const f of scopedBillableFees) {
      if (f.isDeleted) continue;
      const totalFee = roundMoney(sanitizeMoney(f.totalFee));
      const paid = roundMoney(Math.min(totalFee, resolveReceivedAmount(f)));
      const balance = Math.max(0, roundMoney(totalFee - paid));
      if (f.status === 'paid') {
        paidCount += 1;
        paidTotal += paid;
      } else if (f.status === 'partial') {
        partialCount += 1;
        partialBalance += balance;
      } else if (f.status === 'pending' || f.status === 'overdue') {
        pendingCount += 1;
        pendingBalance += balance;
      }
    }

    return [
      {
        status: 'Fully Paid',
        count: paidCount,
        total_amount: roundMoney(paidTotal),
      },
      {
        status: 'Partial Payment (Balance Due)',
        count: partialCount,
        total_amount: roundMoney(partialBalance),
      },
      {
        status: 'Pending / Overdue',
        count: pendingCount,
        total_amount: roundMoney(pendingBalance),
      },
    ];
  }, [scopedBillableFees]);

  const revenueSummary = useMemo(() => {
    const totalInvoiced = roundMoney(
      scopedBillableFees.reduce((s, f) => s + sanitizeMoney(f.totalFee), 0)
    );
    const totalPending = roundMoney(
      scopedBillableFees.reduce((s, f) => {
        const totalFee = roundMoney(sanitizeMoney(f.totalFee));
        const paid = roundMoney(Math.min(totalFee, resolveReceivedAmount(f)));
        return s + Math.max(0, roundMoney(totalFee - paid));
      }, 0)
    );
    const cashBankCollected = computeDualWalletStats(scopedBillableFees, []).totalIncome;
    let advanceSettled = 0;
    for (const f of scopedBillableFees) {
      if (f.payments && f.payments.length > 0) {
        for (const p of f.payments) {
          if (p.method === 'advance') {
            advanceSettled += sanitizeMoney(p.amount);
          }
        }
      }
    }
    const rAdvanceSettled = roundMoney(advanceSettled);
    const totalSettled = roundMoney(cashBankCollected + rAdvanceSettled);
    const cashBankRatePct =
      totalInvoiced > 0
        ? Math.max(0, Math.min(100, Number(((cashBankCollected / totalInvoiced) * 100).toFixed(1))))
        : 0;
    return {
      totalInvoiced,
      totalPending,
      cashBankCollected,
      advanceSettled: rAdvanceSettled,
      totalSettled,
      cashBankRatePct,
    };
  }, [scopedBillableFees]);

  const classRecoveryRows = useMemo(() => {
    return classes.map((cls) => {
      const clsFees = billableFees.filter((f) => f.classId === cls.id);
      const billed = clsFees.reduce((s, f) => s + sanitizeMoney(f.totalFee), 0);
      const collected = computeDualWalletStats(clsFees, []).totalIncome;
      const pending = roundMoney(
        clsFees.reduce((s, f) => {
          const totalFee = roundMoney(sanitizeMoney(f.totalFee));
          const paid = roundMoney(Math.min(totalFee, resolveReceivedAmount(f)));
          return s + Math.max(0, roundMoney(totalFee - paid));
        }, 0)
      );
      const rate = billed > 0 ? Math.max(0, Math.min(100, Math.round((collected / billed) * 100))) : 0;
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

  const classRecoveryTotals = useMemo(() => {
    const billed = roundMoney(visibleClassRecoveryRows.reduce((s, r) => s + r.billed, 0));
    const collected = roundMoney(visibleClassRecoveryRows.reduce((s, r) => s + r.collected, 0));
    const pending = roundMoney(visibleClassRecoveryRows.reduce((s, r) => s + r.pending, 0));
    const rate = billed > 0 ? Math.max(0, Math.min(100, Math.round((collected / billed) * 100))) : 0;
    return { billed, collected, pending, rate };
  }, [visibleClassRecoveryRows]);

  const selectedClassLabel = useMemo(() => {
    if (selectedClassId === '__ALL__') return 'All Classes';
    const cls = classes.find((c) => c.id === selectedClassId);
    return cls ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'All Classes';
  }, [classes, selectedClassId]);

  const defaultersList = useMemo(() => {
    const studentsById = new Map<string, User>();
    for (const stu of students) {
      if (stu.id) studentsById.set(stu.id, stu);
    }

    // Compute available advance wallet credit per student across ALL non-deleted records
    const allFeesByStudent = new Map<string, FeeRecord[]>();
    for (const f of fees) {
      if (f.isDeleted || !f.studentId) continue;
      const list = allFeesByStudent.get(f.studentId);
      if (list) list.push(f);
      else allFeesByStudent.set(f.studentId, [f]);
    }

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
        grossDue: number;
        advanceCredit: number;
        dueAmount: number;
        unpaidCount: number;
        hasStudentProfile: boolean;
        hasLinkedParent: boolean;
      }
    >();
    for (const f of billableFees) {
      if (f.isDeleted || !f.studentId) continue;
      const totalFee = roundMoney(sanitizeMoney(f.totalFee));
      const paid = roundMoney(Math.min(totalFee, resolveReceivedAmount(f)));
      const balance = Math.max(0, roundMoney(totalFee - paid));
      if (balance <= 0) continue;
      const stu = studentsById.get(f.studentId);
      const rawPhone = stu?.whatsappPhone || stu?.phone || '';
      const normalizedPhone = formatPkPhone(rawPhone) || rawPhone || 'N/A';
      const current = byStudent.get(f.studentId) || {
        studentId: f.studentId,
        classId: f.classId || stu?.classId || '',
        studentName: f.studentName || stu?.name || 'Student',
        fatherName: stu?.fatherName,
        regNo: stu?.regNo || stu?.schoolId || 'N/A',
        className: f.className || '',
        phone: normalizedPhone,
        grossDue: 0,
        advanceCredit: 0,
        dueAmount: 0,
        unpaidCount: 0,
        hasStudentProfile: Boolean(stu),
        hasLinkedParent: linkedParentStudentIds.has(f.studentId),
      };
      current.grossDue = roundMoney(current.grossDue + balance);
      current.unpaidCount += 1;
      byStudent.set(f.studentId, current);
    }

    const result: Array<{
      studentId: string;
      classId: string;
      studentName: string;
      fatherName?: string;
      regNo: string;
      className: string;
      phone: string;
      grossDue: number;
      advanceCredit: number;
      dueAmount: number;
      unpaidCount: number;
      hasStudentProfile: boolean;
      hasLinkedParent: boolean;
    }> = [];

    for (const entry of byStudent.values()) {
      const stuAllFees = allFeesByStudent.get(entry.studentId) || [];
      const advBal = calculateStudentAdvanceWallet(stuAllFees).advanceBalance;
      const netDue = roundMoney(Math.max(0, entry.grossDue - advBal));
      // Exclude students whose entire due is covered by available advance wallet credit
      if (netDue <= 0.005) continue;
      result.push({
        ...entry,
        advanceCredit: roundMoney(Math.min(advBal, entry.grossDue)),
        dueAmount: netDue,
      });
    }

    return result.sort((a, b) => b.dueAmount - a.dueAmount);
  }, [fees, billableFees, students, linkedParentStudentIds]);

  const classFilteredDefaulters = useMemo(() => {
    if (selectedClassId === '__ALL__') return defaultersList;
    return defaultersList.filter((d) => d.classId === selectedClassId);
  }, [defaultersList, selectedClassId]);

  const classFilteredDefaultersDueTotal = useMemo(
    () => classFilteredDefaulters.reduce((sum, d) => sum + d.dueAmount, 0),
    [classFilteredDefaulters]
  );

  const filteredDefaulters = useMemo(() => {
    return classFilteredDefaulters.filter((d) => {
      if (!defaulterSearch.trim()) return true;
      return matchesSmartSearch(
        [
          { value: d.studentName, weight: 1.35 },
          { value: d.fatherName, weight: 1.1 },
          { value: d.regNo, weight: 1.4, isId: true },
          d.className,
          { value: d.phone, weight: 1.25, isPhone: true },
        ],
        defaulterSearch
      );
    });
  }, [classFilteredDefaulters, defaulterSearch]);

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
    if (batchPushLockRef.current || isSendingBatchPush || selectedDefaulters.length === 0) return;

    // Deduplicate by non-empty studentId
    const uniqueTargets = Array.from(
      new Map(
        selectedDefaulters
          .filter((d) => typeof d.studentId === 'string' && d.studentId.trim().length > 0)
          .map((d) => [d.studentId.trim(), d])
      ).values()
    );
    if (uniqueTargets.length === 0) {
      toast.error('No valid students selected for fee reminder.');
      return;
    }

    batchPushLockRef.current = true;
    setIsSendingBatchPush(true);
    try {
      const nowIso = new Date().toISOString();
      const results = await Promise.allSettled(
        uniqueTargets.map((d) => {
          const roundedDue = roundMoney(d.dueAmount);
          const safeName = (d.studentName || 'Student').trim();
          return createParentNotification({
            studentId: d.studentId.trim(),
            studentName: safeName,
            studentRegNo: d.regNo && d.regNo !== 'N/A' ? d.regNo : undefined,
            classId: d.classId || '',
            className: d.className || '',
            title: 'Fee Reminder: Outstanding Dues',
            message: `Assalam-o-Alaikum, gentle reminder that Rs. ${roundedDue.toLocaleString()} (${d.unpaidCount} unpaid challan${d.unpaidCount === 1 ? '' : 's'}) is pending for ${safeName}. Please clear dues at the Accounts Office.`,
            type: 'fee',
            senderName: user?.name || 'Accounts Office',
            senderRole: user?.role || 'accountant',
            channel: 'push',
            isRead: false,
            createdAt: nowIso,
          });
        })
      );

      const succeededTargets: typeof uniqueTargets = [];
      const failedIds: string[] = [];
      let firstErrorMessage = '';

      results.forEach((result, idx) => {
        const target = uniqueTargets[idx];
        if (result.status === 'fulfilled') {
          succeededTargets.push(target);
        } else {
          failedIds.push(target.studentId);
          if (!firstErrorMessage) {
            firstErrorMessage =
              result.reason instanceof Error
                ? result.reason.message
                : String(result.reason || 'Unknown error');
          }
        }
      });

      if (succeededTargets.length === 0) {
        toast.error(
          firstErrorMessage
            ? `Failed to queue batch app push reminders: ${firstErrorMessage}`
            : 'Failed to queue batch app push reminders.'
        );
        return;
      }

      const missingProfileCount = succeededTargets.filter((d) => !d.hasStudentProfile).length;
      const noParentLinkCount = succeededTargets.filter((d) => !d.hasLinkedParent).length;
      const notes: string[] = [];
      if (missingProfileCount > 0) {
        notes.push(`${missingProfileCount} missing student profile`);
      }
      if (noParentLinkCount > 0) {
        notes.push(`${noParentLinkCount} without linked parent app account`);
      }
      const noteText =
        notes.length > 0
          ? `Note: ${notes.join(', ')} (saved in queue for when linked).`
          : undefined;

      if (failedIds.length > 0) {
        setSelectedDefaulterIds(failedIds);
        const warningDesc = [firstErrorMessage, noteText].filter(Boolean).join(' ');
        toast.warning(
          `Queued ${succeededTargets.length} of ${uniqueTargets.length} reminder(s); ${failedIds.length} failed.`,
          warningDesc ? { description: warningDesc } : undefined
        );
      } else {
        setSelectedDefaulterIds([]);
        toast.success(
          `Queued batch App Push reminder for ${succeededTargets.length} defaulter(s).`,
          noteText ? { description: noteText } : undefined
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      toast.error(
        msg
          ? `Failed to queue batch app push reminders: ${msg}`
          : 'Failed to queue batch app push reminders.'
      );
    } finally {
      batchPushLockRef.current = false;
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
            { label: 'Total Invoiced', value: `Rs. ${revenueSummary.totalInvoiced.toLocaleString()}` },
            { label: 'Cash/Bank Collected', value: `Rs. ${revenueSummary.cashBankCollected.toLocaleString()}` },
            ...(revenueSummary.advanceSettled > 0
              ? [{ label: 'Advance-Settled', value: `Rs. ${revenueSummary.advanceSettled.toLocaleString()}` }]
              : []),
            { label: 'Outstanding Dues', value: `Rs. ${revenueSummary.totalPending.toLocaleString()}` },
            {
              label: selectedClassId === '__ALL__' ? 'Cash + Bank Net' : 'Class Cash + Bank',
              value: `Rs. ${scopedWallet.netBalance.toLocaleString()}`,
            },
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
              rows: scopedStatusBreakdown.map((row) => [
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
    const selectedCls = classes.find((c) => c.id === selectedClassId);
    const scopeLabel = selectedCls
      ? `${selectedCls.name}${selectedCls.section ? ` (${selectedCls.section})` : ''}`
      : 'All Classes';
    const headers = ['Financial Metric', 'Value'];
    const rows = [
      ['Report Scope', scopeLabel],
      ['Total Invoiced Revenue', `Rs. ${revenueSummary.totalInvoiced.toLocaleString()}`],
      ['Cash/Bank Collected (Billable)', `Rs. ${revenueSummary.cashBankCollected.toLocaleString()}`],
      ['Advance-Settled Revenue', `Rs. ${revenueSummary.advanceSettled.toLocaleString()}`],
      ['Total Settled (Cash/Bank + Advance)', `Rs. ${revenueSummary.totalSettled.toLocaleString()}`],
      ['Total Outstanding Dues', `Rs. ${revenueSummary.totalPending.toLocaleString()}`],
      ['Pending Students Count', String(classFilteredDefaulters.length)],
      ['Cash/Bank Recovery Rate', `${revenueSummary.cashBankRatePct}%`],
      [
        selectedClassId === '__ALL__' ? 'Cash Box Balance (Net)' : 'Class Cash Collected',
        `Rs. ${scopedWallet.cashBalance.toLocaleString()}`,
      ],
      [
        selectedClassId === '__ALL__' ? 'Bank Balance (Net)' : 'Class Bank Collected',
        `Rs. ${scopedWallet.bankBalance.toLocaleString()}`,
      ],
      ...(selectedClassId === '__ALL__'
        ? [['Pure Expenses (Excl. Contra)', `Rs. ${dualWallet.totalExpense.toLocaleString()}`]]
        : []),
      ...scopedStatusBreakdown.map((row) => [
        `${row.status} (${row.count} Invoices)`,
        `Rs. ${row.total_amount.toLocaleString()}`,
      ]),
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
      <div className="space-y-4 sm:space-y-5 animate-pulse pb-16">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-[104px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-60 w-full rounded-2xl" />
        <Skeleton className="h-14 w-full rounded-2xl" />
        <Skeleton className="h-56 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-16 print:space-y-4 print:pb-0 print:bg-white print:text-slate-900">
      {/* Unified Header & Controls (aligned with AccountantErpHub) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col gap-3.5 print:hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                Financial Audit &amp; Recovery
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 whitespace-nowrap">
                {selectedClassLabel}
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800 whitespace-nowrap">
                {launchBadgeLabel}
              </span>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-xs mt-1 tabular-nums">
              {scopedBillableFees.length} billable invoices &bull; Audited{' '}
              {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
            <select
              aria-label="Filter report by class"
              value={selectedClassId}
              onChange={(e) => {
                setSelectedClassId(e.target.value);
                setMobileDefaulterPage(1);
              }}
              className="col-span-2 sm:w-44 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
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
                void loadReport(true);
              }}
              disabled={isRefreshing}
              className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 min-w-0"
            >
              <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isRefreshing && 'animate-spin')} />
              <span>Refresh</span>
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 min-w-0"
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
              className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl text-xs font-semibold border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5 min-w-0"
            >
              <FileDown className="h-3.5 w-3.5 shrink-0" />
              <span>{isDownloadingPdf ? 'Generating...' : 'A4 PDF'}</span>
            </Button>

            <Button
              size="sm"
              onClick={() => window.print()}
              className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 min-w-0"
            >
              <Printer className="h-3.5 w-3.5 shrink-0" /> <span>Print</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Print-Only Institutional Letterhead */}
      <div className="hidden print:flex items-center justify-between gap-4 pb-3 border-b-2 border-slate-800">
        <div className="min-w-0">
          <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">
            Institutional Financial Audit &amp; Recovery Report
          </h1>
          <p className="text-[11px] text-slate-600 font-medium">
            Class-Wise Fee Recovery, Defaulters Master List &amp; Dual-Wallet Reconciliation ({selectedClassLabel})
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

      {/* 4 Executive Financial KPI Cards */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 gap-3 print:grid-cols-4 print:gap-3">
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">Total Invoiced</span>
            <span className="h-7 w-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 flex items-center justify-center shrink-0 print:bg-transparent print:h-auto print:w-auto">
              <Receipt className="h-4 w-4 text-indigo-600 dark:text-indigo-400 print:text-indigo-700" />
            </span>
          </div>
          <h3 className="text-lg sm:text-xl print:text-base font-bold text-slate-900 dark:text-white print:text-slate-900 mt-1.5 tabular-nums truncate">
            {formatRs(revenueSummary.totalInvoiced)}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-1 tabular-nums">
            {scopedBillableFees.length} {scopedBillableFees.length === 1 ? 'invoice' : 'invoices'}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200/70 dark:border-emerald-900/60 shadow-sm min-w-0 overflow-hidden print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">Recovered Fees</span>
            <span className="h-7 w-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center shrink-0 print:bg-transparent print:h-auto print:w-auto">
              <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400 print:text-emerald-700" />
            </span>
          </div>
          <h3 className="text-lg sm:text-xl print:text-base font-bold text-emerald-700 dark:text-emerald-400 print:text-emerald-700 mt-1.5 tabular-nums truncate">
            {formatRs(revenueSummary.cashBankCollected)}
          </h3>
          <div className="mt-1.5 flex items-center gap-2">
            <div className="h-1.5 flex-1 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden print:hidden">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${revenueSummary.cashBankRatePct}%` }}
              />
            </div>
            <span className="text-[11px] text-emerald-700 dark:text-emerald-400 print:text-emerald-700 font-semibold tabular-nums whitespace-nowrap shrink-0">
              {revenueSummary.cashBankRatePct}%
            </span>
          </div>
          {revenueSummary.advanceSettled > 0 && (
            <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium mt-0.5 tabular-nums truncate">
              +{formatRs(revenueSummary.advanceSettled)} adv. settled
            </p>
          )}
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-rose-200/70 dark:border-rose-900/60 shadow-sm min-w-0 overflow-hidden print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">Outstanding Dues</span>
            <span className="h-7 w-7 rounded-lg bg-rose-50 dark:bg-rose-950/50 flex items-center justify-center shrink-0 print:bg-transparent print:h-auto print:w-auto">
              <TrendingDown className="h-4 w-4 text-rose-600 dark:text-rose-400 print:text-rose-700" />
            </span>
          </div>
          <h3 className="text-lg sm:text-xl print:text-base font-bold text-rose-600 dark:text-rose-400 print:text-rose-700 mt-1.5 tabular-nums truncate">
            {formatRs(revenueSummary.totalPending)}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-1 tabular-nums">
            {classFilteredDefaulters.length} pending {classFilteredDefaulters.length === 1 ? 'student' : 'students'}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden print:bg-white print:border-slate-300 print:shadow-none print:break-inside-avoid">
          <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400 print:text-slate-600">
            <span className="text-[11px] font-semibold uppercase tracking-wider truncate">
              {selectedClassId === '__ALL__' ? 'Cash + Bank Net' : 'Class Cash + Bank'}
            </span>
            <span className="h-7 w-7 rounded-lg bg-sky-50 dark:bg-sky-950/50 flex items-center justify-center shrink-0 print:bg-transparent print:h-auto print:w-auto">
              <BarChart3 className="h-4 w-4 text-sky-600 dark:text-sky-400 print:text-blue-700" />
            </span>
          </div>
          <h3
            className={cn(
              'text-lg sm:text-xl print:text-base font-bold mt-1.5 tabular-nums truncate',
              scopedWallet.netBalance < 0
                ? 'text-rose-600 dark:text-rose-400 print:text-rose-700'
                : 'text-slate-900 dark:text-white print:text-slate-900'
            )}
          >
            {formatRs(scopedWallet.netBalance)}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 print:text-slate-600 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
            <span className="whitespace-nowrap">Cash: {formatRs(scopedWallet.cashBalance)}</span>
            <span className="text-slate-300 dark:text-slate-600 print:text-slate-400" aria-hidden="true">|</span>
            <span className="whitespace-nowrap">Bank: {formatRs(scopedWallet.bankBalance)}</span>
          </p>
        </div>
      </div>

      {/* Class-Wise Fee Recovery Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5 print:bg-white print:border-slate-300 print:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 print:text-slate-800 flex items-center gap-2">
            <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400 print:text-indigo-700 shrink-0" />
            Class-Wise Fee Recovery Audit
          </h2>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 print:text-slate-600 tabular-nums">
            {visibleClassRecoveryRows.length} {visibleClassRecoveryRows.length === 1 ? 'Class' : 'Classes'}
          </span>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="md:hidden print:hidden space-y-2.5">
          {visibleClassRecoveryRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
              No classes available yet.
            </div>
          ) : (
            visibleClassRecoveryRows.map((row) => (
              <div
                key={row.classId}
                className="p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/35 space-y-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-white truncate min-w-0">{row.className}</span>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[11px] font-bold border shrink-0 tabular-nums whitespace-nowrap',
                      row.rate >= 80
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                        : row.rate >= 50
                          ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                          : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                    )}
                  >
                    {row.rate}% Recovery
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-700/70 overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all duration-300',
                      row.rate >= 80 ? 'bg-emerald-500' : row.rate >= 50 ? 'bg-amber-500' : 'bg-rose-500'
                    )}
                    style={{ width: `${row.rate}%` }}
                  />
                </div>
                <div className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70">
                  <div className="flex items-center justify-between min-[420px]:block gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Billed</span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">
                      {formatRs(row.billed)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between min-[420px]:block gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Recovered</span>
                    <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      {formatRs(row.collected)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between min-[420px]:block min-[420px]:text-right gap-2">
                    <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400 block">Pending</span>
                    <span className="font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                      {formatRs(row.pending)}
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
                <th className="p-3.5 text-right w-40">Recovery %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 print:divide-slate-200">
              {visibleClassRecoveryRows.map((row) => (
                <tr key={row.classId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 print:break-inside-avoid transition-colors">
                  <td className="p-3.5 font-semibold text-slate-900 dark:text-white print:text-slate-900">{row.className}</td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 print:text-slate-800 whitespace-nowrap">
                    {row.billed.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400 print:text-emerald-700 font-bold whitespace-nowrap">
                    {row.collected.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400 print:text-rose-700 font-bold whitespace-nowrap">
                    {row.pending.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right tabular-nums">
                    <div className="flex items-center justify-end gap-2">
                      <div className="h-1.5 w-16 rounded-full bg-slate-200/80 dark:bg-slate-700/70 overflow-hidden print:hidden">
                        <div
                          className={cn(
                            'h-full rounded-full',
                            row.rate >= 80 ? 'bg-emerald-500' : row.rate >= 50 ? 'bg-amber-500' : 'bg-rose-500'
                          )}
                          style={{ width: `${row.rate}%` }}
                        />
                      </div>
                      <span className="font-bold text-slate-900 dark:text-slate-100 print:text-slate-900 w-9 text-right">
                        {row.rate}%
                      </span>
                    </div>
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
            {visibleClassRecoveryRows.length > 0 && (
              <tfoot className="bg-slate-50/90 dark:bg-slate-800/70 print:bg-slate-100 border-t border-slate-200 dark:border-slate-700 print:border-slate-300 font-bold tabular-nums">
                <tr>
                  <td className="p-3.5 text-slate-800 dark:text-slate-100 print:text-slate-900">
                    Total ({visibleClassRecoveryRows.length})
                  </td>
                  <td className="p-3.5 text-right font-mono text-slate-900 dark:text-white print:text-slate-900 whitespace-nowrap">
                    {classRecoveryTotals.billed.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono text-emerald-700 dark:text-emerald-400 print:text-emerald-700 whitespace-nowrap">
                    {classRecoveryTotals.collected.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right font-mono text-rose-600 dark:text-rose-400 print:text-rose-700 whitespace-nowrap">
                    {classRecoveryTotals.pending.toLocaleString()}
                  </td>
                  <td className="p-3.5 text-right text-slate-900 dark:text-white print:text-slate-900 whitespace-nowrap">
                    {classRecoveryTotals.rate}%
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Defaulters Master List (Collapsible Dropdown — auto-expanded on print) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden print:bg-white print:border-slate-300 print:shadow-none print:overflow-visible">
        <button
          type="button"
          onClick={() => setIsDefaultersOpen((prev) => !prev)}
          aria-expanded={isDefaultersOpen}
          aria-controls="defaulters-master-list-panel"
          className="w-full p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500 min-h-[56px] print:pointer-events-none"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 print:text-rose-700 shrink-0" />
            <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 print:text-slate-800 tabular-nums">
              Defaulters Master List (
              {defaulterSearch.trim()
                ? `${filteredDefaulters.length} / ${classFilteredDefaulters.length}`
                : classFilteredDefaulters.length})
            </h2>
            {classFilteredDefaulters.length > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 tabular-nums whitespace-nowrap">
                Due: {formatRs(classFilteredDefaultersDueTotal)}
              </span>
            )}
            {!isDefaultersOpen && selectedDefaulters.length > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 tabular-nums whitespace-nowrap print:hidden">
                {selectedDefaulters.length} Selected
              </span>
            )}
          </div>

          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0 print:hidden">
            <span>{isDefaultersOpen ? 'Hide List' : 'Show List'}</span>
            <ChevronDown
              className={cn(
                'h-4 w-4 transition-transform duration-200',
                isDefaultersOpen && 'rotate-180'
              )}
            />
          </span>
        </button>

        <div
          id="defaulters-master-list-panel"
          className={cn(
            'border-t border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4 print:block print:border-slate-300',
            !isDefaultersOpen && 'hidden'
          )}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Select students for batch reminders or summary copy.
            </p>
            <SearchBar
              value={defaulterSearch}
              onChange={(val) => {
                setDefaulterSearch(val);
                setMobileDefaulterPage(1);
              }}
              placeholder="Search student, father, RegNo, class, phone..."
              ariaLabel="Search defaulters"
              accentColor="emerald"
              showResultCount
              resultCount={filteredDefaulters.length}
              totalCount={classFilteredDefaulters.length}
              className="w-full sm:w-80 print:hidden"
            />
          </div>

        {/* Batch Defaulter Action Bar */}
        {selectedDefaulters.length > 0 && (
          <div className="sticky top-2 z-20 p-3 sm:p-3.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white border border-slate-700 shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 print:hidden">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold tabular-nums">
                {selectedDefaulters.length} Selected
              </span>
              <span className="text-slate-200 font-medium tabular-nums">
                Total Due: <strong>{formatRs(selectedDefaultersTotal)}</strong>
              </span>
              <button
                type="button"
                aria-label="Clear selected defaulters"
                onClick={() => setSelectedDefaulterIds([])}
                className="text-[11px] font-semibold text-slate-300 hover:text-white underline px-2 py-1 min-h-[32px] rounded-md ml-1"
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
                <span>Copy Summary</span>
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
                  aria-label="Clear selected defaulters"
                  onClick={() => setSelectedDefaulterIds([])}
                  className="text-xs font-semibold text-slate-500 dark:text-slate-400 underline px-2 py-1 min-h-[44px] rounded-md"
                >
                  Clear ({selectedDefaulters.length})
                </button>
              )}
            </div>
          )}
          {classFilteredDefaulters.length === 0 ? (
            <div className="p-6 text-center text-emerald-600 dark:text-emerald-400 font-semibold text-xs rounded-xl border border-dashed border-emerald-200 dark:border-emerald-800 flex flex-col items-center justify-center gap-1.5">
              <CheckCircle2 className="h-6 w-6" />
              <span>No defaulters.</span>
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
                    <label className="flex items-start gap-2.5 flex-1 min-w-0 min-h-[44px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleDefaulterSelection(d.studentId)}
                        aria-label={`Select ${d.studentName}`}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white truncate">{d.studentName}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          <span className="font-mono">{d.regNo}</span> &bull; {d.className}
                        </p>
                      </div>
                    </label>
                    <span className="text-right shrink-0 whitespace-nowrap">
                      <span className="font-extrabold text-rose-600 dark:text-rose-400 tabular-nums block">
                        {formatRs(d.dueAmount)}
                      </span>
                      {d.advanceCredit > 0 && (
                        <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums block">
                          Adv. -{formatRs(d.advanceCredit)}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px] text-slate-600 dark:text-slate-300">
                    <span className="font-mono truncate min-w-0 flex-1">{d.phone}</span>
                    <span className="font-semibold shrink-0 tabular-nums whitespace-nowrap">{d.unpaidCount} Unpaid Challans</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <Button
                      asChild
                      size="sm"
                      className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1"
                    >
                      <Link to={`/accountant/fees?student=${encodeURIComponent(d.studentId)}`}>
                        <CreditCard className="h-3.5 w-3.5 shrink-0" /> Collect
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={d.phone === 'N/A'}
                      aria-label={`Send WhatsApp fee reminder to ${d.studentName}`}
                      title={
                        d.phone === 'N/A'
                          ? 'No parent/student phone number on file'
                          : getWhatsAppActionLabel('Send fee reminder via')
                      }
                      onClick={() =>
                        void openWhatsApp({
                          phone: d.phone,
                          message: buildWhatsAppReminderMessage(
                            d.studentName,
                            d.fatherName,
                            d.dueAmount,
                            'Outstanding Dues'
                          ),
                          recipientName: d.studentName,
                          requirePhone: true,
                        })
                      }
                      className="min-h-[44px] rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      <MessageCircle className="h-3.5 w-3.5 shrink-0" /> WA
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={d.phone === 'N/A'}
                      aria-label={`Send SMS fee reminder to ${d.studentName}`}
                      title={
                        d.phone === 'N/A'
                          ? 'No parent/student phone number on file'
                          : 'Send SMS fee reminder fallback'
                      }
                      onClick={() =>
                        void openSms({
                          phone: d.phone,
                          message: buildWhatsAppReminderMessage(
                            d.studentName,
                            d.fatherName,
                            d.dueAmount,
                            'Outstanding Dues'
                          ),
                          recipientName: d.studentName,
                        })
                      }
                      className="min-h-[44px] rounded-xl border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-xs font-semibold flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      <MessageSquareText className="h-3.5 w-3.5 shrink-0" /> SMS
                    </Button>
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
                  <td className="p-3.5 font-mono text-slate-500 dark:text-slate-400 print:text-slate-600 whitespace-nowrap">{d.phone}</td>
                  <td className="p-3.5 text-right text-slate-700 dark:text-slate-200 print:text-slate-800 font-semibold tabular-nums">
                    {d.unpaidCount}
                  </td>
                  <td className="p-3.5 text-right tabular-nums whitespace-nowrap">
                    <span className="font-extrabold text-rose-600 dark:text-rose-400 print:text-rose-700 block">
                      {formatRs(d.dueAmount)}
                    </span>
                    {d.advanceCredit > 0 && (
                      <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 block">
                        Adv. -{formatRs(d.advanceCredit)}
                      </span>
                    )}
                  </td>
                  <td className="p-3.5 text-right print:hidden">
                    <div className="inline-flex items-center gap-1">
                      <Button
                        asChild
                        size="sm"
                        className="min-h-[32px] h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                      >
                        <Link to={`/accountant/fees?student=${encodeURIComponent(d.studentId)}`}>
                          Collect
                        </Link>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={d.phone === 'N/A'}
                        aria-label={`Send WhatsApp fee reminder to ${d.studentName}`}
                        title={
                          d.phone === 'N/A'
                            ? 'No parent/student phone number on file'
                            : getWhatsAppActionLabel('Send fee reminder via')
                        }
                        onClick={() =>
                          void openWhatsApp({
                            phone: d.phone,
                            message: buildWhatsAppReminderMessage(
                              d.studentName,
                              d.fatherName,
                              d.dueAmount,
                              'Outstanding Dues'
                            ),
                            recipientName: d.studentName,
                            requirePhone: true,
                          })
                        }
                        className="min-h-[32px] h-8 w-8 p-0 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-40"
                      >
                        <MessageCircle className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={d.phone === 'N/A'}
                        aria-label={`Send SMS fee reminder to ${d.studentName}`}
                        title={
                          d.phone === 'N/A'
                            ? 'No parent/student phone number on file'
                            : 'Send SMS fee reminder fallback'
                        }
                        onClick={() =>
                          void openSms({
                            phone: d.phone,
                            message: buildWhatsAppReminderMessage(
                              d.studentName,
                              d.fatherName,
                              d.dueAmount,
                              'Outstanding Dues'
                            ),
                            recipientName: d.studentName,
                          })
                        }
                        className="min-h-[32px] h-8 w-8 p-0 rounded-lg text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 disabled:opacity-40"
                      >
                        <MessageSquareText className="h-4 w-4" />
                      </Button>
                    </div>
                  </td>
                </tr>
                );
              })}
              {classFilteredDefaulters.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-emerald-600 dark:text-emerald-400 print:text-emerald-700 font-semibold">
                    <div className="flex flex-col items-center justify-center gap-1.5">
                      <CheckCircle2 className="h-6 w-6" />
                      <span>No defaulters.</span>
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
      </div>

      {/* Fee Status Breakdown Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5 print:bg-white print:border-slate-300 print:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100 print:text-slate-800 flex items-center gap-2">
            <DollarSign className="h-4 w-4 text-emerald-600 dark:text-emerald-400 print:text-emerald-700 shrink-0" />
            Fee Collection Breakdown
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400 print:text-slate-600 font-mono tabular-nums">
            Audited: {report?.generated_at ? new Date(report.generated_at).toLocaleTimeString() : 'Now'}
          </span>
        </div>

        {/* Cash/Bank vs Advance Reconciliation Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-900/60 flex flex-col items-start gap-0.5 min-w-0">
            <span className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">Cash/Bank Collected</span>
            <span className="font-bold text-emerald-700 dark:text-emerald-300 tabular-nums text-sm sm:text-base">
              {formatRs(revenueSummary.cashBankCollected)}
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-900/60 flex flex-col items-start gap-0.5 min-w-0">
            <span className="text-[11px] font-semibold text-indigo-800 dark:text-indigo-300">Advance-Settled Revenue</span>
            <span className="font-bold text-indigo-700 dark:text-indigo-300 tabular-nums text-sm sm:text-base">
              {formatRs(revenueSummary.advanceSettled)}
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 flex flex-col items-start gap-0.5 min-w-0">
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">Total Settled (Cash/Bank + Adv.)</span>
            <span className="font-bold text-slate-900 dark:text-white tabular-nums text-sm sm:text-base">
              {formatRs(revenueSummary.totalSettled)}
            </span>
          </div>
        </div>

        {/* Mobile Stacked Cards */}
        <div className="md:hidden print:hidden space-y-2.5">
          {scopedBillableFees.length > 0 ? (
            scopedStatusBreakdown.map((row) => (
              <div
                key={row.status}
                className="p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/35 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <span
                      className={cn(
                        'w-2 h-2 rounded-full shrink-0',
                        row.status.includes('Paid')
                          ? 'bg-emerald-500'
                          : row.status.includes('Partial')
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                      )}
                    />
                    <span className="break-words">{row.status}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 pl-4 tabular-nums">
                    {row.count} {row.count === 1 ? 'Invoice' : 'Invoices'}
                  </p>
                </div>
                <span className="font-bold text-slate-900 dark:text-white shrink-0 tabular-nums whitespace-nowrap">
                  {formatRs(row.total_amount)}
                </span>
              </div>
            ))
          ) : (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
              No fee records match this scope.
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
              {scopedBillableFees.length > 0 ? (
                scopedStatusBreakdown.map((row) => (
                  <tr key={row.status} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors print:break-inside-avoid">
                    <td className="p-3.5 font-semibold text-slate-900 dark:text-white print:text-slate-900">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'w-2 h-2 rounded-full shrink-0',
                            row.status.includes('Paid')
                              ? 'bg-emerald-500'
                              : row.status.includes('Partial')
                                ? 'bg-amber-500'
                                : 'bg-rose-500'
                          )}
                        />
                        <span>{row.status}</span>
                      </div>
                    </td>
                    <td className="p-3.5 font-medium text-slate-700 dark:text-slate-200 print:text-slate-800 tabular-nums">
                      {row.count} {row.count === 1 ? 'Invoice' : 'Invoices'}
                    </td>
                    <td className="p-3.5 text-right font-bold text-slate-900 dark:text-white print:text-slate-900 tabular-nums whitespace-nowrap">
                      {formatRs(row.total_amount)}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="p-8 text-center text-slate-500 dark:text-slate-400 print:text-slate-600">
                    No fee records match this scope.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Official Audit Security Footer (Print-only metadata) */}
      <div className="hidden print:flex p-4 bg-slate-50 border border-slate-300 rounded-xl flex-wrap items-center justify-between gap-2 text-xs text-slate-700 print:break-inside-avoid">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
          <span>BLS Institutional Finance Auditor &bull; Supabase Cloud + Local Cache Reconciled</span>
        </div>
        <span className="font-mono text-[11px] font-semibold text-slate-800">
          Printed By: {printActor.label} &bull; {printedTimestamp} &bull; Ledger Reconciled
        </span>
      </div>
    </div>
  );
}
