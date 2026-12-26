import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as apiModule from '@/lib/api';
import { isAdvanceFeeRecord, getNonAdvancePaidAmount } from '@/lib/financeEngine';
import { buildDefaultCoa, computeFinancialStatementsFromLedger } from '@/lib/accounting/ledgerEngine';
import type { ErpAccountingBundle } from '@/lib/accounting/erpService';
import { MemoryRouter } from 'react-router-dom';
import { AccountantErpHub } from '@/pages/accountant/AccountantErpHub';
import { reactiveStore } from '@/lib/reactiveStore';
import { reconcileFeeTotals } from '@/lib/financeEngine';
import { fetchAccountingBundle, filterBundleByLaunch } from '@/lib/accounting/erpService';
import type { FinancialStatementsResponse, JournalEntry, JournalLine } from '@/lib/accounting/erpTypes';
import type { UseAccountingErpResult } from '@/components/accounting/useAccountingErp';
import { CashBankVendorsPanel } from '@/components/accounting/CashBankVendorsPanel';
import { GeneralLedgerPanel } from '@/components/accounting/GeneralLedgerPanel';
import { FinancialStatementsPanel } from '@/components/accounting/FinancialStatementsPanel';
import { PayrollAssetsPeriodsPanel } from '@/components/accounting/PayrollAssetsPeriodsPanel';
import { StudentFees } from '@/pages/student/StudentFees';
import { DEFAULT_TENANT_ID, setActiveTenantId } from '@/lib/saas/tenantManager';
import type { FeeRecord, User } from '@/types';

const mockUser: User = {
  id: 'usr-admin-1',
  name: 'Campus Admin',
  schoolId: 'ADM001',
  role: 'admin',
  password: '',
  email: 'admin@bls.edu.pk',
  phone: '+923001234567',
  address: 'Esakhel',
  classId: '',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const mockStudentUser: User = {
  id: 'stu-test-1',
  name: 'Ayesha Khan',
  schoolId: 'STU100',
  role: 'student',
  password: '',
  email: '',
  phone: '+923009998877',
  address: 'Esakhel',
  classId: 'cls-5',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-01-01T00:00:00.000Z',
};

let activeMockUser: User = mockUser;

const mockActiveTenant = {
  id: DEFAULT_TENANT_ID,
  schoolName: 'BLS Esakhel Campus',
};

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => ({
    user: activeMockUser,
    activeTenantId: DEFAULT_TENANT_ID,
    activeTenant: mockActiveTenant,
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

function buildMockBundle(overrides: Partial<ErpAccountingBundle> = {}): ErpAccountingBundle {
  const accounts = buildDefaultCoa(DEFAULT_TENANT_ID);
  return {
    settings: {
      tenant_id: DEFAULT_TENANT_ID,
      base_currency: 'PKR',
      accounting_basis: 'accrual',
      expense_approval_threshold: 25000,
      auto_post_fee_journals: true,
      auto_post_expense_journals: true,
      updated_at: '2026-12-01T00:00:00.000Z',
    },
    fiscalYears: [],
    periods: [],
    accounts,
    journalEntries: [],
    journalLines: [],
    feeStructures: [],
    feeInvoices: [],
    feeInvoiceItems: [],
    payments: [],
    paymentAllocations: [],
    refunds: [],
    vendors: [],
    vendorBills: [],
    vendorPayments: [],
    incomeEntries: [],
    expenseEntries: [],
    bankAccounts: [],
    bankTransactions: [],
    bankReconciliations: [],
    payrollRuns: [],
    payrollItems: [],
    assets: [],
    depreciationEntries: [],
    budgets: [],
    budgetLines: [],
    auditLogs: [],
    ...overrides,
  };
}

function buildMockErp(
  bundle: ErpAccountingBundle,
  statementsOverride?: FinancialStatementsResponse
): UseAccountingErpResult {
  const fromDate = '2026-01-01';
  const toDate = '2026-12-31';
  const statements =
    statementsOverride ??
    computeFinancialStatementsFromLedger(
      bundle.accounts,
      bundle.journalEntries,
      bundle.journalLines,
      fromDate,
      toDate
    );
  return {
    tenantId: DEFAULT_TENANT_ID,
    user: activeMockUser,
    bundle,
    statements,
    isLoading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    fromDate,
    toDate,
    setDateRange: vi.fn(),
  };
}

describe('Accountant Unified Flow & ERP Sub-Panels UX Regression Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(DEFAULT_TENANT_ID);
    activeMockUser = mockUser;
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

  describe('1. Canonical GL reconciliation idempotency keys', () => {
    it('recognizes canonical key prefixes (op-fee-, op-fam-, op-fam-adv-, op-fee-restore-)', () => {
      const canonicalPatterns = {
        singleFee: /^op-fee-[^-]+-.+$/,
        familyBundle: /^op-fam-[^-]+-.+$/,
        familyAdvanceDeposit: /^op-fam-adv-[^-]+-.+$/,
        feeRestore: /^op-fee-restore-[^-]+-.+$/,
      };

      expect('op-fee-REC101-fee1').toMatch(canonicalPatterns.singleFee);
      expect('op-fam-FAM2026001-fee2').toMatch(canonicalPatterns.familyBundle);
      expect('op-fam-adv-ADV2026001-fee3').toMatch(canonicalPatterns.familyAdvanceDeposit);
      expect('op-fee-restore-REC101-fee1').toMatch(canonicalPatterns.feeRestore);
    });

    it('deduplicates fee collection posting across op-fee-, op-fam-, and op-fam-adv- keys', async () => {
      const regularFee: FeeRecord = {
        id: 'fee-reg-1',
        studentId: 'stu-1',
        studentName: 'Ali',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 3000,
        paid: 3000,
        balance: 0,
        dueDate: '2026-12-10',
        status: 'paid',
        month: 'December',
        year: '2026',
        voucherNo: 'REC-UX-1',
        createdAt: '2026-12-01T00:00:00.000Z',
      };

      const familyAdvFee: FeeRecord = {
        id: 'fee-adv-1',
        studentId: 'stu-2',
        studentName: 'Sara',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 5000,
        paid: 5000,
        balance: 0,
        dueDate: '2026-12-10',
        status: 'paid',
        month: 'Advance Credit',
        year: '2026',
        voucherNo: 'BLS-ADV-2026-0009',
        description: 'Advance wallet credit deposit',
        createdAt: '2026-12-01T00:00:00.000Z',
      };

      const firstSingle = await apiModule.recordFeeCollectionToErp({
        tenantId: DEFAULT_TENANT_ID,
        fee: regularFee,
        amount: 3000,
        method: 'cash',
        receiptNo: 'REC-UX-1',
        paymentDate: '2026-12-05',
        idempotencyKey: 'op-fee-REC-UX-1-fee-reg-1',
      });
      const dupFamily = await apiModule.recordFeeCollectionToErp({
        tenantId: DEFAULT_TENANT_ID,
        fee: regularFee,
        amount: 3000,
        method: 'cash',
        receiptNo: 'REC-UX-1',
        paymentDate: '2026-12-05',
        idempotencyKey: 'op-fam-REC-UX-1-fee-reg-1',
      });

      const firstAdv = await apiModule.recordFeeCollectionToErp({
        tenantId: DEFAULT_TENANT_ID,
        fee: familyAdvFee,
        amount: 5000,
        method: 'bank',
        receiptNo: 'BLS-ADV-2026-0009',
        paymentDate: '2026-12-05',
        idempotencyKey: 'op-fam-adv-BLS-ADV-2026-0009-fee-adv-1',
      });
      const dupAdv = await apiModule.recordFeeCollectionToErp({
        tenantId: DEFAULT_TENANT_ID,
        fee: familyAdvFee,
        amount: 5000,
        method: 'bank',
        receiptNo: 'BLS-ADV-2026-0009',
        paymentDate: '2026-12-05',
        idempotencyKey: 'op-fam-adv-BLS-ADV-2026-0009-fee-adv-1',
      });

      expect(firstSingle).toBe(true);
      expect(dupFamily).toBe(false);
      expect(firstAdv).toBe(true);
      expect(dupAdv).toBe(false);

      const bundle = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      expect(bundle.journalEntries.filter((e) => e.idempotency_key?.startsWith('op-fee-'))).toHaveLength(1);
      expect(bundle.journalEntries.filter((e) => e.idempotency_key?.startsWith('op-fam-adv-'))).toHaveLength(1);
    });
  });

  describe('2. CashBankVendorsPanel responsive cards, phone formatting & dark mode', () => {
    it('formats Pakistani vendor phone numbers with formatPkPhone and renders mobile cards', () => {
      const bundle = buildMockBundle({
        vendors: [
          {
            id: 'ven-1',
            tenant_id: DEFAULT_TENANT_ID,
            vendor_code: 'VND-001',
            name: 'Al-Noor Stationery',
            category: 'Supplies',
            phone: '0300-1234567',
            email: 'alnoor@example.com',
            address: 'Main Bazar',
            ntn_cnic: '',
            opening_balance: 0,
            is_active: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        vendorPayments: [
          {
            id: 'vp-1',
            tenant_id: DEFAULT_TENANT_ID,
            payment_no: 'VP-0001',
            vendor_id: 'ven-1',
            bill_id: null,
            payment_date: '2026-12-10',
            amount: 12500,
            payment_method: 'bank',
            bank_account_id: null,
            reference: 'CHQ-101',
            journal_entry_id: null,
            created_by: 'ADM001',
            created_at: '2026-12-10T00:00:00.000Z',
          },
        ],
      });

      const { container } = render(
        <CashBankVendorsPanel
          bundle={bundle}
          tenantId={DEFAULT_TENANT_ID}
          currentUserId="ADM001"
          currentUserRole="admin"
          activeSubTab="vendors"
        />
      );

      // Both mobile card and desktop table render formatted E.164 phone
      const formattedPhones = screen.getAllByText('+923001234567');
      expect(formattedPhones.length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText('0300-1234567')).not.toBeInTheDocument();

      // Mobile card + desktop wrapper classes exist
      expect(container.querySelectorAll('.md\\:hidden').length).toBeGreaterThanOrEqual(3);
      expect(container.querySelectorAll('.hidden.md\\:block').length).toBeGreaterThanOrEqual(3);
      expect(screen.getAllByText(/VP-0001/).length).toBeGreaterThanOrEqual(2);
    });

    it('wraps Unreconciled Bank Transactions modal table in overflow-x-auto and includes mobile cards', () => {
      const bundle = buildMockBundle({
        bankAccounts: [
          {
            id: 'bk-1',
            tenant_id: DEFAULT_TENANT_ID,
            account_name: 'Main School Account',
            bank_name: 'Meezan Bank',
            account_number: '0123456789',
            iban: 'PK00MEZN0000000123456789',
            coa_account_id: null,
            opening_balance: 100000,
            is_default: true,
            is_active: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        bankTransactions: [
          {
            id: 'tx-1',
            tenant_id: DEFAULT_TENANT_ID,
            bank_account_id: 'bk-1',
            tx_date: '2026-12-08',
            tx_type: 'deposit',
            amount: 45000,
            reference: 'DEP-1',
            description: 'December Fee Deposit',
            journal_entry_id: null,
            is_reconciled: false,
            created_at: '2026-12-08T00:00:00.000Z',
          },
        ],
        bankReconciliations: [
          {
            id: 'rec-1',
            tenant_id: DEFAULT_TENANT_ID,
            bank_account_id: 'bk-1',
            statement_date: '2026-11-30',
            statement_ending_balance: 100000,
            book_balance: 100000,
            difference: 0,
            status: 'completed',
            reconciled_by: 'ADM001',
            created_at: '2026-11-30T00:00:00.000Z',
          },
        ],
      });

      const { container } = render(
        <CashBankVendorsPanel
          bundle={bundle}
          tenantId={DEFAULT_TENANT_ID}
          currentUserId="ADM001"
          currentUserRole="admin"
          activeSubTab="cash_bank"
        />
      );

      expect(screen.getAllByText('December Fee Deposit').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('2026-11-30').length).toBeGreaterThanOrEqual(2);
      expect(container.querySelectorAll('.md\\:hidden').length).toBeGreaterThanOrEqual(3);

      // Open the Reconcile modal and assert overflow-x-auto wraps the unreconciled transactions table
      const reconcileButtons = screen.getAllByRole('button', { name: /Reconcile/i });
      fireEvent.click(reconcileButtons[0]);

      const modalHeading = screen.getByText(/Unreconciled Bank Transactions/i);
      const tableWrapper = modalHeading.parentElement?.querySelector('.overflow-x-auto');
      expect(tableWrapper).not.toBeNull();
    });

    it('includes dark-mode contrast classes on Pending Approval Reject buttons', () => {
      const bundle = buildMockBundle({
        expenseEntries: [
          {
            id: 'exp-p1',
            tenant_id: DEFAULT_TENANT_ID,
            expense_no: 'EXP-0099',
            expense_date: '2026-12-10',
            expense_account_id: 'acc-5200',
            vendor_id: null,
            title: 'Generator Repair',
            description: 'Overhaul',
            amount: 45000,
            payment_method: 'cash',
            bank_account_id: null,
            approval_status: 'pending',
            approved_by: null,
            approved_at: null,
            rejection_reason: null,
            journal_entry_id: null,
            created_by: 'ACC001',
            created_at: '2026-12-10T00:00:00.000Z',
          },
        ],
      });

      render(
        <CashBankVendorsPanel
          bundle={bundle}
          tenantId={DEFAULT_TENANT_ID}
          currentUserId="ADM001"
          currentUserRole="admin"
          activeSubTab="income_expense"
        />
      );

      const rejectButtons = screen.getAllByRole('button', { name: /Reject/i });
      expect(rejectButtons.length).toBeGreaterThanOrEqual(1);
      for (const btn of rejectButtons) {
        expect(btn.className).toContain('dark:border-rose-800');
        expect(btn.className).toContain('dark:text-rose-300');
      }
    });
  });

  describe('3. GeneralLedgerPanel tablet overflow & reversed badge dark-mode contrast', () => {
    it('wraps expanded journal lines table in overflow-x-auto with responsive padding and dark-mode Reversed badge', () => {
      const baseBundle = buildMockBundle();
      const cashAcc = baseBundle.accounts.find((a) => a.code === '1110')!;
      const incomeAcc = baseBundle.accounts.find((a) => a.code === '4100')!;

      const journalEntries: JournalEntry[] = [
        {
          id: 'je-rev-1',
          tenant_id: DEFAULT_TENANT_ID,
          entry_no: 'JV-0001',
          entry_date: '2026-12-05',
          source_type: 'manual_journal',
          source_id: null,
          reference: 'REF-1',
          description: 'Reversed Entry Check',
          status: 'reversed',
          reversed_by_entry_id: null,
          idempotency_key: null,
          created_by: 'ADM001',
          created_at: '2026-12-05T10:00:00.000Z',
        },
      ];
      const journalLines: JournalLine[] = [
        {
          id: 'jl-1',
          tenant_id: DEFAULT_TENANT_ID,
          journal_entry_id: 'je-rev-1',
          account_id: cashAcc.id,
          description: 'Cash receipt',
          debit: 5000,
          credit: 0,
        },
        {
          id: 'jl-2',
          tenant_id: DEFAULT_TENANT_ID,
          journal_entry_id: 'je-rev-1',
          account_id: incomeAcc.id,
          description: 'Tuition income',
          debit: 0,
          credit: 5000,
        },
      ];

      const bundle = buildMockBundle({ journalEntries, journalLines });
      const erp = buildMockErp(bundle);

      const { container, rerender } = render(
        <GeneralLedgerPanel erp={erp} activeSubTab="ledger" />
      );

      // Reversed badges in Account Ledger view carry dark-mode classes
      const reversedBadges = screen.getAllByText('Reversed');
      expect(reversedBadges.length).toBeGreaterThanOrEqual(2);
      for (const badge of reversedBadges) {
        expect(badge.className).toContain('dark:text-rose-300');
        expect(badge.className).toContain('dark:bg-rose-950/40');
        expect(badge.className).toContain('dark:border-rose-800');
      }

      // Switch to Journals tab and expand row
      rerender(<GeneralLedgerPanel erp={erp} activeSubTab="journals" />);
      const entryCell = screen.getAllByText('JV-0001');
      fireEvent.click(entryCell[entryCell.length - 1]);

      const expandedCell = container.querySelector('td.pl-3.sm\\:pl-8');
      expect(expandedCell).not.toBeNull();
      expect(expandedCell?.querySelector('.overflow-x-auto')).not.toBeNull();
    });
  });

  describe('4. FinancialStatementsPanel Trial Balance mobile layout with 7-digit amounts', () => {
    it('renders large 7-digit amounts cleanly without colliding grid-cols-3 or totals nowrap classes', () => {
      const bundle = buildMockBundle();
      const statements: FinancialStatementsResponse = {
        ok: true,
        from_date: '2026-01-01',
        to_date: '2026-12-31',
        accounts: [
          {
            id: 'acc-1110',
            code: '1110',
            name: 'Cash in Hand',
            account_type: 'asset',
            normal_balance: 'debit',
            period_debit: 1250000,
            period_credit: 250000,
            cum_debit: 9876543,
            cum_credit: 1234567,
            net_balance: 8641976,
          },
          {
            id: 'acc-4100',
            code: '4100',
            name: 'Tuition Fee Income',
            account_type: 'income',
            normal_balance: 'credit',
            period_debit: 0,
            period_credit: 9876543,
            cum_debit: 0,
            cum_credit: 9876543,
            net_balance: 9876543,
          },
        ],
        trial_balance: {
          total_debit: 9876543,
          total_credit: 9876543,
          is_balanced: true,
        },
        income_statement: {
          total_income: 9876543,
          total_expense: 1234567,
          net_surplus: 8641976,
        },
        balance_sheet: {
          total_assets: 8641976,
          total_liabilities: 0,
          total_equity_and_surplus: 8641976,
          is_balanced: true,
        },
      };

      const erp = buildMockErp(bundle, statements);
      const { container } = render(
        <FinancialStatementsPanel erp={erp} activeSubTab="trial" />
      );

      expect(screen.getAllByText('Rs. 9,876,543').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('Rs. 1,234,567').length).toBeGreaterThanOrEqual(2);

      // Mobile card uses safe responsive breakpoint instead of fixed grid-cols-3
      const mobileGrid = container.querySelector('.md\\:hidden .min-\\[440px\\]\\:grid-cols-3');
      expect(mobileGrid).not.toBeNull();
      expect(container.querySelector('.md\\:hidden .grid-cols-3')).toBeNull();

      // Combined Dr / Cr summary line does not force whitespace-nowrap collision
      const drSummary = screen.getByText(/Dr Rs\. 9,876,543/i);
      expect(drSummary.className).not.toContain('whitespace-nowrap');
    });
  });

  describe('5. PayrollAssetsPeriodsPanel distinct secondary sub-tab bar', () => {
    it('renders secondary slate segmented control instead of stacked emerald bar', async () => {
      vi.spyOn(apiModule, 'getAllUsers').mockResolvedValue([]);
      const bundle = buildMockBundle();
      const erp = buildMockErp(bundle);

      render(<PayrollAssetsPeriodsPanel erp={erp} activeSubTab="payroll" />);

      await waitFor(() => {
        const tablist = screen.getByRole('tablist', {
          name: /Payroll, assets, budgets and periods sections/i,
        });
        expect(tablist.className).toContain('bg-slate-100');
        expect(tablist.className).toContain('dark:bg-slate-800');

        const activeTab = screen.getByRole('tab', { name: /Payroll/i });
        expect(activeTab).toHaveAttribute('aria-selected', 'true');
        expect(activeTab.className).not.toContain('bg-emerald-600');
        expect(activeTab.className).toContain('bg-white');
        expect(activeTab.className).toContain('dark:bg-slate-950');
      });
    });
  });

  describe('6. StudentFees advance-record exclusion regression', () => {
    it('identifies synthetic Advance Wallet Credit holding records and excludes them from KPI totals', async () => {
      activeMockUser = mockStudentUser;
      const regularBill: FeeRecord = {
        id: 'fee-stu-1',
        studentId: mockStudentUser.id,
        studentName: mockStudentUser.name,
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 4000,
        paid: 4000,
        balance: 0,
        dueDate: '2027-02-10',
        status: 'paid',
        month: 'February',
        year: '2027',
        voucherNo: 'BLS-2027-1001',
        createdAt: '2027-02-01T00:00:00.000Z',
      };
      const pendingBill: FeeRecord = {
        id: 'fee-stu-2',
        studentId: mockStudentUser.id,
        studentName: mockStudentUser.name,
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 4000,
        paid: 1000,
        balance: 3000,
        dueDate: '2027-01-20',
        status: 'partial',
        month: 'January',
        year: '2027',
        voucherNo: 'BLS-2027-1002',
        payments: [
          {
            id: 'p-adv-apply',
            amount: 1000,
            date: '2026-12-05',
            method: 'advance',
            receiptNo: 'ADV-USE-1',
            receivedBy: 'ADM001',
          },
        ],
        createdAt: '2026-12-02T00:00:00.000Z',
      };
      const syntheticAdvance: FeeRecord = {
        id: 'fee-stu-adv',
        studentId: mockStudentUser.id,
        studentName: mockStudentUser.name,
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 5000,
        paid: 5000,
        balance: 0,
        dueDate: '2027-01-01',
        status: 'paid',
        month: 'Advance Credit',
        year: '2027',
        targetMonth: 'March',
        targetYear: '2027',
        voucherNo: 'BLS-ADV-2027-0005',
        description: 'Advance wallet credit deposit',
        createdAt: '2026-12-01T00:00:00.000Z',
      };

      expect(isAdvanceFeeRecord(syntheticAdvance)).toBe(true);
      expect(isAdvanceFeeRecord(regularBill)).toBe(false);
      expect(getNonAdvancePaidAmount(pendingBill)).toBe(0);

      vi.spyOn(apiModule, 'getFeeRecordsByStudent').mockResolvedValue([
        regularBill,
        pendingBill,
        syntheticAdvance,
      ]);

      render(<StudentFees />);

      // Wait for records to load and verify KPIs exclude syntheticAdvance (Rs 5,000)
      // Expected Assessed = 4000 + 4000 = 8,000 (NOT 13,000)
      // Expected Paid = 4000 + 1000 = 5,000 (NOT 10,000)
      // Expected Pending = 3,000
      await waitFor(() => {
        expect(screen.getByText(/Rs 8,000/)).toBeInTheDocument();
        expect(screen.getAllByText(/Rs 5,000/).length).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText(/Rs 3,000/).length).toBeGreaterThanOrEqual(1);
      });

      // Verify all 4 KPI cards specifically reflect billable totals (excluding Rs 5,000 advance)
      expect(screen.getByText(/^Total Fee$/i).parentElement?.textContent).toContain('Rs 8,000');
      expect(screen.getAllByText(/^Paid$/i)[0].parentElement?.textContent).toContain('Rs 5,000');
      expect(screen.getByText(/^Balance Due$/i).parentElement?.textContent).toContain('Rs 3,000');
      expect(screen.getByText(/^Paid Vouchers$/i).parentElement?.textContent).toContain('1 / 2');
      expect(screen.queryByText(/Rs 13,000/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Rs 10,000/)).not.toBeInTheDocument();
    });
  });

  describe('7. Dec-2026 payments on Jan-2027 monthly challans GL sync, badge & reconciliation', () => {
    it('posts balanced GL journals, clears pending sync count to 0, suppresses Balanced while pending, and reconciles Jan-2027 ERP Summary with Reports', async () => {
      activeMockUser = mockUser;
      // Full payment (2,500) + Partial payment (1,000 / 2,500) targeting Jan 2027, collected Dec 2026
      const janFull: FeeRecord = {
        id: 'fee-jan27-full',
        tenantId: DEFAULT_TENANT_ID,
        studentId: 'stu-jan-1',
        studentName: 'Ayesha',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        baseFee: 2500,
        totalFee: 2500,
        paid: 2500,
        balance: 0,
        dueDate: '2027-01-08',
        status: 'paid',
        month: 'January',
        year: '2027',
        voucherNo: 'BLS-REC-2026-0101',
        payments: [
          {
            id: 'pay-jan27-1',
            amount: 2500,
            date: '2026-12-26T09:00:00.000Z',
            method: 'cash',
            receiptNo: 'BLS-REC-2026-0101',
            receivedBy: 'Campus Admin',
          },
        ],
        createdAt: '2026-12-26T09:00:00.000Z',
      };
      const janPartial: FeeRecord = {
        id: 'fee-jan27-partial',
        tenantId: DEFAULT_TENANT_ID,
        studentId: 'stu-jan-2',
        studentName: 'Bilal',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        baseFee: 2500,
        totalFee: 2500,
        paid: 1000,
        balance: 1500,
        dueDate: '2027-01-08',
        status: 'partial',
        month: 'January',
        year: '2027',
        voucherNo: 'BLS-REC-2026-0102',
        payments: [
          {
            id: 'pay-jan27-2',
            amount: 1000,
            date: '2026-12-26T09:30:00.000Z',
            method: 'cash',
            receiptNo: 'BLS-REC-2026-0102',
            receivedBy: 'Campus Admin',
          },
        ],
        createdAt: '2026-12-26T09:30:00.000Z',
      };
      // Advance credit deposit targeting Feb 2027, collected Dec 2026
      const febAdv: FeeRecord = {
        id: 'fee-adv-feb27',
        tenantId: DEFAULT_TENANT_ID,
        studentId: 'stu-jan-1',
        studentName: 'Ayesha',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        baseFee: 500,
        totalFee: 500,
        paid: 500,
        balance: 0,
        dueDate: '2026-12-26',
        status: 'paid',
        month: 'Advance Credit',
        year: '2027',
        targetMonth: 'February',
        targetYear: '2027',
        voucherNo: 'BLS-ADV-2026-0103',
        description: 'Advance Wallet Credit for February 2027',
        payments: [
          {
            id: 'pay-adv-feb27',
            amount: 500,
            date: '2026-12-26T10:00:00.000Z',
            method: 'bank',
            receiptNo: 'BLS-ADV-2026-0103',
            receivedBy: 'Campus Admin',
          },
        ],
        createdAt: '2026-12-26T10:00:00.000Z',
      };

      const opFees = [janFull, janPartial, febAdv];
      reactiveStore.setCollection('feeRecords', opFees, DEFAULT_TENANT_ID);
      reactiveStore.setCollection('expenses', [], DEFAULT_TENANT_ID);

      vi.spyOn(apiModule, 'getAllFeeRecords').mockResolvedValue(opFees);
      vi.spyOn(apiModule, 'getAllExpenses').mockResolvedValue([]);

      // Render ERP Hub BEFORE syncing: must NOT show "Balanced" while 3 items are pending sync!
      render(
        <MemoryRouter>
          <AccountantErpHub />
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/Sync Pending \(3\)/i)).toBeInTheDocument();
        expect(screen.getByText(/3 pending GL sync/i)).toBeInTheDocument();
      });
      expect(screen.queryByText(/^Balanced$/i)).not.toBeInTheDocument();

      // Click "Sync GL" button in the pending strip -> must post all 3 balanced JEs & clear pending count to 0
      const syncButtons = screen.getAllByRole('button', { name: /Sync GL/i });
      fireEvent.click(syncButtons[0]);

      await waitFor(() => {
        expect(screen.getByText(/GL Reconciled/i)).toBeInTheDocument();
        expect(screen.getByText(/^Balanced$/i)).toBeInTheDocument();
      });

      // Verify persisted bundle retains both monthly Jan-2027 JEs and the Feb-2027 advance JE after launch filtering
      const filtered = filterBundleByLaunch(
        DEFAULT_TENANT_ID,
        await (await import('@/lib/accounting/erpService')).fetchAccountingBundle(DEFAULT_TENANT_ID)
      );
      expect(filtered.journalEntries).toHaveLength(3);

      // Every posted journal entry must be balanced (Debit === Credit > 0)
      for (const je of filtered.journalEntries) {
        const lines = filtered.journalLines.filter((l) => l.journal_entry_id === je.id);
        const dr = lines.reduce((s, l) => s + l.debit, 0);
        const cr = lines.reduce((s, l) => s + l.credit, 0);
        expect(dr).toBeGreaterThan(0);
        expect(dr).toBe(cr);
      }

      // Verify ERP Summary KPI reconciliation with Reports (Invoiced 5,000 = Collected 3,500 + Pending 1,500)
      const reportsSummary = reconcileFeeTotals(opFees);
      expect(reportsSummary.totalInvoiced).toBe(5000);
      expect(reportsSummary.totalCollected).toBe(3500);
      expect(reportsSummary.totalPending).toBe(1500);

      expect(screen.getAllByText(/^Total Income$/i)[0].closest('button')?.textContent).toContain('Rs 3,500');
      expect(screen.getAllByText(/^Cash & Bank$/i)[0].closest('button')?.textContent).toContain('Rs 4,000');
      expect(screen.getAllByText(/^Unpaid Fees$/i)[0].closest('button')?.textContent).toContain('Rs 1,500');
      expect(
        screen.getByText(/Invoiced Rs 5,000 = Collected Rs 3,500 \+ Pending Rs 1,500/i)
      ).toBeInTheDocument();
    });
  });
});
