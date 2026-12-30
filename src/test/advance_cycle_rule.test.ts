import { describe, expect, it } from 'vitest';
import {
  getSuggestedChallanCycle,
  getUpcomingChallanCycles,
} from '@/lib/finance/launchConfig';

describe('25th-of-Month Advance Challan Cycle Rule', () => {
  it('returns Jan 2027 with isAdvanceWindow: true on 2026-12-30 (pre-launch advance print window)', () => {
    const cycle = getSuggestedChallanCycle(null, new Date(2026, 11, 30, 10, 0, 0));
    expect(cycle).toEqual({
      month: 'January',
      monthNumber: 1,
      monthIndex: 0,
      year: '2027',
      yearNumber: 2027,
      isAdvanceWindow: true,
    });
  });

  it('returns Jan 2027 with isAdvanceWindow: false on 2027-01-10', () => {
    const cycle = getSuggestedChallanCycle(null, new Date(2027, 0, 10, 10, 0, 0));
    expect(cycle).toEqual({
      month: 'January',
      monthNumber: 1,
      monthIndex: 0,
      year: '2027',
      yearNumber: 2027,
      isAdvanceWindow: false,
    });
  });

  it('advances to Feb 2027 with isAdvanceWindow: true on 2027-01-25', () => {
    const cycle = getSuggestedChallanCycle(null, new Date(2027, 0, 25, 10, 0, 0));
    expect(cycle).toEqual({
      month: 'February',
      monthNumber: 2,
      monthIndex: 1,
      year: '2027',
      yearNumber: 2027,
      isAdvanceWindow: true,
    });
  });

  it('rolls over from Dec 25 2027 to Jan 2028 with isAdvanceWindow: true', () => {
    const cycle = getSuggestedChallanCycle(null, new Date(2027, 11, 25, 10, 0, 0));
    expect(cycle).toEqual({
      month: 'January',
      monthNumber: 1,
      monthIndex: 0,
      year: '2028',
      yearNumber: 2028,
      isAdvanceWindow: true,
    });
  });

  it('returns upcoming cycle labels [Jan 2027, Feb 2027, Mar 2027] on 2026-12-30', () => {
    const upcoming = getUpcomingChallanCycles(null, 3, new Date(2026, 11, 30, 10, 0, 0));
    expect(upcoming.map((c) => c.label)).toEqual(['Jan 2027', 'Feb 2027', 'Mar 2027']);
    expect(upcoming[0].month).toBe('January');
    expect(upcoming[0].year).toBe('2027');
    expect(upcoming[1].month).toBe('February');
    expect(upcoming[2].month).toBe('March');
  });
});
