import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CreditCard,
  FileDown,
  MessageCircle,
  Phone,
  Printer,
  Receipt,
  ShieldCheck,
  User as UserIcon,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { FeeVoucherModal } from '@/components/FeeVoucherModal';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { getAllClasses, getAllFeeRecordsWithDeleted, getAllUsers } from '@/lib/api';
import {
  useResourceDelta,
  useCollectionSync,
  applyDeltaToList,
  type ResourceDeltaPayload,
} from '@/lib/events';
import {
  buildWhatsAppReminderMessage,
  calculateStudentAdvanceWallet,
  formatRs,
  isAdvanceFeeRecord,
  isFeeOverdue,
  resolveReceivedAmount,
  sanitizeMoney,
} from '@/lib/financeEngine';
import {
  getFinanceLaunchConfig,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import { downloadSmartA4Pdf, resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';
import { formatPkPhone } from '@/lib/phoneUtils';
import { reactiveStore } from '@/lib/reactiveStore';
import { resolveStudentFatherName } from '@/lib/studentIdentity';
import { assertTenantIsolation, normalizeTenantId } from '@/lib/saas/tenantManager';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { cn } from '@/lib/utils';
import type { Class, FeeRecord, Payment, User } from '@/types';

interface LedgerPaymentRow {
  id: string;
  receiptNo: string;
  date: string;
  method: string;
  amount: number;
  receivedBy: string;
  cycle: string;
  feeType: string;
  voucherNo?: string;
  isAdvance: boolean;
}

function getStatusBadgeClass(status: string, overdue: boolean): string {
  if (status === 'paid') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
  }
  if (overdue || status === 'overdue') {
    return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800';
  }
  if (status === 'partial') {
    return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
  }
  return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
}

function formatDateShort(raw?: string): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('en-GB');
}

/**
 * Dedicated Accountant-only Student Fee & Financial History page.
 * Displays strictly ONE student's fee challans, receipts, advance wallet credits, and dues —
 * NEVER exposes school-wide profit, expenses, net surplus, cash box, or other students' data.
 */
export function AccountantStudentLedger() {
  const { studentId = '' } = useParams<{ studentId: string }>();
  const navigate = useNavigate();
  const { user: authUser, activeTenant } = useAuth();
  const roleLower = (authUser?.role || '').toLowerCase();
  const roleBasePath =
    roleLower === 'vice_principal'
      ? 'vice_principal'
      : roleLower === 'admin'
        ? 'admin'
        : 'accountant';
  const feeHubPath =
    roleLower === 'admin' ? '/admin/accounting-erp?tab=student_fees' : `/${roleBasePath}/fees`;
  const buildCollectUrl = (feeId: string) =>
    roleLower === 'admin'
      ? `/admin/accounting-erp?tab=student_fees&student=${encodeURIComponent(studentId)}`
      : `/${roleBasePath}/fees?collect=${encodeURIComponent(feeId)}`;
  const buildStudentFeesUrl = (id: string) =>
    roleLower === 'admin'
      ? `/admin/accounting-erp?tab=student_fees&student=${encodeURIComponent(id)}`
      : `/${roleBasePath}/fees?student=${encodeURIComponent(id)}`;

  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || authUser?.tenantId),
    [activeTenant?.id, authUser?.tenantId]
  );

  const [isLoading, setIsLoading] = useState(true);
  const [student, setStudent] = useState<User | null>(null);
  const studentRef = React.useRef<User | null>(null);
  studentRef.current = student;
  const [classes, setClasses] = useState<Class[]>([]);
  const [studentFees, setStudentFees] = useState<FeeRecord[]>([]);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [voucherFee, setVoucherFee] = useState<FeeRecord | null>(null);

  const launchConfigKey = JSON.stringify(activeTenant?.metadata?.financeLaunch || null);
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    // Depend on serialized value so new tenant object refs cannot trigger infinite reload loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [launchConfigKey]
  );

  const hydrateFromArrays = useCallback(
    (allUsers: User[], allClasses: Class[], allFees: FeeRecord[]) => {
      const scopedClasses = allClasses.filter((c) => assertTenantIsolation(c.tenantId, targetTenantId));
      const matched = allUsers.find(
        (u) =>
          u.id === studentId &&
          u.role === 'student' &&
          !u.isArchived &&
          assertTenantIsolation(u.tenantId, targetTenantId)
      );
      const scopedFees = matched
        ? allFees.filter(
            (f) =>
              !f.isDeleted &&
              f.studentId === matched.id &&
              assertTenantIsolation(f.tenantId, targetTenantId) &&
              isFeeRecordOnOrAfterLaunch(f, launchConfig)
          )
        : [];

      setClasses(scopedClasses);
      setStudent(matched || null);
      setStudentFees(scopedFees);
    },
    [studentId, targetTenantId, launchConfig]
  );

  const loadLedger = useCallback(
    async (silent = false) => {
      if (!studentId) {
        setStudent(null);
        setStudentFees([]);
        setIsLoading(false);
        return;
      }

      if (!silent) {
        const cachedUsers = reactiveStore.getCollection<User>('users', targetTenantId);
        const cachedClasses = reactiveStore.getCollection<Class>('classes', targetTenantId);
        const cachedFees = reactiveStore.getCollection<FeeRecord>('feeRecords', targetTenantId);
        if (cachedUsers.length > 0) {
          hydrateFromArrays(cachedUsers, cachedClasses, cachedFees);
          setIsLoading(false);
        } else {
          setIsLoading(true);
        }
      }

      try {
        const [u, c, f] = await Promise.all([
          getAllUsers().catch(() => reactiveStore.getCollection<User>('users', targetTenantId)),
          getAllClasses().catch(() => reactiveStore.getCollection<Class>('classes', targetTenantId)),
          getAllFeeRecordsWithDeleted().catch(() =>
            reactiveStore.getCollection<FeeRecord>('feeRecords', targetTenantId)
          ),
        ]);
        hydrateFromArrays(u, c, f);
      } finally {
        setIsLoading(false);
      }
    },
    [hydrateFromArrays, studentId, targetTenantId]
  );

  useEffect(() => {
    setAvatarFailed(false);
    void loadLedger(false);
  }, [loadLedger]);

  const handleFeeDelta = useCallback(
    (delta: ResourceDeltaPayload<FeeRecord>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      if (delta.mutationType === 'DELETE') {
        if (delta.item?.studentId && delta.item.studentId !== studentId) return;
        setStudentFees((prev) => applyDeltaToList(prev, delta));
        return;
      }
      const incoming = delta.item;
      if (!incoming || incoming.studentId !== studentId) return;
      if (incoming.isDeleted || !isFeeRecordOnOrAfterLaunch(incoming, launchConfig)) {
        setStudentFees((prev) =>
          applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' })
        );
        return;
      }
      setStudentFees((prev) => applyDeltaToList(prev, delta));
    },
    [studentId, targetTenantId, launchConfig]
  );

  const handleUserDelta = useCallback(
    (delta: ResourceDeltaPayload<User>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.id !== studentId) return;
      if (delta.mutationType === 'DELETE') {
        setStudent(null);
        setStudentFees([]);
        return;
      }
      const incoming = delta.item;
      if (!incoming) return;
      if (incoming.tenantId && !assertTenantIsolation(incoming.tenantId, targetTenantId)) return;
      if (incoming.role !== 'student' || incoming.isArchived) {
        setStudent(null);
        setStudentFees([]);
        return;
      }
      const wasMissing = !studentRef.current;
      setStudent((prev) => (prev ? { ...prev, ...incoming } : incoming));
      if (wasMissing) {
        const cachedFees = reactiveStore
          .getCollection<FeeRecord>('feeRecords', targetTenantId)
          .filter(
            (f) =>
              !f.isDeleted &&
              f.studentId === incoming.id &&
              assertTenantIsolation(f.tenantId, targetTenantId) &&
              isFeeRecordOnOrAfterLaunch(f, launchConfig)
          );
        setStudentFees(cachedFees);
      }
    },
    [studentId, targetTenantId, launchConfig]
  );

  const handleClassDelta = useCallback(
    (delta: ResourceDeltaPayload<Class>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setClasses((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  const handleCollectionSyncRefresh = useCallback(
    (payload?: { tenantId?: string }) => {
      if (payload?.tenantId && !assertTenantIsolation(payload.tenantId, targetTenantId)) return;
      void loadLedger(true);
    },
    [loadLedger, targetTenantId]
  );

  useResourceDelta<FeeRecord>('feeRecords', handleFeeDelta);
  useResourceDelta<User>('users', handleUserDelta);
  useResourceDelta<Class>('classes', handleClassDelta);
  useCollectionSync('feeRecords', handleCollectionSyncRefresh);
  useCollectionSync('users', handleCollectionSyncRefresh);
  useCollectionSync('classes', handleCollectionSyncRefresh);

  useEffect(() => {
    const handleTenantReset = () => {
      void loadLedger(true);
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => {
      window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
    };
  }, [loadLedger]);

  const classLabel = useMemo(() => {
    if (!student?.classId) return 'Unassigned Class';
    const cls = classes.find((c) => c.id === student.classId);
    if (!cls) return student.classId;
    return `${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
  }, [classes, student?.classId]);

  const billableFees = useMemo(() => {
    return studentFees
      .filter((f) => !isAdvanceFeeRecord(f))
      .sort((a, b) => {
        const tA = new Date(a.dueDate || a.createdAt || 0).getTime();
        const tB = new Date(b.dueDate || b.createdAt || 0).getTime();
        return tB - tA;
      });
  }, [studentFees]);

  const advanceRecords = useMemo(() => {
    return studentFees
      .filter((f) => isAdvanceFeeRecord(f))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  }, [studentFees]);

  const stats = useMemo(() => {
    let totalBilled = 0;
    let totalPaid = 0;
    let totalDue = 0;
    let overdueCount = 0;

    for (const f of billableFees) {
      const total = sanitizeMoney(f.totalFee);
      const received = resolveReceivedAmount(f);
      const balance = Math.max(0, total - received);
      totalBilled += total;
      totalPaid += received;
      totalDue += balance;
      if (balance > 0 && (f.status === 'overdue' || isFeeOverdue(f))) {
        overdueCount += 1;
      }
    }

    const advanceCredit = calculateStudentAdvanceWallet(studentFees).advanceBalance;

    return {
      totalBilled,
      totalPaid,
      totalDue,
      overdueCount,
      advanceCredit,
      challanCount: billableFees.length,
    };
  }, [billableFees, studentFees]);

  const firstUnpaidFee = useMemo(() => {
    return [...billableFees]
      .reverse()
      .find((f) => Math.max(0, (Number(f.totalFee) || 0) - resolveReceivedAmount(f)) > 0);
  }, [billableFees]);

  const paymentHistory = useMemo<LedgerPaymentRow[]>(() => {
    const rows: LedgerPaymentRow[] = [];
    for (const f of studentFees) {
      const isAdv = isAdvanceFeeRecord(f);
      const cycle = `${f.month || ''} ${f.year || ''}`.trim() || '—';
      const payments = Array.isArray(f.payments) ? f.payments : [];
      if (payments.length > 0) {
        payments.forEach((p: Payment, idx: number) => {
          rows.push({
            id: p.id || `${f.id}-p-${idx}`,
            receiptNo: p.receiptNo || f.voucherNo || f.id.slice(0, 8).toUpperCase(),
            date: p.date || f.updatedAt || f.createdAt || '',
            method: (p.method || f.paymentMode || 'cash').toUpperCase(),
            amount: Number(p.amount) || 0,
            receivedBy: p.receivedBy || f.recordedBy || 'Accounts Office',
            cycle,
            feeType: (f.feeType || 'monthly').toUpperCase(),
            voucherNo: f.voucherNo,
            isAdvance: isAdv,
          });
        });
      } else {
        const rec = resolveReceivedAmount(f);
        if (rec > 0) {
          rows.push({
            id: `${f.id}-settled`,
            receiptNo: f.voucherNo || f.id.slice(0, 8).toUpperCase(),
            date: f.updatedAt || f.createdAt || '',
            method: (f.paymentMode || 'cash').toUpperCase(),
            amount: rec,
            receivedBy: f.recordedBy || 'Accounts Office',
            cycle,
            feeType: (f.feeType || 'monthly').toUpperCase(),
            voucherNo: f.voucherNo,
            isAdvance: isAdv,
          });
        }
      }
    }
    return rows.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
  }, [studentFees]);

  const contactPhone = useMemo(() => {
    const raw = student?.whatsappPhone || student?.phone || '';
    return formatPkPhone(raw) || raw;
  }, [student?.phone, student?.whatsappPhone]);

  const initials = useMemo(() => {
    if (!student?.name) return 'ST';
    return student.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || '')
      .join('');
  }, [student?.name]);

  const handleDownloadStatementPdf = async () => {
    if (!student) return;
    setIsExportingPdf(true);
    try {
      const actor = resolveCurrentPrintActor();
      const schoolName =
        activeTenant?.schoolName?.trim() ||
        (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')?.trim()) ||
        'BLS School System';
      const allUsers = reactiveStore.getCollection<User>('users', targetTenantId);
      const resolvedFather = resolveStudentFatherName({ student, allUsers, fallback: '—' });
      const regOrId = student.regNo || student.schoolId || student.id;
      const safeSlug = student.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const payload = {
        schoolName,
        title: `Student Fee Statement — ${student.name}`,
        subtitle: `Reg #: ${regOrId} • Father: ${resolvedFather} • Class: ${classLabel} • Contact: ${contactPhone || 'N/A'}`,
        printedBy: actor.label,
        printedByName: actor.name,
        printedByRole: actor.roleLabel,
        kpis: [
          { label: 'Total Billed', value: formatRs(stats.totalBilled) },
          { label: 'Total Paid', value: formatRs(stats.totalPaid) },
          { label: 'Outstanding Due', value: formatRs(stats.totalDue) },
          { label: 'Advance Credit', value: formatRs(stats.advanceCredit) },
        ],
        sections: [
          {
            heading: 'Challan & Fee History',
            headers: ['Cycle', 'Voucher #', 'Type', 'Total', 'Paid', 'Balance', 'Status'],
            rows: billableFees.map((f) => {
              const paid = resolveReceivedAmount(f);
              const bal = Math.max(0, (Number(f.totalFee) || 0) - paid);
              return [
                `${f.month} ${f.year}`,
                f.voucherNo || f.id.slice(0, 8),
                (f.feeType || 'monthly').toUpperCase(),
                formatRs(f.totalFee),
                formatRs(paid),
                formatRs(bal),
                (f.status || 'pending').toUpperCase(),
              ];
            }),
          },
          {
            heading: 'Payment Receipts',
            headers: ['Receipt #', 'Date', 'Cycle', 'Method', 'Amount', 'Received By'],
            rows: paymentHistory.map((p) => [
              p.receiptNo,
              formatDateShort(p.date),
              p.cycle,
              p.method,
              formatRs(p.amount),
              p.receivedBy,
            ]),
          },
        ],
      };

      const res = await downloadSmartA4Pdf(
        'report',
        payload,
        `BLS_Fee_Statement_${safeSlug}_${regOrId.replace(/[^a-zA-Z0-9_-]+/g, '')}.pdf`
      );
      if (res.ok) {
        toast.success(`Fee statement PDF saved for ${student.name}.`);
      } else {
        toast.error('Unable to export student fee statement PDF.');
      }
    } finally {
      setIsExportingPdf(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-5 pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  if (!student) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center space-y-4 max-w-lg mx-auto mt-8">
        <div className="h-12 w-12 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
          <AlertCircle className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white">
            Student Fee Ledger Not Found
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            This student record is not available in the active campus or has been archived.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(-1)} className="min-h-[44px] rounded-xl">
            <ArrowLeft className="h-4 w-4" /> Go Back
          </Button>
          <Button asChild className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white">
            <Link to={feeHubPath}>
              {roleLower === 'admin' ? 'Back to Student Fee History' : 'Open Fee Collection'}
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  const regDisplay = student.regNo || student.schoolId || student.id;
  const collectTarget = firstUnpaidFee
    ? buildCollectUrl(firstUnpaidFee.id)
    : buildStudentFeesUrl(student.id);

  return (
    <div className="space-y-5 pb-16 min-w-0">
      {/* Header: Strictly This Student's Identity + Fee Actions (NO School Profit / Expenses) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => navigate(-1)}
            className="min-h-[40px] px-2.5 -ml-2 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl"
          >
            <ArrowLeft className="h-4 w-4" /> Back
          </Button>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            Student Ledger
          </span>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3.5 min-w-0">
            {student.profilePic && !avatarFailed ? (
              <img
                src={student.profilePic}
                alt={student.name}
                onError={() => setAvatarFailed(true)}
                className="h-14 w-14 sm:h-16 sm:w-16 rounded-2xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="h-14 w-14 sm:h-16 sm:w-16 rounded-2xl bg-emerald-600 text-white font-black text-lg flex items-center justify-center shrink-0">
                {initials || <UserIcon className="h-7 w-7" />}
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
                  {student.name}
                </h1>
                <Badge variant="outline" className="font-mono text-xs bg-slate-50 dark:bg-slate-800">
                  {regDisplay}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[11px] uppercase',
                    student.status === 'active'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                  )}
                >
                  {student.status || 'active'}
                </Badge>
              </div>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                S/D/O{' '}
                <strong>
                  {resolveStudentFatherName({
                    student,
                    allUsers: reactiveStore.getCollection<User>('users', targetTenantId),
                    fallback: '—',
                  })}
                </strong>{' '}
                &bull; <strong>{classLabel}</strong>
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                {contactPhone && (
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    {contactPhone}
                  </span>
                )}
                {student.monthlyFee !== undefined && student.monthlyFee !== null && (
                  <span>
                    Monthly Tuition: <strong className="text-slate-700 dark:text-slate-200">{formatRs(student.monthlyFee)}</strong>
                  </span>
                )}
                {student.discountType && student.discountType !== 'None' && (
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    Discount: {student.discountType}
                  </span>
                )}
                {(student.admissionDate || student.createdAt) && (
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5 shrink-0" />
                    Joined: {formatDateShort(student.admissionDate || student.createdAt)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full lg:w-auto shrink-0">
            <Button
              asChild
              className="col-span-2 sm:col-span-1 min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm"
            >
              <Link to={collectTarget}>
                <CreditCard className="h-4 w-4 shrink-0" />
                {firstUnpaidFee ? 'Collect Due Fee' : 'Collect / New Challan'}
              </Link>
            </Button>
            {stats.totalDue > 0 && contactPhone && (
              <Button
                type="button"
                variant="outline"
                title={getWhatsAppActionLabel('Send fee reminder via')}
                onClick={() =>
                  void openWhatsApp({
                    phone: student.whatsappPhone || student.phone,
                    message: buildWhatsAppReminderMessage(
                      student.name,
                      student.fatherName,
                      stats.totalDue,
                      'Pending Balance'
                    ),
                    recipientName: student.name,
                    requirePhone: true,
                  })
                }
                className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs font-semibold"
              >
                <MessageCircle className="h-4 w-4 shrink-0" /> Reminder
              </Button>
            )}
            {billableFees[0] && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setVoucherFee(billableFees[0])}
                className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold"
              >
                <Printer className="h-4 w-4 shrink-0" /> Challan
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={isExportingPdf}
              onClick={() => void handleDownloadStatementPdf()}
              className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold"
            >
              <FileDown className="h-4 w-4 shrink-0" /> {isExportingPdf ? 'Saving...' : 'Statement PDF'}
            </Button>
          </div>
        </div>
      </div>

      {/* Strictly Student-Scoped KPI Summary (4 Cards — ZERO School-Wide Metrics) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 min-w-0 overflow-hidden">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Billed
          </p>
          <p
            className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tabular-nums truncate mt-1"
            title={formatRs(stats.totalBilled)}
          >
            {formatRs(stats.totalBilled)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {stats.challanCount} challan{stats.challanCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 rounded-2xl p-4 min-w-0 overflow-hidden">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Total Paid
          </p>
          <p
            className="text-lg sm:text-xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums truncate mt-1"
            title={formatRs(stats.totalPaid)}
          >
            {formatRs(stats.totalPaid)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {paymentHistory.length} receipt{paymentHistory.length === 1 ? '' : 's'}
          </p>
        </div>

        <div
          className={cn(
            'bg-white dark:bg-slate-900 border rounded-2xl p-4 min-w-0 overflow-hidden',
            stats.totalDue > 0
              ? 'border-rose-200 dark:border-rose-900/60'
              : 'border-slate-200 dark:border-slate-800'
          )}
        >
          <p
            className={cn(
              'text-[11px] font-bold uppercase tracking-wider',
              stats.totalDue > 0
                ? 'text-rose-700 dark:text-rose-400'
                : 'text-slate-500 dark:text-slate-400'
            )}
          >
            Outstanding Due
          </p>
          <p
            className={cn(
              'text-lg sm:text-xl font-black tabular-nums truncate mt-1',
              stats.totalDue > 0
                ? 'text-rose-700 dark:text-rose-400'
                : 'text-emerald-700 dark:text-emerald-400'
            )}
            title={formatRs(stats.totalDue)}
          >
            {formatRs(stats.totalDue)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {stats.overdueCount > 0 ? `${stats.overdueCount} overdue` : 'None overdue'}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-900/60 rounded-2xl p-4 min-w-0 overflow-hidden">
          <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 flex items-center gap-1">
            <Wallet className="h-3.5 w-3.5 shrink-0" /> Advance Wallet
          </p>
          <p
            className="text-lg sm:text-xl font-black text-indigo-700 dark:text-indigo-400 tabular-nums truncate mt-1"
            title={formatRs(stats.advanceCredit)}
          >
            {formatRs(stats.advanceCredit)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {advanceRecords.length} credit{advanceRecords.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* Challan & Fee History */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
            Challan &amp; Fee History
          </h2>
          <Badge variant="outline" className="text-xs">
            {billableFees.length} Records
          </Badge>
        </div>

        {billableFees.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No fee challans yet.
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {billableFees.map((f) => {
                const paid = resolveReceivedAmount(f);
                const balance = Math.max(0, (Number(f.totalFee) || 0) - paid);
                const overdue = balance > 0 && isFeeOverdue(f);
                return (
                  <div key={f.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 dark:text-white">
                          {f.month} {f.year}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                          {f.voucherNo || f.id.slice(0, 8)} &bull; {(f.feeType || 'monthly').toUpperCase()}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className={cn('text-[10px] uppercase shrink-0', getStatusBadgeClass(f.status, overdue))}
                      >
                        {overdue && f.status !== 'paid' ? 'overdue' : f.status}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-xl">
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Total</span>
                        <span className="font-bold text-slate-900 dark:text-white tabular-nums">{formatRs(f.totalFee)}</span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Paid</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{formatRs(paid)}</span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Due</span>
                        <span
                          className={cn(
                            'font-bold tabular-nums',
                            balance > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
                          )}
                        >
                          {formatRs(balance)}
                        </span>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      {balance > 0 && (
                        <Button
                          asChild
                          size="sm"
                          className="flex-1 min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                        >
                          <Link to={buildCollectUrl(f.id)}>
                            {roleLower === 'admin' ? 'Open in ERP' : 'Collect'}
                          </Link>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setVoucherFee(f)}
                        className="flex-1 min-h-[40px] rounded-xl text-xs font-semibold"
                      >
                        <Printer className="h-3.5 w-3.5" /> Challan
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-left">Cycle</th>
                    <th className="px-4 py-3 text-left">Voucher #</th>
                    <th className="px-4 py-3 text-left">Type</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-right">Paid</th>
                    <th className="px-4 py-3 text-right">Balance</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {billableFees.map((f) => {
                    const paid = resolveReceivedAmount(f);
                    const balance = Math.max(0, (Number(f.totalFee) || 0) - paid);
                    const overdue = balance > 0 && isFeeOverdue(f);
                    return (
                      <tr key={f.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {f.month} {f.year}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {f.voucherNo || f.id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-3 text-xs uppercase text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {f.feeType || 'monthly'}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap">
                          {formatRs(f.totalFee)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                          {formatRs(paid)}
                        </td>
                        <td
                          className={cn(
                            'px-4 py-3 text-right font-bold tabular-nums whitespace-nowrap',
                            balance > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
                          )}
                        >
                          {formatRs(balance)}
                        </td>
                        <td className="px-4 py-3 text-center whitespace-nowrap">
                          <Badge
                            variant="outline"
                            className={cn('text-[10px] uppercase', getStatusBadgeClass(f.status, overdue))}
                          >
                            {overdue && f.status !== 'paid' ? 'overdue' : f.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {balance > 0 && (
                              <Button
                                asChild
                                size="sm"
                                className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                              >
                                <Link to={buildCollectUrl(f.id)}>
                                  {roleLower === 'admin' ? 'Open in ERP' : 'Collect'}
                                </Link>
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setVoucherFee(f)}
                              aria-label={`Print 2xA5 challan for ${f.month} ${f.year}`}
                              className="h-8 px-2.5 rounded-lg text-xs"
                            >
                              <Printer className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Payment Receipt History */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
              Payment Receipt History
            </h2>
          </div>
          <Badge variant="outline" className="text-xs">
            {paymentHistory.length} Receipts
          </Badge>
        </div>

        {paymentHistory.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No payments recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 text-left">Receipt #</th>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Cycle</th>
                  <th className="px-4 py-3 text-left">Method</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-left">Received By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {paymentHistory.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {p.receiptNo}
                      {p.isAdvance && (
                        <Badge
                          variant="outline"
                          className="ml-2 text-[9px] bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800"
                        >
                          ADV
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap tabular-nums">
                      {formatDateShort(p.date)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {p.cycle}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {p.method}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      {formatRs(p.amount)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {p.receivedBy}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Advance Wallet Credits (Only shown if credits exist) */}
      {advanceRecords.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-900/60 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-4 sm:px-5 py-3.5 border-b border-indigo-100 dark:border-indigo-900/40 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                Advance Wallet Credits
              </h2>
            </div>
            <Badge
              variant="outline"
              className="text-xs bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800"
            >
              {formatRs(stats.advanceCredit)} Available
            </Badge>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {advanceRecords.map((rec) => (
              <div key={rec.id} className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-mono font-semibold text-slate-900 dark:text-white">
                    {rec.voucherNo || rec.id}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 break-words">
                    {rec.description || `${rec.month} ${rec.year} Advance Credit`}
                  </p>
                </div>
                <span className="font-bold text-indigo-700 dark:text-indigo-400 tabular-nums shrink-0">
                  {formatRs(resolveReceivedAmount(rec) || rec.totalFee)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 11-Field BLS Cash Record 2×A5 Challan / Receipt Modal */}
      <FeeVoucherModal
        isOpen={Boolean(voucherFee)}
        onClose={() => setVoucherFee(null)}
        fee={voucherFee}
        student={student}
      />
    </div>
  );
}
