import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  CreditCard,
  DollarSign,
  FileText,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  TrendingUp,
  Unlock,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { getAllAttendance, getAllUsers } from '@/lib/api';
import { formatRs, roundMoney, sanitizeMoney, todayLocalYmd } from '@/lib/financeEngine';
import {
  FREE_LEAVES_PER_MONTH,
  computeTeacherPaySlip,
  type TeacherPaySlipBreakdown,
} from '@/lib/accounting/teacherPayrollEngine';
import {
  isTeacherAttendanceRecord,
  summarizeTeacherMonthAttendance,
} from '@/lib/attendance/teacherAttendanceEngine';
import { TeacherPaySlipModal } from '@/components/cards/TeacherPaySlipModal';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import {
  computeBudgetVariance,
  computeMonthlyDepreciation,
} from '@/lib/accounting/ledgerEngine';
import {
  payPayrollRun,
  postAssetDepreciation,
  registerFixedAsset,
  runMonthlyPayroll,
  saveBudget,
  toggleAccountingPeriodStatus,
  updateAccountingSettings,
} from '@/lib/accounting/erpService';
import type {
  AccountingBasis,
  BudgetLine,
  PayrollRun,
} from '@/lib/accounting/erpTypes';
import type { AttendanceRecord, User } from '@/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { useAccountingErp } from '@/components/accounting/useAccountingErp';

export type PayrollSubTabKey = 'payroll' | 'assets' | 'budgets' | 'periods';
type SubTabKey = PayrollSubTabKey;

interface PayrollDraftRow {
  employeeId: string;
  employeeName: string;
  employeeRole: string;
  rawRole: string;
  schoolId?: string;
  regNo?: string;
  designation?: string;
  qualification?: string;
  phone?: string;
  cnic?: string;
  selected: boolean;
  basicSalary: number;
  bestTeacherAllowance: number;
  allowances: number;
  insuranceDeduction: number;
  deductions: number;
  advanceRecovery: number;
  totalLeaves: number;
  freeLeaves: number;
  chargeableLeaves: number;
  leaveDeduction: number;
  presentDays: number;
  lateDays: number;
  leaveDays: number;
  absentDays: number;
}

function recomputeDraftRow(row: PayrollDraftRow, month: string): PayrollDraftRow {
  const slip = computeTeacherPaySlip({
    teacherId: row.employeeId,
    teacherName: row.employeeName,
    schoolId: row.schoolId,
    regNo: row.regNo,
    designation: row.designation || row.employeeRole,
    qualification: row.qualification,
    phone: row.phone,
    cnic: row.cnic,
    month,
    grossPay: row.basicSalary,
    bestTeacherAllowance: row.bestTeacherAllowance,
    otherAllowance: row.allowances,
    insuranceDeduction: row.insuranceDeduction,
    advanceRecovery: row.advanceRecovery,
    otherDeduction: row.deductions,
    totalLeaves: row.totalLeaves,
    freeLeaves: row.freeLeaves,
    attendance: {
      presentDays: row.presentDays,
      lateDays: row.lateDays,
      leaveDays: row.leaveDays,
      absentDays: row.absentDays,
      totalLeaves: row.totalLeaves,
    },
  });
  return {
    ...row,
    chargeableLeaves: slip.chargeableLeaves,
    leaveDeduction: slip.leaveDeduction,
  };
}

function getPayrollRowTotals(row: PayrollDraftRow) {
  const totalAllowances = roundMoney(
    sanitizeMoney(row.bestTeacherAllowance) + sanitizeMoney(row.allowances)
  );
  const totalPolicyAndOtherDeductions = roundMoney(
    sanitizeMoney(row.leaveDeduction) +
      sanitizeMoney(row.insuranceDeduction) +
      sanitizeMoney(row.deductions)
  );
  const gross = roundMoney(sanitizeMoney(row.basicSalary) + totalAllowances);
  const totalDeductions = roundMoney(
    totalPolicyAndOtherDeductions + sanitizeMoney(row.advanceRecovery)
  );
  const rawNet = roundMoney(gross - totalDeductions);
  const net = roundMoney(Math.max(0, rawNet));
  const isOverDeducted = rawNet < 0;
  return {
    totalAllowances,
    totalPolicyAndOtherDeductions,
    gross,
    totalDeductions,
    rawNet,
    net,
    isOverDeducted,
  };
}

interface BudgetDraftLine {
  key: string;
  accountId: string;
  plannedAmount: string;
  notes: string;
}

const STAFF_ROLES = new Set(['teacher', 'principal', 'accountant', 'admin']);

function formatAmount(amount: number, currency: string): string {
  if (!currency || currency.toUpperCase() === 'PKR') {
    return formatRs(amount);
  }
  const num = Number(amount);
  const safe = Number.isFinite(num) ? roundMoney(num) : 0;
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const isWhole = Math.abs(abs - Math.round(abs)) < 0.005;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  });
  return isNeg ? `-${currency} ${formatted}` : `${currency} ${formatted}`;
}

function formatAuditDetails(values: Record<string, unknown> | null): string {
  if (!values || typeof values !== 'object') return '—';
  const entries = Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '—';
  return entries
    .map(([key, val]) => {
      const label = key
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
      const formattedVal = (() => {
        if (typeof val === 'number') {
          return Number.isFinite(val) ? val.toLocaleString() : String(val);
        }
        if (typeof val === 'object') {
          try {
            return JSON.stringify(val);
          } catch {
            return '[Object]';
          }
        }
        return String(val);
      })();
      return `${label}: ${formattedVal}`;
    })
    .join(' • ');
}

export interface PayrollAssetsPeriodsPanelProps {
  erp: ReturnType<typeof useAccountingErp>;
  activeSubTab?: PayrollSubTabKey;
  onSubTabChange?: (tab: PayrollSubTabKey) => void;
}

export function PayrollAssetsPeriodsPanel({
  erp,
  activeSubTab,
  onSubTabChange,
}: PayrollAssetsPeriodsPanelProps) {
  const { user, activeTenant } = useAuth();
  const { bundle, refresh } = erp;

  const tenantId = erp.tenantId || activeTenant?.id || user?.tenantId || 'bls-esakhel-main';
  const currency = bundle?.settings?.base_currency || 'PKR';
  const normalizedRole = (user?.role || '').toLowerCase();
  const isAdmin = normalizedRole === 'admin' || normalizedRole === 'superadmin';
  const canManageSettings = ['admin', 'superadmin', 'principal'].includes(normalizedRole);
  const canDisbursePayroll = hasUserPermission(user, 'salary.disburse');

  const safeAccounts = useMemo(() => (bundle?.accounts ?? []).filter((a) => Boolean(a?.id)), [bundle?.accounts]);
  const safeBankAccounts = useMemo(
    () => (bundle?.bankAccounts ?? []).filter((b) => Boolean(b?.id)),
    [bundle?.bankAccounts]
  );
  const safePayrollRuns = useMemo(() => bundle?.payrollRuns ?? [], [bundle?.payrollRuns]);
  const safePayrollItems = useMemo(() => bundle?.payrollItems ?? [], [bundle?.payrollItems]);
  const safeAssets = useMemo(() => bundle?.assets ?? [], [bundle?.assets]);
  const safeDepreciationEntries = useMemo(
    () => bundle?.depreciationEntries ?? [],
    [bundle?.depreciationEntries]
  );
  const safeFiscalYears = useMemo(
    () => (bundle?.fiscalYears ?? []).filter((fy) => Boolean(fy?.id)),
    [bundle?.fiscalYears]
  );
  const safeBudgets = useMemo(
    () => (bundle?.budgets ?? []).filter((b) => Boolean(b?.id)),
    [bundle?.budgets]
  );
  const safeBudgetLines = useMemo(() => bundle?.budgetLines ?? [], [bundle?.budgetLines]);
  const safePeriods = useMemo(() => bundle?.periods ?? [], [bundle?.periods]);
  const safeAuditLogs = useMemo(() => bundle?.auditLogs ?? [], [bundle?.auditLogs]);
  const safeJournalEntries = useMemo(() => bundle?.journalEntries ?? [], [bundle?.journalEntries]);
  const safeJournalLines = useMemo(() => bundle?.journalLines ?? [], [bundle?.journalLines]);

  const [internalSubTab, setInternalSubTab] = useState<SubTabKey>('payroll');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: SubTabKey) => {
    if (onSubTabChange) {
      onSubTabChange(next);
    } else {
      setInternalSubTab(next);
    }
  };
  const [isSubmitting, setIsSubmitting] = useState(false);

  // -------------------------------------------------------------------------
  // 1. Payroll Accounting State
  // -------------------------------------------------------------------------
  const [staffRows, setStaffRows] = useState<PayrollDraftRow[]>([]);
  const [staffUserMap, setStaffUserMap] = useState<Record<string, User>>({});
  const [teacherAttendanceRecords, setTeacherAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [attendanceLoadFailed, setAttendanceLoadFailed] = useState(false);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [payrollMonth, setPayrollMonth] = useState(() => todayLocalYmd().slice(0, 7));
  const payrollMonthRef = React.useRef(payrollMonth);
  payrollMonthRef.current = payrollMonth;
  const [payrollRunDate, setPayrollRunDate] = useState(() => todayLocalYmd());
  const [duplicatePayrollOpen, setDuplicatePayrollOpen] = useState(false);

  const [payDialogRun, setPayDialogRun] = useState<PayrollRun | null>(null);
  const [payMethod, setPayMethod] = useState<'cash' | 'bank'>('bank');
  const [payBankId, setPayBankId] = useState<string>('');
  const [slipRun, setSlipRun] = useState<PayrollRun | null>(null);
  const [activePaySlip, setActivePaySlip] = useState<TeacherPaySlipBreakdown | null>(null);

  const openPayDialog = useCallback(
    (run: PayrollRun) => {
      setPayMethod(safeBankAccounts.length > 0 ? 'bank' : 'cash');
      setPayDialogRun(run);
    },
    [safeBankAccounts.length]
  );

  const loadStaff = useCallback(async () => {
    try {
      setLoadingStaff(true);
      setAttendanceLoadFailed(false);
      let attFailed = false;
      const [allUsersRaw, allAttendanceRaw] = await Promise.all([
        getAllUsers(),
        getAllAttendance().catch((err) => {
          attFailed = true;
          console.warn('[Payroll] Failed to load attendance records:', err);
          return [] as AttendanceRecord[];
        }),
      ]);
      if (attFailed) {
        setAttendanceLoadFailed(true);
        toast.warning('Attendance records could not be loaded. Verify teacher leaves manually before running payroll.');
      }
      const allUsers = allUsersRaw ?? [];
      const teacherAtt = (allAttendanceRaw ?? []).filter(
        (rec: AttendanceRecord) =>
          isTeacherAttendanceRecord(rec) && (!rec.tenantId || rec.tenantId === tenantId)
      );
      setTeacherAttendanceRecords(teacherAtt);

      const filtered = allUsers.filter(
        (u: User) =>
          STAFF_ROLES.has((u.role || '').toLowerCase()) &&
          u.status !== 'inactive' &&
          (!u.tenantId || u.tenantId === tenantId)
      );
      const userMap: Record<string, User> = {};
      for (const u of filtered) {
        userMap[u.id] = u;
      }
      setStaffUserMap(userMap);

      const activeMonth = payrollMonthRef.current;
      setStaffRows(
        filtered.map((u) => {
          const isTeacher = (u.role || '').toLowerCase() === 'teacher';
          const summary = isTeacher
            ? summarizeTeacherMonthAttendance(u.id, activeMonth, teacherAtt)
            : { presentDays: 0, lateDays: 0, leaveDays: 0, absentDays: 0, totalLeaves: 0 };
          return recomputeDraftRow(
            {
              employeeId: u.id,
              employeeName: u.name,
              employeeRole: u.designation || u.role,
              rawRole: (u.role || '').toLowerCase(),
              schoolId: u.schoolId,
              regNo: u.regNo,
              designation: u.designation,
              qualification: u.qualification,
              phone: u.phone,
              cnic: u.cnic,
              selected: true,
              basicSalary: roundMoney(sanitizeMoney(u.monthlySalary ?? 0)),
              bestTeacherAllowance: 0,
              allowances: 0,
              insuranceDeduction: 0,
              deductions: 0,
              advanceRecovery: 0,
              totalLeaves: summary.totalLeaves,
              freeLeaves: FREE_LEAVES_PER_MONTH,
              chargeableLeaves: 0,
              leaveDeduction: 0,
              presentDays: summary.presentDays,
              lateDays: summary.lateDays,
              leaveDays: summary.leaveDays,
              absentDays: summary.absentDays,
            },
            activeMonth
          );
        })
      );
    } catch {
      toast.error('Failed to load staff directory for payroll.');
    } finally {
      setLoadingStaff(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadStaff();
  }, [loadStaff]);

  useEffect(() => {
    setStaffRows((prev) =>
      prev.map((row) => {
        if (row.rawRole !== 'teacher') {
          return recomputeDraftRow(row, payrollMonth);
        }
        const summary = summarizeTeacherMonthAttendance(
          row.employeeId,
          payrollMonth,
          teacherAttendanceRecords
        );
        return recomputeDraftRow(
          {
            ...row,
            presentDays: summary.presentDays,
            lateDays: summary.lateDays,
            leaveDays: summary.leaveDays,
            absentDays: summary.absentDays,
            totalLeaves: summary.totalLeaves,
          },
          payrollMonth
        );
      })
    );
  }, [payrollMonth, teacherAttendanceRecords]);

  useEffect(() => {
    if (!payBankId && safeBankAccounts.length > 0) {
      const def = safeBankAccounts.find((b) => b.is_default) ?? safeBankAccounts[0];
      if (def) setPayBankId(def.id);
    }
  }, [safeBankAccounts, payBankId]);

  const updateStaffRow = (
    employeeId: string,
    patch: Partial<PayrollDraftRow>
  ) => {
    setStaffRows((prev) =>
      prev.map((row) =>
        row.employeeId === employeeId
          ? recomputeDraftRow({ ...row, ...patch }, payrollMonth)
          : row
      )
    );
  };

  const handleOpenDraftPaySlip = (row: PayrollDraftRow) => {
    const slip = computeTeacherPaySlip({
      teacherId: row.employeeId,
      teacherName: row.employeeName,
      schoolId: row.schoolId,
      regNo: row.regNo,
      designation: row.designation || row.employeeRole,
      qualification: row.qualification,
      phone: row.phone,
      cnic: row.cnic,
      month: payrollMonth,
      grossPay: row.basicSalary,
      bestTeacherAllowance: row.bestTeacherAllowance,
      otherAllowance: row.allowances,
      insuranceDeduction: row.insuranceDeduction,
      advanceRecovery: row.advanceRecovery,
      otherDeduction: row.deductions,
      totalLeaves: row.totalLeaves,
      freeLeaves: row.freeLeaves,
      attendance: {
        presentDays: row.presentDays,
        lateDays: row.lateDays,
        leaveDays: row.leaveDays,
        absentDays: row.absentDays,
        totalLeaves: row.totalLeaves,
      },
      status: 'draft',
    });
    setActivePaySlip(slip);
  };

  const handleOpenPostedPaySlip = (item: {
    employee_id: string;
    employee_name: string;
    employee_role: string;
    basic_salary: number;
    allowances: number;
    deductions: number;
    advance_recovery: number;
    net_salary: number;
  }) => {
    if (!slipRun) return;
    const userMeta = staffUserMap[item.employee_id];
    const attSummary = summarizeTeacherMonthAttendance(
      item.employee_id,
      slipRun.payroll_month,
      teacherAttendanceRecords
    );
    const slipNo = `${slipRun.run_no}-${item.employee_id.slice(-4).toUpperCase()}`;
    const autoCheck = computeTeacherPaySlip({
      teacherId: item.employee_id,
      teacherName: item.employee_name,
      schoolId: userMeta?.schoolId,
      regNo: userMeta?.regNo,
      designation: item.employee_role || userMeta?.designation,
      qualification: userMeta?.qualification,
      phone: userMeta?.phone,
      cnic: userMeta?.cnic,
      month: slipRun.payroll_month,
      grossPay: item.basic_salary,
      otherAllowance: item.allowances,
      advanceRecovery: item.advance_recovery,
      totalLeaves: attSummary.totalLeaves,
      freeLeaves: FREE_LEAVES_PER_MONTH,
      attendance: attSummary,
      paymentMethod: slipRun.payment_method ?? undefined,
      slipNo,
      status: slipRun.status === 'paid' ? 'paid' : 'posted',
    });
    const reconciledLeaveDed =
      autoCheck.leaveDeduction <= item.deductions ? autoCheck.leaveDeduction : 0;
    const remainingOtherDed = roundMoney(Math.max(0, item.deductions - reconciledLeaveDed));
    const reconciled = computeTeacherPaySlip({
      teacherId: item.employee_id,
      teacherName: item.employee_name,
      schoolId: userMeta?.schoolId,
      regNo: userMeta?.regNo,
      designation: item.employee_role || userMeta?.designation,
      qualification: userMeta?.qualification,
      phone: userMeta?.phone,
      cnic: userMeta?.cnic,
      month: slipRun.payroll_month,
      grossPay: item.basic_salary,
      otherAllowance: item.allowances,
      otherDeduction: remainingOtherDed,
      advanceRecovery: item.advance_recovery,
      totalLeaves: reconciledLeaveDed > 0 ? attSummary.totalLeaves : 0,
      freeLeaves: FREE_LEAVES_PER_MONTH,
      attendance: attSummary,
      paymentMethod: slipRun.payment_method ?? undefined,
      slipNo,
      status: slipRun.status === 'paid' ? 'paid' : 'posted',
    });
    setActivePaySlip(reconciled);
  };

  const closedFiscalYearIds = useMemo(
    () => new Set(safeFiscalYears.filter((fy) => fy.status === 'closed').map((fy) => fy.id)),
    [safeFiscalYears]
  );

  const findClosedPeriodForDate = useCallback(
    (ymd: string) => {
      if (!ymd) return null;
      return (
        safePeriods.find(
          (p) =>
            (p.status === 'closed' || closedFiscalYearIds.has(p.fiscal_year_id)) &&
            p.start_date <= ymd &&
            ymd <= p.end_date
        ) || null
      );
    },
    [safePeriods, closedFiscalYearIds]
  );

  const findClosedPeriodForMonth = useCallback(
    (yyyyMm: string) => {
      if (!yyyyMm || yyyyMm.length < 7) return null;
      const monthStart = `${yyyyMm.slice(0, 7)}-01`;
      return (
        safePeriods.find(
          (p) =>
            (p.status === 'closed' || closedFiscalYearIds.has(p.fiscal_year_id)) &&
            p.start_date.slice(0, 7) <= yyyyMm.slice(0, 7) &&
            p.end_date.slice(0, 7) >= yyyyMm.slice(0, 7) &&
            (p.start_date <= monthStart || p.end_date >= monthStart)
        ) || null
      );
    },
    [safePeriods, closedFiscalYearIds]
  );

  const payrollRunPeriodLocked = useMemo(
    () => findClosedPeriodForDate(payrollRunDate) || findClosedPeriodForMonth(payrollMonth),
    [findClosedPeriodForDate, findClosedPeriodForMonth, payrollRunDate, payrollMonth]
  );

  const payrollTotals = useMemo(() => {
    let gross = 0;
    let deductions = 0;
    let net = 0;
    let count = 0;
    let overDeductedCount = 0;
    for (const r of staffRows) {
      if (!r.selected) continue;
      const totals = getPayrollRowTotals(r);
      if (totals.isOverDeducted) {
        overDeductedCount += 1;
        continue;
      }
      if (totals.net <= 0) continue;
      count += 1;
      gross = roundMoney(gross + totals.gross);
      deductions = roundMoney(deductions + totals.totalDeductions);
      net = roundMoney(net + totals.net);
    }
    return { count, gross, deductions, net, overDeductedCount };
  }, [staffRows]);

  const payrollHistorySummary = useMemo(() => {
    let paidCount = 0;
    let unpaidCount = 0;
    let unpaidAmount = 0;
    for (const run of safePayrollRuns) {
      if (run.status === 'paid') {
        paidCount += 1;
      } else {
        unpaidCount += 1;
        unpaidAmount = roundMoney(unpaidAmount + sanitizeMoney(run.total_net));
      }
    }
    return { totalRuns: safePayrollRuns.length, paidCount, unpaidCount, unpaidAmount };
  }, [safePayrollRuns]);

  const existingRunForMonth = useMemo(
    () => safePayrollRuns.find((r) => r.payroll_month === payrollMonth) || null,
    [safePayrollRuns, payrollMonth]
  );

  const executeRunPayroll = async (forceAllowDuplicate: boolean = false) => {
    if (isSubmitting) return;
    if (!canDisbursePayroll) {
      toast.error('Permission denied: "salary.disburse" permission is required to run payroll.');
      return;
    }
    if (payrollRunPeriodLocked) {
      toast.error(`Cannot post payroll: accounting period "${payrollRunPeriodLocked.name}" is closed.`);
      return;
    }
    if (payrollTotals.overDeductedCount > 0) {
      toast.error(
        `${payrollTotals.overDeductedCount} selected staff ${payrollTotals.overDeductedCount === 1 ? 'member has' : 'members have'} deductions exceeding gross pay. Adjust before posting.`
      );
      return;
    }
    const items = staffRows
      .filter((r) => r.selected)
      .map((r) => {
        const totals = getPayrollRowTotals(r);
        return {
          employeeId: r.employeeId,
          employeeName: r.employeeName,
          employeeRole: r.employeeRole,
          basicSalary: sanitizeMoney(r.basicSalary),
          allowances: totals.totalAllowances,
          deductions: totals.totalPolicyAndOtherDeductions,
          advanceRecovery: sanitizeMoney(r.advanceRecovery),
        };
      })
      .filter((it) => it.basicSalary + it.allowances - it.deductions - it.advanceRecovery > 0);

    if (items.length === 0) {
      toast.error('Select at least one staff member with positive net salary.');
      return;
    }

    if (existingRunForMonth && !forceAllowDuplicate) {
      setDuplicatePayrollOpen(true);
      return;
    }

    try {
      setIsSubmitting(true);
      const run = await runMonthlyPayroll(tenantId, {
        payrollMonth,
        runDate: payrollRunDate,
        items,
        createdBy: user?.id || 'system',
      });
      setDuplicatePayrollOpen(false);
      await refresh();
      toast.success(`Payroll ${run.run_no} posted (Dr 5100 / Cr 2110).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to run monthly payroll.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRunPayroll = () => executeRunPayroll(false);

  const handleConfirmPayRun = async () => {
    if (!payDialogRun || isSubmitting) return;
    if (!canDisbursePayroll) {
      toast.error('Permission denied: "salary.disburse" permission is required to disburse payroll.');
      return;
    }
    if (payMethod === 'bank' && !payBankId) {
      toast.error('Select a bank account or switch payment method to Cash Box.');
      return;
    }
    try {
      setIsSubmitting(true);
      const updated = await payPayrollRun(
        tenantId,
        payDialogRun.id,
        payMethod,
        payMethod === 'bank' ? payBankId : null,
        user?.id || 'system'
      );
      await refresh();
      toast.success(`Payroll ${updated.run_no} disbursed via ${payMethod.toUpperCase()}.`);
      setPayDialogRun(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to disburse payroll.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const slipItems = useMemo(() => {
    if (!slipRun) return [];
    return safePayrollItems.filter((item) => item.payroll_run_id === slipRun.id);
  }, [safePayrollItems, slipRun]);

  // -------------------------------------------------------------------------
  // 2. Fixed Assets & Depreciation State
  // -------------------------------------------------------------------------
  const [assetCode, setAssetCode] = useState('');
  const [assetName, setAssetName] = useState('');
  const [assetCategory, setAssetCategory] = useState('IT & Computers');
  const [assetPurchaseDate, setAssetPurchaseDate] = useState(() => todayLocalYmd());
  const [assetCost, setAssetCost] = useState('');
  const [assetSalvage, setAssetSalvage] = useState('0');
  const [assetLifeMonths, setAssetLifeMonths] = useState('36');
  const [depPeriodMonth, setDepPeriodMonth] = useState(() => todayLocalYmd().slice(0, 7));

  const depPeriodLocked = useMemo(
    () => findClosedPeriodForMonth(depPeriodMonth),
    [findClosedPeriodForMonth, depPeriodMonth]
  );

  const assetStats = useMemo(() => {
    let totalCost = 0;
    let totalAccumDep = 0;
    let totalNbv = 0;
    let totalMonthlyDep = 0;
    for (const asset of safeAssets) {
      const cost = Number.isFinite(Number(asset.purchase_cost)) ? Number(asset.purchase_cost) : 0;
      const accum = Number.isFinite(Number(asset.accumulated_depreciation))
        ? Number(asset.accumulated_depreciation)
        : 0;
      totalCost = roundMoney(totalCost + cost);
      totalAccumDep = roundMoney(totalAccumDep + accum);
      totalNbv = roundMoney(totalNbv + (cost - accum));
      totalMonthlyDep = roundMoney(totalMonthlyDep + computeMonthlyDepreciation(asset));
    }
    return {
      count: safeAssets.length,
      totalCost,
      totalAccumDep,
      totalNbv,
      totalMonthlyDep,
    };
  }, [safeAssets]);

  const assetMonthlyDepPreview = useMemo(() => {
    const cost = Number(assetCost);
    const salvage = assetSalvage.trim() === '' ? 0 : Number(assetSalvage);
    const life = Number(assetLifeMonths);
    if (!Number.isFinite(cost) || cost <= 0) return null;
    if (!Number.isFinite(salvage) || salvage < 0 || salvage > cost) return null;
    if (!Number.isFinite(life) || life < 1) return null;
    const depBase = Math.max(0, roundMoney(cost - salvage));
    return roundMoney(depBase / Math.round(life));
  }, [assetCost, assetSalvage, assetLifeMonths]);

  const handleRegisterAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const rawCost = Number(assetCost);
    const rawSalvage = assetSalvage.trim() === '' ? 0 : Number(assetSalvage);
    const rawLife = Number(assetLifeMonths);

    if (!assetName.trim()) {
      toast.error('Asset name is required.');
      return;
    }
    if (!Number.isFinite(rawCost) || rawCost <= 0) {
      toast.error('Purchase cost must be a positive number.');
      return;
    }
    if (!Number.isFinite(rawSalvage) || rawSalvage < 0) {
      toast.error('Salvage value must be 0 or greater.');
      return;
    }
    if (rawSalvage > rawCost) {
      toast.error('Salvage value cannot exceed purchase cost.');
      return;
    }
    if (!Number.isFinite(rawLife) || rawLife < 1) {
      toast.error('Useful life must be at least 1 month.');
      return;
    }
    const costNum = roundMoney(rawCost);
    const salvageNum = roundMoney(rawSalvage);
    const lifeNum = Math.round(rawLife);

    try {
      setIsSubmitting(true);
      const created = await registerFixedAsset(tenantId, {
        assetCode: assetCode.trim() || undefined,
        name: assetName.trim(),
        category: assetCategory,
        purchaseDate: assetPurchaseDate,
        purchaseCost: costNum,
        salvageValue: salvageNum,
        usefulLifeMonths: lifeNum,
      });
      await refresh();
      setAssetCode('');
      setAssetName('');
      setAssetCost('');
      setAssetSalvage('0');
      toast.success(`Registered fixed asset ${created.asset_code} — ${created.name}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to register fixed asset.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePostDepreciation = async (assetId: string) => {
    if (isSubmitting) return;
    if (depPeriodLocked) {
      toast.error(`Cannot post depreciation: accounting period "${depPeriodLocked.name}" is closed.`);
      return;
    }
    try {
      setIsSubmitting(true);
      await postAssetDepreciation(tenantId, assetId, depPeriodMonth, user?.id || 'system');
      await refresh();
      toast.success(`Posted depreciation for ${depPeriodMonth} (Dr 5800 / Cr 1219).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post depreciation.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // -------------------------------------------------------------------------
  // 3. Budgets & Variance State
  // -------------------------------------------------------------------------
  const incomeExpenseAccounts = useMemo(
    () =>
      safeAccounts
        .filter((a) => a.is_active && (a.account_type === 'income' || a.account_type === 'expense'))
        .sort((a, b) => (a.code ?? '').localeCompare(b.code ?? '')),
    [safeAccounts]
  );

  const [selectedBudgetId, setSelectedBudgetId] = useState<string>('new');
  const [budgetName, setBudgetName] = useState('');
  const [budgetFiscalYearId, setBudgetFiscalYearId] = useState('');
  const [budgetStatus, setBudgetStatus] = useState<'draft' | 'active' | 'closed'>('active');
  const [budgetDraftLines, setBudgetDraftLines] = useState<BudgetDraftLine[]>([]);
  const [varianceFromDate, setVarianceFromDate] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [varianceToDate, setVarianceToDate] = useState(() => todayLocalYmd());

  useEffect(() => {
    if (!budgetFiscalYearId && safeFiscalYears.length > 0) {
      setBudgetFiscalYearId(safeFiscalYears[0].id);
    }
  }, [safeFiscalYears, budgetFiscalYearId]);

  useEffect(() => {
    if (selectedBudgetId === 'new') {
      setBudgetName(`Annual Budget ${new Date().getFullYear()}`);
      setBudgetStatus('active');
      if (incomeExpenseAccounts.length > 0) {
        setBudgetDraftLines((prev) =>
          prev.length === 0
            ? [
                {
                  key: 'bl-init-1',
                  accountId: incomeExpenseAccounts[0].id,
                  plannedAmount: '0',
                  notes: '',
                },
              ]
            : prev
        );
      }
      return;
    }

    const existing = safeBudgets.find((b) => b.id === selectedBudgetId);
    if (!existing) return;
    setBudgetName(existing.name);
    setBudgetFiscalYearId(existing.fiscal_year_id);
    setBudgetStatus(existing.status);
    const lines = safeBudgetLines
      .filter((bl) => bl.budget_id === existing.id)
      .map((bl) => ({
        key: bl.id,
        accountId: bl.account_id,
        plannedAmount: String(bl.planned_amount),
        notes: bl.notes || '',
      }));
    setBudgetDraftLines(lines);
  }, [selectedBudgetId, safeBudgets, safeBudgetLines, incomeExpenseAccounts]);

  const addBudgetDraftLine = () => {
    const defaultAcc = incomeExpenseAccounts[0]?.id || '';
    setBudgetDraftLines((prev) => [
      ...prev,
      {
        key: `bl-${Date.now()}-${prev.length}`,
        accountId: defaultAcc,
        plannedAmount: '0',
        notes: '',
      },
    ]);
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!budgetFiscalYearId || !budgetName.trim()) {
      toast.error('Fiscal year and budget name are required.');
      return;
    }

    const seenAccounts = new Set<string>();
    const validLines: Array<{ accountId: string; plannedAmount: number; notes: string }> = [];
    for (let i = 0; i < budgetDraftLines.length; i++) {
      const l = budgetDraftLines[i];
      if (!l.accountId) continue;
      const rawAmt = Number(l.plannedAmount);
      if (!Number.isFinite(rawAmt) || rawAmt < 0) {
        toast.error(`Line ${i + 1}: Planned amount cannot be negative or invalid.`);
        return;
      }
      if (rawAmt === 0) continue;
      if (seenAccounts.has(l.accountId)) {
        const dupAcc = safeAccounts.find((a) => a.id === l.accountId);
        toast.error(
          `Duplicate account "${dupAcc ? `${dupAcc.code} ${dupAcc.name}` : l.accountId}" in budget lines. Combine into one line.`
        );
        return;
      }
      seenAccounts.add(l.accountId);
      validLines.push({
        accountId: l.accountId,
        plannedAmount: roundMoney(rawAmt),
        notes: l.notes.trim(),
      });
    }

    if (validLines.length === 0) {
      toast.error('Add at least one budget line with a positive planned amount.');
      return;
    }

    try {
      setIsSubmitting(true);
      const saved = await saveBudget(tenantId, {
        id: selectedBudgetId !== 'new' ? selectedBudgetId : undefined,
        fiscalYearId: budgetFiscalYearId,
        name: budgetName.trim(),
        status: budgetStatus,
        createdBy: user?.id || 'system',
        lines: validLines,
      });
      await refresh();
      setSelectedBudgetId(saved.id);
      toast.success(`Budget "${saved.name}" saved.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save budget.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const activeBudgetLinesForVariance: BudgetLine[] = useMemo(() => {
    if (selectedBudgetId !== 'new') {
      return safeBudgetLines.filter((bl) => bl.budget_id === selectedBudgetId);
    }
    return budgetDraftLines
      .filter((l) => l.accountId && sanitizeMoney(Number(l.plannedAmount)) > 0)
      .map((l) => ({
        id: l.key,
        tenant_id: tenantId,
        budget_id: 'draft',
        account_id: l.accountId,
        planned_amount: sanitizeMoney(Number(l.plannedAmount)),
        notes: l.notes,
      }));
  }, [selectedBudgetId, safeBudgetLines, budgetDraftLines, tenantId]);

  const varianceRows = useMemo(
    () =>
      computeBudgetVariance(
        activeBudgetLinesForVariance,
        safeAccounts,
        safeJournalEntries,
        safeJournalLines,
        varianceFromDate,
        varianceToDate
      ),
    [
      activeBudgetLinesForVariance,
      safeAccounts,
      safeJournalEntries,
      safeJournalLines,
      varianceFromDate,
      varianceToDate,
    ]
  );

  const varianceStats = useMemo(() => {
    let totalPlanned = 0;
    let totalActual = 0;
    let netVariance = 0;
    let favorableCount = 0;
    let unfavorableCount = 0;
    for (const row of varianceRows) {
      totalPlanned = roundMoney(totalPlanned + (Number.isFinite(row.planned_amount) ? row.planned_amount : 0));
      totalActual = roundMoney(totalActual + (Number.isFinite(row.actual_amount) ? row.actual_amount : 0));
      netVariance = roundMoney(netVariance + (Number.isFinite(row.variance) ? row.variance : 0));
      if (row.status === 'favorable') favorableCount += 1;
      else if (row.status === 'unfavorable') unfavorableCount += 1;
    }
    return { totalPlanned, totalActual, netVariance, favorableCount, unfavorableCount };
  }, [varianceRows]);

  const periodStats = useMemo(() => {
    let openCount = 0;
    let closedCount = 0;
    for (const p of safePeriods) {
      if (p.status === 'open') openCount += 1;
      else closedCount += 1;
    }
    return {
      openCount,
      closedCount,
      fiscalYearCount: safeFiscalYears.length,
      auditCount: safeAuditLogs.length,
    };
  }, [safePeriods, safeFiscalYears.length, safeAuditLogs.length]);

  // -------------------------------------------------------------------------
  // 4. Fiscal Years, Period Closing & Accounting Settings State
  // -------------------------------------------------------------------------
  const [settingsCurrency, setSettingsCurrency] = useState(bundle?.settings?.base_currency || 'PKR');
  const [settingsBasis, setSettingsBasis] = useState<AccountingBasis>(
    bundle?.settings?.accounting_basis || 'accrual'
  );
  const [settingsThreshold, setSettingsThreshold] = useState(
    String(bundle?.settings?.expense_approval_threshold ?? 25000)
  );
  const [periodConfirmTarget, setPeriodConfirmTarget] = useState<{
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    currentStatus: 'open' | 'closed';
  } | null>(null);

  useEffect(() => {
    if (bundle?.settings) {
      setSettingsCurrency(bundle.settings.base_currency);
      setSettingsBasis(bundle.settings.accounting_basis);
      setSettingsThreshold(String(bundle.settings.expense_approval_threshold));
    }
  }, [bundle?.settings]);

  const handleConfirmTogglePeriod = async () => {
    if (!periodConfirmTarget || isSubmitting) return;
    if (!isAdmin) {
      toast.error('Only Admin can open or close accounting periods.');
      return;
    }
    const nextStatus = periodConfirmTarget.currentStatus === 'open' ? 'closed' : 'open';
    try {
      setIsSubmitting(true);
      const updated = await toggleAccountingPeriodStatus(
        tenantId,
        periodConfirmTarget.id,
        nextStatus,
        user?.id || 'system'
      );
      setPeriodConfirmTarget(null);
      await refresh();
      toast.success(`Period ${updated.name} is now ${updated.status.toUpperCase()}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update period status.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!canManageSettings) {
      toast.error('Permission denied: Only Admin, SuperAdmin, or Principal can update accounting settings.');
      return;
    }
    const rawThreshold = settingsThreshold.trim() === '' ? 0 : Number(settingsThreshold);
    if (!Number.isFinite(rawThreshold) || rawThreshold < 0) {
      toast.error('Expense approval threshold must be a valid amount of 0 or greater.');
      return;
    }
    try {
      setIsSubmitting(true);
      await updateAccountingSettings(tenantId, {
        base_currency: settingsCurrency.trim().toUpperCase() || 'PKR',
        accounting_basis: settingsBasis,
        expense_approval_threshold: roundMoney(rawThreshold),
      });
      await refresh();
      toast.success('Accounting settings updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update settings.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const subTabs: Array<{ key: SubTabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { key: 'payroll', label: 'Payroll', icon: Users },
    { key: 'assets', label: 'Fixed Assets', icon: Building2 },
    { key: 'budgets', label: 'Budgets', icon: TrendingUp },
    { key: 'periods', label: 'Periods & Settings', icon: Calendar },
  ];

  return (
    <div className="space-y-6">
      {/* Sub-tab Navigation (distinct secondary segmented control) */}
      <div
        role="tablist"
        aria-label="Payroll, assets, budgets and periods sections"
        className="grid grid-cols-2 sm:inline-flex gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 w-full sm:w-auto print:hidden"
      >
        {subTabs.map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.key)}
              className={cn(
                'inline-flex flex-1 sm:flex-initial items-center justify-center gap-2 px-3.5 py-2 min-h-[44px] md:min-h-[34px] rounded-lg text-xs font-semibold transition-all whitespace-nowrap',
                active
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-white/60 dark:hover:bg-slate-700/50'
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ===================================================================== */}
      {/* SUB-TAB 1: PAYROLL ACCOUNTING                                         */}
      {/* ===================================================================== */}
      {subTab === 'payroll' && (
        <div className="space-y-5">
          {/* Payroll KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Selected Staff
              </p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {payrollTotals.count}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {payrollHistorySummary.unpaidCount > 0
                  ? `${payrollHistorySummary.unpaidCount} unpaid run(s)`
                  : `${payrollHistorySummary.paidCount} paid run(s)`}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Gross Payroll
              </p>
              <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 break-words">
                {formatAmount(payrollTotals.gross, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Basic + allowances
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Deductions
              </p>
              <p className="text-lg sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 break-words">
                {formatAmount(payrollTotals.deductions, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Leaves, ins., other &amp; adv.
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Net Payable
              </p>
              <p className="text-lg sm:text-2xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 break-words">
                {formatAmount(payrollTotals.net, currency)}
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                For {payrollMonth}
              </p>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-600" />
                Monthly Payroll
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <div className="flex items-center gap-1.5 w-full sm:w-auto">
                  <Label htmlFor="payroll-month" className="text-xs shrink-0">Month</Label>
                  <Input
                    id="payroll-month"
                    type="month"
                    value={payrollMonth}
                    onChange={(e) => setPayrollMonth(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px] md:h-9 w-full sm:w-36 text-xs"
                  />
                </div>
                <div className="flex items-center gap-1.5 w-full sm:w-auto">
                  <Label htmlFor="payroll-date" className="text-xs shrink-0">Run Date</Label>
                  <Input
                    id="payroll-date"
                    type="date"
                    value={payrollRunDate}
                    onChange={(e) => setPayrollRunDate(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px] md:h-9 w-full sm:w-36 text-xs"
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-[44px] md:min-h-[36px] w-full sm:w-auto"
                  onClick={loadStaff}
                  disabled={loadingStaff}
                >
                  <RefreshCw className={cn('h-3.5 w-3.5 mr-1', loadingStaff && 'animate-spin')} />
                  Reload Staff
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {payrollRunPeriodLocked && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
                  <Lock className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>Period Locked:</strong> Accounting period{' '}
                    <span className="font-semibold">{payrollRunPeriodLocked.name}</span> is closed. Posting payroll for{' '}
                    <strong>{payrollMonth}</strong> / <strong>{payrollRunDate}</strong> is blocked until an Admin reopens the period.
                  </span>
                </div>
              )}

              {attendanceLoadFailed && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Attendance records failed to load — verify teacher leave counts manually before posting payroll.
                    </span>
                  </span>
                  <Button type="button" size="sm" variant="outline" className="min-h-[44px] md:min-h-[32px] text-xs" onClick={loadStaff}>
                    Retry
                  </Button>
                </div>
              )}

              {payrollTotals.overDeductedCount > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>Negative Net Pay Blocked:</strong> {payrollTotals.overDeductedCount} selected staff{' '}
                    {payrollTotals.overDeductedCount === 1 ? 'member has' : 'members have'} deductions exceeding gross pay. Adjust deductions or uncheck them before posting.
                  </span>
                </div>
              )}

              {existingRunForMonth && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    <strong>Duplicate Month Warning:</strong> Payroll{' '}
                    <span className="font-mono font-semibold">{existingRunForMonth.run_no}</span> ({existingRunForMonth.status}) is already posted for{' '}
                    <strong>{payrollMonth}</strong>.
                  </span>
                </div>
              )}

              {staffRows.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center gap-3 text-center">
                  <Users className="h-8 w-8 text-slate-400" />
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {loadingStaff ? 'Loading staff directory...' : 'No active staff (teacher, principal, accountant, admin) found.'}
                  </p>
                  {!loadingStaff && (
                    <Button type="button" size="sm" variant="outline" onClick={loadStaff} className="min-h-[44px] md:min-h-[36px] text-xs">
                      <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Reload Staff Directory
                    </Button>
                  )}
                </div>
              ) : (
                <>
                {/* Mobile Staff Payroll Cards */}
                <div className="md:hidden space-y-2.5">
                  {staffRows.map((row) => {
                    const { rawNet, isOverDeducted } = getPayrollRowTotals(row);
                    return (
                      <div
                        key={row.employeeId}
                        className={cn(
                          'rounded-xl border p-3 space-y-2.5 text-xs',
                          isOverDeducted && row.selected && 'border-rose-300 dark:border-rose-800 bg-rose-50/40 dark:bg-rose-950/20',
                          !row.selected && 'opacity-50'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2.5 min-h-[44px] font-semibold cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              className="h-4 w-4 shrink-0"
                              checked={row.selected}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, { selected: e.target.checked })
                              }
                            />
                            <span className="truncate">{row.employeeName}</span>
                          </label>
                          <span
                            className={cn(
                              'font-mono font-bold tabular-nums whitespace-nowrap shrink-0',
                              isOverDeducted
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            )}
                          >
                            {formatAmount(rawNet, currency)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
                          <span className="capitalize">{row.employeeRole}</span>
                          {row.leaveDeduction > 0 && (
                            <span className="text-rose-600 dark:text-rose-400 font-semibold tabular-nums">
                              Leave Ded: -{formatAmount(row.leaveDeduction, currency)} ({row.chargeableLeaves}d)
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">Basic / Gross</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.basicSalary}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  basicSalary: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">Best Tch. Allow.</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.bestTeacherAllowance}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  bestTeacherAllowance: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">Other Allow.</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.allowances}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  allowances: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">
                              Leaves ({row.freeLeaves} free)
                            </span>
                            <Input
                              type="number"
                              min={0}
                              step={1}
                              value={row.totalLeaves}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  totalLeaves: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">Insurance Ded.</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.insuranceDeduction}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  insuranceDeduction: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="text-xs font-medium text-muted-foreground block">Other Ded.</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.deductions}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  deductions: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1 col-span-2">
                            <span className="text-xs font-medium text-muted-foreground block">Adv. Recovery</span>
                            <Input
                              type="number"
                              min={0}
                              value={row.advanceRecovery}
                              onChange={(e) =>
                                updateStaffRow(row.employeeId, {
                                  advanceRecovery: sanitizeMoney(Number(e.target.value)),
                                })
                              }
                              className="min-h-[44px] text-right text-xs tabular-nums"
                            />
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleOpenDraftPaySlip(row)}
                          className="w-full min-h-[44px] text-xs font-semibold"
                        >
                          <FileText className="h-3.5 w-3.5 mr-1.5" />
                          Pay Slip
                        </Button>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
                      <tr className="text-left text-slate-600 dark:text-slate-400">
                        <th className="p-2.5 w-10">Incl.</th>
                        <th className="p-2.5">Staff Member</th>
                        <th className="p-2.5">Role</th>
                        <th className="p-2.5 text-right">Basic / Gross</th>
                        <th className="p-2.5 text-right">Best Tch.</th>
                        <th className="p-2.5 text-right">Allowances</th>
                        <th className="p-2.5 text-right">Leaves ({FREE_LEAVES_PER_MONTH} free)</th>
                        <th className="p-2.5 text-right">Insurance</th>
                        <th className="p-2.5 text-right">Other Ded.</th>
                        <th className="p-2.5 text-right">Adv. Rec.</th>
                        <th className="p-2.5 text-right">Net Pay</th>
                        <th className="p-2.5 text-right">Slip</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {staffRows.map((row) => {
                        const { rawNet, isOverDeducted } = getPayrollRowTotals(row);
                        return (
                          <tr
                            key={row.employeeId}
                            className={cn(
                              isOverDeducted && row.selected && 'bg-rose-50/50 dark:bg-rose-950/20',
                              !row.selected && 'opacity-50'
                            )}
                          >
                            <td className="p-2.5">
                              <input
                                type="checkbox"
                                checked={row.selected}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, { selected: e.target.checked })
                                }
                                aria-label={`Include ${row.employeeName}`}
                              />
                            </td>
                            <td className="p-2.5 font-medium whitespace-nowrap">{row.employeeName}</td>
                            <td className="p-2.5 capitalize text-muted-foreground whitespace-nowrap">{row.employeeRole}</td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.basicSalary}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    basicSalary: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-24 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.bestTeacherAllowance}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    bestTeacherAllowance: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-20 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.allowances}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    allowances: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-20 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td className="p-2.5">
                              <div className="flex flex-col items-end gap-0.5">
                                <Input
                                  type="number"
                                  min={0}
                                  step={1}
                                  value={row.totalLeaves}
                                  onChange={(e) =>
                                    updateStaffRow(row.employeeId, {
                                      totalLeaves: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                                    })
                                  }
                                  className="h-8 w-16 ml-auto text-right text-xs tabular-nums"
                                />
                                {row.leaveDeduction > 0 && (
                                  <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums whitespace-nowrap">
                                    -{formatAmount(row.leaveDeduction, currency)}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.insuranceDeduction}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    insuranceDeduction: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-20 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.deductions}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    deductions: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-20 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td className="p-2.5">
                              <Input
                                type="number"
                                min={0}
                                value={row.advanceRecovery}
                                onChange={(e) =>
                                  updateStaffRow(row.employeeId, {
                                    advanceRecovery: sanitizeMoney(Number(e.target.value)),
                                  })
                                }
                                className="h-8 w-20 ml-auto text-right text-xs tabular-nums"
                              />
                            </td>
                            <td
                              className={cn(
                                'p-2.5 text-right font-semibold tabular-nums whitespace-nowrap',
                                isOverDeducted
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              )}
                            >
                              {formatAmount(rawNet, currency)}
                              {isOverDeducted && (
                                <span className="block text-[10px] font-medium">Over-deducted</span>
                              )}
                            </td>
                            <td className="p-2.5 text-right">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => handleOpenDraftPaySlip(row)}
                                className="h-8 px-2.5 text-[11px] font-semibold whitespace-nowrap"
                              >
                                <FileText className="h-3.5 w-3.5 mr-1" />
                                Pay Slip
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
                <div className="flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  <span>Staff Included: <strong className="text-foreground">{payrollTotals.count}</strong></span>
                  <span>Gross: <strong className="text-foreground">{formatAmount(payrollTotals.gross, currency)}</strong></span>
                  <span>Deductions: <strong className="text-foreground">{formatAmount(payrollTotals.deductions, currency)}</strong></span>
                  <span>Net Payable: <strong className="text-emerald-600 dark:text-emerald-400">{formatAmount(payrollTotals.net, currency)}</strong></span>
                </div>
                <Button
                  onClick={handleRunPayroll}
                  disabled={
                    isSubmitting ||
                    payrollTotals.net <= 0 ||
                    payrollTotals.overDeductedCount > 0 ||
                    Boolean(payrollRunPeriodLocked)
                  }
                  className="min-h-[44px] md:min-h-[36px] w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <DollarSign className="h-4 w-4 mr-1.5" />
                  {payrollRunPeriodLocked ? 'Period Locked' : 'Run & Post Monthly Payroll'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Payroll Runs History */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-bold">Payroll History</CardTitle>
            </CardHeader>
            <CardContent>
              {safePayrollRuns.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No payroll runs recorded yet.</p>
              ) : (
                <>
                {/* Mobile Payroll History Cards */}
                <div className="md:hidden space-y-2.5">
                  {safePayrollRuns.map((run) => (
                    <div key={run.id} className="rounded-xl border p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold block">{run.run_no}</span>
                          <span className="text-[11px] text-muted-foreground">
                            {run.payroll_month} &bull; {run.run_date}
                          </span>
                        </div>
                        <Badge
                          variant="outline"
                          className={cn(
                            'uppercase text-[10px]',
                            run.status === 'paid'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          )}
                        >
                          {run.status}{run.payment_method ? ` (${run.payment_method})` : ''}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-1.5 min-[440px]:gap-2 pt-1.5 border-t text-[11px] tabular-nums">
                        <div className="flex items-center justify-between gap-2 min-[440px]:block">
                          <span className="text-muted-foreground min-[440px]:block">Gross</span>
                          <span>{formatAmount(run.total_gross, currency)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-center">
                          <span className="text-muted-foreground min-[440px]:block">Ded.</span>
                          <span>{formatAmount(run.total_deductions, currency)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-right">
                          <span className="text-muted-foreground min-[440px]:block">Net</span>
                          <span className="font-bold">{formatAmount(run.total_net, currency)}</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className={cn('min-h-[44px] text-xs', run.status === 'paid' && 'col-span-2')}
                          onClick={() => setSlipRun(run)}
                        >
                          <Printer className="h-3.5 w-3.5 mr-1" />
                          Slips
                        </Button>
                        {run.status !== 'paid' && (
                          <Button
                            size="sm"
                            className="min-h-[44px] text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                            onClick={() => openPayDialog(run)}
                          >
                            <CreditCard className="h-3.5 w-3.5 mr-1" />
                            Pay Run
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
                      <tr className="text-left text-slate-600 dark:text-slate-400">
                        <th className="p-2.5">Run No</th>
                        <th className="p-2.5">Month</th>
                        <th className="p-2.5">Run Date</th>
                        <th className="p-2.5 text-right">Gross</th>
                        <th className="p-2.5 text-right">Deductions</th>
                        <th className="p-2.5 text-right">Net Payable</th>
                        <th className="p-2.5">Status</th>
                        <th className="p-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {safePayrollRuns.map((run) => (
                        <tr key={run.id}>
                          <td className="p-2.5 font-mono font-semibold">{run.run_no}</td>
                          <td className="p-2.5">{run.payroll_month}</td>
                          <td className="p-2.5">{run.run_date}</td>
                          <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(run.total_gross, currency)}</td>
                          <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(run.total_deductions, currency)}</td>
                          <td className="p-2.5 text-right font-semibold tabular-nums whitespace-nowrap">{formatAmount(run.total_net, currency)}</td>
                          <td className="p-2.5">
                            <Badge
                              variant="outline"
                              className={cn(
                                'uppercase text-[10px]',
                                run.status === 'paid'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              )}
                            >
                              {run.status}{run.payment_method ? ` (${run.payment_method})` : ''}
                            </Badge>
                          </td>
                          <td className="p-2.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                className="min-h-[32px] h-8 text-xs"
                                onClick={() => setSlipRun(run)}
                              >
                                <Printer className="h-3.5 w-3.5 mr-1" />
                                Slips
                              </Button>
                              {run.status !== 'paid' && (
                                <Button
                                  size="sm"
                                  className="min-h-[32px] h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                                  onClick={() => openPayDialog(run)}
                                >
                                  <CreditCard className="h-3.5 w-3.5 mr-1" />
                                  Pay Run
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 2: FIXED ASSETS & DEPRECIATION                                */}
      {/* ===================================================================== */}
      {subTab === 'assets' && (
        <div className="space-y-5">
          {/* Fixed Assets KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Registered Assets
              </p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {assetStats.count}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {formatAmount(assetStats.totalMonthlyDep, currency)}/mo dep.
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Gross Cost
              </p>
              <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 break-words">
                {formatAmount(assetStats.totalCost, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Original purchase value
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Accum. Dep.
              </p>
              <p className="text-lg sm:text-2xl font-bold text-amber-700 dark:text-amber-400 mt-1 break-words">
                {formatAmount(assetStats.totalAccumDep, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Contra-asset (1219)
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Net Book Value
              </p>
              <p className={cn('text-lg sm:text-2xl font-bold mt-1 break-words', assetStats.totalNbv < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400')}>
                {formatAmount(assetStats.totalNbv, currency)}
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                Cost minus accum. dep.
              </p>
            </div>
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Plus className="h-4 w-4 text-emerald-600" />
                Add Fixed Asset
              </CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRegisterAsset} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="ast-code" className="text-xs">Asset Code (Optional)</Label>
                  <Input
                    id="ast-code"
                    placeholder="Auto e.g. AST-00001"
                    value={assetCode}
                    onChange={(e) => setAssetCode(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-name" className="text-xs">Asset Name *</Label>
                  <Input
                    id="ast-name"
                    placeholder="e.g. Dell OptiPlex Lab PC"
                    value={assetName}
                    onChange={(e) => setAssetName(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-cat" className="text-xs">Category</Label>
                  <Select value={assetCategory} onValueChange={setAssetCategory}>
                    <SelectTrigger id="ast-cat" className="min-h-[44px] md:min-h-[36px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="IT & Computers">IT & Computers</SelectItem>
                      <SelectItem value="Furniture & Fixtures">Furniture & Fixtures</SelectItem>
                      <SelectItem value="Lab Equipment">Lab Equipment</SelectItem>
                      <SelectItem value="Vehicles & Transport">Vehicles & Transport</SelectItem>
                      <SelectItem value="Building & Civil">Building & Civil</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-date" className="text-xs">Purchase Date</Label>
                  <Input
                    id="ast-date"
                    type="date"
                    value={assetPurchaseDate}
                    onChange={(e) => setAssetPurchaseDate(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-cost" className="text-xs">Purchase Cost ({currency}) *</Label>
                  <Input
                    id="ast-cost"
                    type="number"
                    min={1}
                    step="0.01"
                    value={assetCost}
                    onChange={(e) => setAssetCost(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-salvage" className="text-xs">Salvage Value ({currency})</Label>
                  <Input
                    id="ast-salvage"
                    type="number"
                    min={0}
                    step="0.01"
                    value={assetSalvage}
                    onChange={(e) => setAssetSalvage(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ast-life" className="text-xs">Useful Life (Months)</Label>
                  <Input
                    id="ast-life"
                    type="number"
                    min={1}
                    value={assetLifeMonths}
                    onChange={(e) => setAssetLifeMonths(e.target.value)}
                    className="min-h-[44px] md:min-h-[36px]"
                  />
                </div>
                <div className="flex flex-col justify-end gap-1">
                  {assetMonthlyDepPreview !== null && (
                    <span className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                      Est. straight-line:{' '}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {formatAmount(assetMonthlyDepPreview, currency)}/mo
                      </strong>
                    </span>
                  )}
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full sm:w-auto min-h-[44px] md:min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    <Plus className="h-4 w-4 mr-1.5" />
                    Register Asset
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <CardTitle className="text-base font-bold">Fixed Assets &amp; Depreciation</CardTitle>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Label htmlFor="dep-month" className="text-xs whitespace-nowrap">Depreciation Month</Label>
                <Input
                  id="dep-month"
                  type="month"
                  value={depPeriodMonth}
                  onChange={(e) => setDepPeriodMonth(e.target.value)}
                  className="min-h-[44px] md:min-h-[36px] md:h-9 w-full sm:w-36 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {depPeriodLocked && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
                  <Lock className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>Period Locked:</strong> Period{' '}
                    <span className="font-semibold">{depPeriodLocked.name}</span> is closed. Depreciation posting for{' '}
                    <strong>{depPeriodMonth}</strong> is blocked until reopened by an Admin.
                  </span>
                </div>
              )}

              {safeAssets.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center gap-2 text-center">
                  <Building2 className="h-8 w-8 text-slate-400" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No fixed assets registered yet.</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Add computers, furniture, or equipment above to automate monthly depreciation.</p>
                </div>
              ) : (
                <>
                <div className="md:hidden space-y-2.5">
                  {safeAssets.map((asset) => {
                    const monthlyDep = computeMonthlyDepreciation(asset);
                    const cost = Number.isFinite(Number(asset.purchase_cost)) ? Number(asset.purchase_cost) : 0;
                    const accum = Number.isFinite(Number(asset.accumulated_depreciation)) ? Number(asset.accumulated_depreciation) : 0;
                    const nbv = roundMoney(cost - accum);
                    const alreadyPosted = safeDepreciationEntries.some(
                      (d) => d.asset_id === asset.id && d.period_month === depPeriodMonth
                    );
                    return (
                      <div key={asset.id} className="rounded-xl border p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono font-semibold block">{asset.asset_code}</span>
                            <p className="font-medium">{asset.name}</p>
                            <p className="text-[11px] text-muted-foreground">{asset.category}</p>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-xs text-muted-foreground block">NBV</span>
                            <span className={cn('font-bold tabular-nums whitespace-nowrap', nbv < 0 && 'text-rose-600 dark:text-rose-400')}>
                              {formatAmount(nbv, currency)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1.5 border-t text-[11px] tabular-nums">
                          <span>Cost: {formatAmount(cost, currency)}</span>
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Dep/mo: {formatAmount(monthlyDep, currency)}</span>
                        </div>
                        <Button
                          size="sm"
                          variant={alreadyPosted ? 'outline' : 'default'}
                          className={cn(
                            'w-full min-h-[44px] text-xs',
                            !alreadyPosted && !depPeriodLocked && 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          )}
                          disabled={isSubmitting || monthlyDep <= 0 || alreadyPosted || Boolean(depPeriodLocked)}
                          onClick={() => handlePostDepreciation(asset.id)}
                        >
                          {alreadyPosted
                            ? 'Posted'
                            : depPeriodLocked
                              ? 'Period Locked'
                              : monthlyDep <= 0
                                ? 'Fully Depreciated'
                                : 'Post Dep.'}
                        </Button>
                      </div>
                    );
                  })}
                </div>
                <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
                      <tr className="text-left text-slate-600 dark:text-slate-400">
                        <th className="p-2.5">Code</th>
                        <th className="p-2.5">Asset</th>
                        <th className="p-2.5">Category</th>
                        <th className="p-2.5 text-right">Cost</th>
                        <th className="p-2.5 text-right">Accum. Dep.</th>
                        <th className="p-2.5 text-right">Net Book Value</th>
                        <th className="p-2.5 text-right">Monthly Dep.</th>
                        <th className="p-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {safeAssets.map((asset) => {
                        const monthlyDep = computeMonthlyDepreciation(asset);
                        const cost = Number.isFinite(Number(asset.purchase_cost)) ? Number(asset.purchase_cost) : 0;
                        const accum = Number.isFinite(Number(asset.accumulated_depreciation)) ? Number(asset.accumulated_depreciation) : 0;
                        const nbv = roundMoney(cost - accum);
                        const alreadyPosted = safeDepreciationEntries.some(
                          (d) => d.asset_id === asset.id && d.period_month === depPeriodMonth
                        );
                        return (
                          <tr key={asset.id}>
                            <td className="p-2.5 font-mono font-semibold">{asset.asset_code}</td>
                            <td className="p-2.5 font-medium">{asset.name}</td>
                            <td className="p-2.5 text-muted-foreground">{asset.category}</td>
                            <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(cost, currency)}</td>
                            <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(accum, currency)}</td>
                            <td className={cn('p-2.5 text-right font-semibold tabular-nums whitespace-nowrap', nbv < 0 && 'text-rose-600 dark:text-rose-400')}>
                              {formatAmount(nbv, currency)}
                            </td>
                            <td className="p-2.5 text-right text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums whitespace-nowrap">
                              {formatAmount(monthlyDep, currency)}
                            </td>
                            <td className="p-2.5 text-right">
                              <Button
                                size="sm"
                                variant={alreadyPosted ? 'outline' : 'default'}
                                className={cn(
                                  'min-h-[32px] h-8 text-xs',
                                  !alreadyPosted && !depPeriodLocked && 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                )}
                                disabled={isSubmitting || monthlyDep <= 0 || alreadyPosted || Boolean(depPeriodLocked)}
                                onClick={() => handlePostDepreciation(asset.id)}
                              >
                                {alreadyPosted
                                  ? 'Posted'
                                  : depPeriodLocked
                                    ? 'Period Locked'
                                    : monthlyDep <= 0
                                      ? 'Fully Depreciated'
                                      : 'Post Dep.'}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              )}

              {safeDepreciationEntries.length > 0 && (
                <div className="pt-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">
                    Recent Depreciation Journal Entries
                  </h4>
                  <div className="md:hidden space-y-2">
                    {safeDepreciationEntries.slice(0, 10).map((dep) => {
                      const asset = safeAssets.find((a) => a.id === dep.asset_id);
                      return (
                        <div key={dep.id} className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground block">
                              {dep.period_month}
                            </span>
                            <p className="font-medium truncate">
                              {asset ? `${asset.asset_code} — ${asset.name}` : dep.asset_id}
                            </p>
                          </div>
                          <span className="font-semibold tabular-nums whitespace-nowrap shrink-0">
                            {formatAmount(dep.amount, currency)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
                        <tr className="text-left text-slate-600 dark:text-slate-400">
                          <th className="p-2">Period</th>
                          <th className="p-2">Asset</th>
                          <th className="p-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {safeDepreciationEntries.slice(0, 10).map((dep) => {
                          const asset = safeAssets.find((a) => a.id === dep.asset_id);
                          return (
                            <tr key={dep.id}>
                              <td className="p-2 font-mono">{dep.period_month}</td>
                              <td className="p-2">{asset ? `${asset.asset_code} — ${asset.name}` : dep.asset_id}</td>
                              <td className="p-2 text-right font-semibold tabular-nums whitespace-nowrap">{formatAmount(dep.amount, currency)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 3: BUDGETS & VARIANCE                                         */}
      {/* ===================================================================== */}
      {subTab === 'budgets' && (
        <div className="space-y-5">
          {/* Budgets KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Total Planned
              </p>
              <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 break-words">
                {formatAmount(varianceStats.totalPlanned, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {varianceRows.length} budget line(s)
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Total Actual
              </p>
              <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 break-words">
                {formatAmount(varianceStats.totalActual, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {varianceFromDate} to {varianceToDate}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Net Variance
              </p>
              <p
                className={cn(
                  'text-lg sm:text-2xl font-bold mt-1 break-words',
                  varianceStats.netVariance > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : varianceStats.netVariance < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-900 dark:text-white'
                )}
              >
                {varianceStats.netVariance > 0 ? '+' : ''}
                {formatAmount(varianceStats.netVariance, currency)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Signed favorable / unfavorable
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Line Health
              </p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
                <span className="text-emerald-600 dark:text-emerald-400">{varianceStats.favorableCount}</span>
                <span className="text-slate-400 mx-1">/</span>
                <span className="text-rose-600 dark:text-rose-400">{varianceStats.unfavorableCount}</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Favorable / unfavorable
              </p>
            </div>
          </div>

          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-emerald-600" />
                Budget Planner
              </CardTitle>
              <div className="w-full sm:w-64">
                <Select value={selectedBudgetId} onValueChange={setSelectedBudgetId}>
                  <SelectTrigger className="min-h-[44px] md:min-h-[36px]">
                    <SelectValue placeholder="Select budget" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="new">+ Create New Budget</SelectItem>
                    {safeBudgets.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name} ({b.status})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveBudget} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="bdg-name" className="text-xs">Budget Name *</Label>
                    <Input
                      id="bdg-name"
                      value={budgetName}
                      onChange={(e) => setBudgetName(e.target.value)}
                      className="min-h-[44px] md:min-h-[36px]"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bdg-fy" className="text-xs">Fiscal Year *</Label>
                    <Select value={budgetFiscalYearId || undefined} onValueChange={setBudgetFiscalYearId}>
                      <SelectTrigger id="bdg-fy" className="min-h-[44px] md:min-h-[36px]">
                        <SelectValue placeholder="Select fiscal year" />
                      </SelectTrigger>
                      <SelectContent>
                        {safeFiscalYears.map((fy) => (
                          <SelectItem key={fy.id} value={fy.id}>
                            {fy.name} ({fy.start_date} – {fy.end_date})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="bdg-status" className="text-xs">Status</Label>
                    <Select
                      value={budgetStatus}
                      onValueChange={(v) => setBudgetStatus(v as 'draft' | 'active' | 'closed')}
                    >
                      <SelectTrigger id="bdg-status" className="min-h-[44px] md:min-h-[36px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="draft">Draft</SelectItem>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="closed">Closed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold">Budget Lines</Label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={addBudgetDraftLine}
                      className="min-h-[44px] md:min-h-[36px]"
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" />
                      Add Line
                    </Button>
                  </div>
                  <div className="space-y-2">
                    {budgetDraftLines.map((line, idx) => (
                      <div key={line.key} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <div className="sm:col-span-5">
                          <Select
                            value={line.accountId || undefined}
                            onValueChange={(val) =>
                              setBudgetDraftLines((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, accountId: val } : item))
                              )
                            }
                          >
                            <SelectTrigger className="min-h-[44px] md:min-h-[36px] text-xs">
                              <SelectValue placeholder="Select account" />
                            </SelectTrigger>
                            <SelectContent>
                              {incomeExpenseAccounts.map((acc) => (
                                <SelectItem key={acc.id} value={acc.id}>
                                  {acc.code} — {acc.name} ({acc.account_type})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="sm:col-span-3">
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            placeholder="Planned amount"
                            value={line.plannedAmount}
                            onChange={(e) =>
                              setBudgetDraftLines((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, plannedAmount: e.target.value } : item
                                )
                              )
                            }
                            className="min-h-[44px] md:min-h-[36px] text-xs"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <Input
                            placeholder="Notes (optional)"
                            value={line.notes}
                            onChange={(e) =>
                              setBudgetDraftLines((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, notes: e.target.value } : item
                                )
                              )
                            }
                            className="min-h-[44px] md:min-h-[36px] text-xs"
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove budget line ${idx + 1}`}
                            className="min-h-[44px] min-w-[44px] md:min-h-[36px] md:min-w-[36px] text-rose-500"
                            onClick={() =>
                              setBudgetDraftLines((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full sm:w-auto min-h-[44px] md:min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    Save Budget
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <CardTitle className="text-base font-bold">Budget vs Actual</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="date"
                  value={varianceFromDate}
                  onChange={(e) => setVarianceFromDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[36px] w-full sm:w-36 text-xs"
                />
                <span className="text-xs text-muted-foreground">to</span>
                <Input
                  type="date"
                  value={varianceToDate}
                  onChange={(e) => setVarianceToDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[36px] w-full sm:w-36 text-xs"
                />
              </div>
            </CardHeader>
            <CardContent>
              {varianceRows.length === 0 ? (
                <div className="py-8 flex flex-col items-center justify-center gap-3 text-center">
                  <TrendingUp className="h-8 w-8 text-slate-400" />
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Add or select a budget with planned lines to view variance analysis.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={addBudgetDraftLine}
                    className="min-h-[44px] md:min-h-[36px] text-xs"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1.5" /> Add Budget Line
                  </Button>
                </div>
              ) : (
                <>
                <div className="md:hidden space-y-2.5">
                  {varianceRows.map((row, idx) => (
                    <div key={`${row.account_id}-${idx}`} className="rounded-xl border p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">
                            {row.account_code} &bull; <span className="capitalize">{row.account_type}</span>
                          </span>
                          <p className="font-semibold truncate">{row.account_name}</p>
                        </div>
                        <Badge
                          variant="outline"
                          className={cn(
                            'uppercase text-[10px] shrink-0',
                            row.status === 'favorable'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                              : row.status === 'unfavorable'
                                ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : 'border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300'
                          )}
                        >
                          {(row.status ?? '').replace(/_/g, ' ')}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-1.5 min-[440px]:gap-2 pt-1.5 border-t text-[11px] tabular-nums">
                        <div className="flex items-center justify-between gap-2 min-[440px]:block">
                          <span className="text-muted-foreground">Planned</span>
                          <span className="font-mono">{formatAmount(row.planned_amount, currency)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-center">
                          <span className="text-muted-foreground">Actual</span>
                          <span className="font-mono">{formatAmount(row.actual_amount, currency)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-right">
                          <span className="text-muted-foreground">Var ({(Number.isFinite(row.variance_pct) ? row.variance_pct : 0).toFixed(1)}%)</span>
                          <span
                            className={cn(
                              'font-mono font-semibold',
                              row.variance > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : row.variance < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : ''
                            )}
                          >
                            {row.variance > 0 ? '+' : ''}
                            {formatAmount(row.variance, currency)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800">
                      <tr className="text-left text-slate-600 dark:text-slate-400">
                        <th className="p-2.5">Account</th>
                        <th className="p-2.5">Type</th>
                        <th className="p-2.5 text-right">Planned</th>
                        <th className="p-2.5 text-right">Actual</th>
                        <th className="p-2.5 text-right">Variance</th>
                        <th className="p-2.5 text-right">Var %</th>
                        <th className="p-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {varianceRows.map((row, idx) => (
                        <tr key={`${row.account_id}-${idx}`}>
                          <td className="p-2.5 font-medium">
                            <span className="font-mono text-muted-foreground mr-1.5">{row.account_code}</span>
                            {row.account_name}
                          </td>
                          <td className="p-2.5 capitalize text-muted-foreground">{row.account_type}</td>
                          <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(row.planned_amount, currency)}</td>
                          <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{formatAmount(row.actual_amount, currency)}</td>
                          <td
                            className={cn(
                              'p-2.5 text-right font-semibold tabular-nums whitespace-nowrap',
                              row.variance > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : row.variance < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : ''
                            )}
                          >
                            {row.variance > 0 ? '+' : ''}
                            {formatAmount(row.variance, currency)}
                          </td>
                          <td
                            className={cn(
                              'p-2.5 text-right tabular-nums whitespace-nowrap',
                              row.variance_pct > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : row.variance_pct < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : ''
                            )}
                          >
                            {(Number.isFinite(row.variance_pct) ? row.variance_pct : 0).toFixed(1)}%
                          </td>
                          <td className="p-2.5">
                            <Badge
                              variant="outline"
                              className={cn(
                                'uppercase text-[10px]',
                                row.status === 'favorable'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : row.status === 'unfavorable'
                                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                    : 'border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300'
                              )}
                            >
                              {(row.status ?? '').replace(/_/g, ' ')}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-50/80 dark:bg-slate-900/60 border-t border-slate-200 dark:border-slate-800 font-bold tabular-nums">
                      <tr>
                        <td colSpan={2} className="p-2.5 text-right text-slate-700 dark:text-slate-300">
                          Totals
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap">
                          {formatAmount(varianceStats.totalPlanned, currency)}
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap">
                          {formatAmount(varianceStats.totalActual, currency)}
                        </td>
                        <td
                          className={cn(
                            'p-2.5 text-right whitespace-nowrap',
                            varianceStats.netVariance > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : varianceStats.netVariance < 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : ''
                          )}
                        >
                          {varianceStats.netVariance > 0 ? '+' : ''}
                          {formatAmount(varianceStats.netVariance, currency)}
                        </td>
                        <td colSpan={2} className="p-2.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                          {varianceStats.favorableCount} fav / {varianceStats.unfavorableCount} unfav
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 4: FISCAL YEARS, PERIOD CLOSING, SETTINGS & AUDIT LOGS        */}
      {/* ===================================================================== */}
      {subTab === 'periods' && (
        <div className="space-y-5">
          {/* Periods KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Open Periods
              </p>
              <p className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                {periodStats.openCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Accepting postings
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Closed / Locked
              </p>
              <p className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">
                {periodStats.closedCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Protected from edits
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Fiscal Years
              </p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {periodStats.fiscalYearCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Basis: <span className="capitalize">{settingsBasis}</span>
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm min-w-0 overflow-hidden">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Audit Events
              </p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {periodStats.auditCount}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Immutable trail
              </p>
            </div>
          </div>

          {/* Accounting Settings */}
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Settings className="h-4 w-4 text-emerald-600" />
                Settings
              </CardTitle>
              {!canManageSettings && (
                <Badge variant="outline" className="text-[11px] border-amber-500/40 text-amber-700 dark:text-amber-300">
                  <ShieldCheck className="h-3.5 w-3.5 mr-1" />
                  Admin / Principal Only
                </Badge>
              )}
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveSettings} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
                <div className="space-y-1.5">
                  <Label htmlFor="set-currency" className="text-xs">Base Currency</Label>
                  <Select
                    value={settingsCurrency}
                    onValueChange={setSettingsCurrency}
                    disabled={!canManageSettings || isSubmitting}
                  >
                    <SelectTrigger id="set-currency" className="min-h-[44px] md:min-h-[36px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PKR">PKR — Pakistani Rupee</SelectItem>
                      <SelectItem value="USD">USD — US Dollar</SelectItem>
                      <SelectItem value="AED">AED — UAE Dirham</SelectItem>
                      <SelectItem value="SAR">SAR — Saudi Riyal</SelectItem>
                      <SelectItem value="GBP">GBP — British Pound</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="set-basis" className="text-xs">Accounting Basis</Label>
                  <Select
                    value={settingsBasis}
                    onValueChange={(v) => setSettingsBasis(v as AccountingBasis)}
                    disabled={!canManageSettings || isSubmitting}
                  >
                    <SelectTrigger id="set-basis" className="min-h-[44px] md:min-h-[36px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="accrual">Accrual Basis</SelectItem>
                      <SelectItem value="cash">Cash Basis</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="set-threshold" className="text-xs">Expense Approval Threshold</Label>
                  <Input
                    id="set-threshold"
                    type="number"
                    min={0}
                    step="100"
                    value={settingsThreshold}
                    onChange={(e) => setSettingsThreshold(e.target.value)}
                    disabled={!canManageSettings || isSubmitting}
                    className="min-h-[44px] md:min-h-[36px]"
                  />
                </div>
                <Button
                  type="submit"
                  disabled={!canManageSettings || isSubmitting}
                  className="w-full sm:w-auto min-h-[44px] md:min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Save Settings
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* Fiscal Years & 12 Accounting Periods */}
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <Calendar className="h-4 w-4 text-emerald-600" />
                Fiscal Years &amp; Periods
              </CardTitle>
              {!isAdmin && (
                <Badge variant="outline" className="text-[11px] border-amber-500/40 text-amber-700 dark:text-amber-300">
                  <ShieldCheck className="h-3.5 w-3.5 mr-1" />
                  Admin Only Controls
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {safeFiscalYears.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">
                  No fiscal years configured yet.
                </p>
              ) : (
                safeFiscalYears.map((fy) => {
                const fyPeriods = safePeriods
                  .filter((p) => p.fiscal_year_id === fy.id)
                  .sort((a, b) => a.period_number - b.period_number);
                return (
                  <div key={fy.id} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900/60 px-3 py-2 rounded-lg border">
                      <div className="text-xs font-bold min-w-0">
                        {fy.name}{' '}
                        <span className="font-normal text-muted-foreground">
                          ({fy.start_date} to {fy.end_date})
                        </span>
                      </div>
                      <Badge variant="outline" className="uppercase text-[10px]">
                        {fy.status}
                      </Badge>
                    </div>
                    <div className="md:hidden space-y-2">
                      {fyPeriods.map((period) => (
                        <div key={period.id} className="rounded-xl border p-3 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold">
                              #{period.period_number} &bull; {period.name}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {period.start_date} to {period.end_date}
                            </div>
                            <Badge
                              variant="outline"
                              className={cn(
                                'uppercase text-[10px] mt-1',
                                period.status === 'open'
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                              )}
                            >
                              {period.status}
                            </Badge>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="min-h-[44px] text-xs shrink-0"
                            disabled={!isAdmin || isSubmitting || (fy.status === 'closed' && period.status === 'closed')}
                            onClick={() =>
                              setPeriodConfirmTarget({
                                id: period.id,
                                name: period.name,
                                startDate: period.start_date,
                                endDate: period.end_date,
                                currentStatus: period.status,
                              })
                            }
                          >
                            {period.status === 'open' ? (
                              <>
                                <Lock className="h-3.5 w-3.5 mr-1" />
                                Close
                              </>
                            ) : fy.status === 'closed' ? (
                              <>
                                <Lock className="h-3.5 w-3.5 mr-1" />
                                FY Closed
                              </>
                            ) : (
                              <>
                                <Unlock className="h-3.5 w-3.5 mr-1" />
                                Reopen
                              </>
                            )}
                          </Button>
                        </div>
                      ))}
                    </div>

                    <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-900/40 border-b border-slate-200 dark:border-slate-800">
                          <tr className="text-left text-slate-600 dark:text-slate-400">
                            <th className="p-2.5">#</th>
                            <th className="p-2.5">Period</th>
                            <th className="p-2.5">Start Date</th>
                            <th className="p-2.5">End Date</th>
                            <th className="p-2.5">Status</th>
                            <th className="p-2.5 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          {fyPeriods.map((period) => (
                            <tr key={period.id}>
                              <td className="p-2.5 font-mono text-muted-foreground">{period.period_number}</td>
                              <td className="p-2.5 font-medium">{period.name}</td>
                              <td className="p-2.5">{period.start_date}</td>
                              <td className="p-2.5">{period.end_date}</td>
                              <td className="p-2.5">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    'uppercase text-[10px]',
                                    period.status === 'open'
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                      : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                  )}
                                >
                                  {period.status}
                                </Badge>
                              </td>
                              <td className="p-2.5 text-right">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="min-h-[32px] h-8 text-xs"
                                  disabled={!isAdmin || isSubmitting || (fy.status === 'closed' && period.status === 'closed')}
                                  onClick={() =>
                                    setPeriodConfirmTarget({
                                      id: period.id,
                                      name: period.name,
                                      startDate: period.start_date,
                                      endDate: period.end_date,
                                      currentStatus: period.status,
                                    })
                                  }
                                >
                                  {period.status === 'open' ? (
                                    <>
                                      <Lock className="h-3 w-3 mr-1" />
                                      Close Period
                                    </>
                                  ) : fy.status === 'closed' ? (
                                    <>
                                      <Lock className="h-3 w-3 mr-1" />
                                      FY Closed
                                    </>
                                  ) : (
                                    <>
                                      <Unlock className="h-3 w-3 mr-1" />
                                      Reopen Period
                                    </>
                                  )}
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })
              )}
            </CardContent>
          </Card>

          {/* Immutable Audit Logs */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <FileText className="h-4 w-4 text-emerald-600" />
                Audit Log
              </CardTitle>
            </CardHeader>
            <CardContent>
              {safeAuditLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No audit log entries recorded yet.</p>
              ) : (
                <>
                <div className="md:hidden space-y-2 max-h-96 overflow-y-auto">
                  {safeAuditLogs.map((log) => (
                    <div key={log.id} className="rounded-xl border p-3 space-y-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge variant="outline" className="text-[10px] uppercase shrink-0">
                          {log.action}
                        </Badge>
                        <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                          {(log.created_at ?? '').slice(0, 19).replace('T', ' ')}
                        </span>
                      </div>
                      <div className="font-medium">
                        {log.user_name || log.user_id}{' '}
                        <span className="font-mono text-[11px] text-muted-foreground">
                          ({log.entity_type} {(log.entity_id ?? '').slice(0, 12)})
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground break-words">
                        {formatAuditDetails(log.new_values)}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto overscroll-x-contain border border-slate-200 dark:border-slate-800 rounded-xl max-h-96 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10">
                      <tr className="text-left text-slate-600 dark:text-slate-400">
                        <th className="p-2.5">Timestamp</th>
                        <th className="p-2.5">Actor</th>
                        <th className="p-2.5">Action</th>
                        <th className="p-2.5">Entity</th>
                        <th className="p-2.5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {safeAuditLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="p-2.5 font-mono text-[11px] whitespace-nowrap">
                            {(log.created_at ?? '').slice(0, 19).replace('T', ' ')}
                          </td>
                          <td className="p-2.5 font-medium">{log.user_name || log.user_id}</td>
                          <td className="p-2.5">
                            <Badge variant="outline" className="text-[10px] uppercase">
                              {log.action}
                            </Badge>
                          </td>
                          <td className="p-2.5 font-mono text-[11px]">
                            {log.entity_type} ({(log.entity_id ?? '').slice(0, 12)})
                          </td>
                          <td className="p-2.5 text-muted-foreground max-w-md break-words">
                            {formatAuditDetails(log.new_values)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PAY PAYROLL RUN DIALOG                                                */}
      {/* ===================================================================== */}
      <Dialog open={Boolean(payDialogRun)} onOpenChange={(open) => !open && setPayDialogRun(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pay Payroll {payDialogRun?.run_no}</DialogTitle>
            <DialogDescription>
              Pay {payDialogRun ? formatAmount(payDialogRun.total_net, currency) : ''} via cash or bank.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Payment Method</Label>
              <Select value={payMethod} onValueChange={(v) => setPayMethod(v as 'cash' | 'bank')}>
                <SelectTrigger className="min-h-[44px] md:min-h-[36px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bank">Bank Deposit</SelectItem>
                  <SelectItem value="cash">Cash Box</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {payMethod === 'bank' && (
              <div className="space-y-1.5">
                <Label className="text-xs">Bank Account</Label>
                <Select value={payBankId || undefined} onValueChange={setPayBankId} disabled={safeBankAccounts.length === 0}>
                  <SelectTrigger className="min-h-[44px] md:min-h-[36px]">
                    <SelectValue placeholder={safeBankAccounts.length === 0 ? 'No bank accounts configured' : 'Select bank account'} />
                  </SelectTrigger>
                  <SelectContent>
                    {safeBankAccounts.map((bank) => (
                      <SelectItem key={bank.id} value={bank.id}>
                        {bank.account_name} — {bank.bank_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {safeBankAccounts.length === 0 && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    No bank account is configured. Add one in Cash &amp; Bank or switch payment method to Cash Box.
                  </p>
                )}
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setPayDialogRun(null)}
              className="w-full sm:w-auto min-h-[44px] md:min-h-[36px]"
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirmPayRun}
              disabled={isSubmitting || (payMethod === 'bank' && !payBankId)}
              className="w-full sm:w-auto min-h-[44px] md:min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <CheckCircle2 className="h-4 w-4 mr-1.5" />
              Confirm Disbursement
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================================================================== */}
      {/* PRINTABLE SALARY SLIPS DIALOG                                         */}
      {/* ===================================================================== */}
      <Dialog open={Boolean(slipRun)} onOpenChange={(open) => !open && setSlipRun(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-3xl max-h-[85dvh] overflow-y-auto print:max-h-none print:overflow-visible">
          <DialogHeader className="print:hidden">
            <DialogTitle>Salary Slips — {slipRun?.run_no} ({slipRun?.payroll_month})</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {slipItems.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                No individual employee items found for this payroll run.
              </p>
            ) : (
              slipItems.map((item) => (
                <div
                  key={item.id}
                  className="border rounded-xl p-4 space-y-2 bg-white dark:bg-slate-950 break-inside-avoid"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                    <div>
                      <p className="font-bold text-sm">{activeTenant?.schoolName || 'BLS School'}</p>
                      <p className="text-xs text-muted-foreground">
                        Salary Slip • {slipRun?.payroll_month} ({slipRun?.run_no})
                      </p>
                    </div>
                    <Badge variant="outline" className="uppercase text-[10px]">
                      {slipRun?.status}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
                    <div>
                      <span className="text-muted-foreground block">Employee</span>
                      <strong>{item.employee_name}</strong>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Role</span>
                      <strong className="capitalize">{item.employee_role}</strong>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Basic + Allowances</span>
                      <strong className="tabular-nums">
                        {formatAmount(roundMoney(sanitizeMoney(item.basic_salary) + sanitizeMoney(item.allowances)), currency)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-muted-foreground block">Deductions + Adv.</span>
                      <strong className="tabular-nums">
                        {formatAmount(roundMoney(sanitizeMoney(item.deductions) + sanitizeMoney(item.advance_recovery)), currency)}
                      </strong>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs">
                    <span className="text-muted-foreground">Run Date: {slipRun?.run_date}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                        Net Salary: {formatAmount(item.net_salary, currency)}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleOpenPostedPaySlip(item)}
                        className="min-h-[44px] md:min-h-[32px] px-2.5 text-xs print:hidden"
                      >
                        <FileText className="h-3.5 w-3.5 mr-1" />
                        Pay Slip
                      </Button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
          <DialogFooter className="print:hidden gap-2">
            <Button variant="outline" className="min-h-[44px] md:min-h-[36px]" onClick={() => setSlipRun(null)}>
              Close
            </Button>
            <Button
              onClick={() => window.print()}
              className="min-h-[44px] md:min-h-[36px] bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Printer className="h-4 w-4 mr-1.5" />
              Print Slips
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================================================================== */}
      {/* DUPLICATE PAYROLL MONTH CONFIRMATION DIALOG                           */}
      {/* ===================================================================== */}
      <Dialog open={duplicatePayrollOpen} onOpenChange={(open) => !isSubmitting && setDuplicatePayrollOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Duplicate Payroll Month Detected
            </DialogTitle>
            <DialogDescription>
              Payroll run <span className="font-mono font-semibold">{existingRunForMonth?.run_no}</span> (
              {existingRunForMonth?.status}, {existingRunForMonth ? formatAmount(existingRunForMonth.total_net, currency) : ''}, dated{' '}
              {existingRunForMonth?.run_date}) has already been posted for <strong>{payrollMonth}</strong>. Posting again will create a separate supplementary payroll run.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" className="min-h-[44px] md:min-h-[36px]" onClick={() => setDuplicatePayrollOpen(false)} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              onClick={() => void executeRunPayroll(true)}
              disabled={isSubmitting}
              className="min-h-[44px] md:min-h-[36px] bg-amber-600 hover:bg-amber-700 text-white"
            >
              {isSubmitting ? 'Posting...' : 'Confirm Supplementary Run'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================================================================== */}
      {/* PERIOD CLOSE / REOPEN CONFIRMATION DIALOG                             */}
      {/* ===================================================================== */}
      <Dialog
        open={Boolean(periodConfirmTarget)}
        onOpenChange={(open) => !open && !isSubmitting && setPeriodConfirmTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {periodConfirmTarget?.currentStatus === 'open' ? (
                <>
                  <Lock className="h-5 w-5 text-rose-500" />
                  Close &amp; Lock Period: {periodConfirmTarget.name}
                </>
              ) : (
                <>
                  <Unlock className="h-5 w-5 text-amber-500" />
                  Reopen Period: {periodConfirmTarget?.name}
                </>
              )}
            </DialogTitle>
            <DialogDescription>
              {periodConfirmTarget?.currentStatus === 'open' ? (
                <>
                  Locking <strong>{periodConfirmTarget.name}</strong> ({periodConfirmTarget.startDate} to {periodConfirmTarget.endDate}) prevents any new journal entries, payroll runs, depreciation, or edits dated inside this month until an Admin reopens it.
                </>
              ) : (
                <>
                  Reopening <strong>{periodConfirmTarget?.name}</strong> ({periodConfirmTarget?.startDate} to {periodConfirmTarget?.endDate}) allows posting and modifying historical entries in this previously closed month. Ensure audit review is complete.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setPeriodConfirmTarget(null)}
              className="min-h-[44px] md:min-h-[36px]"
            >
              Cancel
            </Button>
            <Button
              disabled={isSubmitting}
              onClick={() => void handleConfirmTogglePeriod()}
              className={cn(
                'min-h-[44px] md:min-h-[36px] text-white',
                periodConfirmTarget?.currentStatus === 'open'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-amber-600 hover:bg-amber-700'
              )}
            >
              {isSubmitting
                ? 'Updating...'
                : periodConfirmTarget?.currentStatus === 'open'
                  ? 'Confirm Close & Lock'
                  : 'Confirm Reopen'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* BLS Teacher Leave-Deduction Pay Slip Modal */}
      <TeacherPaySlipModal
        isOpen={Boolean(activePaySlip)}
        onClose={() => setActivePaySlip(null)}
        slip={activePaySlip}
        schoolName={activeTenant?.schoolName || undefined}
        printedByName={user?.name}
        printedByRole={user?.role}
      />
    </div>
  );
}
