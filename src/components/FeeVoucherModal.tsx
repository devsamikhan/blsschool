import { useState, useMemo, useContext, useEffect } from 'react';
import { Class, FeeRecord, User } from '@/types';
import { Button } from './ui/button';
import { AlertTriangle, FileDown, FileText, MessageCircle, MessageSquareText, Printer, Receipt, Share2, X } from 'lucide-react';
import {
  calculateStudentAdvanceWallet,
  convertNumberToWords,
  getStudentPreviousDuesInvoices,
  isAdvanceFeeRecord,
  isFeeOverdue,
  resolveReceivedAmount,
  roundMoney,
} from '@/lib/financeEngine';
import {
  getFinanceLaunchConfig,
  isFeeRecordOnOrAfterLaunch,
} from '@/lib/finance/launchConfig';
import { getFeeRecordsByStudent } from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import { cn } from '@/lib/utils';
import { AppModal } from './common/AppModal';
import { AuthContext } from '@/contexts/AuthContext/AuthContext';
import { toast } from 'sonner';
import {
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
  shareA4PdfViaWhatsApp,
} from '@/lib/pdf/pythonPrintClient';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import {
  buildBulk3PartChallanHtml,
  buildOfficialFeeMessage,
  computeDaysOverdue,
  extractLastFivePayments,
  formatChallanPaymentMethodBadge,
  formatPdfShareFeedback,
  formatShortMonthYear,
  formatUnpaidMonthsSummary,
  getChallanStatusNote,
  resolveChallanBankInfo,
  resolveChallanSchoolLogoUrl,
  resolveChallanSchoolPhone,
  resolveSignedChallanBalance,
  TWO_PART_A5_COPIES,
} from '@/lib/pdf/bulkChallanPrinter';
import { openSms } from '@/lib/sms';
import { getTenantInitials } from '@/lib/pdf/idCardSpec';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  resolveChallanReference,
  resolveLinkedStudentUser,
  resolveStudentFatherName,
  resolveStudentRegNo,
} from '@/lib/studentIdentity';
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
} from '@/lib/whatsapp';

interface FeeVoucherModalProps {
  isOpen: boolean;
  onClose: () => void;
  fee: FeeRecord | null;
  student?: User | null;
  /** Optional preloaded fee records for the student (skips background lookup when supplied). */
  studentFees?: FeeRecord[];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function FeeVoucherModal({
  isOpen,
  onClose,
  fee,
  student,
  studentFees: studentFeesProp,
}: FeeVoucherModalProps) {
  const authCtx = useContext(AuthContext);
  const activeTenant = authCtx?.activeTenant || null;
  const [printMode, setPrintMode] = useState<'challan3' | 'a4receipt' | 'thermal'>('challan3');
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  const [pendingShareChannel, setPendingShareChannel] = useState<'whatsapp' | 'sms' | null>(null);
  const [fetchedStudentFees, setFetchedStudentFees] = useState<FeeRecord[]>([]);

  useEffect(() => {
    setPendingShareChannel(null);
  }, [isOpen, fee?.id, printMode]);

  useEffect(() => {
    const targetStudentId = fee?.studentId || student?.id;
    if (!isOpen || !targetStudentId || Array.isArray(studentFeesProp)) {
      setFetchedStudentFees([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await getFeeRecordsByStudent(targetStudentId);
        if (!cancelled && Array.isArray(list)) {
          setFetchedStudentFees(list.filter((r) => r && !r.isDeleted));
        }
      } catch {
        // Ignore offline/auth errors in preview modal and rely on reactiveStore records
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, fee?.studentId, student?.id, studentFeesProp]);

  const tenantId = activeTenant?.id || undefined;
  const schoolDisplayName = useMemo(
    () =>
      activeTenant?.schoolName?.trim() ||
      (tenantId && typeof localStorage !== 'undefined'
        ? localStorage.getItem(`bls_school_name_${tenantId}`)?.trim()
        : '') ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')?.trim()) ||
      'BLS School System',
    [activeTenant?.schoolName, tenantId]
  );

  const schoolInitials = useMemo(
    () => getTenantInitials(schoolDisplayName) || 'BLS',
    [schoolDisplayName]
  );

  const schoolLogoUrl = useMemo(
    () =>
      resolveChallanSchoolLogoUrl({
        tenantId,
        tenantLogoUrl: activeTenant?.logoUrl,
      }),
    [tenantId, activeTenant?.logoUrl]
  );

  const schoolPhoneFormatted = useMemo(
    () =>
      resolveChallanSchoolPhone({
        tenantId,
        tenantPhone: activeTenant?.phone,
      }),
    [tenantId, activeTenant?.phone]
  );

  const bankInfo = useMemo(
    () => resolveChallanBankInfo({ tenantId }),
    [tenantId]
  );

  const accountsPhoneFormatted = useMemo(
    () => schoolPhoneFormatted || formatPkPhone(activeTenant?.phone || '') || 'N/A',
    [schoolPhoneFormatted, activeTenant?.phone]
  );
  const accountsWaDigits = useMemo(
    () => normalizeWaDigits(schoolPhoneFormatted || activeTenant?.phone || '') || '923000136840',
    [schoolPhoneFormatted, activeTenant?.phone]
  );

  const allUsers = useMemo(
    () => (isOpen ? reactiveStore.getCollection<User>('users', tenantId) : []),
    [isOpen, tenantId]
  );
  const allFeeRecords = useMemo(
    () => (isOpen ? reactiveStore.getCollection<FeeRecord>('feeRecords', tenantId) : []),
    [isOpen, tenantId]
  );
  const allClasses = useMemo(
    () => (isOpen ? reactiveStore.getCollection<Class>('classes', tenantId) : []),
    [isOpen, tenantId]
  );

  const { resolvedStudent, isOrphanedStudent } = useMemo(
    () => resolveLinkedStudentUser(fee, student, allUsers),
    [fee, student, allUsers]
  );

  const studentClass = useMemo(
    () =>
      allClasses.find((c) => c.id === (fee?.classId || resolvedStudent?.classId)),
    [allClasses, fee?.classId, resolvedStudent?.classId]
  );

  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    [activeTenant]
  );

  const printActor = resolveCurrentPrintActor();

  const paymentsList = useMemo(
    () => (Array.isArray(fee?.payments) ? fee.payments : []),
    [fee?.payments]
  );

  const studentFeeRecords = useMemo(() => {
    if (!fee) return [];
    const targetId = fee.studentId;
    const byId = new Map<string, FeeRecord>();
    const addList = (list: FeeRecord[] | undefined) => {
      if (!Array.isArray(list)) return;
      for (const rec of list) {
        if (!rec || rec.isDeleted || rec.studentId !== targetId) continue;
        byId.set(rec.id, rec);
      }
    };
    addList(allFeeRecords);
    addList(fetchedStudentFees);
    addList(studentFeesProp);
    if (!byId.has(fee.id)) {
      byId.set(fee.id, fee);
    }
    return Array.from(byId.values());
  }, [fee, allFeeRecords, fetchedStudentFees, studentFeesProp]);

  const lastFivePayments = useMemo(
    () => (fee ? extractLastFivePayments(studentFeeRecords, fee) : []),
    [studentFeeRecords, fee]
  );

  const receivedByInfo = useMemo(() => {
    const latestPayment = paymentsList[paymentsList.length - 1];
    const rawReceiver = (latestPayment?.receivedBy || fee?.recordedBy || '').trim();
    const isPaidOrReceipt =
      Boolean(fee) &&
      (fee!.status === 'paid' ||
        fee!.status === 'partial' ||
        (fee!.paid || 0) > 0 ||
        paymentsList.length > 0 ||
        printMode === 'a4receipt' ||
        printMode === 'thermal');

    if (paymentsList.length === 0 && !rawReceiver) {
      return {
        isPaidOrReceipt,
        name: 'Unpaid / Counter Pending',
        role: 'Pending',
        label: 'Unpaid / Counter Pending',
      };
    }

    const actorIsViewer = ['parent', 'student'].includes(
      (printActor.role || '').toLowerCase()
    );
    const effectiveName = rawReceiver || (actorIsViewer ? 'Accounts Office' : printActor.name);
    const matchedUser = allUsers.find(
      (u) => u.name === effectiveName || u.schoolId === effectiveName || u.id === effectiveName
    );
    const resolvedName = matchedUser?.name || effectiveName;
    const resolvedRole =
      matchedUser?.role ||
      (!actorIsViewer && effectiveName === printActor.name ? printActor.role : 'accountant');
    const roleLabel = formatRoleLabel(resolvedRole);
    return {
      isPaidOrReceipt,
      name: resolvedName,
      role: roleLabel,
      label: formatActorLabel(resolvedName, roleLabel, printActor),
    };
  }, [fee, paymentsList, printMode, printActor, allUsers]);

  const concessionDisplay = Number(fee?.concessionAmount ?? 0) || 0;
  const appliedLateFine = Number(fee?.lateFine ?? 0) || 0;
  const baseDisplayFee = fee
    ? fee.baseFee !== undefined && fee.baseFee !== null
      ? Number(fee.baseFee) || 0
      : Math.max(0, (Number(fee.totalFee) || 0) + concessionDisplay - appliedLateFine)
    : 0;
  const feeBreakdown = useMemo(() => {
    if (!fee) {
      return {
        tuitionFee: 0,
        annualCharges: 0,
        otherCharges: 0,
        totalPayable: 0,
        receivedAmount: 0,
      };
    }
    const feeExt = fee as FeeRecord & { annualCharges?: number; otherCharges?: number };
    const netBase = Math.max(0, baseDisplayFee - concessionDisplay);
    const rawTotal = Number(fee.totalFee) || 0;
    const hasExplicitAnnual = feeExt.annualCharges !== undefined && feeExt.annualCharges !== null;
    const hasExplicitOther = feeExt.otherCharges !== undefined && feeExt.otherCharges !== null;
    let tuitionFee = 0;
    let annualCharges = 0;
    let otherCharges = 0;

    if (hasExplicitAnnual || hasExplicitOther) {
      annualCharges = hasExplicitAnnual ? Math.max(0, Number(feeExt.annualCharges) || 0) : 0;
      otherCharges = hasExplicitOther ? Math.max(0, Number(feeExt.otherCharges) || 0) : 0;
      if (fee.feeType === 'annual' && annualCharges === 0 && otherCharges === 0) {
        annualCharges = netBase;
      } else if (
        (fee.feeType === 'other' ||
          fee.feeType === 'exam' ||
          fee.feeType === 'transport' ||
          fee.feeType === 'admission') &&
        annualCharges === 0 &&
        otherCharges === 0
      ) {
        otherCharges = netBase;
      } else if (
        Math.abs(netBase + appliedLateFine - rawTotal) <= 1 &&
        netBase >= annualCharges + otherCharges
      ) {
        tuitionFee = Math.max(0, netBase - annualCharges - otherCharges);
      } else {
        tuitionFee = netBase;
      }
    } else if (fee.feeType === 'annual') {
      annualCharges = netBase;
    } else if (
      fee.feeType === 'other' ||
      fee.feeType === 'exam' ||
      fee.feeType === 'transport' ||
      fee.feeType === 'admission'
    ) {
      otherCharges = netBase;
    } else {
      tuitionFee = netBase;
    }

    const receivedAmount = resolveReceivedAmount(fee);
    const totalPayable =
      rawTotal > 0 ? rawTotal : tuitionFee + annualCharges + otherCharges + appliedLateFine;
    return { tuitionFee, annualCharges, otherCharges, totalPayable, receivedAmount };
  }, [fee, baseDisplayFee, concessionDisplay, appliedLateFine]);
  const issueDateLabel = useMemo(() => new Date().toLocaleDateString('en-GB'), []);
  const classDefaultLateFine = useMemo(() => {
    const rawFine = studentClass?.defaultLateFine;
    if (rawFine !== undefined && rawFine !== null && Number.isFinite(Number(rawFine))) {
      return Math.max(0, Number(rawFine));
    }
    return 300;
  }, [studentClass?.defaultLateFine]);
  const standardLateFine = appliedLateFine > 0 ? appliedLateFine : classDefaultLateFine;
  const challanStatusLower = (fee?.status || '').toLowerCase();
  const isChallanStatusPaid = challanStatusLower === 'paid';
  const prevDuesInfo = useMemo(() => {
    if (!fee) {
      return {
        prevArrearsAmount: 0,
        prevUnpaidMonths: [] as string[],
        prevUnpaidLabel: '',
        combinedWithArrears: 0,
      };
    }
    const filtered = studentFeeRecords.filter(
      (f) => f && !f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)
    );
    const rows = getStudentPreviousDuesInvoices(filtered, fee.id, fee.month, fee.year);
    const prevArrearsAmount = roundMoney(rows.reduce((sum, row) => sum + row.balance, 0));
    const prevUnpaidMonths = rows
      .map((row) => formatShortMonthYear(row.fee.month, row.fee.year))
      .filter(Boolean);
    const prevUnpaidLabel = formatUnpaidMonthsSummary(prevUnpaidMonths);
    const rawBal =
      fee.balance ?? Math.max(0, (fee.totalFee || 0) - feeBreakdown.receivedAmount);
    const currentDue = isChallanStatusPaid ? 0 : Math.max(0, rawBal);
    const combinedWithArrears =
      prevArrearsAmount > 0 ? roundMoney(currentDue + prevArrearsAmount) : currentDue;
    return {
      prevArrearsAmount,
      prevUnpaidMonths,
      prevUnpaidLabel,
      combinedWithArrears,
    };
  }, [
    fee,
    studentFeeRecords,
    launchConfig,
    feeBreakdown.receivedAmount,
    isChallanStatusPaid,
  ]);
  const { signedBalanceInfo, advanceWalletCredit } = useMemo(() => {
    const effectivePaidForVoucher = isChallanStatusPaid
      ? Math.max(feeBreakdown.totalPayable, feeBreakdown.receivedAmount)
      : feeBreakdown.receivedAmount;
    const shouldCheckAdvance =
      Boolean(fee) && (isChallanStatusPaid || (fee ? isAdvanceFeeRecord(fee) : false));
    const feePool =
      shouldCheckAdvance && fee
        ? studentFeeRecords.some((f) => f.id === fee.id)
          ? studentFeeRecords
          : [...studentFeeRecords, fee]
        : [];
    const advanceBalance = shouldCheckAdvance
      ? calculateStudentAdvanceWallet(feePool).advanceBalance
      : 0;
    const resolved = resolveSignedChallanBalance(
      feeBreakdown.totalPayable,
      effectivePaidForVoucher,
      advanceBalance
    );
    return {
      signedBalanceInfo: resolved.signedBalanceInfo,
      advanceWalletCredit: resolved.advanceWalletCredit,
    };
  }, [isChallanStatusPaid, feeBreakdown.totalPayable, feeBreakdown.receivedAmount, fee, studentFeeRecords]);
  const rawComputedBalance = fee
    ? fee.balance ?? Math.max(0, (fee.totalFee || 0) - (fee.paid || 0))
    : 0;
  const computedBalance = isChallanStatusPaid ? 0 : Math.max(0, rawComputedBalance);
  const printableAmount = fee
    ? isChallanStatusPaid
      ? 0
      : computedBalance > 0
        ? computedBalance
        : fee.totalFee
    : 0;
  const payableByDueDate = Math.max(0, printableAmount - appliedLateFine);
  const payableAfterDueDate = isChallanStatusPaid
    ? feeBreakdown.totalPayable
    : payableByDueDate + standardLateFine;
  const isAlreadyOverdue = fee && !isChallanStatusPaid
    ? fee.status === 'overdue' || appliedLateFine > 0 || isFeeOverdue(fee)
    : false;
  const primaryPayableAmount = fee
    ? isChallanStatusPaid
      ? 0
      : computedBalance > 0
        ? isAlreadyOverdue
          ? printableAmount
          : payableByDueDate
        : printableAmount
    : 0;
  const challanAmountInWords = convertNumberToWords(feeBreakdown.totalPayable);
  const amountInWords = convertNumberToWords(primaryPayableAmount);
  const hasConfirmedReceiver =
    receivedByInfo.isPaidOrReceipt &&
    feeBreakdown.receivedAmount > 0 &&
    receivedByInfo.name !== 'Unpaid / Counter Pending';
  const regNoLabel = useMemo(
    () => resolveStudentRegNo({ student: resolvedStudent, fee, allUsers, fallback: 'N/A' }),
    [resolvedStudent, fee, allUsers]
  );
  const fatherLabel = useMemo(
    () => resolveStudentFatherName({ student: resolvedStudent, fee, allUsers, fallback: '—' }),
    [resolvedStudent, fee, allUsers]
  );
  const challanRef = useMemo(
    () => resolveChallanReference(fee, regNoLabel),
    [fee, regNoLabel]
  );
  const feeTypeBadgeLabel =
    fee?.feeType && fee.feeType !== 'monthly' ? `${fee.feeType} fee` : '';
  const rawContact = resolvedStudent?.whatsappPhone || resolvedStudent?.phone || '';
  const contactLabel = formatPkPhone(rawContact) || rawContact || '';
  const printedTimestamp = new Date().toLocaleString('en-GB');
  const latestPayment = paymentsList[paymentsList.length - 1];
  const challanDaysOverdue = isChallanStatusPaid ? 0 : computeDaysOverdue(fee?.dueDate);
  const challanPaidMethodLabel = isChallanStatusPaid
    ? formatChallanPaymentMethodBadge(
        latestPayment?.method || fee?.paymentMode || lastFivePayments[0]?.method || ''
      )
    : '';
  const challanPaidDateLabel = useMemo(() => {
    if (!isChallanStatusPaid) return '';
    const raw = latestPayment?.date || fee?.paidAt || lastFivePayments[0]?.date || '';
    if (!raw) return '';
    const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
    const parsed = ymd
      ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))
      : new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw.slice(0, 12);
    return parsed.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }, [isChallanStatusPaid, latestPayment?.date, fee?.paidAt, lastFivePayments]);
  const challanPaidBadgeText = [challanPaidMethodLabel, challanPaidDateLabel]
    .filter(Boolean)
    .join(' \u2022 ');
  const challanStatusNote = getChallanStatusNote(challanStatusLower || 'pending');
  const challanWmConfig = useMemo(() => {
    if (challanStatusLower === 'paid') {
      return { text: 'PAID', color: 'rgba(4,120,87,0.06)', pillBg: '#047857', noteColor: '#047857' };
    }
    if (challanStatusLower === 'overdue') {
      return { text: 'OVERDUE', color: 'rgba(190,18,60,0.07)', pillBg: '#BE123C', noteColor: '#BE123C' };
    }
    if (challanStatusLower === 'partial') {
      return { text: 'PARTIAL', color: 'rgba(180,83,9,0.06)', pillBg: '#B45309', noteColor: '#B45309' };
    }
    return { text: '', color: '', pillBg: '#0f172a', noteColor: '#475569' };
  }, [challanStatusLower]);

  const handlePrint = () => {
    if (!fee) return;

    const safeSlug = (fee.studentName || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const voucherNoSlug = challanRef.replace(/[^a-zA-Z0-9_-]+/g, '');

    if (printMode === 'challan3') {
      const studentObj: User =
        resolvedStudent ||
        ({
          id: fee.studentId,
          name: fee.studentName,
          classId: fee.classId,
          regNo: regNoLabel !== 'N/A' ? regNoLabel : undefined,
          fatherName: fatherLabel !== '—' ? fatherLabel : undefined,
          phone: contactLabel || undefined,
          monthlyFee: baseDisplayFee,
        } as User);
      const normalizedFeeForPrint: FeeRecord = isChallanStatusPaid
        ? { ...fee, balance: 0, status: 'paid' }
        : fee;
      const html2Part = buildBulk3PartChallanHtml(
        [
          {
            student: studentObj,
            cls: studentClass,
            studentFees: studentFeeRecords,
            singleFee: normalizedFeeForPrint,
          },
        ],
        {
          monthYear: `${fee.month} ${fee.year}`.trim(),
          launchConfig,
          lateFine: isChallanStatusPaid ? 0 : standardLateFine,
          schoolName: schoolDisplayName,
          schoolPhone: schoolPhoneFormatted,
          schoolLogoUrl,
          bankInfo: bankInfo || undefined,
          tenantId,
          allUsers,
          printedByName: printActor.name,
          printedByRole: printActor.role,
          receivedByName:
            receivedByInfo.isPaidOrReceipt && receivedByInfo.name !== 'Unpaid / Counter Pending'
              ? receivedByInfo.name
              : undefined,
          receivedByRole:
            receivedByInfo.isPaidOrReceipt && receivedByInfo.name !== 'Unpaid / Counter Pending'
              ? receivedByInfo.role
              : undefined,
        }
      );
      const res = printHtmlContentSafely(html2Part, {
        title: `BLS 2-Part A5 Fee Challan - ${fee.studentName || 'Student'}`,
        downloadFallbackFilename: `BLS_Challan_2xA5_${safeSlug}_${voucherNoSlug}.html`,
      });
      if (res.method === 'download') {
        toast.info('Direct print unavailable on this device — downloaded printable 2×A5 challan instead.');
      } else if (!res.ok || res.method === 'blocked') {
        toast.error(
          'Unable to start printing on this device. Please use Save & Open PDF instead.',
          { duration: 6000 }
        );
      }
      return;
    }

    const printContent = document.getElementById('fee-voucher-print-area');
    if (!printContent) return;

    const safeTitle = escapeHtml(fee.studentName || 'Student');
    const rawOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const safeBaseTag = /^https?:\/\//i.test(rawOrigin) ? `<base href="${escapeHtml(rawOrigin)}/" />` : '';
    const pageRule =
      printMode === 'thermal'
        ? 'size: 80mm auto; margin: 3mm;'
        : 'size: A4 portrait; margin: 12mm;';

    const fullHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          ${safeBaseTag}
          <title>Fee Receipt - ${safeTitle}</title>
          <style>
            @page {
              ${pageRule}
            }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: ${printMode === 'thermal' ? '6px' : printMode === 'challan3' ? '4px' : '8px'};
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
              color: #0f172a;
              background: #ffffff;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .challan3-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 8px;
              width: 100%;
              align-items: stretch;
            }
            .challan3-grid .voucher-part {
              margin-bottom: 0 !important;
              padding: 9px 10px !important;
              border-radius: 8px !important;
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              min-height: 186mm;
            }
            @media print {
              .no-print { display: none !important; }
              body { margin: 0; padding: 0; }
              .voucher-part {
                padding: ${printMode === 'challan3' ? '8px 9px' : '16px 20px'} !important;
                margin-bottom: 0 !important;
                border-radius: 8px !important;
              }
              .challan3-grid .voucher-part .mb-4 { margin-bottom: 5px !important; }
              .challan3-grid .voucher-part .py-3 { padding-top: 4px !important; padding-bottom: 4px !important; }
              .challan3-grid .voucher-part .mt-4 { margin-top: 6px !important; }
              .challan3-grid .voucher-part .w-10,
              .challan3-grid .voucher-part .w-12,
              .challan3-grid .voucher-part .sm\\:w-12 { width: 28px !important; height: 28px !important; }
              .challan3-grid .voucher-part .text-xl,
              .challan3-grid .voucher-part .sm\\:text-xl { font-size: 13px !important; }
              .challan3-grid .voucher-part .text-lg,
              .challan3-grid .voucher-part .sm\\:text-lg { font-size: 12px !important; }
              .challan3-grid .voucher-part .text-sm { font-size: 11px !important; }
              .challan3-grid .voucher-part .text-xs { font-size: 9.5px !important; }
            }
            .voucher-part {
              border: 2px dashed #cbd5e1;
              border-radius: 12px;
              padding: 14px 16px;
              margin-bottom: 12px;
              background: #ffffff;
              position: relative;
              page-break-inside: avoid;
              break-inside: avoid;
              color: #0f172a;
            }
            .voucher-part:last-child {
              margin-bottom: 0;
            }
            .thermal-slip {
              width: 74mm;
              max-width: 80mm;
              margin: 0 auto;
              padding: 14px;
              background: #ffffff;
              color: #020617;
              border: 1px solid #cbd5e1;
              border-radius: 8px;
              font-family: "Courier New", Courier, monospace;
              font-size: 11px;
              line-height: 1.4;
            }
            .flex { display: flex; }
            .inline-flex { display: inline-flex; }
            .flex-col { flex-direction: column; }
            .flex-wrap { flex-wrap: wrap; }
            .justify-between { justify-content: space-between; }
            .items-start { align-items: flex-start; }
            .items-center { align-items: center; }
            .items-baseline { align-items: baseline; }
            .min-w-0 { min-width: 0; }
            .shrink-0 { flex-shrink: 0; }
            .grid { display: grid; }
            .grid-cols-1 { grid-template-columns: repeat(1, minmax(0, 1fr)); }
            .grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            @media (min-width: 640px), print {
              .sm\\:grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
              .sm\\:text-right { text-align: right; }
              .sm\\:p-5 { padding: 16px; }
              .sm\\:gap-6 { gap: 24px; }
              .sm\\:text-base { font-size: 16px; }
              .sm\\:text-lg { font-size: 18px; }
              .sm\\:text-xl { font-size: 20px; }
              .sm\\:w-12 { width: 48px; }
              .sm\\:h-12 { height: 48px; }
              .sm\\:mr-0 { margin-right: 0; }
              .sm\\:block { display: block; }
              .sm\\:mb-1 { margin-bottom: 4px; }
              .sm\\:tracking-\\[0\\.2em\\] { letter-spacing: 0.2em; }
            }
            .relative { position: relative; }
            .gap-0 { gap: 0; }
            .gap-2 { gap: 8px; }
            .gap-3 { gap: 12px; }
            .gap-4 { gap: 16px; }
            .gap-6 { gap: 24px; }
            .w-10 { width: 40px; }
            .h-10 { height: 40px; }
            .w-12 { width: 48px; }
            .h-12 { height: 48px; }
            .w-full { width: 100%; }
            .h-full { height: 100%; }
            .h-px { height: 1px; }
            .max-w-xs { max-width: 20rem; }
            .mx-auto { margin-left: auto; margin-right: auto; }
            .p-2 { padding: 8px; }
            .p-2\\.5 { padding: 10px; }
            .p-3 { padding: 12px; }
            .p-3\\.5 { padding: 14px; }
            .p-5 { padding: 16px; }
            .p-6 { padding: 20px; }
            .px-3 { padding-left: 12px; padding-right: 12px; }
            .px-4 { padding-left: 16px; padding-right: 16px; }
            .py-1 { padding-top: 4px; padding-bottom: 4px; }
            .py-3 { padding-top: 12px; padding-bottom: 12px; }
            .pt-1 { padding-top: 4px; }
            .pt-2 { padding-top: 8px; }
            .pb-2 { padding-bottom: 8px; }
            .pb-3 { padding-bottom: 12px; }
            .mb-1 { margin-bottom: 4px; }
            .mb-3 { margin-bottom: 10px; }
            .mb-4 { margin-bottom: 14px; }
            .mb-6 { margin-bottom: 18px; }
            .mr-1\\.5 { margin-right: 6px; }
            .mt-0\\.5 { margin-top: 2px; }
            .mt-1 { margin-top: 4px; }
            .mt-2 { margin-top: 8px; }
            .mt-4 { margin-top: 16px; }
            .last\\:mb-0:last-child { margin-bottom: 0; }
            .space-y-1 > * + * { margin-top: 4px; }
            .space-y-1\\.5 > * + * { margin-top: 6px; }
            .space-y-3 > * + * { margin-top: 10px; }
            .rounded-lg { border-radius: 8px; }
            .rounded-xl { border-radius: 12px; }
            .border { border: 1px solid #e2e8f0; }
            .border-2 { border-width: 2px; border-style: solid; }
            .border-y { border-top: 1px solid #f1f5f9; border-bottom: 1px solid #f1f5f9; }
            .border-t { border-top: 1px solid #cbd5e1; }
            .border-b { border-bottom: 1px solid #cbd5e1; }
            .border-dashed { border-style: dashed !important; }
            .border-slate-100 { border-color: #f1f5f9; }
            .border-slate-200 { border-color: #e2e8f0; }
            .border-slate-300 { border-color: #cbd5e1; }
            .border-slate-400 { border-color: #94a3b8; }
            .bg-white { background-color: #ffffff; }
            .bg-slate-50 { background-color: #f8fafc; }
            .bg-slate-200 { background-color: #e2e8f0; }
            .bg-slate-900 { background-color: #0f172a; }
            .text-white { color: #ffffff; }
            .text-slate-400 { color: #94a3b8; }
            .text-slate-500 { color: #64748b; }
            .text-slate-600 { color: #475569; }
            .text-slate-700 { color: #334155; }
            .text-slate-900 { color: #0f172a; }
            .text-slate-950 { color: #020617; }
            .text-rose-600 { color: #e11d48; }
            .text-emerald-600 { color: #059669; }
            .text-emerald-700 { color: #047857; }
            .opacity-60 { opacity: 0.65; }
            .object-contain { object-fit: contain; }
            .brightness-0.invert { filter: brightness(0) invert(1); }
            .font-mono { font-family: "Courier New", Courier, monospace; }
            .font-semibold { font-weight: 600; }
            .font-bold { font-weight: 700; }
            .font-black { font-weight: 900; }
            .uppercase { text-transform: uppercase; }
            .italic { font-style: italic; }
            .text-left { text-align: left; }
            .text-center { text-align: center; }
            .text-right { text-align: right; }
            .leading-none { line-height: 1; }
            .whitespace-nowrap { white-space: nowrap; }
            .break-words { overflow-wrap: break-word; word-break: break-word; }
            .break-all { word-break: break-all; }
            .tabular-nums { font-variant-numeric: tabular-nums; }
            .tracking-tighter { letter-spacing: -0.04em; }
            .tracking-wider { letter-spacing: 0.05em; }
            .tracking-widest { letter-spacing: 0.1em; }
            .tracking-\\[0\\.12em\\] { letter-spacing: 0.12em; }
            .tracking-\\[0\\.2em\\] { letter-spacing: 0.2em; }
            .text-\\[8px\\] { font-size: 8px; }
            .text-\\[9px\\] { font-size: 9px; }
            .text-\\[10px\\] { font-size: 10px; }
            .text-xs { font-size: 12px; }
            .text-sm { font-size: 14px; }
            .text-base { font-size: 16px; }
            .text-lg { font-size: 18px; }
            .text-xl { font-size: 20px; }
            h4, p { margin: 0; }
          </style>
        </head>
        <body>
          ${printContent.innerHTML}
        </body>
      </html>
    `;

    const res = printHtmlContentSafely(fullHtml, {
      title: `Fee Receipt - ${fee.studentName || 'Student'}`,
      downloadFallbackFilename: `Fee_Receipt_${safeSlug}_${voucherNoSlug}.html`,
    });

    if (res.method === 'download') {
      toast.info('Direct print unavailable on this device — downloaded printable voucher instead.');
    } else if (!res.ok || res.method === 'blocked') {
      toast.error(
        'Unable to start printing on this device. Please use Download A4 PDF instead.',
        { duration: 6000 }
      );
    }
  };

  const buildVoucherPdfConfig = () => {
    if (!fee) return null;
    const endpoint = printMode === 'challan3' ? ('challan' as const) : ('receipt' as const);
    const schoolName = schoolDisplayName;
    const voucherNo = challanRef;
    const safeSlug = (fee.studentName || 'student').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const filename = `BLS_${endpoint}_${safeSlug}_${voucherNo.replace(/[^a-zA-Z0-9_-]+/g, '')}.pdf`;
    const payload = {
      schoolName,
      schoolPhone: schoolPhoneFormatted,
      schoolLogoUrl,
      bankInfo: bankInfo || undefined,
      mode: printMode,
      orientation: printMode === 'challan3' ? 'landscape' : 'portrait',
      voucherNo,
      studentId: fee.studentId,
      studentName: fee.studentName,
      fatherName: fatherLabel,
      regNo: regNoLabel,
      contact: contactLabel || 'N/A',
      className: fee.className,
      month: fee.month,
      year: fee.year,
      dueDate: fee.dueDate,
      status: fee.status,
      daysOverdue: challanDaysOverdue,
      paidMethodLabel: challanPaidMethodLabel || undefined,
      paidDateLabel: challanPaidDateLabel || undefined,
      statusNote: challanStatusNote,
      paymentMode: latestPayment?.method || fee.paymentMode || undefined,
      feeType: fee.feeType,
      baseFee: baseDisplayFee,
      tuitionFee: feeBreakdown.tuitionFee,
      annualCharges: feeBreakdown.annualCharges,
      otherCharges: feeBreakdown.otherCharges,
      annualAndOther: feeBreakdown.annualCharges + feeBreakdown.otherCharges,
      prevArrearsAmount: prevDuesInfo.prevArrearsAmount,
      prevUnpaidMonths: prevDuesInfo.prevUnpaidMonths,
      combinedWithArrears: prevDuesInfo.combinedWithArrears,
      concessionAmount: concessionDisplay,
      concessionType: fee.concessionType || 'Policy',
      lateFine: isChallanStatusPaid ? 0 : appliedLateFine,
      appliedLateFine,
      standardLateFine: isChallanStatusPaid ? 0 : standardLateFine,
      totalFee: fee.totalFee,
      totalPayable: feeBreakdown.totalPayable,
      totalWithinDue: feeBreakdown.totalPayable,
      totalAfterDue:
        !isChallanStatusPaid && computedBalance > 0 && appliedLateFine === 0
          ? feeBreakdown.totalPayable + standardLateFine
          : feeBreakdown.totalPayable,
      receivedAmount: feeBreakdown.receivedAmount,
      paid: fee.paid || 0,
      balance: isChallanStatusPaid ? 0 : computedBalance,
      signedBalance: isChallanStatusPaid ? Math.max(0, signedBalanceInfo.signedBalance) : signedBalanceInfo.signedBalance,
      issueDate: issueDateLabel,
      primaryPayableAmount: printMode === 'challan3' ? (isChallanStatusPaid ? 0 : feeBreakdown.totalPayable) : primaryPayableAmount,
      payableAfterDueDate:
        printMode === 'challan3'
          ? !isChallanStatusPaid && computedBalance > 0 && appliedLateFine === 0
            ? computedBalance + standardLateFine
            : feeBreakdown.totalPayable
          : payableAfterDueDate,
      amountInWords: printMode === 'challan3' ? challanAmountInWords : amountInWords,
      paymentHistory: lastFivePayments,
      payments: printMode === 'challan3' ? lastFivePayments : paymentsList,
      printedBy: printActor.label,
      printedByName: printActor.name,
      printedByRole: printActor.roleLabel,
      receivedBy:
        printMode === 'challan3'
          ? hasConfirmedReceiver
            ? receivedByInfo.label
            : undefined
          : receivedByInfo.isPaidOrReceipt
            ? receivedByInfo.label
            : undefined,
      receivedByName:
        printMode === 'challan3'
          ? hasConfirmedReceiver
            ? receivedByInfo.name
            : undefined
          : receivedByInfo.isPaidOrReceipt
            ? receivedByInfo.name
            : undefined,
      receivedByRole:
        printMode === 'challan3'
          ? hasConfirmedReceiver
            ? receivedByInfo.role
            : undefined
          : receivedByInfo.isPaidOrReceipt
            ? receivedByInfo.role
            : undefined,
      printedAt: printedTimestamp,
    };
    return { endpoint, payload, filename, voucherNo };
  };

  const handlePythonA4Pdf = async () => {
    const cfg = buildVoucherPdfConfig();
    if (!cfg) return;
    setIsDownloadingPdf(true);
    try {
      const res = await downloadSmartA4Pdf(cfg.endpoint, cfg.payload, cfg.filename);
      if (res.ok && res.mode === 'python_pdf') {
        toast.success('A4 PDF saved & opened via Python PDF Engine.');
      } else if (res.ok && res.mode === 'client_pdf') {
        toast.success('Official A4 PDF saved (Built-in Offline PDF Engine).');
      } else {
        toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
        handlePrint();
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const buildShareMessage = (kind: 'challan' | 'receipt', referenceNo: string, plainText = false) =>
    fee
      ? buildOfficialFeeMessage({
          kind,
          schoolName: schoolDisplayName,
          studentName: fee.studentName,
          regNo: regNoLabel,
          className: fee.className,
          fatherName: fatherLabel,
          periodLabel: `${fee.month} ${fee.year}`,
          referenceNo,
          status: fee.status,
          totalFee: feeBreakdown.totalPayable,
          paidAmount: feeBreakdown.receivedAmount,
          advanceCredit: advanceWalletCredit,
          prevArrearsAmount: prevDuesInfo.prevArrearsAmount,
          prevUnpaidMonths: prevDuesInfo.prevUnpaidMonths,
          dueDate: fee.dueDate
            ? new Date(fee.dueDate).toLocaleDateString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })
            : undefined,
          lateFine: isChallanStatusPaid || appliedLateFine > 0 ? 0 : standardLateFine,
          daysOverdue: isChallanStatusPaid ? 0 : computeDaysOverdue(fee.dueDate),
          schoolPhone: schoolPhoneFormatted,
          plainText,
        })
      : '';

  const resolveShareTargetPhone = () => {
    const actorRoleLower = (authCtx?.user?.role || printActor.role || '').toLowerCase();
    const isParentOrStudentViewer =
      actorRoleLower === 'parent' || actorRoleLower === 'student';
    const selfWaDigits = normalizeWaDigits(
      authCtx?.user?.whatsappPhone || authCtx?.user?.phone || ''
    );
    const studentWaDigits = normalizeWaDigits(contactLabel);
    return isParentOrStudentViewer
      ? activeTenant?.phone
        ? accountsPhoneFormatted
        : undefined
      : contactLabel && (!selfWaDigits || studentWaDigits !== selfWaDigits)
        ? contactLabel
        : undefined;
  };

  const handleSharePdfWhatsApp = async () => {
    const cfg = buildVoucherPdfConfig();
    if (!cfg || !fee) return;
    setIsDownloadingPdf(true);
    try {
      const kind = cfg.endpoint === 'challan' ? 'challan' : 'receipt';
      const caption = buildShareMessage(kind, cfg.voucherNo, false);
      const targetPhone = resolveShareTargetPhone();
      const res = await shareA4PdfViaWhatsApp(cfg.endpoint, cfg.payload, cfg.filename, {
        title: `${fee.studentName} - ${cfg.voucherNo}`,
        text: caption,
        phone: targetPhone,
      });
      if (res.ok) {
        const feedback = formatPdfShareFeedback(
          res.nativeResult?.method,
          res.filename,
          Boolean(targetPhone),
          {
            whatsAppOpened: res.nativeResult?.whatsAppOpened,
            whatsAppReason: res.nativeResult?.whatsAppReason,
          }
        );
        if (feedback.tone === 'warning') {
          toast.warning(feedback.message, { duration: 7000 });
        } else if (feedback.tone === 'info') {
          toast.info(feedback.message, { duration: 7000 });
        } else {
          toast.success(feedback.message);
        }
        setPendingShareChannel(null);
      } else {
        toast.error('Unable to generate PDF for sharing.');
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleSendSms = async () => {
    if (!fee) return;
    const kind = printMode === 'challan3' ? 'challan' : 'receipt';
    const message = buildShareMessage(kind, challanRef, true);
    const targetPhone = resolveShareTargetPhone() || contactLabel;
    await openSms({
      phone: targetPhone || '',
      message,
      recipientName: fee.studentName,
    });
    setPendingShareChannel(null);
  };

  if (!fee) {
    return (
      <AppModal
        isOpen={false}
        onClose={onClose}
        title="Financial Challan & Receipt"
        subtitle="2×A5 Challan, A4 Receipt & 80mm Slip"
        maxWidth="2xl"
      >
        {null}
      </AppModal>
    );
  }

  const VoucherPart = ({
    title,
    accentColor = '#0f172a',
    softBg = '#f8fafc',
  }: {
    title: string;
    accentColor?: string;
    softBg?: string;
  }) => (
    <div
      className="voucher-part p-3 sm:p-4 bg-white rounded-xl border mb-0 relative overflow-hidden text-slate-900 min-w-0 flex flex-col justify-between"
      style={{ borderColor: accentColor === '#0f172a' ? '#cbd5e1' : `${accentColor}55` }}
    >
      {printMode === 'challan3' && challanWmConfig.text && (
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-0 overflow-hidden"
        >
          <span
            className="text-6xl sm:text-7xl font-black uppercase tracking-[0.14em] whitespace-nowrap -rotate-[30deg]"
            style={{ color: challanWmConfig.color }}
          >
            {challanWmConfig.text}
          </span>
        </div>
      )}
      <div className="min-w-0 relative z-10">
        <div
          className="rounded-lg px-2.5 py-2 text-white mb-2.5 flex items-center gap-2.5 shadow-sm"
          style={{ backgroundColor: accentColor }}
        >
          <div className="w-11 h-11 rounded-lg bg-white p-1 flex items-center justify-center shrink-0 shadow-sm">
            {!logoLoadFailed && schoolLogoUrl ? (
              <img
                src={schoolLogoUrl}
                alt={schoolInitials}
                className="w-full h-full object-contain"
                onError={() => setLogoLoadFailed(true)}
              />
            ) : (
              <span
                className="text-xs font-black tracking-tight"
                style={{ color: accentColor }}
              >
                {schoolInitials}
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1 text-left">
            <h4 className="text-base sm:text-lg font-black tracking-tight leading-tight break-words">
              {schoolDisplayName}
            </h4>
            <p className="text-[9px] font-bold uppercase tracking-[0.1em] opacity-90 mt-0.5 break-words">
              {printMode === 'a4receipt'
                ? 'Official Fee Payment Receipt (A4)'
                : `Fee Challan • ${fee.month} ${fee.year}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100 min-w-0">
          <span
            className="inline-flex items-center px-3 py-1 rounded-md text-[10px] font-black uppercase tracking-wider border"
            style={{ backgroundColor: softBg, color: accentColor, borderColor: `${accentColor}33` }}
          >
            {title}
          </span>
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap justify-end">
            <span className="text-[9px] font-bold text-slate-500 font-mono break-all">
              {challanRef}
            </span>
            {printMode === 'challan3' && feeTypeBadgeLabel && (
              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[8px] font-black uppercase">
                {feeTypeBadgeLabel}
              </span>
            )}
            {printMode === 'challan3' && fee.status && (
              <span
                className="px-1.5 py-0.5 rounded text-white text-[8px] font-black uppercase"
                style={{ backgroundColor: challanWmConfig.pillBg }}
              >
                {fee.status}
              </span>
            )}
          </div>
        </div>
      </div>

      {printMode === 'challan3' ? (
        <div className="min-w-0 flex-1 flex flex-col justify-between relative z-10">
          <div>
            <div className="flex flex-wrap justify-between items-center gap-1 text-[9px] text-slate-500 mb-1.5">
              <span>
                <strong>Challan #:</strong>{' '}
                <span className="font-mono">{challanRef}</span>
              </span>
              <span className="inline-flex items-center gap-1 flex-wrap justify-end">
                <span className="font-black text-rose-700">
                  DUE: {fee.dueDate ? new Date(fee.dueDate).toLocaleDateString('en-GB') : `08th ${fee.month} ${fee.year}`}
                </span>
                {challanStatusLower === 'overdue' && challanDaysOverdue > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[7.5px] font-black uppercase whitespace-nowrap">
                    {challanDaysOverdue}d Overdue
                  </span>
                )}
                {isChallanStatusPaid && challanPaidBadgeText && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[7.5px] font-black uppercase whitespace-nowrap">
                    {challanPaidBadgeText}
                  </span>
                )}
              </span>
            </div>

            <div className="rounded-lg border border-slate-300 overflow-hidden mb-2.5 text-[10.5px]">
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200" style={{ backgroundColor: softBg }}>
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">1.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Reg No</span>
                <span className="flex-1 font-mono font-black text-[11px] break-all" style={{ color: accentColor }}>
                  {regNoLabel}
                </span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">2.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Date</span>
                <span className="flex-1 font-mono font-semibold text-slate-900">{issueDateLabel}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">3.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Name</span>
                <span className="flex-1 font-black uppercase text-slate-900 break-words">{fee.studentName}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">4.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Father Name</span>
                <span className="flex-1 font-semibold text-slate-900 break-words">{fatherLabel}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b-2 border-slate-400">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">5.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Class</span>
                <span className="flex-1 font-semibold text-slate-900 break-words">{fee.className}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">6.</span>
                <div className="w-[42%] shrink-0">
                  <div className="font-bold text-slate-700">Tuition Fee</div>
                  {concessionDisplay > 0 && feeBreakdown.tuitionFee > 0 && (
                    <div className="text-[8px] font-bold text-emerald-700 leading-tight">
                      (- Rs {concessionDisplay.toLocaleString()} Discount)
                    </div>
                  )}
                </div>
                <span className="flex-1 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  Rs {feeBreakdown.tuitionFee.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">7.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Annual Charges</span>
                <span className="flex-1 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  Rs {feeBreakdown.annualCharges.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200">
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">8.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Other</span>
                <span className="flex-1 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  Rs {feeBreakdown.otherCharges.toLocaleString()}
                </span>
              </div>
              <div
                className="flex items-center gap-1.5 px-2 py-2 border-y-2"
                style={{ backgroundColor: softBg, borderColor: accentColor }}
              >
                <span className="w-4 text-right text-[9px] font-black shrink-0" style={{ color: accentColor }}>9.</span>
                <div className="w-[42%] shrink-0">
                  <div className="font-black uppercase text-[11px]" style={{ color: accentColor }}>Total</div>
                  {appliedLateFine > 0 && (
                    <div className="text-[8px] font-semibold text-slate-600 leading-tight">
                      Incl. Late Fine: Rs {appliedLateFine.toLocaleString()}
                    </div>
                  )}
                </div>
                <span className="flex-1 text-right font-mono font-black text-xs tabular-nums whitespace-nowrap" style={{ color: accentColor }}>
                  Rs {feeBreakdown.totalPayable.toLocaleString()}
                </span>
              </div>
              <div
                className={cn(
                  'flex items-center gap-1.5 px-2 py-1.5 border-b border-slate-200',
                  feeBreakdown.receivedAmount > 0 && 'bg-emerald-50'
                )}
              >
                <span className="w-4 text-right text-[9px] font-black text-slate-500 shrink-0">10.</span>
                <span className="w-[42%] font-bold text-slate-700 shrink-0">Received</span>
                <span
                  className={cn(
                    'flex-1 text-right font-mono tabular-nums whitespace-nowrap',
                    feeBreakdown.receivedAmount > 0 ? 'font-black text-emerald-800' : 'text-slate-500 font-semibold'
                  )}
                >
                  Rs {feeBreakdown.receivedAmount.toLocaleString()}
                </span>
              </div>
              <div
                className="px-2 py-2"
                style={{ backgroundColor: signedBalanceInfo.bgColor }}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="w-4 text-right text-[9px] font-black shrink-0"
                    style={{ color: signedBalanceInfo.textColor }}
                  >
                    11.
                  </span>
                  <div className="w-[42%] shrink-0 flex items-center gap-1.5 flex-wrap">
                    <span
                      className="font-black text-[10.5px]"
                      style={{ color: signedBalanceInfo.textColor }}
                    >
                      Balance
                    </span>
                    <span
                      className="px-1 py-0.5 rounded border bg-white text-[7px] font-black uppercase leading-none tracking-wide"
                      style={{
                        color: signedBalanceInfo.textColor,
                        borderColor: `${signedBalanceInfo.textColor}55`,
                      }}
                    >
                      {signedBalanceInfo.shortTag}
                    </span>
                  </div>
                  <span
                    className="flex-1 text-right font-mono font-black text-xs tabular-nums whitespace-nowrap"
                    style={{ color: signedBalanceInfo.textColor }}
                  >
                    {isChallanStatusPaid && signedBalanceInfo.signedBalance <= 0 ? 'Rs 0' : signedBalanceInfo.formatted}
                  </span>
                </div>
                <div className="pl-[22px] mt-1.5 pt-1 border-t border-dashed border-slate-900/15 space-y-0.5">
                  {!isChallanStatusPaid && computedBalance > 0 && appliedLateFine === 0 && standardLateFine > 0 && (
                    <div className="flex justify-between items-baseline gap-2 text-[8px] font-bold text-rose-700 leading-tight">
                      <span>After Due (+Rs {standardLateFine.toLocaleString()} Fine):</span>
                      <span className="font-mono font-black tabular-nums whitespace-nowrap">
                        Rs {(computedBalance + standardLateFine).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {advanceWalletCredit > 0 && (
                    <div className="text-[7.5px] font-bold leading-snug text-emerald-700">
                      Includes Rs {advanceWalletCredit.toLocaleString()} Advance Credit on account.
                    </div>
                  )}
                  <div
                    className="text-[7.5px] font-bold leading-snug"
                    style={{ color: challanWmConfig.noteColor }}
                  >
                    {challanStatusNote}
                  </div>
                </div>
              </div>
            </div>

            {prevDuesInfo.prevArrearsAmount > 0 && (
              <div className="mb-2 rounded-lg border border-amber-300 border-l-4 border-l-amber-600 bg-amber-50 px-2.5 py-1.5 text-[8.5px] font-semibold leading-snug text-amber-900">
                Previous Unpaid Fee:{' '}
                <strong>{prevDuesInfo.prevUnpaidLabel || 'Prior Month(s)'}</strong>{' '}
                (Rs {prevDuesInfo.prevArrearsAmount.toLocaleString()}) &bull; Total w/ Arrears:{' '}
                <strong>Rs {prevDuesInfo.combinedWithArrears.toLocaleString()}</strong>
              </div>
            )}

            <div
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-300 border-l-4 mb-2"
              style={{ borderLeftColor: accentColor }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex items-baseline gap-1.5 min-w-0">
                  <span className="text-[8.5px] font-extrabold uppercase tracking-wider text-slate-500 whitespace-nowrap">
                    BLS Helpline:
                  </span>
                  <span className="font-mono font-black text-xs text-slate-900 tracking-wide tabular-nums whitespace-nowrap">
                    {schoolPhoneFormatted || 'N/A'}
                  </span>
                </div>
                {bankInfo && (
                  <span className="text-[7.5px] font-semibold text-slate-600 truncate max-w-[55%] text-right">
                    {bankInfo}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="mb-2 rounded-lg border border-slate-300 overflow-hidden bg-white min-w-0">
            <div className="px-2 py-1 bg-slate-100 border-b border-slate-300 text-[8px] font-black text-slate-700 uppercase tracking-wider">
              Payment History (Last 5)
            </div>
            <table className="w-full text-[8.5px] border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[7.5px] font-extrabold uppercase text-slate-500">
                  <th className="text-left px-2 py-1">Date</th>
                  <th className="text-left px-2 py-1">Method / Receipt</th>
                  <th className="text-right px-2 py-1">Amount</th>
                </tr>
              </thead>
              <tbody>
                {lastFivePayments.length > 0 ? (
                  lastFivePayments.map((p, idx) => (
                    <tr
                      key={p.id || `${p.receiptNo}-${idx}`}
                      className="border-b border-slate-100 last:border-b-0 text-slate-700"
                    >
                      <td className="px-2 py-1 font-mono whitespace-nowrap">
                        {p.date && !Number.isNaN(new Date(p.date).getTime())
                          ? new Date(p.date).toLocaleDateString('en-GB')
                          : p.date || '-'}
                      </td>
                      <td className="px-2 py-1 font-semibold break-words">
                        {p.method}{' '}
                        <span className="font-mono text-[7.5px] text-slate-500">
                          {p.receiptNo}
                        </span>
                      </td>
                      <td className="px-2 py-1 text-right font-mono font-black text-emerald-700 whitespace-nowrap tabular-nums">
                        Rs {Number(p.amount).toLocaleString()}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3} className="px-2 py-1.5 text-center italic text-slate-400">
                      No previous payments
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-6 mb-4 border-y border-slate-100 py-3 min-w-0">
            <div className="min-w-0">
              <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Student &amp; Guardian</p>
              <p className="text-sm font-black text-slate-900 uppercase break-words">{fee.studentName}</p>
              <p className="text-[10px] font-bold text-slate-600 mt-0.5 break-words">
                RegNo: <span className="font-mono break-all">{regNoLabel}</span> | S/D/O: {fatherLabel}
              </p>
              <p className="text-[10px] font-bold text-slate-500 uppercase mt-0.5 break-words">
                Class: {fee.className} | Cycle: {fee.month} {fee.year}
              </p>
              {contactLabel && (
                <p className="text-[10px] font-semibold text-slate-600 font-mono mt-0.5 break-all">
                  Contact: {contactLabel}
                </p>
              )}
            </div>
            <div className="text-left sm:text-right min-w-0">
              <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-1">Due Date &amp; Cutoff</p>
              <p className="text-sm font-black text-rose-600 uppercase italic">
                {fee.dueDate ? new Date(fee.dueDate).toLocaleDateString() : '08th of Month'}
              </p>
              <p className="text-[10px] font-bold uppercase text-slate-500 mt-0.5">
                Status: {isChallanStatusPaid ? 'PAID' : fee.status}
              </p>
              {!isChallanStatusPaid && computedBalance > 0 && (
                <p className="text-[9px] font-bold text-slate-500 mt-1 break-words tabular-nums">
                  After Due Date (+Rs {standardLateFine}): Rs {payableAfterDueDate.toLocaleString()}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-1.5 mb-4 min-w-0">
            <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-slate-600 uppercase">
              <span className="min-w-0 break-words">Gross {fee.feeType} Fee</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {baseDisplayFee.toLocaleString()}</span>
            </div>
            {concessionDisplay > 0 ? (
              <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-emerald-600 uppercase">
                <span className="min-w-0 break-words">Concession ({fee.concessionType || 'Policy'})</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums">- Rs {concessionDisplay.toLocaleString()}</span>
              </div>
            ) : null}
            {appliedLateFine > 0 ? (
              <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-rose-600 uppercase">
                <span className="min-w-0 break-words">Applied Late Fee Fine</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums">+ Rs {appliedLateFine.toLocaleString()}</span>
              </div>
            ) : null}
            <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-emerald-700 uppercase">
              <span className="min-w-0 break-words">Paid Till Date</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {feeBreakdown.receivedAmount.toLocaleString()}</span>
            </div>
            <div className="h-px bg-slate-200 mt-2" />
            <div className="flex justify-between items-baseline gap-2 text-base sm:text-lg font-black text-slate-950 pt-1 uppercase">
              <span className="min-w-0 break-words">
                {signedBalanceInfo.direction === 'credit'
                  ? 'Advance Credit (+CREDIT)'
                  : isChallanStatusPaid
                    ? 'Balance Payable (PAID)'
                    : computedBalance > 0
                      ? isAlreadyOverdue
                        ? 'Payable Now (Overdue)'
                        : 'Payable By Due Date'
                      : 'Total Settled'}
              </span>
              <span
                className={cn(
                  'shrink-0 whitespace-nowrap tabular-nums',
                  signedBalanceInfo.direction === 'credit' && 'text-emerald-700'
                )}
              >
                {signedBalanceInfo.direction === 'credit'
                  ? signedBalanceInfo.formatted
                  : `Rs ${(isChallanStatusPaid ? 0 : primaryPayableAmount).toLocaleString()}`}
              </span>
            </div>
            {!isChallanStatusPaid && computedBalance > 0 && appliedLateFine === 0 && (
              <div className="flex justify-between items-baseline gap-2 text-xs font-bold text-rose-600 uppercase">
                <span className="min-w-0 break-words">Payable After Due Date (Incl. Rs {standardLateFine} Fine)</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {payableAfterDueDate.toLocaleString()}</span>
              </div>
            )}
            <p className="text-[10px] font-semibold text-slate-500 italic pt-1 break-words">
              In Words: {amountInWords}
            </p>
          </div>

          {prevDuesInfo.prevArrearsAmount > 0 && (
            <div className="mb-4 rounded-lg border border-amber-300 border-l-4 border-l-amber-600 bg-amber-50 px-3 py-2 text-[10px] font-semibold leading-snug text-amber-900">
              Previous Unpaid Fee:{' '}
              <strong>{prevDuesInfo.prevUnpaidLabel || 'Prior Month(s)'}</strong>{' '}
              (Rs {prevDuesInfo.prevArrearsAmount.toLocaleString()}) &bull; Total w/ Arrears:{' '}
              <strong>Rs {prevDuesInfo.combinedWithArrears.toLocaleString()}</strong>
            </div>
          )}

          {paymentsList.length > 0 && (
            <div className="mb-4 p-2.5 rounded-lg bg-slate-50 border border-slate-200 min-w-0">
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-wider mb-1">
                Payment Receipt History ({paymentsList.length})
              </p>
              <div className="space-y-1">
                {paymentsList.map((p, idx) => (
                  <div key={p.id || idx} className="flex justify-between items-baseline gap-2 text-[10px] font-mono text-slate-700">
                    <span className="min-w-0 break-words">
                      {p.receiptNo || 'REC'} &bull; {new Date(p.date).toLocaleDateString()} &bull; {p.method.toUpperCase()}
                    </span>
                    <span className="font-bold shrink-0 whitespace-nowrap tabular-nums">Rs {Number(p.amount).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div className="grid grid-cols-2 gap-4 opacity-60 relative z-10">
        <div className="border-t border-slate-300 mt-4 pt-2 text-center min-w-0">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest break-words">Accounts Signature</p>
        </div>
        <div className="border-t border-slate-300 mt-4 pt-2 text-center min-w-0">
          <p className="text-[8px] font-bold text-slate-500 uppercase tracking-widest break-words">Cashier Stamp</p>
        </div>
      </div>

      <div className="mt-3 pt-2 border-t border-dashed border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[9px] font-medium text-slate-600 relative z-10">
        <span>
          <strong>Printed By:</strong> {printActor.label}
        </span>
        {printMode !== 'challan3' && receivedByInfo.isPaidOrReceipt && (
          <span>
            <strong>Received By:</strong> {receivedByInfo.label}
          </span>
        )}
        <span className="font-mono text-[8px] text-slate-500">Printed: {printedTimestamp}</span>
      </div>
    </div>
  );

  const latestPaymentMode = paymentsList[paymentsList.length - 1]?.method || fee.paymentMode || 'cash';

  const ThermalSlip = () => (
    <div className="thermal-slip p-3.5 sm:p-5 bg-white text-slate-950 border border-slate-300 rounded-xl w-full max-w-xs mx-auto font-mono text-xs space-y-3 min-w-0">
      <div className="text-center border-b border-dashed border-slate-400 pb-3 break-words">
        <h4 className="font-bold text-sm uppercase">{schoolDisplayName}</h4>
        <p className="text-[10px]">80mm Thermal Payment Receipt</p>
        <p className="text-[10px] mt-1 break-all">
          Voucher: {challanRef}
        </p>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Student:</span>
          <span className="font-bold min-w-0 text-right break-words">{fee.studentName}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">RegNo:</span>
          <span className="min-w-0 text-right break-all">{regNoLabel}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Father:</span>
          <span className="min-w-0 text-right break-words">{fatherLabel}</span>
        </div>
        {contactLabel && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="shrink-0">Contact:</span>
            <span className="min-w-0 text-right break-all">{contactLabel}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Class:</span>
          <span className="min-w-0 text-right break-words">{fee.className}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Cycle:</span>
          <span className="min-w-0 text-right break-words">{fee.month} {fee.year}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2">
          <span className="shrink-0">Mode:</span>
          <span className="uppercase min-w-0 text-right break-words">{latestPaymentMode}</span>
        </div>
      </div>
      <div className="space-y-1 border-b border-dashed border-slate-400 pb-3">
        <div className="flex justify-between items-baseline gap-2">
          <span className="min-w-0 break-words">Gross Fee:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {baseDisplayFee.toLocaleString()}</span>
        </div>
        {concessionDisplay > 0 && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="min-w-0 break-words">Concession:</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">- Rs {concessionDisplay.toLocaleString()}</span>
          </div>
        )}
        {appliedLateFine > 0 && (
          <div className="flex justify-between items-baseline gap-2">
            <span className="min-w-0 break-words">Late Fine (Incl.):</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">+ Rs {appliedLateFine.toLocaleString()}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline gap-2 font-bold border-t border-dashed border-slate-300 pt-1">
          <span className="min-w-0 break-words">Net Total Fee:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {fee.totalFee.toLocaleString()}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2 font-bold">
          <span className="min-w-0 break-words">Paid Till Date:</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {feeBreakdown.receivedAmount.toLocaleString()}</span>
        </div>
        <div className="flex justify-between items-baseline gap-2 font-bold">
          <span className="min-w-0 break-words">
            {signedBalanceInfo.direction === 'credit' ? 'Advance Credit:' : 'Balance Due:'}
          </span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">
            {signedBalanceInfo.direction === 'credit'
              ? `+CREDIT ${signedBalanceInfo.formatted.replace(/^\+\s*/, '')}`
              : isChallanStatusPaid
                ? 'Rs 0 (PAID)'
                : `Rs ${computedBalance.toLocaleString()}`}
          </span>
        </div>
      </div>
      {prevDuesInfo.prevArrearsAmount > 0 && (
        <div className="rounded border border-dashed border-amber-500 bg-amber-50 px-2 py-1.5 text-[9.5px] leading-snug text-amber-950 break-words">
          Previous Unpaid Fee:{' '}
          <strong>{prevDuesInfo.prevUnpaidLabel || 'Prior Month(s)'}</strong>{' '}
          (Rs {prevDuesInfo.prevArrearsAmount.toLocaleString()}) &bull; Total w/ Arrears:{' '}
          <strong>Rs {prevDuesInfo.combinedWithArrears.toLocaleString()}</strong>
        </div>
      )}
      {paymentsList.length > 0 && (
        <div className="space-y-1 border-b border-dashed border-slate-400 pb-2 text-[10px]">
          <p className="font-bold uppercase">Installments:</p>
          {paymentsList.map((p, idx) => (
            <div key={p.id || idx} className="flex justify-between items-baseline gap-2">
              <span className="min-w-0 break-words">{p.receiptNo || new Date(p.date).toLocaleDateString()}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">Rs {Number(p.amount).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <div className="text-[10px] text-center space-y-1 break-words">
        <p className="italic">{amountInWords}</p>
        <p className="pt-1 font-bold">Received By: {receivedByInfo.label}</p>
        <p>Printed By: {printActor.label}</p>
        <p>Printed: {printedTimestamp}</p>
        <p className="font-bold">Thank you for your payment!</p>
      </div>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Financial Challan & Receipt"
      subtitle="2×A5 Challan, A4 Receipt & 80mm Slip"
      maxWidth="2xl"
    >
      <div className="space-y-4 min-w-0">
        {/* Format Switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 min-w-0 break-words">
            Student: <strong className="text-slate-900 dark:text-white">{fee.studentName}</strong> &bull; {fee.month} {fee.year}
          </span>
          <div className="inline-flex w-full sm:w-auto bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0 gap-1">
            <button
              type="button"
              onClick={() => setPrintMode('challan3')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
                printMode === 'challan3'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <span className="sm:hidden">2×A5</span>
              <span className="hidden sm:inline">2-Part A4 (2×A5)</span>
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('a4receipt')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap',
                printMode === 'a4receipt'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span>A4<span className="hidden sm:inline"> Receipt</span></span>
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('thermal')}
              className={cn(
                'flex-1 sm:flex-initial min-h-[44px] px-2.5 sm:px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 whitespace-nowrap',
                printMode === 'thermal'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Receipt className="h-3.5 w-3.5 shrink-0" /> 80mm
            </button>
          </div>
        </div>

        {/* Orphaned student notice (non-printable) */}
        {isOrphanedStudent && (
          <div className="no-print flex items-start gap-2 rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
            <div className="min-w-0 leading-snug">
              <strong className="font-bold">Student profile not linked in Users directory.</strong>{' '}
              Reg No and Father Name are unavailable for orphaned student ID{' '}
              <span className="font-mono break-all">{fee.studentId}</span>.
            </div>
          </div>
        )}

        {/* Print Preview Tray (Constrained on mobile so action bar stays immediately visible) */}
        <div className="bg-slate-100 dark:bg-slate-950/60 p-2 sm:p-4 rounded-2xl border border-slate-200 dark:border-slate-800 max-h-[50dvh] sm:max-h-[60dvh] overflow-y-auto scroll-touch custom-scrollbar min-w-0">
          <div id="fee-voucher-print-area" className="flex flex-col gap-0 min-w-0">
            {printMode === 'challan3' ? (
              <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 items-stretch">
                <VoucherPart
                  title={`${TWO_PART_A5_COPIES[0].label} (A5)`}
                  accentColor={TWO_PART_A5_COPIES[0].color}
                  softBg={TWO_PART_A5_COPIES[0].softBg}
                />
                <div className="flex md:flex-col items-center justify-center gap-1 text-[9px] font-black uppercase tracking-widest text-slate-400">
                  <div className="flex-1 h-px md:h-auto md:w-px border-t md:border-t-0 md:border-l border-dashed border-slate-400" />
                  <span className="md:[writing-mode:vertical-rl] md:rotate-180 px-1 py-0.5 whitespace-nowrap">
                    ✂ Cut (2×A5)
                  </span>
                  <div className="flex-1 h-px md:h-auto md:w-px border-t md:border-t-0 md:border-l border-dashed border-slate-400" />
                </div>
                <VoucherPart
                  title={`${TWO_PART_A5_COPIES[1].label} (A5)`}
                  accentColor={TWO_PART_A5_COPIES[1].color}
                  softBg={TWO_PART_A5_COPIES[1].softBg}
                />
              </div>
            ) : printMode === 'a4receipt' ? (
              <VoucherPart title="Official Payment Receipt" />
            ) : (
              <ThermalSlip />
            )}
          </div>
        </div>

        {/* Sticky Footer Actions */}
        <div className="sticky bottom-0 z-10 -mx-3.5 sm:-mx-6 px-3.5 sm:px-6 pt-3 pb-1 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-t border-slate-200 dark:border-slate-800 space-y-2.5 no-print min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <span className="truncate">
              Helpline: <strong className="font-mono tabular-nums">{accountsPhoneFormatted}</strong>
            </span>
            {(() => {
              const helpMsg = `Assalam-o-Alaikum, I need help regarding fee challan ${challanRef} for ${fee.studentName} (${regNoLabel}) — ${fee.month} ${fee.year} (Balance: Rs ${computedBalance.toLocaleString()}).`;
              const helpUrls = buildWhatsAppUrls({
                phone: accountsWaDigits,
                message: helpMsg,
              });
              return (
                <a
                  href={helpUrls.primaryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={getWhatsAppActionLabel('Contact Accounts via')}
                  onClick={(e) =>
                    handleWhatsAppLinkClick(e, {
                      phone: accountsWaDigits,
                      message: helpMsg,
                      recipientName: 'Accounts Office',
                    })
                  }
                  className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[36px] px-3 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors shrink-0"
                >
                  <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                  WhatsApp Help
                </a>
              );
            })()}
          </div>

          {pendingShareChannel && (() => {
            const kind = printMode === 'challan3' ? 'challan' : 'receipt';
            const isWa = pendingShareChannel === 'whatsapp';
            const previewRecipientPhone = isWa
              ? resolveShareTargetPhone()
              : resolveShareTargetPhone() || contactLabel;
            const previewMessage = buildShareMessage(kind, challanRef, !isWa);
            return (
              <div
                className={cn(
                  'rounded-xl border p-3 space-y-2',
                  isWa
                    ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : 'border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30'
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className={cn(
                        'text-[11px] font-bold uppercase tracking-wider',
                        isWa ? 'text-emerald-800 dark:text-emerald-300' : 'text-sky-800 dark:text-sky-300'
                      )}
                    >
                      {isWa ? 'WhatsApp PDF Message Preview' : 'SMS Message Preview'}
                    </p>
                    <p className="text-xs text-slate-700 dark:text-slate-200 mt-0.5 break-words">
                      <strong>Recipient:</strong> {fee.studentName} &middot;{' '}
                      <span className="font-mono">
                        {previewRecipientPhone || 'No valid phone saved (message will be copied / picker opened)'}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close message preview"
                    onClick={() => setPendingShareChannel(null)}
                    className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-white/70 dark:hover:bg-slate-800 shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="max-h-32 overflow-y-auto rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5 text-[11px] leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words font-sans">
                  {previewMessage}
                </div>
                <div className="flex flex-col sm:flex-row justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPendingShareChannel(null)}
                    className="min-h-[44px] sm:min-h-[38px] px-3.5 rounded-lg text-xs font-semibold"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    disabled={isDownloadingPdf}
                    onClick={() =>
                      isWa ? void handleSharePdfWhatsApp() : void handleSendSms()
                    }
                    className={cn(
                      'min-h-[44px] sm:min-h-[38px] px-4 rounded-lg text-xs font-bold text-white',
                      isWa
                        ? 'bg-emerald-600 hover:bg-emerald-500'
                        : 'bg-sky-600 hover:bg-sky-500'
                    )}
                  >
                    {isWa
                      ? isDownloadingPdf
                        ? 'Preparing PDF...'
                        : 'Confirm & Open WhatsApp'
                      : 'Confirm & Send SMS'}
                  </Button>
                </div>
              </div>
            );
          })()}

          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 sm:gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={isDownloadingPdf}
              onClick={() =>
                setPendingShareChannel((prev) => (prev === 'whatsapp' ? null : 'whatsapp'))
              }
              className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3.5 rounded-xl font-bold text-xs uppercase tracking-wider border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            >
              <Share2 className="h-4 w-4 shrink-0" />
              <span>WhatsApp PDF</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setPendingShareChannel((prev) => (prev === 'sms' ? null : 'sms'))
              }
              className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3.5 rounded-xl font-bold text-xs uppercase tracking-wider border-sky-300 dark:border-sky-700 text-sky-700 dark:text-sky-300 bg-sky-50/70 dark:bg-sky-950/30 hover:bg-sky-100 dark:hover:bg-sky-900/40"
            >
              <MessageSquareText className="h-4 w-4 shrink-0" />
              <span>SMS</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isDownloadingPdf}
              onClick={() => void handlePythonA4Pdf()}
              className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3.5 rounded-xl font-bold text-xs uppercase tracking-wider border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100"
            >
              <FileDown className="h-4 w-4 shrink-0" />
              <span>{isDownloadingPdf ? 'Saving A4 PDF...' : 'Save & Open PDF'}</span>
            </Button>
            <Button
              onClick={handlePrint}
              className="w-full sm:flex-1 sm:min-w-[180px] min-h-[44px] h-auto py-2 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider shadow-sm whitespace-normal text-center leading-tight"
            >
              <Printer className="h-4 w-4 shrink-0" />
              <span>
                Print{' '}
                {printMode === 'challan3'
                  ? '2-Part A5 Challan'
                  : printMode === 'a4receipt'
                    ? 'A4 Receipt'
                    : '80mm Slip'}
              </span>
            </Button>
            <Button
              variant="outline"
              onClick={onClose}
              className="hidden sm:inline-flex px-5 min-h-[44px] h-11 rounded-xl font-semibold text-xs border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
            >
              Close
            </Button>
          </div>
        </div>
      </div>
    </AppModal>
  );
}
