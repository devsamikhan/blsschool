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
import {
  downloadSmartBulk3PartChallanPdf,
  printBulk3PartChallanSafely,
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
  resolveReceivedAmount,
  getDueDateForMonth,
  groupStudentsByFamily,
  buildWhatsAppReminderMessage,
  generateAtomicVoucherNo,
  isAdvanceFeeRecord,
  isFeeOverdue,
  sanitizeMoney,
  todayLocalYmd,
  DISCOUNT_POLICIES,
} from '../../lib/financeEngine';
import { exportToCSV } from '@/lib/rustReports';
import { agentPolicyEngine } from '../../lib/agents/agentPolicyEngine';
import { formatPkPhone } from '@/lib/phoneUtils';
import { getWhatsAppActionLabel, openWhatsApp } from '@/lib/whatsapp';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { isActiveEnrolledStudent } from '@/lib/teacher/teacherScope';
import {
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';
import {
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
import { useResourceDelta, applyDeltaToList, type ResourceDeltaPayload } from '../../lib/events';
import { assertTenantIsolation, normalizeTenantId } from '../../lib/saas/tenantManager';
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

interface FeeTableRow extends FeeRecord {
  isOverdue: boolean;
  regNo?: string;
  schoolId?: string;
  fatherName?: string;
  fatherCnic?: string;
  phone?: string;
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
  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || user?.tenantId),
    [activeTenant?.id, user?.tenantId]
  );
  const [allFeesRaw, setAllFeesRaw] = useState<FeeRecord[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showTrash, setShowTrash] = useState(false);

  // Payment Modal State
  const [selectedFee, setSelectedFee] = useState<FeeRecord | null>(null);
  const [collectPaymentType, setCollectPaymentType] = useState<'monthly' | 'annual' | 'admission' | 'other'>('monthly');
  const [isNewTypedCharge, setIsNewTypedCharge] = useState(false);
  const [collectCustomBaseFee, setCollectCustomBaseFee] = useState<number | ''>('');
  const [collectNote, setCollectNote] = useState('');
  const [collectTypeNotice, setCollectTypeNotice] = useState<{
    tone: 'info' | 'warning';
    text: string;
  } | null>(null);
  const originFeeRef = useRef<FeeRecord | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<number | ''>('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'bank' | 'online' | 'cheque'>('cash');
  const [selectedDiscountPolicy, setSelectedDiscountPolicy] = useState<string>('None');
  const [lateFineInput, setLateFineInput] = useState<number>(0);
  const [isFineSuggested, setIsFineSuggested] = useState(false);
  const [isFineWaived, setIsFineWaived] = useState(false);
  const [studentAdvanceBalance, setStudentAdvanceBalance] = useState<number>(0);
  const [useAdvanceCredit, setUseAdvanceCredit] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSharingPdf, setIsSharingPdf] = useState(false);

  // Post-Payment Receipt Success Modal
  const [receiptSuccess, setReceiptSuccess] = useState<ReceiptSuccessInfo | null>(null);

  // Bulk Class / All-Classes Challan Modal
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkClassId, setBulkClassId] = useState('__ALL__');
  const [bulkMonth, setBulkMonth] = useState(new Date().toLocaleString('en-US', { month: 'long' }));
  const [bulkYear, setBulkYear] = useState(String(new Date().getFullYear()));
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
  const [arrearsSummary, setArrearsSummary] = useState<{ arrearsAmount: number; unpaidMonths: string[] }>({
    arrearsAmount: 0,
    unpaidMonths: [],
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

  const fees = useMemo(() => allFeesRaw.filter((f) => !f.isDeleted), [allFeesRaw]);
  const deletedFees = useMemo(() => allFeesRaw.filter((f) => f.isDeleted), [allFeesRaw]);

  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const years = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2].map(String);
    if (!years.includes(bulkYear)) years.push(bulkYear);
    return years.sort();
  }, [bulkYear]);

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

  useResourceDelta<FeeRecord>('feeRecords', handleFeeDelta);
  useResourceDelta<User>('users', handleUserDelta);
  useResourceDelta<Class>('classes', handleClassDelta);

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
        includeAnnualCharges: bulkIncludeAnnual,
        includeOtherCharges: bulkIncludeOther,
        defaultLateFine: cls?.defaultLateFine ?? 300,
        fallbackMonthlyFee: fallbackFeeNum,
      });

      if (bulkIncludeAnnual) {
        if (breakdown.annualSkippedReason) annualSkippedCount += 1;
        else if (breakdown.annualCharges > 0) annualToBillCount += 1;
      }
      if (bulkIncludeOther) {
        if (breakdown.otherSkippedReason) otherSkippedCount += 1;
        else if (breakdown.otherCharges > 0) otherToBillCount += 1;
      }

      if (!hasMonthly) {
        estimatedTotal += breakdown.netTuitionFee;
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
      readyToPrintCount,
    };
  }, [students, fees, classes, bulkClassId, bulkMonth, bulkYear, bulkDefaultFee, bulkIncludeAnnual, bulkIncludeOther]);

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
    const rawBase =
      selectedFee.baseFee ??
      (selectedFee.feeType === 'monthly'
        ? (students.find((s) => s.id === selectedFee.studentId)?.monthlyFee ??
            Math.max(
              0,
              sanitizeMoney(selectedFee.totalFee) +
                sanitizeMoney(selectedFee.concessionAmount) -
                sanitizeMoney(selectedFee.lateFine)
            ))
        : Math.max(0, sanitizeMoney(selectedFee.totalFee) - sanitizeMoney(selectedFee.lateFine)));

    return recalculateFeeWithDiscountAndFine({
      baseFee: rawBase,
      discountType: selectedFee.feeType === 'monthly' ? selectedDiscountPolicy : 'None',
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
      const adv = calculateStudentAdvanceWallet(stuFees);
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
    const normalizedType: 'monthly' | 'annual' | 'admission' | 'other' =
      fee.feeType === 'annual'
        ? 'annual'
        : fee.feeType === 'admission'
          ? 'admission'
          : fee.feeType === 'other' || fee.feeType === 'exam' || fee.feeType === 'transport'
            ? 'other'
            : 'monthly';
    originFeeRef.current = fee;
    setSelectedFee(fee);
    setCollectPaymentType(normalizedType);
    setIsNewTypedCharge(false);
    setCollectCustomBaseFee('');
    setCollectNote('');
    setCollectTypeNotice(null);
    setPaymentMethod('cash');
    setIsFineWaived(false);

    const targetCls = classes.find((c) => c.id === fee.classId);
    const fineCheck =
      normalizedType === 'monthly'
        ? computeLateFineSuggestion(
            fee.dueDate,
            targetCls?.dueDayOfMonth ?? 8,
            targetCls?.defaultLateFine ?? 300
          )
        : { isPastDue: false, suggestedFine: 0 };

    const existingFine = Number(fee.lateFine || 0);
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

  const handleCollectPaymentTypeChange = (
    nextType: 'monthly' | 'annual' | 'admission' | 'other'
  ) => {
    const baseFeeRecord = originFeeRef.current || selectedFee;
    if (!baseFeeRecord) return;
    setCollectPaymentType(nextType);
    setIsFineWaived(false);

    const stuId = baseFeeRecord.studentId;
    const stuFees = fees.filter((f) => !f.isDeleted && !isAdvanceFeeRecord(f) && f.studentId === stuId);
    const stuObj = students.find((s) => s.id === stuId);
    const targetCls = classes.find((c) => c.id === baseFeeRecord.classId);
    const yearStr = String(baseFeeRecord.year || new Date().getFullYear());

    // 1. Prefer returning to the original record if its type matches
    const originType: 'monthly' | 'annual' | 'admission' | 'other' =
      baseFeeRecord.feeType === 'annual'
        ? 'annual'
        : baseFeeRecord.feeType === 'admission'
          ? 'admission'
          : baseFeeRecord.feeType === 'other' ||
              baseFeeRecord.feeType === 'exam' ||
              baseFeeRecord.feeType === 'transport'
            ? 'other'
            : 'monthly';

    if (nextType === originType) {
      setSelectedFee(baseFeeRecord);
      setIsNewTypedCharge(false);
      setCollectCustomBaseFee('');
      setCollectNote('');
      setCollectTypeNotice(null);
      const fineCheck =
        nextType === 'monthly'
          ? computeLateFineSuggestion(
              baseFeeRecord.dueDate,
              targetCls?.dueDayOfMonth ?? 8,
              targetCls?.defaultLateFine ?? 300
            )
          : { isPastDue: false, suggestedFine: 0 };
      const existingFine = Number(baseFeeRecord.lateFine || 0);
      setLateFineInput(existingFine > 0 ? existingFine : fineCheck.suggestedFine);
      setIsFineSuggested(existingFine === 0 && fineCheck.isPastDue && fineCheck.suggestedFine > 0);
      return;
    }

    // 2. Auto-switch to an existing unpaid/partial record of the chosen type (ZERO duplicates!)
    const existingUnpaid = stuFees.find((f) => {
      const fBal = Math.max(0, (Number(f.totalFee) || 0) - resolveReceivedAmount(f));
      if (fBal <= 0) return false;
      if (nextType === 'monthly') return !f.feeType || f.feeType === 'monthly';
      if (nextType === 'other') return f.feeType === 'other' || f.feeType === 'exam' || f.feeType === 'transport';
      return f.feeType === nextType;
    });

    if (existingUnpaid) {
      setSelectedFee(existingUnpaid);
      setIsNewTypedCharge(false);
      setCollectCustomBaseFee('');
      setCollectNote('');
      setLateFineInput(Number(existingUnpaid.lateFine || 0));
      setIsFineSuggested(false);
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
        } challan (${existingUnpaid.month} ${existingUnpaid.year}) — no duplicate created.`,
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
    if (!selectedFee || !liveCollectBreakdown) return;

    // Smart path: New separate Annual / Admission / Other / Tuition charge entry
    if (isNewTypedCharge) {
      const chargeAmt = Math.max(0, Number(collectCustomBaseFee) || 0);
      if (chargeAmt <= 0) {
        toast.error('Please enter a valid positive fee charge amount.');
        return;
      }
      const payAmt = paymentAmount === '' ? 0 : Math.max(0, Number(paymentAmount) || 0);
      if (Number.isNaN(payAmt) || payAmt <= 0) {
        toast.error('Please enter a valid positive payment amount.');
        return;
      }
      const fineAmt = Math.max(0, Number(lateFineInput) || 0);
      const totalInvoice = chargeAmt + fineAmt;
      const appliedPay = Math.min(payAmt, totalInvoice);
      const newBal = Math.max(0, totalInvoice - appliedPay);
      const nowIso = new Date().toISOString();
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
        date: nowIso,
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
          dueDate: todayLocalYmd(),
          status: newBal === 0 ? 'paid' : 'partial',
          month: selectedFee.month || new Date().toLocaleString('en-US', { month: 'long' }),
          year: String(selectedFee.year || new Date().getFullYear()),
          payments: [paymentEntry],
          voucherNo: receiptNo,
          paymentMode: paymentMethod === 'cash' ? 'cash' : 'bank',
          recordedBy: user?.name || 'Accountant',
          description: collectNote.trim() || `${typeLabel} collected at counter`,
          createdAt: nowIso,
        });

        await recordActivityLog({
          action: `Collected ${typeLabel} Rs. ${appliedPay.toLocaleString()} (${paymentMethod.toUpperCase()}) from ${selectedFee.studentName} [${receiptNo}]${collectNote.trim() ? ` — ${collectNote.trim()}` : ''}`,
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
            paymentDate: todayLocalYmd(),
            receivedBy: user?.name || 'Accountant',
            idempotencyKey: `op-fee-${paymentEntry.id}-${createdFee.id}`,
          },
          `${receiptNo} (${typeLabel})`
        );

        const stuObj = students.find((s) => s.id === selectedFee.studentId);
        await createParentNotification({
          studentId: selectedFee.studentId,
          studentName: selectedFee.studentName,
          studentRegNo: stuObj?.regNo || stuObj?.schoolId,
          classId: selectedFee.classId,
          className: selectedFee.className,
          title: `${typeLabel} Receipt (${receiptNo})`,
          message: `Received Rs ${appliedPay.toLocaleString()} for ${typeLabel}. Remaining balance: Rs ${newBal.toLocaleString()}.`,
          type: 'fee',
          senderName: user?.name || 'Accounts Office',
          senderRole: user?.role || 'accountant',
          channel: 'push',
          isRead: false,
          createdAt: nowIso,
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
            amountCollected: appliedPay,
            receiptNo,
            method: paymentMethod,
            advanceCreated: 0,
          });
        }
        setSelectedFee(null);
        setIsNewTypedCharge(false);
        setCollectTypeNotice(null);
        toast.success(`${typeLabel} of Rs ${appliedPay.toLocaleString()} recorded (${receiptNo})!`);
        void fetchData(true);
      } catch {
        toast.error(`Failed to record ${typeLabel} receipt.`);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (paymentAmount === '' && advanceApplied <= 0) return;

    const currentStu = students.find((s) => s.id === selectedFee.studentId);
    const baselinePolicy = selectedFee.concessionType || currentStu?.discountType || 'None';
    const isDiscountOverride =
      selectedFee.feeType === 'monthly' && selectedDiscountPolicy !== baselinePolicy;

    const targetCls = classes.find((c) => c.id === selectedFee.classId);
    const fineCheck = computeLateFineSuggestion(
      selectedFee.dueDate,
      targetCls?.dueDayOfMonth ?? 8,
      targetCls?.defaultLateFine ?? 300
    );
    const existingFine = Math.max(0, Number(selectedFee.lateFine || 0));
    const baselineFine = existingFine > 0 ? existingFine : fineCheck.suggestedFine;
    const fineNum = Math.max(0, Number(lateFineInput) || 0);
    const isFineLowered = fineNum < baselineFine;

    if ((isDiscountOverride || isFineWaived || isFineLowered) && !hasUserPermission(user, 'fees.waive')) {
      toast.error('Permission denied: "fees.waive" permission is required for concession overrides or late fine waivers.');
      return;
    }

    const amountNum = paymentAmount === '' ? 0 : Number(paymentAmount);
    if (isNaN(amountNum) || amountNum < 0 || (amountNum === 0 && advanceApplied <= 0)) {
      toast.error('Please enter a valid positive payment amount.');
      return;
    }

    try {
      setIsSubmitting(true);
      const receiptNo = generateAtomicVoucherNo('BLS-REC', allFeesRaw.length);
      const dueBalance = liveCollectBreakdown.balance;
      const appliedAdvance = useAdvanceCredit ? Math.min(studentAdvanceBalance, dueBalance) : 0;
      const netDue = Math.max(0, dueBalance - appliedAdvance);
      const cashOrBankApplied = Math.min(amountNum, netDue);
      const advanceExcess = Math.max(0, amountNum - netDue);
      const totalAppliedToThisInvoice = appliedAdvance + cashOrBankApplied;

      const nowIso = new Date().toISOString();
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

      const newPaid = resolveReceivedAmount(selectedFee) + totalAppliedToThisInvoice;
      const newBalance = Math.max(0, liveCollectBreakdown.totalFee - newPaid);
      const newStatus: FeeRecord['status'] =
        newBalance === 0 ? 'paid' : newPaid > 0 ? 'partial' : selectedFee.status;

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

      let createdAdvFee: FeeRecord | null = null;
      let createdAdvReceipt = '';
      if (advanceExcess > 0) {
        const advReceipt = generateAtomicVoucherNo('BLS-ADV', allFeesRaw.length + 1);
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
          year: String(new Date().getFullYear()),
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
          description: `Advance Wallet Credit from overpayment on ${receiptNo}`,
          createdAt: nowIso,
        });
      }

      if (appliedAdvance > 0) {
        const advWallet = calculateStudentAdvanceWallet(
          fees.filter((f) => f.studentId === selectedFee.studentId)
        );
        for (const ar of advWallet.advanceRecords) {
          await updateFeeRecord(ar.id, {
            description: `${ar.description || 'Advance Credit'} [applied to ${receiptNo}]`,
          });
        }
        const unconsumedAdvance = Math.max(0, advWallet.advanceBalance - appliedAdvance);
        if (unconsumedAdvance > 0) {
          const remReceipt = generateAtomicVoucherNo(
            'BLS-ADV',
            allFeesRaw.length + (advanceExcess > 0 ? 2 : 1)
          );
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
            year: String(new Date().getFullYear()),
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
            description: `Advance Wallet Credit remainder after ${receiptNo}`,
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

      await recordActivityLog({
        action: `Collected Rs. ${totalSettledDisplay.toLocaleString()} (${methodLabel.toUpperCase()}) from ${selectedFee.studentName} [${receiptNo}]${
          appliedAdvance > 0 ? ` (Advance Credit Applied: Rs. ${appliedAdvance.toLocaleString()})` : ''
        }${advanceExcess > 0 ? ` (+Rs. ${advanceExcess} Advance Credit)` : ''}${discountOverrideNote}${fineWaiverNote}`,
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
            paymentDate: todayLocalYmd(),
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
            paymentDate: todayLocalYmd(),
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
            paymentDate: todayLocalYmd(),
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
        title: `Fee Receipt Confirmed (${receiptNo})`,
        message: `Received Rs ${totalSettledDisplay.toLocaleString()} for ${selectedFee.month} ${selectedFee.year}. Remaining balance: Rs ${newBalance.toLocaleString()}.`,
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
          receiptNo,
          method: methodLabel,
          advanceCreated: advanceExcess,
        });
      }
      setSelectedFee(null);
      setIsNewTypedCharge(false);
      setCollectTypeNotice(null);
      toast.success(`Payment of Rs ${totalSettledDisplay.toLocaleString()} recorded (${receiptNo})!`);
      void fetchData(true);
    } catch {
      toast.error('Failed to process payment receipt.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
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
    const schoolName =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem('bls_school_name') || undefined
        : undefined;
    const options: Parameters<typeof printBulk3PartChallanSafely>[1] & {
      includeAnnualCharges?: boolean;
      includeOtherCharges?: boolean;
    } = {
      monthYear: `${bulkMonth} ${bulkYear}`,
      dueDayOfMonth: selectedCls?.dueDayOfMonth ?? 8,
      lateFine: selectedCls?.defaultLateFine ?? 300,
      includeAnnualCharges: bulkIncludeAnnual,
      includeOtherCharges: bulkIncludeOther,
      includeAnnualAndOther: false,
      schoolName,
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
    const targetClasses =
      bulkClassId === '__ALL__'
        ? classes
        : classes.filter((c) => c.id === bulkClassId);

    if (targetClasses.length === 0) {
      toast.error('No classrooms found.');
      return;
    }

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
      const existingMonthlyFeeKeys = new Set<string>();
      for (const f of fees) {
        if (f.isDeleted || isAdvanceFeeRecord(f)) continue;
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

      for (const cls of targetClasses) {
        const classStudents = studentsByClassId.get(cls.id) || [];
        const dueDate = getDueDateForMonth(bulkMonth, bulkYear, cls.dueDayOfMonth ?? 8);
        const clsLabel = `${cls.name} ${cls.section}`.trim();

        for (const stu of classStudents) {
          const stuFees = feesByStudentId.get(stu.id) || [];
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

            const created = await createFeeRecord({
              studentId: stu.id,
              studentName: stu.name,
              classId: stu.classId,
              className: clsLabel,
              feeType: 'monthly',
              baseFee,
              totalFee: discounted,
              paid: 0,
              balance: discounted,
              dueDate,
              status: discounted === 0 ? 'paid' : 'pending',
              month: bulkMonth,
              year: bulkYear,
              payments: [],
              concessionAmount,
              concessionType: stu.discountType || 'None',
              voucherNo: generateAtomicVoucherNo(
                'BLS-REC',
                allFeesRaw.length + createdCount + annualCreatedCount + otherCreatedCount
              ),
              recordedBy: user?.name || 'Accountant',
              description: `Monthly Tuition Fee (${bulkMonth} ${bulkYear})`,
              createdAt: new Date().toISOString(),
            });
            newlyCreated.push(created);
            stuFees.push(created);
            feesByStudentId.set(stu.id, stuFees);
            createdCount++;
            issuedThisStudentTotal += discounted;
            issuedMonthlyForStudent = true;
          }

          if (bulkIncludeAnnual) {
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

          if (bulkIncludeOther) {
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
      const cls = classes.find((c) => c.id === f.classId);
      const fineCheck = computeLateFineSuggestion(
        f.dueDate,
        cls?.dueDayOfMonth ?? 8,
        cls?.defaultLateFine ?? 300
      );
      const existingFine = sanitizeMoney(f.lateFine);
      const rowFine =
        existingFine > 0 ? existingFine : fineCheck.isPastDue ? fineCheck.suggestedFine : 0;
      const baseExclFine = Math.max(0, sanitizeMoney(f.totalFee) - existingFine);
      const payAmt = Math.max(0, baseExclFine + rowFine - resolveReceivedAmount(f));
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
    if (!activeFamilyBundle) return;
    const activeRows = activeFamilyBundle.rows.filter((r) => r.payAmount > 0);
    if (activeRows.length === 0) {
      toast.error('Please enter at least one positive sibling payment.');
      return;
    }

    const waivedFineNotes: string[] = [];
    for (const row of activeRows) {
      const cls = classes.find((c) => c.id === row.fee.classId);
      const fineCheck = computeLateFineSuggestion(
        row.fee.dueDate,
        cls?.dueDayOfMonth ?? 8,
        cls?.defaultLateFine ?? 300
      );
      const existingFine = Math.max(0, Number(row.fee.lateFine || 0));
      const baselineFine =
        existingFine > 0 ? existingFine : fineCheck.isPastDue ? fineCheck.suggestedFine : 0;
      const requestedFine = Math.max(0, Number(row.lateFine) || 0);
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

    try {
      setIsSubmitting(true);
      const bundleVoucher = generateAtomicVoucherNo('BLS-FAM', allFeesRaw.length);
      let totalPaidSum = 0;
      let extraAdvanceSeq = 1;
      const baseTs = Date.now();

      for (let idx = 0; idx < activeRows.length; idx++) {
        const row = activeRows[idx];
        const payNum = sanitizeMoney(row.payAmount);
        const fineNum = sanitizeMoney(row.lateFine);
        const priorFine = sanitizeMoney(row.fee.lateFine);
        const priorPaid = resolveReceivedAmount(row.fee);
        const adjTotal = Math.max(0, sanitizeMoney(row.fee.totalFee) - priorFine) + fineNum;
        const dueForRow = Math.max(0, adjTotal - priorPaid);
        const appliedToRow = Math.min(payNum, dueForRow);
        const rowExcess = Math.max(0, payNum - dueForRow);

        const newPaid = priorPaid + appliedToRow;
        const newBalance = Math.max(0, adjTotal - newPaid);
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
            year: String(new Date().getFullYear()),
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
            description: `Advance Wallet Credit from family overpayment on ${bundleVoucher}`,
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
      setIsSubmitting(false);
    }
  };

  const handleExitSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    const stu = students.find((s) => s.id === exitStudentId);
    if (!stu) return;

    const stuPending = fees.filter((f) => f.studentId === stu.id && f.balance > 0);
    const slcAmt = Math.max(0, Number(exitSlcFee) || 0);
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
      setIsSubmitting(false);
    }
  };

  const handleConfirmSoftDelete = async () => {
    if (!trashTargetFee) return;
    const paidAmount = sanitizeMoney(trashTargetFee.paid);
    if (paidAmount > 0) {
      const canDeletePaid =
        hasUserPermission(user, 'fees.waive') ||
        hasUserPermission(user, 'approvals.review') ||
        ['admin', 'principal', 'superadmin'].includes((user?.role || '').toLowerCase());
      if (!canDeletePaid) {
        toast.error(
          'Permission denied: Moving a paid/partially-paid fee voucher to Trash requires "fees.waive" or Admin/Principal approval.'
        );
        return;
      }
      if (!confirmPaidDelete) {
        toast.error('Please confirm you understand this voucher already has collected payments.');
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
      const ts = Date.now();
      if (restored.payments && restored.payments.length > 0) {
        for (const p of restored.payments) {
          if (sanitizeMoney(p.amount) <= 0 || (p.method === 'advance' && isAdvanceFeeRecord(restored))) {
            continue;
          }
          await postFeeGlSafely(
            {
              tenantId,
              fee: restored,
              amount: p.amount,
              method: p.method,
              receiptNo: p.receiptNo || restored.voucherNo || restored.id,
              paymentDate: (p.date || restored.createdAt || '').slice(0, 10) || todayLocalYmd(),
              receivedBy: p.receivedBy || user?.name || 'Accountant',
              idempotencyKey: `op-fee-restore-${p.id}-${restored.id}-${ts}`,
            },
            `Restored ${p.receiptNo || restored.voucherNo || restored.id}`
          );
        }
      } else if (sanitizeMoney(restored.paid) > 0) {
        await postFeeGlSafely(
          {
            tenantId,
            fee: restored,
            amount: restored.paid,
            method: restored.paymentMode === 'bank' ? 'bank' : 'cash',
            receiptNo: restored.voucherNo || restored.id,
            paymentDate: (restored.createdAt || '').slice(0, 10) || todayLocalYmd(),
            receivedBy: restored.recordedBy || user?.name || 'Accountant',
            idempotencyKey: `op-fee-restore-${restored.id}-${ts}`,
          },
          `Restored ${restored.voucherNo || restored.id}`
        );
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
      const caption = `Assalam-o-Alaikum, Fee Receipt ${info.receiptNo}: Received Rs. ${info.amountCollected.toLocaleString()} for ${info.fee.studentName} (${info.fee.month} ${info.fee.year}). Remaining Balance: Rs. ${info.fee.balance.toLocaleString()}.`;
      const payload = {
        schoolName,
        mode: 'a4receipt',
        orientation: 'portrait',
        voucherNo: info.receiptNo,
        receiptNo: info.receiptNo,
        studentId: info.fee.studentId,
        studentName: info.fee.studentName,
        fatherName: stu?.fatherName || 'Guardian',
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
        toast.success('PDF receipt prepared for sharing!');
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
  const totalInvoiced = useMemo(() => billableFees.reduce((sum, f) => sum + sanitizeMoney(f.totalFee), 0), [billableFees]);
  const totalCollected = useMemo(() => computeDualWalletStats(billableFees, []).totalIncome, [billableFees]);
  const totalPending = useMemo(() => billableFees.reduce((sum, f) => sum + sanitizeMoney(f.balance), 0), [billableFees]);
  const recoveryRate = totalInvoiced > 0 ? Math.min(100, Math.round((totalCollected / totalInvoiced) * 100)) : 0;

  const displayedList = showTrash ? deletedFees : fees;

  const tableData: FeeTableRow[] = useMemo(() => {
    const todayYmd = todayLocalYmd();
    return displayedList.map((f) => {
      const overdue = isFeeOverdue(f, todayYmd);
      const stu = studentById.get(f.studentId);
      return {
        ...f,
        isOverdue: overdue,
        status: overdue ? 'overdue' : f.status,
        regNo: stu?.regNo,
        schoolId: stu?.schoolId,
        fatherName: stu?.fatherName,
        fatherCnic: stu?.fatherCnic,
        phone: stu?.phone || stu?.whatsappPhone,
      };
    });
  }, [displayedList, studentById]);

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
      const firstUnpaid = fees.find((f) => f.studentId === studentId && f.status !== 'paid' && f.balance > 0);
      if (stu) setMobileSearch(stu.name);
      if (firstUnpaid) openPaymentModal(firstUnpaid);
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
          row.month,
          String(row.year),
          row.feeType,
          { value: row.voucherNo, weight: 1.4, isId: true },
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
    const headers = ['Voucher', 'Student', 'Class', 'Fee Type', 'Period', 'Total (Rs)', 'Paid (Rs)', 'Balance (Rs)', 'Status'];
    const rows = mobileFilteredFees.map((r) => [
      r.voucherNo || r.id,
      r.studentName,
      r.className,
      r.feeType,
      `${r.month} ${r.year}`,
      String(r.totalFee || 0),
      String(r.paid || 0),
      String(r.balance || 0),
      r.isOverdue ? 'overdue' : r.status,
    ]);
    exportToCSV(`${showTrash ? 'accountant_fees_trash' : 'accountant_fees_ledger'}_${todayLocalYmd()}.csv`, headers, rows);
    toast.success('Fee ledger CSV exported.');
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
      header: 'Student & Classroom',
      accessorKey: 'studentName',
      sortable: true,
      cell: (row) => {
        const stu = students.find((s) => s.id === row.studentId);
        return (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!row.studentId) return;
              const next = new URLSearchParams(searchParams);
              next.set('profile', row.studentId);
              setSearchParams(next, { replace: true });
            }}
            className="flex items-center gap-3 text-left rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group/stu"
            aria-label={`View profile of ${row.studentName}`}
          >
            <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
              {row.studentName.charAt(0)}
            </div>
            <div>
              <div className="font-semibold text-slate-900 dark:text-white group-hover/stu:text-emerald-600 dark:group-hover/stu:text-emerald-400 text-xs transition-colors">
                {row.studentName}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {row.className} {stu?.regNo ? `• ${stu.regNo}` : ''}
              </div>
            </div>
          </button>
        );
      },
    },
    {
      header: 'Fee Type & Period',
      accessorKey: 'month',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="font-semibold text-slate-800 dark:text-slate-200 text-xs capitalize">
            {row.feeType} Fee {row.concessionType && row.concessionType !== 'None' ? `(${row.concessionType})` : ''}
          </div>
          <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
            {row.month} {row.year}
          </div>
        </div>
      ),
    },
    {
      header: 'Fee Breakdown',
      accessorKey: 'totalFee',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="text-xs font-semibold text-slate-900 dark:text-white">
            Total: Rs {Number(row.totalFee || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Paid: Rs {resolveReceivedAmount(row).toLocaleString()} &bull; Balance:{' '}
            <span className="font-bold text-rose-600 dark:text-rose-400">Rs {Number(row.balance || 0).toLocaleString()}</span>
          </div>
        </div>
      ),
    },
    {
      header: 'Payment Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => {
        const isOverdue = row.isOverdue;
        return (
          <span
            className={cn(
              'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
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
        const stu = students.find((s) => s.id === row.studentId) || null;
        if (showTrash) {
          return (
            <Button
              size="sm"
              onClick={() => handleRestoreRecord(row)}
              className="min-h-[44px] md:min-h-[32px] md:h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 ml-auto"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Restore
            </Button>
          );
        }
        return (
          <div className="flex items-center justify-end gap-1">
            {row.status !== 'paid' && (
              <Button
                size="sm"
                onClick={() => openPaymentModal(row)}
                className="min-h-[44px] md:min-h-[32px] md:h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-xs"
              >
                Collect
              </Button>
            )}
            {row.balance > 0 && (stu?.whatsappPhone || stu?.phone) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void openWhatsApp({
                    phone: stu.whatsappPhone || stu.phone,
                    message: buildWhatsAppReminderMessage(
                      row.studentName,
                      stu.fatherName,
                      row.balance,
                      `${row.month} ${row.year}`
                    ),
                    recipientName: row.studentName,
                    requirePhone: true,
                  })
                }
                className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                title={getWhatsAppActionLabel('Send fee reminder via')}
                aria-label={`Send fee reminder via WhatsApp to ${row.studentName}`}
              >
                <MessageCircle className="h-4 w-4" />
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setVoucherFee(row);
                setVoucherStudent(stu);
                setIsVoucherOpen(true);
              }}
              className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              title="2-Part A5 Challan (School & Parent) / 80mm Thermal Slip"
              aria-label={`Print fee challan for ${row.studentName}`}
            >
              <Printer className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setTrashTargetFee(row)}
              className="min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] md:h-8 md:w-8 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              title="Move to Trash"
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
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col gap-4">
        <div className="min-w-0 w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Student Fee Collection &amp; Ledger
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
              Collect tuition, sibling bundles, all-classes challans, 08th cutoff late fines, advance credits &amp; exit settlements.
            </p>
          </div>
          <Link
            to="/accountant/erp?tab=student_fees"
            className="inline-flex items-center gap-1.5 self-start sm:self-center px-3 py-1.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800 hover:bg-indigo-100/80 dark:hover:bg-indigo-950/70 transition-colors shrink-0"
          >
            <span>Student Fee History</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Link>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full">
          <Button
            onClick={() => setIsBulkOpen(true)}
            className="col-span-2 sm:col-span-1 min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <Layers className="h-4 w-4 shrink-0" /> <span>Bulk Challans</span>
          </Button>
          <Button
            onClick={() => setIsFamilyOpen(true)}
            variant="outline"
            className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-indigo-200 text-indigo-700 dark:border-indigo-800 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <Users className="h-4 w-4 shrink-0" /> <span>Family Collection</span>
          </Button>
          <Button
            onClick={() => setIsExitOpen(true)}
            variant="outline"
            className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-rose-200 text-rose-700 dark:border-rose-800 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <UserMinus className="h-4 w-4 shrink-0" /> <span>Exit Settlement</span>
          </Button>
          <Button
            onClick={() => setShowTrash((v) => !v)}
            variant={showTrash ? 'default' : 'outline'}
            className={cn(
              'min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0',
              !showTrash && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            )}
          >
            <Trash2 className="h-4 w-4 shrink-0" /> <span>Trash ({deletedFees.length})</span>
          </Button>
          <Button
            onClick={handleRunDefaulterAgent}
            variant="outline"
            className="min-h-[44px] h-auto py-2.5 px-3 sm:px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal leading-tight text-center min-w-0"
          >
            <Bot className="h-4 w-4 text-indigo-500 shrink-0" /> <span>Overdue Audit</span>
          </Button>
        </div>
      </div>

      {/* Month-End Missing Monthly Challans Prompt */}
      {missingCurrentMonthCount > 0 && !showTrash && (
        <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              <strong>{missingCurrentMonthCount} active students</strong> do not have{' '}
              <strong>
                {bulkMonth} {bulkYear}
              </strong>{' '}
              monthly fee challans generated yet.
            </span>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setBulkClassId('__ALL__');
              setIsBulkOpen(true);
            }}
            className="min-h-[44px] px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0"
          >
            Generate {bulkMonth} Challans
          </Button>
        </div>
      )}

      {agentAuditNote && (
        <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 font-medium">
          {agentAuditNote}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Invoiced</p>
          <h3 className="text-xl xl:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">Rs {totalInvoiced.toLocaleString()}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Active fee assessment</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Collected Revenue</p>
          <h3 className="text-xl xl:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">Rs {totalCollected.toLocaleString()}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Realized payments</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Pending Arrears</p>
          <h3 className="text-xl xl:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums">Rs {totalPending.toLocaleString()}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Uncollected balances</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Recovery Rate</p>
          <h3 className="text-xl xl:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">{recoveryRate}%</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Overall collection efficiency</p>
        </div>
      </div>

      {/* Trash Mode Indicator Banner */}
      {showTrash && (
        <div className="p-4 rounded-2xl bg-rose-50/90 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-rose-900 dark:text-rose-200">
            <Trash2 className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0" />
            <div>
              <p className="font-bold">Trash Audit View Active ({deletedFees.length} soft-deleted fee records)</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                Soft-deleted challans are excluded from collection totals and dual-wallet balances. Click Restore on any record to recover it.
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

      {/* Mobile Fee Cards (md:hidden) */}
      <div className="md:hidden space-y-3">
        <div className="bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5">
          <SearchBar
            value={mobileSearch}
            onChange={(val) => {
              setMobileSearch(val);
              setMobilePage(1);
            }}
            placeholder={
              showTrash
                ? 'Search trash records...'
                : 'Search student, RegNo, phone, CNIC, voucher...'
            }
            ariaLabel="Search fee records"
            accentColor="emerald"
            showResultCount
            resultCount={mobileFilteredFees.length}
            totalCount={tableData.length}
          />
          <div className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-2">
            <select
              aria-label="Filter fee status"
              value={mobileStatusFilter}
              onChange={(e) => {
                setMobileStatusFilter(e.target.value);
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">Status: All ({tableData.length})</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial Payment</option>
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
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">Class: All</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}{cls.section ? ` (${cls.section})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Sort fee records"
              value={mobileSortBy}
              onChange={(e) => {
                setMobileSortBy(e.target.value as 'date_desc' | 'student_asc' | 'balance_desc' | 'total_desc');
                setMobilePage(1);
              }}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="date_desc">Sort: Latest</option>
              <option value="student_asc">Sort: Student A–Z</option>
              <option value="balance_desc">Sort: Highest Due</option>
              <option value="total_desc">Sort: Highest Total</option>
            </select>
            <Button
              type="button"
              variant="outline"
              onClick={handleMobileExportCsv}
              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
            >
              <Download className="h-4 w-4 shrink-0" /> Export CSV
            </Button>
          </div>
        </div>

        {mobilePaginatedFees.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No matching fee records found.
          </div>
        ) : (
          <div className="space-y-3">
            {mobilePaginatedFees.map((row) => {
              const stu = students.find((s) => s.id === row.studentId) || null;
              const canWhatsApp = Boolean(!showTrash && row.balance > 0 && (stu?.whatsappPhone || stu?.phone));
              return (
                <div
                  key={row.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (!row.studentId) return;
                        const next = new URLSearchParams(searchParams);
                        next.set('profile', row.studentId);
                        setSearchParams(next, { replace: true });
                      }}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 group/stu"
                      aria-label={`View profile of ${row.studentName}`}
                    >
                      <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800 shrink-0">
                        {row.studentName.charAt(0)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-slate-900 dark:text-white group-hover/stu:text-emerald-600 dark:group-hover/stu:text-emerald-400 text-sm truncate transition-colors">
                          {row.studentName}
                        </p>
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
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 capitalize min-w-0 truncate">
                        {row.feeType} Fee {row.concessionType && row.concessionType !== 'None' ? `(${row.concessionType})` : ''}
                      </span>
                      <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">
                        {row.month} {row.year}
                      </span>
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
                          Rs {resolveReceivedAmount(row).toLocaleString()}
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
                      onClick={() => handleRestoreRecord(row)}
                      className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="h-4 w-4 shrink-0" /> Restore Challan
                    </Button>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                      {row.status !== 'paid' && (
                        <Button
                          size="sm"
                          onClick={() => openPaymentModal(row)}
                          className={cn(
                            'min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-xs flex items-center justify-center gap-1.5',
                            !canWhatsApp && 'col-span-2'
                          )}
                        >
                          <Receipt className="h-4 w-4 shrink-0" /> Collect
                        </Button>
                      )}
                      {canWhatsApp && (
                        <Button
                          size="sm"
                          variant="outline"
                          title={getWhatsAppActionLabel('Send fee reminder via')}
                          onClick={() =>
                            void openWhatsApp({
                              phone: stu!.whatsappPhone || stu!.phone,
                              message: buildWhatsAppReminderMessage(
                                row.studentName,
                                stu!.fatherName,
                                row.balance,
                                `${row.month} ${row.year}`
                              ),
                              recipientName: row.studentName,
                              requirePhone: true,
                            })
                          }
                          className="min-h-[44px] px-3 rounded-xl border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-1.5"
                        >
                          <MessageCircle className="h-4 w-4 shrink-0" /> WhatsApp
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setVoucherFee(row);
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
                        onClick={() => setTrashTargetFee(row)}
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

      {/* Desktop DataTable */}
      <div className="hidden md:block">
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder={showTrash ? 'Search soft-deleted trash records...' : 'Search fee records by student, class, or month...'}
          searchKeys={[
            'studentName',
            'regNo',
            'schoolId',
            'fatherName',
            'fatherCnic',
            'phone',
            'className',
            'month',
            'year',
            'feeType',
            'voucherNo',
          ]}
          exportFilename={showTrash ? 'accountant_fees_trash' : 'accountant_fees_ledger'}
          pageSize={10}
          filters={[
            {
              key: 'status',
              label: 'Status',
              options: [
                { label: 'Paid', value: 'paid' },
                { label: 'Partial Payment', value: 'partial' },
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

      {/* Payment Processing Modal (Executive 2-Column Speed-Counter Layout) */}
      <AppModal
        isOpen={!!selectedFee}
        onClose={() => {
          setSelectedFee(null);
          setIsNewTypedCharge(false);
          setCollectTypeNotice(null);
        }}
        title="Record Fee Payment Receipt"
        subtitle={
          selectedFee
            ? `${selectedFee.studentName} (${selectedFee.className}) — ${selectedFee.month} ${selectedFee.year}`
            : ''
        }
        maxWidth="3xl"
      >
        {selectedFee && liveCollectBreakdown && (
          <form onSubmit={handleProcessPayment} className="space-y-4">
            {(() => {
              const numericPay = paymentAmount === '' ? 0 : Math.max(0, Number(paymentAmount) || 0);
              const excessToAdvance = !isNewTypedCharge ? Math.max(0, numericPay - netDueAfterCredit) : 0;
              const remainingAdvance = Math.max(0, studentAdvanceBalance - advanceApplied);
              const clearArrearsTarget = Math.max(netDueAfterCredit, arrearsSummary.arrearsAmount);
              const halfTarget = Math.max(0, Math.round(netDueAfterCredit / 2));
              const isTuitionHead = collectPaymentType === 'monthly';
              const activePaid = isNewTypedCharge ? 0 : resolveReceivedAmount(selectedFee);

              return (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    {/* Left Column: 1. Payment Type, 2. Breakdown, 3. Policy & Fine */}
                    <div className="lg:col-span-7 space-y-4">
                      {/* Section 1: Payment Type & Fee Head */}
                      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            1. Payment Type &amp; Fee Head
                          </h3>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                              isNewTypedCharge
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            )}
                          >
                            {isNewTypedCharge ? 'New Separate Entry' : 'Existing Challan'}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className={cn(!isNewTypedCharge && 'sm:col-span-2')}>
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
                                  e.target.value as 'monthly' | 'annual' | 'admission' | 'other'
                                )
                              }
                              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            >
                              <option value="monthly">Tuition Fee (Monthly)</option>
                              <option value="annual">Annual Fee (Once / Year)</option>
                              <option value="admission">Admission Fee (One-Time)</option>
                              <option value="other">Other Charges</option>
                            </select>
                          </div>

                          {isNewTypedCharge && (
                            <div>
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
                                required
                                value={collectCustomBaseFee}
                                onChange={(e) =>
                                  setCollectCustomBaseFee(
                                    e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0)
                                  )
                                }
                                placeholder="e.g. 3000"
                                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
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
                              Description / Purpose (Optional)
                            </label>
                            <input
                              id="collect-charge-note"
                              type="text"
                              value={collectNote}
                              onChange={(e) => setCollectNote(e.target.value)}
                              placeholder="e.g. Exam fee, uniform, diary, or session charge"
                              className="w-full min-h-[40px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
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

                      {/* Section 2: Invoice Breakdown */}
                      <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-slate-200/70 dark:border-slate-700/70">
                          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            2. Invoice Breakdown
                          </h3>
                          <Link
                            to={`/accountant/student-ledger/${encodeURIComponent(selectedFee.studentId)}`}
                            onClick={() => setSelectedFee(null)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline whitespace-nowrap"
                          >
                            <span>Student Fee Ledger</span>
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
                            <span>Paid Till Date:</span>
                            <span className="tabular-nums whitespace-nowrap">
                              - Rs {activePaid.toLocaleString()}
                            </span>
                          </div>
                        )}
                        {!isNewTypedCharge && advanceApplied > 0 && (
                          <div className="flex flex-wrap justify-between gap-2 text-indigo-600 dark:text-indigo-400">
                            <span>Advance Credit Applied:</span>
                            <span className="tabular-nums whitespace-nowrap">
                              - Rs {advanceApplied.toLocaleString()}
                            </span>
                          </div>
                        )}
                        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 dark:border-slate-700 pt-1.5 font-extrabold text-slate-900 dark:text-white">
                          <span>
                            {!isNewTypedCharge && advanceApplied > 0
                              ? 'Net Due After Credit:'
                              : 'Net Payable Balance:'}
                          </span>
                          <span className="text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap text-sm">
                            Rs {(!isNewTypedCharge && advanceApplied > 0 ? netDueAfterCredit : liveCollectBreakdown.balance).toLocaleString()}
                          </span>
                        </div>
                      </div>

                      {/* Section 3: Adjustments & Policy */}
                      <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-3">
                        <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                          3. Adjustments &amp; Policy
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="collect-discount-policy"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Discount Policy {(!isTuitionHead || isNewTypedCharge) ? '(Tuition Only)' : ''}
                            </label>
                            <select
                              id="collect-discount-policy"
                              disabled={!isTuitionHead || isNewTypedCharge}
                              value={isTuitionHead && !isNewTypedCharge ? selectedDiscountPolicy : 'None'}
                              onChange={(e) => handleDiscountPolicyChange(e.target.value)}
                              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50"
                            >
                              {DISCOUNT_POLICIES.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="collect-late-fine"
                              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1"
                            >
                              Late Fee Fine {isFineSuggested ? '(08th Cutoff)' : ''}
                            </label>
                            <div className="flex items-center gap-2">
                              <input
                                id="collect-late-fine"
                                type="number"
                                min={0}
                                value={lateFineInput}
                                onChange={(e) => {
                                  setIsFineWaived(false);
                                  setLateFineInput(Number(e.target.value) || 0);
                                }}
                                className="w-full min-w-0 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
                              />
                              <Button
                                type="button"
                                variant="outline"
                                onClick={handleToggleWaiveFine}
                                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 shrink-0"
                              >
                                {isFineWaived ? 'Re-Apply' : 'Waive'}
                              </Button>
                            </div>
                          </div>
                        </div>

                        {concessionAvailable && isTuitionHead && !isNewTypedCharge && (
                          <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
                            <Sparkles className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                            <div>
                              <p className="font-bold">Concession Policy Active</p>
                              <p className="text-[11px] mt-0.5">{concessionAvailable.reason}</p>
                            </div>
                          </div>
                        )}

                        {!isNewTypedCharge && studentAdvanceBalance > 0 && (
                          <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-indigo-800 dark:text-indigo-200">
                            <div className="flex items-start gap-2 min-w-0">
                              <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                              <div className="min-w-0">
                                <span>
                                  Advance Credit: <strong className="tabular-nums whitespace-nowrap">Rs {studentAdvanceBalance.toLocaleString()}</strong>
                                </span>
                                <p className="text-[11px] text-indigo-700 dark:text-indigo-300 mt-0.5">
                                  Remaining After: <strong className="tabular-nums whitespace-nowrap">Rs {remainingAdvance.toLocaleString()}</strong>
                                </p>
                              </div>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant={useAdvanceCredit ? 'default' : 'outline'}
                              onClick={() => setUseAdvanceCredit((prev) => !prev)}
                              className="min-h-[44px] md:min-h-[34px] w-full sm:w-auto px-3 text-xs font-semibold rounded-xl shrink-0"
                            >
                              {useAdvanceCredit ? 'Credit Applied' : 'Apply Credit'}
                            </Button>
                          </div>
                        )}

                        {!isNewTypedCharge && isTuitionHead && arrearsSummary.unpaidMonths.length > 0 && (
                          <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
                            <p className="font-bold tabular-nums">
                              Past Arrears: Rs {arrearsSummary.arrearsAmount.toLocaleString()} ({arrearsSummary.unpaidMonths.length} unpaid month{arrearsSummary.unpaidMonths.length === 1 ? '' : 's'})
                            </p>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Right Column: 4. Amount & Wallet Mode */}
                    <div className="lg:col-span-5 p-4 rounded-xl bg-slate-50/90 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-4">
                      <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                        4. Payment Amount &amp; Wallet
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
                          value={paymentAmount}
                          onChange={(e) => setPaymentAmount(e.target.value === '' ? '' : parseFloat(e.target.value))}
                          className="w-full min-h-[50px] rounded-xl bg-white dark:bg-slate-900 border-2 border-emerald-500/50 dark:border-emerald-600/60 px-3.5 text-lg font-extrabold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                        />
                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                          <button
                            type="button"
                            onClick={() => setPaymentAmount(netDueAfterCredit)}
                            className={cn(
                              'px-3 py-1.5 min-h-[38px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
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
                              'px-3 py-1.5 min-h-[38px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
                              Number(paymentAmount) === halfTarget && halfTarget !== netDueAfterCredit
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                            )}
                          >
                            Half (Rs {halfTarget.toLocaleString()})
                          </button>
                          {!isNewTypedCharge && isTuitionHead && arrearsSummary.arrearsAmount > 0 && (
                            <button
                              type="button"
                              onClick={() => setPaymentAmount(clearArrearsTarget)}
                              className={cn(
                                'px-3 py-1.5 min-h-[38px] rounded-lg text-[11px] font-bold border transition-colors tabular-nums whitespace-nowrap',
                                Number(paymentAmount) === clearArrearsTarget && clearArrearsTarget > netDueAfterCredit
                                  ? 'bg-amber-600 text-white border-amber-600'
                                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100'
                              )}
                            >
                              Clear Arrears (Rs {clearArrearsTarget.toLocaleString()})
                            </button>
                          )}
                        </div>
                        {excessToAdvance > 0 && (
                          <p className="mt-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5 tabular-nums">
                            <Wallet className="h-3.5 w-3.5 shrink-0" />
                            Excess &rarr; Advance Wallet: +Rs {excessToAdvance.toLocaleString()}
                          </p>
                        )}
                      </div>

                      <div>
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block mb-1.5">
                          Payment Wallet Mode *
                        </span>
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              { value: 'cash', label: 'Cash Box', sub: 'Cash Wallet' },
                              { value: 'bank', label: 'Bank Deposit', sub: 'Bank Wallet' },
                              { value: 'online', label: 'Online Pay', sub: 'Bank Wallet' },
                              { value: 'cheque', label: 'Cheque', sub: 'Bank Wallet' },
                            ] as const
                          ).map((opt) => {
                            const active = paymentMethod === opt.value;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setPaymentMethod(opt.value)}
                                className={cn(
                                  'min-h-[48px] px-3 py-2 rounded-xl border text-left transition-all',
                                  active
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-emerald-700'
                                )}
                              >
                                <span className="block text-xs font-bold leading-tight whitespace-nowrap">{opt.label}</span>
                                <span
                                  className={cn(
                                    'block text-[10px] leading-tight mt-0.5 whitespace-nowrap',
                                    active ? 'text-emerald-100' : 'text-slate-400 dark:text-slate-400'
                                  )}
                                >
                                  {opt.sub}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Full-Width Unclipped Sticky Action Footer */}
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-700 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSelectedFee(null);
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
                        disabled={isSubmitting}
                        onClick={() => void submitPayment(true)}
                        className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
                      >
                        <Printer className="h-4 w-4 shrink-0" />
                        <span>{isSubmitting ? 'Recording...' : 'Confirm & Print'}</span>
                      </Button>
                      <Button
                        type="submit"
                        disabled={isSubmitting}
                        className="min-h-[44px] w-full sm:w-auto px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-2 whitespace-nowrap"
                      >
                        <Receipt className="h-4 w-4 shrink-0" />
                        <span>{isSubmitting ? 'Saving...' : 'Confirm Receipt'}</span>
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
        title="Fee Receipt Confirmed!"
        subtitle={receiptSuccess ? `Voucher ${receiptSuccess.receiptNo} recorded` : ''}
        maxWidth="lg"
      >
        {receiptSuccess && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-start sm:items-center gap-3">
              <CheckCircle2 className="h-7 w-7 sm:h-8 sm:w-8 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-emerald-900 dark:text-emerald-200 tabular-nums">
                  Rs {receiptSuccess.amountCollected.toLocaleString()} Collected ({receiptSuccess.method.toUpperCase()})
                </p>
                <p className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5 tabular-nums">
                  Student: {receiptSuccess.fee.studentName} &bull; Remaining Due: Rs {receiptSuccess.fee.balance.toLocaleString()}
                  {receiptSuccess.advanceCreated > 0
                    ? ` • Advance Credit: Rs ${receiptSuccess.advanceCreated.toLocaleString()}`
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
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-bold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 flex items-center justify-center gap-1.5 whitespace-normal text-center"
              >
                <Share2 className="h-4 w-4 shrink-0" />
                {isSharingPdf ? 'Preparing PDF...' : 'Share PDF Receipt'}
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
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-bold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 whitespace-normal text-center"
              >
                <Printer className="h-4 w-4 shrink-0" /> Print 2-Part A5 / 80mm Slip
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
                  className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal text-center"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" /> Send WhatsApp Receipt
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

      {/* Bulk Class / All-Classes Challan Generation Modal */}
      <AppModal
        isOpen={isBulkOpen}
        onClose={() => setIsBulkOpen(false)}
        title="Bulk Class & Month-End Challan Generator"
        subtitle="Uses Class Fee Templates + Student Concession Policies with duplicate-safe index"
        maxWidth="lg"
      >
        <form onSubmit={handleBulkClassGenerate} className="space-y-4">
          <div>
            <label
              htmlFor="bulk-class-scope"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
            >
              Target Class Scope
            </label>
            <select
              id="bulk-class-scope"
              value={bulkClassId}
              onChange={(e) => setBulkClassId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
            >
              <option value="__ALL__">All Active Classes ({classes.length} Classes)</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} - Section {c.section} (Template: Rs {(c.defaultMonthlyFee ?? 2500).toLocaleString()})
                </option>
              ))}
            </select>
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
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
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
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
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
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2.5 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkIncludeAnnual}
                onChange={(e) => setBulkIncludeAnnual(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
              />
              <span>Include Annual Charges (once/year, auto-skips already billed)</span>
            </label>
            <label className="flex items-center gap-2.5 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkIncludeOther}
                onChange={(e) => setBulkIncludeOther(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
              />
              <span>Include Other Charges (this cycle, auto-skips already billed)</span>
            </label>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs tabular-nums">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-600 dark:text-slate-300">
                Need Generation:{' '}
                <strong className={cn(bulkScopeStats.needGenerationCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400')}>
                  {bulkScopeStats.needGenerationCount}
                </strong>{' '}
                <span className="text-slate-400">/ {bulkScopeStats.scopedStudentsCount} active</span>
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                Ready to Print:{' '}
                <strong className="text-indigo-600 dark:text-indigo-400">{bulkScopeStats.readyToPrintCount}</strong> unpaid
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Est. New Batch Total:{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  Rs. {bulkScopeStats.estimatedTotal.toLocaleString()}
                </strong>
              </span>
              {(bulkIncludeAnnual || bulkIncludeOther) && (
                <span>
                  {bulkIncludeAnnual ? `Annual: ${bulkScopeStats.annualToBillCount} bill / ${bulkScopeStats.annualSkippedCount} skip` : ''}
                  {bulkIncludeAnnual && bulkIncludeOther ? ' • ' : ''}
                  {bulkIncludeOther ? `Other: ${bulkScopeStats.otherToBillCount} bill / ${bulkScopeStats.otherSkippedCount} skip` : ''}
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 sm:mr-1 shrink-0">
                Export / Print:
              </span>
              <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleBatchPrintClassChallans}
                  className="min-h-[44px] w-full sm:w-auto px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <Printer className="h-4 w-4 shrink-0" /> Batch Print Unpaid ({bulkScopeStats.readyToPrintCount})
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleBatchDownloadPythonPdf()}
                  className="min-h-[44px] w-full sm:w-auto px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5"
                >
                  <FileDown className="h-4 w-4 shrink-0" /> Download A4 PDF
                </Button>
              </div>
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
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold"
              >
                {isSubmitting ? 'Generating...' : 'Generate Challans'}
              </Button>
              <Button
                type="button"
                disabled={isSubmitting}
                onClick={() => runBulkGeneration(true)}
                className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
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
        title="Family Fee Collection (Sibling Bundles)"
        subtitle="Grouped by Father CNIC / Contact Number with consolidated FAM receipt"
        maxWidth="lg"
      >
        {activeFamilyBundle ? (
          <form onSubmit={handleConfirmFamilyBundlePayment} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs">
              <div className="min-w-0">
                <p className="font-bold text-indigo-900 dark:text-indigo-200">
                  Guardian: {activeFamilyBundle.guardianName}
                </p>
                <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                  Adjust sibling pay amounts or late fines before confirming bundle voucher.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setActiveFamilyBundle(null)}
                className="min-h-[44px] w-full sm:w-auto px-3.5 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-200"
              >
                &larr; Back to Families
              </Button>
            </div>

            {/* Step 2 Wallet Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">Collection Wallet Mode:</span>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <Button
                  type="button"
                  size="sm"
                  variant={familyPaymentMethod === 'cash' ? 'default' : 'outline'}
                  onClick={() => setFamilyPaymentMethod('cash')}
                  className="min-h-[44px] flex-1 sm:flex-initial px-3.5 text-xs font-semibold rounded-xl"
                >
                  Cash Box
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={familyPaymentMethod === 'bank' ? 'default' : 'outline'}
                  onClick={() => setFamilyPaymentMethod('bank')}
                  className="min-h-[44px] flex-1 sm:flex-initial px-3.5 text-xs font-semibold rounded-xl"
                >
                  Bank Account
                </Button>
              </div>
            </div>

            <div className="space-y-2.5 max-h-[45dvh] sm:max-h-72 overflow-y-auto pr-1">
              {activeFamilyBundle.rows.map((r, idx) => {
                const priorFine = Math.max(0, Number(r.fee.lateFine) || 0);
                const baseDueExclFine = Math.max(0, (r.fee.totalFee || 0) - priorFine - resolveReceivedAmount(r.fee));
                const totalRowDue = baseDueExclFine + (Number(r.lateFine) || 0);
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
                        Base Due: Rs {baseDueExclFine.toLocaleString()} + Fine: Rs {(Number(r.lateFine) || 0).toLocaleString()} ={' '}
                        <span className="text-rose-600 dark:text-rose-400 font-bold whitespace-nowrap">
                          Total Due: Rs {totalRowDue.toLocaleString()}
                        </span>
                      </p>
                    </div>
                    <div className="sm:col-span-4 min-w-0">
                      <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 block mb-1">
                        Pay (Rs)
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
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
                          className="w-full min-w-0 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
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
                      <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 block mb-1">
                        Late Fine (Rs)
                      </label>
                      <input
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
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
                Bundle Total: Rs{' '}
                {activeFamilyBundle.rows.reduce((s, r) => s + (Number(r.payAmount) || 0), 0).toLocaleString()}
              </div>
              <Button
                type="submit"
                disabled={isSubmitting}
                className="min-h-[44px] w-full sm:w-auto px-5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold flex items-center justify-center"
              >
                {isSubmitting ? 'Processing...' : 'Confirm Family Voucher'}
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
                placeholder="Search guardian, student, RegNo, phone, or CNIC..."
                ariaLabel="Search families"
                accentColor="emerald"
                showResultCount
                resultCount={familyRows.length}
                totalCount={families.length}
                className="flex-1 min-w-0"
              />
              <Button
                type="button"
                variant={familyPendingOnly ? 'default' : 'outline'}
                onClick={() => setFamilyPendingOnly((v) => !v)}
                className={cn(
                  'min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold shrink-0',
                  !familyPendingOnly && 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                )}
              >
                {familyPendingOnly ? 'Showing Pending Only' : 'Pending Only'}
              </Button>
            </div>

            <div className="max-h-[45dvh] sm:max-h-96 overflow-y-auto space-y-2.5 pe-1">
              {familyRows.length === 0 ? (
                <div className="py-10 flex flex-col items-center justify-center text-center gap-2 text-slate-500 dark:text-slate-400">
                  <Users className="h-8 w-8 text-slate-300 dark:text-slate-600" />
                  <p className="text-xs font-medium">
                    {families.length === 0
                      ? 'No active student families found.'
                      : 'No families match your current filter.'}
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
                      Reset Filters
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
                        {fam.guardianName} ({fam.members.length} {fam.members.length === 1 ? 'Child' : 'Children'})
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
                        {pendingSum > 0 ? `Rs ${pendingSum.toLocaleString()} Due` : 'Cleared'}
                      </span>
                      {pendingSum > 0 && (
                        <Button
                          size="sm"
                          onClick={() => openFamilyBundleDialog(fam.members, fam.guardianName)}
                          className="min-h-[44px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                        >
                          Review &amp; Collect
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

      {/* Student Exit Clearance Settlement Modal */}
      <AppModal
        isOpen={isExitOpen}
        onClose={() => {
          setIsExitOpen(false);
          setExitStudentSearch('');
        }}
        title="Student Exit Clearance & SLC Settlement"
        subtitle="Settle pending dues + optional SLC certificate fee before marking student Left"
        maxWidth="md"
      >
        <form onSubmit={handleExitSettlement} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="exit-student-select"
              className="text-xs font-semibold text-slate-700 dark:text-slate-200 block"
            >
              Select Active Student *
            </label>
            <SearchBar
              value={exitStudentSearch}
              onChange={setExitStudentSearch}
              placeholder="Filter student by name, RegNo, phone, CNIC..."
              ariaLabel="Filter active students for exit clearance"
              accentColor="emerald"
              clearOnEscape
              showResultCount
              resultCount={filteredExitStudents.length}
              totalCount={activeEnrolledStudents.length}
            />
            <select
              id="exit-student-select"
              required
              value={exitStudentId}
              onChange={(e) => setExitStudentId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white"
            >
              <option value="">
                {filteredExitStudents.length === 0
                  ? '— No matching active students —'
                  : `— Choose Student (${filteredExitStudents.length}) —`}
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
                  <span>Unpaid Existing Dues:</span>
                  <span className="font-bold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                    Rs {exitPendingTotal.toLocaleString()}
                  </span>
                </div>
                {exitAdv > 0 && (
                  <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs flex items-start gap-2 text-indigo-800 dark:text-indigo-200">
                    <Wallet className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <span>
                      Student has <strong>Rs {exitAdv.toLocaleString()}</strong> in Advance Wallet credit. A clearance note will be logged and sent to the parent so any refundable balance can be issued via Student Fee History.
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
                SLC / Clearance Fee (Rs)
              </label>
              <input
                id="exit-slc-fee"
                type="number"
                min={0}
                value={exitSlcFee}
                onChange={(e) => setExitSlcFee(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold tabular-nums text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label
                htmlFor="exit-wallet-mode"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200 block mb-1.5"
              >
                Wallet Mode
              </label>
              <select
                id="exit-wallet-mode"
                value={exitPayMode}
                onChange={(e) => setExitPayMode(e.target.value as 'cash' | 'bank')}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="cash">Cash Box</option>
                <option value="bank">Bank Account</option>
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
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center"
            >
              {isSubmitting ? 'Settling...' : 'Settle All & Mark Left'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Soft-Delete Fee Confirmation Modal */}
      <AppModal
        isOpen={!!trashTargetFee}
        onClose={() => {
          setTrashTargetFee(null);
          setConfirmPaidDelete(false);
        }}
        title="Move Fee Challan to Trash?"
        subtitle="Soft-deleted challans can be restored anytime from the Trash Audit view"
        maxWidth="sm"
      >
        {trashTargetFee && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Student:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">{trashTargetFee.studentName}</span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Period / Voucher:</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 text-right">
                  {trashTargetFee.month} {trashTargetFee.year} ({trashTargetFee.voucherNo || trashTargetFee.id.slice(0, 8)})
                </span>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Total Fee / Balance:</span>
                <span className="font-extrabold text-rose-600 dark:text-rose-400 text-right tabular-nums">
                  Rs {Number(trashTargetFee.totalFee || 0).toLocaleString()} (Due: Rs {Number(trashTargetFee.balance || 0).toLocaleString()})
                </span>
              </div>
            </div>

            {sanitizeMoney(trashTargetFee.paid) > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2 text-xs text-amber-900 dark:text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>Warning:</strong> This voucher already has{' '}
                    <strong>Rs {Number(trashTargetFee.paid || 0).toLocaleString()}</strong> collected. Moving it to Trash will reverse its posted GL journal.
                  </span>
                </div>
                <label className="flex items-center gap-2.5 min-h-[44px] cursor-pointer font-semibold pt-1">
                  <input
                    type="checkbox"
                    checked={confirmPaidDelete}
                    onChange={(e) => setConfirmPaidDelete(e.target.checked)}
                    className="h-4 w-4 rounded border-amber-400 shrink-0"
                  />
                  <span>I confirm moving this paid voucher to Trash</span>
                </label>
              </div>
            )}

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
                disabled={isDeletingFee || (sanitizeMoney(trashTargetFee.paid) > 0 && !confirmPaidDelete)}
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
