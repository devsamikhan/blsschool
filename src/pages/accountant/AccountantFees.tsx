import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Class, FeeRecord, User, Payment } from '../../types';
import {
  getAllFeeRecordsWithDeleted,
  getAllUsers,
  getAllClasses,
  createFeeRecord,
  updateFeeRecord,
  softDeleteFeeRecord,
  restoreFeeRecord,
  updateUser,
  recordActivityLog,
  createParentNotification,
  recordFeeCollectionToErp,
} from '../../lib/api';
import { reactiveStore } from '../../lib/reactiveStore';
import { resolveStudentFatherName } from '../../lib/studentIdentity';
import {
  buildOfficialFeeMessage,
  downloadSmartBulk3PartChallanPdf,
  formatPdfShareFeedback,
  printBulk3PartChallanSafely,
  resolveChallanSchoolPhone,
} from '../../lib/pdf/bulkChallanPrinter';
import {
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  calculateStudentAdvanceWallet,
  computeChallanChargeBreakdown,
  computeDualWalletStats,
  computeLateFineSuggestion,
  convertNumberToWords,
  hasAnnualChargeBilledForYear,
  hasOtherChargeBilledForCycle,
  recalculateFeeWithDiscountAndFine,
  reconcileFeeTotals,
  getApplicableAdvanceWallet,
  getNextCalendarMonth,
  getStudentPreviousDuesInvoices,
  resolveReceivedAmount,
  getDueDateForMonth,
  groupStudentsByFamily,
  buildWhatsAppReminderMessage,
  formatRs,
  generateAtomicVoucherNo,
  isAdvanceFeeRecord,
  isFeeOverdue,
  MAX_FEE_AMOUNT,
  roundMoney,
  sanitizeMoney,
  todayLocalYmd,
  validateFeeAmount,
  DISCOUNT_POLICIES,
} from '../../lib/financeEngine';
import { exportToCSV } from '@/lib/rustReports';
import { agentPolicyEngine } from '../../lib/agents/agentPolicyEngine';
import { formatPkPhone } from '@/lib/phoneUtils';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { openSms } from '@/lib/sms';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { isActiveEnrolledStudent } from '@/lib/teacher/teacherScope';
import {
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';
import {
  fetchAccountingBundle,
  hasActivePostedJournalForSource,
  reverseOperationalSourceJournals,
} from '@/lib/accounting/erpService';
import {
  Printer,
  FileDown,
  Sparkles,
  Receipt,
  Users,
  Layers,
  MessageCircle,
  MessageSquareText,
  Share2,
  Trash2,
  Bot,
  RotateCcw,
  Wallet,
  CheckCircle2,
  UserMinus,
  AlertTriangle,
  Download,
  ArrowRight,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import {
  useResourceDelta,
  useCollectionSync,
  applyDeltaToList,
  type ResourceDeltaPayload,
} from '../../lib/events';
import { assertTenantIsolation, normalizeTenantId } from '../../lib/saas/tenantManager';
import {
  getEffectiveBillingCycle,
  getSuggestedChallanCycle,
  getUpcomingChallanCycles,
  getFinanceLaunchConfig,
  isFeeRecordOnOrAfterLaunch,
  isAnnualChargeActiveForCycle,
  isOtherChargeActiveForCycle,
  formatScheduledChargeStatus,
  resolveMonthNumber,
} from '@/lib/finance/launchConfig';
import { FeeVoucherModal } from '../../components/FeeVoucherModal';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { buildUserSearchFields, matchesSmartSearch, smartSearchFilter } from '@/lib/search/smartSearch';

const MONTH_OPTIONS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export type CollectPaymentType = 'monthly' | 'annual' | 'admission' | 'other';

export const FEE_HEAD_ORDER: readonly CollectPaymentType[] = [
  'monthly',
  'admission',
  'annual',
  'other',
];

export const FEE_HEAD_LABELS: Record<CollectPaymentType, string> = {
  monthly: 'Tuition',
  admission: 'Admission',
  annual: 'Annual',
  other: 'Other',
};

export const FEE_HEAD_FULL_LABELS: Record<CollectPaymentType, string> = {
  monthly: 'Tuition Fee (Monthly)',
  annual: 'Annual Fee (Once / Year)',
  admission: 'Admission Fee (One-Time)',
  other: 'Other Charges',
};

export function normalizeCollectFeeType(
  feeType?: FeeRecord['feeType']
): CollectPaymentType {
  if (feeType === 'annual') return 'annual';
  if (feeType === 'admission') return 'admission';
  if (
    feeType === 'other' ||
    feeType === 'exam' ||
    feeType === 'transport' ||
    feeType === 'quarterly'
  ) {
    return 'other';
  }
  return 'monthly';
}

export interface FeeHeadSummary {
  key: CollectPaymentType;
  label: string;
  records: FeeRecord[];
  totalFee: number;
  paid: number;
  balance: number;
  isOverdue: boolean;
  status: 'paid' | 'partial' | 'pending' | 'overdue';
  primaryRecord: FeeRecord;
}

export interface FeeTableRow extends FeeRecord {
  isOverdue: boolean;
  isGrouped?: boolean;
  recordCount: number;
  records: FeeRecord[];
  primaryRecord: FeeRecord;
  headSummaries: FeeHeadSummary[];
  advanceBalance: number;
  isUnlinkedStudent: boolean;
  cycleCount: number;
  periodDisplay: string;
  allMonths: string;
  allYears: string;
  allFeeTypes: string;
  allFeeTypeLabels: string;
  allVoucherNos: string;
  regNo?: string;
  schoolId?: string;
  fatherName?: string;
  fatherCnic?: string;
  phone?: string;
}

const MONTH_INDEX_MAP = new Map(
  MONTH_OPTIONS.map((m, idx) => [m.toLowerCase(), idx])
);

function getFeeRecordTimestamp(f: FeeRecord): number {
  const createdTs = f.createdAt ? Date.parse(f.createdAt) : NaN;
  if (Number.isFinite(createdTs)) return createdTs;
  const dueTs = f.dueDate ? Date.parse(f.dueDate) : NaN;
  if (Number.isFinite(dueTs)) return dueTs;
  return 0;
}

function getCycleSortKey(f: FeeRecord): number {
  const y = parseInt(String(f.year || ''), 10) || 0;
  const m = MONTH_INDEX_MAP.get((f.month || '').trim().toLowerCase()) ?? -1;
  return y * 100 + Math.max(0, m);
}

/**
 * Deterministically picks the primary FeeRecord to represent a student (or fee head):
 *  1. Unpaid/overdue monthly (tuition) record (earliest due date first)
 *  2. Earliest overdue record of any head
 *  3. Earliest unpaid/partial record of any head
 *  4. Latest paid monthly (tuition) record
 *  5. Latest record overall
 */
export function pickPrimaryFeeRecord(
  records: FeeRecord[],
  todayYmd: string = todayLocalYmd()
): FeeRecord {
  if (records.length === 1) return records[0];

  const getRank = (f: FeeRecord): number => {
    const unpaid = sanitizeMoney(f.balance) > 0 && f.status !== 'paid';
    const type = normalizeCollectFeeType(f.feeType);
    const overdue = isFeeOverdue(f, todayYmd);
    if (unpaid && type === 'monthly') return 0;
    if (unpaid && overdue) return 1;
    if (unpaid) return 2;
    if (type === 'monthly') return 3;
    return 4;
  };

  return [...records].sort((a, b) => {
    const rankDiff = getRank(a) - getRank(b);
    if (rankDiff !== 0) return rankDiff;

    const aRank = getRank(a);
    if (aRank <= 2) {
      const aOverdue = isFeeOverdue(a, todayYmd) ? 0 : 1;
      const bOverdue = isFeeOverdue(b, todayYmd) ? 0 : 1;
      if (aOverdue !== bOverdue) return aOverdue - bOverdue;

      const aDue = (a.dueDate || '9999-12-31').slice(0, 10);
      const bDue = (b.dueDate || '9999-12-31').slice(0, 10);
      if (aDue !== bDue) return aDue.localeCompare(bDue);

      const headDiff =
        FEE_HEAD_ORDER.indexOf(normalizeCollectFeeType(a.feeType)) -
        FEE_HEAD_ORDER.indexOf(normalizeCollectFeeType(b.feeType));
      if (headDiff !== 0) return headDiff;

      const tsDiff = getFeeRecordTimestamp(b) - getFeeRecordTimestamp(a);
      if (tsDiff !== 0) return tsDiff;
      return a.id.localeCompare(b.id);
    }

    const cycleDiff = getCycleSortKey(b) - getCycleSortKey(a);
    if (cycleDiff !== 0) return cycleDiff;
    const tsDiff = getFeeRecordTimestamp(b) - getFeeRecordTimestamp(a);
    if (tsDiff !== 0) return tsDiff;
    const headDiff =
      FEE_HEAD_ORDER.indexOf(normalizeCollectFeeType(a.feeType)) -
      FEE_HEAD_ORDER.indexOf(normalizeCollectFeeType(b.feeType));
    if (headDiff !== 0) return headDiff;
    return a.id.localeCompare(b.id);
  })[0];
}

function summarizeFeeHeads(
  records: FeeRecord[],
  todayYmd: string
): FeeHeadSummary[] {
  const byHead = new Map<CollectPaymentType, FeeRecord[]>();
  for (const r of records) {
    const key = normalizeCollectFeeType(r.feeType);
    const list = byHead.get(key);
    if (list) list.push(r);
    else byHead.set(key, [r]);
  }

  const summaries: FeeHeadSummary[] = [];
  for (const key of FEE_HEAD_ORDER) {
    const list = byHead.get(key);
    if (!list || list.length === 0) continue;
    const totalFee = list.reduce((s, r) => s + sanitizeMoney(r.totalFee), 0);
    const paid = list.reduce((s, r) => s + resolveReceivedAmount(r), 0);
    const balance = list.reduce((s, r) => s + sanitizeMoney(r.balance), 0);
    const isOverdue = list.some((r) => isFeeOverdue(r, todayYmd));
    const status: FeeHeadSummary['status'] = isOverdue
      ? 'overdue'
      : balance > 0
        ? paid > 0
          ? 'partial'
          : 'pending'
        : 'paid';
    summaries.push({
      key,
      label: FEE_HEAD_LABELS[key],
      records: list,
      totalFee,
      paid,
      balance,
      isOverdue,
      status,
      primaryRecord: pickPrimaryFeeRecord(list, todayYmd),
    });
  }
  return summaries;
}

/**
 * Pure UI aggregation helper: groups active non-advance fee records by studentId
 * so Fee Collection displays strictly ONE row per student without mutating DB records.
 * Gracefully handles orphan records whose student user row no longer exists.
 */
export function groupFeeRecordsByStudent(params: {
  allFees: FeeRecord[];
  studentById: Map<string, User>;
  todayYmd?: string;
}): FeeTableRow[] {
  const { allFees, studentById, todayYmd = todayLocalYmd() } = params;
  const activeAll = allFees.filter((f) => !f.isDeleted);

  const allActiveByStudent = new Map<string, FeeRecord[]>();
  const billableByStudent = new Map<string, FeeRecord[]>();

  for (const f of activeAll) {
    const key =
      (f.studentId || '').trim() ||
      `__orphan__${(f.studentName || 'unknown').trim().toLowerCase()}__${(f.classId || '').trim()}`;

    const allList = allActiveByStudent.get(key);
    if (allList) allList.push(f);
    else allActiveByStudent.set(key, [f]);

    if (!isAdvanceFeeRecord(f)) {
      const bList = billableByStudent.get(key);
      if (bList) bList.push(f);
      else billableByStudent.set(key, [f]);
    }
  }

  const rows: FeeTableRow[] = [];
  for (const [studentKey, groupRecords] of billableByStudent.entries()) {
    const primaryRecord = pickPrimaryFeeRecord(groupRecords, todayYmd);
    const totalFee = groupRecords.reduce((s, r) => s + sanitizeMoney(r.totalFee), 0);
    const paid = groupRecords.reduce((s, r) => s + resolveReceivedAmount(r), 0);
    const balance = groupRecords.reduce((s, r) => s + sanitizeMoney(r.balance), 0);
    const isOverdue = groupRecords.some((r) => isFeeOverdue(r, todayYmd));
    const status: FeeRecord['status'] = isOverdue
      ? 'overdue'
      : balance > 0
        ? paid > 0
          ? 'partial'
          : 'pending'
        : 'paid';

    const headSummaries = summarizeFeeHeads(groupRecords, todayYmd);
    const studentAllFees = allActiveByStudent.get(studentKey) || groupRecords;
    const advanceBalance = calculateStudentAdvanceWallet(studentAllFees).advanceBalance;
    const stu = studentById.get(primaryRecord.studentId);

    // Build chronological unique cycle list
    const cycleMap = new Map<string, { label: string; sortKey: number }>();
    for (const r of groupRecords) {
      const m = (r.month || '').trim();
      const y = String(r.year || '').trim();
      const label = `${m} ${y}`.trim() || 'Cycle';
      const cKey = label.toLowerCase();
      if (!cycleMap.has(cKey)) {
        cycleMap.set(cKey, { label, sortKey: getCycleSortKey(r) });
      }
    }
    const sortedCycles = [...cycleMap.values()].sort((a, b) => b.sortKey - a.sortKey);
    const cycleCount = sortedCycles.length;
    const periodDisplay =
      cycleCount <= 1
        ? sortedCycles[0]?.label || `${primaryRecord.month} ${primaryRecord.year}`.trim()
        : `${sortedCycles[0].label} (+${cycleCount - 1} more)`;

    const latestCreatedAt = groupRecords.reduce<string>((latest, r) => {
      const rVal = r.createdAt || r.dueDate || '';
      if (!latest) return rVal;
      return Date.parse(rVal) > Date.parse(latest) ? rVal : latest;
    }, '');

    const allMonths = Array.from(
      new Set(groupRecords.map((r) => (r.month || '').trim()).filter(Boolean))
    ).join(' ');
    const allYears = Array.from(
      new Set(groupRecords.map((r) => String(r.year || '').trim()).filter(Boolean))
    ).join(' ');
    const allFeeTypes = Array.from(
      new Set(groupRecords.map((r) => r.feeType).filter(Boolean))
    ).join(' ');
    const allFeeTypeLabels = headSummaries.map((h) => h.label).join(', ');
    const allVoucherNos = Array.from(
      new Set(groupRecords.map((r) => (r.voucherNo || '').trim()).filter(Boolean))
    ).join(' ');

    rows.push({
      ...primaryRecord,
      id: `grp-${studentKey}`,
      studentName: stu?.name || primaryRecord.studentName,
      totalFee,
      paid,
      balance,
      status,
      createdAt: latestCreatedAt || primaryRecord.createdAt,
      isOverdue,
      isGrouped: true,
      recordCount: groupRecords.length,
      records: groupRecords,
      primaryRecord,
      headSummaries,
      advanceBalance,
      isUnlinkedStudent: !stu,
      cycleCount,
      periodDisplay,
      allMonths,
      allYears,
      allFeeTypes,
      allFeeTypeLabels,
      allVoucherNos,
      regNo: stu?.regNo,
      schoolId: stu?.schoolId,
      fatherName: stu?.fatherName,
      fatherCnic: stu?.fatherCnic,
      phone: stu?.phone || stu?.whatsappPhone,
    });
  }

  return rows.sort((a, b) => {
    const aTs = Math.max(Date.parse(a.createdAt || '') || 0, Date.parse(a.dueDate || '') || 0);
    const bTs = Math.max(Date.parse(b.createdAt || '') || 0, Date.parse(b.dueDate || '') || 0);
    if (bTs !== aTs) return bTs - aTs;
    return a.studentName.localeCompare(b.studentName);
  });
}

interface ReceiptSuccessInfo {
  fee: FeeRecord;
  student?: User;
  amountCollected: number;
  receiptNo: string;
  method: string;
  advanceCreated: number;
}

interface FamilyDraftRow {
  fee: FeeRecord;
  payAmount: number;
  lateFine: number;
}

export function AccountantFees() {
  const { user, activeTenant } = useAuth();
  const normalizedRole = (user?.role || '').toLowerCase();
  const isVicePrincipal = normalizedRole === 'vice_principal';
  const isAdmin = normalizedRole === 'admin';
  const roleBasePath = isVicePrincipal
    ? 'vice_principal'
    : isAdmin
      ? 'admin'
      : 'accountant';
  const erpFeesPath = isAdmin
    ? '/admin/accounting-erp?tab=student_fees'
    : '/accountant/erp?tab=student_fees';
  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    [activeTenant]
  );
  const effectiveCycle = useMemo(
    () => getEffectiveBillingCycle(activeTenant),
    [activeTenant]
  );
  const suggestedCycle = useMemo(
    () => getSuggestedChallanCycle(activeTenant),
    [activeTenant]
  );
  const upcomingCycles = useMemo(
    () => getUpcomingChallanCycles(activeTenant, 3),
    [activeTenant]
  );
  const defaultAdvanceCycle = useMemo(
    () => getNextCalendarMonth(effectiveCycle.month, effectiveCycle.year),
    [effectiveCycle.month, effectiveCycle.year]
  );
  const resolveAdvanceTargetFromChallan = useCallback(
    (challanMonth?: string, challanYear?: string | number): { month: string; year: string } => {
      const next = getNextCalendarMonth(
        challanMonth || effectiveCycle.month,
        challanYear || effectiveCycle.year
      );
      const nextMonthNum = resolveMonthNumber(next.month) ?? 1;
      const nextYearNum = Number.parseInt(next.year, 10) || launchConfig.startYear;
      const nextKey = nextYearNum * 100 + nextMonthNum;
      const launchKey = launchConfig.startYear * 100 + launchConfig.startMonth;
      if (nextKey < launchKey) {
        return { month: effectiveCycle.month, year: effectiveCycle.year };
      }
      return next;
    },
    [effectiveCycle.month, effectiveCycle.year, launchConfig.startMonth, launchConfig.startYear]
  );
  const lastLaunchKeyRef = useRef<string>(
    `${launchConfig.startYear}-${launchConfig.startMonth}`
  );
  const [allFeesRaw, setAllFeesRaw] = useState<FeeRecord[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showTrash, setShowTrash] = useState(false);

  // Payment Modal State
  const [selectedFee, setSelectedFee] = useState<FeeRecord | null>(null);
  const [collectMode, setCollectMode] = useState<'current' | 'advance' | 'previous_dues'>('current');
  const [collectPaymentType, setCollectPaymentType] = useState<'monthly' | 'annual' | 'admission' | 'other'>('monthly');
  const [isNewTypedCharge, setIsNewTypedCharge] = useState(false);
  const [collectCustomBaseFee, setCollectCustomBaseFee] = useState<number | ''>('');
  const [collectNote, setCollectNote] = useState('');
  const [advanceTargetMonth, setAdvanceTargetMonth] = useState<string>(() => defaultAdvanceCycle.month);
  const [advanceTargetYear, setAdvanceTargetYear] = useState<string>(() => defaultAdvanceCycle.year);
  const [advanceAmount, setAdvanceAmount] = useState<number | ''>('');
  const [advanceNote, setAdvanceNote] = useState<string>('');
  const [selectedPrevFeeIds, setSelectedPrevFeeIds] = useState<string[]>([]);
  const [prevDuesAmount, setPrevDuesAmount] = useState<number | ''>('');
  const [collectTypeNotice, setCollectTypeNotice] = useState<{
    tone: 'info' | 'warning';
    text: string;
  } | null>(null);
  const canWaiveFee = hasUserPermission(user, 'fees.waive');
  const originFeeRef = useRef<FeeRecord | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<number | ''>('');
  const [paymentDate, setPaymentDate] = useState<string>(() => todayLocalYmd());
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank'>('cash');
  const [selectedDiscountPolicy, setSelectedDiscountPolicy] = useState<string>('None');
  const [lateFineInput, setLateFineInput] = useState<number>(0);
  const [isFineSuggested, setIsFineSuggested] = useState(false);
  const [isFineWaived, setIsFineWaived] = useState(false);
  const [studentAdvanceBalance, setStudentAdvanceBalance] = useState<number>(0);
  const [useAdvanceCredit, setUseAdvanceCredit] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const exitSettlementLockRef = useRef(false);
  const [isSharingPdf, setIsSharingPdf] = useState(false);

  // Post-Payment Receipt Success Modal
  const [receiptSuccess, setReceiptSuccess] = useState<ReceiptSuccessInfo | null>(null);

  // Bulk Class / All-Classes Challan Modal
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkClassId, setBulkClassId] = useState('__ALL__');
  const [bulkMonth, setBulkMonth] = useState<string>(() => suggestedCycle.month);
  const [bulkYear, setBulkYear] = useState<string>(() => suggestedCycle.year);
  const [bulkCustomDueDate, setBulkCustomDueDate] = useState<string>('');
  const [bulkDefaultFee, setBulkDefaultFee] = useState('2500');
  const [bulkIncludeAnnual, setBulkIncludeAnnual] = useState(false);
  const [bulkIncludeOther, setBulkIncludeOther] = useState(false);

  // Family Fee Collection Modal + Per-Sibling Interactive Editor
  const [isFamilyOpen, setIsFamilyOpen] = useState(false);
  const [familyPaymentMethod, setFamilyPaymentMethod] = useState<'cash' | 'bank'>('cash');
  const [familySearch, setFamilySearch] = useState('');
  const [familyPendingOnly, setFamilyPendingOnly] = useState(false);
  const [activeFamilyBundle, setActiveFamilyBundle] = useState<{
    guardianName: string;
    members: User[];
    rows: FamilyDraftRow[];
  } | null>(null);

  // Soft-Delete Confirmation Modal State
  const [trashTargetFee, setTrashTargetFee] = useState<FeeRecord | null>(null);
  const [trashGroupTarget, setTrashGroupTarget] = useState<FeeTableRow | null>(null);
  const [confirmPaidDelete, setConfirmPaidDelete] = useState(false);
  const [isDeletingFee, setIsDeletingFee] = useState(false);

  // Student Exit Settlement Modal
  const [isExitOpen, setIsExitOpen] = useState(false);
  const [exitStudentId, setExitStudentId] = useState('');
  const [exitStudentSearch, setExitStudentSearch] = useState('');
  const [exitSlcFee, setExitSlcFee] = useState('500');
  const [exitPayMode, setExitPayMode] = useState<'cash' | 'bank'>('cash');

  // Voucher Modal State
  const [voucherFee, setVoucherFee] = useState<FeeRecord | null>(null);
  const [voucherStudent, setVoucherStudent] = useState<User | null>(null);
  const [isVoucherOpen, setIsVoucherOpen] = useState(false);

  // Sibling Concession & Arrears State
  const [concessionAvailable, setConcessionAvailable] = useState<{ amount: number; reason: string } | null>(null);
  const [arrearsSummary, setArrearsSummary] = useState<{
    arrearsAmount: number;
    unpaidMonths: string[];
    billedMonths?: string[];
    billedPendingBalance?: number;
    unbilledArrearsAmount?: number;
    unbilledMonths?: string[];
    unbilledMonthsCount?: number;
    isEstimatedUnbilled?: boolean;
  }>({
    arrearsAmount: 0,
    unpaidMonths: [],
    billedMonths: [],
    billedPendingBalance: 0,
    unbilledArrearsAmount: 0,
    unbilledMonths: [],
    unbilledMonthsCount: 0,
    isEstimatedUnbilled: false,
  });
  const [agentAuditNote, setAgentAuditNote] = useState<string | null>(null);

  // Mobile card list search / filter / sort / pagination state
  const [searchParams, setSearchParams] = useSearchParams();
  const [mobileSearch, setMobileSearch] = useState('');
  const [mobileStatusFilter, setMobileStatusFilter] = useState<string>('all');
  const [mobileClassFilter, setMobileClassFilter] = useState<string>('all');
  const [mobileSortBy, setMobileSortBy] = useState<'date_desc' | 'student_asc' | 'balance_desc' | 'total_desc'>('date_desc');
  const [mobilePage, setMobilePage] = useState(1);
  const handledDeepLinkRef = useRef<string | null>(null);
  const paymentInputRef = useRef<HTMLInputElement | null>(null);

  const fees = useMemo(
    () => allFeesRaw.filter((f) => !f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)),
    [allFeesRaw, launchConfig]
  );
  const deletedFees = useMemo(
    () => allFeesRaw.filter((f) => f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)),
    [allFeesRaw, launchConfig]
  );

  useEffect(() => {
    const launchKey = `${launchConfig.startYear}-${launchConfig.startMonth}`;
    if (lastLaunchKeyRef.current === launchKey) return;
    lastLaunchKeyRef.current = launchKey;
    setBulkMonth(suggestedCycle.month);
    setBulkYear(suggestedCycle.year);
    setAdvanceTargetMonth(defaultAdvanceCycle.month);
    setAdvanceTargetYear(defaultAdvanceCycle.year);
  }, [
    launchConfig.startYear,
    launchConfig.startMonth,
    suggestedCycle.month,
    suggestedCycle.year,
    defaultAdvanceCycle.month,
    defaultAdvanceCycle.year,
  ]);

  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const years = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2].map(String);
    if (!years.includes(effectiveCycle.year)) years.push(effectiveCycle.year);
    if (!years.includes(suggestedCycle.year)) years.push(suggestedCycle.year);
    for (const c of upcomingCycles) {
      if (!years.includes(c.year)) years.push(c.year);
    }
    if (!years.includes(bulkYear)) years.push(bulkYear);
    return years.sort();
  }, [bulkYear, effectiveCycle.year, suggestedCycle.year, upcomingCycles]);

  const bulkAnnualActiveForCycle = useMemo(
    () => isAnnualChargeActiveForCycle(launchConfig, bulkMonth, bulkYear),
    [launchConfig, bulkMonth, bulkYear]
  );
  const bulkOtherActiveForCycle = useMemo(
    () => isOtherChargeActiveForCycle(launchConfig, bulkMonth, bulkYear),
    [launchConfig, bulkMonth, bulkYear]
  );
  const effectiveBulkIncludeAnnual = bulkAnnualActiveForCycle && bulkIncludeAnnual;
  const effectiveBulkIncludeOther = bulkOtherActiveForCycle && bulkIncludeOther;

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const [f, u, c] = await Promise.all([getAllFeeRecordsWithDeleted(), getAllUsers(), getAllClasses()]);
      setAllFeesRaw(f);
      setStudents(u.filter((usr) => usr.role === 'student'));
      setClasses(c);
    } catch {
      toast.error('Failed to sync fee records.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleFeeDelta = useCallback(
    (delta: ResourceDeltaPayload<FeeRecord>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setAllFeesRaw((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  const handleUserDelta = useCallback(
    (delta: ResourceDeltaPayload<User>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      if (delta.mutationType === 'DELETE') {
        setStudents((prev) => applyDeltaToList(prev, delta));
        return;
      }
      const incoming = delta.item;
      if (!incoming) return;
      if (incoming.role !== 'student') {
        setStudents((prev) =>
          applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' })
        );
        return;
      }
      setStudents((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  const handleClassDelta = useCallback(
    (delta: ResourceDeltaPayload<Class>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      setClasses((prev) => applyDeltaToList(prev, delta));
    },
    [targetTenantId]
  );

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  const handleCollectionSyncRefresh = useCallback(
    (payload?: { tenantId?: string }) => {
      if (payload?.tenantId && !assertTenantIsolation(payload.tenantId, targetTenantId)) return;
      void fetchData(true);
    },
    [fetchData, targetTenantId]
  );

  useResourceDelta<FeeRecord>('feeRecords', handleFeeDelta);
  useResourceDelta<User>('users', handleUserDelta);
  useResourceDelta<Class>('classes', handleClassDelta);
  useCollectionSync('feeRecords', handleCollectionSyncRefresh);
  useCollectionSync('users', handleCollectionSyncRefresh);
  useCollectionSync('classes', handleCollectionSyncRefresh);

  useEffect(() => {
    const handleTenantReset = () => {
      void fetchData(true);
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => {
      window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
    };
  }, [fetchData]);

  const studentById = useMemo(
    () => new Map(students.map((s) => [s.id, s])),
    [students]
  );

  const postFeeGlSafely = useCallback(
    async (
      params: Parameters<typeof recordFeeCollectionToErp>[0],
      label: string
    ): Promise<boolean> => {
      try {
        const posted = await recordFeeCollectionToErp(params);
        if (!posted) {
          toast.warning(
            `Receipt saved, but GL posting was skipped or could not complete for ${label}. Review ERP Reconciliation.`
          );
        }
        return posted;
      } catch (err) {
        toast.warning(
          `Receipt saved, but GL posting failed for ${label}: ${
            err instanceof Error ? err.message : 'Unknown error'
          }`
        );
        return false;
      }
    },
    []
  );

  const families = useMemo(
    () => groupStudentsByFamily(students.filter(isActiveEnrolledStudent)),
    [students]
  );

  const familyRows = useMemo(() => {
    return families
      .map((fam) => {
        const pendingSum = fees
          .filter((f) => fam.members.some((m) => m.id === f.studentId) && f.balance > 0)
          .reduce((s, f) => s + f.balance, 0);
        return { fam, pendingSum };
      })
      .filter(({ fam, pendingSum }) => {
        if (familyPendingOnly && pendingSum <= 0) return false;
        if (!familySearch.trim()) return true;
        return matchesSmartSearch(
          [
            { value: fam.guardianName, weight: 1.3 },
            { value: fam.phone, weight: 1.25, isPhone: true },
            { value: fam.fatherCnic, weight: 1.2, isId: true },
            ...fam.members.flatMap((m) => [
              { value: m.name, weight: 1.25 },
              { value: m.regNo, weight: 1.4, isId: true },
              { value: m.schoolId, weight: 1.35, isId: true },
              { value: m.fatherName, weight: 1.1 },
              { value: m.fatherCnic, weight: 1.15, isId: true },
              { value: m.phone, weight: 1.2, isPhone: true },
              { value: m.whatsappPhone, weight: 1.2, isPhone: true },
            ]),
          ],
          familySearch
        );
      });
  }, [families, fees, familyPendingOnly, familySearch]);

  const activeEnrolledStudents = useMemo(
    () => students.filter(isActiveEnrolledStudent),
    [students]
  );

  const filteredExitStudents = useMemo(
    () =>
      smartSearchFilter(activeEnrolledStudents, exitStudentSearch, (s) =>
        buildUserSearchFields(s)
      ),
    [activeEnrolledStudents, exitStudentSearch]
  );

  const missingCurrentMonthCount = useMemo(() => {
    const activeStus = students.filter(isActiveEnrolledStudent);
    const bulkMonthLower = bulkMonth.toLowerCase();
    const bulkYearStr = String(bulkYear);
    return activeStus.filter(
      (stu) =>
        !fees.some(
          (f) =>
            !f.isDeleted &&
            !isAdvanceFeeRecord(f) &&
            f.studentId === stu.id &&
            (!f.feeType || f.feeType === 'monthly') &&
            (f.month || '').trim().toLowerCase() === bulkMonthLower &&
            String(f.year || '').trim() === bulkYearStr
        )
    ).length;
  }, [students, fees, bulkMonth, bulkYear]);

  const bulkScopeStats = useMemo(() => {
    const scopedStudents = students.filter(
      (s) =>
        isActiveEnrolledStudent(s) && (bulkClassId === '__ALL__' || s.classId === bulkClassId)
    );
    const bulkMonthLower = bulkMonth.trim().toLowerCase();
    const bulkYearStr = String(bulkYear).trim();
    const monthIdx = Math.max(
      0,
      MONTH_OPTIONS.findIndex((m) => m.toLowerCase() === bulkMonthLower)
    );
    const billingRefDate = new Date(parseInt(bulkYearStr, 10) || new Date().getFullYear(), monthIdx, 1);
    const fallbackFeeNum = sanitizeMoney(bulkDefaultFee) || 2500;

    let needGenerationCount = 0;
    let annualToBillCount = 0;
    let annualSkippedCount = 0;
    let otherToBillCount = 0;
    let otherSkippedCount = 0;
    let estimatedTotal = 0;
    let estimatedAdvanceCredit = 0;

    for (const stu of scopedStudents) {
      const stuFees = fees.filter((f) => f.studentId === stu.id && !f.isDeleted);
      const hasMonthly = stuFees.some(
        (f) =>
          !isAdvanceFeeRecord(f) &&
          (!f.feeType || f.feeType === 'monthly') &&
          (f.month || '').trim().toLowerCase() === bulkMonthLower &&
          String(f.year || '').trim() === bulkYearStr
      );
      if (!hasMonthly) needGenerationCount += 1;

      const cls = classes.find((c) => c.id === stu.classId);
      const breakdown = computeChallanChargeBreakdown({
        student: stu,
        cls,
        studentFees: stuFees,
        referenceDate: billingRefDate,
        includeAnnualCharges: effectiveBulkIncludeAnnual,
        includeOtherCharges: effectiveBulkIncludeOther,
        defaultLateFine: cls?.defaultLateFine ?? 300,
        fallbackMonthlyFee: fallbackFeeNum,
      });

      if (effectiveBulkIncludeAnnual) {
        if (breakdown.annualSkippedReason) annualSkippedCount += 1;
        else if (breakdown.annualCharges > 0) annualToBillCount += 1;
      }
      if (effectiveBulkIncludeOther) {
        if (breakdown.otherSkippedReason) otherSkippedCount += 1;
        else if (breakdown.otherCharges > 0) otherToBillCount += 1;
      }

      if (!hasMonthly) {
        const stuAdv = getApplicableAdvanceWallet(stuFees, bulkMonth, bulkYear).advanceBalance;
        const advUsable = Math.min(stuAdv, breakdown.netTuitionFee);
        estimatedAdvanceCredit += advUsable;
        estimatedTotal += Math.max(0, breakdown.netTuitionFee - advUsable);
      }
      estimatedTotal += breakdown.annualCharges + breakdown.otherCharges;
    }

    const readyToPrintCount = fees.filter(
      (f) =>
        !f.isDeleted &&
        !isAdvanceFeeRecord(f) &&
        (bulkClassId === '__ALL__' || f.classId === bulkClassId) &&
        (f.month || '').trim().toLowerCase() === bulkMonthLower &&
        String(f.year || '').trim() === bulkYearStr &&
        f.balance > 0
    ).length;

    return {
      scopedStudentsCount: scopedStudents.length,
      needGenerationCount,
      annualToBillCount,
      annualSkippedCount,
      otherToBillCount,
      otherSkippedCount,
      estimatedTotal,
      estimatedAdvanceCredit,
      readyToPrintCount,
    };
  }, [students, fees, classes, bulkClassId, bulkMonth, bulkYear, bulkDefaultFee, effectiveBulkIncludeAnnual, effectiveBulkIncludeOther]);

  // Live recalculated fee breakdown inside Collect Modal (prevents lateFine double-counting!)
  const liveCollectBreakdown = useMemo(() => {
    if (!selectedFee) return null;
    if (isNewTypedCharge) {
      const customBase = Math.max(0, Number(collectCustomBaseFee) || 0);
      return recalculateFeeWithDiscountAndFine({
        baseFee: customBase,
        discountType: 'None',
        paid: 0,
        lateFine: Math.max(0, Number(lateFineInput) || 0),
      });
    }
    // For existing invoices, ALWAYS treat the invoice's own stored baseFee/totalFee as authoritative
    // — never overwrite a legacy invoice (e.g. Rs 10,000) with today's student monthlyFee (e.g. Rs 2,500).
    const hasStoredBase =
      selectedFee.baseFee !== undefined &&
      selectedFee.baseFee !== null &&
      Number.isFinite(Number(selectedFee.baseFee)) &&
      Number(selectedFee.baseFee) > 0;
    const rawBase = hasStoredBase
      ? sanitizeMoney(selectedFee.baseFee)
      : Math.max(
          0,
          sanitizeMoney(selectedFee.totalFee) +
            sanitizeMoney(selectedFee.concessionAmount) -
            sanitizeMoney(selectedFee.lateFine)
        );
    const stuForPolicy = students.find((s) => s.id === selectedFee.studentId);
    const baselinePolicy = selectedFee.concessionType || stuForPolicy?.discountType || 'None';
    const isDiscountOverridden = selectedDiscountPolicy !== baselinePolicy;
    const effectiveDiscountType =
      selectedFee.feeType === 'monthly' &&
      (hasStoredBase || Boolean(selectedFee.concessionType) || isDiscountOverridden)
        ? selectedDiscountPolicy
        : 'None';

    return recalculateFeeWithDiscountAndFine({
      baseFee: rawBase,
      discountType: effectiveDiscountType,
      paid: resolveReceivedAmount(selectedFee),
      lateFine: lateFineInput,
    });
  }, [selectedFee, isNewTypedCharge, collectCustomBaseFee, students, selectedDiscountPolicy, lateFineInput]);

  const advanceApplied = useMemo(() => {
    if (!liveCollectBreakdown || !useAdvanceCredit) return 0;
    return Math.min(studentAdvanceBalance, liveCollectBreakdown.balance);
  }, [liveCollectBreakdown, useAdvanceCredit, studentAdvanceBalance]);

  const netDueAfterCredit = useMemo(() => {
    if (!liveCollectBreakdown) return 0;
    return Math.max(0, liveCollectBreakdown.balance - advanceApplied);
  }, [liveCollectBreakdown, advanceApplied]);

  // Keep open Collect modal synchronized if background/realtime updates modify the selected invoice
  useEffect(() => {
    if (!selectedFee || isSubmitting) return;
    const latest = fees.find((f) => f.id === selectedFee.id);
    if (!latest || latest.isDeleted) {
      setSelectedFee(null);
      return;
    }
    const changed =
      latest.baseFee !== selectedFee.baseFee ||
      latest.totalFee !== selectedFee.totalFee ||
      latest.balance !== selectedFee.balance ||
      latest.concessionAmount !== selectedFee.concessionAmount ||
      latest.concessionType !== selectedFee.concessionType ||
      latest.lateFine !== selectedFee.lateFine ||
      latest.status !== selectedFee.status ||
      latest.studentName !== selectedFee.studentName ||
      latest.classId !== selectedFee.classId ||
      latest.className !== selectedFee.className ||
      (latest.payments?.length ?? 0) !== (selectedFee.payments?.length ?? 0);
    if (changed) {
      if (
        latest.feeType === 'monthly' &&
        (latest.concessionType || 'None') !== (selectedFee.concessionType || 'None')
      ) {
        setSelectedDiscountPolicy(latest.concessionType || 'None');
      }
      setSelectedFee(latest);
    }
  }, [fees, selectedFee, isSubmitting]);

  // Auto-sync Payment Amount whenever netDueAfterCredit changes (Discount / Late Fine / Advance Credit)
  useEffect(() => {
    if (selectedFee && liveCollectBreakdown) {
      setPaymentAmount(netDueAfterCredit);
    }
  }, [selectedFee?.id, netDueAfterCredit, selectedFee, liveCollectBreakdown]);

  // Auto-focus Payment Amount input when Collect Payment modal opens
  useEffect(() => {
    if (!selectedFee) return;
    const timer = setTimeout(() => {
      paymentInputRef.current?.focus();
      paymentInputRef.current?.select();
    }, 60);
    return () => clearTimeout(timer);
  }, [selectedFee?.id]);

  const checkStudentPolicyAndArrears = useCallback(
    (
      studentId: string,
      feeConcessionType?: string,
      billingMonth?: string,
      billingYear?: string
    ): number => {
      const currentStudent = students.find((s) => s.id === studentId);
      if (!currentStudent) {
        setSelectedDiscountPolicy(feeConcessionType || 'None');
        setConcessionAvailable(null);
        setArrearsSummary({ arrearsAmount: 0, unpaidMonths: [] });
        setStudentAdvanceBalance(0);
        return 0;
      }

      const policy = feeConcessionType || currentStudent.discountType || 'None';
      setSelectedDiscountPolicy(policy);

      const stuFees = fees.filter((f) => f.studentId === studentId);
      const baseFee = currentStudent.monthlyFee ?? 2500;
      const discounted = calculateDiscountedFee(baseFee, policy);
      let refDate = new Date();
      if (billingMonth && billingYear) {
        const mIdx = MONTH_OPTIONS.findIndex(
          (m) => m.toLowerCase() === billingMonth.trim().toLowerCase()
        );
        const yNum = parseInt(String(billingYear), 10);
        if (mIdx >= 0 && Number.isFinite(yNum)) {
          refDate = new Date(yNum, mIdx, 1);
        }
      }
      setArrearsSummary(
        calculateMultiMonthArrears(
          currentStudent.admissionDate || currentStudent.createdAt,
          discounted,
          stuFees,
          refDate
        )
      );
      const adv = getApplicableAdvanceWallet(stuFees, billingMonth, billingYear);
      setStudentAdvanceBalance(adv.advanceBalance);

      const siblings = students.filter(
        (s) =>
          s.id !== studentId &&
          ((s.phone && formatPkPhone(s.phone) === formatPkPhone(currentStudent.phone)) ||
            (s.fatherCnic && s.fatherCnic === currentStudent.fatherCnic))
      );
      if (siblings.length > 0 || policy !== 'None') {
        setConcessionAvailable({
          amount: Math.max(0, baseFee - discounted),
          reason:
            policy !== 'None'
              ? `Policy Applied: ${policy}`
              : 'Sibling family detected (eligible for 20%–40% policy)',
        });
      } else {
        setConcessionAvailable(null);
      }
      return adv.advanceBalance;
    },
    [students, fees]
  );

  const openPaymentModal = (fee: FeeRecord) => {
    const normalizedType = normalizeCollectFeeType(fee.feeType);
    const nextPeriod = getNextCalendarMonth(fee.month, fee.year);
    const feeStu = students.find((s) => s.id === fee.studentId);
    const stuFeesForModal = fees.filter((f) => f.studentId === fee.studentId && !f.isDeleted);
    const prevRows = getStudentPreviousDuesInvoices(stuFeesForModal, fee.id);
    const defaultMonthlyAmt = Math.max(
      0,
      roundMoney(
        calculateDiscountedFee(
          feeStu?.monthlyFee ?? fee.baseFee ?? fee.totalFee ?? 0,
          fee.concessionType || feeStu?.discountType || 'None'
        )
      )
    );

    originFeeRef.current = fee;
    setSelectedFee(fee);
    setCollectMode('current');
    setCollectPaymentType(normalizedType);
    setIsNewTypedCharge(false);
    setCollectCustomBaseFee('');
    setCollectNote('');
    setAdvanceTargetMonth(nextPeriod.month);
    setAdvanceTargetYear(nextPeriod.year);
    setAdvanceAmount(defaultMonthlyAmt > 0 ? defaultMonthlyAmt : '');
    setAdvanceNote('');
    setSelectedPrevFeeIds(prevRows.map((r) => r.fee.id));
    setPrevDuesAmount(
      prevRows.length > 0
        ? roundMoney(prevRows.reduce((sum, r) => sum + r.balance, 0))
        : ''
    );
    setCollectTypeNotice(null);
    setPaymentMethod('cash');
    setPaymentDate(todayLocalYmd());
    setIsFineWaived(false);

    const targetCls = classes.find((c) => c.id === fee.classId);
    const effectivePolicy = fee.concessionType || feeStu?.discountType || 'None';
    const rawBaseForFine = fee.baseFee ?? feeStu?.monthlyFee ?? fee.totalFee ?? 0;
    const isZeroFreeStudent = calculateDiscountedFee(rawBaseForFine, effectivePolicy) <= 0;
    const fineCheck =
      normalizedType === 'monthly' && !isZeroFreeStudent
        ? computeLateFineSuggestion(
            fee.dueDate,
            targetCls?.dueDayOfMonth ?? 8,
            targetCls?.defaultLateFine ?? 300
          )
        : { isPastDue: false, suggestedFine: 0 };

    const existingFine = isZeroFreeStudent ? 0 : Number(fee.lateFine || 0);
    const initialFine = existingFine > 0 ? existingFine : fineCheck.suggestedFine;
    setLateFineInput(initialFine);
    setIsFineSuggested(existingFine === 0 && fineCheck.isPastDue && fineCheck.suggestedFine > 0);
    const advBal = checkStudentPolicyAndArrears(
      fee.studentId,
      fee.concessionType,
      fee.month,
      String(fee.year || '')
    );
    setUseAdvanceCredit(advBal > 0);
  };

  const collectHeadStatusMap = useMemo(() => {
    const empty = {
      count: 0,
      unpaidCount: 0,
      dueTotal: 0,
      isPaidAll: false,
      earliestUnpaid: null as FeeRecord | null,
    };
    const map: Record<CollectPaymentType, typeof empty> = {
      monthly: { ...empty },
      annual: { ...empty },
      admission: { ...empty },
      other: { ...empty },
    };
    if (!selectedFee) return map;
    const todayYmd = todayLocalYmd();
    const stuFees = fees.filter(
      (f) => !f.isDeleted && !isAdvanceFeeRecord(f) && f.studentId === selectedFee.studentId
    );
    for (const type of FEE_HEAD_ORDER) {
      const matching = stuFees.filter((f) => normalizeCollectFeeType(f.feeType) === type);
      const unpaid = matching.filter(
        (f) => Math.max(0, sanitizeMoney(f.totalFee) - resolveReceivedAmount(f)) > 0
      );
      const dueTotal = unpaid.reduce(
        (s, f) => s + Math.max(0, sanitizeMoney(f.totalFee) - resolveReceivedAmount(f)),
        0
      );
      map[type] = {
        count: matching.length,
        unpaidCount: unpaid.length,
        dueTotal,
        isPaidAll: matching.length > 0 && unpaid.length === 0,
        earliestUnpaid: unpaid.length > 0 ? pickPrimaryFeeRecord(unpaid, todayYmd) : null,
      };
    }
    return map;
  }, [selectedFee, fees]);

  const handleCollectPaymentTypeChange = (nextType: CollectPaymentType) => {
    const baseFeeRecord = originFeeRef.current || selectedFee;
    if (!baseFeeRecord) return;
    setCollectPaymentType(nextType);
    setIsFineWaived(false);

    const stuId = baseFeeRecord.studentId;
    const stuFees = fees.filter((f) => !f.isDeleted && !isAdvanceFeeRecord(f) && f.studentId === stuId);
    const stuObj = students.find((s) => s.id === stuId);
    const targetCls = classes.find((c) => c.id === baseFeeRecord.classId);
    const yearStr = String(baseFeeRecord.year || new Date().getFullYear());
    const todayYmd = todayLocalYmd();

    // 1. Prefer returning to the original record if its type matches
    const originType = normalizeCollectFeeType(baseFeeRecord.feeType);

    if (nextType === originType) {
      setSelectedFee(baseFeeRecord);
      setIsNewTypedCharge(false);
      setCollectCustomBaseFee('');
      setCollectNote('');
      setCollectTypeNotice(null);
      const originPolicy = baseFeeRecord.concessionType || stuObj?.discountType || 'None';
      const originIsFree =
        calculateDiscountedFee(baseFeeRecord.baseFee ?? stuObj?.monthlyFee ?? baseFeeRecord.totalFee ?? 0, originPolicy) <= 0;
      const fineCheck =
        nextType === 'monthly' && !originIsFree
          ? computeLateFineSuggestion(
              baseFeeRecord.dueDate,
              targetCls?.dueDayOfMonth ?? 8,
              targetCls?.defaultLateFine ?? 300
            )
          : { isPastDue: false, suggestedFine: 0 };
      const existingFine = originIsFree ? 0 : Number(baseFeeRecord.lateFine || 0);
      setLateFineInput(existingFine > 0 ? existingFine : fineCheck.suggestedFine);
      setIsFineSuggested(existingFine === 0 && fineCheck.isPastDue && fineCheck.suggestedFine > 0);
      const advBal = checkStudentPolicyAndArrears(
        baseFeeRecord.studentId,
        baseFeeRecord.concessionType,
        baseFeeRecord.month,
        String(baseFeeRecord.year || '')
      );
      setUseAdvanceCredit(advBal > 0);
      return;
    }

    // 2. Auto-switch to earliest existing unpaid/partial record of the chosen type (ZERO duplicates!)
    const unpaidMatches = stuFees.filter((f) => {
      const fBal = Math.max(0, (Number(f.totalFee) || 0) - resolveReceivedAmount(f));
      if (fBal <= 0) return false;
      return normalizeCollectFeeType(f.feeType) === nextType;
    });

    if (unpaidMatches.length > 0) {
      const existingUnpaid = pickPrimaryFeeRecord(unpaidMatches, todayYmd);
      const switchCls = classes.find((c) => c.id === existingUnpaid.classId);
      const switchPolicy = existingUnpaid.concessionType || stuObj?.discountType || 'None';
      const switchIsFree =
        calculateDiscountedFee(existingUnpaid.baseFee ?? stuObj?.monthlyFee ?? existingUnpaid.totalFee ?? 0, switchPolicy) <= 0;
      const fineCheck =
        nextType === 'monthly' && !switchIsFree
          ? computeLateFineSuggestion(
              existingUnpaid.dueDate,
              switchCls?.dueDayOfMonth ?? 8,
              switchCls?.defaultLateFine ?? 300
            )
          : { isPastDue: false, suggestedFine: 0 };
      const existingFine = switchIsFree ? 0 : Number(existingUnpaid.lateFine || 0);
      setSelectedFee(existingUnpaid);
      setIsNewTypedCharge(false);
      setCollectCustomBaseFee('');
      setCollectNote('');
      setLateFineInput(existingFine > 0 ? existingFine : fineCheck.suggestedFine);
      setIsFineSuggested(existingFine === 0 && fineCheck.isPastDue && fineCheck.suggestedFine > 0);
      const advBal = checkStudentPolicyAndArrears(
        existingUnpaid.studentId,
        existingUnpaid.concessionType,
        existingUnpaid.month,
        String(existingUnpaid.year || '')
      );
      setUseAdvanceCredit(advBal > 0);
      const multiSuffix =
        unpaidMatches.length > 1
          ? ` (${unpaidMatches.length} open — showing earliest first)`
          : '';
      setCollectTypeNotice({
        tone: 'info',
        text: `Switched to existing unpaid ${
          nextType === 'monthly'
            ? 'Tuition Fee'
            : nextType === 'annual'
              ? 'Annual Fee'
              : nextType === 'admission'
                ? 'Admission Fee'
                : 'Other Charges'
        } challan (${existingUnpaid.month} ${existingUnpaid.year})${multiSuffix} — no duplicate created.`,
      });
      return;
    }

    // 3. No unpaid record exists -> New separate entry mode with smart duplicate-billing warnings
    setSelectedFee(baseFeeRecord);
    setIsNewTypedCharge(true);
    setLateFineInput(0);
    setIsFineSuggested(false);
    setUseAdvanceCredit(false);

    if (nextType === 'annual') {
      const defaultAmt = Number(stuObj?.annualCharges ?? targetCls?.defaultAnnualCharges ?? 0) || '';
      setCollectCustomBaseFee(defaultAmt);
      setCollectNote(`Annual Fee ${yearStr}`);
      const alreadyBilled = hasAnnualChargeBilledForYear(stuFees, yearStr);
      setCollectTypeNotice(
        alreadyBilled
          ? {
              tone: 'warning',
              text: `Annual Fee is already billed/paid for ${yearStr}. Verify before creating another entry to avoid double-billing.`,
            }
          : {
              tone: 'info',
              text: `Creates a separate Annual Fee receipt posted to Revenue 4200 (Annual/Admission Income).`,
            }
      );
    } else if (nextType === 'admission') {
      setCollectCustomBaseFee('');
      setCollectNote('Admission Fee');
      const alreadyAdmission = stuFees.some((f) => f.feeType === 'admission');
      setCollectTypeNotice(
        alreadyAdmission
          ? {
              tone: 'warning',
              text: 'Admission Fee already exists for this student. Verify before recording another entry.',
            }
          : {
              tone: 'info',
              text: 'Creates a separate Admission Fee receipt posted to Revenue 4200.',
            }
      );
    } else if (nextType === 'other') {
      const defaultOther = Number(stuObj?.otherCharges ?? targetCls?.defaultOtherCharges ?? 0) || '';
      setCollectCustomBaseFee(defaultOther);
      setCollectNote('');
      setCollectTypeNotice({
        tone: 'info',
        text: 'Creates a separate Other Charges receipt (exam, uniform, books, transport, etc.) posted to Revenue 4400.',
      });
    } else {
      const defaultTuition = Number(stuObj?.monthlyFee ?? targetCls?.defaultMonthlyFee ?? 2500) || '';
      setCollectCustomBaseFee(defaultTuition);
      setCollectNote('');
      setCollectTypeNotice({
        tone: 'info',
        text: 'Creates a new Tuition Fee receipt for this cycle.',
      });
    }
  };

  const handleDiscountPolicyChange = (nextPolicy: string) => {
    if (!selectedFee) return;
    const currentStu = students.find((s) => s.id === selectedFee.studentId);
    const baselinePolicy = selectedFee.concessionType || currentStu?.discountType || 'None';
    if (nextPolicy !== baselinePolicy && !hasUserPermission(user, 'fees.waive')) {
      toast.error('Permission denied: Only authorized users with "fees.waive" can override concession policies.');
      return;
    }
    setSelectedDiscountPolicy(nextPolicy);
  };

  const handleToggleWaiveFine = () => {
    if (!selectedFee) return;
    if (!hasUserPermission(user, 'fees.waive')) {
      toast.error('Permission denied: Only authorized users with "fees.waive" can waive or alter late fines.');
      return;
    }
    if (!isFineWaived) {
      setLateFineInput(0);
      setIsFineWaived(true);
      toast.info('Late fee fine marked for waiver. It will be audited when payment is confirmed.');
    } else {
      const targetCls = classes.find((c) => c.id === selectedFee.classId);
      const fineAmt = targetCls?.defaultLateFine ?? 300;
      setLateFineInput(fineAmt);
      setIsFineWaived(false);
    }
  };

  const submitPayment = async (openPrintAfter: boolean = false) => {
    if (submitLockRef.current) return;
    if (!selectedFee || !liveCollectBreakdown) return;

    // A-08: Validate chosen payment date (must be YYYY-MM-DD and never in the future)
    const todayYmd = todayLocalYmd();
    const chosenPaymentDate = (paymentDate || todayYmd).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosenPaymentDate)) {
      toast.error('Please select a valid payment date.');
      return;
    }
    if (chosenPaymentDate > todayYmd) {
      toast.error('Payment date cannot be in the future.');
      return;
    }
    const paymentDateIso =
      chosenPaymentDate === todayYmd
        ? new Date().toISOString()
        : `${chosenPaymentDate}T12:00:00.000Z`;

    // Bug 15: Validate late fine cap
    const fineValidation = validateFeeAmount(lateFineInput, {
      allowZero: true,
      label: 'Late fine',
    });
    if (!fineValidation.valid) {
      toast.error(fineValidation.error || 'Invalid late fine amount.');
      return;
    }

    // Smart path: New separate Annual / Admission / Other / Tuition charge entry
    if (isNewTypedCharge) {
      const chargeValidation = validateFeeAmount(collectCustomBaseFee, {
        allowZero: false,
        label: 'Fee charge amount',
      });
      if (!chargeValidation.valid) {
        toast.error(chargeValidation.error || 'Please enter a valid positive fee charge amount.');
        return;
      }
      const payValidation = validateFeeAmount(paymentAmount, {
        allowZero: false,
        label: 'Payment amount',
      });
      if (!payValidation.valid) {
        toast.error(payValidation.error || 'Please enter a valid positive payment amount.');
        return;
      }
      const chargeAmt = chargeValidation.value;
      const payAmt = payValidation.value;
      const fineAmt = chargeAmt <= 0 ? 0 : fineValidation.value;
      const totalInvoice = roundMoney(chargeAmt + fineAmt);
      if (
        totalInvoice > 0 &&
        payAmt > 3 * totalInvoice &&
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function'
      ) {
        const confirmed = window.confirm(
          `Warning: Payment amount (Rs ${payAmt.toLocaleString()}) is more than 3× the charge due (Rs ${totalInvoice.toLocaleString()}). Continue?`
        );
        if (!confirmed) return;
      }
      const appliedPay = roundMoney(Math.min(payAmt, totalInvoice));
      // Bug 1: Preserve any surplus overpayment as Advance Wallet Credit (zero cash loss!)
      const advanceExcess = roundMoney(Math.max(0, payAmt - totalInvoice));
      const newBal = roundMoney(Math.max(0, totalInvoice - appliedPay));
      const voucherPrefix =
        collectPaymentType === 'annual'
          ? 'BLS-ANN'
          : collectPaymentType === 'admission'
            ? 'BLS-ADM'
            : collectPaymentType === 'other'
              ? 'BLS-OTH'
              : 'BLS-REC';
      const receiptNo = generateAtomicVoucherNo(voucherPrefix, allFeesRaw.length + 1);
      const paymentEntry: Payment = {
        id: `pay_${Date.now()}`,
        amount: appliedPay,
        date: paymentDateIso,
        method: paymentMethod,
        receiptNo,
        receivedBy: user?.name || 'Accountant',
      };
      const typeLabel =
        collectPaymentType === 'annual'
          ? 'Annual Fee'
          : collectPaymentType === 'admission'
            ? 'Admission Fee'
            : collectPaymentType === 'other'
              ? 'Other Charges'
              : 'Tuition Fee';

      if (submitLockRef.current) return;
      submitLockRef.current = true;
      try {
        setIsSubmitting(true);
        const createdFee = await createFeeRecord({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          classId: selectedFee.classId,
          className: selectedFee.className,
          feeType: collectPaymentType,
          baseFee: chargeAmt,
          totalFee: totalInvoice,
          concessionAmount: 0,
          lateFine: fineAmt,
          paid: appliedPay,
          balance: newBal,
          dueDate: chosenPaymentDate,
          status: newBal === 0 ? 'paid' : 'partial',
          month: selectedFee.month || new Date().toLocaleString('en-US', { month: 'long' }),
          year: String(selectedFee.year || new Date().getFullYear()),
          payments: [paymentEntry],
          voucherNo: receiptNo,
          paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
          recordedBy: user?.name || 'Accountant',
          description: collectNote.trim() || `${typeLabel} collected at counter`,
          createdAt: paymentDateIso,
        });

        let createdAdvFee: FeeRecord | null = null;
        let createdAdvReceipt = '';
        if (advanceExcess > 0) {
          createdAdvReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + 2);
          const advCycle = resolveAdvanceTargetFromChallan(createdFee.month, createdFee.year);
          createdAdvFee = await createFeeRecord({
            studentId: selectedFee.studentId,
            studentName: selectedFee.studentName,
            classId: selectedFee.classId,
            className: selectedFee.className,
            feeType: 'monthly',
            baseFee: advanceExcess,
            totalFee: advanceExcess,
            paid: advanceExcess,
            balance: 0,
            dueDate: chosenPaymentDate,
            status: 'paid',
            month: 'Advance Credit',
            year: advCycle.year,
            targetMonth: advCycle.month,
            targetYear: advCycle.year,
            payments: [
              {
                id: `pay_adv_${Date.now() + 1}`,
                amount: advanceExcess,
                date: paymentDateIso,
                method: paymentMethod,
                receiptNo: createdAdvReceipt,
                receivedBy: user?.name || 'Accountant',
              },
            ],
            voucherNo: createdAdvReceipt,
            paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
            recordedBy: user?.name || 'Accountant',
            description: `Advance Wallet Credit from overpayment on ${receiptNo} (${advCycle.month} ${advCycle.year})`,
            createdAt: paymentDateIso,
          });
        }

        await recordActivityLog({
          action: `Collected ${typeLabel} Rs. ${payAmt.toLocaleString()} (${paymentMethod.toUpperCase()}) from ${selectedFee.studentName} [${receiptNo}]${
            advanceExcess > 0 ? ` (+Rs. ${advanceExcess.toLocaleString()} Advance Credit [${createdAdvReceipt}])` : ''
          }${collectNote.trim() ? ` — ${collectNote.trim()}` : ''}`,
          user: user?.name || 'Accountant',
          role: user?.role || 'accountant',
          type: 'finance',
        });

        await postFeeGlSafely(
          {
            fee: createdFee,
            amount: appliedPay,
            method: paymentMethod,
            receiptNo,
            paymentId: paymentEntry.id,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${paymentEntry.id}-${createdFee.id}`,
          },
          `${receiptNo} (${typeLabel})`
        );

        if (advanceExcess > 0 && createdAdvFee) {
          const advPaymentId = createdAdvFee.payments?.[0]?.id;
          await postFeeGlSafely(
            {
              fee: createdAdvFee,
              amount: advanceExcess,
              method: paymentMethod,
              receiptNo: createdAdvReceipt,
              paymentId: advPaymentId,
              paymentDate: chosenPaymentDate,
              receivedBy: user?.name || 'Accountant',
              idempotencyKey: `op-fee-${advPaymentId || createdAdvReceipt}-${createdAdvFee.id}`,
            },
            `${createdAdvReceipt} (Advance Credit)`
          );
        }

        const stuObj = students.find((s) => s.id === selectedFee.studentId);
        await createParentNotification({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          studentRegNo: stuObj?.regNo || stuObj?.schoolId,
          classId: selectedFee.classId,
          className: selectedFee.className,
          title: `${typeLabel} Receipt (${receiptNo})`,
          message: `Received Rs ${payAmt.toLocaleString()} for ${typeLabel}. Remaining balance: Rs ${newBal.toLocaleString()}.${
            advanceExcess > 0 ? ` Advance credit added: Rs ${advanceExcess.toLocaleString()}.` : ''
          }`,
          type: 'fee',
          senderName: user?.name || 'Accounts Office',
          senderRole: user?.role || 'accountant',
          channel: 'push',
          isRead: false,
          createdAt: paymentDateIso,
        }).catch(() => {});

        if (openPrintAfter) {
          setReceiptSuccess(null);
          setVoucherFee(createdFee);
          setVoucherStudent(stuObj || null);
          setIsVoucherOpen(true);
        } else {
          setReceiptSuccess({
            fee: createdFee,
            student: stuObj,
            amountCollected: payAmt,
            receiptNo,
            method: paymentMethod,
            advanceCreated: advanceExcess,
          });
        }
        setSelectedFee(null);
        setIsNewTypedCharge(false);
        setCollectTypeNotice(null);
        toast.success(
          `${typeLabel} of Rs ${appliedPay.toLocaleString()} recorded (${receiptNo})${
            advanceExcess > 0 ? ` + Rs ${advanceExcess.toLocaleString()} Advance Credit!` : '!'
          }`
        );
        void fetchData(true);
      } catch {
        toast.error(`Failed to record ${typeLabel} receipt.`);
      } finally {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
      return;
    }

    if (paymentAmount === '' && advanceApplied <= 0 && !isFineWaived) return;

    const currentStu = students.find((s) => s.id === selectedFee.studentId);
    const baselinePolicy = selectedFee.concessionType || currentStu?.discountType || 'None';
    const isDiscountOverride =
      selectedFee.feeType === 'monthly' && selectedDiscountPolicy !== baselinePolicy;

    // Bug 1: Block collecting a duplicate payment on an already fully-paid invoice.
    const existingReceivedCheck = resolveReceivedAmount(selectedFee);
    const existingTotalCheck = sanitizeMoney(selectedFee.totalFee);
    if (
      existingTotalCheck > 0 &&
      existingReceivedCheck >= existingTotalCheck &&
      !isDiscountOverride &&
      !isFineWaived
    ) {
      const nextP = getNextCalendarMonth(selectedFee.month, selectedFee.year);
      toast.info(
        `${selectedFee.month} ${selectedFee.year} fee is already paid — switch to Advance Fee for ${nextP.month} ${nextP.year}.`
      );
      setCollectMode('advance');
      setAdvanceTargetMonth(nextP.month);
      setAdvanceTargetYear(nextP.year);
      return;
    }

    const targetCls = classes.find((c) => c.id === selectedFee.classId);
    const isHundredPercentFree =
      selectedFee.feeType === 'monthly' &&
      calculateDiscountedFee(liveCollectBreakdown.baseFee, selectedDiscountPolicy) <= 0;
    // Bug 5: Only suggest/compare late fines on monthly tuition invoices (never on annual/admission/other).
    const fineCheck =
      selectedFee.feeType === 'monthly' && !isHundredPercentFree
        ? computeLateFineSuggestion(
            selectedFee.dueDate,
            targetCls?.dueDayOfMonth ?? 8,
            targetCls?.defaultLateFine ?? 300
          )
        : { isPastDue: false, suggestedFine: 0 };
    const existingFine = isHundredPercentFree ? 0 : Math.max(0, Number(selectedFee.lateFine || 0));
    const baselineFine = existingFine > 0 ? existingFine : fineCheck.suggestedFine;
    const fineNum =
      selectedFee.feeType === 'monthly' && !isHundredPercentFree ? fineValidation.value : 0;
    const isFineLowered =
      selectedFee.feeType === 'monthly' && !isHundredPercentFree && fineNum < baselineFine;

    if ((isDiscountOverride || isFineWaived || isFineLowered) && !hasUserPermission(user, 'fees.waive')) {
      toast.error('Permission denied: "fees.waive" permission is required for concession overrides or late fine waivers.');
      return;
    }

    const isAuthorizedWaiverAction =
      (isDiscountOverride || isFineWaived || isFineLowered) && hasUserPermission(user, 'fees.waive');
    const payCheck = validateFeeAmount(paymentAmount, {
      allowZero: advanceApplied > 0 || isAuthorizedWaiverAction,
      label: 'Payment amount',
    });
    if (!payCheck.valid) {
      toast.error(payCheck.error || 'Please enter a valid positive payment amount.');
      return;
    }
    const amountNum = roundMoney(payCheck.value);
    if (amountNum === 0 && advanceApplied <= 0 && !isAuthorizedWaiverAction) {
      toast.error('Please enter a valid positive payment amount.');
      return;
    }
    const dueBalanceCheck = roundMoney(liveCollectBreakdown.balance);
    const appliedAdvanceCheck = useAdvanceCredit
      ? roundMoney(Math.min(studentAdvanceBalance, dueBalanceCheck))
      : 0;
    const netDueCheck = roundMoney(Math.max(0, dueBalanceCheck - appliedAdvanceCheck));
    if (
      netDueCheck > 0 &&
      amountNum > 3 * netDueCheck &&
      typeof window !== 'undefined' &&
      typeof window.confirm === 'function'
    ) {
      const confirmed = window.confirm(
        `Warning: Payment amount (Rs ${amountNum.toLocaleString()}) is more than 3× the balance due (Rs ${netDueCheck.toLocaleString()}). Continue?`
      );
      if (!confirmed) return;
    }

    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      setIsSubmitting(true);
      const receiptNo = generateAtomicVoucherNo('BLS-REC', allFeesRaw.length);
      const priorReceived = roundMoney(resolveReceivedAmount(selectedFee));
      const dueBalance = roundMoney(liveCollectBreakdown.balance);
      const appliedAdvance = useAdvanceCredit
        ? roundMoney(Math.min(studentAdvanceBalance, dueBalance))
        : 0;
      const netDue = roundMoney(Math.max(0, dueBalance - appliedAdvance));
      const cashOrBankApplied = roundMoney(Math.min(amountNum, netDue));
      const advanceExcess = roundMoney(Math.max(0, amountNum - netDue));
      // Bug 8: If a waiver lowered totalFee below what was ALREADY paid, convert the difference
      // into Advance Wallet Credit with a clean internal reclassification entry (no cash double-count!).
      const waiverOverpaymentCredit = isAuthorizedWaiverAction
        ? roundMoney(Math.max(0, priorReceived - liveCollectBreakdown.totalFee))
        : 0;
      const totalAppliedToThisInvoice = roundMoney(appliedAdvance + cashOrBankApplied);

      const nowIso = paymentDateIso;
      const paymentEntries: Payment[] = [];
      if (appliedAdvance > 0) {
        paymentEntries.push({
          id: `pay_adv_use_${Date.now()}`,
          amount: appliedAdvance,
          date: nowIso,
          method: 'advance',
          receiptNo,
          receivedBy: user?.name || 'Accountant',
        });
      }
      if (cashOrBankApplied > 0) {
        paymentEntries.push({
          id: `pay_${Date.now() + 1}`,
          amount: cashOrBankApplied,
          date: nowIso,
          method: paymentMethod,
          receiptNo,
          receivedBy: user?.name || 'Accountant',
        });
      }

      let waiverCreditReceipt = '';
      if (waiverOverpaymentCredit > 0.005) {
        waiverCreditReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + 3);
        paymentEntries.push({
          id: `pay_waiver_reclass_${Date.now() + 2}`,
          amount: -waiverOverpaymentCredit,
          date: nowIso,
          method: 'advance',
          receiptNo: waiverCreditReceipt,
          receivedBy: user?.name || 'Accountant',
        });
      }

      const newPaid = roundMoney(
        Math.max(0, priorReceived + totalAppliedToThisInvoice - waiverOverpaymentCredit)
      );
      const newBalance = roundMoney(Math.max(0, liveCollectBreakdown.totalFee - newPaid));
      const newStatus: FeeRecord['status'] =
        newBalance <= 0.005 ? 'paid' : newPaid > 0.005 ? 'partial' : selectedFee.status;

      const updatedFee = await updateFeeRecord(selectedFee.id, {
        ...selectedFee,
        baseFee: liveCollectBreakdown.baseFee,
        totalFee: liveCollectBreakdown.totalFee,
        concessionAmount: liveCollectBreakdown.concessionAmount,
        concessionType: selectedFee.feeType === 'monthly' ? selectedDiscountPolicy : selectedFee.concessionType,
        lateFine: fineNum,
        voucherNo: selectedFee.voucherNo || receiptNo,
        paymentMode: cashOrBankApplied > 0 ? (paymentMethod === 'cash' ? 'cash' : 'bank') : (selectedFee.paymentMode || 'cash'),
        recordedBy: user?.name || 'Accountant',
        paid: newPaid,
        balance: newBalance,
        status: newStatus,
        payments: [...(selectedFee.payments || []), ...paymentEntries],
      });

      if (waiverOverpaymentCredit > 0.005 && waiverCreditReceipt) {
        const advCycle = resolveAdvanceTargetFromChallan(selectedFee.month, selectedFee.year);
        await createFeeRecord({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          classId: selectedFee.classId,
          className: selectedFee.className,
          feeType: 'monthly',
          baseFee: waiverOverpaymentCredit,
          totalFee: waiverOverpaymentCredit,
          paid: waiverOverpaymentCredit,
          balance: 0,
          dueDate: chosenPaymentDate,
          status: 'paid',
          month: 'Advance Credit',
          year: advCycle.year,
          targetMonth: advCycle.month,
          targetYear: advCycle.year,
          payments: [
            {
              id: `pay_waiver_adv_${Date.now() + 3}`,
              amount: waiverOverpaymentCredit,
              date: nowIso,
              method: 'advance',
              receiptNo: waiverCreditReceipt,
              receivedBy: user?.name || 'Accountant',
            },
          ],
          voucherNo: waiverCreditReceipt,
          paymentMode: selectedFee.paymentMode || 'cash',
          recordedBy: user?.name || 'Accountant',
          description: `Advance Wallet Credit from post-payment waiver on ${selectedFee.voucherNo || selectedFee.id} (${advCycle.month} ${advCycle.year}) (Fine: Rs ${baselineFine} -> Rs ${fineNum})`,
          createdAt: nowIso,
        });
      }

      let createdAdvFee: FeeRecord | null = null;
      let createdAdvReceipt = '';
      if (advanceExcess > 0) {
        const advReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + 1);
        const advCycle = resolveAdvanceTargetFromChallan(selectedFee.month, selectedFee.year);
        createdAdvReceipt = advReceipt;
        createdAdvFee = await createFeeRecord({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          classId: selectedFee.classId,
          className: selectedFee.className,
          feeType: 'monthly',
          baseFee: advanceExcess,
          totalFee: advanceExcess,
          paid: advanceExcess,
          balance: 0,
          dueDate: todayLocalYmd(),
          status: 'paid',
          month: 'Advance Credit',
          year: advCycle.year,
          targetMonth: advCycle.month,
          targetYear: advCycle.year,
          payments: [
            {
              id: `pay_adv_${Date.now() + 2}`,
              amount: advanceExcess,
              date: nowIso,
              method: paymentMethod,
              receiptNo: advReceipt,
              receivedBy: user?.name || 'Accountant',
            },
          ],
          voucherNo: advReceipt,
          paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
          recordedBy: user?.name || 'Accountant',
          description: `Advance Wallet Credit from overpayment on ${receiptNo} (${advCycle.month} ${advCycle.year})`,
          createdAt: nowIso,
        });
      }

      if (appliedAdvance > 0) {
        const advWallet = getApplicableAdvanceWallet(
          fees.filter((f) => f.studentId === selectedFee.studentId),
          selectedFee.month,
          selectedFee.year
        );
        for (const ar of advWallet.advanceRecords) {
          const prevApplied = Array.isArray(ar.appliedToFeeIds) ? ar.appliedToFeeIds : [];
          const nextApplied = prevApplied.includes(selectedFee.id)
            ? prevApplied
            : [...prevApplied, selectedFee.id];
          await updateFeeRecord(ar.id, {
            description: `${ar.description || 'Advance Credit'} [applied to ${receiptNo}]`,
            appliedToFeeIds: nextApplied,
          });
        }
        const unconsumedAdvance = roundMoney(Math.max(0, advWallet.advanceBalance - appliedAdvance));
        if (unconsumedAdvance > 0) {
          const remReceipt = generateAtomicVoucherNo(
            'BLS-ADV',
            allFeesRaw.length + (advanceExcess > 0 ? 2 : 1)
          );
          const firstScoped = advWallet.advanceRecords.find((a) => a.targetMonth && a.targetYear);
          const remCycle = firstScoped?.targetMonth && firstScoped?.targetYear
            ? { month: firstScoped.targetMonth, year: String(firstScoped.targetYear) }
            : resolveAdvanceTargetFromChallan(selectedFee.month, selectedFee.year);
          await createFeeRecord({
            studentId: selectedFee.studentId,
            studentName: selectedFee.studentName,
            classId: selectedFee.classId,
            className: selectedFee.className,
            feeType: 'monthly',
            baseFee: unconsumedAdvance,
            totalFee: unconsumedAdvance,
            paid: unconsumedAdvance,
            balance: 0,
            dueDate: todayLocalYmd(),
            status: 'paid',
            month: 'Advance Credit',
            year: remCycle.year,
            targetMonth: remCycle.month,
            targetYear: remCycle.year,
            payments: [
              {
                id: `pay_adv_rem_${Date.now() + 3}`,
                amount: unconsumedAdvance,
                date: nowIso,
                method: 'advance',
                receiptNo: remReceipt,
                receivedBy: user?.name || 'Accountant',
              },
            ],
            voucherNo: remReceipt,
            paymentMode: selectedFee.paymentMode || 'cash',
            recordedBy: user?.name || 'Accountant',
            description: `Advance Wallet Credit remainder after ${receiptNo} (${remCycle.month} ${remCycle.year})`,
            createdAt: nowIso,
          });
        }
      }

      const totalSettledDisplay = totalAppliedToThisInvoice + advanceExcess;
      const methodLabel =
        appliedAdvance > 0 && cashOrBankApplied > 0
          ? `${paymentMethod}+advance`
          : appliedAdvance > 0
            ? 'advance'
            : paymentMethod;

      const prevPolicy = selectedFee.concessionType || 'None';
      const discountOverrideNote =
        selectedFee.feeType === 'monthly' && selectedDiscountPolicy !== prevPolicy
          ? ` [Discount Override: ${prevPolicy} -> ${selectedDiscountPolicy}]`
          : '';
      const fineWaiverNote =
        isFineLowered || isFineWaived
          ? ` [Late Fine Waived: Rs. ${baselineFine} -> Rs. ${fineNum}]`
          : '';

      const totalAdvanceCreated = roundMoney(advanceExcess + waiverOverpaymentCredit);
      await recordActivityLog({
        action: `${
          waiverOverpaymentCredit > 0.005 && totalSettledDisplay === 0
            ? `Saved Waiver on ${selectedFee.studentName} — converted Rs. ${waiverOverpaymentCredit.toLocaleString()} to Advance Wallet Credit [${waiverCreditReceipt}]`
            : `Collected Rs. ${totalSettledDisplay.toLocaleString()} (${methodLabel.toUpperCase()}) from ${selectedFee.studentName} [${receiptNo}]${
                appliedAdvance > 0 ? ` (Advance Credit Applied: Rs. ${appliedAdvance.toLocaleString()})` : ''
              }${advanceExcess > 0 ? ` (+Rs. ${advanceExcess} Advance Credit)` : ''}${
                waiverOverpaymentCredit > 0.005
                  ? ` (+Rs. ${waiverOverpaymentCredit.toLocaleString()} Waiver Credit [${waiverCreditReceipt}])`
                  : ''
              }`
        }${discountOverrideNote}${fineWaiverNote}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });

      if (appliedAdvance > 0) {
        await postFeeGlSafely(
          {
            fee: updatedFee,
            amount: appliedAdvance,
            method: 'advance',
            receiptNo: `${receiptNo}-ADV-APP`,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-apply-adv-${receiptNo}-${selectedFee.id}`,
          },
          `${receiptNo} (Advance Applied)`
        );
      }
      if (cashOrBankApplied > 0) {
        await postFeeGlSafely(
          {
            fee: updatedFee,
            amount: cashOrBankApplied,
            method: paymentMethod,
            receiptNo,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${receiptNo}-${selectedFee.id}`,
          },
          receiptNo
        );
      }
      if (advanceExcess > 0 && createdAdvFee) {
        const advPaymentId = createdAdvFee.payments?.[0]?.id;
        await postFeeGlSafely(
          {
            fee: createdAdvFee,
            amount: advanceExcess,
            method: paymentMethod,
            receiptNo: createdAdvReceipt,
            paymentId: advPaymentId,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${advPaymentId || createdAdvReceipt}-${createdAdvFee.id}`,
          },
          `${createdAdvReceipt} (Advance Credit)`
        );
      }

      const stuObj = students.find((s) => s.id === selectedFee.studentId);
      await createParentNotification({
        studentId: selectedFee.studentId,
        studentName: selectedFee.studentName,
        studentRegNo: stuObj?.regNo || stuObj?.schoolId,
        classId: selectedFee.classId,
        className: selectedFee.className,
        title:
          waiverOverpaymentCredit > 0.005 && totalSettledDisplay === 0
            ? `Fee Waiver Credit (${waiverCreditReceipt})`
            : `Fee Receipt Confirmed (${receiptNo})`,
        message:
          waiverOverpaymentCredit > 0.005 && totalSettledDisplay === 0
            ? `A fee waiver was approved for ${selectedFee.month} ${selectedFee.year}. Rs ${waiverOverpaymentCredit.toLocaleString()} has been added to your Advance Wallet Credit.`
            : `Received Rs ${totalSettledDisplay.toLocaleString()} for ${selectedFee.month} ${selectedFee.year}. Remaining balance: Rs ${newBalance.toLocaleString()}.${
                waiverOverpaymentCredit > 0.005
                  ? ` Waiver credit added: Rs ${waiverOverpaymentCredit.toLocaleString()}.`
                  : ''
              }`,
        type: 'fee',
        senderName: user?.name || 'Accounts Office',
        senderRole: user?.role || 'accountant',
        channel: 'push',
        isRead: false,
        createdAt: nowIso,
      }).catch(() => {});

      if (openPrintAfter) {
        setReceiptSuccess(null);
        setVoucherFee(updatedFee);
        setVoucherStudent(stuObj || null);
        setIsVoucherOpen(true);
      } else {
        setReceiptSuccess({
          fee: updatedFee,
          student: stuObj,
          amountCollected: totalSettledDisplay,
          receiptNo: waiverOverpaymentCredit > 0.005 && totalSettledDisplay === 0 ? waiverCreditReceipt : receiptNo,
          method: methodLabel,
          advanceCreated: totalAdvanceCreated,
        });
      }
      setSelectedFee(null);
      setIsNewTypedCharge(false);
      setCollectTypeNotice(null);
      toast.success(
        waiverOverpaymentCredit > 0.005 && totalSettledDisplay === 0
          ? `Waiver saved — Rs ${waiverOverpaymentCredit.toLocaleString()} credited to Advance Wallet (${waiverCreditReceipt})!`
          : `Payment of Rs ${totalSettledDisplay.toLocaleString()} recorded (${receiptNo})${
              waiverOverpaymentCredit > 0.005 ? ` + Rs ${waiverOverpaymentCredit.toLocaleString()} Waiver Credit!` : '!'
            }`
      );
      void fetchData(true);
    } catch {
      toast.error('Failed to process payment receipt.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmitAdvanceFee = async (openPrintAfter: boolean = false) => {
    if (submitLockRef.current) return;
    if (!selectedFee) return;
    const todayYmd = todayLocalYmd();
    const chosenPaymentDate = (paymentDate || todayYmd).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosenPaymentDate)) {
      toast.error('Please select a valid payment date.');
      return;
    }
    if (chosenPaymentDate > todayYmd) {
      toast.error('Payment date cannot be in the future.');
      return;
    }
    const amtCheck = validateFeeAmount(advanceAmount, {
      allowZero: false,
      label: 'Advance fee amount',
    });
    if (!amtCheck.valid) {
      toast.error(amtCheck.error || 'Please enter a valid advance fee amount.');
      return;
    }
    const advAmt = roundMoney(amtCheck.value);
    const yearNum = Number.parseInt(advanceTargetYear, 10);
    if (!Number.isFinite(yearNum) || yearNum < 2020 || yearNum > 2100) {
      toast.error('Please enter a valid target year (2020–2100).');
      return;
    }
    const paymentDateIso =
      chosenPaymentDate === todayYmd
        ? new Date().toISOString()
        : `${chosenPaymentDate}T12:00:00.000Z`;
    const targetLabel = `${advanceTargetMonth} ${yearNum}`;

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const advReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + 1);
      const payId = `pay_adv_${Date.now()}`;
      const createdAdv = await createFeeRecord({
        studentId: selectedFee.studentId,
        studentName: selectedFee.studentName,
        classId: selectedFee.classId,
        className: selectedFee.className,
        feeType: 'monthly',
        baseFee: advAmt,
        totalFee: advAmt,
        paid: advAmt,
        balance: 0,
        dueDate: chosenPaymentDate,
        status: 'paid',
        month: 'Advance Credit',
        year: String(yearNum),
        targetMonth: advanceTargetMonth,
        targetYear: String(yearNum),
        payments: [
          {
            id: payId,
            amount: advAmt,
            date: paymentDateIso,
            method: paymentMethod,
            receiptNo: advReceipt,
            receivedBy: user?.name || 'Accountant',
          },
        ],
        voucherNo: advReceipt,
        paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
        recordedBy: user?.name || 'Accountant',
        description: `Advance Fee for ${targetLabel}${advanceNote.trim() ? ` — ${advanceNote.trim()}` : ''}`,
        createdAt: paymentDateIso,
      });

      await postFeeGlSafely(
        {
          fee: createdAdv,
          amount: advAmt,
          method: paymentMethod,
          receiptNo: advReceipt,
          paymentId: payId,
          paymentDate: chosenPaymentDate,
          receivedBy: user?.name || 'Accountant',
          idempotencyKey: `op-fee-${payId}-${createdAdv.id}`,
        },
        `${advReceipt} (Advance for ${targetLabel})`
      );

      await recordActivityLog({
        action: `Collected Advance Fee Rs. ${advAmt.toLocaleString()} (${paymentMethod.toUpperCase()}) for ${targetLabel} from ${selectedFee.studentName} [${advReceipt}]`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });

      const stuObj = students.find((s) => s.id === selectedFee.studentId);
      await createParentNotification({
        studentId: selectedFee.studentId,
        studentName: selectedFee.studentName,
        studentRegNo: stuObj?.regNo || stuObj?.schoolId,
        classId: selectedFee.classId,
        className: selectedFee.className,
        title: `Advance Fee Receipt (${advReceipt})`,
        message: `Received Rs ${advAmt.toLocaleString()} advance fee for ${targetLabel}. This will auto-adjust when the ${targetLabel} challan is generated.`,
        type: 'fee',
        senderName: user?.name || 'Accounts Office',
      });

      const successObj: ReceiptSuccessInfo = {
        fee: createdAdv,
        student: stuObj,
        receiptNo: advReceipt,
        amountCollected: advAmt,
        method: paymentMethod,
        advanceCreated: advAmt,
      };
      if (openPrintAfter) {
        setReceiptSuccess(null);
        setVoucherFee(createdAdv);
        setVoucherStudent(stuObj || null);
        setIsVoucherOpen(true);
      } else {
        setReceiptSuccess(successObj);
      }
      setSelectedFee(null);
      setCollectMode('current');
      toast.success(`Advance fee Rs ${advAmt.toLocaleString()} recorded for ${targetLabel} (${advReceipt})!`);
      void fetchData(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to record advance fee.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmitPreviousDues = async (openPrintAfter: boolean = false) => {
    if (submitLockRef.current) return;
    if (!selectedFee) return;
    const todayYmd = todayLocalYmd();
    const chosenPaymentDate = (paymentDate || todayYmd).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chosenPaymentDate)) {
      toast.error('Please select a valid payment date.');
      return;
    }
    if (chosenPaymentDate > todayYmd) {
      toast.error('Payment date cannot be in the future.');
      return;
    }
    const stuFeesAll = fees.filter((f) => f.studentId === selectedFee.studentId && !f.isDeleted);
    const prevRows = getStudentPreviousDuesInvoices(stuFeesAll, selectedFee.id).filter((r) =>
      selectedPrevFeeIds.includes(r.fee.id)
    );
    if (prevRows.length === 0) {
      toast.error('Select at least one unpaid previous month.');
      return;
    }
    const payCheck = validateFeeAmount(prevDuesAmount, {
      allowZero: false,
      label: 'Previous dues payment',
    });
    if (!payCheck.valid) {
      toast.error(payCheck.error || 'Enter a valid positive amount.');
      return;
    }
    const paymentDateIso =
      chosenPaymentDate === todayYmd
        ? new Date().toISOString()
        : `${chosenPaymentDate}T12:00:00.000Z`;

    const selectedDueSum = roundMoney(prevRows.reduce((s, r) => s + r.balance, 0));
    if (
      selectedDueSum > 0 &&
      payCheck.value > 3 * selectedDueSum &&
      typeof window !== 'undefined' &&
      typeof window.confirm === 'function'
    ) {
      const confirmed = window.confirm(
        `Warning: Payment amount (Rs ${payCheck.value.toLocaleString()}) is more than 3× the selected dues (Rs ${selectedDueSum.toLocaleString()}). Continue?`
      );
      if (!confirmed) return;
    }

    let remainingCash = roundMoney(payCheck.value);
    const allocations: Array<{
      fee: FeeRecord;
      applyAmt: number;
      newPaid: number;
      newBal: number;
    }> = [];
    for (const row of prevRows) {
      if (remainingCash <= 0) break;
      const applyAmt = roundMoney(Math.min(remainingCash, row.balance));
      if (applyAmt <= 0) continue;
      const newPaid = roundMoney(row.paid + applyAmt);
      const newBal = roundMoney(Math.max(0, row.historicalTotal - newPaid));
      allocations.push({ fee: row.fee, applyAmt, newPaid, newBal });
      remainingCash = roundMoney(remainingCash - applyAmt);
    }

    if (allocations.length === 0) {
      toast.error('Nothing to allocate for the selected previous months.');
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const receiptNo = generateAtomicVoucherNo('BLS-ARR', allFeesRaw.length + 1);
      const summaryParts: string[] = [];
      let lastUpdatedFee: FeeRecord = allocations[allocations.length - 1].fee;

      for (let idx = 0; idx < allocations.length; idx += 1) {
        const alloc = allocations[idx];
        const payEntry: Payment = {
          id: `pay_arr_${Date.now()}_${idx}`,
          amount: alloc.applyAmt,
          date: paymentDateIso,
          method: paymentMethod,
          receiptNo,
          receivedBy: user?.name || 'Accountant',
        };
        const nextPayments = [...(alloc.fee.payments || []), payEntry];
        const nextStatus: FeeRecord['status'] = alloc.newBal <= 0 ? 'paid' : 'partial';
        const updated = await updateFeeRecord(alloc.fee.id, {
          paid: alloc.newPaid,
          balance: alloc.newBal,
          status: nextStatus,
          payments: nextPayments,
          voucherNo: alloc.fee.voucherNo || receiptNo,
          paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
          recordedBy: user?.name || 'Accountant',
        });
        lastUpdatedFee = updated || { ...alloc.fee, paid: alloc.newPaid, balance: alloc.newBal, status: nextStatus, payments: nextPayments };
        await postFeeGlSafely(
          {
            fee: lastUpdatedFee,
            amount: alloc.applyAmt,
            method: paymentMethod,
            receiptNo,
            paymentId: payEntry.id,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${payEntry.id}-${alloc.fee.id}`,
          },
          `${receiptNo} (${alloc.fee.month} ${alloc.fee.year})`
        );
        summaryParts.push(`${alloc.fee.month} ${alloc.fee.year}: Rs ${alloc.applyAmt.toLocaleString()}`);
      }

      // If parent handed extra cash beyond selected previous dues, preserve it as Advance Credit!
      let advanceExcess = 0;
      if (remainingCash > 0) {
        advanceExcess = remainingCash;
        const advReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + allocations.length + 1);
        const advCycle = resolveAdvanceTargetFromChallan(selectedFee.month, selectedFee.year);
        const advPayId = `pay_adv_arr_${Date.now()}`;
        const advFee = await createFeeRecord({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          classId: selectedFee.classId,
          className: selectedFee.className,
          feeType: 'monthly',
          baseFee: advanceExcess,
          totalFee: advanceExcess,
          paid: advanceExcess,
          balance: 0,
          dueDate: chosenPaymentDate,
          status: 'paid',
          month: 'Advance Credit',
          year: advCycle.year,
          targetMonth: advCycle.month,
          targetYear: advCycle.year,
          payments: [
            {
              id: advPayId,
              amount: advanceExcess,
              date: paymentDateIso,
              method: paymentMethod,
              receiptNo: advReceipt,
              receivedBy: user?.name || 'Accountant',
            },
          ],
          voucherNo: advReceipt,
          paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
          recordedBy: user?.name || 'Accountant',
          description: `Advance Wallet Credit from overpayment on arrears ${receiptNo} (${advCycle.month} ${advCycle.year})`,
          createdAt: paymentDateIso,
        });
        await postFeeGlSafely(
          {
            fee: advFee,
            amount: advanceExcess,
            method: paymentMethod,
            receiptNo: advReceipt,
            paymentId: advPayId,
            paymentDate: chosenPaymentDate,
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${advPayId}-${advFee.id}`,
          },
          `${advReceipt} (Advance Credit)`
        );
      }

      const totalApplied = roundMoney(allocations.reduce((s, a) => s + a.applyAmt, 0));
      const totalRemaining = roundMoney(allocations.reduce((s, a) => s + a.newBal, 0));

      await recordActivityLog({
        action: `Collected Previous Dues Rs. ${totalApplied.toLocaleString()} (${summaryParts.join(', ')}) from ${selectedFee.studentName} [${receiptNo}]${advanceExcess > 0 ? ` (+Rs. ${advanceExcess.toLocaleString()} Advance Credit)` : ''}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });

      const stuObj = students.find((s) => s.id === selectedFee.studentId);
      await createParentNotification({
        studentId: selectedFee.studentId,
        studentName: selectedFee.studentName,
        studentRegNo: stuObj?.regNo || stuObj?.schoolId,
        classId: selectedFee.classId,
        className: selectedFee.className,
        title: `Previous Dues Receipt (${receiptNo})`,
        message: `Received Rs ${totalApplied.toLocaleString()} (${summaryParts.join('; ')}).${advanceExcess > 0 ? ` Advance credit added: Rs ${advanceExcess.toLocaleString()}.` : ''}`,
        type: 'fee',
        senderName: user?.name || 'Accounts Office',
      });

      if (openPrintAfter) {
        setReceiptSuccess(null);
        setVoucherFee(lastUpdatedFee);
        setVoucherStudent(stuObj || null);
        setIsVoucherOpen(true);
      } else {
        setReceiptSuccess({
          fee: lastUpdatedFee,
          student: stuObj,
          receiptNo,
          amountCollected: totalApplied,
          method: paymentMethod,
          advanceCreated: advanceExcess,
        });
      }
      setSelectedFee(null);
      setCollectMode('current');
      toast.success(
        `Previous dues Rs ${totalApplied.toLocaleString()} allocated across ${allocations.length} month(s) (${receiptNo})${advanceExcess > 0 ? ` + Rs ${advanceExcess.toLocaleString()} Advance!` : '!'}`
      );
      void fetchData(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to allocate previous dues payment.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (collectMode === 'advance') {
      await handleSubmitAdvanceFee(false);
      return;
    }
    if (collectMode === 'previous_dues') {
      await handleSubmitPreviousDues(false);
      return;
    }
    await submitPayment(false);
  };

  const buildBatchPrintPayload = (recordsToPrint: FeeRecord[], allStudentFees: FeeRecord[]) => {
    const seenStudentIds = new Set<string>();
    const items = recordsToPrint
      .map((f) => {
        if (seenStudentIds.has(f.studentId)) return null;
        seenStudentIds.add(f.studentId);
        const stu =
          students.find((s) => s.id === f.studentId) ||
          ({
            id: f.studentId,
            name: f.studentName,
            classId: f.classId,
            monthlyFee: f.baseFee ?? f.totalFee,
          } as User);
        const cls = classes.find((c) => c.id === (f.classId || stu.classId));
        const studentFees = allStudentFees.filter((rec) => rec.studentId === f.studentId);
        return { student: stu, cls, studentFees };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const selectedCls = bulkClassId !== '__ALL__' ? classes.find((c) => c.id === bulkClassId) : undefined;
    const customDueDate = /^\d{4}-\d{2}-\d{2}$/.test(bulkCustomDueDate.trim())
      ? bulkCustomDueDate.trim()
      : undefined;
    const customDueDay = customDueDate
      ? parseInt(customDueDate.slice(8, 10), 10) || undefined
      : undefined;
    const schoolName =
      activeTenant?.schoolName ||
      (typeof localStorage !== 'undefined'
        ? (activeTenant?.id ? localStorage.getItem(`bls_school_name_${activeTenant.id}`) : null) ||
          localStorage.getItem('bls_school_name') ||
          undefined
        : undefined);
    const options: Parameters<typeof printBulk3PartChallanSafely>[1] & {
      includeAnnualCharges?: boolean;
      includeOtherCharges?: boolean;
      dueDateOverride?: string;
    } = {
      monthYear: `${bulkMonth} ${bulkYear}`,
      ...(customDueDate
        ? {
            dueDateOverride: customDueDate,
            ...(customDueDay ? { dueDayOfMonth: customDueDay } : {}),
            ...(selectedCls ? { lateFine: selectedCls.defaultLateFine ?? 300 } : {}),
          }
        : selectedCls
          ? {
              dueDayOfMonth: selectedCls.dueDayOfMonth ?? 8,
              lateFine: selectedCls.defaultLateFine ?? 300,
            }
          : {}),
      includeAnnualCharges: effectiveBulkIncludeAnnual,
      includeOtherCharges: effectiveBulkIncludeOther,
      includeAnnualAndOther: false,
      schoolName,
      tenantId: activeTenant?.id,
      printedByName: user?.name,
      printedByRole: user?.role,
    };
    return { items, options };
  };

  const printBatchRecords = (recordsToPrint: FeeRecord[], allStudentFees: FeeRecord[]) => {
    if (recordsToPrint.length === 0) {
      toast.info('No unpaid challans found for the selected class/month. Generate challans first.');
      return;
    }

    const { items, options } = buildBatchPrintPayload(recordsToPrint, allStudentFees);
    const printRes = printBulk3PartChallanSafely(items, options);
    if (printRes.method === 'download') {
      toast.info(
        `Direct print is unavailable on this device — downloaded printable challan sheet (${items.length} students) instead.`
      );
    } else if (!printRes.ok) {
      toast.error('Unable to start printing on this device. Please use Download A4 PDF instead.');
    }
  };

  const handleBatchDownloadPythonPdf = async () => {
    const targetRecords = fees.filter(
      (f) =>
        (bulkClassId === '__ALL__' || f.classId === bulkClassId) &&
        f.month.toLowerCase() === bulkMonth.toLowerCase() &&
        String(f.year) === String(bulkYear) &&
        f.balance > 0
    );
    if (targetRecords.length === 0) {
      toast.info('No unpaid challans found for the selected class/month. Generate challans first.');
      return;
    }
    const { items, options } = buildBatchPrintPayload(targetRecords, fees);
    const res = await downloadSmartBulk3PartChallanPdf(
      items,
      options,
      `BLS_Challans_${bulkMonth}_${bulkYear}.pdf`
    );
    if (res.ok && res.mode === 'python_pdf') {
      toast.success(`Downloaded Landscape A4 PDF (${items.length} challans) via Python PDF Engine.`);
      return;
    }
    if (res.ok && res.mode === 'client_pdf') {
      toast.success(
        `Downloaded Landscape A4 PDF (${items.length} challans) via Built-in Offline PDF Engine.`
      );
      return;
    }
    toast.info('PDF generation unavailable — opening browser A4 Print Preview.');
    printBatchRecords(targetRecords, fees);
  };

  const runBulkGeneration = async (alsoPrint: boolean) => {
    if (submitLockRef.current) return;
    const targetClasses =
      bulkClassId === '__ALL__'
        ? classes
        : classes.filter((c) => c.id === bulkClassId);

    if (targetClasses.length === 0) {
      toast.error('No classrooms found.');
      return;
    }

    submitLockRef.current = true;
    try {
      setIsSubmitting(true);
      let createdCount = 0;
      let annualCreatedCount = 0;
      let annualSkippedCount = 0;
      let otherCreatedCount = 0;
      let otherSkippedCount = 0;
      const newlyCreated: FeeRecord[] = [];
      const bulkMonthLower = bulkMonth.trim().toLowerCase();
      const bulkYearStr = String(bulkYear).trim();

      const studentsByClassId = new Map<string, User[]>();
      for (const s of students) {
        if (!isActiveEnrolledStudent(s) || !s.classId) continue;
        const list = studentsByClassId.get(s.classId);
        if (list) list.push(s);
        else studentsByClassId.set(s.classId, [s]);
      }

      const feesByStudentId = new Map<string, FeeRecord[]>();
      const allActiveFeesByStudentId = new Map<string, FeeRecord[]>();
      const existingMonthlyFeeKeys = new Set<string>();
      for (const f of fees) {
        if (f.isDeleted) continue;
        const aList = allActiveFeesByStudentId.get(f.studentId);
        if (aList) aList.push(f);
        else allActiveFeesByStudentId.set(f.studentId, [f]);

        if (isAdvanceFeeRecord(f)) continue;
        const sList = feesByStudentId.get(f.studentId);
        if (sList) sList.push(f);
        else feesByStudentId.set(f.studentId, [f]);

        if (!f.feeType || f.feeType === 'monthly') {
          existingMonthlyFeeKeys.add(
            `${f.studentId}::${(f.month || '').trim().toLowerCase()}::${String(f.year || '').trim()}`
          );
        }
      }

      const fallbackFeeNum = sanitizeMoney(bulkDefaultFee) || 2500;
      const customDueDate = /^\d{4}-\d{2}-\d{2}$/.test(bulkCustomDueDate.trim())
        ? bulkCustomDueDate.trim()
        : undefined;
      let advanceAppliedCount = 0;

      for (const cls of targetClasses) {
        const classStudents = studentsByClassId.get(cls.id) || [];
        const dueDate =
          customDueDate || getDueDateForMonth(bulkMonth, bulkYear, cls.dueDayOfMonth ?? 8);
        const clsLabel = `${cls.name} ${cls.section}`.trim();

        for (const stu of classStudents) {
          const stuFees = feesByStudentId.get(stu.id) || [];
          const stuAllFees = allActiveFeesByStudentId.get(stu.id) || [];
          const feeKey = `${stu.id}::${bulkMonthLower}::${bulkYearStr}`;
          let issuedThisStudentTotal = 0;
          let issuedMonthlyForStudent = false;

          if (!existingMonthlyFeeKeys.has(feeKey)) {
            existingMonthlyFeeKeys.add(feeKey);

            const baseFee = sanitizeMoney(
              stu.monthlyFee ?? cls.defaultMonthlyFee ?? fallbackFeeNum
            );
            const discounted = calculateDiscountedFee(baseFee, stu.discountType);
            const concessionAmount = Math.max(0, baseFee - discounted);
            const voucherNo = generateAtomicVoucherNo(
              'BLS-REC',
              allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount
            );
            const nowIso = new Date().toISOString();

            // A-03 & Bug 6: Auto-apply only eligible advance wallet credit (matching bulkMonth/bulkYear or unscoped)
            const advWallet =
              discounted > 0
                ? getApplicableAdvanceWallet(stuAllFees, bulkMonth, bulkYear)
                : { advanceBalance: 0, advanceRecords: [] as FeeRecord[], reservedAdvanceBalance: 0 };
            const appliedAdv = roundMoney(Math.min(advWallet.advanceBalance, discounted));
            const netBalance = roundMoney(Math.max(0, discounted - appliedAdv));
            const advPaymentEntries: Payment[] =
              appliedAdv > 0
                ? [
                    {
                      id: `pay_bulk_adv_${Date.now()}_${createdCount}`,
                      amount: appliedAdv,
                      date: nowIso,
                      method: 'advance',
                      receiptNo: voucherNo,
                      receivedBy: user?.name || 'Accountant',
                    },
                  ]
                : [];

            const created = await createFeeRecord({
              studentId: stu.id,
              studentName: stu.name,
              classId: stu.classId,
              className: clsLabel,
              feeType: 'monthly',
              baseFee,
              totalFee: discounted,
              paid: appliedAdv,
              balance: netBalance,
              dueDate,
              status: netBalance === 0 ? 'paid' : appliedAdv > 0 ? 'partial' : 'pending',
              month: bulkMonth,
              year: bulkYear,
              payments: advPaymentEntries,
              concessionAmount,
              concessionType: stu.discountType || 'None',
              voucherNo,
              recordedBy: user?.name || 'Accountant',
              description:
                appliedAdv > 0
                  ? `Monthly Tuition Fee (${bulkMonth} ${bulkYear}) [Advance Applied: Rs. ${appliedAdv.toLocaleString()}]`
                  : `Monthly Tuition Fee (${bulkMonth} ${bulkYear})`,
              createdAt: nowIso,
            });

            if (appliedAdv > 0) {
              advanceAppliedCount += 1;
              const consumedIds = new Set(advWallet.advanceRecords.map((ar) => ar.id));
              for (const ar of advWallet.advanceRecords) {
                const prevApplied = Array.isArray(ar.appliedToFeeIds) ? ar.appliedToFeeIds : [];
                const nextApplied = prevApplied.includes(created.id)
                  ? prevApplied
                  : [...prevApplied, created.id];
                await updateFeeRecord(ar.id, {
                  description: `${ar.description || 'Advance Credit'} [applied to ${voucherNo}]`,
                  appliedToFeeIds: nextApplied,
                });
              }
              const untouchedAdvances = stuAllFees.filter((r) => !consumedIds.has(r.id));
              const remAdv = roundMoney(Math.max(0, advWallet.advanceBalance - appliedAdv));
              if (remAdv > 0.005) {
                const remReceipt = generateAtomicVoucherNo(
                  'BLS-ADV',
                  allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount + 1
                );
                const firstScoped = advWallet.advanceRecords.find((a) => a.targetMonth && a.targetYear);
                const remCycle = firstScoped?.targetMonth && firstScoped?.targetYear
                  ? { month: firstScoped.targetMonth, year: String(firstScoped.targetYear) }
                  : resolveAdvanceTargetFromChallan(bulkMonth, bulkYear);
                const remRec = await createFeeRecord({
                  studentId: stu.id,
                  studentName: stu.name,
                  classId: stu.classId,
                  className: clsLabel,
                  feeType: 'monthly',
                  baseFee: remAdv,
                  totalFee: remAdv,
                  paid: remAdv,
                  balance: 0,
                  dueDate: todayLocalYmd(),
                  status: 'paid',
                  month: 'Advance Credit',
                  year: remCycle.year,
                  targetMonth: remCycle.month,
                  targetYear: remCycle.year,
                  payments: [
                    {
                      id: `pay_bulk_adv_rem_${Date.now()}_${createdCount}`,
                      amount: remAdv,
                      date: nowIso,
                      method: 'advance',
                      receiptNo: remReceipt,
                      receivedBy: user?.name || 'Accountant',
                    },
                  ],
                  voucherNo: remReceipt,
                  paymentMode: 'cash',
                  recordedBy: user?.name || 'Accountant',
                  description: `Advance Wallet Credit remainder after ${voucherNo} (${remCycle.month} ${remCycle.year})`,
                  createdAt: nowIso,
                });
                allActiveFeesByStudentId.set(stu.id, [...untouchedAdvances, remRec]);
              } else {
                allActiveFeesByStudentId.set(stu.id, untouchedAdvances);
              }
              await postFeeGlSafely(
                {
                  fee: created,
                  amount: appliedAdv,
                  method: 'advance',
                  receiptNo: `${voucherNo}-ADV-APP`,
                  paymentDate: todayLocalYmd(),
                  receivedBy: user?.name || 'Accountant',
                  idempotencyKey: `op-fee-apply-adv-${voucherNo}-${created.id}`,
                },
                `${voucherNo} (Bulk Advance Applied)`
              );
            }

            newlyCreated.push(created);
            stuFees.push(created);
            feesByStudentId.set(stu.id, stuFees);
            createdCount++;
            issuedThisStudentTotal += netBalance;
            issuedMonthlyForStudent = true;
          } else {
            // Bug 6: If the monthly challan ALREADY exists and is still unpaid/partial,
            // auto-apply any matching scoped (or unscoped) advance credit instead of skipping it!
            const existingMonthly = stuFees.find(
              (f) =>
                !isAdvanceFeeRecord(f) &&
                (!f.feeType || f.feeType === 'monthly') &&
                (f.month || '').trim().toLowerCase() === bulkMonthLower &&
                String(f.year || '').trim() === bulkYearStr
            );
            if (existingMonthly) {
              const exPaid = resolveReceivedAmount(existingMonthly);
              const exBal = roundMoney(Math.max(0, sanitizeMoney(existingMonthly.totalFee) - exPaid));
              if (exBal > 0.005) {
                const advWallet = getApplicableAdvanceWallet(stuAllFees, bulkMonth, bulkYear);
                const appliedAdv = roundMoney(Math.min(advWallet.advanceBalance, exBal));
                if (appliedAdv > 0.005) {
                  const nowIso = new Date().toISOString();
                  const vNo = existingMonthly.voucherNo || existingMonthly.id;
                  const nextPaid = roundMoney(exPaid + appliedAdv);
                  const nextBal = roundMoney(Math.max(0, sanitizeMoney(existingMonthly.totalFee) - nextPaid));
                  const nextStatus: FeeRecord['status'] = nextBal <= 0.005 ? 'paid' : 'partial';
                  const updatedExisting = await updateFeeRecord(existingMonthly.id, {
                    paid: nextPaid,
                    balance: nextBal,
                    status: nextStatus,
                    payments: [
                      ...(existingMonthly.payments || []),
                      {
                        id: `pay_bulk_adv_ex_${Date.now()}_${advanceAppliedCount}`,
                        amount: appliedAdv,
                        date: nowIso,
                        method: 'advance',
                        receiptNo: vNo,
                        receivedBy: user?.name || 'Accountant',
                      },
                    ],
                    description: `${existingMonthly.description || `Monthly Tuition Fee (${bulkMonth} ${bulkYear})`} [Advance Applied: Rs. ${appliedAdv.toLocaleString()}]`,
                  });
                  const consumedIds = new Set(advWallet.advanceRecords.map((ar) => ar.id));
                  for (const ar of advWallet.advanceRecords) {
                    const prevApplied = Array.isArray(ar.appliedToFeeIds) ? ar.appliedToFeeIds : [];
                    const nextApplied = prevApplied.includes(existingMonthly.id)
                      ? prevApplied
                      : [...prevApplied, existingMonthly.id];
                    await updateFeeRecord(ar.id, {
                      description: `${ar.description || 'Advance Credit'} [applied to ${vNo}]`,
                      appliedToFeeIds: nextApplied,
                    });
                  }
                  const untouchedAdvances = stuAllFees.filter((r) => !consumedIds.has(r.id));
                  const remAdv = roundMoney(Math.max(0, advWallet.advanceBalance - appliedAdv));
                  if (remAdv > 0.005) {
                    const remReceipt = generateAtomicVoucherNo(
                      'BLS-ADV',
                      allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount + advanceAppliedCount + 1
                    );
                    const firstScoped = advWallet.advanceRecords.find((a) => a.targetMonth && a.targetYear);
                    const remCycle = firstScoped?.targetMonth && firstScoped?.targetYear
                      ? { month: firstScoped.targetMonth, year: String(firstScoped.targetYear) }
                      : resolveAdvanceTargetFromChallan(bulkMonth, bulkYear);
                    const remRec = await createFeeRecord({
                      studentId: stu.id,
                      studentName: stu.name,
                      classId: stu.classId,
                      className: clsLabel,
                      feeType: 'monthly',
                      baseFee: remAdv,
                      totalFee: remAdv,
                      paid: remAdv,
                      balance: 0,
                      dueDate: todayLocalYmd(),
                      status: 'paid',
                      month: 'Advance Credit',
                      year: remCycle.year,
                      targetMonth: remCycle.month,
                      targetYear: remCycle.year,
                      payments: [
                        {
                          id: `pay_bulk_adv_ex_rem_${Date.now()}_${advanceAppliedCount}`,
                          amount: remAdv,
                          date: nowIso,
                          method: 'advance',
                          receiptNo: remReceipt,
                          receivedBy: user?.name || 'Accountant',
                        },
                      ],
                      voucherNo: remReceipt,
                      paymentMode: 'cash',
                      recordedBy: user?.name || 'Accountant',
                      description: `Advance Wallet Credit remainder after ${vNo} (${remCycle.month} ${remCycle.year})`,
                      createdAt: nowIso,
                    });
                    allActiveFeesByStudentId.set(stu.id, [...untouchedAdvances, remRec]);
                  } else {
                    allActiveFeesByStudentId.set(stu.id, untouchedAdvances);
                  }
                  await postFeeGlSafely(
                    {
                      fee: updatedExisting || existingMonthly,
                      amount: appliedAdv,
                      method: 'advance',
                      receiptNo: `${vNo}-ADV-APP`,
                      paymentDate: todayLocalYmd(),
                      receivedBy: user?.name || 'Accountant',
                      idempotencyKey: `op-fee-apply-adv-${vNo}-${existingMonthly.id}`,
                    },
                    `${vNo} (Advance Applied to Existing Challan)`
                  );
                  advanceAppliedCount += 1;
                }
              }
            }
          }

          if (effectiveBulkIncludeAnnual) {
            const annualAmt = sanitizeMoney(stu.annualCharges ?? cls.defaultAnnualCharges ?? 0);
            if (hasAnnualChargeBilledForYear(stuFees, bulkYearStr)) {
              annualSkippedCount++;
            } else if (annualAmt > 0) {
              const createdAnnual = await createFeeRecord({
                studentId: stu.id,
                studentName: stu.name,
                classId: stu.classId,
                className: clsLabel,
                feeType: 'annual',
                baseFee: annualAmt,
                totalFee: annualAmt,
                paid: 0,
                balance: annualAmt,
                dueDate,
                status: 'pending',
                month: bulkMonth,
                year: bulkYear,
                payments: [],
                voucherNo: generateAtomicVoucherNo(
                  'BLS-REC',
                  allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount
                ),
                recordedBy: user?.name || 'Accountant',
                description: `Annual Session Charges (${bulkYearStr})`,
                createdAt: new Date().toISOString(),
              });
              newlyCreated.push(createdAnnual);
              stuFees.push(createdAnnual);
              feesByStudentId.set(stu.id, stuFees);
              annualCreatedCount++;
              issuedThisStudentTotal += annualAmt;
            }
          }

          if (effectiveBulkIncludeOther) {
            const otherAmt = sanitizeMoney(stu.otherCharges ?? cls.defaultOtherCharges ?? 0);
            if (hasOtherChargeBilledForCycle(stuFees, bulkMonth, bulkYearStr)) {
              otherSkippedCount++;
            } else if (otherAmt > 0) {
              const createdOther = await createFeeRecord({
                studentId: stu.id,
                studentName: stu.name,
                classId: stu.classId,
                className: clsLabel,
                feeType: 'other',
                baseFee: otherAmt,
                totalFee: otherAmt,
                paid: 0,
                balance: otherAmt,
                dueDate,
                status: 'pending',
                month: bulkMonth,
                year: bulkYear,
                payments: [],
                voucherNo: generateAtomicVoucherNo(
                  'BLS-REC',
                  allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount
                ),
                recordedBy: user?.name || 'Accountant',
                description: `Other Charges (${bulkMonth} ${bulkYearStr})`,
                createdAt: new Date().toISOString(),
              });
              newlyCreated.push(createdOther);
              stuFees.push(createdOther);
              feesByStudentId.set(stu.id, stuFees);
              otherCreatedCount++;
              issuedThisStudentTotal += otherAmt;
            }
          }

          if (issuedMonthlyForStudent) {
            await createParentNotification({
              studentId: stu.id,
              studentName: stu.name,
              studentRegNo: stu.regNo || stu.schoolId,
              classId: stu.classId,
              className: clsLabel,
              title: `Fee Challan Issued (${bulkMonth} ${bulkYear})`,
              message: `Fee challan totaling Rs ${issuedThisStudentTotal.toLocaleString()} for ${bulkMonth} ${bulkYear} is due by ${dueDate}.`,
              type: 'fee',
              senderName: user?.name || 'Accounts Office',
              senderRole: user?.role || 'accountant',
              channel: 'push',
              isRead: false,
              createdAt: new Date().toISOString(),
            }).catch(() => {});
          }
        }
      }

      const totalGenerated = createdCount + annualCreatedCount + otherCreatedCount;
      if (totalGenerated > 0) {
        const extras: string[] = [];
        if (advanceAppliedCount > 0) extras.push(`${advanceAppliedCount} auto-offset by advance credit`);
        if (annualCreatedCount > 0) extras.push(`${annualCreatedCount} annual`);
        if (annualSkippedCount > 0) extras.push(`${annualSkippedCount} annual skipped (already billed)`);
        if (otherCreatedCount > 0) extras.push(`${otherCreatedCount} other`);
        if (otherSkippedCount > 0) extras.push(`${otherSkippedCount} other skipped`);
        toast.success(
          `Generated ${createdCount} monthly challans (${bulkMonth} ${bulkYear})${extras.length > 0 ? ` • ${extras.join(', ')}` : ''}.`
        );
      } else {
        toast.info(`All active students in scope already have ${bulkMonth} ${bulkYear} challans.`);
      }

      await fetchData();

      if (alsoPrint) {
        const mergedFees = [...fees, ...newlyCreated];
        const targetRecords = mergedFees.filter(
          (f) =>
            !f.isDeleted &&
            !isAdvanceFeeRecord(f) &&
            (bulkClassId === '__ALL__' || f.classId === bulkClassId) &&
            (f.month || '').trim().toLowerCase() === bulkMonthLower &&
            String(f.year || '').trim() === bulkYearStr &&
            f.balance > 0
        );
        printBatchRecords(targetRecords, mergedFees);
      }
    } catch {
      toast.error('Bulk fee generation failed.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleBulkClassGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    await runBulkGeneration(false);
  };

  const handleBatchPrintClassChallans = () => {
    const targetRecords = fees.filter(
      (f) =>
        (bulkClassId === '__ALL__' || f.classId === bulkClassId) &&
        f.month.toLowerCase() === bulkMonth.toLowerCase() &&
        String(f.year) === String(bulkYear) &&
        f.balance > 0
    );
    printBatchRecords(targetRecords, fees);
  };

  const openFamilyBundleDialog = (members: User[], guardianName: string) => {
    const pendingForFamily = fees.filter(
      (f) => members.some((m) => m.id === f.studentId) && f.balance > 0
    );
    const rows: FamilyDraftRow[] = pendingForFamily.map((f) => {
      const stu = members.find((m) => m.id === f.studentId);
      const cls = classes.find((c) => c.id === f.classId);
      const isMonthly = !f.feeType || f.feeType === 'monthly';
      const effectivePolicy = f.concessionType || stu?.discountType || 'None';
      const baseAmt =
        f.baseFee !== undefined && f.baseFee !== null && f.baseFee > 0
          ? sanitizeMoney(f.baseFee)
          : Math.max(
              0,
              sanitizeMoney(f.totalFee) +
                sanitizeMoney(f.concessionAmount) -
                sanitizeMoney(f.lateFine)
            );
      const isHundredPercentFree =
        isMonthly && calculateDiscountedFee(baseAmt, effectivePolicy) <= 0;
      const fineCheck =
        isMonthly && !isHundredPercentFree
          ? computeLateFineSuggestion(
              f.dueDate,
              cls?.dueDayOfMonth ?? 8,
              cls?.defaultLateFine ?? 300
            )
          : { isPastDue: false, suggestedFine: 0 };
      const existingFine = isHundredPercentFree || !isMonthly ? 0 : sanitizeMoney(f.lateFine);
      const rowFine =
        isHundredPercentFree || !isMonthly
          ? 0
          : existingFine > 0
            ? existingFine
            : fineCheck.isPastDue
              ? fineCheck.suggestedFine
              : 0;
      const baseExclFine = isHundredPercentFree
        ? 0
        : Math.max(0, sanitizeMoney(f.totalFee) - sanitizeMoney(f.lateFine));
      const payAmt = isHundredPercentFree
        ? 0
        : roundMoney(Math.max(0, baseExclFine + rowFine - resolveReceivedAmount(f)));
      return {
        fee: f,
        payAmount: payAmt,
        lateFine: rowFine,
      };
    });
    setActiveFamilyBundle({ guardianName, members, rows });
  };

  const handleConfirmFamilyBundlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;
    if (!activeFamilyBundle) return;
    const activeRows = activeFamilyBundle.rows.filter((r) => r.payAmount > 0);
    if (activeRows.length === 0) {
      toast.error('Please enter at least one positive sibling payment.');
      return;
    }

    const waivedFineNotes: string[] = [];
    for (const row of activeRows) {
      const stu = activeFamilyBundle.members.find((m) => m.id === row.fee.studentId);
      const cls = classes.find((c) => c.id === row.fee.classId);
      const isMonthly = !row.fee.feeType || row.fee.feeType === 'monthly';
      const effectivePolicy = row.fee.concessionType || stu?.discountType || 'None';
      const baseAmt =
        row.fee.baseFee !== undefined && row.fee.baseFee !== null && row.fee.baseFee > 0
          ? sanitizeMoney(row.fee.baseFee)
          : Math.max(
              0,
              sanitizeMoney(row.fee.totalFee) +
                sanitizeMoney(row.fee.concessionAmount) -
                sanitizeMoney(row.fee.lateFine)
            );
      const isHundredPercentFree =
        isMonthly && calculateDiscountedFee(baseAmt, effectivePolicy) <= 0;

      const payVal = validateFeeAmount(row.payAmount, {
        allowZero: false,
        label: `${row.fee.studentName} payment`,
      });
      if (!payVal.valid) {
        toast.error(payVal.error || `Invalid payment amount for ${row.fee.studentName}.`);
        return;
      }
      const fineVal = validateFeeAmount(row.lateFine, {
        allowZero: true,
        label: `${row.fee.studentName} late fine`,
      });
      if (!fineVal.valid) {
        toast.error(fineVal.error || `Invalid late fine for ${row.fee.studentName}.`);
        return;
      }

      const priorFine = sanitizeMoney(row.fee.lateFine);
      const priorPaid = resolveReceivedAmount(row.fee);
      const requestedFine = isHundredPercentFree || !isMonthly ? 0 : fineVal.value;
      const adjTotalCheck = roundMoney(
        Math.max(0, sanitizeMoney(row.fee.totalFee) - priorFine) + requestedFine
      );
      const dueCheck = roundMoney(Math.max(0, adjTotalCheck - priorPaid));
      if (
        dueCheck > 0 &&
        payVal.value > 3 * dueCheck &&
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function'
      ) {
        const confirmed = window.confirm(
          `Warning: Payment for ${row.fee.studentName} (Rs ${payVal.value.toLocaleString()}) is more than 3× the balance due (Rs ${dueCheck.toLocaleString()}). Continue?`
        );
        if (!confirmed) return;
      }

      const fineCheck =
        isMonthly && !isHundredPercentFree
          ? computeLateFineSuggestion(
              row.fee.dueDate,
              cls?.dueDayOfMonth ?? 8,
              cls?.defaultLateFine ?? 300
            )
          : { isPastDue: false, suggestedFine: 0 };
      const existingFine = isHundredPercentFree || !isMonthly ? 0 : Math.max(0, Number(row.fee.lateFine || 0));
      const baselineFine =
        existingFine > 0 ? existingFine : fineCheck.isPastDue ? fineCheck.suggestedFine : 0;
      if (requestedFine < baselineFine) {
        if (!hasUserPermission(user, 'fees.waive')) {
          toast.error(
            `Permission denied: "fees.waive" permission is required to lower or waive late fine for ${row.fee.studentName}.`
          );
          return;
        }
        waivedFineNotes.push(
          `${row.fee.studentName}: Rs. ${baselineFine} -> Rs. ${requestedFine}`
        );
      }
    }

    submitLockRef.current = true;
    try {
      setIsSubmitting(true);
      const bundleVoucher = generateAtomicVoucherNo('BLS-FAM', allFeesRaw.length);
      let totalPaidSum = 0;
      let extraAdvanceSeq = 1;
      const baseTs = Date.now();

      for (let idx = 0; idx < activeRows.length; idx++) {
        const row = activeRows[idx];
        const stu = activeFamilyBundle.members.find((m) => m.id === row.fee.studentId);
        const isMonthly = !row.fee.feeType || row.fee.feeType === 'monthly';
        const effectivePolicy = row.fee.concessionType || stu?.discountType || 'None';
        const baseAmt =
          row.fee.baseFee !== undefined && row.fee.baseFee !== null && row.fee.baseFee > 0
            ? sanitizeMoney(row.fee.baseFee)
            : Math.max(
                0,
                sanitizeMoney(row.fee.totalFee) +
                  sanitizeMoney(row.fee.concessionAmount) -
                  sanitizeMoney(row.fee.lateFine)
              );
        const isHundredPercentFree =
          isMonthly && calculateDiscountedFee(baseAmt, effectivePolicy) <= 0;
        const payNum = roundMoney(sanitizeMoney(row.payAmount));
        const fineNum = isHundredPercentFree || !isMonthly ? 0 : roundMoney(sanitizeMoney(row.lateFine));
        const priorFine = sanitizeMoney(row.fee.lateFine);
        const priorPaid = resolveReceivedAmount(row.fee);
        const adjTotal = roundMoney(Math.max(0, sanitizeMoney(row.fee.totalFee) - priorFine) + fineNum);
        const dueForRow = roundMoney(Math.max(0, adjTotal - priorPaid));
        const appliedToRow = roundMoney(Math.min(payNum, dueForRow));
        const rowExcess = roundMoney(Math.max(0, payNum - dueForRow));

        const newPaid = roundMoney(priorPaid + appliedToRow);
        const newBalance = roundMoney(Math.max(0, adjTotal - newPaid));
        const newStatus: FeeRecord['status'] = newBalance === 0 ? 'paid' : 'partial';
        const nowIso = new Date().toISOString();

        const updatedPayments = [
          ...(row.fee.payments || []),
          {
            id: `fam_${baseTs}_${idx}_${row.fee.id}`,
            amount: appliedToRow,
            date: nowIso,
            method: familyPaymentMethod,
            receiptNo: bundleVoucher,
            receivedBy: user?.name || 'Accountant',
          },
        ];

        const updatedRowFee = await updateFeeRecord(row.fee.id, {
          totalFee: adjTotal,
          lateFine: fineNum,
          paid: newPaid,
          balance: newBalance,
          status: newStatus,
          voucherNo: row.fee.voucherNo || bundleVoucher,
          paymentMode: familyPaymentMethod,
          recordedBy: user?.name || 'Accountant',
          payments: updatedPayments,
        });

        if (rowExcess > 0) {
          const advReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + extraAdvanceSeq);
          const advCycle = resolveAdvanceTargetFromChallan(row.fee.month, row.fee.year);
          extraAdvanceSeq += 1;
          const advFee = await createFeeRecord({
            studentId: row.fee.studentId,
            studentName: row.fee.studentName,
            classId: row.fee.classId,
            className: row.fee.className,
            feeType: 'monthly',
            baseFee: rowExcess,
            totalFee: rowExcess,
            paid: rowExcess,
            balance: 0,
            dueDate: todayLocalYmd(),
            status: 'paid',
            month: 'Advance Credit',
            year: advCycle.year,
            targetMonth: advCycle.month,
            targetYear: advCycle.year,
            payments: [
              {
                id: `fam_adv_${baseTs}_${idx}_${row.fee.id}`,
                amount: rowExcess,
                date: nowIso,
                method: familyPaymentMethod,
                receiptNo: advReceipt,
                receivedBy: user?.name || 'Accountant',
              },
            ],
            voucherNo: advReceipt,
            paymentMode: familyPaymentMethod,
            recordedBy: user?.name || 'Accountant',
            description: `Advance Wallet Credit from family overpayment on ${bundleVoucher} (${advCycle.month} ${advCycle.year})`,
            createdAt: nowIso,
          });
          await postFeeGlSafely(
            {
              fee: advFee,
              amount: rowExcess,
              method: familyPaymentMethod,
              receiptNo: advReceipt,
              paymentDate: todayLocalYmd(),
              receivedBy: user?.name || 'Accountant',
              idempotencyKey: `op-fam-adv-${advReceipt}-${advFee.id}`,
            },
            `${advReceipt} (Family Advance)`
          );
        }

        if (appliedToRow > 0) {
          await postFeeGlSafely(
            {
              fee: updatedRowFee,
              amount: appliedToRow,
              method: familyPaymentMethod,
              receiptNo: bundleVoucher,
              paymentDate: todayLocalYmd(),
              receivedBy: user?.name || 'Accountant',
              idempotencyKey: `op-fam-${bundleVoucher}-${row.fee.id}`,
            },
            `${bundleVoucher} (${row.fee.studentName})`
          );
        }

        const stuObj = students.find((s) => s.id === row.fee.studentId);
        await createParentNotification({
          studentId: row.fee.studentId,
          studentName: row.fee.studentName,
          studentRegNo: stuObj?.regNo || stuObj?.schoolId,
          classId: row.fee.classId,
          className: row.fee.className,
          title: `Family Fee Receipt (${bundleVoucher})`,
          message: `Received Rs ${payNum.toLocaleString()} for ${row.fee.month} ${row.fee.year}. Remaining balance: Rs ${newBalance.toLocaleString()}.`,
          type: 'fee',
          senderName: user?.name || 'Accounts Office',
          senderRole: user?.role || 'accountant',
          channel: 'push',
          isRead: false,
          createdAt: nowIso,
        }).catch(() => {});

        totalPaidSum += payNum;
      }

      const waiverSuffix =
        waivedFineNotes.length > 0 ? ` [Late Fine Waived: ${waivedFineNotes.join('; ')}]` : '';
      await recordActivityLog({
        action: `Family Bundle Receipt ${bundleVoucher}: Rs. ${totalPaidSum.toLocaleString()} (${activeRows.length} challans for ${activeFamilyBundle.guardianName})${waiverSuffix}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });

      toast.success(
        `Family Receipt ${bundleVoucher}: Settled Rs. ${totalPaidSum.toLocaleString()} for ${activeFamilyBundle.guardianName}!`
      );
      setActiveFamilyBundle(null);
      setIsFamilyOpen(false);
      fetchData();
    } catch {
      toast.error('Family bundle settlement failed.');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleExitSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exitSettlementLockRef.current) return;
    const stu = students.find((s) => s.id === exitStudentId);
    if (!stu) return;

    const stuPending = fees.filter((f) => f.studentId === stu.id && f.balance > 0);
    const hasActiveExitSlc = fees.some(
      (f) =>
        !f.isDeleted &&
        f.studentId === stu.id &&
        (f.month === 'Exit Clearance / SLC' ||
          (f.description || '').includes('School Leaving Certificate (SLC) Exit Settlement'))
    );
    const slcAmt = hasActiveExitSlc ? 0 : Math.max(0, Number(exitSlcFee) || 0);
    exitSettlementLockRef.current = true;
    try {
      setIsSubmitting(true);
      const exitVoucher = generateAtomicVoucherNo('BLS-EXIT', allFeesRaw.length);

      for (let idx = 0; idx < stuPending.length; idx++) {
        const f = stuPending[idx];
        const settledAmount = sanitizeMoney(f.balance);
        const updatedSettled = await updateFeeRecord(f.id, {
          paid: f.totalFee,
          balance: 0,
          status: 'paid',
          voucherNo: f.voucherNo || exitVoucher,
          paymentMode: exitPayMode,
          recordedBy: user?.name || 'Accountant',
          payments: [
            ...(f.payments || []),
            {
              id: `exit_${Date.now()}_${idx}_${f.id}`,
              amount: settledAmount,
              date: new Date().toISOString(),
              method: exitPayMode,
              receiptNo: exitVoucher,
              receivedBy: user?.name || 'Accountant',
            },
          ],
        });
        if (settledAmount > 0) {
          await postFeeGlSafely(
            {
              fee: updatedSettled,
              amount: settledAmount,
              method: exitPayMode,
              receiptNo: exitVoucher,
              paymentDate: todayLocalYmd(),
              receivedBy: user?.name || 'Accountant',
              idempotencyKey: `op-fee-${exitVoucher}-${f.id}`,
            },
            `${exitVoucher} (${f.month} ${f.year})`
          );
        }
      }

      if (slcAmt > 0) {
        const cls = classes.find((c) => c.id === stu.classId);
        const slcFee = await createFeeRecord({
          studentId: stu.id,
          studentName: stu.name,
          classId: stu.classId,
          className: cls ? `${cls.name} ${cls.section}` : 'Cleared',
          feeType: 'other',
          baseFee: slcAmt,
          totalFee: slcAmt,
          paid: slcAmt,
          balance: 0,
          dueDate: todayLocalYmd(),
          status: 'paid',
          month: 'Exit Clearance / SLC',
          year: String(new Date().getFullYear()),
          payments: [
            {
              id: `slc_${Date.now()}`,
              amount: slcAmt,
              date: new Date().toISOString(),
              method: exitPayMode,
              receiptNo: exitVoucher,
              receivedBy: user?.name || 'Accountant',
            },
          ],
          voucherNo: exitVoucher,
          paymentMode: exitPayMode,
          recordedBy: user?.name || 'Accountant',
          description: 'School Leaving Certificate (SLC) Exit Settlement',
          createdAt: new Date().toISOString(),
        });
        await postFeeGlSafely(
          {
            fee: slcFee,
            amount: slcAmt,
            method: exitPayMode,
            receiptNo: exitVoucher,
            paymentDate: todayLocalYmd(),
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${exitVoucher}-${slcFee.id}`,
          },
          `${exitVoucher} (SLC Fee)`
        );
      }

      const exitAdvWallet = calculateStudentAdvanceWallet(
        fees.filter((f) => f.studentId === stu.id)
      );
      const exitCls = classes.find((c) => c.id === stu.classId);
      const exitTotalSettled =
        stuPending.reduce((sum, f) => sum + sanitizeMoney(f.balance), 0) + slcAmt;
      const exitAdvNote =
        exitAdvWallet.advanceBalance > 0
          ? ` Unapplied advance wallet balance: Rs ${exitAdvWallet.advanceBalance.toLocaleString()} (eligible for refund/credit note in Student Fee History).`
          : '';

      await updateUser(stu.id, {
        studentLifecycleStatus: 'Left',
        status: 'inactive',
      });

      await createParentNotification({
        studentId: stu.id,
        studentName: stu.name,
        studentRegNo: stu.regNo || stu.schoolId,
        classId: stu.classId,
        className: exitCls ? `${exitCls.name} ${exitCls.section}` : 'Cleared',
        title: `Exit Clearance Settled (${exitVoucher})`,
        message: `Exit clearance & SLC settlement of Rs ${exitTotalSettled.toLocaleString()} completed for ${stu.name}. Student status updated to Left.${exitAdvNote}`,
        type: 'fee',
        senderName: user?.name || 'Accounts Office',
        senderRole: user?.role || 'accountant',
        channel: 'push',
        isRead: false,
        createdAt: new Date().toISOString(),
      }).catch(() => {});

      await recordActivityLog({
        action: `Exit Clearance Settled for ${stu.name} (${stu.regNo || stu.schoolId}) [${exitVoucher}]${exitAdvNote}`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });

      toast.success(`Exit clearance completed (${exitVoucher}). Student marked Left.`);
      setIsExitOpen(false);
      setExitStudentId('');
      setExitStudentSearch('');
      fetchData();
    } catch {
      toast.error('Exit settlement failed.');
    } finally {
      exitSettlementLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleConfirmSoftDelete = async () => {
    if (!trashTargetFee) return;
    const paidAmount = roundMoney(resolveReceivedAmount(trashTargetFee));
    const hasAppliedAdvance =
      (trashTargetFee.payments || []).some((p) => p.method === 'advance') ||
      (trashTargetFee.description || '').toLowerCase().includes('[applied') ||
      Boolean(trashTargetFee.appliedToFeeIds?.length);
    const hasRefunds =
      (trashTargetFee.payments || []).some((p) => Number(p.amount) < 0) ||
      (trashTargetFee.description || '').toLowerCase().includes('[refund');
    const requiresApproval = paidAmount > 0 || hasAppliedAdvance || hasRefunds;
    if (requiresApproval) {
      const canDeletePaid =
        hasUserPermission(user, 'fees.waive') ||
        hasUserPermission(user, 'approvals.review') ||
        ['admin', 'principal', 'superadmin'].includes((user?.role || '').toLowerCase());
      if (!canDeletePaid) {
        toast.error(
          'Permission denied: Moving a paid, refunded, or advance-linked fee voucher to Trash requires "fees.waive" or Admin/Principal approval.'
        );
        return;
      }
      if (!confirmPaidDelete) {
        toast.error(
          'Please confirm you understand this voucher has collected payments, applied advance credit, or refunds.'
        );
        return;
      }
    }
    try {
      setIsDeletingFee(true);
      await softDeleteFeeRecord(trashTargetFee.id);
      const tenantId = user?.tenantId || trashTargetFee.tenantId || 'bls-esakhel-main';
      await reverseOperationalSourceJournals(
        tenantId,
        trashTargetFee.id,
        user?.name || 'Accountant',
        `Soft-deleted Fee Voucher ${trashTargetFee.voucherNo || trashTargetFee.id}`
      ).catch((err) => {
        console.warn('[AccountantFees] ERP journal reversal warning:', err);
        toast.warning(
          err instanceof Error
            ? `Fee moved to trash, but ERP journal reversal failed: ${err.message}`
            : 'Fee moved to trash, but ERP journal reversal failed. Please check General Ledger.'
        );
        return 0;
      });
      await recordActivityLog({
        action: `Soft-deleted Fee Voucher ${trashTargetFee.voucherNo || trashTargetFee.id} (${trashTargetFee.studentName}: Rs. ${trashTargetFee.totalFee}, Paid: Rs. ${paidAmount})`,
        user: user?.name || 'Accountant',
        role: user?.role || 'accountant',
        type: 'finance',
      });
      toast.success('Fee record moved to Trash (restore available).');
      setTrashTargetFee(null);
      setConfirmPaidDelete(false);
      fetchData();
    } catch {
      toast.error('Failed to move fee record to trash.');
    } finally {
      setIsDeletingFee(false);
    }
  };

  const handleRestoreRecord = async (row: FeeRecord) => {
    const tenantId = user?.tenantId || row.tenantId || 'bls-esakhel-main';
    let hasPosted: boolean;
    try {
      hasPosted = await hasActivePostedJournalForSource(tenantId, row.id);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? `Unable to verify General Ledger status before restoring: ${err.message}`
          : 'Unable to verify General Ledger status. Restore aborted to prevent duplicate posting.'
      );
      return;
    }
    const restored = await restoreFeeRecord(row.id);
    if (!hasPosted) {
      let existingKeys = new Set<string>();
      let restoreSeq = 0;
      try {
        const bundleForSeq = await fetchAccountingBundle(tenantId);
        existingKeys = new Set(
          bundleForSeq.journalEntries
            .map((je) => je.idempotency_key)
            .filter((k): k is string => Boolean(k))
        );
        restoreSeq = bundleForSeq.journalEntries.filter(
          (je) =>
            je.source_id === restored.id &&
            (je.source_type === 'fee_payment' ||
              je.source_type === 'fee_advance' ||
              je.source_type === 'fee_advance_applied') &&
            je.status === 'reversed'
        ).length;
      } catch (seqErr) {
        console.warn('[AccountantFees] Could not fetch restore sequence, falling back to timestamp:', seqErr);
        restoreSeq = Date.now();
      }
      const nextRestoreKey = (base: string): string => {
        let seq = restoreSeq;
        let candidate = `${base}-r${seq}`;
        while (existingKeys.has(candidate)) {
          seq += 1;
          candidate = `${base}-r${seq}`;
        }
        existingKeys.add(candidate);
        return candidate;
      };
      if (restored.payments && restored.payments.length > 0) {
        for (const p of restored.payments) {
          const pAmt = Number(p.amount);
          if (!Number.isFinite(pAmt) || pAmt <= 0 || (p.method === 'advance' && isAdvanceFeeRecord(restored))) {
            continue;
          }
          await postFeeGlSafely(
            {
              tenantId,
              fee: restored,
              amount: roundMoney(pAmt),
              method: p.method,
              receiptNo: p.receiptNo || restored.voucherNo || restored.id,
              paymentDate: (p.date || restored.createdAt || '').slice(0, 10) || todayLocalYmd(),
              receivedBy: p.receivedBy || user?.name || 'Accountant',
              idempotencyKey: nextRestoreKey(`op-fee-restore-${p.id}-${restored.id}`),
            },
            `Restored ${p.receiptNo || restored.voucherNo || restored.id}`
          );
        }
      } else {
        const netRestoredPaid = resolveReceivedAmount(restored);
        if (netRestoredPaid > 0) {
          await postFeeGlSafely(
            {
              tenantId,
              fee: restored,
              amount: netRestoredPaid,
              method: restored.paymentMode === 'bank' ? 'bank' : 'cash',
              receiptNo: restored.voucherNo || restored.id,
              paymentDate: (restored.createdAt || '').slice(0, 10) || todayLocalYmd(),
              receivedBy: restored.recordedBy || user?.name || 'Accountant',
              idempotencyKey: nextRestoreKey(`op-fee-restore-${restored.id}`),
            },
            `Restored ${restored.voucherNo || restored.id}`
          );
        }
      }
    }
    await recordActivityLog({
      action: `Restored Fee Voucher ${row.voucherNo || row.id} (${row.studentName}) from trash`,
      user: user?.name || 'Accountant',
      role: user?.role || 'accountant',
      type: 'finance',
    });
    toast.success(`Restored fee record for ${row.studentName}.`);
    fetchData();
  };

  const handleSharePostPaymentPdf = async (info: ReceiptSuccessInfo) => {
    setIsSharingPdf(true);
    try {
      const schoolName =
        (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')?.trim()) ||
        'BLS School System';
      const printActor = resolveCurrentPrintActor();
      const stu = info.student;
      const rawContact = stu?.whatsappPhone || stu?.phone || '';
      const contactFormatted = formatPkPhone(rawContact) || rawContact || '';
      const regNoLabel = stu?.regNo || stu?.schoolId || 'N/A';
      const concessionDisplay = Number(info.fee.concessionAmount ?? 0) || 0;
      const appliedLateFine = Number(info.fee.lateFine ?? 0) || 0;
      const baseDisplayFee =
        info.fee.baseFee !== undefined && info.fee.baseFee !== null
          ? Number(info.fee.baseFee) || 0
          : Math.max(0, (Number(info.fee.totalFee) || 0) + concessionDisplay - appliedLateFine);
      const safeSlug = (info.fee.studentName || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const safeVoucher = (info.receiptNo || info.fee.id.slice(0, 8)).replace(/[^a-zA-Z0-9_-]+/g, '');
      const filename = `BLS_receipt_${safeSlug}_${safeVoucher}.pdf`;
      const resolvedFather = resolveStudentFatherName({
        student: stu,
        fee: info.fee,
        allUsers: reactiveStore.getCollection<User>('users', user?.tenantId || undefined),
        fallback: '—',
      });
      const resolvedSchoolPhone = resolveChallanSchoolPhone({
        tenantId: user?.tenantId,
      });
      const postPayAdvanceCredit = Math.max(
        info.advanceCreated || 0,
        calculateStudentAdvanceWallet(
          fees.filter((f) => f.studentId === info.fee.studentId)
        ).advanceBalance
      );
      const caption = buildOfficialFeeMessage({
        kind: 'receipt',
        schoolName,
        studentName: info.fee.studentName,
        regNo: regNoLabel,
        className: info.fee.className,
        fatherName: resolvedFather,
        periodLabel: `${info.fee.month} ${info.fee.year}`,
        referenceNo: info.receiptNo,
        status: info.fee.status,
        totalFee: info.fee.totalFee || 0,
        paidAmount: info.fee.paid || info.amountCollected,
        advanceCredit: postPayAdvanceCredit,
        schoolPhone: resolvedSchoolPhone,
      });
      const payload = {
        schoolName,
        mode: 'a4receipt',
        orientation: 'portrait',
        voucherNo: info.receiptNo,
        receiptNo: info.receiptNo,
        studentId: info.fee.studentId,
        studentName: info.fee.studentName,
        fatherName: resolvedFather,
        regNo: regNoLabel,
        contact: contactFormatted || 'N/A',
        className: info.fee.className,
        month: info.fee.month,
        year: info.fee.year,
        dueDate: info.fee.dueDate,
        status: info.fee.status,
        feeType: info.fee.feeType,
        baseFee: baseDisplayFee,
        concessionAmount: concessionDisplay,
        concessionType: info.fee.concessionType || 'Policy',
        lateFine: appliedLateFine,
        totalFee: info.fee.totalFee,
        amount: info.amountCollected,
        paid: info.fee.paid || 0,
        balance: info.fee.balance || 0,
        amountInWords: convertNumberToWords(info.amountCollected),
        payments: info.fee.payments || [],
        paymentDate: todayLocalYmd(),
        paymentMethod: info.method,
        printedBy: printActor.label,
        printedByName: printActor.name,
        printedByRole: printActor.roleLabel,
        receivedBy: printActor.label,
        receivedByName: printActor.name,
        receivedByRole: printActor.roleLabel,
        printedAt: new Date().toLocaleString('en-GB'),
      };
      const res = await shareA4PdfViaWhatsApp('receipt', payload, filename, {
        title: `${info.fee.studentName} - ${info.receiptNo}`,
        text: caption,
        phone: contactFormatted || undefined,
      });
      if (res.ok) {
        const feedback = formatPdfShareFeedback(
          res.nativeResult?.method,
          res.filename,
          Boolean(contactFormatted)
        );
        if (feedback.tone === 'info') {
          toast.info(feedback.message, { duration: 7000 });
        } else {
          toast.success(feedback.message);
        }
      } else {
        toast.error('Unable to generate PDF receipt for sharing.');
      }
    } finally {
      setIsSharingPdf(false);
    }
  };

  const handleRunDefaulterAgent = () => {
    if (!user) return;
    const res = agentPolicyEngine.execute({
      agentId: 'FIN-02',
      action: 'profile_defaulter_risk',
      caller: user,
    });
    if (res.ok) {
      setAgentAuditNote(res.summary);
      toast.success('FIN-02 Arrears & Defaulter Scan Complete');
    } else {
      toast.error(res.summary);
    }
  };

  const billableFees = useMemo(() => fees.filter((f) => !isAdvanceFeeRecord(f)), [fees]);
  const reconciledTotals = useMemo(() => reconcileFeeTotals(fees), [fees]);
  const totalInvoiced = reconciledTotals.totalInvoiced;
  const totalCollected = reconciledTotals.totalCollected;
  const totalPending = reconciledTotals.totalPending;
  const totalAdvanceCredit = reconciledTotals.totalAdvanceCredit;
  const recoveryRate =
    totalInvoiced > 0 ? Math.max(0, Math.min(100, Math.round((totalCollected / totalInvoiced) * 100))) : 0;

  const tableData: FeeTableRow[] = useMemo(() => {
    const todayYmd = todayLocalYmd();
    if (showTrash) {
      return deletedFees.map((f) => {
        const overdue = isFeeOverdue(f, todayYmd);
        const stu = studentById.get(f.studentId);
        const headKey = normalizeCollectFeeType(f.feeType);
        const headLabel = FEE_HEAD_LABELS[headKey];
        const status: FeeRecord['status'] = overdue ? 'overdue' : f.status;
        return {
          ...f,
          studentName: stu?.name || f.studentName,
          isOverdue: overdue,
          status,
          isGrouped: false,
          recordCount: 1,
          records: [f],
          primaryRecord: f,
          headSummaries: [
            {
              key: headKey,
              label: headLabel,
              records: [f],
              totalFee: sanitizeMoney(f.totalFee),
              paid: resolveReceivedAmount(f),
              balance: sanitizeMoney(f.balance),
              isOverdue: overdue,
              status,
              primaryRecord: f,
            },
          ],
          advanceBalance: 0,
          isUnlinkedStudent: !stu,
          cycleCount: 1,
          periodDisplay: `${f.month} ${f.year}`.trim(),
          allMonths: f.month || '',
          allYears: String(f.year || ''),
          allFeeTypes: f.feeType || '',
          allFeeTypeLabels: headLabel,
          allVoucherNos: f.voucherNo || '',
          regNo: stu?.regNo,
          schoolId: stu?.schoolId,
          fatherName: stu?.fatherName,
          fatherCnic: stu?.fatherCnic,
          phone: stu?.phone || stu?.whatsappPhone,
        };
      });
    }
    return groupFeeRecordsByStudent({ allFees: fees, studentById, todayYmd });
  }, [showTrash, deletedFees, fees, studentById]);

  useEffect(() => {
    if (isLoading || fees.length === 0) return;
    const collectId = searchParams.get('collect');
    const studentId = searchParams.get('student');
    const key = collectId ? `collect:${collectId}` : studentId ? `student:${studentId}` : null;
    if (!key || handledDeepLinkRef.current === key) return;
    handledDeepLinkRef.current = key;

    if (collectId) {
      const target = fees.find((f) => f.id === collectId && f.status !== 'paid');
      if (target) {
        openPaymentModal(target);
      }
    } else if (studentId) {
      const stu = students.find((s) => s.id === studentId);
      const stuUnpaid = fees.filter(
        (f) => !isAdvanceFeeRecord(f) && f.studentId === studentId && f.status !== 'paid' && f.balance > 0
      );
      if (stu) setMobileSearch(stu.name);
      if (stuUnpaid.length > 0) openPaymentModal(pickPrimaryFeeRecord(stuUnpaid));
    }

    const next = new URLSearchParams(searchParams);
    next.delete('collect');
    next.delete('student');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, fees, students, searchParams]);

  const mobileFilteredFees = useMemo(() => {
    const filtered = tableData.filter((row) => {
      if (mobileStatusFilter !== 'all' && row.status !== mobileStatusFilter) return false;
      if (mobileClassFilter !== 'all' && row.classId !== mobileClassFilter) return false;
      if (!mobileSearch.trim()) return true;
      const stu = studentById.get(row.studentId);
      return matchesSmartSearch(
        [
          { value: row.studentName, weight: 1.35 },
          { value: row.regNo || stu?.regNo, weight: 1.5, isId: true },
          { value: row.schoolId || stu?.schoolId, weight: 1.4, isId: true },
          { value: row.fatherName || stu?.fatherName, weight: 1.15 },
          { value: row.fatherCnic || stu?.fatherCnic, weight: 1.2, isId: true },
          { value: stu?.phone, weight: 1.25, isPhone: true },
          { value: stu?.whatsappPhone, weight: 1.25, isPhone: true },
          row.className,
          row.allMonths,
          row.allYears,
          row.allFeeTypes,
          row.allFeeTypeLabels,
          { value: row.allVoucherNos || row.voucherNo, weight: 1.4, isId: true },
        ],
        mobileSearch
      );
    });

    return [...filtered].sort((a, b) => {
      if (mobileSortBy === 'student_asc') {
        return a.studentName.localeCompare(b.studentName);
      }
      if (mobileSortBy === 'balance_desc') {
        return (Number(b.balance) || 0) - (Number(a.balance) || 0);
      }
      if (mobileSortBy === 'total_desc') {
        return (Number(b.totalFee) || 0) - (Number(a.totalFee) || 0);
      }
      return new Date(b.createdAt || b.dueDate || 0).getTime() - new Date(a.createdAt || a.dueDate || 0).getTime();
    });
  }, [tableData, mobileSearch, mobileStatusFilter, mobileClassFilter, mobileSortBy, studentById]);

  const handleMobileExportCsv = () => {
    if (mobileFilteredFees.length === 0) {
      toast.error('No fee records available to export.');
      return;
    }
    const headers = ['Voucher(s)', 'Student', 'Class', 'Fee Heads', 'Period', 'Total (Rs)', 'Paid (Rs)', 'Balance (Rs)', 'Status'];
    const rows = mobileFilteredFees.map((r) => [
      r.allVoucherNos || r.voucherNo || r.id,
      r.studentName,
      r.className,
      r.allFeeTypeLabels || r.feeType,
      r.periodDisplay || `${r.month} ${r.year}`,
      String(r.totalFee || 0),
      String(r.paid || 0),
      String(r.balance || 0),
      r.isOverdue ? 'overdue' : r.status,
    ]);
    exportToCSV(`${showTrash ? 'accountant_fees_trash' : 'accountant_fees_ledger'}_${todayLocalYmd()}.csv`, headers, rows);
    toast.success('Fee ledger CSV exported.');
  };

  const renderHeadPills = (row: FeeTableRow) => (
    <div className="flex flex-wrap items-center gap-1 mt-1">
      {row.headSummaries.map((h) => {
        const isPaid = h.status === 'paid';
        const isOver = h.status === 'overdue';
        const isPart = h.status === 'partial';
        const title = isPaid
          ? `${h.label}: Paid (Rs ${h.paid.toLocaleString()}) — click to view receipt`
          : `${h.label}: Due Rs ${h.balance.toLocaleString()} — click to collect`;
        return (
          <button
            key={h.key}
            type="button"
            title={title}
            onClick={(e) => {
              e.stopPropagation();
              if (showTrash) return;
              if (h.balance > 0) {
                openPaymentModal(h.primaryRecord);
              } else {
                setVoucherFee(h.primaryRecord);
                setVoucherStudent(studentById.get(row.studentId) || null);
                setIsVoucherOpen(true);
              }
            }}
            className={cn(
              'inline-flex items-center gap-1 min-h-[32px] lg:min-h-0 px-2 lg:px-1.5 py-0.5 rounded-md border text-[11px] lg:text-[10px] font-semibold transition-colors whitespace-nowrap',
              isPaid &&
                'bg-emerald-50/80 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60',
              isPart &&
                'bg-amber-50/80 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60',
              !isPaid &&
                !isPart &&
                isOver &&
                'bg-rose-50/80 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/60',
              !isPaid &&
                !isPart &&
                !isOver &&
                'bg-blue-50/80 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/60',
              showTrash && 'cursor-default'
            )}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full shrink-0',
                isPaid ? 'bg-emerald-500' : isPart ? 'bg-amber-500' : isOver ? 'bg-rose-500' : 'bg-blue-500'
              )}
            />
            <span>{h.label}</span>
          </button>
        );
      })}
      {!showTrash && row.advanceBalance > 0 && (
        <span
          className="inline-flex items-center gap-1 min-h-[32px] lg:min-h-0 px-2 lg:px-1.5 py-0.5 rounded-md border text-[11px] lg:text-[10px] font-semibold bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800 whitespace-nowrap tabular-nums"
          title="Advance credit available"
        >
          <Wallet className="h-2.5 w-2.5 shrink-0" />
          Adv Rs {row.advanceBalance.toLocaleString()}
        </span>
      )}
    </div>
  );

  const handleTrashButtonClick = (row: FeeTableRow) => {
    if (row.recordCount > 1 && row.isGrouped) {
      setTrashGroupTarget(row);
    } else {
      setTrashTargetFee(row.primaryRecord);
    }
  };

  const mobilePageSize = 10;
  const mobileTotalPages = Math.max(1, Math.ceil(mobileFilteredFees.length / mobilePageSize));
  const safeMobilePage = Math.min(mobilePage, mobileTotalPages);
  const mobilePaginatedFees = useMemo(() => {
    const start = (safeMobilePage - 1) * mobilePageSize;
    return mobileFilteredFees.slice(start, start + mobilePageSize);
  }, [mobileFilteredFees, safeMobilePage]);

  const columns: Column<FeeTableRow>[] = [
    {
      header: 'Student',
      accessorKey: 'studentName',
      sortable: true,
      cell: (row) => {
        const stu = studentById.get(row.studentId);
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!row.studentId || row.isUnlinkedStudent) return;
              const next = new URLSearchParams(searchParams);
              next.set('profile', row.studentId);
              setSearchParams(next, { replace: true });
            }}
            disabled={row.isUnlinkedStudent}
            title={
              row.isUnlinkedStudent
                ? 'Unlinked historical record'
                : `View profile of ${row.studentName}`
            }
            className={cn(
              'flex items-center gap-2.5 text-left rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group/stu min-w-0',
              row.isUnlinkedStudent && 'cursor-default'
            )}
            aria-label={`View profile of ${row.studentName}`}
          >
            <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
              {(row.studentName || '?').charAt(0)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className={cn(
                  'font-semibold text-slate-900 dark:text-white text-xs transition-colors',
                  !row.isUnlinkedStudent && 'group-hover/stu:text-emerald-600 dark:group-hover/stu:text-emerald-400'
                )}>
                  {row.studentName}
                </span>
                {row.isUnlinkedStudent && (
                  <span
                    className="px-1.5 py-0.5 text-[9px] font-bold uppercase rounded border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                    title="Student profile missing"
                  >
                    Unlinked
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {row.className} {stu?.regNo ? `• ${stu.regNo}` : ''}
              </div>
            </div>
          </button>
        );
      },
    },
    {
      header: showTrash ? 'Type & Period' : 'Heads & Period',
      accessorKey: 'periodDisplay',
      sortable: true,
      cell: (row) => (
        <div className="min-w-0">
          <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold whitespace-nowrap">
            {row.periodDisplay || `${row.month} ${row.year}`}
            {!showTrash && row.recordCount > 1 && (
              <span className="ml-1.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                ({row.recordCount})
              </span>
            )}
          </div>
          {showTrash ? (
            <div className="font-semibold text-slate-800 dark:text-slate-200 text-xs capitalize mt-0.5">
              {row.feeType} {row.concessionType && row.concessionType !== 'None' ? `(${row.concessionType})` : ''}
            </div>
          ) : (
            renderHeadPills(row)
          )}
        </div>
      ),
    },
    {
      header: 'Amounts',
      accessorKey: 'totalFee',
      sortable: true,
      cell: (row) => (
        <div className="whitespace-nowrap">
          <div className="text-xs font-semibold text-slate-900 dark:text-white tabular-nums">
            Total: Rs {Number(row.totalFee || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            Paid: Rs {Number(row.paid || 0).toLocaleString()} &bull; Due:{' '}
            <span className={cn(
              'font-bold',
              Number(row.balance || 0) > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-600 dark:text-emerald-400'
            )}>
              Rs {Number(row.balance || 0).toLocaleString()}
            </span>
          </div>
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => {
        const isOverdue = row.isOverdue;
        return (
          <span
            className={cn(
              'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block whitespace-nowrap',
              row.status === 'paid' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
              row.status === 'partial' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
              row.status === 'pending' && !isOverdue && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
              isOverdue && 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
            )}
          >
            {isOverdue ? 'Overdue' : row.status}
          </span>
        );
      },
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => {
        const stu = studentById.get(row.studentId) || null;
        if (showTrash) {
          return (
            <Button
              size="sm"
              onClick={() => handleRestoreRecord(row.primaryRecord)}
              className="min-h-[44px] lg:min-h-[32px] lg:h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 ml-auto"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Restore
            </Button>
          );
        }
        return (
          <div className="flex items-center justify-end gap-1 whitespace-nowrap">
            {row.balance > 0 ? (
              <Button
                size="sm"
                onClick={() => openPaymentModal(row.primaryRecord)}
                className="min-h-[44px] lg:min-h-[32px] lg:h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm"
              >
                Collect
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => openPaymentModal(row.primaryRecord)}
                className="min-h-[44px] lg:min-h-[32px] lg:h-8 px-2.5 rounded-xl border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-300 hover:text-emerald-700 dark:hover:text-emerald-400 font-semibold text-xs"
                title="Collect another fee head"
              >
                + Pay
              </Button>
            )}
            {row.balance > 0 && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!(stu?.whatsappPhone || stu?.phone)}
                  onClick={() =>
                    void openWhatsApp({
                      phone: stu?.whatsappPhone || stu?.phone || '',
                      message: buildWhatsAppReminderMessage(
                        row.studentName,
                        stu?.fatherName,
                        row.balance,
                        row.periodDisplay || `${row.month} ${row.year}`
                      ),
                      recipientName: row.studentName,
                      requirePhone: true,
                    })
                  }
                  className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] lg:h-8 lg:w-8 p-0 rounded-xl text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-40"
                  title={
                    stu?.whatsappPhone || stu?.phone
                      ? getWhatsAppActionLabel('Send fee reminder via')
                      : 'No phone number'
                  }
                  aria-label={`Send fee reminder via WhatsApp to ${row.studentName}`}
                >
                  <MessageCircle className="h-4 w-4" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!(stu?.whatsappPhone || stu?.phone)}
                  onClick={() =>
                    void openSms({
                      phone: stu?.whatsappPhone || stu?.phone || '',
                      message: buildWhatsAppReminderMessage(
                        row.studentName,
                        stu?.fatherName,
                        row.balance,
                        row.periodDisplay || `${row.month} ${row.year}`
                      ),
                      recipientName: row.studentName,
                    })
                  }
                  className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] lg:h-8 lg:w-8 p-0 rounded-xl text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 disabled:opacity-40"
                  title={
                    stu?.whatsappPhone || stu?.phone
                      ? 'Send SMS reminder'
                      : 'No phone number'
                  }
                  aria-label={`Send SMS fee reminder to ${row.studentName}`}
                >
                  <MessageSquareText className="h-4 w-4" />
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setVoucherFee(row.primaryRecord);
                setVoucherStudent(stu);
                setIsVoucherOpen(true);
              }}
              className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] lg:h-8 lg:w-8 p-0 rounded-xl text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              title="Print challan / receipt"
              aria-label={`Print fee challan for ${row.studentName}`}
            >
              <Printer className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => handleTrashButtonClick(row)}
              className="min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] lg:h-8 lg:w-8 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              title={row.recordCount > 1 ? 'Select challan to trash' : 'Move to Trash'}
              aria-label={`Move fee record for ${row.studentName} to trash`}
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
        <Skeleton className="h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-14 w-full rounded-2xl" />
        <Skeleton className="h-96 w-full rounded-2xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-5 pb-16 min-w-0">
      {/* Compact Executive Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:px-5 sm:py-4 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 min-w-0">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
            Student Fee Collection
          </h1>
          {!isVicePrincipal && (
            <Link
              to={erpFeesPath}
              className="lg:hidden inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-xl text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 shrink-0 whitespace-nowrap"
            >
              <span>History</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          )}
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-0.5 lg:pb-0 lg:flex-wrap lg:justify-end -mx-1 px-1 lg:mx-0 lg:px-0 min-w-0">
          <Button
            onClick={() => setIsBulkOpen(true)}
            className="min-h-[44px] lg:min-h-[36px] lg:h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Layers className="h-4 w-4 shrink-0" /> <span>Bulk Challans</span>
          </Button>
          <Button
            onClick={() => setIsFamilyOpen(true)}
            variant="outline"
            className="min-h-[44px] lg:min-h-[36px] lg:h-9 px-3.5 rounded-xl text-xs font-semibold border-indigo-200 text-indigo-700 dark:border-indigo-800 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Users className="h-4 w-4 shrink-0" /> <span>Family</span>
          </Button>
          <Button
            onClick={() => setIsExitOpen(true)}
            variant="outline"
            className="min-h-[44px] lg:min-h-[36px] lg:h-9 px-3.5 rounded-xl text-xs font-semibold border-rose-200 text-rose-700 dark:border-rose-800 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <UserMinus className="h-4 w-4 shrink-0" /> <span>Exit</span>
          </Button>
          <Button
            onClick={() => setShowTrash((v) => !v)}
            variant={showTrash ? 'default' : 'outline'}
            className={cn(
              'min-h-[44px] lg:min-h-[36px] lg:h-9 px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0',
              !showTrash && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            )}
          >
            <Trash2 className="h-4 w-4 shrink-0" /> <span>Trash ({deletedFees.length})</span>
          </Button>
          <Button
            onClick={handleRunDefaulterAgent}
            variant="outline"
            className="min-h-[44px] lg:min-h-[36px] lg:h-9 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Bot className="h-4 w-4 text-indigo-500 shrink-0" /> <span>Audit</span>
          </Button>
          {!isVicePrincipal && (
            <Link
              to={erpFeesPath}
              className="hidden lg:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800 hover:bg-indigo-100/80 dark:hover:bg-indigo-950/70 transition-colors shrink-0 whitespace-nowrap"
            >
              <span>Fee History</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          )}
        </div>
      </div>

      {/* Missing Monthly Challans Prompt */}
      {missingCurrentMonthCount > 0 && !showTrash && (
        <div className="px-4 py-3 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200 min-w-0">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              <strong>{missingCurrentMonthCount}</strong> missing <strong>{bulkMonth} {bulkYear}</strong> challans.
            </span>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setBulkClassId('__ALL__');
              setIsBulkOpen(true);
            }}
            className="min-h-[44px] lg:min-h-[34px] px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0 whitespace-nowrap"
          >
            Generate {bulkMonth}
          </Button>
        </div>
      )}

      {agentAuditNote && (
        <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 font-medium">
          {agentAuditNote}
        </div>
      )}

      {/* Balanced KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Invoiced</p>
          <h3 className="text-base sm:text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums truncate">{formatRs(totalInvoiced)}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">{billableFees.length} challans</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Collected</p>
          <h3 className="text-base sm:text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums truncate">{formatRs(totalCollected)}</h3>
          {totalAdvanceCredit > 0 && (
            <p className="text-[11px] text-indigo-600 dark:text-indigo-400 mt-0.5 tabular-nums truncate">
              Adv: {formatRs(totalAdvanceCredit)}
            </p>
          )}
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Pending</p>
          <h3 className="text-base sm:text-xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums truncate">{formatRs(totalPending)}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0 overflow-hidden">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">Recovery</p>
          <h3 className="text-base sm:text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums truncate">{recoveryRate}%</h3>
        </div>
      </div>

      {/* Trash Mode Indicator Banner */}
      {showTrash && (
        <div className="px-4 py-3 rounded-2xl bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-rose-900 dark:text-rose-200 min-w-0">
            <Trash2 className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span className="font-semibold">
              Trash ({deletedFees.length}) — excluded from totals.
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowTrash(false)}
            className="min-h-[44px] lg:min-h-[34px] px-4 rounded-xl text-xs font-semibold border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 shrink-0"
          >
            Exit Trash
          </Button>
        </div>
      )}

      {/* Mobile & Tablet Fee Cards (lg:hidden) */}
      <div className="lg:hidden space-y-3 min-w-0">
        <div className="bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5 min-w-0">
          <SearchBar
            value={mobileSearch}
            onChange={(val) => {
              setMobileSearch(val);
              setMobilePage(1);
            }}
            placeholder={
              showTrash
                ? 'Search trash...'
                : 'Search student, RegNo, phone, voucher...'
            }
            ariaLabel="Search fee records"
            accentColor="emerald"
            showResultCount
            resultCount={mobileFilteredFees.length}
            totalCount={tableData.length}
            inputClassName="text-base sm:text-sm"
          />
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5 -mx-0.5 px-0.5">
            <select
              aria-label="Filter fee status"
              value={mobileStatusFilter}
              onChange={(e) => {
                setMobileStatusFilter(e.target.value);
                setMobilePage(1);
              }}
              className="min-h-[44px] shrink-0 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Status</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial</option>
              <option value="pending">Pending</option>
              <option value="overdue">Overdue</option>
            </select>
            <select
              aria-label="Filter fee class"
              value={mobileClassFilter}
              onChange={(e) => {
                setMobileClassFilter(e.target.value);
                setMobilePage(1);
              }}
              className="min-h-[44px] shrink-0 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Classes</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}{cls.section ? ` (${cls.section})` : ''}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort fee records"
              value={mobileSortBy}
              onChange={(e) => {
                setMobileSortBy(e.target.value as 'date_desc' | 'student_asc' | 'balance_desc' | 'total_desc');
                setMobilePage(1);
              }}
              className="min-h-[44px] shrink-0 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="date_desc">Latest</option>
              <option value="student_asc">A–Z</option>
              <option value="balance_desc">Highest Due</option>
              <option value="total_desc">Highest Total</option>
            </select>
            <Button
              type="button"
              variant="outline"
              onClick={handleMobileExportCsv}
              className="min-h-[44px] shrink-0 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Download className="h-4 w-4 shrink-0" /> CSV
            </Button>
          </div>
        </div>

        {mobilePaginatedFees.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No fee records found.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
            {mobilePaginatedFees.map((row) => {
              const stu = studentById.get(row.studentId) || null;
              const canWhatsApp = Boolean(!showTrash && row.balance > 0 && (stu?.whatsappPhone || stu?.phone));
              return (
                <div
                  key={row.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      disabled={row.isUnlinkedStudent}
                      onClick={() => {
                        if (!row.studentId || row.isUnlinkedStudent) return;
                        const next = new URLSearchParams(searchParams);
                        next.set('profile', row.studentId);
                        setSearchParams(next, { replace: true });
                      }}
                      className={cn(
                        'flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group/stu',
                        row.isUnlinkedStudent && 'cursor-default'
                      )}
                      aria-label={`View profile of ${row.studentName}`}
                    >
                      <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
                        {(row.studentName || '?').charAt(0)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className={cn(
                            'font-bold text-slate-900 dark:text-white text-sm truncate transition-colors',
                            !row.isUnlinkedStudent && 'group-hover/stu:text-emerald-600 dark:group-hover/stu:text-emerald-400'
                          )}>
                            {row.studentName}
                          </p>
                          {row.isUnlinkedStudent && (
                            <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase rounded border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800">
                              Unlinked
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {row.className} {stu?.regNo ? `• ${stu.regNo}` : ''}
                        </p>
                      </div>
                    </button>
                    <span
                      className={cn(
                        'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                        row.status === 'paid' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
                        row.status === 'partial' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
                        row.status === 'pending' && !row.isOverdue && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
                        row.isOverdue && 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                      )}
                    >
                      {row.isOverdue ? 'Overdue' : row.status}
                    </span>
                  </div>

                  <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 border border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">
                          {row.periodDisplay || `${row.month} ${row.year}`}
                        </span>
                        {!showTrash && row.recordCount > 1 && (
                          <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                            {row.recordCount} heads
                          </span>
                        )}
                      </div>
                      {showTrash ? (
                        <span className="font-semibold text-slate-800 dark:text-slate-200 capitalize min-w-0 truncate block">
                          {row.feeType} Fee {row.concessionType && row.concessionType !== 'None' ? `(${row.concessionType})` : ''}
                        </span>
                      ) : (
                        renderHeadPills(row)
                      )}
                    </div>
                    <div className="grid grid-cols-2 min-[460px]:grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                      <div className="min-w-0">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                          Total
                        </span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 tabular-nums truncate block">
                          Rs {Number(row.totalFee || 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="min-w-0 text-right min-[460px]:text-center">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                          Paid
                        </span>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums truncate block">
                          Rs {Number(row.paid || 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="min-w-0 col-span-2 min-[460px]:col-span-1 flex items-center justify-between min-[460px]:block min-[460px]:text-right gap-2 pt-1 min-[460px]:pt-0 border-t border-slate-200/50 dark:border-slate-700/50 min-[460px]:border-t-0">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                          Balance
                        </span>
                        <span
                          className={cn(
                            'font-extrabold tabular-nums truncate block',
                            Number(row.balance || 0) > 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          )}
                        >
                          Rs {Number(row.balance || 0).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  {showTrash ? (
                    <Button
                      size="sm"
                      onClick={() => handleRestoreRecord(row.primaryRecord)}
                      className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="h-4 w-4 shrink-0" /> Restore Challan
                    </Button>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                      {row.balance > 0 ? (
                        <Button
                          size="sm"
                          onClick={() => openPaymentModal(row.primaryRecord)}
                          className="col-span-2 min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5"
                        >
                          <Receipt className="h-4 w-4 shrink-0" /> Collect
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openPaymentModal(row.primaryRecord)}
                          className="col-span-2 min-h-[44px] px-3 rounded-xl border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5"
                        >
                          <Receipt className="h-4 w-4 shrink-0" /> + Pay Other
                        </Button>
                      )}
                      {row.balance > 0 && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canWhatsApp}
                            title={
                              canWhatsApp
                                ? getWhatsAppActionLabel('Send fee reminder via')
                                : 'No phone number on file for this student/parent'
                            }
                            onClick={() =>
                              void openWhatsApp({
                                phone: stu?.whatsappPhone || stu?.phone || '',
                                message: buildWhatsAppReminderMessage(
                                  row.studentName,
                                  stu?.fatherName,
                                  row.balance,
                                  row.periodDisplay || `${row.month} ${row.year}`
                                ),
                                recipientName: row.studentName,
                                requirePhone: true,
                              })
                            }
                            className="min-h-[44px] px-3 rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45"
                          >
                            <MessageCircle className="h-4 w-4 shrink-0" /> WhatsApp
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canWhatsApp}
                            title={
                              canWhatsApp
                                ? 'Send SMS fee reminder fallback'
                                : 'No phone number on file for this student/parent'
                            }
                            onClick={() =>
                              void openSms({
                                phone: stu?.whatsappPhone || stu?.phone || '',
                                message: buildWhatsAppReminderMessage(
                                  row.studentName,
                                  stu?.fatherName,
                                  row.balance,
                                  row.periodDisplay || `${row.month} ${row.year}`
                                ),
                                recipientName: row.studentName,
                              })
                            }
                            className="min-h-[44px] px-3 rounded-xl border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45"
                          >
                            <MessageSquareText className="h-4 w-4 shrink-0" /> SMS
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setVoucherFee(row.primaryRecord);
                          setVoucherStudent(stu);
                          setIsVoucherOpen(true);
                        }}
                        className="min-h-[44px] px-3 rounded-xl border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <Printer className="h-4 w-4 shrink-0" /> Slip
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleTrashButtonClick(row)}
                        className="min-h-[44px] px-3 rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1.5"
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

        {mobileFilteredFees.length > mobilePageSize && (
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

      {/* Desktop DataTable (lg+) */}
      <div className="hidden lg:block min-w-0">
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder={showTrash ? 'Search trash...' : 'Search student, class, month, voucher...'}
          searchKeys={[
            'studentName',
            'regNo',
            'schoolId',
            'fatherName',
            'fatherCnic',
            'phone',
            'className',
            'allMonths',
            'allYears',
            'allFeeTypes',
            'allFeeTypeLabels',
            'allVoucherNos',
            'periodDisplay',
          ]}
          exportFilename={showTrash ? 'accountant_fees_trash' : 'accountant_fees_ledger'}
          pageSize={10}
          filters={[
            {
              key: 'status',
              label: 'Status',
              options: [
                { label: 'Paid', value: 'paid' },
                { label: 'Partial', value: 'partial' },
                { label: 'Pending', value: 'pending' },
                { label: 'Overdue', value: 'overdue' },
              ],
            },
            {
              key: 'classId',
              label: 'Class',
              options: classes.map((c) => ({
                label: `${c.name}${c.section ? ` (${c.section})` : ''}`,
                value: c.id,
              })),
            },
          ]}
        />
      </div>

      {/* Payment Processing Modal */}
      <AppModal
        isOpen={!!selectedFee}
        onClose={() => {
          setSelectedFee(null);
          setIsNewTypedCharge(false);
          setCollectTypeNotice(null);
        }}
        title="Collect Fee"
        subtitle={
          selectedFee
            ? `${selectedFee.studentName} • ${selectedFee.className} • ${selectedFee.month} ${selectedFee.year}`
            : ''
        }
        maxWidth="3xl"
      >
        {selectedFee && liveCollectBreakdown && (
          <form onSubmit={handleProcessPayment} noValidate className="space-y-4">
            {(() => {
              const numericPay = paymentAmount === '' ? 0 : Math.max(0, Number(paymentAmount) || 0);
              const excessToAdvance = !isNewTypedCharge ? Math.max(0, numericPay - netDueAfterCredit) : 0;
              const remainingAdvance = Math.max(0, studentAdvanceBalance - advanceApplied);
              const realBilledArrearsAmt =
                arrearsSummary.billedPendingBalance ?? arrearsSummary.arrearsAmount;
              const clearArrearsTarget = Math.max(netDueAfterCredit, realBilledArrearsAmt);
              const halfTarget = Math.max(0, Math.round(netDueAfterCredit / 2));
              const isTuitionHead = collectPaymentType === 'monthly';
              const activePaid = isNewTypedCharge ? 0 : resolveReceivedAmount(selectedFee);
              const isCurrentFullyPaid =
                !isNewTypedCharge &&
                sanitizeMoney(selectedFee.totalFee) > 0 &&
                activePaid >= sanitizeMoney(selectedFee.totalFee);
              const nextMonthSuggestion = getNextCalendarMonth(selectedFee.month, selectedFee.year);
              const stuAllFeesForModal = fees.filter(
                (f) => f.studentId === selectedFee.studentId && !f.isDeleted
              );
              const prevDueInvoices = getStudentPreviousDuesInvoices(
                stuAllFeesForModal,
                selectedFee.id
              );
              const selectedPrevRows = prevDueInvoices.filter((r) =>
                selectedPrevFeeIds.includes(r.fee.id)
              );
              const selectedPrevTotal = roundMoney(
                selectedPrevRows.reduce((sum, r) => sum + r.balance, 0)
              );
              const prevCashNum = prevDuesAmount === '' ? 0 : Math.max(0, Number(prevDuesAmount) || 0);
              let prevRemAlloc = prevCashNum;
              const prevAllocPreview = selectedPrevRows.map((r) => {
                const take = roundMoney(Math.min(prevRemAlloc, r.balance));
                prevRemAlloc = roundMoney(Math.max(0, prevRemAlloc - take));
                return { ...r, willApply: take };
              });
              const COLLECT_MONTHS = [
                'January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December',
              ];

              return (
                <>
                  {/* 3-Mode Collector Switcher: Current Month | Advance Fee | Previous Dues */}
                  <div
                    role="tablist"
                    aria-label="Fee collection mode"
                    className="flex overflow-x-auto sm:grid sm:grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={collectMode === 'current'}
                      onClick={() => setCollectMode('current')}
                      className={cn(
                        'min-h-[44px] sm:min-h-[40px] shrink-0 px-3 sm:px-2 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap',
                        collectMode === 'current'
                          ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      )}
                    >
                      Current Month
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={collectMode === 'advance'}
                      onClick={() => setCollectMode('advance')}
                      className={cn(
                        'min-h-[44px] sm:min-h-[40px] shrink-0 px-3 sm:px-2 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap',
                        collectMode === 'advance'
                          ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      )}
                    >
                      Advance Fee
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={collectMode === 'previous_dues'}
                      onClick={() => setCollectMode('previous_dues')}
                      className={cn(
                        'min-h-[44px] sm:min-h-[40px] shrink-0 px-3 sm:px-2 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap',
                        collectMode === 'previous_dues'
                          ? 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      )}
                    >
                      <span>Previous Dues</span>
                      {prevDueInvoices.length > 0 && (
                        <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 text-[10px] font-extrabold tabular-nums">
                          {prevDueInvoices.length}
                        </span>
                      )}
                    </button>
                  </div>

                  {collectMode === 'advance' ? (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
                      <div className="lg:col-span-7 p-4 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-800/70 space-y-3 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-indigo-800 dark:text-indigo-300">
                            Advance Fee
                          </h3>
                          {studentAdvanceBalance > 0 && (
                            <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 tabular-nums whitespace-nowrap">
                              Wallet: {formatRs(studentAdvanceBalance)}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="min-w-0">
                            <label htmlFor="adv-target-month" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1">
                              Target Month *
                            </label>
                            <select
                              id="adv-target-month"
                              value={advanceTargetMonth}
                              onChange={(e) => setAdvanceTargetMonth(e.target.value)}
                              className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                              {COLLECT_MONTHS.map((m) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </select>
                          </div>
                          <div className="min-w-0">
                            <label htmlFor="adv-target-year" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1">
                              Target Year *
                            </label>
                            <input
                              id="adv-target-year"
                              type="number"
                              min={2020}
                              max={2100}
                              required
                              value={advanceTargetYear}
                              onChange={(e) => setAdvanceTargetYear(e.target.value)}
                              className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="adv-note" className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1">
                            Note
                          </label>
                          <input
                            id="adv-note"
                            type="text"
                            value={advanceNote}
                            onChange={(e) => setAdvanceNote(e.target.value)}
                            placeholder="Optional note"
                            className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                        <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                          Auto-applied to <strong>{advanceTargetMonth} {advanceTargetYear}</strong> challan.
                        </p>
                      </div>

                      <div className="lg:col-span-5 p-4 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3 min-w-0">
                        <div>
                          <label htmlFor="adv-amount" className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1">
                            Advance Amount (Rs) *
                          </label>
                          <input
                            id="adv-amount"
                            type="number"
                            required
                            min={1}
                            max={MAX_FEE_AMOUNT}
                            value={advanceAmount}
                            onChange={(e) => setAdvanceAmount(e.target.value === '' ? '' : Number(e.target.value))}
                            className="w-full min-h-[48px] rounded-xl bg-white dark:bg-slate-900 border-2 border-indigo-500/50 px-3 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                        <div>
                          <label htmlFor="adv-payment-date" className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1">
                            Payment Date *
                          </label>
                          <input
                            id="adv-payment-date"
                            type="date"
                            required
                            max={todayLocalYmd()}
                            value={paymentDate}
                            onChange={(e) => setPaymentDate(e.target.value)}
                            className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                          {paymentDate && paymentDate.trim().slice(0, 10) > todayLocalYmd() && (
                            <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                              Payment date cannot be in the future.
                            </p>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {(['cash', 'bank'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={paymentMethod === m}
                              onClick={() => setPaymentMethod(m)}
                              className={cn(
                                'min-h-[44px] px-2 rounded-xl border text-xs font-bold transition-colors whitespace-nowrap',
                                paymentMethod === m
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-700'
                              )}
                            >
                              {m === 'cash' ? 'Cash Box' : 'Bank Deposit'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : collectMode === 'previous_dues' ? (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
                      <div className="lg:col-span-7 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-3 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                            Previous Dues (Oldest First)
                          </h3>
                          {prevDueInvoices.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const allSel = prevDueInvoices.every((r) => selectedPrevFeeIds.includes(r.fee.id));
                                const nextIds = allSel ? [] : prevDueInvoices.map((r) => r.fee.id);
                                setSelectedPrevFeeIds(nextIds);
                                setPrevDuesAmount(
                                  allSel ? '' : roundMoney(prevDueInvoices.reduce((s, r) => s + r.balance, 0))
                                );
                              }}
                              className="min-h-[32px] px-2 text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:underline"
                            >
                              {prevDueInvoices.every((r) => selectedPrevFeeIds.includes(r.fee.id)) ? 'Clear All' : 'Select All'}
                            </button>
                          )}
                        </div>
                        {prevDueInvoices.length === 0 ? (
                          <div className="p-6 text-center rounded-xl border border-dashed border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                            No unpaid previous dues.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {prevDueInvoices.map((row) => {
                              const checked = selectedPrevFeeIds.includes(row.fee.id);
                              const preview = prevAllocPreview.find((p) => p.fee.id === row.fee.id);
                              return (
                                <label
                                  key={row.fee.id}
                                  className={cn(
                                    'flex items-start justify-between gap-3 p-3 rounded-xl border cursor-pointer text-xs transition-colors min-w-0',
                                    checked
                                      ? 'border-amber-400 dark:border-amber-700 bg-amber-50/60 dark:bg-amber-950/25'
                                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-800/30'
                                  )}
                                >
                                  <div className="flex items-start gap-2.5 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => {
                                        const nextIds = checked
                                          ? selectedPrevFeeIds.filter((id) => id !== row.fee.id)
                                          : [...selectedPrevFeeIds, row.fee.id];
                                        setSelectedPrevFeeIds(nextIds);
                                        const sum = prevDueInvoices
                                          .filter((r) => nextIds.includes(r.fee.id))
                                          .reduce((s, r) => s + r.balance, 0);
                                        setPrevDuesAmount(sum > 0 ? roundMoney(sum) : '');
                                      }}
                                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500 shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <p className="font-bold text-slate-900 dark:text-white truncate">
                                        {row.fee.month} {row.fee.year} &middot; {FEE_HEAD_LABELS[normalizeCollectFeeType(row.fee.feeType)]}
                                      </p>
                                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                        {formatRs(row.historicalTotal)}
                                        {row.lateFine > 0 ? ` (+${formatRs(row.lateFine)} fine)` : ''}
                                        {' · '}Paid {formatRs(row.paid)}
                                      </p>
                                      {checked && preview && preview.willApply > 0 && (
                                        <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
                                          Allocates: {formatRs(preview.willApply)}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  <span className="font-extrabold text-rose-600 dark:text-rose-400 tabular-nums shrink-0 whitespace-nowrap">
                                    {formatRs(row.balance)}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="lg:col-span-5 p-4 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3 min-w-0">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="text-slate-600 dark:text-slate-300 font-semibold">Selected Total</span>
                          <span className="font-extrabold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">{formatRs(selectedPrevTotal)}</span>
                        </div>
                        <div>
                          <label htmlFor="prev-dues-amount" className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1">
                            Amount Received (Rs) *
                          </label>
                          <input
                            id="prev-dues-amount"
                            type="number"
                            required
                            min={1}
                            max={MAX_FEE_AMOUNT}
                            value={prevDuesAmount}
                            onChange={(e) => setPrevDuesAmount(e.target.value === '' ? '' : Number(e.target.value))}
                            className="w-full min-h-[48px] rounded-xl bg-white dark:bg-slate-900 border-2 border-amber-500/50 px-3 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                          />
                          {prevRemAlloc > 0 && (
                            <p className="mt-1.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                              Excess &rarr; Advance: +{formatRs(prevRemAlloc)}
                            </p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="prev-payment-date" className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1">
                            Payment Date *
                          </label>
                          <input
                            id="prev-payment-date"
                            type="date"
                            required
                            max={todayLocalYmd()}
                            value={paymentDate}
                            onChange={(e) => setPaymentDate(e.target.value)}
                            className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                          {paymentDate && paymentDate.trim().slice(0, 10) > todayLocalYmd() && (
                            <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                              Payment date cannot be in the future.
                            </p>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {(['cash', 'bank'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={paymentMethod === m}
                              onClick={() => setPaymentMethod(m)}
                              className={cn(
                                'min-h-[44px] px-2 rounded-xl border text-xs font-bold transition-colors whitespace-nowrap',
                                paymentMethod === m
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-700'
                              )}
                            >
                              {m === 'cash' ? 'Cash Box' : 'Bank Deposit'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
                    {/* Left Column */}
                    <div className="lg:col-span-7 space-y-3.5 min-w-0">
                      {isCurrentFullyPaid && (
                        <div className="p-3 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50/80 dark:bg-emerald-950/35 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-emerald-900 dark:text-emerald-200">
                            {selectedFee.month} {selectedFee.year} is already paid.
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              setAdvanceTargetMonth(nextMonthSuggestion.month);
                              setAdvanceTargetYear(nextMonthSuggestion.year);
                              setCollectMode('advance');
                            }}
                            className="min-h-[44px] sm:min-h-[36px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shrink-0 whitespace-nowrap"
                          >
                            Advance ({nextMonthSuggestion.month}) &rarr;
                          </Button>
                        </div>
                      )}
                      {/* Fee Head */}
                      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-2.5 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            Fee Head
                          </h3>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                              isNewTypedCharge
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            )}
                          >
                            {isNewTypedCharge ? 'New Entry' : 'Existing Challan'}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className={cn('min-w-0', !isNewTypedCharge && 'sm:col-span-2')}>
                            <label
                              htmlFor="collect-payment-type"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Payment Type *
                            </label>
                            <select
                              id="collect-payment-type"
                              value={collectPaymentType}
                              onChange={(e) =>
                                handleCollectPaymentTypeChange(
                                  e.target.value as CollectPaymentType
                                )
                              }
                              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            >
                              {(['monthly', 'annual', 'admission', 'other'] as const).map((headKey) => {
                                const info = collectHeadStatusMap[headKey];
                                const statusTag =
                                  info.unpaidCount > 0
                                    ? `Due Rs ${info.dueTotal.toLocaleString()}${info.unpaidCount > 1 ? ` • ${info.unpaidCount} open` : ''}`
                                    : info.isPaidAll
                                      ? 'Paid'
                                      : 'Not Billed';
                                return (
                                  <option key={headKey} value={headKey}>
                                    {FEE_HEAD_FULL_LABELS[headKey]} — {statusTag}
                                  </option>
                                );
                              })}
                            </select>
                            {(() => {
                              const selectedCycleMonth = selectedFee.month || effectiveCycle.month;
                              const selectedCycleYear = String(selectedFee.year || effectiveCycle.year);
                              const isAnnualActive = isAnnualChargeActiveForCycle(
                                launchConfig,
                                selectedCycleMonth,
                                selectedCycleYear
                              );
                              const isOtherActive = isOtherChargeActiveForCycle(
                                launchConfig,
                                selectedCycleMonth,
                                selectedCycleYear
                              );
                              if (isAnnualActive && isOtherActive) return null;
                              return (
                                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                                  {!isAnnualActive && (
                                    <span>
                                      Annual:{' '}
                                      <strong className="font-semibold text-amber-700 dark:text-amber-400">
                                        {launchConfig.annualCharges.enabled
                                          ? formatScheduledChargeStatus(launchConfig.annualCharges)
                                          : 'Inactive (schedule in Settings)'}
                                      </strong>
                                    </span>
                                  )}
                                  {!isOtherActive && (
                                    <span>
                                      Other:{' '}
                                      <strong className="font-semibold text-amber-700 dark:text-amber-400">
                                        {launchConfig.otherCharges.enabled
                                          ? formatScheduledChargeStatus(launchConfig.otherCharges)
                                          : 'Inactive (schedule in Settings)'}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                            {(() => {
                              const openHeads = FEE_HEAD_ORDER.filter(
                                (k) => collectHeadStatusMap[k].unpaidCount > 0
                              );
                              if (openHeads.length <= 1) return null;
                              const combinedDue = openHeads.reduce(
                                (s, k) => s + collectHeadStatusMap[k].dueTotal,
                                0
                              );
                              return (
                                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                  {openHeads.length} open heads:{' '}
                                  <strong className="text-rose-600 dark:text-rose-400">
                                    Rs {combinedDue.toLocaleString()}
                                  </strong>
                                </p>
                              );
                            })()}
                          </div>

                          {isNewTypedCharge && (
                            <div className="min-w-0">
                              <label
                                htmlFor="collect-custom-base"
                                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                              >
                                Charge Amount (Rs) *
                              </label>
                              <input
                                id="collect-custom-base"
                                type="number"
                                min={1}
                                max={MAX_FEE_AMOUNT}
                                required
                                value={collectCustomBaseFee}
                                onChange={(e) =>
                                  setCollectCustomBaseFee(
                                    e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0)
                                  )
                                }
                                placeholder="3000"
                                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                            </div>
                          )}
                        </div>

                        {isNewTypedCharge && (
                          <div>
                            <label
                              htmlFor="collect-charge-note"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Note
                            </label>
                            <input
                              id="collect-charge-note"
                              type="text"
                              value={collectNote}
                              onChange={(e) => setCollectNote(e.target.value)}
                              placeholder="Optional note"
                              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            />
                          </div>
                        )}

                        {collectTypeNotice && (
                          <div
                            className={cn(
                              'p-2.5 rounded-lg border text-[11px] font-medium',
                              collectTypeNotice.tone === 'warning'
                                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                                : 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200'
                            )}
                          >
                            {collectTypeNotice.text}
                          </div>
                        )}
                      </div>

                      {/* Breakdown */}
                      <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-slate-200/70 dark:border-slate-700/70">
                          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            Breakdown
                          </h3>
                          <Link
                            to={`/${roleBasePath}/student-ledger/${encodeURIComponent(selectedFee.studentId)}`}
                            onClick={() => setSelectedFee(null)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
                          >
                            <span>Ledger</span>
                            <ArrowRight className="h-3 w-3 shrink-0" />
                          </Link>
                        </div>
                        <div className="flex flex-wrap justify-between gap-2 text-slate-700 dark:text-slate-200">
                          <span className="text-slate-500 dark:text-slate-400">
                            {collectPaymentType === 'annual'
                              ? 'Annual Fee:'
                              : collectPaymentType === 'admission'
                                ? 'Admission Fee:'
                                : collectPaymentType === 'other'
                                  ? 'Other Charges:'
                                  : 'Tuition Fee:'}
                          </span>
                          <span className="font-semibold tabular-nums whitespace-nowrap">
                            Rs {liveCollectBreakdown.baseFee.toLocaleString()}
                          </span>
                        </div>
                        {liveCollectBreakdown.concessionAmount > 0 && (
                          <div className="flex flex-wrap justify-between gap-2 text-emerald-600 dark:text-emerald-400">
                            <span>Discount ({selectedDiscountPolicy}):</span>
                            <span className="tabular-nums whitespace-nowrap">
                              - Rs {liveCollectBreakdown.concessionAmount.toLocaleString()}
                            </span>
                          </div>
                        )}
                        {lateFineInput > 0 && (
                          <div className="flex flex-wrap justify-between gap-2 text-rose-600 dark:text-rose-400">
                            <span>Late Fine:</span>
                            <span className="tabular-nums whitespace-nowrap">
                              + Rs {lateFineInput.toLocaleString()}
                            </span>
                          </div>
                        )}
                        {activePaid > 0 && (
                          <div className="flex flex-wrap justify-between gap-2 text-emerald-600 dark:text-emerald-400">
                            <span>Paid:</span>
                            <span className="tabular-nums whitespace-nowrap">
                              - Rs {activePaid.toLocaleString()}
                            </span>
                          </div>
                        )}
                        {!isNewTypedCharge && advanceApplied > 0 && (
                          <div className="flex flex-wrap justify-between gap-2 text-indigo-600 dark:text-indigo-400">
                            <span>Advance Credit:</span>
                            <span className="tabular-nums whitespace-nowrap">
                              - Rs {advanceApplied.toLocaleString()}
                            </span>
                          </div>
                        )}
                        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 dark:border-slate-700 pt-1.5 font-extrabold text-slate-900 dark:text-white">
                          <span>
                            {!isNewTypedCharge && advanceApplied > 0
                              ? 'Net Due:'
                              : 'Payable:'}
                          </span>
                          <span className="text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap text-sm">
                            Rs {(!isNewTypedCharge && advanceApplied > 0 ? netDueAfterCredit : liveCollectBreakdown.balance).toLocaleString()}
                          </span>
                        </div>
                      </div>

                      {/* Adjustments */}
                      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-3 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            Adjustments
                          </h3>
                          {!canWaiveFee && (
                            <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                              Requires fees.waive
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="min-w-0">
                            <label
                              htmlFor="collect-discount-policy"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Discount{(!isTuitionHead || isNewTypedCharge) ? ' (Tuition)' : ''}
                            </label>
                            <select
                              id="collect-discount-policy"
                              disabled={!isTuitionHead || isNewTypedCharge || !canWaiveFee}
                              value={isTuitionHead && !isNewTypedCharge ? selectedDiscountPolicy : 'None'}
                              onChange={(e) => handleDiscountPolicyChange(e.target.value)}
                              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            >
                              {DISCOUNT_POLICIES.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="min-w-0">
                            <label
                              htmlFor="collect-late-fine"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Late Fine {isFineSuggested ? '(Past Due)' : ''}
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="collect-late-fine"
                                type="number"
                                min={0}
                                disabled={!canWaiveFee || !isTuitionHead}
                                value={lateFineInput}
                                onChange={(e) => {
                                  setIsFineWaived(false);
                                  setLateFineInput(Number(e.target.value) || 0);
                                }}
                                className="w-full min-w-0 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                disabled={!canWaiveFee || !isTuitionHead}
                                onClick={handleToggleWaiveFine}
                                className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 shrink-0 disabled:opacity-50 whitespace-nowrap"
                              >
                                {isFineWaived ? 'Re-Apply' : 'Waive'}
                              </Button>
                            </div>
                          </div>
                        </div>

                        {concessionAvailable && isTuitionHead && !isNewTypedCharge && (
                          <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                            <span>{concessionAvailable.reason}</span>
                          </div>
                        )}

                        {!isNewTypedCharge && studentAdvanceBalance > 0 && (
                          <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-indigo-800 dark:text-indigo-200">
                            <div className="flex items-center gap-2 min-w-0">
                              <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                              <span className="tabular-nums truncate">
                                Credit: <strong>Rs {studentAdvanceBalance.toLocaleString()}</strong> (Left: <strong>Rs {remainingAdvance.toLocaleString()}</strong>)
                              </span>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant={useAdvanceCredit ? 'default' : 'outline'}
                              onClick={() => setUseAdvanceCredit((prev) => !prev)}
                              className="min-h-[44px] sm:min-h-[34px] w-full sm:w-auto px-3 text-xs font-semibold rounded-xl shrink-0"
                            >
                              {useAdvanceCredit ? 'Applied' : 'Apply Credit'}
                            </Button>
                          </div>
                        )}

                        {!isNewTypedCharge &&
                          isTuitionHead &&
                          ((arrearsSummary.billedMonths?.length ?? 0) > 0 ||
                            (arrearsSummary.unbilledMonthsCount ?? 0) > 0) && (
                          <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 space-y-0.5">
                            {(arrearsSummary.billedMonths?.length ?? 0) > 0 && (
                              <p className="font-bold tabular-nums">
                                Arrears: Rs {(arrearsSummary.billedPendingBalance ?? 0).toLocaleString()} ({arrearsSummary.billedMonths?.length} mo)
                              </p>
                            )}
                            {(arrearsSummary.unbilledMonthsCount ?? 0) > 0 && (
                              <p className="text-[11px] font-medium opacity-90 tabular-nums">
                                Unbilled est.: Rs {(arrearsSummary.unbilledArrearsAmount ?? 0).toLocaleString()} ({arrearsSummary.unbilledMonthsCount} mo)
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Right Column: Payment */}
                    <div className="lg:col-span-5 p-4 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3.5 min-w-0">
                      <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                        Payment
                      </h3>

                      <div>
                        <label
                          htmlFor="collect-payment-amount"
                          className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1.5"
                        >
                          Amount Received (Rs) *
                        </label>
                        <input
                          id="collect-payment-amount"
                          ref={paymentInputRef}
                          required
                          type="number"
                          min={!isNewTypedCharge && advanceApplied > 0 ? 0 : 1}
                          max={MAX_FEE_AMOUNT}
                          value={paymentAmount}
                          onChange={(e) => setPaymentAmount(e.target.value === '' ? '' : parseFloat(e.target.value))}
                          className="w-full min-h-[50px] rounded-xl bg-white dark:bg-slate-900 border-2 border-emerald-500/50 dark:border-emerald-600/60 px-3.5 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <button
                            type="button"
                            onClick={() => setPaymentAmount(netDueAfterCredit)}
                            className={cn(
                              'px-3 py-1.5 min-h-[40px] sm:min-h-[36px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
                              Number(paymentAmount) === netDueAfterCredit
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                            )}
                          >
                            Full (Rs {netDueAfterCredit.toLocaleString()})
                          </button>
                          <button
                            type="button"
                            onClick={() => setPaymentAmount(halfTarget)}
                            className={cn(
                              'px-3 py-1.5 min-h-[40px] sm:min-h-[36px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
                              Number(paymentAmount) === halfTarget && halfTarget !== netDueAfterCredit
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                            )}
                          >
                            Half (Rs {halfTarget.toLocaleString()})
                          </button>
                          {!isNewTypedCharge && isTuitionHead && realBilledArrearsAmt > 0 && (
                            <button
                              type="button"
                              onClick={() => setPaymentAmount(clearArrearsTarget)}
                              className={cn(
                                'px-3 py-1.5 min-h-[40px] sm:min-h-[36px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
                                Number(paymentAmount) === clearArrearsTarget && clearArrearsTarget > netDueAfterCredit
                                  ? 'bg-amber-600 text-white border-amber-600'
                                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-900/60'
                              )}
                            >
                              Clear Arrears (Rs {clearArrearsTarget.toLocaleString()})
                            </button>
                          )}
                        </div>
                        {excessToAdvance > 0 && (
                          <p className="mt-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5 tabular-nums">
                            <Wallet className="h-3.5 w-3.5 shrink-0" />
                            Excess &rarr; Advance: +Rs {excessToAdvance.toLocaleString()}
                          </p>
                        )}
                      </div>

                      <div>
                        <label
                          htmlFor="collect-payment-date"
                          className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1.5"
                        >
                          Payment Date *
                        </label>
                        <input
                          id="collect-payment-date"
                          type="date"
                          required
                          max={todayLocalYmd()}
                          value={paymentDate}
                          onChange={(e) => setPaymentDate(e.target.value)}
                          className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        {paymentDate && paymentDate.trim().slice(0, 10) > todayLocalYmd() && (
                          <p role="alert" className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                            Payment date cannot be in the future.
                          </p>
                        )}
                      </div>

                      <div>
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1.5">
                          Wallet *
                        </span>
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              { value: 'cash', label: 'Cash Box' },
                              { value: 'bank', label: 'Bank Deposit' },
                            ] as const
                          ).map((opt) => {
                            const active = paymentMethod === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setPaymentMethod(opt.value)}
                                className={cn(
                                  'min-h-[44px] px-3 py-2 rounded-xl border text-center transition-all text-xs font-bold whitespace-nowrap',
                                  active
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-700'
                                )}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                  )}

                  {/* Full-Width Unclipped Sticky Action Footer */}
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-700 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSelectedFee(null);
                        setCollectMode('current');
                        setIsNewTypedCharge(false);
                        setCollectTypeNotice(null);
                      }}
                      className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                    >
                      Cancel
                    </Button>
                    <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                      <Button
                        type="button"
                        disabled={
                          isSubmitting ||
                          (collectMode === 'current' && isCurrentFullyPaid) ||
                          (collectMode === 'previous_dues' && selectedPrevRows.length === 0)
                        }
                        onClick={() => {
                          if (collectMode === 'advance') {
                            void handleSubmitAdvanceFee(true);
                          } else if (collectMode === 'previous_dues') {
                            void handleSubmitPreviousDues(true);
                          } else {
                            void submitPayment(true);
                          }
                        }}
                        className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
                      >
                        <Printer className="h-4 w-4 shrink-0" />
                        <span>{isSubmitting ? 'Recording...' : 'Confirm & Print'}</span>
                      </Button>
                      <Button
                        type="submit"
                        disabled={
                          isSubmitting ||
                          (collectMode === 'current' && isCurrentFullyPaid) ||
                          (collectMode === 'previous_dues' && selectedPrevRows.length === 0)
                        }
                        className="min-h-[44px] w-full sm:w-auto px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
                      >
                        <Receipt className="h-4 w-4 shrink-0" />
                        <span>
                          {isSubmitting
                            ? 'Saving...'
                            : collectMode === 'advance'
                              ? 'Confirm Advance'
                              : collectMode === 'previous_dues'
                                ? 'Allocate Arrears'
                                : 'Confirm Receipt'}
                        </span>
                      </Button>
                    </div>
                  </div>
                </>
              );
            })()}
          </form>
        )}
      </AppModal>

      {/* Post-Payment Receipt Success Modal */}
      <AppModal
        isOpen={!!receiptSuccess}
        onClose={() => setReceiptSuccess(null)}
        title="Receipt Confirmed"
        subtitle={receiptSuccess ? receiptSuccess.receiptNo : ''}
        maxWidth="lg"
      >
        {receiptSuccess && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-start sm:items-center gap-3">
              <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-emerald-900 dark:text-emerald-200 tabular-nums">
                  Rs {receiptSuccess.amountCollected.toLocaleString()} ({receiptSuccess.method.toUpperCase()})
                </p>
                <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5 tabular-nums">
                  {receiptSuccess.fee.studentName} &bull; Due: Rs {receiptSuccess.fee.balance.toLocaleString()}
                  {receiptSuccess.advanceCreated > 0
                    ? ` • Adv: Rs ${receiptSuccess.advanceCreated.toLocaleString()}`
                    : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={isSharingPdf}
                onClick={() => void handleSharePostPaymentPdf(receiptSuccess)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-bold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 flex items-center justify-center gap-1.5"
              >
                <Share2 className="h-4 w-4 shrink-0" />
                {isSharingPdf ? 'Preparing...' : 'Share PDF'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setVoucherFee(receiptSuccess.fee);
                  setVoucherStudent(receiptSuccess.student || null);
                  setReceiptSuccess(null);
                  setIsVoucherOpen(true);
                }}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-bold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
              >
                <Printer className="h-4 w-4 shrink-0" /> Print Slip
              </Button>
              {(receiptSuccess.student?.whatsappPhone || receiptSuccess.student?.phone) && (
                <Button
                  type="button"
                  title={getWhatsAppActionLabel('Send fee receipt via')}
                  onClick={() => {
                    const msg = `Assalam-o-Alaikum, Fee Receipt ${receiptSuccess.receiptNo}: Received Rs ${receiptSuccess.amountCollected.toLocaleString()} for ${receiptSuccess.fee.studentName} (${receiptSuccess.fee.month} ${receiptSuccess.fee.year}). Remaining Balance: Rs ${receiptSuccess.fee.balance.toLocaleString()}. Thank you - BLS Accounts`;
                    void openWhatsApp({
                      phone: receiptSuccess.student?.whatsappPhone || receiptSuccess.student?.phone,
                      message: msg,
                      recipientName: receiptSuccess.fee.studentName,
                      requirePhone: true,
                    });
                  }}
                  className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" /> WhatsApp
                </Button>
              )}
              <Button
                type="button"
                onClick={() => setReceiptSuccess(null)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold flex items-center justify-center"
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Bulk Challans Modal */}
      <AppModal
        isOpen={isBulkOpen}
        onClose={() => setIsBulkOpen(false)}
        title="Bulk Challans"
        maxWidth="lg"
      >
        <form onSubmit={handleBulkClassGenerate} className="space-y-4">
          <div>
            <label
              htmlFor="bulk-class-scope"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
            >
              Class Scope
            </label>
            <select
              id="bulk-class-scope"
              value={bulkClassId}
              onChange={(e) => setBulkClassId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="__ALL__">All Classes ({classes.length})</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} - {c.section} (Rs {(c.defaultMonthlyFee ?? 2500).toLocaleString()})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Quick Cycle
              </span>
              {suggestedCycle.isAdvanceWindow && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 whitespace-nowrap">
                  25th+ Advance Window
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {upcomingCycles.map((cycle) => {
                const isSelected =
                  bulkMonth.toLowerCase() === cycle.month.toLowerCase() &&
                  String(bulkYear) === cycle.year;
                return (
                  <button
                    key={cycle.label}
                    type="button"
                    onClick={() => {
                      setBulkMonth(cycle.month);
                      setBulkYear(cycle.year);
                    }}
                    className={cn(
                      'min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap',
                      isSelected
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                    )}
                  >
                    {cycle.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="bulk-month-select"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                Month
              </label>
              <select
                id="bulk-month-select"
                value={bulkMonth}
                onChange={(e) => setBulkMonth(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {MONTH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="bulk-year-select"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                Year
              </label>
              <select
                id="bulk-year-select"
                value={bulkYear}
                onChange={(e) => setBulkYear(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {yearOptions.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="bulk-default-fee"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                Fallback Fee
              </label>
              <input
                id="bulk-default-fee"
                type="number"
                required
                min={0}
                value={bulkDefaultFee}
                onChange={(e) => setBulkDefaultFee(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="bulk-custom-due-date"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Due Date Override <span className="font-normal text-slate-500 dark:text-slate-400">(optional)</span>
              </label>
              {bulkCustomDueDate && (
                <button
                  type="button"
                  onClick={() => setBulkCustomDueDate('')}
                  className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  Use Default (8th)
                </button>
              )}
            </div>
            <input
              id="bulk-custom-due-date"
              type="date"
              value={bulkCustomDueDate}
              onChange={(e) => setBulkCustomDueDate(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {bulkCustomDueDate
                ? `Custom due date active: ${bulkCustomDueDate}`
                : `Default: 8th of ${bulkMonth} (or class rule)`}
            </p>
          </div>

          <div className="space-y-2">
            <label
              className={cn(
                'flex items-center justify-between gap-2.5 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200',
                bulkAnnualActiveForCycle ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'
              )}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={bulkAnnualActiveForCycle ? bulkIncludeAnnual : false}
                  disabled={!bulkAnnualActiveForCycle}
                  onChange={(e) => setBulkIncludeAnnual(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0 disabled:cursor-not-allowed"
                />
                <span className="truncate">Include Annual Charges (once/yr)</span>
              </span>
              {!bulkAnnualActiveForCycle && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                  {formatScheduledChargeStatus(launchConfig.annualCharges)}
                </span>
              )}
            </label>
            <label
              className={cn(
                'flex items-center justify-between gap-2.5 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200',
                bulkOtherActiveForCycle ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'
              )}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <input
                  type="checkbox"
                  checked={bulkOtherActiveForCycle ? bulkIncludeOther : false}
                  disabled={!bulkOtherActiveForCycle}
                  onChange={(e) => setBulkIncludeOther(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0 disabled:cursor-not-allowed"
                />
                <span className="truncate">Include Other Charges (this cycle)</span>
              </span>
              {!bulkOtherActiveForCycle && (
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
                  {formatScheduledChargeStatus(launchConfig.otherCharges)}
                </span>
              )}
            </label>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1 text-xs tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-600 dark:text-slate-300">
                To Generate:{' '}
                <strong className={cn(bulkScopeStats.needGenerationCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>
                  {bulkScopeStats.needGenerationCount}
                </strong>{' '}
                <span className="text-slate-500 dark:text-slate-400">/ {bulkScopeStats.scopedStudentsCount}</span>
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                Unpaid:{' '}
                <strong className="text-indigo-600 dark:text-indigo-400">{bulkScopeStats.readyToPrintCount}</strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Est. Total:{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  Rs. {bulkScopeStats.estimatedTotal.toLocaleString()}
                </strong>
                {bulkScopeStats.estimatedAdvanceCredit > 0 && (
                  <span className="ml-1.5 text-indigo-600 dark:text-indigo-400 font-semibold">
                    (-Rs. {bulkScopeStats.estimatedAdvanceCredit.toLocaleString()} adv)
                  </span>
                )}
              </span>
              {(effectiveBulkIncludeAnnual || effectiveBulkIncludeOther) && (
                <span>
                  {effectiveBulkIncludeAnnual ? `Annual: ${bulkScopeStats.annualToBillCount}/${bulkScopeStats.annualSkippedCount} skip` : ''}
                  {effectiveBulkIncludeAnnual && effectiveBulkIncludeOther ? ' • ' : ''}
                  {effectiveBulkIncludeOther ? `Other: ${bulkScopeStats.otherToBillCount}/${bulkScopeStats.otherSkippedCount} skip` : ''}
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleBatchPrintClassChallans}
                className="min-h-[44px] flex-1 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="h-4 w-4 shrink-0" /> Print Unpaid ({bulkScopeStats.readyToPrintCount})
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleBatchDownloadPythonPdf()}
                className="min-h-[44px] flex-1 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <FileDown className="h-4 w-4 shrink-0" /> A4 PDF
              </Button>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2 border-t border-slate-100/80 dark:border-slate-800/80">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsBulkOpen(false)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold whitespace-nowrap"
              >
                {isSubmitting ? 'Generating...' : 'Generate'}
              </Button>
              <Button
                type="button"
                disabled={isSubmitting}
                onClick={() => runBulkGeneration(true)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="h-4 w-4 shrink-0" />
                {isSubmitting ? 'Working...' : 'Generate & Print'}
              </Button>
            </div>
          </div>
        </form>
      </AppModal>

      {/* Family Fee Collection Modal */}
      <AppModal
        isOpen={isFamilyOpen}
        onClose={() => {
          setActiveFamilyBundle(null);
          setIsFamilyOpen(false);
        }}
        title="Family Collection"
        maxWidth="lg"
      >
        {activeFamilyBundle ? (
          <form onSubmit={handleConfirmFamilyBundlePayment} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs">
              <p className="font-bold text-indigo-900 dark:text-indigo-200 min-w-0 truncate">
                {activeFamilyBundle.guardianName}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setActiveFamilyBundle(null)}
                className="min-h-[44px] w-full sm:w-auto px-3.5 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200"
              >
                &larr; Families
              </Button>
            </div>

            {/* Step 2 Wallet Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">Wallet:</span>
              <div className="grid grid-cols-2 gap-2 w-full sm:w-auto">
                <Button
                  type="button"
                  size="sm"
                  aria-pressed={familyPaymentMethod === 'cash'}
                  variant={familyPaymentMethod === 'cash' ? 'default' : 'outline'}
                  onClick={() => setFamilyPaymentMethod('cash')}
                  className="min-h-[44px] px-3.5 text-xs font-semibold rounded-xl whitespace-nowrap"
                >
                  Cash Box
                </Button>
                <Button
                  type="button"
                  size="sm"
                  aria-pressed={familyPaymentMethod === 'bank'}
                  variant={familyPaymentMethod === 'bank' ? 'default' : 'outline'}
                  onClick={() => setFamilyPaymentMethod('bank')}
                  className="min-h-[44px] px-3.5 text-xs font-semibold rounded-xl whitespace-nowrap"
                >
                  Bank Deposit
                </Button>
              </div>
            </div>

            <div className="space-y-2.5">
              {activeFamilyBundle.rows.map((r, idx) => {
                const priorFine = Math.max(0, Number(r.fee.lateFine) || 0);
                const baseDueExclFine = Math.max(0, (r.fee.totalFee || 0) - priorFine - resolveReceivedAmount(r.fee));
                const totalRowDue = baseDueExclFine + (Number(r.lateFine) || 0);
                const payInputId = `fam-pay-${r.fee.id}`;
                const fineInputId = `fam-fine-${r.fee.id}`;
                return (
                  <div
                    key={r.fee.id}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end text-xs"
                  >
                    <div className="sm:col-span-5 min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white truncate">{r.fee.studentName}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {r.fee.month} {r.fee.year}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 mt-1 tabular-nums">
                        Rs {baseDueExclFine.toLocaleString()} + {Number(r.lateFine) || 0} ={' '}
                        <span className="text-rose-600 dark:text-rose-400 font-bold whitespace-nowrap">
                          Rs {totalRowDue.toLocaleString()}
                        </span>
                      </p>
                    </div>
                    <div className="sm:col-span-4 min-w-0">
                      <label htmlFor={payInputId} className="text-[11px] font-bold text-slate-600 dark:text-slate-300 block mb-1">
                        Pay (Rs)
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id={payInputId}
                          type="number"
                          min={0}
                          value={r.payAmount}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setActiveFamilyBundle((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    rows: prev.rows.map((row, i) => (i === idx ? { ...row, payAmount: val } : row)),
                                  }
                                : null
                            );
                          }}
                          className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            const nextPay = r.payAmount === 0 ? totalRowDue : 0;
                            setActiveFamilyBundle((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    rows: prev.rows.map((row, i) => (i === idx ? { ...row, payAmount: nextPay } : row)),
                                  }
                                : null
                            );
                          }}
                          className="min-h-[44px] px-2.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 shrink-0"
                        >
                          {r.payAmount === 0 ? 'Full' : 'Skip'}
                        </Button>
                      </div>
                    </div>
                    <div className="sm:col-span-3 min-w-0">
                      <label htmlFor={fineInputId} className="text-[11px] font-bold text-slate-600 dark:text-slate-300 block mb-1">
                        Fine (Rs)
                      </label>
                      <input
                        id={fineInputId}
                        type="number"
                        min={0}
                        value={r.lateFine}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          setActiveFamilyBundle((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  rows: prev.rows.map((row, i) => {
                                    if (i !== idx) return row;
                                    const rowPriorFine = Math.max(0, Number(row.fee.lateFine) || 0);
                                    const rowBaseDue = Math.max(
                                      0,
                                      (row.fee.totalFee || 0) - rowPriorFine - resolveReceivedAmount(row.fee)
                                    );
                                    return { ...row, lateFine: val, payAmount: rowBaseDue + val };
                                  }),
                                }
                              : null
                          );
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
                Total: Rs{' '}
                {activeFamilyBundle.rows.reduce((s, r) => s + (Number(r.payAmount) || 0), 0).toLocaleString()}
              </div>
              <Button
                type="submit"
                disabled={isSubmitting}
                className="min-h-[44px] w-full sm:w-auto px-5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold flex items-center justify-center whitespace-nowrap"
              >
                {isSubmitting ? 'Processing...' : 'Confirm Voucher'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            {/* Step 1 Search & Pending Only Filter */}
            <div className="flex flex-col sm:flex-row gap-2">
              <SearchBar
                value={familySearch}
                onChange={setFamilySearch}
                placeholder="Search guardian, student, phone, CNIC..."
                ariaLabel="Search families"
                accentColor="emerald"
                showResultCount
                resultCount={familyRows.length}
                totalCount={families.length}
                className="flex-1 min-w-0"
                inputClassName="text-base sm:text-sm"
              />
              <Button
                type="button"
                variant={familyPendingOnly ? 'default' : 'outline'}
                onClick={() => setFamilyPendingOnly((v) => !v)}
                className={cn(
                  'min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold shrink-0 whitespace-nowrap',
                  !familyPendingOnly && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                )}
              >
                {familyPendingOnly ? 'Pending Only' : 'All Families'}
              </Button>
            </div>

            <div className="space-y-2.5">
              {familyRows.length === 0 ? (
                <div className="py-10 flex flex-col items-center justify-center text-center gap-2 text-slate-500 dark:text-slate-400">
                  <Users className="h-8 w-8 text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-medium">
                    {families.length === 0
                      ? 'No families found.'
                      : 'No matching families.'}
                  </p>
                  {(familySearch || familyPendingOnly) && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setFamilySearch('');
                        setFamilyPendingOnly(false);
                      }}
                      className="min-h-[44px] px-4 rounded-xl text-xs font-semibold mt-1"
                    >
                      Reset
                    </Button>
                  )}
                </div>
              ) : (
                familyRows.map(({ fam, pendingSum }) => (
                  <div
                    key={fam.familyKey}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {fam.guardianName} ({fam.members.length})
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {fam.members.map((m) => m.name).join(', ')} {fam.phone ? `• ${formatPkPhone(fam.phone)}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 shrink-0">
                      <span
                        className={cn(
                          'text-xs font-bold tabular-nums whitespace-nowrap',
                          pendingSum > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                        )}
                      >
                        {pendingSum > 0 ? `Rs ${pendingSum.toLocaleString()}` : 'Cleared'}
                      </span>
                      {pendingSum > 0 && (
                        <Button
                          size="sm"
                          onClick={() => openFamilyBundleDialog(fam.members, fam.guardianName)}
                          className="min-h-[44px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                        >
                          Collect
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </AppModal>

      {/* Exit Settlement Modal */}
      <AppModal
        isOpen={isExitOpen}
        onClose={() => {
          setIsExitOpen(false);
          setExitStudentSearch('');
        }}
        title="Exit Settlement"
        maxWidth="md"
      >
        <form onSubmit={handleExitSettlement} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="exit-student-select"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block"
            >
              Student *
            </label>
            <SearchBar
              value={exitStudentSearch}
              onChange={setExitStudentSearch}
              placeholder="Search student, RegNo, phone, CNIC..."
              ariaLabel="Filter active students for exit clearance"
              accentColor="emerald"
              clearOnEscape
              showResultCount
              resultCount={filteredExitStudents.length}
              totalCount={activeEnrolledStudents.length}
              inputClassName="text-base sm:text-sm"
            />
            <select
              id="exit-student-select"
              required
              value={exitStudentId}
              onChange={(e) => setExitStudentId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">
                {filteredExitStudents.length === 0
                  ? '— No matches —'
                  : `— Select (${filteredExitStudents.length}) —`}
              </option>
              {filteredExitStudents.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.regNo || s.schoolId})
                </option>
              ))}
            </select>
          </div>

          {exitStudentId && (() => {
            const exitPendingTotal = fees
              .filter((f) => f.studentId === exitStudentId && f.balance > 0)
              .reduce((sum, f) => sum + f.balance, 0);
            const exitAdv = calculateStudentAdvanceWallet(
              fees.filter((f) => f.studentId === exitStudentId)
            ).advanceBalance;
            return (
              <div className="space-y-2">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs flex flex-wrap justify-between gap-2 text-slate-700 dark:text-slate-200">
                  <span>Pending Dues</span>
                  <span className="font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                    Rs {exitPendingTotal.toLocaleString()}
                  </span>
                </div>
                {exitAdv > 0 && (
                  <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs flex items-center gap-2 text-indigo-800 dark:text-indigo-200">
                    <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="tabular-nums">
                      Advance credit: <strong>Rs {exitAdv.toLocaleString()}</strong> (refund in Fee History if needed).
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="exit-slc-fee"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                SLC Fee (Rs)
              </label>
              <input
                id="exit-slc-fee"
                type="number"
                min={0}
                value={exitSlcFee}
                onChange={(e) => setExitSlcFee(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label
                htmlFor="exit-wallet-mode"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                Wallet
              </label>
              <select
                id="exit-wallet-mode"
                value={exitPayMode}
                onChange={(e) => setExitPayMode(e.target.value as 'cash' | 'bank')}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="cash">Cash Box</option>
                <option value="bank">Bank Deposit</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsExitOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || !exitStudentId}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center whitespace-nowrap"
            >
              {isSubmitting ? 'Settling...' : 'Settle & Mark Left'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Multi-Challan Picker for Soft-Delete */}
      <AppModal
        isOpen={!!trashGroupTarget}
        onClose={() => setTrashGroupTarget(null)}
        title="Select Challan to Trash"
        subtitle={
          trashGroupTarget
            ? `${trashGroupTarget.studentName} • ${trashGroupTarget.recordCount} heads`
            : ''
        }
        maxWidth="md"
      >
        {trashGroupTarget && (
          <div className="space-y-2.5">
            {trashGroupTarget.records.map((rec) => {
              const headLabel = FEE_HEAD_LABELS[normalizeCollectFeeType(rec.feeType)];
              return (
                <div
                  key={rec.id}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 dark:text-white truncate">
                      {headLabel} &bull; {rec.month} {rec.year}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
                      {rec.voucherNo || rec.id.slice(0, 8)} &bull; Rs {sanitizeMoney(rec.totalFee).toLocaleString()} &bull; Paid {resolveReceivedAmount(rec).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTrashGroupTarget(null);
                      setTrashTargetFee(rec);
                    }}
                    className="min-h-[44px] sm:min-h-[38px] px-3 rounded-xl border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1" /> Select
                  </Button>
                </div>
              );
            })}
            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setTrashGroupTarget(null)}
                className="min-h-[44px] sm:min-h-[40px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold"
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Soft-Delete Fee Confirmation Modal */}
      <AppModal
        isOpen={!!trashTargetFee}
        onClose={() => {
          setTrashTargetFee(null);
          setConfirmPaidDelete(false);
        }}
        title="Move Challan to Trash?"
        subtitle="Restorable from Trash."
        maxWidth="sm"
      >
        {trashTargetFee && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Student</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">{trashTargetFee.studentName}</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Voucher</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 text-right">
                  {trashTargetFee.month} {trashTargetFee.year} ({trashTargetFee.voucherNo || trashTargetFee.id.slice(0, 8)})
                </span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Total / Due</span>
                <span className="font-extrabold text-rose-600 dark:text-rose-400 text-right tabular-nums">
                  Rs {Number(trashTargetFee.totalFee || 0).toLocaleString()} (Due: Rs {Number(trashTargetFee.balance || 0).toLocaleString()})
                </span>
              </div>
            </div>

            {(() => {
              const trashPaidAmt = roundMoney(resolveReceivedAmount(trashTargetFee));
              const trashHasAppliedAdv =
                (trashTargetFee.payments || []).some((p) => p.method === 'advance') ||
                (trashTargetFee.description || '').toLowerCase().includes('[applied') ||
                Boolean(trashTargetFee.appliedToFeeIds?.length);
              const trashHasRefunds =
                (trashTargetFee.payments || []).some((p) => Number(p.amount) < 0) ||
                (trashTargetFee.description || '').toLowerCase().includes('[refund');
              if (trashPaidAmt <= 0 && !trashHasAppliedAdv && !trashHasRefunds) return null;
              return (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2 text-xs text-amber-900 dark:text-amber-200">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      {trashPaidAmt > 0 && (
                        <p>
                          <strong>Rs {trashPaidAmt.toLocaleString()}</strong> collected — GL journal will reverse.
                        </p>
                      )}
                      {trashHasAppliedAdv && (
                        <p>
                          <strong>Advance linked</strong> — verify linked invoices.
                        </p>
                      )}
                      {trashHasRefunds && (
                        <p>
                          <strong>Refund entries</strong> present — verify reconciliation.
                        </p>
                      )}
                    </div>
                  </div>
                  <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer font-semibold pt-1">
                    <input
                      type="checkbox"
                      checked={confirmPaidDelete}
                      onChange={(e) => setConfirmPaidDelete(e.target.checked)}
                      className="h-4 w-4 rounded border-amber-400 shrink-0"
                    />
                    <span>Confirm moving paid/linked voucher to Trash</span>
                  </label>
                </div>
              );
            })()}

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setTrashTargetFee(null);
                  setConfirmPaidDelete(false);
                }}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  isDeletingFee ||
                  ((roundMoney(resolveReceivedAmount(trashTargetFee)) > 0 ||
                    (trashTargetFee.payments || []).some((p) => p.method === 'advance') ||
                    (trashTargetFee.description || '').toLowerCase().includes('[applied') ||
                    Boolean(trashTargetFee.appliedToFeeIds?.length) ||
                    (trashTargetFee.payments || []).some((p) => Number(p.amount) < 0) ||
                    (trashTargetFee.description || '').toLowerCase().includes('[refund')) &&
                    !confirmPaidDelete)
                }
                onClick={handleConfirmSoftDelete}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                {isDeletingFee ? 'Moving...' : 'Move to Trash'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {isVoucherOpen && (
        <FeeVoucherModal
          fee={voucherFee}
          student={voucherStudent}
          isOpen={isVoucherOpen}
          onClose={() => setIsVoucherOpen(false)}
        />
      )}
    </div>
  );
}
