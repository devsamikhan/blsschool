import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as apiModule from '@/lib/api';
import {
  AccountantFees,
  groupFeeRecordsByStudent,
  normalizeCollectFeeType,
  pickPrimaryFeeRecord,
} from '@/pages/accountant/AccountantFees';
import { DEFAULT_TENANT_ID, setActiveTenantId } from '@/lib/saas/tenantManager';
import type { Class, FeeRecord, User } from '@/types';

const mockAccountant: User = {
  id: 'usr-acc-1',
  name: 'Tariq Mahmood',
  schoolId: 'ACC001',
  role: 'accountant',
  password: '',
  email: 'acc@bls.edu.pk',
  phone: '+923001112233',
  address: 'Esakhel',
  classId: '',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const mockClass: Class = {
  id: 'cls-pg-a',
  name: 'PG',
  section: 'A',
  teacherId: '',
  subjects: [],
  defaultMonthlyFee: 2500,
  defaultAnnualCharges: 3000,
  defaultOtherCharges: 500,
  dueDayOfMonth: 8,
  defaultLateFine: 300,
  tenantId: DEFAULT_TENANT_ID,
};

const mockStudentAli: User = {
  id: 'stu-ali-shah',
  name: 'Ali Hassan Shah',
  schoolId: 'BLS-101',
  regNo: 'REG-2026-101',
  fatherName: 'Hassan Shah',
  role: 'student',
  password: '',
  email: '',
  phone: '+923009998877',
  address: 'Esakhel',
  classId: 'cls-pg-a',
  subjects: [],
  profilePic: '',
  status: 'active',
  studentLifecycleStatus: 'Active',
  monthlyFee: 2500,
  annualCharges: 3000,
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const mockStudentSara: User = {
  id: 'stu-sara-khan',
  name: 'Sara Khan',
  schoolId: 'BLS-102',
  regNo: 'REG-2026-102',
  fatherName: 'Imran Khan',
  role: 'student',
  password: '',
  email: '',
  phone: '+923001234567',
  address: 'Esakhel',
  classId: 'cls-pg-a',
  subjects: [],
  profilePic: '',
  status: 'active',
  studentLifecycleStatus: 'Active',
  monthlyFee: 2500,
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-12-01T00:00:00.000Z',
};

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => ({
    user: mockAccountant,
    activeTenant: {
      id: DEFAULT_TENANT_ID,
      schoolName: 'BLS Esakhel Campus',
      metadata: {
        financeLaunch: {
          launchStartDate: '2026-01-01',
          startMonth: 1,
          startYear: 2026,
          annualCharges: { enabled: true, collectionMonth: null, collectionYear: 2026 },
          otherCharges: { enabled: true, collectionMonth: null, collectionYear: 2026 },
        },
      },
    },
    isAuthenticated: true,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

function makeFee(overrides: Partial<FeeRecord> & Pick<FeeRecord, 'id' | 'studentId' | 'studentName'>): FeeRecord {
  return {
    classId: 'cls-pg-a',
    className: 'PG A',
    feeType: 'monthly',
    baseFee: 2500,
    totalFee: 2500,
    paid: 0,
    balance: 2500,
    dueDate: '2026-12-28',
    status: 'pending',
    month: 'December',
    year: '2026',
    payments: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    tenantId: DEFAULT_TENANT_ID,
    ...overrides,
  };
}

describe('AccountantFees single-row-per-student aggregation', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(DEFAULT_TENANT_ID);
    vi.restoreAllMocks();
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  afterEach(() => {
    cleanup();
  });

  it('normalizes fee types into canonical payment dropdown heads', () => {
    expect(normalizeCollectFeeType('monthly')).toBe('monthly');
    expect(normalizeCollectFeeType('annual')).toBe('annual');
    expect(normalizeCollectFeeType('admission')).toBe('admission');
    expect(normalizeCollectFeeType('other')).toBe('other');
    expect(normalizeCollectFeeType('exam')).toBe('other');
    expect(normalizeCollectFeeType('transport')).toBe('other');
  });

  it('deterministically selects the primary record (unpaid tuition > overdue > unpaid other > paid tuition > latest)', () => {
    const today = '2026-12-23';
    const adm = makeFee({
      id: 'f-adm',
      studentId: 's1',
      studentName: 'Ali',
      feeType: 'admission',
      totalFee: 4000,
      balance: 4000,
      dueDate: '2026-12-28',
    });
    const annOverdue = makeFee({
      id: 'f-ann',
      studentId: 's1',
      studentName: 'Ali',
      feeType: 'annual',
      totalFee: 3000,
      balance: 3000,
      dueDate: '2026-12-10',
    });
    const monUnpaid = makeFee({
      id: 'f-mon',
      studentId: 's1',
      studentName: 'Ali',
      feeType: 'monthly',
      totalFee: 2500,
      balance: 2500,
      dueDate: '2026-12-28',
    });
    const monPaid = makeFee({
      id: 'f-mon-paid',
      studentId: 's1',
      studentName: 'Ali',
      feeType: 'monthly',
      totalFee: 2500,
      paid: 2500,
      balance: 0,
      status: 'paid',
      dueDate: '2026-12-28',
    });

    // When unpaid monthly exists alongside unpaid admission & overdue annual -> monthly wins
    expect(pickPrimaryFeeRecord([adm, annOverdue, monUnpaid], today).id).toBe('f-mon');
    // When monthly is paid and overdue annual exists -> overdue annual wins
    expect(pickPrimaryFeeRecord([adm, annOverdue, monPaid], today).id).toBe('f-ann');
    // When all are paid -> paid monthly wins over paid admission/annual
    const admPaid = { ...adm, paid: 4000, balance: 0, status: 'paid' as const };
    const annPaid = { ...annOverdue, paid: 3000, balance: 0, status: 'paid' as const };
    expect(pickPrimaryFeeRecord([admPaid, annPaid, monPaid], today).id).toBe('f-mon-paid');
  });

  it('groups admission + monthly + annual into ONE row per student with exact math, excludes advance rows, and handles orphan students', () => {
    const today = '2026-12-23';
    const studentById = new Map<string, User>([
      [mockStudentAli.id, mockStudentAli],
      [mockStudentSara.id, mockStudentSara],
    ]);

    const fees: FeeRecord[] = [
      // Ali Hassan Shah: 3 heads (admission paid, monthly overdue, annual pending) + synthetic advance credit
      makeFee({
        id: 'ali-adm',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'admission',
        baseFee: 4000,
        totalFee: 4000,
        paid: 4000,
        balance: 0,
        status: 'paid',
        voucherNo: 'BLS-REC-1',
        dueDate: '2026-12-01',
      }),
      makeFee({
        id: 'ali-mon',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'monthly',
        baseFee: 2500,
        totalFee: 2500,
        paid: 0,
        balance: 2500,
        status: 'pending',
        dueDate: '2026-12-10', // overdue relative to 2026-12-23
      }),
      makeFee({
        id: 'ali-ann',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'annual',
        baseFee: 3000,
        totalFee: 3000,
        paid: 0,
        balance: 3000,
        status: 'pending',
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'ali-adv',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'monthly',
        month: 'Advance Credit',
        baseFee: 1000,
        totalFee: 1000,
        paid: 1000,
        balance: 0,
        status: 'paid',
        voucherNo: 'BLS-ADV-0001',
        description: 'Advance Wallet Credit from overpayment',
      }),
      // Sara Khan: partially settled single row
      makeFee({
        id: 'sara-adm',
        studentId: mockStudentSara.id,
        studentName: mockStudentSara.name,
        feeType: 'admission',
        totalFee: 4000,
        paid: 4000,
        balance: 0,
        status: 'paid',
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'sara-mon',
        studentId: mockStudentSara.id,
        studentName: mockStudentSara.name,
        feeType: 'monthly',
        totalFee: 2500,
        paid: 0,
        balance: 2500,
        status: 'pending',
        dueDate: '2026-12-28',
      }),
      // Orphan student (no matching user record in public.users)
      makeFee({
        id: 'orp-adm',
        studentId: 'users-orphan-1',
        studentName: 'Arfa Eman',
        feeType: 'admission',
        totalFee: 2000,
        paid: 0,
        balance: 2000,
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'orp-mon',
        studentId: 'users-orphan-1',
        studentName: 'Arfa Eman',
        feeType: 'monthly',
        totalFee: 1500,
        paid: 0,
        balance: 1500,
        dueDate: '2026-12-28',
      }),
    ];

    const grouped = groupFeeRecordsByStudent({ allFees: fees, studentById, todayYmd: today });
    expect(grouped).toHaveLength(3);

    const aliRow = grouped.find((r) => r.studentId === mockStudentAli.id)!;
    expect(aliRow.recordCount).toBe(3);
    expect(aliRow.totalFee).toBe(9500);
    expect(aliRow.paid).toBe(4000);
    expect(aliRow.balance).toBe(5500);
    expect(aliRow.status).toBe('overdue');
    expect(aliRow.isOverdue).toBe(true);
    expect(aliRow.primaryRecord.id).toBe('ali-mon');
    expect(aliRow.advanceBalance).toBe(1000);
    expect(aliRow.isUnlinkedStudent).toBe(false);
    expect(aliRow.headSummaries.map((h) => h.key)).toEqual(['monthly', 'admission', 'annual']);
    expect(aliRow.allFeeTypes).toContain('admission');
    expect(aliRow.allFeeTypes).toContain('annual');
    expect(aliRow.allFeeTypes).toContain('monthly');

    const saraRow = grouped.find((r) => r.studentId === mockStudentSara.id)!;
    expect(saraRow.totalFee).toBe(6500);
    expect(saraRow.paid).toBe(4000);
    expect(saraRow.balance).toBe(2500);
    expect(saraRow.status).toBe('partial');

    const orphanRow = grouped.find((r) => r.studentId === 'users-orphan-1')!;
    expect(orphanRow.studentName).toBe('Arfa Eman');
    expect(orphanRow.isUnlinkedStudent).toBe(true);
    expect(orphanRow.recordCount).toBe(2);
    expect(orphanRow.totalFee).toBe(3500);
    expect(orphanRow.balance).toBe(3500);
    expect(orphanRow.status).toBe('pending');

    // Mathematical invariant: grouped sums === sum of underlying non-advance billable records
    const billable = fees.filter((f) => f.id !== 'ali-adv');
    expect(grouped.reduce((s, r) => s + r.totalFee, 0)).toBe(billable.reduce((s, f) => s + f.totalFee, 0));
    expect(grouped.reduce((s, r) => s + r.balance, 0)).toBe(billable.reduce((s, f) => s + f.balance, 0));
  });

  it('renders strictly 1 table row for Ali Hassan Shah with head pills and live Payment Type dropdown switching', async () => {
    const aliFees: FeeRecord[] = [
      makeFee({
        id: 'ali-adm',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'admission',
        baseFee: 4000,
        totalFee: 4000,
        paid: 0,
        balance: 4000,
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'ali-mon',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'monthly',
        baseFee: 2500,
        totalFee: 2500,
        paid: 0,
        balance: 2500,
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'ali-ann',
        studentId: mockStudentAli.id,
        studentName: mockStudentAli.name,
        feeType: 'annual',
        baseFee: 3000,
        totalFee: 3000,
        paid: 0,
        balance: 3000,
        dueDate: '2026-12-28',
      }),
      makeFee({
        id: 'orp-1',
        studentId: 'users-orphan-9',
        studentName: 'Arfa Eman',
        feeType: 'admission',
        baseFee: 2000,
        totalFee: 2000,
        paid: 0,
        balance: 2000,
        dueDate: '2026-12-28',
      }),
    ];

    vi.spyOn(apiModule, 'getAllFeeRecordsWithDeleted').mockResolvedValue(aliFees);
    vi.spyOn(apiModule, 'getAllUsers').mockResolvedValue([mockAccountant, mockStudentAli]);
    vi.spyOn(apiModule, 'getAllClasses').mockResolvedValue([mockClass]);

    render(
      <MemoryRouter>
        <AccountantFees />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Student Fee Collection & Ledger')).toBeInTheDocument();
    });

    // Desktop table should contain exactly 2 rows (1 for Ali Hassan Shah, 1 for orphan Arfa Eman)
    const table = screen.getByRole('table');
    const tbodyRows = within(table).getAllByRole('row').slice(1);
    expect(tbodyRows).toHaveLength(2);
    expect(within(table).getAllByText('Ali Hassan Shah')).toHaveLength(1);
    expect(within(table).getByText('Total: Rs 9,500')).toBeInTheDocument();
    expect(within(table).getByText('Unlinked')).toBeInTheDocument();

    // Compact head pills appear inside the single row
    expect(within(table).getByRole('button', { name: 'Tuition' })).toBeInTheDocument();
    expect(within(table).getAllByRole('button', { name: 'Admission' }).length).toBeGreaterThanOrEqual(1);
    expect(within(table).getByRole('button', { name: 'Annual' })).toBeInTheDocument();

    // Open Collect modal on Ali's row -> Tuition is pre-selected, dropdown shows live due amounts for all heads
    const aliRowEl = tbodyRows.find((r) => r.textContent?.includes('Ali Hassan Shah'))!;
    fireEvent.click(within(aliRowEl).getByRole('button', { name: 'Collect' }));

    const paymentTypeSelect = (await screen.findByLabelText(/Payment Type/i)) as HTMLSelectElement;
    expect(paymentTypeSelect.value).toBe('monthly');
    expect(paymentTypeSelect.textContent).toContain('Tuition Fee (Monthly) — Due Rs 2,500');
    expect(paymentTypeSelect.textContent).toContain('Annual Fee (Once / Year) — Due Rs 3,000');
    expect(paymentTypeSelect.textContent).toContain('Admission Fee (One-Time) — Due Rs 4,000');
    expect(paymentTypeSelect.textContent).toContain('Other Charges — Not Billed');

    // Switching to Annual switches to the existing unpaid annual challan without creating duplicates
    fireEvent.change(paymentTypeSelect, { target: { value: 'annual' } });
    await waitFor(() => {
      expect(screen.getByText(/Switched to existing unpaid Annual Fee challan/i)).toBeInTheDocument();
      expect(screen.getByText(/Existing Challan/i)).toBeInTheDocument();
    });

    // Close modal and click the Admission head pill directly on Ali's row
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByLabelText(/Payment Type/i)).not.toBeInTheDocument();
    });
    fireEvent.click(within(aliRowEl).getByRole('button', { name: 'Admission' }));
    const admSelect = (await screen.findByLabelText(/Payment Type/i)) as HTMLSelectElement;
    expect(admSelect.value).toBe('admission');
    expect(screen.getByText(/Admission Fee:/i)).toBeInTheDocument();
  }, 15000);
});
