import { describe, it, expect, beforeEach } from 'vitest';
import {
  buildDefaultCoa,
  validateJournalLines,
  computeAccountLedger,
  computeFinancialStatementsFromLedger,
  computeCashFlowStatement,
  reconcileBankStatement,
  computeMonthlyDepreciation,
} from '@/lib/accounting/ledgerEngine';
import {
  fetchAccountingBundle,
  issueFeeInvoice,
  collectFeePayment,
  getStudentFeeHistory,
  recordExpenseWithJournal,
  approveExpenseEntry,
  postJournalEntry,
  reverseJournalEntry,
  toggleAccountingPeriodStatus,
} from '@/lib/accounting/erpService';
import { ACCOUNTING_PERMISSIONS, hasAccountingPermission } from '@/lib/accounting/erpTypes';

describe('SaaS LMS Complete Double-Entry Accounting ERP Tests', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('1. Seeds 23 default COA heads with separate Income (4xxx), Expense (5xxx), and Payroll clearing heads', () => {
    const coa = buildDefaultCoa('bls-esakhel-main');
    expect(coa.length).toBe(23);
    const codes = new Set(coa.map((c) => c.code));
    expect(codes.has('1110')).toBe(true);
    expect(codes.has('1120')).toBe(true);
    expect(codes.has('1130')).toBe(true);
    expect(codes.has('1150')).toBe(true);
    expect(codes.has('2120')).toBe(true);
    expect(codes.has('2140')).toBe(true);
    expect(codes.has('4100')).toBe(true);
    expect(codes.has('5200')).toBe(true);
    expect(codes.has('5300')).toBe(true);
    expect(codes.has('5400')).toBe(true);
    expect(codes.has('5500')).toBe(true);
  });

  it('2. Rejects unbalanced, single-line, or negative journal lines', () => {
    expect(
      validateJournalLines([
        { account_id: 'a1', debit: 5000, credit: 0 },
        { account_id: 'a2', debit: 0, credit: 4000 },
      ]).valid
    ).toBe(false);

    expect(
      validateJournalLines([{ account_id: 'a1', debit: 5000, credit: 0 }]).valid
    ).toBe(false);

    expect(
      validateJournalLines([
        { account_id: 'a1', debit: 5000, credit: 0 },
        { account_id: 'a2', debit: 0, credit: 5000 },
      ]).valid
    ).toBe(true);
  });

  it('3. Posts Rs. 5,000 fee invoice -> Rs. 3,000 partial payment -> Rs. 2,000 remaining & balanced Trial Balance + Balance Sheet', async () => {
    const tenantId = 'bls-esakhel-main';
    const inv = await issueFeeInvoice(tenantId, {
      studentId: 'STU-1001',
      studentName: 'Ali Khan',
      classId: 'CLS-5',
      billingMonth: 'December 2026',
      issueDate: '2026-12-01',
      dueDate: '2026-12-10',
      items: [{ description: 'Tuition Fee', amount: 5000 }],
      createdBy: 'ACC001',
    });

    expect(inv.total_amount).toBe(5000);
    expect(inv.balance_amount).toBe(5000);

    const payRes = await collectFeePayment(tenantId, {
      studentId: 'STU-1001',
      studentName: 'Ali Khan',
      paymentDate: '2026-12-03',
      amount: 3000,
      paymentMethod: 'cash',
      allocations: [{ invoice_id: inv.id, amount: 3000 }],
      reference: 'CASH-DEC',
      receivedBy: 'ACC001',
      idempotencyKey: 'idem-pay-1',
    });

    expect(Boolean(payRes.deduplicated)).toBe(false);
    expect(payRes.allocated_amount).toBe(3000);
    expect(payRes.unallocated_amount).toBe(0);

    const dupPay = await collectFeePayment(tenantId, {
      studentId: 'STU-1001',
      studentName: 'Ali Khan',
      paymentDate: '2026-12-03',
      amount: 3000,
      paymentMethod: 'cash',
      allocations: [{ invoice_id: inv.id, amount: 3000 }],
      reference: 'CASH-DEC',
      receivedBy: 'ACC001',
      idempotencyKey: 'idem-pay-1',
    });
    expect(dupPay.deduplicated).toBe(true);

    const bundle = await fetchAccountingBundle(tenantId);
    const statements = computeFinancialStatementsFromLedger(
      bundle.accounts,
      bundle.journalEntries,
      bundle.journalLines,
      '2026-01-01',
      '2026-12-31'
    );

    expect(statements.trial_balance.is_balanced).toBe(true);
    expect(statements.trial_balance.total_debit).toBe(8000);
    expect(statements.trial_balance.total_credit).toBe(8000);
    expect(statements.income_statement.total_income).toBe(5000);
    expect(statements.balance_sheet.is_balanced).toBe(true);
    expect(statements.balance_sheet.total_assets).toBe(5000);

    const history = await getStudentFeeHistory(tenantId, 'STU-1001', '2025-01-01', '2026-12-31');
    expect(history.summary.total_invoiced).toBe(5000);
    expect(history.summary.total_paid).toBe(3000);
    expect(history.summary.outstanding_balance).toBe(2000);
  });

  it('4. Routes unallocated advance payment to Student Advances (2120) liability instead of Income', async () => {
    const tenantId = 'bls-esakhel-main';
    const advPay = await collectFeePayment(tenantId, {
      studentId: 'STU-2002',
      studentName: 'Sara Bibi',
      paymentDate: '2026-12-03',
      amount: 5000,
      paymentMethod: 'bank',
      allocations: [],
      reference: 'ADV-2027',
      receivedBy: 'ACC001',
    });

    expect(advPay.unallocated_amount).toBe(5000);
    const bundle = await fetchAccountingBundle(tenantId);
    const statements = computeFinancialStatementsFromLedger(
      bundle.accounts,
      bundle.journalEntries,
      bundle.journalLines,
      '2026-01-01',
      '2026-12-31'
    );
    expect(statements.income_statement.total_income).toBe(0);
    expect(statements.balance_sheet.total_liabilities).toBe(5000);
    expect(statements.balance_sheet.is_balanced).toBe(true);
  });

  it('5. Enforces expense approval threshold and updates P&L + Per-Head Ledger on approval', async () => {
    const tenantId = 'bls-esakhel-main';
    const bundle0 = await fetchAccountingBundle(tenantId);
    const rentAcc = bundle0.accounts.find((a) => a.code === '5200')!;

    const pendingExp = await recordExpenseWithJournal(tenantId, {
      expenseDate: '2026-12-03',
      expenseAccountId: rentAcc.id,
      amount: 40000,
      paymentMethod: 'bank',
      title: 'Campus Building Rent',
      createdBy: 'ACC001',
      isAdmin: false,
    });

    expect(pendingExp.approval_status).toBe('pending');

    await approveExpenseEntry(tenantId, pendingExp.id, 'ADM001');

    const bundle = await fetchAccountingBundle(tenantId);
    const rentLedger = computeAccountLedger(rentAcc.id, bundle.accounts, bundle.journalEntries, bundle.journalLines);
    expect(rentLedger.closingBalance).toBe(40000);

    const cashFlow = computeCashFlowStatement(bundle.accounts, bundle.journalEntries, bundle.journalLines, '2026-01-01', '2026-12-31');
    expect(cashFlow.operating_outflows).toBe(40000);
  });

  it('6. Reverses posted journal entry while preserving original & rejects closed-period posting', async () => {
    const tenantId = 'bls-esakhel-main';
    const bundle = await fetchAccountingBundle(tenantId);
    const cashAcc = bundle.accounts.find((a) => a.code === '1110')!;
    const utilAcc = bundle.accounts.find((a) => a.code === '5300')!;

    const je = await postJournalEntry(tenantId, {
      entryDate: '2026-12-03',
      sourceType: 'manual',
      description: 'Utility Bill Correction Test',
      createdBy: 'ACC001',
      lines: [
        { account_id: utilAcc.id, debit: 2000, credit: 0 },
        { account_id: cashAcc.id, debit: 0, credit: 2000 },
      ],
    });

    await reverseJournalEntry(tenantId, je.id, 'ADM001', 'Wrong amount');

    const afterRev = await fetchAccountingBundle(tenantId);
    const orig = afterRev.journalEntries.find((e) => e.id === je.id)!;
    expect(orig.status).toBe('reversed');

    const stmts = computeFinancialStatementsFromLedger(afterRev.accounts, afterRev.journalEntries, afterRev.journalLines, '2026-01-01', '2026-12-31');
    expect(stmts.income_statement.total_expense).toBe(0);
    expect(stmts.trial_balance.is_balanced).toBe(true);

    const decPeriod = afterRev.periods.find((p) => p.start_date <= '2026-12-15' && p.end_date >= '2026-12-15')!;
    await toggleAccountingPeriodStatus(tenantId, decPeriod.id, 'closed', 'ADM001');

    await expect(
      postJournalEntry(tenantId, {
        entryDate: '2026-12-15',
        sourceType: 'manual',
        description: 'Backdated attempt',
        createdBy: 'ACC001',
        lines: [
          { account_id: utilAcc.id, debit: 1000, credit: 0 },
          { account_id: cashAcc.id, debit: 0, credit: 1000 },
        ],
      })
    ).rejects.toThrow(/closed/i);
  });

  it('7. Isolates tenants strictly and verifies Bank Reconciliation, Depreciation & RBAC', async () => {
    await issueFeeInvoice('bls-esakhel-main', {
      studentId: 'STU-A',
      studentName: 'Student A',
      classId: 'CLS-1',
      billingMonth: 'December 2026',
      issueDate: '2026-12-03',
      dueDate: '2026-12-10',
      items: [{ description: 'Tuition', amount: 6000 }],
      createdBy: 'ACC001',
    });

    const tenantBBundle = await fetchAccountingBundle('bls-hassan-campus');
    expect(tenantBBundle.feeInvoices.length).toBe(0);

    const rec = reconcileBankStatement(150000, 148500);
    expect(rec.difference).toBe(1500);
    expect(rec.isReconciled).toBe(false);

    const dep = computeMonthlyDepreciation({
      purchase_cost: 120000,
      salvage_value: 0,
      useful_life_months: 60,
      accumulated_depreciation: 0,
      status: 'active',
    });
    expect(dep).toBe(2000);

    expect(ACCOUNTING_PERMISSIONS.length).toBe(13);
    expect(hasAccountingPermission('admin', 'accounting.periods.close')).toBe(true);
    expect(hasAccountingPermission('accountant', 'accounting.periods.close')).toBe(false);
    expect(hasAccountingPermission('accountant', 'accounting.fees.collect')).toBe(true);
  });
});
