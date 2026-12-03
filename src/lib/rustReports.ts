import { reactiveStore } from './reactiveStore';
import { roundMoney, sanitizeMoney } from './financeEngine';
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
  const users = reactiveStore.getCollection<User>('users');
  const classes = reactiveStore.getCollection<Class>('classes');
  const homeworks = reactiveStore.getCollection<Homework>('homework');

  const students = users.filter((u) => u.role === 'student');
  const activeStudents = students.filter((u) => u.status === 'active');
  const teachers = users.filter((u) => u.role === 'teacher' && u.status !== 'inactive');

  const class_breakdown: ClassBreakdown[] = classes.map((cls) => ({
    class_id: cls.id,
    class_name: cls.name,
    section: cls.section || 'A',
    student_count: activeStudents.filter((s) => s.classId === cls.id).length,
    active_homework_count: homeworks.filter(
      (h) => h.classId === cls.id && h.status === 'active'
    ).length,
  }));

  const schoolName =
    (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
    'BLS Esakhel Institutional Ledger';

  return {
    institution_name: schoolName,
    generated_at: new Date().toISOString(),
    total_students: students.length,
    active_students: activeStudents.length,
    total_teachers: teachers.length,
    total_classes: classes.length,
    average_class_size:
      classes.length > 0 ? Number((activeStudents.length / classes.length).toFixed(1)) : 0,
    class_breakdown,
  };
}

function computeFinancialAuditFromStore(): FinancialAuditReport {
  const fees = reactiveStore.getCollection<FeeRecord>('feeRecords').filter((f) => !f.isDeleted);
  const total_invoiced = roundMoney(fees.reduce((s, f) => s + sanitizeMoney(f.totalFee), 0));
  const total_collected = roundMoney(fees.reduce((s, f) => s + sanitizeMoney(f.paid), 0));
  const total_pending = roundMoney(fees.reduce((s, f) => s + sanitizeMoney(f.balance), 0));
  const total_overpaid = roundMoney(
    fees.reduce((s, f) => s + Math.max(0, sanitizeMoney(f.paid) - sanitizeMoney(f.totalFee)), 0)
  );
  const rawRate = total_invoiced > 0 ? (total_collected / total_invoiced) * 100 : 0;
  const collection_rate_pct = Math.min(
    100,
    Number.isFinite(rawRate) ? Number(rawRate.toFixed(1)) : 0
  );

  const paidRows = fees.filter((f) => f.status === 'paid');
  const partialRows = fees.filter((f) => f.status === 'partial');
  const pendingRows = fees.filter((f) => f.status === 'pending' || f.status === 'overdue');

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
    records_count: fees.length,
    fee_status_breakdown: [
      {
        status: 'Fully Paid',
        count: paidRows.length,
        total_amount: roundMoney(paidRows.reduce((s, f) => s + sanitizeMoney(f.paid), 0)),
      },
      {
        status: 'Partial Payment (Balance Due)',
        count: partialRows.length,
        total_amount: roundMoney(partialRows.reduce((s, f) => s + sanitizeMoney(f.balance), 0)),
      },
      {
        status: 'Pending / Overdue',
        count: pendingRows.length,
        total_amount: roundMoney(pendingRows.reduce((s, f) => s + sanitizeMoney(f.balance), 0)),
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
