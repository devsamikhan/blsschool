import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FINANCE_LAUNCH_CONFIG,
  filterExpensesByLaunch,
  filterFeeRecordsByLaunch,
  formatScheduledChargeStatus,
  getEffectiveBillingCycle,
  getFinanceLaunchConfig,
  isAnnualChargeActiveForCycle,
  isDateOnOrAfterLaunch,
  isExpenseOnOrAfterLaunch,
  isFeeRecordOnOrAfterLaunch,
  isOtherChargeActiveForCycle,
  purgePreLaunchFinancialCachesOnce,
} from '@/lib/finance/launchConfig';
import { filterBundleByLaunch, type ErpAccountingBundle } from '@/lib/accounting/erpService';
import { reactiveStore } from '@/lib/reactiveStore';

describe('January 2027 Official Financial Launch & Optional Charge Scheduler', () => {
  it('defaults to January 1, 2027 with Annual & Other charges strictly INACTIVE', () => {
    const config = getFinanceLaunchConfig(null);
    expect(config.launchStartDate).toBe('2027-01-01');
    expect(config.startMonth).toBe(1);
    expect(config.startYear).toBe(2027);
    expect(config.annualCharges.enabled).toBe(false);
    expect(config.annualCharges.collectionMonth).toBeNull();
    expect(config.otherCharges.enabled).toBe(false);
    expect(config.otherCharges.collectionMonth).toBeNull();
    expect(formatScheduledChargeStatus(config.annualCharges)).toBe('Inactive');
    expect(formatScheduledChargeStatus(config.otherCharges)).toBe('Inactive');
  });

  it('clamps effective billing cycle forward to January 2027 when clock is in December 2026', () => {
    const dec2026 = new Date('2026-12-25T10:00:00+05:00');
    const cycle = getEffectiveBillingCycle(null, dec2026);
    expect(cycle.month).toBe('January');
    expect(cycle.monthNumber).toBe(1);
    expect(cycle.monthIndex).toBe(0);
    expect(cycle.year).toBe('2027');
    expect(cycle.yearNumber).toBe(2027);

    const mar2027 = new Date('2027-03-10T10:00:00+05:00');
    const marCycle = getEffectiveBillingCycle(null, mar2027);
    expect(marCycle.month).toBe('March');
    expect(marCycle.year).toBe('2027');
  });

  it('excludes all 2026 and older fee records while including January 2027 onward', () => {
    expect(
      isFeeRecordOnOrAfterLaunch({ month: 'December', year: '2026', dueDate: '2026-12-08' })
    ).toBe(false);
    expect(
      isFeeRecordOnOrAfterLaunch({ month: 'Advance Credit', year: '2026', createdAt: '2026-12-24T00:00:00Z' })
    ).toBe(false);
    expect(
      isFeeRecordOnOrAfterLaunch({ month: 'January', year: '2027', dueDate: '2027-01-08' })
    ).toBe(true);
    expect(
      isFeeRecordOnOrAfterLaunch({ month: 'Feb', year: '2027' })
    ).toBe(true);
    expect(
      isFeeRecordOnOrAfterLaunch({ month: 'Advance Credit', year: '2027', createdAt: '2027-01-02T00:00:00Z' })
    ).toBe(true);
  });

  it('excludes pre-2027 expenses and accepts expenses from 2027-01-01 onward', () => {
    expect(isDateOnOrAfterLaunch('2026-12-31')).toBe(false);
    expect(isDateOnOrAfterLaunch('2027-01-01')).toBe(true);
    expect(isExpenseOnOrAfterLaunch({ date: '2026-12-17' })).toBe(false);
    expect(isExpenseOnOrAfterLaunch({ date: '2027-01-01' })).toBe(true);
    expect(isExpenseOnOrAfterLaunch({ createdAt: '2026-12-20T09:00:00Z' })).toBe(false);
    expect(isExpenseOnOrAfterLaunch({ createdAt: '2027-01-05T09:00:00Z' })).toBe(true);
  });

  it('keeps Annual & Other charges inactive in January and activates only for the scheduled month', () => {
    expect(
      isAnnualChargeActiveForCycle(DEFAULT_FINANCE_LAUNCH_CONFIG, 'January', 2027)
    ).toBe(false);
    expect(
      isOtherChargeActiveForCycle(DEFAULT_FINANCE_LAUNCH_CONFIG, 'January', 2027)
    ).toBe(false);

    const febAnnualConfig = getFinanceLaunchConfig({
      metadata: {
        financeLaunch: {
          launchStartDate: '2027-01-01',
          startMonth: 1,
          startYear: 2027,
          annualCharges: { enabled: true, collectionMonth: 2, collectionYear: 2027 },
          otherCharges: { enabled: true, collectionMonth: 3, collectionYear: 2027 },
        },
      },
    });

    expect(isAnnualChargeActiveForCycle(febAnnualConfig, 'January', 2027)).toBe(false);
    expect(isAnnualChargeActiveForCycle(febAnnualConfig, 'February', 2027)).toBe(true);
    expect(isAnnualChargeActiveForCycle(febAnnualConfig, 'March', 2027)).toBe(false);
    expect(formatScheduledChargeStatus(febAnnualConfig.annualCharges)).toBe('Scheduled: Feb 2027');

    expect(isOtherChargeActiveForCycle(febAnnualConfig, 'January', 2027)).toBe(false);
    expect(isOtherChargeActiveForCycle(febAnnualConfig, 'February', 2027)).toBe(false);
    expect(isOtherChargeActiveForCycle(febAnnualConfig, 'March', 2027)).toBe(true);
    expect(formatScheduledChargeStatus(febAnnualConfig.otherCharges)).toBe('Scheduled: Mar 2027');
  });

  it('allows any-month billing when enabled with collectionMonth = null', () => {
    const anyMonthConfig = getFinanceLaunchConfig({
      metadata: {
        financeLaunch: {
          launchStartDate: '2027-01-01',
          startMonth: 1,
          startYear: 2027,
          annualCharges: { enabled: true, collectionMonth: null, collectionYear: 2027 },
        },
      },
    });
    expect(isAnnualChargeActiveForCycle(anyMonthConfig, 'February', 2027)).toBe(true);
    expect(isAnnualChargeActiveForCycle(anyMonthConfig, 'April', 2027)).toBe(true);
    expect(isAnnualChargeActiveForCycle(anyMonthConfig, 'February', 2028)).toBe(false);
    expect(formatScheduledChargeStatus(anyMonthConfig.annualCharges)).toBe('Active (2027)');
  });

  it('keeps Dec 2026-created Advance Credit targeting 2027 visible while filtering out regular Dec 2026 fees (BUG-011)', () => {
    // Explicit targetMonth/targetYear = Feb 2027 even when year=2026 & createdAt=Dec 2026
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'Advance Credit',
        year: '2026',
        targetMonth: 'February',
        targetYear: '2027',
        createdAt: '2026-12-25T09:00:00Z',
        voucherNo: 'BLS-ADV-0001',
      })
    ).toBe(true);

    // Advance Fee collected in Dec 2026 targeting Jan 2027 (year=2027, createdAt=Dec 2026)
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'Advance Credit',
        year: '2027',
        targetMonth: 'January',
        targetYear: '2027',
        createdAt: '2026-12-25T10:00:00Z',
        description: 'Advance Fee for January 2027',
      })
    ).toBe(true);

    // Legacy Advance Fee with cycle only in description (numeric or month name)
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'Advance Credit',
        year: '2026',
        description: 'Advance Wallet Credit from overpayment on BLS-REC-0001 (February 2027)',
        createdAt: '2026-12-25T10:00:00Z',
      })
    ).toBe(true);

    // Numeric targetMonth support
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'Advance Credit',
        year: '2026',
        targetMonth: '2' as unknown as string,
        targetYear: '2027',
        createdAt: '2026-12-25T10:00:00Z',
      })
    ).toBe(true);

    // Advance Credit targeting Dec 2026 (pre-launch) MUST remain filtered out
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'Advance Credit',
        year: '2026',
        targetMonth: 'December',
        targetYear: '2026',
        createdAt: '2026-12-10T10:00:00Z',
      })
    ).toBe(false);

    // Regular Dec 2026 tuition fee (no 2027 target) MUST remain filtered out
    expect(
      isFeeRecordOnOrAfterLaunch({
        month: 'December',
        year: '2026',
        dueDate: '2026-12-08',
        createdAt: '2026-12-01T10:00:00Z',
      })
    ).toBe(false);
  });

  it('purgePreLaunchFinancialCachesOnce preserves Dec 2026 Advance Credit targeting Feb 2027 and purges regular Dec 2026 fee (BUG-011)', () => {
    const tid = 'bls-test-purge-advance-2027';
    window.localStorage.clear();
    const adv2027 = {
      id: 'adv-dec26-for-feb27',
      month: 'Advance Credit',
      year: '2026',
      targetMonth: 'February',
      targetYear: '2027',
      totalFee: 500,
      paid: 500,
      balance: 0,
      status: 'paid',
      voucherNo: 'BLS-ADV-0500',
      createdAt: '2026-12-25T09:00:00Z',
    };
    const dec2026Regular = {
      id: 'tuition-dec26',
      month: 'December',
      year: '2026',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
      dueDate: '2026-12-08',
      createdAt: '2026-12-01T09:00:00Z',
    };
    window.localStorage.setItem(
      `bls_device_${tid}_feeRecords`,
      JSON.stringify([dec2026Regular, adv2027])
    );
    window.localStorage.setItem(
      `bls_supabase_outbox_v1_${tid}`,
      JSON.stringify([
        { resource: 'feeRecords', payload: dec2026Regular },
        { resource: 'feeRecords', payload: adv2027 },
      ])
    );

    const ran = purgePreLaunchFinancialCachesOnce(tid, DEFAULT_FINANCE_LAUNCH_CONFIG);
    expect(ran).toBe(true);
    expect(
      JSON.parse(window.localStorage.getItem(`bls_device_${tid}_feeRecords`) || '[]').map(
        (r: { id: string }) => r.id
      )
    ).toEqual(['adv-dec26-for-feb27']);
    expect(
      JSON.parse(window.localStorage.getItem(`bls_supabase_outbox_v1_${tid}`) || '[]').map(
        (e: { payload: { id: string } }) => e.payload.id
      )
    ).toEqual(['adv-dec26-for-feb27']);
    window.localStorage.clear();
  });

  it('purgePreLaunchFinancialCachesOnce removes pre-2027 finance cache & outbox while keeping users/classes intact', () => {
    const tid = 'bls-test-purge-2027';
    window.localStorage.clear();
    window.localStorage.setItem(
      `bls_device_${tid}_users`,
      JSON.stringify([{ id: 'u1', name: 'Ali' }])
    );
    window.localStorage.setItem(
      `bls_device_${tid}_classes`,
      JSON.stringify([{ id: 'c1', name: 'Class 1' }])
    );
    window.localStorage.setItem(
      `bls_device_${tid}_feeRecords`,
      JSON.stringify([
        { id: 'f26', month: 'December', year: '2026', totalFee: 2500 },
        { id: 'f27', month: 'January', year: '2027', totalFee: 2500 },
      ])
    );
    window.localStorage.setItem(
      `bls_device_${tid}_expenses`,
      JSON.stringify([
        { id: 'e26', date: '2026-12-17', amount: 500 },
        { id: 'e27', date: '2027-01-03', amount: 700 },
      ])
    );
    window.localStorage.setItem(
      `bls_device_${tid}_parentNotifications`,
      JSON.stringify([
        { id: 'n-fee-26', type: 'fee', createdAt: '2026-12-20T00:00:00Z' },
        { id: 'n-gen-26', type: 'general', createdAt: '2026-12-20T00:00:00Z' },
      ])
    );
    window.localStorage.setItem(`bls_erp_cache_${tid}`, JSON.stringify({ journalEntries: [{ id: 'je-old' }] }));
    window.localStorage.setItem(
      `bls_supabase_outbox_v1_${tid}`,
      JSON.stringify([
        { resource: 'feeRecords', payload: { id: 'f26', month: 'December', year: '2026' } },
        { resource: 'expenses', payload: { id: 'e26', date: '2026-12-17' } },
        { resource: 'users', payload: { id: 'u1', name: 'Ali' } },
      ])
    );

    const ran = purgePreLaunchFinancialCachesOnce(tid, DEFAULT_FINANCE_LAUNCH_CONFIG);
    expect(ran).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(`bls_device_${tid}_users`) || '[]')).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(`bls_device_${tid}_classes`) || '[]')).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(`bls_device_${tid}_feeRecords`) || '[]').map((r: { id: string }) => r.id)).toEqual(['f27']);
    expect(JSON.parse(window.localStorage.getItem(`bls_device_${tid}_expenses`) || '[]').map((r: { id: string }) => r.id)).toEqual(['e27']);
    expect(JSON.parse(window.localStorage.getItem(`bls_device_${tid}_parentNotifications`) || '[]').map((r: { id: string }) => r.id)).toEqual(['n-gen-26']);
    expect(window.localStorage.getItem(`bls_erp_cache_${tid}`)).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(`bls_supabase_outbox_v1_${tid}`) || '[]').map((e: { resource: string }) => e.resource)).toEqual(['users']);

    // Idempotent second run does nothing
    expect(purgePreLaunchFinancialCachesOnce(tid, DEFAULT_FINANCE_LAUNCH_CONFIG)).toBe(false);
    window.localStorage.clear();
  });

  it('filterBundleByLaunch preserves Dec 2026 advance JEs/payments targeting 2027 while excluding regular Dec 2026 entries (BUG-011)', () => {
    const tid = 'bls-test-erp-adv-2027';
    window.localStorage.clear();
    reactiveStore.setCollection(
      'feeRecords',
      [
        {
          id: 'op-adv-2027',
          tenantId: tid,
          studentId: 'stu-1',
          studentName: 'Ali',
          classId: 'c1',
          className: 'Class 1',
          feeType: 'monthly',
          baseFee: 500,
          totalFee: 500,
          paid: 500,
          balance: 0,
          dueDate: '2026-12-25',
          status: 'paid',
          month: 'Advance Credit',
          year: '2026',
          targetMonth: 'February',
          targetYear: '2027',
          voucherNo: 'BLS-ADV-0500',
          description: 'Advance Wallet Credit from overpayment on BLS-REC-0001 (February 2027)',
          payments: [],
          createdAt: '2026-12-25T10:00:00Z',
        },
      ],
      tid
    );

    const bundle = {
      settings: null,
      fiscalYears: [],
      periods: [],
      accounts: [{ id: 'coa-2120', code: '2120', name: 'Student Advances', account_type: 'liability' }],
      journalEntries: [
        {
          id: 'je-dec26-regular',
          entry_date: '2026-12-10',
          source_type: 'fee_payment',
          source_id: 'op-dec26-reg',
          description: 'Fee Collection BLS-REC-0099 - Ali (December 2026)',
          reference: 'BLS-REC-0099',
          created_at: '2026-12-10T10:00:00Z',
        },
        {
          id: 'je-dec26-adv-linked',
          entry_date: '2026-12-25',
          source_type: 'fee_advance',
          source_id: 'op-adv-2027',
          description: 'Fee Collection BLS-ADV-0500 - Ali (Advance Credit 2026)',
          reference: 'BLS-ADV-0500',
          created_at: '2026-12-25T10:00:00Z',
        },
        {
          id: 'je-dec26-adv-text',
          entry_date: '2026-12-25',
          source_type: 'fee_advance',
          source_id: 'other-adv-id',
          description: 'Fee Payment RCP-00001 - Ali (February 2027 Advance)',
          reference: 'RCP-00001',
          created_at: '2026-12-25T11:00:00Z',
        },
      ],
      journalLines: [
        { id: 'jl-1', journal_entry_id: 'je-dec26-regular', account_id: 'coa-1110', debit: 2500, credit: 0 },
        { id: 'jl-2', journal_entry_id: 'je-dec26-adv-linked', account_id: 'coa-2120', debit: 0, credit: 500 },
        { id: 'jl-3', journal_entry_id: 'je-dec26-adv-text', account_id: 'coa-2120', debit: 0, credit: 1000 },
      ],
      feeStructures: [],
      feeInvoices: [],
      feeInvoiceItems: [],
      payments: [
        {
          id: 'pay-dec26-reg',
          payment_date: '2026-12-10',
          amount: 2500,
          unallocated_amount: 0,
          reference: 'BLS-REC-0099',
          journal_entry_id: 'je-dec26-regular',
          created_at: '2026-12-10T10:00:00Z',
        },
        {
          id: 'pay-dec26-adv',
          payment_date: '2026-12-25',
          amount: 500,
          unallocated_amount: 500,
          reference: 'BLS-ADV-0500',
          journal_entry_id: 'je-dec26-adv-linked',
          created_at: '2026-12-25T10:00:00Z',
        },
      ],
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
    } as unknown as ErpAccountingBundle;

    const filtered = filterBundleByLaunch(tid, bundle);
    expect(filtered.journalEntries.map((je) => je.id)).toEqual([
      'je-dec26-adv-linked',
      'je-dec26-adv-text',
    ]);
    expect(filtered.journalLines.map((jl) => jl.id)).toEqual(['jl-2', 'jl-3']);
    expect(filtered.payments.map((p) => p.id)).toEqual(['pay-dec26-adv']);
    window.localStorage.clear();
  });

  it('filterFeeRecordsByLaunch and filterExpensesByLaunch accept config, tenant, or null and preserve 2027+ advances', () => {
    const fees = [
      { id: 'dec-reg', month: 'December', year: '2026', dueDate: '2026-12-08', totalFee: 6000, balance: 5500 },
      {
        id: 'dec-adv-27',
        month: 'Advance Credit',
        year: '2026',
        targetMonth: 'February',
        targetYear: '2027',
        createdAt: '2026-12-25T09:00:00Z',
        totalFee: 500,
        balance: 0,
      },
      { id: 'jan-27', month: 'January', year: '2027', dueDate: '2027-01-08', totalFee: 2500, balance: 0 },
    ];

    expect(filterFeeRecordsByLaunch(fees, null).map((f) => f.id)).toEqual(['dec-adv-27', 'jan-27']);
    expect(filterFeeRecordsByLaunch(fees, DEFAULT_FINANCE_LAUNCH_CONFIG).map((f) => f.id)).toEqual([
      'dec-adv-27',
      'jan-27',
    ]);

    const febTenant = {
      metadata: {
        financeLaunch: {
          launchStartDate: '2027-02-01',
          startMonth: 2,
          startYear: 2027,
        },
      },
    };
    expect(filterFeeRecordsByLaunch(fees, febTenant).map((f) => f.id)).toEqual(['dec-adv-27']);

    const expenses = [
      { id: 'exp-dec', date: '2026-12-31' },
      { id: 'exp-jan', date: '2027-01-01' },
      { id: 'exp-feb', date: '2027-02-05' },
    ];
    expect(filterExpensesByLaunch(expenses).map((e) => e.id)).toEqual(['exp-jan', 'exp-feb']);
    expect(filterExpensesByLaunch(expenses, febTenant).map((e) => e.id)).toEqual(['exp-feb']);
    expect(filterFeeRecordsByLaunch(null)).toEqual([]);
    expect(filterExpensesByLaunch(undefined)).toEqual([]);
  });
});
