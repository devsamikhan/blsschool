import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  FileDown,
  FileText,
  Info,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Trash2,
  User as UserIcon,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { fetchAPI, getFeeRecordsByStudent, updateFeeRecord } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { resolveStudentFatherName } from '@/lib/studentIdentity';
import {
  calculateStudentAdvanceWallet,
  convertNumberToWords,
  isAdvanceFeeRecord,
  resolveReceivedAmount,
  roundMoney,
  sanitizeMoney,
  todayLocalYmd,
} from '@/lib/financeEngine';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import {
  downloadA4ReportViaPythonOrPrint,
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  collectFeePayment,
  type ErpAccountingBundle,
  type FeeInvoiceItemInput,
  getStudentFeeHistory,
  issueFeeInvoice,
  issueFeeRefund,
} from '@/lib/accounting/erpService';
import {
  hasAccountingPermission,
  type FeeInvoiceStatus,
  type PaymentMethod,
  type StudentFeeHistoryPayment,
  type StudentFeeHistoryResponse,
} from '@/lib/accounting/erpTypes';
import type { Class, FeeRecord, User, UserRole } from '@/types';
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
import { SearchBar } from '@/components/common/SearchBar';
import { buildUserSearchFields, smartSearchFilter } from '@/lib/search/smartSearch';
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

export interface StudentFeeHistoryPanelProps {
  erp?: UseAccountingErpResult;
  tenantId?: string;
  currentUserId?: string;
  currentUserRole?: UserRole | string;
  bundle?: ErpAccountingBundle;
  onRefresh?: () => void | Promise<void>;
  currency?: string;
  initialStudentId?: string;
}

type HistoryRangePreset = '1m' | '6m' | '1y' | '2y' | 'all' | 'custom';

interface InvoiceLineDraft {
  id: string;
  description: string;
  amount: string;
  accountId: string;
}

function todayIso(): string {
  return todayLocalYmd();
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return todayLocalYmd(d);
}

function currentMonthIso(): string {
  return todayLocalYmd().slice(0, 7);
}

function subtractMonthsIso(months: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return todayLocalYmd(d);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

async function syncRefundToOperationalFeeRecords(params: {
  studentId: string;
  refundNo: string;
  refundAmount: number;
  refundFromAdvance: boolean;
  reason: string;
  linkedReceiptNo?: string | null;
  linkedPaymentId?: string | null;
}): Promise<{ matched: boolean; updatedCount: number }> {
  const opFees = (await getFeeRecordsByStudent(params.studentId).catch(() => []))
    .filter((f) => !f.isDeleted);
  if (opFees.length === 0) return { matched: false, updatedCount: 0 };

  const candidates: FeeRecord[] = [];
  const seen = new Set<string>();
  const addCandidate = (f: FeeRecord | undefined) => {
    if (f && !seen.has(f.id) && resolveReceivedAmount(f) > 0) {
      seen.add(f.id);
      candidates.push(f);
    }
  };

  if (params.linkedPaymentId || params.linkedReceiptNo) {
    for (const f of opFees) {
      const matchesVoucher = Boolean(params.linkedReceiptNo && f.voucherNo === params.linkedReceiptNo);
      const matchesPayment = (f.payments || []).some(
        (p) =>
          (params.linkedPaymentId && p.id === params.linkedPaymentId) ||
          (params.linkedReceiptNo && p.receiptNo === params.linkedReceiptNo)
      );
      if (matchesVoucher || matchesPayment) addCandidate(f);
    }
  }

  // Only fall back to unapplied Advance Wallet holding records when explicitly refunding from advance
  if (candidates.length === 0 && params.refundFromAdvance) {
    for (const f of opFees) {
      if (
        isAdvanceFeeRecord(f) &&
        !(f.description || '').toLowerCase().includes('[applied')
      ) {
        addCandidate(f);
      }
    }
  }

  // Safety: never deduct refunds from unrelated regular paid monthly tuition records
  if (candidates.length === 0) {
    return { matched: false, updatedCount: 0 };
  }

  let remaining = roundMoney(sanitizeMoney(params.refundAmount));
  let updatedCount = 0;
  for (const target of candidates) {
    if (remaining <= 0.005) break;
    const currentPaid = roundMoney(resolveReceivedAmount(target));
    if (currentPaid <= 0) continue;

    const deduct = roundMoney(Math.min(remaining, currentPaid));
    const nextPaid = roundMoney(Math.max(0, currentPaid - deduct));
    remaining = roundMoney(remaining - deduct);

    const updatedPayments = Array.isArray(target.payments)
      ? target.payments.map((p) => ({ ...p }))
      : undefined;
    if (updatedPayments && updatedPayments.length > 0) {
      let toDeduct = deduct;
      for (let i = updatedPayments.length - 1; i >= 0 && toDeduct > 0.005; i--) {
        if (updatedPayments[i].method === 'advance') continue;
        const pAmt = roundMoney(sanitizeMoney(updatedPayments[i].amount));
        if (pAmt <= 0) continue;
        const take = roundMoney(Math.min(toDeduct, pAmt));
        updatedPayments[i].amount = roundMoney(pAmt - take);
        toDeduct = roundMoney(toDeduct - take);
      }
    }

    const refundTag = `[Refund ${params.refundNo}: Rs. ${deduct.toLocaleString()} (${params.reason})]`;
    const nextDesc = target.description ? `${target.description} ${refundTag}` : refundTag;

    if (isAdvanceFeeRecord(target)) {
      await updateFeeRecord(target.id, {
        baseFee: nextPaid,
        totalFee: nextPaid,
        paid: nextPaid,
        balance: 0,
        status: 'paid',
        payments: updatedPayments,
        description: nextDesc,
      });
    } else {
      const totalFee = roundMoney(sanitizeMoney(target.totalFee));
      const nextBalance = roundMoney(Math.max(0, totalFee - nextPaid));
      const nextStatus: FeeRecord['status'] =
        nextBalance <= 0.005 ? 'paid' : nextPaid > 0.005 ? 'partial' : 'pending';
      await updateFeeRecord(target.id, {
        paid: nextPaid,
        balance: nextBalance,
        status: nextStatus,
        payments: updatedPayments,
        description: nextDesc,
      });
    }
    updatedCount += 1;
  }
  return { matched: true, updatedCount };
}

function invoiceStatusBadge(status: FeeInvoiceStatus): React.ReactNode {
  switch (status) {
    case 'paid':
      return <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Paid</Badge>;
    case 'partial':
      return <Badge className="bg-amber-500 text-white hover:bg-amber-500">Partial</Badge>;
    case 'issued':
      return <Badge variant="secondary">Issued</Badge>;
    case 'draft':
      return <Badge variant="outline">Draft</Badge>;
    case 'cancelled':
      return <Badge variant="destructive">Cancelled</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export const StudentFeeHistoryPanel: React.FC<StudentFeeHistoryPanelProps> = ({
  erp,
  tenantId,
  currentUserId,
  currentUserRole,
  bundle,
  onRefresh,
  currency,
  initialStudentId,
}) => {
  const resolvedBundle = bundle ?? erp?.bundle;
  const resolvedTenantId = tenantId || erp?.tenantId || 'bls-esakhel-main';
  const resolvedCurrentUserId = currentUserId || erp?.user?.schoolId || erp?.user?.id || 'ADM001';
  const resolvedOnRefresh = onRefresh ?? erp?.refresh ?? (async () => {});
  const activeCurrency = currency || resolvedBundle?.settings?.base_currency || 'PKR';
  const resolvedRole = erp?.user?.role ?? currentUserRole;
  const canIssueRefund = erp?.user
    ? hasUserPermission(erp.user, 'fees.waive') ||
      hasUserPermission(erp.user, 'approvals.review') ||
      hasAccountingPermission(resolvedRole, 'accounting.transactions.reverse', erp.user.permissions)
    : hasAccountingPermission(resolvedRole, 'accounting.transactions.reverse');

  const printActor = useMemo(() => {
    const fallback = resolveCurrentPrintActor();
    if (erp?.user?.name) {
      const roleLabel = formatRoleLabel(erp.user.role || currentUserRole || fallback.role);
      return {
        name: erp.user.name,
        role: erp.user.role || currentUserRole || fallback.role,
        roleLabel,
        schoolId: erp.user.schoolId || fallback.schoolId,
        label: formatActorLabel(erp.user.name, roleLabel, fallback),
      };
    }
    if (currentUserId || currentUserRole) {
      const roleLabel = formatRoleLabel(currentUserRole || fallback.role);
      const name = currentUserId || fallback.name;
      return {
        name,
        role: currentUserRole || fallback.role,
        roleLabel,
        schoolId: currentUserId || fallback.schoolId,
        label: formatActorLabel(name, roleLabel, fallback),
      };
    }
    return fallback;
  }, [erp?.user?.name, erp?.user?.role, erp?.user?.schoolId, currentUserId, currentUserRole]);

  const schoolName = useMemo(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('bls_school_name');
      if (saved && saved.trim()) return saved.trim();
    }
    return 'BLS School System';
  }, []);

  // Students directory & classes state
  const [allUsersDirectory, setAllUsersDirectory] = useState<User[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [classesList, setClassesList] = useState<Class[]>([]);
  const [feeRecordsTick, setFeeRecordsTick] = useState<number>(0);
  const [loadingStudents, setLoadingStudents] = useState<boolean>(false);
  const [studentSearch, setStudentSearch] = useState<string>('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>(initialStudentId || '');
  const [isStudentDropdownOpen, setIsStudentDropdownOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const comboboxRef = useRef<HTMLDivElement>(null);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);

  // Date range state
  const [rangePreset, setRangePreset] = useState<HistoryRangePreset>('1y');
  const [customFromDate, setCustomFromDate] = useState<string>(subtractMonthsIso(12));
  const [customToDate, setCustomToDate] = useState<string>(todayIso());

  // Fee history state
  const [history, setHistory] = useState<StudentFeeHistoryResponse | null>(null);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Issue New Invoice Modal state
  const [invoiceModalOpen, setInvoiceModalOpen] = useState<boolean>(false);
  const [invBillingMonth, setInvBillingMonth] = useState<string>(currentMonthIso());
  const [invIssueDate, setInvIssueDate] = useState<string>(todayIso());
  const [invDueDate, setInvDueDate] = useState<string>(addDaysIso(10));
  const [invDiscount, setInvDiscount] = useState<string>('0');
  const [invLateFine, setInvLateFine] = useState<string>('0');
  const [invNotes, setInvNotes] = useState<string>('');
  const [invItems, setInvItems] = useState<InvoiceLineDraft[]>([]);
  const [submittingInvoice, setSubmittingInvoice] = useState<boolean>(false);

  // Collect Fee Payment Modal state
  const [paymentModalOpen, setPaymentModalOpen] = useState<boolean>(false);
  const [payDate, setPayDate] = useState<string>(todayIso());
  const [payAmount, setPayAmount] = useState<string>('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payBankAccountId, setPayBankAccountId] = useState<string>('');
  const [payReference, setPayReference] = useState<string>('');
  const [payAllocations, setPayAllocations] = useState<Record<string, string>>({});
  const [submittingPayment, setSubmittingPayment] = useState<boolean>(false);

  // Issue Refund Modal state
  const [refundModalOpen, setRefundModalOpen] = useState<boolean>(false);
  const [refPaymentId, setRefPaymentId] = useState<string | null>(null);
  const [refDate, setRefDate] = useState<string>(todayIso());
  const [refAmount, setRefAmount] = useState<string>('');
  const [refMethod, setRefMethod] = useState<'cash' | 'bank'>('cash');
  const [refBankAccountId, setRefBankAccountId] = useState<string>('');
  const [refFromAdvance, setRefFromAdvance] = useState<boolean>(true);
  const [refReason, setRefReason] = useState<string>('');
  const [submittingRefund, setSubmittingRefund] = useState<boolean>(false);

  const incomeAccounts = useMemo(
    () => (resolvedBundle?.accounts ?? []).filter((a) => Boolean(a?.id) && a.account_type === 'income' && a.is_active),
    [resolvedBundle?.accounts]
  );

  const defaultTuitionAccountId = useMemo(
    () => incomeAccounts.find((a) => a.code === '4100')?.id || incomeAccounts[0]?.id || '',
    [incomeAccounts]
  );

  const activeBankAccounts = useMemo(
    () => (resolvedBundle?.bankAccounts ?? []).filter((b) => Boolean(b?.id) && b.is_active),
    [resolvedBundle?.bankAccounts]
  );

  // Load students list and class labels
  const loadStudents = useCallback(async () => {
    setLoadingStudents(true);
    try {
      const [users, fetchedClasses] = await Promise.all([
        fetchAPI<User[]>('/users'),
        fetchAPI<Class[]>('/classes').catch(() => [] as Class[]),
      ]);
      const storeClasses = reactiveStore.getCollection<Class>('classes', resolvedTenantId);
      setClassesList(fetchedClasses && fetchedClasses.length > 0 ? fetchedClasses : storeClasses);
      setAllUsersDirectory(users ?? []);
      const filtered = (users ?? []).filter(
        (u) => Boolean(u?.id) && u.role === 'student' && (!u.tenantId || u.tenantId === resolvedTenantId)
      );
      setStudents(filtered);
      if (initialStudentId && filtered.some((s) => s.id === initialStudentId)) {
        setSelectedStudentId(initialStudentId);
      } else if (filtered.length > 0 && !selectedStudentId) {
        setSelectedStudentId(filtered[0].id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load students.');
    } finally {
      setLoadingStudents(false);
    }
  }, [resolvedTenantId, selectedStudentId, initialStudentId]);

  const classNameById = useMemo(() => {
    const map = new Map<string, string>();
    const source =
      classesList.length > 0
        ? classesList
        : reactiveStore.getCollection<Class>('classes', resolvedTenantId);
    for (const c of source) {
      if (!c?.id) continue;
      const label = [c.name, c.section].filter(Boolean).join(' ').trim();
      if (label) map.set(c.id, label);
    }
    return map;
  }, [classesList, resolvedTenantId]);

  const resolveClassLabel = useCallback(
    (classId?: string | null): string => {
      if (!classId) return 'N/A';
      return classNameById.get(classId) || classId;
    },
    [classNameById]
  );

  useEffect(() => {
    void loadStudents();
  }, [loadStudents]);

  useEffect(() => {
    if (initialStudentId && students.some((s) => s.id === initialStudentId)) {
      setSelectedStudentId(initialStudentId);
    }
  }, [initialStudentId, students]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (comboboxRef.current && !comboboxRef.current.contains(event.target as Node)) {
        setIsStudentDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredStudents = useMemo(
    () =>
      smartSearchFilter(students, studentSearch, (s) =>
        buildUserSearchFields(s, s.classId ? resolveClassLabel(s.classId) : '')
      ),
    [students, studentSearch, resolveClassLabel]
  );

  const selectedStudent = useMemo(
    () => students.find((s) => s.id === selectedStudentId) ?? null,
    [students, selectedStudentId]
  );

  const operationalStudentFees = useMemo(() => {
    if (!selectedStudentId) return [];
    const allOps = reactiveStore.getCollection<FeeRecord>('feeRecords', resolvedTenantId);
    return allOps
      .filter((f) => f && !f.isDeleted && f.studentId === selectedStudentId)
      .sort((a, b) => new Date(b.createdAt || b.dueDate || 0).getTime() - new Date(a.createdAt || a.dueDate || 0).getTime());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStudentId, resolvedTenantId, feeRecordsTick]);

  const operationalSummary = useMemo(() => {
    const billable = operationalStudentFees.filter((f) => !isAdvanceFeeRecord(f));
    const totalBilled = roundMoney(billable.reduce((s, f) => s + sanitizeMoney(f.totalFee), 0));
    const totalCollected = roundMoney(billable.reduce((s, f) => s + resolveReceivedAmount(f), 0));
    const totalPending = roundMoney(billable.reduce((s, f) => s + sanitizeMoney(f.balance), 0));
    const advanceBalance = calculateStudentAdvanceWallet(operationalStudentFees).advanceBalance;
    return {
      count: billable.length,
      totalBilled,
      totalCollected,
      totalPending,
      advanceBalance,
    };
  }, [operationalStudentFees]);

  const effectiveDates = useMemo<{ fromDate?: string; toDate?: string }>(() => {
    const toDate = todayIso();
    switch (rangePreset) {
      case '1m':
        return { fromDate: subtractMonthsIso(1), toDate };
      case '6m':
        return { fromDate: subtractMonthsIso(6), toDate };
      case '1y':
        return { fromDate: subtractMonthsIso(12), toDate };
      case '2y':
        return { fromDate: subtractMonthsIso(24), toDate };
      case 'all':
        return {};
      case 'custom':
        return {
          fromDate: customFromDate || undefined,
          toDate: customToDate || undefined,
        };
    }
  }, [rangePreset, customFromDate, customToDate]);

  const loadHistory = useCallback(async () => {
    if (!selectedStudentId) {
      setHistory(null);
      return;
    }
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const res = await getStudentFeeHistory(
        resolvedTenantId,
        selectedStudentId,
        effectiveDates.fromDate,
        effectiveDates.toDate
      );
      setHistory(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load student fee history.';
      setHistoryError(msg);
      toast.error(msg);
    } finally {
      setLoadingHistory(false);
    }
  }, [resolvedTenantId, selectedStudentId, effectiveDates.fromDate, effectiveDates.toDate]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleFeeCollectionChanged = useCallback(() => {
    setFeeRecordsTick((t) => t + 1);
    void loadHistory();
  }, [loadHistory]);

  useEventListener(EVENTS.FEE_CHANGE, handleFeeCollectionChanged);

  // Chronological sorting
  const sortedInvoices = useMemo(() => {
    const list = history?.invoices ?? [];
    return [...list].sort((a, b) => (a.issue_date ?? '').localeCompare(b.issue_date ?? ''));
  }, [history]);

  const sortedPayments = useMemo(() => {
    const list = history?.payments ?? [];
    return [...list].sort((a, b) => (a.payment_date ?? '').localeCompare(b.payment_date ?? ''));
  }, [history]);

  const invoiceNoById = useMemo(() => {
    const map = new Map<string, string>();
    for (const inv of resolvedBundle?.feeInvoices ?? []) {
      map.set(inv.id, inv.invoice_no);
    }
    for (const inv of history?.invoices ?? []) {
      map.set(inv.id, inv.invoice_no);
    }
    return map;
  }, [resolvedBundle?.feeInvoices, history]);

  const resolveReceivedByLabel = useCallback(
    (receivedByRaw?: string | null): string => {
      const raw = (receivedByRaw ?? '').trim();
      if (!raw) return printActor.label;
      if (raw === printActor.schoolId || raw === printActor.name || raw === erp?.user?.id) {
        return printActor.label;
      }
      const matched = allUsersDirectory.find(
        (u) => u.id === raw || u.schoolId === raw || u.name === raw
      );
      if (matched) {
        return formatActorLabel(matched.name, matched.role, printActor);
      }
      return formatActorLabel(raw, 'Accountant', printActor);
    },
    [allUsersDirectory, erp?.user?.id, printActor]
  );

  const handleDownloadStatementPythonPdf = async () => {
    if (!selectedStudent) return;
    setExportingPdf(true);
    try {
      const regOrId = selectedStudent.regNo || selectedStudent.schoolId || selectedStudent.id;
      const printedAt = new Date().toLocaleString('en-GB');
      const generated = await downloadA4ReportViaPythonOrPrint(
        {
          title: 'Student Financial Statement',
          subtitle: `${selectedStudent.name} (${regOrId}) • Class ${resolveClassLabel(selectedStudent.classId)}`,
          docRef: `STU-${regOrId}`,
          schoolName,
          filename: `student_fee_statement_${regOrId}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt,
          summary: [
            { label: 'Total Invoiced', value: formatCurrency(history?.summary?.total_invoiced ?? 0, activeCurrency) },
            { label: 'Total Paid', value: formatCurrency(history?.summary?.total_paid ?? 0, activeCurrency) },
            { label: 'Balance Due', value: formatCurrency(history?.summary?.outstanding_balance ?? 0, activeCurrency) },
            { label: 'Advance Credit', value: formatCurrency(history?.summary?.advance_credit ?? 0, activeCurrency) },
          ],
          sections: [
            {
              heading: 'Fee Invoices',
              headers: ['Invoice No', 'Billing Month', 'Issue Date', 'Due Date', 'Total', 'Paid', 'Balance', 'Status'],
              rows: sortedInvoices.map((inv) => [
                inv.invoice_no,
                inv.billing_month,
                inv.issue_date,
                inv.due_date,
                inv.total_amount.toFixed(2),
                inv.paid_amount.toFixed(2),
                inv.balance_amount.toFixed(2),
                inv.status.toUpperCase(),
              ]),
            },
            {
              heading: 'Payment Receipts',
              headers: ['Receipt No', 'Date', 'Method', 'Amount', 'Allocated', 'Advance', 'Received By'],
              rows: sortedPayments.map((pmt) => [
                pmt.receipt_no,
                pmt.payment_date,
                pmt.payment_method.toUpperCase(),
                pmt.amount.toFixed(2),
                pmt.allocated_amount.toFixed(2),
                pmt.unallocated_amount.toFixed(2),
                resolveReceivedByLabel(pmt.received_by),
              ]),
            },
          ],
        },
        () => {
          toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
          window.print();
        }
      );
      if (generated) {
        toast.success('Student Financial Statement A4 PDF downloaded.');
      }
    } finally {
      setExportingPdf(false);
    }
  };

  const openSinglePaymentReceiptPrint = async (pmt: StudentFeeHistoryPayment) => {
    if (!selectedStudent) return;
    const regOrId = selectedStudent.regNo || selectedStudent.schoolId || selectedStudent.id;
    const receivedByLabel = resolveReceivedByLabel(pmt.received_by);
    const printedAt = new Date().toLocaleString('en-GB');
    const amountWords = convertNumberToWords(pmt.amount);
    const rawContact = selectedStudent.whatsappPhone || selectedStudent.phone || '';
    const formattedContact = formatPkPhone(rawContact) || rawContact || '';

    const resolvedFatherName = resolveStudentFatherName({
      student: selectedStudent,
      allUsers: reactiveStore.getCollection<User>('users', resolvedTenantId || undefined),
      fallback: '—',
    });

    const pdfRes = await downloadSmartA4Pdf(
      'receipt',
      {
        schoolName,
        mode: 'a4receipt',
        orientation: 'portrait',
        voucherNo: pmt.receipt_no,
        receiptNo: pmt.receipt_no,
        paymentDate: pmt.payment_date,
        paymentMethod: pmt.payment_method,
        reference: pmt.reference || '',
        studentId: selectedStudent.id,
        studentName: selectedStudent.name,
        fatherName: resolvedFatherName,
        regNo: regOrId,
        contact: formattedContact || 'N/A',
        className: resolveClassLabel(selectedStudent.classId),
        amount: pmt.amount,
        allocatedAmount: pmt.allocated_amount,
        unallocatedAmount: pmt.unallocated_amount,
        amountInWords: amountWords,
        receivedBy: receivedByLabel,
        printedBy: printActor.label,
        printedByName: printActor.name,
        printedByRole: printActor.roleLabel,
        printedAt,
      },
      `Receipt_${pmt.receipt_no}_${regOrId}.pdf`
    );

    if (pdfRes.ok && pdfRes.mode === 'python_pdf') {
      toast.success(`Receipt ${pmt.receipt_no} A4 PDF downloaded via Python PDF Engine.`);
      return;
    }
    if (pdfRes.ok && pdfRes.mode === 'client_pdf') {
      toast.success(`Receipt ${pmt.receipt_no} A4 PDF downloaded (Built-in Offline PDF Engine).`);
      return;
    }

    const linkedRows = (pmt.allocations ?? [])
      .map(
        (al) => `
        <tr>
          <td>${escapeHtml(al.invoice_id ? invoiceNoById.get(al.invoice_id) || al.invoice_id.slice(0, 8) : 'Advance')}</td>
          <td class="right">${escapeHtml(formatCurrency(al.allocated_amount, activeCurrency))}</td>
        </tr>`
      )
      .join('');

    const receiptHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Payment Receipt - ${escapeHtml(pmt.receipt_no)}</title>
          <style>
            @page { size: A4 portrait; margin: 12mm; }
            * { box-sizing: border-box; }
            body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #0f172a; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .receipt-box { border: 2px dashed #64748b; border-radius: 10px; padding: 20px; max-width: 186mm; margin: 0 auto; }
            .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 14px; }
            .title { font-size: 18px; font-weight: 800; text-transform: uppercase; }
            .sub { font-size: 11px; color: #475569; margin-top: 2px; }
            .mono { font-family: monospace; }
            .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 12px; margin-bottom: 14px; background: #f8fafc; padding: 10px 12px; border-radius: 6px; border: 1px solid #e2e8f0; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 14px; }
            th, td { padding: 7px 10px; border-bottom: 1px solid #e2e8f0; text-align: left; }
            th { background: #e2e8f0; text-transform: uppercase; font-size: 10px; }
            .right { text-align: right; }
            .total { font-size: 15px; font-weight: 800; background: #f1f5f9; }
            .words { font-size: 11px; font-style: italic; color: #475569; margin-bottom: 18px; }
            .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 24px; }
            .sig { border-top: 1px solid #64748b; padding-top: 4px; text-align: center; font-size: 10px; text-transform: uppercase; color: #475569; }
            .footer { margin-top: 14px; padding-top: 8px; border-top: 1px dashed #cbd5e1; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 10px; color: #475569; }
          </style>
        </head>
        <body>
          <div class="receipt-box">
            <div class="header">
              <div>
                <div class="title">${escapeHtml(schoolName)}</div>
                <div class="sub">Official Student Fee Payment Receipt (A4)</div>
              </div>
              <div style="text-align:right;font-size:12px;">
                <div><strong>Receipt #:</strong> <span class="mono">${escapeHtml(pmt.receipt_no)}</span></div>
                <div><strong>Date:</strong> ${escapeHtml(pmt.payment_date)}</div>
                <div><strong>Method:</strong> ${escapeHtml(pmt.payment_method.toUpperCase())}</div>
              </div>
            </div>
            <div class="meta">
              <div>
                <div><strong>Student:</strong> ${escapeHtml(selectedStudent.name)}</div>
                <div><strong>Father:</strong> ${escapeHtml(resolvedFatherName)}</div>
                ${formattedContact ? `<div><strong>Contact:</strong> <span class="mono">${escapeHtml(formattedContact)}</span></div>` : ''}
              </div>
              <div>
                <div><strong>Reg / School ID:</strong> <span class="mono">${escapeHtml(regOrId)}</span></div>
                <div><strong>Class:</strong> ${escapeHtml(resolveClassLabel(selectedStudent.classId))}</div>
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Particulars / Linked Invoice</th>
                  <th class="right">Amount (${escapeHtml(activeCurrency)})</th>
                </tr>
              </thead>
              <tbody>
                ${linkedRows || `<tr><td>Fee Payment / Advance Credit</td><td class="right">${escapeHtml(formatCurrency(pmt.amount, activeCurrency))}</td></tr>`}
                ${pmt.unallocated_amount > 0 ? `<tr><td>Unallocated Advance Credit</td><td class="right">${escapeHtml(formatCurrency(pmt.unallocated_amount, activeCurrency))}</td></tr>` : ''}
                <tr class="total">
                  <td>Total Amount Received</td>
                  <td class="right">${escapeHtml(formatCurrency(pmt.amount, activeCurrency))}</td>
                </tr>
              </tbody>
            </table>
            <div class="words">In Words: ${escapeHtml(amountWords)}</div>
            <div class="sigs">
              <div class="sig">Depositor Signature</div>
              <div class="sig">Accounts / Cashier Stamp</div>
            </div>
            <div class="footer">
              <span><strong>Received By:</strong> ${escapeHtml(receivedByLabel)}</span>
              <span><strong>Printed By:</strong> ${escapeHtml(printActor.label)}</span>
              <span class="mono">Printed: ${escapeHtml(printedAt)}</span>
            </div>
          </div>
        </body>
      </html>
    `;

    const printRes = printHtmlContentSafely(receiptHtml, {
      title: `Payment Receipt - ${pmt.receipt_no}`,
      downloadFallbackFilename: `Receipt_${pmt.receipt_no}_${regOrId}.html`,
    });
    if (printRes.method === 'download') {
      toast.info('Direct print unavailable on this device — downloaded printable receipt instead.');
    } else if (!printRes.ok || printRes.method === 'blocked') {
      toast.error('Unable to start printing on this device. Please use Download A4 PDF instead.');
    }
  };

  const openInvoicesForSelected = useMemo(() => {
    const source =
      history?.invoices ?? (resolvedBundle?.feeInvoices ?? []).filter((i) => i.student_id === selectedStudentId);
    // Sort ascending by due_date (oldest arrears first) for true FIFO allocation
    return source
      .filter((i) => (i.status === 'issued' || i.status === 'partial') && (i.balance_amount ?? 0) > 0)
      .sort((a, b) => {
        const da = (a.due_date || a.issue_date || '').trim();
        const db = (b.due_date || b.issue_date || '').trim();
        if (da !== db) return da.localeCompare(db);
        return (a.invoice_no || '').localeCompare(b.invoice_no || '');
      });
  }, [history, resolvedBundle?.feeInvoices, selectedStudentId]);

  // Open Issue Invoice Modal
  const openIssueInvoiceModal = () => {
    if (!selectedStudent) {
      toast.error('Please select a student first.');
      return;
    }
    const defaultFee = selectedStudent.monthlyFee && selectedStudent.monthlyFee > 0
      ? String(selectedStudent.monthlyFee)
      : '5000';
    setInvBillingMonth(currentMonthIso());
    setInvIssueDate(todayIso());
    setInvDueDate(addDaysIso(10));
    setInvDiscount('0');
    setInvLateFine('0');
    setInvNotes('');
    setInvItems([
      {
        id: `line-${Date.now()}`,
        description: 'Monthly Tuition Fee',
        amount: defaultFee,
        accountId: defaultTuitionAccountId,
      },
    ]);
    setInvoiceModalOpen(true);
  };

  const invoiceTotals = useMemo(() => {
    const subtotal = roundMoney(
      invItems.reduce((sum, item) => sum + roundMoney(sanitizeMoney(item.amount)), 0)
    );
    const discount = roundMoney(sanitizeMoney(invDiscount));
    const fine = roundMoney(sanitizeMoney(invLateFine));
    const netTotal = roundMoney(Math.max(0, subtotal - discount + fine));
    return { subtotal, discount, fine, netTotal };
  }, [invItems, invDiscount, invLateFine]);

  const handleIssueInvoiceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent) return;

    const validItems: FeeInvoiceItemInput[] = invItems
      .map((item) => ({
        description: item.description.trim(),
        amount: roundMoney(sanitizeMoney(item.amount)),
        accountId: item.accountId || defaultTuitionAccountId,
      }))
      .filter((item) => item.description.length > 0 && item.amount > 0);

    if (validItems.length === 0) {
      toast.error('Add at least one fee item with a description and positive amount.');
      return;
    }
    if (invoiceTotals.netTotal <= 0) {
      toast.error('Invoice total must be greater than zero.');
      return;
    }

    setSubmittingInvoice(true);
    try {
      const created = await issueFeeInvoice(resolvedTenantId, {
        studentId: selectedStudent.id,
        studentName: selectedStudent.name,
        classId: selectedStudent.classId || 'Unassigned',
        billingMonth: invBillingMonth,
        issueDate: invIssueDate,
        dueDate: invDueDate,
        discountAmount: invoiceTotals.discount,
        lateFine: invoiceTotals.fine,
        notes: invNotes.trim(),
        createdBy: resolvedCurrentUserId,
        items: validItems,
      });
      toast.success(`Invoice ${created.invoice_no} issued.`);
      setInvoiceModalOpen(false);
      await Promise.all([loadHistory(), Promise.resolve(resolvedOnRefresh())]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to issue fee invoice.');
    } finally {
      setSubmittingInvoice(false);
    }
  };

  // Open Collect Payment Modal
  const openCollectPaymentModal = () => {
    if (!selectedStudent) {
      toast.error('Please select a student first.');
      return;
    }
    const defaultTotal = roundMoney(
      openInvoicesForSelected.reduce((sum, inv) => sum + inv.balance_amount, 0)
    );
    const initialAllocs: Record<string, string> = {};
    for (const inv of openInvoicesForSelected) {
      initialAllocs[inv.id] = String(inv.balance_amount);
    }
    setPayDate(todayIso());
    setPayAmount(defaultTotal > 0 ? String(defaultTotal) : '');
    setPayMethod('cash');
    setPayBankAccountId(activeBankAccounts.find((b) => b.is_default)?.id || activeBankAccounts[0]?.id || '');
    setPayReference('');
    setPayAllocations(initialAllocs);
    setPaymentModalOpen(true);
  };

  const handleAutoAllocateFifo = (totalOverride?: string) => {
    let remaining = roundMoney(sanitizeMoney(totalOverride ?? payAmount));
    const next: Record<string, string> = {};
    for (const inv of openInvoicesForSelected) {
      if (remaining <= 0) {
        next[inv.id] = '0';
        continue;
      }
      const alloc = roundMoney(Math.min(remaining, inv.balance_amount));
      next[inv.id] = String(alloc);
      remaining = roundMoney(remaining - alloc);
    }
    setPayAllocations(next);
  };

  const paymentAllocationSummary = useMemo(() => {
    const totalPay = roundMoney(sanitizeMoney(payAmount));
    let totalAllocated = 0;
    for (const inv of openInvoicesForSelected) {
      const val = roundMoney(sanitizeMoney(payAllocations[inv.id] ?? 0));
      totalAllocated = roundMoney(totalAllocated + Math.min(val, inv.balance_amount));
    }
    const advanceAmount = roundMoney(Math.max(0, totalPay - totalAllocated));
    return { totalPay, totalAllocated, advanceAmount };
  }, [payAmount, payAllocations, openInvoicesForSelected]);

  const handleCollectPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent) return;

    const amount = roundMoney(sanitizeMoney(payAmount));
    if (amount <= 0) {
      toast.error('Payment amount must be greater than zero.');
      return;
    }

    const allocations = openInvoicesForSelected
      .map((inv) => ({
        invoice_id: inv.id,
        amount: roundMoney(Math.min(sanitizeMoney(payAllocations[inv.id] ?? 0), inv.balance_amount)),
      }))
      .filter((a) => a.amount > 0);

    const sumAlloc = roundMoney(allocations.reduce((s, a) => s + a.amount, 0));
    if (sumAlloc > amount) {
      toast.error('Total allocated amount cannot exceed the payment amount.');
      return;
    }

    setSubmittingPayment(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `pay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const res = await collectFeePayment(resolvedTenantId, {
        studentId: selectedStudent.id,
        studentName: selectedStudent.name,
        paymentDate: payDate,
        amount,
        paymentMethod: payMethod,
        bankAccountId: payMethod === 'cash' ? null : payBankAccountId || null,
        allocations,
        reference: payReference.trim(),
        receivedBy: resolvedCurrentUserId,
        idempotencyKey,
      });
      const unallocAmt = roundMoney(sanitizeMoney(res.unallocated_amount ?? 0));
      toast.success(
        `Receipt ${res.receipt_no} saved. Allocated: ${formatCurrency(res.allocated_amount ?? 0, activeCurrency)}` +
          (unallocAmt > 0
            ? `, Advance: ${formatCurrency(unallocAmt, activeCurrency)}`
            : '')
      );
      setPaymentModalOpen(false);
      await Promise.all([loadHistory(), Promise.resolve(resolvedOnRefresh())]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to collect fee payment.');
    } finally {
      setSubmittingPayment(false);
    }
  };

  // Open Issue Refund Modal
  const openRefundModal = (payment?: StudentFeeHistoryPayment) => {
    if (!canIssueRefund) {
      toast.error('Permission denied: Fee refund requires "fees.waive" or approval permission.');
      return;
    }
    if (!selectedStudent) {
      toast.error('Please select a student first.');
      return;
    }
    const defaultAdvance = history?.summary?.advance_credit ?? 0;
    setRefPaymentId(payment?.id ?? null);
    setRefDate(todayIso());
    setRefAmount(
      payment
        ? String(payment.unallocated_amount > 0 ? payment.unallocated_amount : payment.amount)
        : defaultAdvance > 0
          ? String(defaultAdvance)
          : ''
    );
    setRefMethod(payment ? (payment.payment_method === 'cash' ? 'cash' : 'bank') : 'cash');
    setRefBankAccountId(activeBankAccounts.find((b) => b.is_default)?.id || activeBankAccounts[0]?.id || '');
    setRefFromAdvance(payment ? payment.unallocated_amount > 0 : defaultAdvance > 0);
    setRefReason('');
    setRefundModalOpen(true);
  };

  const handleIssueRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canIssueRefund) {
      toast.error('Permission denied: Fee refund requires "fees.waive" or approval permission.');
      return;
    }
    if (!selectedStudent) return;
    const amount = roundMoney(sanitizeMoney(refAmount));
    if (amount <= 0) {
      toast.error('Refund amount must be greater than zero.');
      return;
    }
    if (!refReason.trim()) {
      toast.error('Please enter a refund reason.');
      return;
    }

    const linkedErpPayment = refPaymentId
      ? history?.payments?.find((p) => p.id === refPaymentId)
      : undefined;
    if (refPaymentId && !linkedErpPayment) {
      toast.error('Selected payment could not be verified for this student.');
      return;
    }
    if (refFromAdvance) {
      const maxAdvance = linkedErpPayment
        ? roundMoney(sanitizeMoney(linkedErpPayment.unallocated_amount))
        : roundMoney(sanitizeMoney(history?.summary?.advance_credit ?? 0));
      if (amount > maxAdvance + 0.005) {
        toast.error(
          `Refund amount (${formatCurrency(amount, activeCurrency)}) exceeds available advance credit (${formatCurrency(maxAdvance, activeCurrency)}).`
        );
        return;
      }
    } else if (linkedErpPayment) {
      const maxPay = roundMoney(sanitizeMoney(linkedErpPayment.amount));
      if (amount > maxPay + 0.005) {
        toast.error(
          `Refund amount (${formatCurrency(amount, activeCurrency)}) exceeds payment amount (${formatCurrency(maxPay, activeCurrency)}).`
        );
        return;
      }
    }

    setSubmittingRefund(true);
    try {
      const rfd = await issueFeeRefund(resolvedTenantId, {
        studentId: selectedStudent.id,
        paymentId: refPaymentId,
        refundDate: refDate,
        amount,
        paymentMethod: refMethod,
        bankAccountId: refMethod === 'bank' ? refBankAccountId || null : null,
        refundFromAdvance: refFromAdvance,
        reason: refReason.trim(),
        approvedBy: resolvedCurrentUserId,
        createdBy: resolvedCurrentUserId,
      });
      const syncResult = await syncRefundToOperationalFeeRecords({
        studentId: selectedStudent.id,
        refundNo: rfd.refund_no,
        refundAmount: amount,
        refundFromAdvance: refFromAdvance,
        reason: refReason.trim(),
        linkedReceiptNo: linkedErpPayment?.receipt_no ?? null,
        linkedPaymentId: refPaymentId,
      }).catch((err) => {
        console.warn('[StudentFeeHistoryPanel] Operational fee record refund sync warning:', err);
        toast.warning(
          err instanceof Error
            ? `Refund ${rfd.refund_no} posted to GL, but operational fee sync failed: ${err.message}`
            : `Refund ${rfd.refund_no} posted to GL, but operational fee sync failed.`
        );
        return { matched: true, updatedCount: 0 };
      });
      if (!syncResult.matched) {
        toast.warning(
          `Refund ${rfd.refund_no} posted to GL. No exact matching Fee Collection receipt was found, so operational fee records were left untouched.`
        );
      }
      toast.success(`Refund ${rfd.refund_no} issued.`);
      setRefundModalOpen(false);
      await Promise.all([loadHistory(), Promise.resolve(resolvedOnRefresh())]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to issue refund.');
    } finally {
      setSubmittingRefund(false);
    }
  };

  const printedTimestamp = new Date().toLocaleString('en-GB');

  return (
    <div className="space-y-6 sfh-a4-printable">
      <style>
        {`
          @media print {
            @page {
              size: A4 portrait;
              margin: 12mm;
            }
            .sfh-a4-printable {
              width: 100% !important;
              max-width: 186mm !important;
              margin: 0 auto !important;
              color: #0f172a !important;
              background: #ffffff !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .sfh-a4-printable table {
              font-size: 11px !important;
            }
            .sfh-a4-printable tr {
              page-break-inside: avoid;
              break-inside: avoid;
            }
          }
        `}
      </style>

      {/* Print-only Statement Header */}
      {selectedStudent && (
        <div className="hidden print:block border-b-2 border-slate-900 pb-3 mb-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-slate-600">{schoolName}</p>
              <h1 className="text-xl font-bold uppercase mt-0.5">Student Financial Statement</h1>
              <p className="text-xs text-slate-700 mt-1">
                Student: <strong>{selectedStudent.name}</strong> ({selectedStudent.regNo || selectedStudent.schoolId || selectedStudent.id}) | Class:{' '}
                {resolveClassLabel(selectedStudent.classId)} | Father: {selectedStudent.fatherName || 'N/A'}
                {(selectedStudent.whatsappPhone || selectedStudent.phone) ? ` | Contact: ${formatPkPhone(selectedStudent.whatsappPhone || selectedStudent.phone)}` : ''}
              </p>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Period: {effectiveDates.fromDate || 'Beginning'} to {effectiveDates.toDate || 'Present'}
              </p>
            </div>
            <div className="text-right text-[11px] font-mono text-slate-700">
              <div>
                <strong>Printed By:</strong> {printActor.label}
              </div>
              <div>Printed: {printedTimestamp}</div>
            </div>
          </div>
        </div>
      )}

      {/* Unified Fee Counter Clarity Banner */}
      <div className="print:hidden rounded-2xl border border-indigo-200 dark:border-indigo-800/80 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 text-xs text-indigo-950 dark:text-indigo-100 leading-relaxed min-w-0">
          <Info className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
          <p className="min-w-0">
            Fee collection &amp; 2&times;A5 challans are managed in <strong>Fee Collection</strong> (<code>/accountant/fees</code>) &mdash; your single counter for Cash/Bank, discounts, family bundles &amp; advance wallets. This view shows your <strong>GL Ledger &amp; Payment Audit History</strong> (including legacy ERP invoices/payments).
          </p>
        </div>
        <Link
          to={
            selectedStudentId
              ? `/accountant/fees?student=${encodeURIComponent(selectedStudentId)}`
              : '/accountant/fees'
          }
          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[34px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors shrink-0"
        >
          <span>Open Fee Collection</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
        </Link>
      </div>

      {/* Top Bar: Student Search/Select & Actions */}
      <Card className="print:hidden">
        <CardHeader className="pb-4">
          <div className="flex flex-col gap-3">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-lg">
                <UserIcon className="h-5 w-5 text-primary" />
                Student Fees
              </CardTitle>
              <CardDescription>
                Invoices, payments &amp; balance
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => void loadHistory()} disabled={!selectedStudentId || loadingHistory}>
                <RefreshCw className={`mr-1.5 h-4 w-4 ${loadingHistory ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="min-h-[44px] md:min-h-[32px]"
                onClick={() => void handleDownloadStatementPythonPdf()}
                disabled={!selectedStudent || exportingPdf}
              >
                <FileDown className="mr-1.5 h-4 w-4" />
                {exportingPdf ? 'Generating...' : 'A4 PDF'}
              </Button>
              <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => window.print()} disabled={!selectedStudent}>
                <Printer className="mr-1.5 h-4 w-4" />
                Print A4
              </Button>
              <Button size="sm" variant="secondary" className="min-h-[44px] md:min-h-[32px]" onClick={() => openRefundModal()} disabled={!selectedStudent}>
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Refund
              </Button>
              <Button size="sm" variant="outline" className="min-h-[44px] md:min-h-[32px]" onClick={openIssueInvoiceModal} disabled={!selectedStudent}>
                <Plus className="mr-1.5 h-4 w-4" />
                New Invoice
              </Button>
              <Button size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={openCollectPaymentModal} disabled={!selectedStudent}>
                <CreditCard className="mr-1.5 h-4 w-4" />
                Collect Payment
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Unified Instant Searchable Student Combobox */}
          <div ref={comboboxRef} className="relative space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="student-combobox-input">
                Find &amp; Select Student ({filteredStudents.length}{' '}
                {loadingStudents ? 'loading...' : 'matching'})
              </Label>
              {selectedStudent && (
                <span className="text-[11px] text-muted-foreground font-mono truncate">
                  Active: {selectedStudent.regNo || selectedStudent.schoolId || selectedStudent.id}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div
                className="flex-1 min-w-0"
                onFocus={() => {
                  setIsStudentDropdownOpen(true);
                  setHighlightedIndex(0);
                }}
                onKeyDown={(e) => {
                  const visibleList = filteredStudents.slice(0, 60);
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (!isStudentDropdownOpen) {
                      setIsStudentDropdownOpen(true);
                    }
                    setHighlightedIndex((prev) =>
                      visibleList.length === 0 ? 0 : Math.min(visibleList.length - 1, prev + 1)
                    );
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setHighlightedIndex((prev) => Math.max(0, prev - 1));
                  } else if (e.key === 'Escape') {
                    setIsStudentDropdownOpen(false);
                  }
                }}
              >
                <SearchBar
                  id="student-combobox-input"
                  value={studentSearch}
                  onChange={(val) => {
                    setStudentSearch(val);
                    setIsStudentDropdownOpen(true);
                    setHighlightedIndex(0);
                  }}
                  onEnter={() => {
                    if (!isStudentDropdownOpen) return;
                    const visibleList = filteredStudents.slice(0, 60);
                    const picked = visibleList[highlightedIndex];
                    if (picked) {
                      setSelectedStudentId(picked.id);
                      setStudentSearch('');
                      setIsStudentDropdownOpen(false);
                    }
                  }}
                  clearOnEscape
                  showResultCount
                  resultCount={filteredStudents.length}
                  totalCount={students.length}
                  accentColor="emerald"
                  placeholder={
                    loadingStudents
                      ? 'Loading students...'
                      : selectedStudent
                        ? `${selectedStudent.name} (${selectedStudent.regNo || selectedStudent.schoolId || selectedStudent.id}) — type to switch...`
                        : 'Search Name, RegNo, Father Name, Phone, or Class...'
                  }
                  ariaLabel="Find and select student"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                aria-label="Toggle student dropdown"
                aria-expanded={isStudentDropdownOpen}
                onClick={() => setIsStudentDropdownOpen((prev) => !prev)}
                className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-xl shrink-0"
              >
                <ChevronDown
                  className={cn(
                    'h-4 w-4 transition-transform',
                    isStudentDropdownOpen && 'rotate-180'
                  )}
                />
              </Button>
            </div>

            {isStudentDropdownOpen && (
              <div
                id="student-combobox-listbox"
                role="listbox"
                className="absolute left-0 right-0 top-full z-50 mt-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800"
              >
                {filteredStudents.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                    No matching students found{studentSearch ? ` for "${studentSearch}"` : ''}.
                  </div>
                ) : (
                  <>
                    {filteredStudents.slice(0, 60).map((st, idx) => {
                      const isSelected = st.id === selectedStudentId;
                      const isHighlighted = idx === highlightedIndex;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setHighlightedIndex(idx)}
                          onClick={() => {
                            setSelectedStudentId(st.id);
                            setStudentSearch('');
                            setIsStudentDropdownOpen(false);
                          }}
                          className={cn(
                            'w-full min-h-[44px] px-3.5 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors',
                            isHighlighted
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-950 dark:text-emerald-100'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60',
                            isSelected && 'font-semibold'
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 truncate">
                              <span className="font-semibold text-slate-900 dark:text-white truncate">
                                {st.name}
                              </span>
                              <span className="font-mono text-[11px] text-muted-foreground shrink-0">
                                ({st.regNo || st.schoolId || st.id})
                              </span>
                            </div>
                            <div className="text-[11px] text-muted-foreground truncate">
                              Class {resolveClassLabel(st.classId)}
                              {st.fatherName ? ` • S/D of ${st.fatherName}` : ''}
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                    {filteredStudents.length > 60 && (
                      <div className="px-3.5 py-2 text-[11px] text-center text-muted-foreground bg-muted/30">
                        Showing top 60 of {filteredStudents.length} students. Keep typing to narrow down.
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Date Range Presets */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground mr-1">
              <Calendar className="h-3.5 w-3.5" />
              History Range:
            </span>
            {(
              [
                { key: '1m', label: '1 Month' },
                { key: '6m', label: '6 Months' },
                { key: '1y', label: '1 Year' },
                { key: '2y', label: '2 Years' },
                { key: 'all', label: 'All History' },
                { key: 'custom', label: 'Custom Dates' },
              ] as const
            ).map((preset) => (
              <Button
                key={preset.key}
                type="button"
                size="sm"
                variant={rangePreset === preset.key ? 'default' : 'outline'}
                className="min-h-[44px] md:min-h-[32px] md:h-8 text-xs"
                onClick={() => setRangePreset(preset.key)}
              >
                {preset.label}
              </Button>
            ))}

            {rangePreset === 'custom' && (
              <div className="flex flex-wrap items-center gap-2 ml-2">
                <Input
                  type="date"
                  value={customFromDate}
                  onChange={(e) => setCustomFromDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[32px] md:h-8 w-36 text-xs"
                />
                <span className="text-xs text-muted-foreground">to</span>
                <Input
                  type="date"
                  value={customToDate}
                  onChange={(e) => setCustomToDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[32px] md:h-8 w-36 text-xs"
                />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {historyError && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{historyError}</span>
        </div>
      )}

      {!selectedStudent && !loadingStudents && (
        <div className="rounded-md border border-dashed bg-muted/20 p-6 text-center text-sm text-muted-foreground">
          Select a student to view fee invoices and payments.
        </div>
      )}

      {selectedStudent && operationalStudentFees.length > 0 && (
        <Card className="border-emerald-200/80 dark:border-emerald-800/70 bg-emerald-50/40 dark:bg-emerald-950/20">
          <CardHeader className="p-4 sm:p-5 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="text-sm sm:text-base flex items-center gap-2 text-emerald-950 dark:text-emerald-100">
                <Wallet className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Fee Collection Counter Summary ({operationalSummary.count} Active Challan{operationalSummary.count === 1 ? '' : 's'})</span>
              </CardTitle>
              <CardDescription className="text-xs text-emerald-900/75 dark:text-emerald-200/75 mt-0.5">
                Live operational totals from Fee Collection for {selectedStudent.name} ({resolveClassLabel(selectedStudent.classId)})
              </CardDescription>
            </div>
            <Link
              to={`/accountant/fees?student=${encodeURIComponent(selectedStudent.id)}`}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-semibold shrink-0 print:hidden"
            >
              <span>Collect / Print Challan</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          </CardHeader>
          <CardContent className="p-4 pt-0 sm:p-5 sm:pt-0">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-xl bg-white/90 dark:bg-slate-900/80 border border-emerald-100 dark:border-emerald-900/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Operational Billed</span>
                <span className="font-bold text-sm sm:text-base tabular-nums text-slate-900 dark:text-white">
                  {formatCurrency(operationalSummary.totalBilled, activeCurrency)}
                </span>
              </div>
              <div className="rounded-xl bg-white/90 dark:bg-slate-900/80 border border-emerald-100 dark:border-emerald-900/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Operational Collected</span>
                <span className="font-bold text-sm sm:text-base tabular-nums text-emerald-600 dark:text-emerald-400">
                  {formatCurrency(operationalSummary.totalCollected, activeCurrency)}
                </span>
              </div>
              <div className="rounded-xl bg-white/90 dark:bg-slate-900/80 border border-emerald-100 dark:border-emerald-900/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Operational Due</span>
                <span className="font-bold text-sm sm:text-base tabular-nums text-amber-600 dark:text-amber-400">
                  {formatCurrency(operationalSummary.totalPending, activeCurrency)}
                </span>
              </div>
              <div className="rounded-xl bg-white/90 dark:bg-slate-900/80 border border-emerald-100 dark:border-emerald-900/60 p-3">
                <span className="text-[11px] text-muted-foreground block">Advance Wallet</span>
                <span className="font-bold text-sm sm:text-base tabular-nums text-blue-600 dark:text-blue-400">
                  {formatCurrency(operationalSummary.advanceBalance, activeCurrency)}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <Card>
          <CardHeader className="p-3 sm:p-6 pb-1.5 sm:pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Total Invoiced</span>
              <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
            </CardDescription>
            <CardTitle className="text-sm min-[380px]:text-base sm:text-2xl tabular-nums whitespace-nowrap">
              {formatCurrency(history?.summary?.total_invoiced ?? 0, activeCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0 text-[11px] sm:text-xs text-muted-foreground">
            All billed fees
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 sm:p-6 pb-1.5 sm:pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Total Paid</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            </CardDescription>
            <CardTitle className="text-sm min-[380px]:text-base sm:text-2xl text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
              {formatCurrency(history?.summary?.total_paid ?? 0, activeCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0 text-[11px] sm:text-xs text-muted-foreground">
            Received payments
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 sm:p-6 pb-1.5 sm:pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Balance Due</span>
              <AlertCircle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            </CardDescription>
            <CardTitle className="text-sm min-[380px]:text-base sm:text-2xl text-amber-600 dark:text-amber-400 tabular-nums whitespace-nowrap">
              {formatCurrency(history?.summary?.outstanding_balance ?? 0, activeCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0 text-[11px] sm:text-xs text-muted-foreground">
            Unpaid invoices
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-3 sm:p-6 pb-1.5 sm:pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Advance Credit</span>
              <Wallet className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
            </CardDescription>
            <CardTitle className="text-sm min-[380px]:text-base sm:text-2xl text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">
              {formatCurrency(history?.summary?.advance_credit ?? 0, activeCurrency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0 text-[11px] sm:text-xs text-muted-foreground">
            Overpaid balance
          </CardContent>
        </Card>
      </div>

      {/* Chronological Fee Invoices Table */}
      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">Fee Invoices</CardTitle>
            <CardDescription>
              Bills for {selectedStudent?.name || 'selected student'}
            </CardDescription>
          </div>
          <Badge variant="outline" className="w-fit">{sortedInvoices.length} invoices</Badge>
        </CardHeader>
        <CardContent>
          {/* Mobile Cards */}
          <div className="md:hidden print:hidden space-y-2.5">
            {sortedInvoices.length === 0 ? (
              <div className="py-6 text-center text-xs text-muted-foreground border rounded-lg">
                {!selectedStudent
                  ? 'Select a student above to view fee invoices.'
                  : loadingHistory
                    ? 'Loading invoices...'
                    : 'No fee invoices found for this period.'}
              </div>
            ) : (
              sortedInvoices.map((inv) => (
                <div key={inv.id} className="rounded-xl border p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold block">{inv.invoice_no}</span>
                      <span className="text-muted-foreground">{inv.billing_month}</span>
                    </div>
                    {invoiceStatusBadge(inv.status)}
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t text-[11px] tabular-nums">
                    <div>
                      <span className="text-muted-foreground block">Total</span>
                      <span className="font-medium whitespace-nowrap">{formatCurrency(inv.total_amount, activeCurrency)}</span>
                    </div>
                    <div className="text-center">
                      <span className="text-muted-foreground block">Paid</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium whitespace-nowrap">{formatCurrency(inv.paid_amount, activeCurrency)}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-muted-foreground block">Balance</span>
                      <span className="font-semibold whitespace-nowrap">{formatCurrency(inv.balance_amount, activeCurrency)}</span>
                    </div>
                  </div>
                  <div className="flex justify-between text-[11px] text-muted-foreground pt-1">
                    <span>Issue: {inv.issue_date}</span>
                    <span>Due: {inv.due_date}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block print:block rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice No</TableHead>
                  <TableHead>Billing Month</TableHead>
                  <TableHead>Issue Date</TableHead>
                  <TableHead>Due Date</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedInvoices.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                      {!selectedStudent
                        ? 'Select a student above to view fee invoices.'
                        : loadingHistory
                          ? 'Loading invoices...'
                          : 'No fee invoices found for this period.'}
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedInvoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-mono text-xs font-medium">{inv.invoice_no}</TableCell>
                      <TableCell>{inv.billing_month}</TableCell>
                      <TableCell>{inv.issue_date}</TableCell>
                      <TableCell>{inv.due_date}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                        {formatCurrency(inv.total_amount, activeCurrency)}
                      </TableCell>
                      <TableCell className="text-right text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                        {formatCurrency(inv.paid_amount, activeCurrency)}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                        {formatCurrency(inv.balance_amount, activeCurrency)}
                      </TableCell>
                      <TableCell>{invoiceStatusBadge(inv.status)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Chronological Payment & Receipt History Table */}
      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">Payment History</CardTitle>
            <CardDescription>
              Receipts, allocations &amp; advance credits
            </CardDescription>
          </div>
          <Badge variant="outline" className="w-fit">{sortedPayments.length} receipts</Badge>
        </CardHeader>
        <CardContent>
          {/* Mobile Cards */}
          <div className="md:hidden print:hidden space-y-2.5">
            {sortedPayments.length === 0 ? (
              <div className="py-6 text-center text-xs text-muted-foreground border rounded-lg">
                {!selectedStudent
                  ? 'Select a student above to view payment receipts.'
                  : loadingHistory
                    ? 'Loading payments...'
                    : 'No payments recorded for this period.'}
              </div>
            ) : (
              sortedPayments.map((pmt) => (
                <div key={pmt.id} className="rounded-xl border p-3 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold block">{pmt.receipt_no}</span>
                      <span className="text-[11px] text-muted-foreground capitalize">
                        {pmt.payment_date} &bull; {pmt.payment_method}
                      </span>
                    </div>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      {formatCurrency(pmt.amount, activeCurrency)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-2 border-t tabular-nums">
                    <span className="text-emerald-700 dark:text-emerald-400">Allocated: {formatCurrency(pmt.allocated_amount, activeCurrency)}</span>
                    {pmt.unallocated_amount > 0 && (
                      <span className="text-blue-600 dark:text-blue-400 font-medium">Advance: {formatCurrency(pmt.unallocated_amount, activeCurrency)}</span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Received By: {resolveReceivedByLabel(pmt.received_by)}
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-[44px] text-xs"
                      onClick={() => void openSinglePaymentReceiptPrint(pmt)}
                    >
                      <Printer className="mr-1.5 h-3.5 w-3.5" />
                      Receipt
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-[44px] text-xs"
                      onClick={() => openRefundModal(pmt)}
                    >
                      <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                      Refund
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block print:block rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Receipt No</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Allocated vs Advance</TableHead>
                  <TableHead>Linked Invoices</TableHead>
                  <TableHead>Received By</TableHead>
                  <TableHead className="text-right print:hidden">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedPayments.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                      {!selectedStudent
                        ? 'Select a student above to view payment receipts.'
                        : loadingHistory
                          ? 'Loading payments...'
                          : 'No payments recorded for this period.'}
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedPayments.map((pmt) => (
                    <TableRow key={pmt.id}>
                      <TableCell className="font-mono text-xs font-medium">{pmt.receipt_no}</TableCell>
                      <TableCell>{pmt.payment_date}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums whitespace-nowrap">
                        {formatCurrency(pmt.amount, activeCurrency)}
                      </TableCell>
                      <TableCell className="capitalize">{pmt.payment_method}</TableCell>
                      <TableCell className="text-xs">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            Allocated: {formatCurrency(pmt.allocated_amount, activeCurrency)}
                          </span>
                          {pmt.unallocated_amount > 0 && (
                            <span className="text-blue-600 dark:text-blue-400 font-medium tabular-nums whitespace-nowrap">
                              Advance: {formatCurrency(pmt.unallocated_amount, activeCurrency)}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {(pmt.allocations ?? []).length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {(pmt.allocations ?? []).map((al) => (
                              <Badge key={`${pmt.id}-${al.invoice_id}`} variant="secondary" className="font-mono text-[11px] tabular-nums whitespace-nowrap">
                                {al.invoice_id
                                  ? invoiceNoById.get(al.invoice_id) || al.invoice_id.slice(0, 8)
                                  : 'N/A'}
                                : {formatCurrency(al.allocated_amount, activeCurrency)}
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">Unallocated / Advance</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs font-medium">
                        {resolveReceivedByLabel(pmt.received_by)}
                      </TableCell>
                      <TableCell className="text-right print:hidden">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="min-h-[32px] h-8 text-xs"
                            onClick={() => void openSinglePaymentReceiptPrint(pmt)}
                          >
                            <Printer className="mr-1 h-3.5 w-3.5" />
                            Receipt
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="min-h-[32px] h-8 text-xs"
                            onClick={() => openRefundModal(pmt)}
                          >
                            <RotateCcw className="mr-1 h-3.5 w-3.5" />
                            Refund
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Print-only Statement Footer */}
      {selectedStudent && (
        <div className="hidden print:flex items-center justify-between gap-4 border-t border-slate-300 pt-3 mt-4 text-[10px] text-slate-600">
          <span>
            <strong>Printed By:</strong> {printActor.label}
          </span>
          <span className="font-mono">Printed: {printedTimestamp}</span>
          <span>{schoolName} &bull; Official Fee Statement</span>
        </div>
      )}

      {/* Modal 1: Issue New Fee Invoice */}
      <Dialog open={invoiceModalOpen} onOpenChange={setInvoiceModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Fee Invoice</DialogTitle>
            <DialogDescription>
              Create a fee bill for {selectedStudent?.name || 'student'}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleIssueInvoiceSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="inv-month">Billing Month</Label>
                <Input
                  id="inv-month"
                  type="month"
                  value={invBillingMonth}
                  onChange={(e) => setInvBillingMonth(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inv-issue-date">Issue Date</Label>
                <Input
                  id="inv-issue-date"
                  type="date"
                  value={invIssueDate}
                  onChange={(e) => setInvIssueDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inv-due-date">Due Date</Label>
                <Input
                  id="inv-due-date"
                  type="date"
                  value={invDueDate}
                  onChange={(e) => setInvDueDate(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Fee Line Items</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setInvItems((prev) => [
                      ...prev,
                      {
                        id: `line-${Date.now()}-${prev.length}`,
                        description: '',
                        amount: '0',
                        accountId: defaultTuitionAccountId,
                      },
                    ])
                  }
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add Line
                </Button>
              </div>
              <div className="space-y-2 rounded-md border p-3">
                {invItems.map((item, idx) => (
                  <div key={item.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-5">
                      <Input
                        placeholder="Fee description"
                        value={item.description}
                        onChange={(e) =>
                          setInvItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, description: e.target.value } : row))
                          )
                        }
                        required
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <Select
                        value={item.accountId || undefined}
                        onValueChange={(val) => {
                          if (val === '__none__') return;
                          setInvItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, accountId: val } : row))
                          );
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Income Head" />
                        </SelectTrigger>
                        <SelectContent>
                          {incomeAccounts.length === 0 ? (
                            <SelectItem value="__none__" disabled>
                              No active income accounts
                            </SelectItem>
                          ) : (
                            incomeAccounts.map((acc) => (
                              <SelectItem key={acc.id} value={acc.id}>
                                {acc.code} — {acc.name}
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="sm:col-span-2">
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.amount}
                        onChange={(e) =>
                          setInvItems((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, amount: e.target.value } : row))
                          )
                        }
                        required
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={invItems.length <= 1}
                        onClick={() => setInvItems((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="inv-discount">Discount</Label>
                <Input
                  id="inv-discount"
                  type="number"
                  min="0"
                  step="0.01"
                  value={invDiscount}
                  onChange={(e) => setInvDiscount(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inv-fine">Late Fine (4300)</Label>
                <Input
                  id="inv-fine"
                  type="number"
                  min="0"
                  step="0.01"
                  value={invLateFine}
                  onChange={(e) => setInvLateFine(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inv-notes">Notes</Label>
                <Input
                  id="inv-notes"
                  placeholder="Optional remarks"
                  value={invNotes}
                  onChange={(e) => setInvNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="rounded-md bg-muted p-3 text-sm flex flex-wrap items-center justify-between gap-2">
              <span>Subtotal: {formatCurrency(invoiceTotals.subtotal, activeCurrency)}</span>
              <span>Discount: -{formatCurrency(invoiceTotals.discount, activeCurrency)}</span>
              <span>Fine: +{formatCurrency(invoiceTotals.fine, activeCurrency)}</span>
              <span className="font-bold text-base">
                Net Total: {formatCurrency(invoiceTotals.netTotal, activeCurrency)}
              </span>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInvoiceModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingInvoice}>
                {submittingInvoice ? 'Posting...' : 'Issue Invoice & Post GL'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal 2: Collect Fee Payment */}
      <Dialog open={paymentModalOpen} onOpenChange={setPaymentModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Collect Payment — {selectedStudent?.name}</DialogTitle>
            <DialogDescription>
              Apply payment to open invoices. Extra amount saves as advance credit.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCollectPaymentSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="pay-date">Payment Date</Label>
                <Input
                  id="pay-date"
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pay-amount">Amount Received ({activeCurrency})</Label>
                <div className="flex gap-2">
                  <Input
                    id="pay-amount"
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    required
                  />
                  <Button type="button" variant="outline" size="sm" onClick={() => handleAutoAllocateFifo()}>
                    Auto-Allocate
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pay-method">Payment Method</Label>
                <Select value={payMethod} onValueChange={(v) => setPayMethod(v as PaymentMethod)}>
                  <SelectTrigger id="pay-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank">Bank Transfer</SelectItem>
                    <SelectItem value="online">Online Payment</SelectItem>
                    <SelectItem value="cheque">Cheque</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {payMethod !== 'cash' && (
                <div className="space-y-1.5">
                  <Label htmlFor="pay-bank">Bank Account</Label>
                  <Select
                    value={payBankAccountId || undefined}
                    onValueChange={(val) => setPayBankAccountId(val === '__none__' ? '' : val)}
                  >
                    <SelectTrigger id="pay-bank">
                      <SelectValue placeholder="Select bank account" />
                    </SelectTrigger>
                    <SelectContent>
                      {activeBankAccounts.length === 0 ? (
                        <SelectItem value="__none__" disabled>
                          No active bank accounts
                        </SelectItem>
                      ) : (
                        activeBankAccounts.map((bk) => (
                          <SelectItem key={bk.id} value={bk.id}>
                            {bk.bank_name} — {bk.account_name}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="pay-ref">Reference / Slip No</Label>
                <Input
                  id="pay-ref"
                  placeholder="Optional bank/cheque/receipt reference"
                  value={payReference}
                  onChange={(e) => setPayReference(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>Multi-Invoice Allocation ({openInvoicesForSelected.length} open invoices)</Label>
              <div className="rounded-md border max-h-56 overflow-y-auto overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Month</TableHead>
                      <TableHead className="text-right">Balance Due</TableHead>
                      <TableHead className="text-right w-24 sm:w-36">Allocate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {openInvoicesForSelected.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-4">
                          No open invoices. Payment will save as advance credit.
                        </TableCell>
                      </TableRow>
                    ) : (
                      openInvoicesForSelected.map((inv) => (
                        <TableRow key={inv.id}>
                          <TableCell className="font-mono text-xs whitespace-nowrap">{inv.invoice_no}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{inv.billing_month}</TableCell>
                          <TableCell className="text-right text-xs font-medium whitespace-nowrap tabular-nums">
                            {formatCurrency(inv.balance_amount, activeCurrency)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Input
                              type="number"
                              min="0"
                              max={inv.balance_amount}
                              step="0.01"
                              className="h-7 w-24 sm:w-full ml-auto text-right text-xs tabular-nums"
                              value={payAllocations[inv.id] ?? '0'}
                              onChange={(e) =>
                                setPayAllocations((prev) => ({ ...prev, [inv.id]: e.target.value }))
                              }
                            />
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>

            <div className="rounded-md bg-muted p-3 text-sm flex flex-wrap items-center justify-between gap-2">
              <span>Total Paid: {formatCurrency(paymentAllocationSummary.totalPay, activeCurrency)}</span>
              <span className="text-emerald-700 dark:text-emerald-400">
                Allocated: {formatCurrency(paymentAllocationSummary.totalAllocated, activeCurrency)}
              </span>
              <span className="text-blue-600 dark:text-blue-400 font-semibold">
                Advance: {formatCurrency(paymentAllocationSummary.advanceAmount, activeCurrency)}
              </span>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPaymentModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingPayment}>
                {submittingPayment ? 'Collecting...' : 'Post Payment & Receipt'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal 3: Issue Fee Refund */}
      <Dialog open={refundModalOpen} onOpenChange={setRefundModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Issue Refund — {selectedStudent?.name}</DialogTitle>
            <DialogDescription>
              Refund advance credit or fee payment via cash or bank.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleIssueRefundSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ref-date">Refund Date</Label>
                <Input
                  id="ref-date"
                  type="date"
                  value={refDate}
                  onChange={(e) => setRefDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-amount">Refund Amount ({activeCurrency})</Label>
                <Input
                  id="ref-amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={refAmount}
                  onChange={(e) => setRefAmount(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-method">Refund Method</Label>
                <Select value={refMethod} onValueChange={(v) => setRefMethod(v as 'cash' | 'bank')}>
                  <SelectTrigger id="ref-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank">Bank Account</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {refMethod === 'bank' && (
                <div className="space-y-1.5">
                  <Label htmlFor="ref-bank">Bank Account</Label>
                  <Select
                    value={refBankAccountId || undefined}
                    onValueChange={(val) => setRefBankAccountId(val === '__none__' ? '' : val)}
                  >
                    <SelectTrigger id="ref-bank">
                      <SelectValue placeholder="Select bank account" />
                    </SelectTrigger>
                    <SelectContent>
                      {activeBankAccounts.length === 0 ? (
                        <SelectItem value="__none__" disabled>
                          No active bank accounts
                        </SelectItem>
                      ) : (
                        activeBankAccounts.map((bk) => (
                          <SelectItem key={bk.id} value={bk.id}>
                            {bk.bank_name} — {bk.account_name}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="ref-from-adv"
                checked={refFromAdvance}
                onCheckedChange={(checked) => setRefFromAdvance(Boolean(checked))}
              />
              <Label htmlFor="ref-from-adv" className="text-sm font-normal cursor-pointer">
                Refund from student advance credit
              </Label>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ref-reason">Reason for Refund</Label>
              <Input
                id="ref-reason"
                placeholder="e.g., Duplicate payment, Withdrawal advance settlement"
                value={refReason}
                onChange={(e) => setRefReason(e.target.value)}
                required
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRefundModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={submittingRefund}>
                {submittingRefund ? 'Posting Refund...' : 'Issue Refund'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default StudentFeeHistoryPanel;
