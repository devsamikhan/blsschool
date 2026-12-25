import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FINANCE_LAUNCH_CONFIG,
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
});
