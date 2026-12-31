import { describe, it, expect, beforeEach } from 'vitest';
import {
  generateAtomicVoucherNo,
  parseSignedPaymentAmount,
  reconcileFeeTotals,
  resolveReceivedAmount,
  roundMoney,
  sanitizeMoney,
} from '@/lib/financeEngine';
import { buildDefaultCoa } from '@/lib/accounting/ledgerEngine';
import {
  completeBankReconciliation,
  fetchAccountingBundle,
  postJournalEntry,
  reverseJournalEntry,
  runMonthlyPayroll,
} from '@/lib/accounting/erpService';
import type { FeeRecord } from '@/types';

const TENANT_ID = 'bls-esakhel-main';

function makeFee(overrides: Partial<FeeRecord>): FeeRecord {
  return {
    id: 'fee-1',
    studentId: 'stu-1',
    studentName: 'Test Student',
    classId: 'cls-1',
    className: 'Class 1 A',
    month: 'January',
    year: '2026',
    totalFee: 5000,
    paid: 0,
    balance: 5000,
    status: 'pending',
    dueDate: '2026-01-10',
    payments: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('P1 Financial & Accounting Integrity Repairs (Lane B)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('H-04: generates unique -rN idempotency keys across 2nd+ delete->restore cycles and re-posts cleanly to GL', async () => {
    const bundle0 = await fetchAccountingBundle(TENANT_ID);
    const cashAcc = bundle0.accounts.find((a) => a.code === '1110')!;
    const tuitionAcc = bundle0.accounts.find((a) => a.code === '4100')!;

    const feeId = 'feeH04';
    const paymentId = 'payH04';

    const computeNextRestoreKey = async (base: string): Promise<string> => {
      const b = await fetchAccountingBundle(TENANT_ID);
      const existingKeys = new Set(
        b.journalEntries.map((je) => je.idempotency_key).filter((k): k is string => Boolean(k))
      );
      let seq = b.journalEntries.filter(
        (je) =>
          je.source_id === feeId &&
          (je.source_type === 'fee_payment' ||
            je.source_type === 'fee_advance' ||
            je.source_type === 'fee_advance_applied') &&
          je.status === 'reversed'
      ).length;
      let candidate = `${base}-r${seq}`;
      while (existingKeys.has(candidate)) {
        seq += 1;
        candidate = `${base}-r${seq}`;
      }
      return candidate;
    };

    // Original post -> soft delete (reverse)
    const origJe = await postJournalEntry(TENANT_ID, {
      entryDate: '2026-01-10',
      sourceType: 'fee_payment',
      sourceId: feeId,
      description: 'Original fee receipt',
      idempotencyKey: `op-fee-${paymentId}-${feeId}`,
      createdBy: 'ACC001',
      lines: [
        { account_id: cashAcc.id, debit: 5000, credit: 0 },
        { account_id: tuitionAcc.id, debit: 0, credit: 5000 },
      ],
    });
    await reverseJournalEntry(TENANT_ID, origJe.id, 'ACC001', '1st soft delete');

    // 1st restore
    const restoreKey1 = await computeNextRestoreKey(`op-fee-restore-${paymentId}-${feeId}`);
    expect(restoreKey1).toBe(`op-fee-restore-${paymentId}-${feeId}-r1`);
    expect(restoreKey1).toMatch(/^op-fee-restore-[^-]+-.+$/);
    const restoreJe1 = await postJournalEntry(TENANT_ID, {
      entryDate: '2026-01-10',
      sourceType: 'fee_payment',
      sourceId: feeId,
      description: '1st restore fee receipt',
      idempotencyKey: restoreKey1,
      createdBy: 'ACC001',
      lines: [
        { account_id: cashAcc.id, debit: 5000, credit: 0 },
        { account_id: tuitionAcc.id, debit: 0, credit: 5000 },
      ],
    });
    expect(restoreJe1.id).not.toBe(origJe.id);

    // 2nd soft delete -> 2nd restore
    await reverseJournalEntry(TENANT_ID, restoreJe1.id, 'ACC001', '2nd soft delete');
    const restoreKey2 = await computeNextRestoreKey(`op-fee-restore-${paymentId}-${feeId}`);
    expect(restoreKey2).toBe(`op-fee-restore-${paymentId}-${feeId}-r2`);
    expect(restoreKey2).not.toBe(restoreKey1);
    expect(restoreKey2).toMatch(/^op-fee-restore-[^-]+-.+$/);

    const restoreJe2 = await postJournalEntry(TENANT_ID, {
      entryDate: '2026-01-10',
      sourceType: 'fee_payment',
      sourceId: feeId,
      description: '2nd restore fee receipt',
      idempotencyKey: restoreKey2,
      createdBy: 'ACC001',
      lines: [
        { account_id: cashAcc.id, debit: 5000, credit: 0 },
        { account_id: tuitionAcc.id, debit: 0, credit: 5000 },
      ],
    });
    expect(restoreJe2.id).not.toBe(restoreJe1.id);
    expect(restoreJe2.deduplicated).toBeFalsy();
    const afterRestore2 = await fetchAccountingBundle(TENANT_ID);
    const postedRestore2 = afterRestore2.journalEntries.find((je) => je.id === restoreJe2.id);
    expect(postedRestore2?.status).toBe('posted');
    expect(postedRestore2?.idempotency_key).toBe(restoreKey2);
  });

  it('H-06: preserves signed negative refund entries in daily inflow calculation', () => {
    const payments = [
      { amount: 5000 },
      { amount: -1500 },
      { amount: Number.NaN },
    ];
    const signedNet = payments.reduce(
      (sum, p) => roundMoney(sum + parseSignedPaymentAmount(p.amount)),
      0
    );
    expect(signedNet).toBe(3500);
    expect(parseSignedPaymentAmount(-1500)).toBe(-1500);
  });

  it('H-07: derives paid & balance from resolveReceivedAmount matching reconcileFeeTotals even with stale stored fields', () => {
    const feeWithStaleFields = makeFee({
      id: 'fee-stale',
      totalFee: 5000,
      paid: 5000, // stale stored paid
      balance: 0, // stale stored balance
      status: 'partial',
      payments: [
        {
          id: 'p1',
          amount: 5000,
          date: '2026-01-05T10:00:00.000Z',
          method: 'cash',
          receiptNo: 'REC-1',
          receivedBy: 'ACC001',
        },
        {
          id: 'p2',
          amount: -2000,
          date: '2026-01-06T10:00:00.000Z',
          method: 'cash',
          receiptNo: 'REF-1',
          receivedBy: 'ACC001',
        },
      ],
    });

    const totalFee = roundMoney(sanitizeMoney(feeWithStaleFields.totalFee));
    const derivedPaid = roundMoney(Math.min(totalFee, resolveReceivedAmount(feeWithStaleFields)));
    const derivedBalance = Math.max(0, roundMoney(totalFee - derivedPaid));
    const reconciled = reconcileFeeTotals([feeWithStaleFields]);

    expect(derivedPaid).toBe(3000);
    expect(derivedBalance).toBe(2000);
    expect(reconciled.totalCollected).toBe(derivedPaid);
    expect(reconciled.totalPending).toBe(derivedBalance);
    expect(reconciled.variance).toBe(0);
  });

  it('M-01: seeds 1150 Staff Salary Advances and 2140 Payroll Deductions Clearing and routes payroll credits cleanly', async () => {
    const coa = buildDefaultCoa(TENANT_ID);
    const advAcc = coa.find((a) => a.code === '1150');
    const dedAcc = coa.find((a) => a.code === '2140');
    const apAcc = coa.find((a) => a.code === '2130');
    const salPayAcc = coa.find((a) => a.code === '2110');
    const salExpAcc = coa.find((a) => a.code === '5100');

    expect(advAcc).toBeDefined();
    expect(advAcc?.account_type).toBe('asset');
    expect(advAcc?.normal_balance).toBe('debit');

    expect(dedAcc).toBeDefined();
    expect(dedAcc?.account_type).toBe('liability');
    expect(dedAcc?.normal_balance).toBe('credit');

    // Preserve all 21 original codes + 2 new = 23
    expect(coa.length).toBe(23);

    const run = await runMonthlyPayroll(TENANT_ID, {
      payrollMonth: 'January 2027',
      runDate: '2027-01-28',
      createdBy: 'ACC001',
      items: [
        {
          employeeId: 'emp-1',
          employeeName: 'Sir Imran',
          employeeRole: 'teacher',
          basicSalary: 50000,
          allowances: 5000,
          deductions: 3000,
          advanceRecovery: 7000,
        },
      ],
    });

    expect(run.total_gross).toBe(55000);
    expect(run.total_deductions).toBe(10000);
    expect(run.total_net).toBe(45000);

    const bundle = await fetchAccountingBundle(TENANT_ID);
    const lines = bundle.journalLines.filter((l) => l.journal_entry_id === run.journal_entry_id);
    const sumDebit = roundMoney(lines.reduce((s, l) => s + l.debit, 0));
    const sumCredit = roundMoney(lines.reduce((s, l) => s + l.credit, 0));
    expect(sumDebit).toBe(55000);
    expect(sumCredit).toBe(55000);

    expect(lines.find((l) => l.account_id === salExpAcc!.id)?.debit).toBe(55000);
    expect(lines.find((l) => l.account_id === salPayAcc!.id)?.credit).toBe(45000);
    expect(lines.find((l) => l.account_id === advAcc!.id)?.credit).toBe(7000);
    expect(lines.find((l) => l.account_id === dedAcc!.id)?.credit).toBe(3000);
    // Vendor AP (2130) is never polluted by payroll deductions
    expect(lines.find((l) => l.account_id === apAcc!.id)).toBeUndefined();
  });

  it('M-07: writes draft (not discrepancy) to localStorage bank reconciliation cache when difference exists', async () => {
    const recWithDiff = await completeBankReconciliation(TENANT_ID, {
      bankAccountId: 'bank-1',
      statementDate: '2026-01-31',
      statementEndingBalance: 120000,
      bookBalance: 118500,
      reconciledTransactionIds: [],
      reconciledBy: 'ACC001',
    });
    expect(recWithDiff.status).toBe('draft');
    expect(recWithDiff.difference).toBe(1500);

    const recBalanced = await completeBankReconciliation(TENANT_ID, {
      bankAccountId: 'bank-1',
      statementDate: '2026-02-28',
      statementEndingBalance: 125000,
      bookBalance: 125000,
      reconciledTransactionIds: [],
      reconciledBy: 'ACC001',
    });
    expect(recBalanced.status).toBe('completed');
    expect(recBalanced.difference).toBe(0);
  });

  it('M-28: accepts BLS-ANN, BLS-ADM, BLS-OTH, and BLS-ARR prefixes in generateAtomicVoucherNo', () => {
    const prefixes = ['BLS-ANN', 'BLS-ADM', 'BLS-OTH', 'BLS-ARR'] as const;
    const year = new Date().getFullYear();
    for (const [idx, prefix] of prefixes.entries()) {
      const voucher = generateAtomicVoucherNo(prefix, idx);
      expect(voucher.startsWith(`${prefix}-${year}-${String(idx + 1).padStart(4, '0')}-`)).toBe(true);
    }
  });
});
