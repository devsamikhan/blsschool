import { reactiveStore } from './reactiveStore';
import { isAdvanceFeeRecord, roundMoney, sanitizeMoney } from './financeEngine';
import { resolveActiveTenantIdFromStorage } from './supabase/supabaseSync';
import { assertTenantIsolation } from './saas/tenantManager';
import { Class, FeeRecord, Homework, User } from '@/types';

export interface ClassBreakdown {
  class_id: string;
  class_name: string;
  section: string;
  student_count: number;
  active_homework_count: number;
}

export interface AcademicSummaryReport {
  institution_name: string;
  generated_at: string;
  total_students: number;
  active_students: number;
  total_teachers: number;
  total_classes: number;
  average_class_size: number;
  class_breakdown: ClassBreakdown[];
}

export interface FeeStatusBreakdown {
  status: string;
  count: number;
  total_amount: number;
}

export interface FinancialAuditReport {
  institution_name: string;
  generated_at: string;
  total_invoiced: number;
  total_collected: number;
  total_pending: number;
  total_overpaid?: number;
  collection_rate_pct: number;
  records_count: number;
  fee_status_breakdown: FeeStatusBreakdown[];
}

export interface StudentComprehensiveReport {
  student_id: string;
  student_name: string;
  school_id: string;
  class_name: string;
  generated_at: string;
  total_homeworks: number;
  submitted_homeworks: number;
  homework_completion_rate: number;
  total_fee_due: number;
  total_fee_paid: number;
  fee_status: string;
}

function computeAcademicSummaryFromStore(): AcademicSummaryReport {
  const activeTenantId = resolveActiveTenantIdFromStorage();
  const users = reactiveStore
    .getCollection<User>('users', activeTenantId)
    .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
  const classes = reactiveStore
    .getCollection<Class>('classes', activeTenantId)
    .filter((c) => assertTenantIsolation(c.tenantId, activeTenantId));
  const homeworks = reactiveStore
    .getCollection<Homework>('homework', activeTenantId)
    .filter((h) => assertTenantIsolation(h.tenantId, activeTenantId));

  let totalStudents = 0;
  let activeStudents = 0;
  let totalTeachers = 0;
  const activeStudentsByClass = new Map<string, number>();

  for (const u of users) {
    if (u.role === 'student') {
      if (!u.isArchived) {
        totalStudents += 1;
      }
      const isActiveStudent =
        !u.isArchived &&
        u.status !== 'inactive' &&
        (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active');
      if (isActiveStudent) {
        activeStudents += 1;
        if (u.classId) {
          activeStudentsByClass.set(u.classId, (activeStudentsByClass.get(u.classId) ?? 0) + 1);
        }
      }
    } else if (u.role === 'teacher' && !u.isArchived && u.status !== 'inactive') {
      totalTeachers += 1;
    }
  }

  const activeHomeworksByClass = new Map<string, number>();
  for (const h of homeworks) {
    if (h.status === 'active' && h.classId) {
      activeHomeworksByClass.set(h.classId, (activeHomeworksByClass.get(h.classId) ?? 0) + 1);
    }
  }

  const class_breakdown: ClassBreakdown[] = classes.map((cls) => ({
    class_id: cls.id,
    class_name: cls.name,
    section: cls.section || 'A',
    student_count: activeStudentsByClass.get(cls.id) ?? 0,
    active_homework_count: activeHomeworksByClass.get(cls.id) ?? 0,
  }));

  const schoolName =
    (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
    'BLS Esakhel Institutional Ledger';

  return {
    institution_name: schoolName,
    generated_at: new Date().toISOString(),
    total_students: totalStudents,
    active_students: activeStudents,
    total_teachers: totalTeachers,
    total_classes: classes.length,
    average_class_size:
      classes.length > 0 ? Number((activeStudents / classes.length).toFixed(1)) : 0,
    class_breakdown,
  };
}

function computeFinancialAuditFromStore(): FinancialAuditReport {
  const activeTenantId = resolveActiveTenantIdFromStorage();
  const allFees = reactiveStore
    .getCollection<FeeRecord>('feeRecords', activeTenantId)
    .filter((f) => assertTenantIsolation(f.tenantId, activeTenantId));

  let totalInvoicedRaw = 0;
  let totalCollectedRaw = 0;
  let totalPendingRaw = 0;
  let totalOverpaidRaw = 0;
  let recordsCount = 0;
  let paidCount = 0;
  let paidTotal = 0;
  let partialCount = 0;
  let partialBalance = 0;
  let pendingCount = 0;
  let pendingBalance = 0;

  for (const f of allFees) {
    if (f.isDeleted || isAdvanceFeeRecord(f)) continue;
    recordsCount += 1;
    const totalFee = sanitizeMoney(f.totalFee);
    const paid = sanitizeMoney(f.paid);
    const balance = sanitizeMoney(f.balance);

    totalInvoicedRaw += totalFee;
    totalCollectedRaw += paid;
    totalPendingRaw += balance;
    if (paid > totalFee) {
      totalOverpaidRaw += paid - totalFee;
    }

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

  const total_invoiced = roundMoney(totalInvoicedRaw);
  const total_collected = roundMoney(totalCollectedRaw);
  const total_pending = roundMoney(totalPendingRaw);
  const total_overpaid = roundMoney(totalOverpaidRaw);
  const rawRate = total_invoiced > 0 ? (total_collected / total_invoiced) * 100 : 0;
  const collection_rate_pct = Math.min(
    100,
    Number.isFinite(rawRate) ? Number(rawRate.toFixed(1)) : 0
  );

  const schoolName =
    (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
    'BLS Esakhel Institutional Finance Ledger';

  return {
    institution_name: schoolName,
    generated_at: new Date().toISOString(),
    total_invoiced,
    total_collected,
    total_pending,
    total_overpaid,
    collection_rate_pct,
    records_count: recordsCount,
    fee_status_breakdown: [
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
    ],
  };
}

export const fetchAcademicReportFromRust = async (): Promise<AcademicSummaryReport> => {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke('get_academic_report');
    } catch {
      // Fallback to live store computation if native command fails
    }
  }
  return computeAcademicSummaryFromStore();
};

export const fetchFinancialReportFromRust = async (): Promise<FinancialAuditReport> => {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      return await invoke('get_financial_report');
    } catch {
      // Fallback to live store computation if native command fails
    }
  }
  return computeFinancialAuditFromStore();
};

export function escapeCsvCell(val: string | number): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]|^\s+[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export const exportToCSV = (filename: string, headers: string[], rows: (string | number)[][]) => {
  const csvContent = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
