import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  addPaymentToFeeRecord,
  assignClassToTeacher,
  createAttendance,
  createExamResult,
  createFeeRecord,
  createParentNotification,
  createUser,
  fetchAPI,
  getAverageResultByClass,
  getExamResultsByStudent,
  getFeeRecordsByStudent,
  getParentNotificationsByStudent,
  getTeacherClasses,
  loginUser,
  markParentNotificationRead,
  recordContraTransfer,
  recordExpenseToErp,
  recordFeeCollectionToErp,
  removeClassFromTeacher,
  resolveOperationalExpenseCode,
  resolveOperationalFeeIncomeCode,
  resolveStudentToParentSession,
  saveDailyClosing,
  syncOperationsToErpGl,
  updateAttendance,
  updateUser,
} from '@/lib/api';
import {
  approveExpenseEntry,
  collectFeePayment,
  completeBankReconciliation,
  fetchAccountingBundle,
  fetchFinancialStatements,
  issueFeeInvoice,
  payPayrollRun,
  postAssetDepreciation,
  postJournalEntry,
  recordExpenseWithJournal,
  registerFixedAsset,
  rejectExpenseEntry,
  runMonthlyPayroll,
  toggleAccountingPeriodStatus,
  upsertChartOfAccount,
} from '@/lib/accounting/erpService';
import { computeFinancialStatementsFromLedger } from '@/lib/accounting/ledgerEngine';
import { agentPolicyEngine } from '@/lib/agents/agentPolicyEngine';
import { getAgentById } from '@/lib/agents/agentRegistry';
import { reactiveStore } from '@/lib/reactiveStore';
import { fetchFinancialReportFromRust } from '@/lib/rustReports';
import {
  DEFAULT_TENANT_ID,
  getTenantConfig,
  saveTenantConfig,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import { Class, Expense, FeeRecord, User } from '@/types';

describe('CEO Hardening: Backend Security, Double-Entry ERP, Finance Bridge & Speed', () => {
  beforeEach(() => {
    localStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Operational-to-GL Bridge, COA Mappings, Idempotency & Advance Realization', () => {
    it('maps operational expense and fee heads accurately (5600, 5700, 5500, 4300, 4400)', () => {
      expect(resolveOperationalExpenseCode('supplies')).toBe('5600');
      expect(resolveOperationalExpenseCode('transport')).toBe('5700');
      expect(resolveOperationalExpenseCode('entertainment')).toBe('5500');
      expect(resolveOperationalExpenseCode('salary')).toBe('5100');
      expect(resolveOperationalExpenseCode('building_rent')).toBe('5200');
      expect(resolveOperationalExpenseCode('electricity')).toBe('5300');
      expect(resolveOperationalExpenseCode('maintenance')).toBe('5400');

      const baseFee = {
        id: 'f-map',
        studentId: 's1',
        studentName: 'Ali',
        classId: 'c1',
        className: 'Class 5',
        totalFee: 2000,
        paid: 0,
        balance: 2000,
        dueDate: '2026-12-08',
        status: 'pending' as const,
        month: 'December',
        year: '2026',
        createdAt: '2026-12-01T00:00:00Z',
      };
      expect(resolveOperationalFeeIncomeCode({ ...baseFee, feeType: 'monthly' })).toBe('4100');
      expect(resolveOperationalFeeIncomeCode({ ...baseFee, feeType: 'admission' })).toBe('4200');
      expect(resolveOperationalFeeIncomeCode({ ...baseFee, feeType: 'exam' })).toBe('4300');
      expect(resolveOperationalFeeIncomeCode({ ...baseFee, feeType: 'other' })).toBe('4400');
      expect(
        resolveOperationalFeeIncomeCode({
          ...baseFee,
          feeType: 'monthly',
          month: 'Advance Credit',
          voucherNo: 'BLS-ADV-2026-0001-11',
        })
      ).toBe('2120');
    });

    it('syncOperationsToErpGl prevents double-posting across op-fee-* and op-fam-* and splits late fines to 4300', async () => {
      const feeSingle: FeeRecord = {
        id: 'fee-single-1',
        studentId: 'stu-1',
        studentName: 'Zainab',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        baseFee: 3000,
        lateFine: 300,
        totalFee: 3300,
        paid: 3300,
        balance: 0,
        dueDate: '2026-12-08',
        status: 'paid',
        month: 'December',
        year: '2026',
        voucherNo: 'REC-SINGLE-101',
        payments: [
          {
            id: 'pay-uid-1',
            amount: 3300,
            date: '2026-12-09T10:00:00.000Z',
            method: 'cash',
            receiptNo: 'REC-SINGLE-101',
            receivedBy: 'Acc',
          },
        ],
        createdAt: '2026-12-01T00:00:00.000Z',
      };

      const feeFamily: FeeRecord = {
        id: 'fee-fam-1',
        studentId: 'stu-2',
        studentName: 'Bilal',
        classId: 'cls-5',
        className: 'Class 5',
        feeType: 'monthly',
        totalFee: 2400,
        paid: 2400,
        balance: 0,
        dueDate: '2026-12-08',
        status: 'paid',
        month: 'December',
        year: '2026',
        voucherNo: 'BLS-FAM-2026-0001-44',
        payments: [
          {
            id: 'fam_1700000_0_fee-fam-1',
            amount: 2400,
            date: '2026-12-09T10:00:00.000Z',
            method: 'bank',
            receiptNo: 'BLS-FAM-2026-0001-44',
            receivedBy: 'Acc',
          },
        ],
        createdAt: '2026-12-01T00:00:00.000Z',
      };

      await createFeeRecord(feeSingle);
      await createFeeRecord(feeFamily);

      // UI already posted via receiptNo-based idempotency keys (op-fee-<receiptNo>-<feeId> & op-fam-<bundleVoucher>-<feeId>)
      expect(
        await recordFeeCollectionToErp({
          tenantId: DEFAULT_TENANT_ID,
          fee: feeSingle,
          amount: 3300,
          method: 'cash',
          receiptNo: 'REC-SINGLE-101',
          paymentDate: '2026-12-09',
          idempotencyKey: `op-fee-REC-SINGLE-101-${feeSingle.id}`,
        })
      ).toBe(true);

      expect(
        await recordFeeCollectionToErp({
          tenantId: DEFAULT_TENANT_ID,
          fee: feeFamily,
          amount: 2400,
          method: 'bank',
          receiptNo: 'BLS-FAM-2026-0001-44',
          paymentDate: '2026-12-09',
          idempotencyKey: `op-fam-BLS-FAM-2026-0001-44-${feeFamily.id}`,
        })
      ).toBe(true);

      // Bulk sync MUST recognize existing receiptNo/op-fam keys and post ZERO duplicates
      // Configure launchStartDate for this legacy 2026 GL test fixture
      localStorage.setItem(
        'bls_saas_tenants_cache',
        JSON.stringify([
          {
            id: DEFAULT_TENANT_ID,
            schoolCode: 'BLS',
            schoolName: 'BLS Test',
            academicYear: '2026-2027',
            planId: 'enterprise',
            status: 'active',
            enabledModules: { fees: true },
            aiCallsThisMonth: 0,
            cloudSyncMode: 'lan_only',
            metadata: {
              financeLaunch: {
                launchStartDate: '2026-01-01',
                startMonth: 1,
                startYear: 2026,
              },
            },
          },
        ])
      );

      const syncRes = await syncOperationsToErpGl(DEFAULT_TENANT_ID);
      expect(syncRes.syncedFees).toBe(0);

      const bundle = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      expect(bundle.journalEntries).toHaveLength(2);

      // Verify late fine split: 3000 -> 4100 Tuition, 300 -> 4300 Late Fine
      const stmts = await fetchFinancialStatements(DEFAULT_TENANT_ID, '2026-01-01', '2026-12-31');
      const acc4100 = stmts.accounts.find((a) => a.code === '4100')!;
      const acc4300 = stmts.accounts.find((a) => a.code === '4300')!;
      expect(acc4100.net_balance).toBe(3000 + 2400);
      expect(acc4300.net_balance).toBe(300);
      expect(stmts.trial_balance.is_balanced).toBe(true);
      expect(stmts.balance_sheet.is_balanced).toBe(true);
    });

    it('realizes Student Advances (2120 -> 4100), handles cash_deposit contra & Pending Approval, and excludes BLS-ADV from rustReports', async () => {
      // 1. Operational advance holding record (BLS-ADV)
      const advHolding: FeeRecord = {
        id: 'fee-adv-hold-1',
        studentId: 'stu-adv',
        studentName: 'Hina',
        classId: 'cls-1',
        className: 'Class 1',
        feeType: 'monthly',
        totalFee: 1500,
        paid: 1500,
        balance: 0,
        dueDate: '2026-12-01',
        status: 'paid',
        month: 'Advance Credit',
        year: '2026',
        voucherNo: 'BLS-ADV-2026-0001-12',
        payments: [
          {
            id: 'p-adv-in',
            amount: 1500,
            date: '2026-12-01T10:00:00.000Z',
            method: 'cash',
            receiptNo: 'BLS-ADV-2026-0001-12',
            receivedBy: 'Acc',
          },
        ],
        createdAt: '2026-12-01T10:00:00.000Z',
      };

      // 2. Tuition invoice settled with method === 'advance'
      const tuitionWithAdvance: FeeRecord = {
        id: 'fee-tuition-adv',
        studentId: 'stu-adv',
        studentName: 'Hina',
        classId: 'cls-1',
        className: 'Class 1',
        feeType: 'monthly',
        totalFee: 1500,
        paid: 1500,
        balance: 0,
        dueDate: '2026-12-08',
        status: 'paid',
        month: 'December',
        year: '2026',
        voucherNo: 'REC-ADV-USE-1',
        payments: [
          {
            id: 'p-adv-use',
            amount: 1500,
            date: '2026-12-05T10:00:00.000Z',
            method: 'advance',
            receiptNo: 'REC-ADV-USE-1',
            receivedBy: 'Acc',
          },
        ],
        createdAt: '2026-12-05T10:00:00.000Z',
      };

      await createFeeRecord(advHolding);
      await createFeeRecord(tuitionWithAdvance);

      // Cash deposit contra with 'cash_deposit' category & Pending Approval expense <= threshold
      const contraExp: Expense = {
        id: 'exp-cash-dep-1',
        date: '2026-12-05',
        category: 'cash_deposit',
        amount: 500,
        description: 'Cash deposit to bank',
        paidTo: 'Bank',
        paymentMethod: 'cash',
        receiptNo: 'TRN-100',
        approvedBy: 'Acc',
        isContra: true,
        createdAt: '2026-12-05T12:00:00.000Z',
      };
      const pendingSmallExp: Expense = {
        id: 'exp-pending-small',
        date: '2026-12-05',
        category: 'supplies',
        amount: 2000,
        description: 'Exam papers',
        paidTo: 'Stationers',
        paymentMethod: 'cash',
        receiptNo: 'EXP-100',
        approvedBy: 'Pending Approval',
        createdAt: '2026-12-05T12:00:00.000Z',
      };

      await recordExpenseToErp({ tenantId: DEFAULT_TENANT_ID, expense: contraExp, isAdmin: true });
      await recordExpenseToErp({ tenantId: DEFAULT_TENANT_ID, expense: pendingSmallExp, isAdmin: true });

      // Configure launchStartDate for this legacy 2026 GL test fixture
      localStorage.setItem(
        'bls_saas_tenants_cache',
        JSON.stringify([
          {
            id: DEFAULT_TENANT_ID,
            schoolCode: 'BLS',
            schoolName: 'BLS Test',
            academicYear: '2026-2027',
            planId: 'enterprise',
            status: 'active',
            enabledModules: { fees: true },
            aiCallsThisMonth: 0,
            cloudSyncMode: 'lan_only',
            metadata: {
              financeLaunch: {
                launchStartDate: '2026-01-01',
                startMonth: 1,
                startYear: 2026,
              },
            },
          },
        ])
      );

      const syncRes = await syncOperationsToErpGl(DEFAULT_TENANT_ID);
      expect(syncRes.syncedFees).toBe(2); // 1 advance deposit (1110->2120) + 1 advance realization (2120->4100)

      const bundle = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      const stmts = await fetchFinancialStatements(DEFAULT_TENANT_ID, '2026-01-01', '2026-12-31');

      // 2120 net balance = 1500 credited - 1500 debited = 0; 4100 = 1500; 1110 = 1500 - 500 = 1000; 1120 = 500
      expect(stmts.accounts.find((a) => a.code === '2120')!.net_balance).toBe(0);
      expect(stmts.accounts.find((a) => a.code === '4100')!.net_balance).toBe(1500);
      expect(stmts.accounts.find((a) => a.code === '1110')!.net_balance).toBe(1000);
      expect(stmts.accounts.find((a) => a.code === '1120')!.net_balance).toBe(500);

      // Pending Approval expense <= threshold stayed pending without hitting GL!
      const pendingEntry = bundle.expenseEntries.find((e) => e.description.includes('[op:exp-pending-small]'));
      expect(pendingEntry?.approval_status).toBe('pending');
      expect(pendingEntry?.journal_entry_id).toBeNull();
      expect(stmts.accounts.find((a) => a.code === '5600')!.net_balance).toBe(0);

      // rustReports excludes synthetic BLS-ADV record from total_invoiced & total_collected
      const finReport = await fetchFinancialReportFromRust();
      expect(finReport.total_invoiced).toBe(1500);
      expect(finReport.total_collected).toBe(1500);
      expect(finReport.records_count).toBe(1);
    });
  });

  describe('2. Double-Entry ERP Hardening (Invoices, Expenses, Payroll, Assets, Bank Rec, Inactive COA)', () => {
    it('keeps Debit AR === Credit Income in issueFeeInvoice when discountAmount > subtotal + lateFine > 0', async () => {
      const inv = await issueFeeInvoice(DEFAULT_TENANT_ID, {
        studentId: 'stu-disc',
        studentName: 'Sana',
        classId: 'cls-1',
        billingMonth: 'December 2026',
        issueDate: '2026-12-01',
        dueDate: '2026-12-08',
        discountAmount: 2000, // exceeds subtotal 1000
        lateFine: 300,
        items: [{ description: 'Tuition', amount: 1000 }],
        createdBy: 'ACC001',
      });

      expect(inv.discount_amount).toBe(1000);
      expect(inv.total_amount).toBe(300);

      const stmts = await fetchFinancialStatements(DEFAULT_TENANT_ID, '2026-01-01', '2026-12-31');
      expect(stmts.trial_balance.is_balanced).toBe(true);
      expect(stmts.trial_balance.total_debit).toBe(300);
      expect(stmts.trial_balance.total_credit).toBe(300);
      expect(stmts.balance_sheet.is_balanced).toBe(true);
    });

    it('enforces rejectExpenseEntry, blocks approving rejected expenses, and enforces Maker != Checker & RBAC', async () => {
      const bundle = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      const rentAcc = bundle.accounts.find((a) => a.code === '5200')!;

      const pending = await recordExpenseWithJournal(DEFAULT_TENANT_ID, {
        expenseDate: '2026-12-03',
        expenseAccountId: rentAcc.id,
        amount: 50000,
        paymentMethod: 'bank',
        title: 'Generator Overhaul',
        createdBy: 'ACC001',
        isAdmin: false,
      });

      // Maker cannot approve own expense
      await expect(approveExpenseEntry(DEFAULT_TENANT_ID, pending.id, 'ACC001')).rejects.toThrow(/Maker-Checker/i);

      // Non-admin/non-principal cannot approve when bls_user is teacher
      localStorage.setItem('bls_user', JSON.stringify({ id: 'tch-1', role: 'teacher', schoolId: 'TCH001' }));
      await expect(approveExpenseEntry(DEFAULT_TENANT_ID, pending.id, 'tch-1')).rejects.toThrow(/Access denied/i);

      // Principal can reject
      localStorage.setItem('bls_user', JSON.stringify({ id: 'prn-1', role: 'principal', schoolId: 'PRN001' }));
      const rejected = await rejectExpenseEntry(DEFAULT_TENANT_ID, pending.id, 'PRN001', 'Over-budget');
      expect(rejected.approval_status).toBe('rejected');

      // Rejected expense cannot be approved afterwards
      await expect(approveExpenseEntry(DEFAULT_TENANT_ID, pending.id, 'ADM001')).rejects.toThrow(/rejected/i);
    });

    it('blocks duplicate payroll_month before posting journal, clamps deductions cleanly, and enforces posted status in payPayrollRun', async () => {
      const run = await runMonthlyPayroll(DEFAULT_TENANT_ID, {
        payrollMonth: 'December 2026',
        runDate: '2026-12-28',
        createdBy: 'ACC001',
        items: [
          {
            employeeId: 'tch-1',
            employeeName: 'Sir Tariq',
            employeeRole: 'teacher',
            basicSalary: 30000,
            allowances: 5000,
            deductions: 1000,
          },
          {
            employeeId: 'tch-2',
            employeeName: 'Sir Bilal',
            employeeRole: 'teacher',
            basicSalary: 10000,
            deductions: 15000, // exceeds gross 10000
          },
        ],
      });

      expect(run.total_gross).toBe(45000);
      expect(run.total_deductions).toBe(11000); // 1000 + clamped 10000
      expect(run.total_net).toBe(34000);
      expect(run.total_gross - run.total_deductions).toBe(run.total_net);

      const beforeDup = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      const jeCountBefore = beforeDup.journalEntries.length;

      // Duplicate month blocked BEFORE posting accrual journal
      await expect(
        runMonthlyPayroll(DEFAULT_TENANT_ID, {
          payrollMonth: '  december 2026 ',
          runDate: '2026-12-29',
          createdBy: 'ACC001',
          items: [{ employeeId: 'tch-1', employeeName: 'Sir Tariq', employeeRole: 'teacher', basicSalary: 30000 }],
        })
      ).rejects.toThrow(/already exists/i);

      const afterDup = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      expect(afterDup.journalEntries.length).toBe(jeCountBefore);

      const paid = await payPayrollRun(DEFAULT_TENANT_ID, run.id, 'bank', null, 'ACC001');
      expect(paid.status).toBe('paid');
    });

    it('includes inactive COA historical posted lines in statements and enforces closed fiscal years, overdraft reconciliation & fixed asset guards', async () => {
      const bundle0 = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      const cashAcc = bundle0.accounts.find((a) => a.code === '1110')!;
      const customExp = await upsertChartOfAccount(DEFAULT_TENANT_ID, {
        code: '5910',
        name: 'Temporary Event Expense',
        account_type: 'expense',
        normal_balance: 'debit',
        is_active: true,
      });

      await postJournalEntry(DEFAULT_TENANT_ID, {
        entryDate: '2026-06-15',
        sourceType: 'manual',
        description: 'Prior period expense',
        createdBy: 'ADM001',
        lines: [
          { account_id: customExp.id, debit: 4000, credit: 0 },
          { account_id: cashAcc.id, debit: 0, credit: 4000 },
        ],
      });

      // Deactivate account 5910 AFTER posting
      await upsertChartOfAccount(DEFAULT_TENANT_ID, {
        id: customExp.id,
        code: '5910',
        name: 'Temporary Event Expense',
        account_type: 'expense',
        normal_balance: 'debit',
        is_active: false,
      });

      const bundle1 = await fetchAccountingBundle(DEFAULT_TENANT_ID);
      const partialStmts = computeFinancialStatementsFromLedger(
        bundle1.accounts,
        bundle1.journalEntries,
        bundle1.journalLines,
        '2026-12-01',
        '2026-12-31'
      );
      // Inactive COA account 5910 must remain in TB & Balance Sheet priorNetSurplus so both balance!
      expect(partialStmts.accounts.some((a) => a.id === customExp.id)).toBe(true);
      expect(partialStmts.trial_balance.is_balanced).toBe(true);
      expect(partialStmts.balance_sheet.is_balanced).toBe(true);

      // Bank reconciliation allows negative/overdraft balances
      const rec = await completeBankReconciliation(DEFAULT_TENANT_ID, {
        bankAccountId: 'bnk-main',
        statementDate: '2026-12-31',
        statementEndingBalance: -12500,
        bookBalance: -12000,
        reconciledTransactionIds: [],
        reconciledBy: 'ACC001',
      });
      expect(rec.statement_ending_balance).toBe(-12500);
      expect(rec.book_balance).toBe(-12000);
      expect(rec.difference).toBe(-500);

      // Fixed asset validation & duplicate month depreciation guard
      await expect(
        registerFixedAsset(DEFAULT_TENANT_ID, {
          name: 'Invalid Asset',
          category: 'IT',
          purchaseDate: '2026-12-01',
          purchaseCost: 0,
          usefulLifeMonths: 12,
        })
      ).rejects.toThrow(/greater than zero/i);

      await expect(
        registerFixedAsset(DEFAULT_TENANT_ID, {
          name: 'Bad Salvage',
          category: 'IT',
          purchaseDate: '2026-12-01',
          purchaseCost: 10000,
          salvageValue: 12000,
          usefulLifeMonths: 12,
        })
      ).rejects.toThrow(/salvage/i);

      const asset = await registerFixedAsset(DEFAULT_TENANT_ID, {
        name: 'Solar Inverter',
        category: 'Power',
        purchaseDate: '2026-12-01',
        purchaseCost: 120000,
        salvageValue: 0,
        usefulLifeMonths: 60,
      });
      await postAssetDepreciation(DEFAULT_TENANT_ID, asset.id, '2026-12', 'ACC001');
      await expect(
        postAssetDepreciation(DEFAULT_TENANT_ID, asset.id, '2026-12', 'ACC001')
      ).rejects.toThrow(/already been posted/i);

      // Fiscal year closed check blocks reopening period
      const decPeriod = bundle1.periods.find((p) => p.start_date <= '2026-12-15' && p.end_date >= '2026-12-15')!;
      await toggleAccountingPeriodStatus(DEFAULT_TENANT_ID, decPeriod.id, 'closed', 'ADM001');
      const rawCache = JSON.parse(localStorage.getItem(`bls_erp_cache_${DEFAULT_TENANT_ID}`)!);
      rawCache.fiscalYears[0].status = 'closed';
      localStorage.setItem(`bls_erp_cache_${DEFAULT_TENANT_ID}`, JSON.stringify(rawCache));

      await expect(
        toggleAccountingPeriodStatus(DEFAULT_TENANT_ID, decPeriod.id, 'open', 'ADM001')
      ).rejects.toThrow(/fiscal year.*closed/i);
    });
  });

  describe('3. Speed Benchmarks (2,000 Students x 10,000+ Fee Records < 500ms)', () => {
    it('executes FIN-02, FIN-04, computeFinancialAuditFromStore, and getAverageResultByClass in O(N) under 500ms', async () => {
      const students: User[] = [];
      const fees: FeeRecord[] = [];
      const classes: Class[] = Array.from({ length: 20 }, (_, i) => ({
        id: `cls-${i}`,
        name: `Class ${i + 1}`,
        section: 'A',
        maxStudents: 120,
        createdAt: '2026-01-01T00:00:00.000Z',
      }));

      for (let i = 0; i < 2000; i++) {
        const stuId = `stu-perf-${i}`;
        const clsId = `cls-${i % 20}`;
        students.push({
          id: stuId,
          schoolId: `STU-${i}`,
          name: `Student ${i}`,
          role: 'student',
          email: `s${i}@bls.edu.pk`,
          phone: '03001234567',
          address: 'Esakhel',
          classId: clsId,
          subjects: [],
          profilePic: '',
          status: 'active',
          monthlyFee: 3000,
          admissionDate: '2026-09-01T00:00:00.000Z',
          createdAt: '2026-09-01T00:00:00.000Z',
          tenantId: DEFAULT_TENANT_ID,
        });

        for (let m = 0; m < 5; m++) {
          const isPaid = m < 3;
          fees.push({
            id: `fee-perf-${i}-${m}`,
            studentId: stuId,
            studentName: `Student ${i}`,
            classId: clsId,
            className: `Class ${(i % 20) + 1}`,
            feeType: 'monthly',
            totalFee: 3000,
            paid: isPaid ? 3000 : 0,
            balance: isPaid ? 0 : 3000,
            dueDate: '2026-12-08',
            status: isPaid ? 'paid' : 'pending',
            month: ['August', 'September', 'October', 'November', 'December'][m],
            year: '2026',
            payments: isPaid
              ? [
                  {
                    id: `p-${i}-${m}`,
                    amount: 3000,
                    date: '2026-12-01T10:00:00.000Z',
                    method: 'cash',
                    receiptNo: `R-${i}-${m}`,
                    receivedBy: 'Acc',
                  },
                ]
              : [],
            createdAt: '2026-12-01T10:00:00.000Z',
            tenantId: DEFAULT_TENANT_ID,
          });
        }
      }

      const adminUser = reactiveStore
        .getCollection<User>('users', DEFAULT_TENANT_ID)
        .find((u) => u.id === 'user-root-admin')!;
      reactiveStore.setCollection('users', [adminUser, ...students], DEFAULT_TENANT_ID);
      reactiveStore.setCollection('classes', classes, DEFAULT_TENANT_ID);
      reactiveStore.setCollection('feeRecords', fees, DEFAULT_TENANT_ID);

      saveTenantConfig({ aiCallsThisMonth: 0 });
      const caller = { id: adminUser.id, name: adminUser.name, role: adminUser.role, classId: '' };

      const t0 = performance.now();
      const fin02 = agentPolicyEngine.execute({
        agentId: 'FIN-02',
        action: 'profile_defaulter_risk',
        caller,
      });
      const fin04 = agentPolicyEngine.execute({
        agentId: 'FIN-04',
        action: 'pre_closing_audit',
        caller,
      });
      const rustFin = await fetchFinancialReportFromRust();
      const classAvgs = getAverageResultByClass(
        students.map((s, idx) => ({
          id: `er-${idx}`,
          studentId: s.id,
          classId: s.classId!,
          exams: [{ subject: 'Math', obtainedMarks: 80, totalMarks: 100 }],
        })),
        classes
      );
      const elapsedMs = performance.now() - t0;

      expect(fin02.ok).toBe(true);
      expect(fin04.ok).toBe(true);
      expect(rustFin.records_count).toBe(10000);
      expect(classAvgs).toHaveLength(20);
      expect(classAvgs[0].average).toBe(80);
      expect(elapsedMs).toBeLessThan(500);
    });
  });

  describe('4. Agent Policy Engine & API RBAC/Security Hardening', () => {
    it('fails closed on unknown/mismatched active caller, enforces authoritative studentIds on COM-03, blocks new mutation verbs & rolls back AI quota on throw', async () => {
      expect(getAgentById('FIN-01')?.id).toBe('FIN-01');
      expect(getAgentById('NON-EXISTENT')).toBeUndefined();

      const ownChild = await createUser({
        name: 'Own Child',
        role: 'student',
        classId: 'cls-1',
        status: 'active',
        createdAt: new Date().toISOString(),
      });
      const otherChild = await createUser({
        name: 'Other Child',
        role: 'student',
        classId: 'cls-1',
        status: 'active',
        createdAt: new Date().toISOString(),
      });
      const realParent = await createUser({
        name: 'Real Parent',
        role: 'parent',
        studentIds: [ownChild.id],
        status: 'active',
        createdAt: new Date().toISOString(),
      });

      // Spoofed active bls_user mismatch
      localStorage.setItem('bls_user', JSON.stringify({ id: realParent.id, role: 'parent' }));
      const spoofedCaller = agentPolicyEngine.execute({
        agentId: 'COM-03',
        action: 'read_child_digest',
        caller: { id: 'user-root-admin', name: 'Admin', role: 'admin', classId: '' },
      });
      expect(spoofedCaller.ok).toBe(false);
      expect(spoofedCaller.blockedByGuardrail).toBe('SEC-02_CALLER_MISMATCH');

      // Unknown active user ID fails closed
      localStorage.setItem('bls_user', JSON.stringify({ id: 'ghost-admin-999', role: 'admin' }));
      const unknownCaller = agentPolicyEngine.execute({
        agentId: 'FIN-01',
        action: 'calculate_discount',
        caller: { id: 'ghost-admin-999', name: 'Ghost', role: 'admin', classId: '' },
        params: { baseFee: 3000 },
      });
      expect(unknownCaller.ok).toBe(false);
      expect(unknownCaller.blockedByGuardrail).toBe('SEC-02_UNKNOWN_CALLER');

      // COM-03 ignores spoofed caller.studentIds and enforces authoritative callerRecord.studentIds
      localStorage.setItem('bls_user', JSON.stringify(realParent));
      const idorAttempt = agentPolicyEngine.execute({
        agentId: 'COM-03',
        action: 'read_child_digest',
        caller: {
          id: realParent.id,
          name: realParent.name,
          role: 'parent',
          classId: '',
          studentIds: [otherChild.id], // spoofed studentIds in request!
        },
        params: { studentId: otherChild.id },
      });
      expect(idorAttempt.ok).toBe(false);
      expect(idorAttempt.blockedByGuardrail).toBe('COM-03_FAMILY_DATA_FENCE');

      // New MUTATION_VERB_TOKENS ('post', 'approve', 'close', 'reverse', 'write') blocked
      localStorage.removeItem('bls_user');
      for (const verb of ['post_ledger', 'approve_voucher', 'close_month', 'reverse_entry', 'write_record']) {
        const res = agentPolicyEngine.execute({
          agentId: 'FIN-01',
          action: verb,
          caller: { id: 'user-root-admin', name: 'Admin', role: 'admin', classId: '' },
        });
        expect(res.ok).toBe(false);
        expect(res.blockedByGuardrail).toBe('FIN_IMMUTABILITY_LIMITATION');
      }

      // AI quota rollback if handler throws
      const beforeUsed = getTenantConfig().aiCallsThisMonth;
      vi.spyOn(reactiveStore, 'getCollection').mockImplementationOnce(() => []).mockImplementationOnce(() => {
        throw new Error('Simulated store fault');
      });
      const errRes = agentPolicyEngine.execute({
        agentId: 'FIN-03',
        action: 'verify_wallet',
        caller: { id: 'adm-headless', name: 'Admin', role: 'admin', classId: '' },
      });
      expect(errRes.ok).toBe(false);
      expect(errRes.blockedByGuardrail).toBe('AGENT_EXECUTION_ERROR');
      expect(getTenantConfig().aiCallsThisMonth).toBe(beforeUsed);
    });

    it('enforces api.ts RBAC, parent lookup scoping, missing-ID PATCH/DELETE rejection, shared phone login & credential clearing', async () => {
      // Shared phone sibling collision fix
      const sib1 = await createUser({
        name: 'Sibling One',
        role: 'student',
        regNo: 'BLS-26-1001',
        phone: '0300-8887771',
        pin: '1111',
        status: 'active',
        studentLifecycleStatus: 'Active',
        createdAt: new Date().toISOString(),
      });
      const sib2 = await createUser({
        name: 'Sibling Two',
        role: 'student',
        regNo: 'BLS-26-1002',
        phone: '0300-8887771', // same father phone!
        pin: '2222',
        status: 'active',
        studentLifecycleStatus: 'Active',
        createdAt: new Date().toISOString(),
      });

      // Plaintext pin is cleared in persistent store
      const storedSib1 = reactiveStore.getCollection<User>('users').find((u) => u.id === sib1.id)!;
      expect(storedSib1.pin).toBe('');
      expect(storedSib1.pinHash).toBeTruthy();

      // Sibling 2 authenticates with shared phone + Sibling 2's PIN
      const sib2Session = await loginUser('0300-8887771', '2222');
      expect(sib2Session.role).toBe('parent');
      expect(sib2Session.studentIds).toContain(sib2.id);

      // Resetting PIN must hash the new PIN without silently wiping existing parentAccessPassword
      await updateUser(sib1.id, { parentAccessPassword: 'BLS-TEMP' });
      await updateUser(sib1.id, { pin: '3333' });
      const storedAfterReset = reactiveStore.getCollection<User>('users').find((u) => u.id === sib1.id)!;
      expect(storedAfterReset.pin).toBe('');
      expect(storedAfterReset.pinHash).toBeTruthy();
      expect(storedAfterReset.parentAccessPassword).toBe('BLS-TEMP');

      // Virtual parent lifecycle & archive checks
      expect(() =>
        resolveStudentToParentSession({ ...sib1, isArchived: true }, [])
      ).toThrow(/archived/i);
      expect(() =>
        resolveStudentToParentSession({ ...sib1, studentLifecycleStatus: 'Left' }, [])
      ).toThrow(/Left/i);

      // Expired trial blocks login via getEffectiveTenantStatus
      saveTenantConfig({ status: 'trial' });
      localStorage.setItem(
        'bls_saas_tenants_cache',
        JSON.stringify([
          {
            id: DEFAULT_TENANT_ID,
            schoolCode: 'BLS-ESAKHEL-01',
            schoolName: 'BLS Esakhel',
            academicYear: '2026-2027',
            planId: 'ai_enterprise',
            status: 'trial',
            trialEndsAt: '2020-01-01T00:00:00.000Z',
            cloudSyncMode: 'saas_postgres_gateway',
            aiCallsThisMonth: 0,
          },
        ])
      );
      await expect(loginUser('ADM001', 'welcome123')).rejects.toThrow(/suspended/i);
      localStorage.removeItem('bls_saas_tenants_cache');
      saveTenantConfig({ status: 'active' });

      // Missing-ID PATCH/DELETE rejected (no silent upsert)
      await expect(fetchAPI('/classes/non-existent-id', { method: 'PATCH', body: JSON.stringify({ name: 'X' }) })).rejects.toThrow(/not found/i);
      await expect(fetchAPI('/classes/non-existent-id', { method: 'DELETE' })).rejects.toThrow(/not found/i);

      // Protected Root Admin / SuperAdmin cannot be demoted/deactivated/archived
      await expect(updateUser('user-root-admin', { status: 'inactive' })).rejects.toThrow(/Protected Root Admin/i);
      await expect(updateUser('user-root-admin', { role: 'teacher' })).rejects.toThrow(/Protected Root Admin/i);

      // removeClassFromTeacher clears matching user.classId so getTeacherClasses never resurrects it
      const teacher = await createUser({
        name: 'Teacher Clean',
        role: 'teacher',
        status: 'active',
        createdAt: new Date().toISOString(),
      });
      const tc = await assignClassToTeacher(teacher.id, 'cls-99', 'Science');
      expect((await getTeacherClasses(teacher.id)).some((x) => x.classId === 'cls-99')).toBe(true);
      await removeClassFromTeacher(tc.id);
      expect(await getTeacherClasses(teacher.id)).toHaveLength(0);

      // addPaymentToFeeRecord & recordContraTransfer & updateAttendance guards
      const fee = await createFeeRecord({
        studentId: sib1.id,
        studentName: sib1.name,
        classId: 'cls-1',
        className: 'Class 1',
        feeType: 'monthly',
        totalFee: 1000,
        paid: 0,
        balance: 1000,
        dueDate: '2026-12-08',
        status: 'pending',
        month: 'December',
        year: '2026',
        createdAt: new Date().toISOString(),
      });
      await expect(addPaymentToFeeRecord(fee.id, -50, 'R-NEG')).rejects.toThrow(/positive/i);
      await expect(addPaymentToFeeRecord(fee.id, 1500, 'R-OVER')).rejects.toThrow(/exceeds/i);
      await expect(
        recordContraTransfer({ direction: 'cash_to_bank', amount: 0, remarks: 'Zero', recordedBy: 'Acc' })
      ).rejects.toThrow(/positive/i);

      await saveDailyClosing({
        id: 'close-today',
        dateString: new Date().toLocaleDateString('en-CA'),
        openingCash: 0,
        openingBank: 0,
        totalIncomeCash: 0,
        totalIncomeBank: 0,
        totalExpenseCash: 0,
        totalExpenseBank: 0,
        closingCash: 0,
        closingBank: 0,
        isClosed: true,
        closedBy: 'Acc',
        closedAt: new Date().toISOString(),
      });
      await expect(addPaymentToFeeRecord(fee.id, 500, 'R-CLOSED')).rejects.toThrow(/closed/i);

      const att = await createAttendance({
        classId: 'cls-att-1',
        date: '2026-12-09',
        markedBy: teacher.id,
        records: [{ studentId: sib1.id, studentName: sib1.name, status: 'present' }],
      });
      const notifOther = await createParentNotification({
        studentId: sib2.id,
        studentName: sib2.name,
        classId: 'cls-1',
        className: 'Class 1',
        title: 'Fee Due',
        message: 'Pay fee',
        type: 'fee',
        senderName: 'Acc',
        senderRole: 'accountant',
        channel: 'push',
        isRead: false,
        createdAt: new Date().toISOString(),
      });
      await createExamResult({
        studentId: sib2.id,
        studentName: sib2.name,
        classId: 'cls-1',
        term: 'Midterm',
        exams: [{ subject: 'Math', obtainedMarks: 90, totalMarks: 100 }],
      });

      // Parent RBAC + scoping when bls_user is logged in as parent of sib1 ONLY
      localStorage.setItem(
        'bls_user',
        JSON.stringify({ id: 'par-sib1', role: 'parent', studentIds: [sib1.id] })
      );
      await expect(
        createFeeRecord({
          studentId: sib1.id,
          studentName: sib1.name,
          classId: 'cls-1',
          className: 'Class 1',
          feeType: 'monthly',
          totalFee: 100,
          paid: 0,
          balance: 100,
          dueDate: '2026-12-08',
          status: 'pending',
          month: 'Dec',
          year: '2026',
          createdAt: new Date().toISOString(),
        })
      ).rejects.toThrow(/Access denied/i);
      await expect(getFeeRecordsByStudent(sib2.id)).rejects.toThrow(/Access denied/i);
      await expect(getExamResultsByStudent(sib2.id)).rejects.toThrow(/Access denied/i);
      await expect(getParentNotificationsByStudent(sib2.id)).rejects.toThrow(/Access denied/i);
      await expect(markParentNotificationRead(notifOther.id)).rejects.toThrow(/Access denied/i);

      // Teacher cannot unlock locked attendance, Principal CAN unlock
      localStorage.setItem('bls_user', JSON.stringify(teacher));
      await expect(updateAttendance(att.id, { isLocked: false })).rejects.toThrow(/locked/i);

      localStorage.setItem('bls_user', JSON.stringify({ id: 'prn-1', role: 'principal' }));
      const unlocked = await updateAttendance(att.id, { isLocked: false });
      expect(unlocked.isLocked).toBe(false);
    });
  });
});
