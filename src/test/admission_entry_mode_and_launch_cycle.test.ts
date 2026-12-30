import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactiveStore } from '@/lib/reactiveStore';
import { admitStudentWithInitialFees } from '@/lib/DataManager';
import { DEFAULT_TENANT_ID } from '@/lib/saas/tenantManager';

describe('Admission Entry Mode & Launch-Aware Billing Cycle (Jan 2027)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    reactiveStore.setCollection('users', []);
    reactiveStore.setCollection('feeRecords', []);
    reactiveStore.setCollection('expenses', []);
    reactiveStore.setCollection('classes', [
      {
        id: 'cls-1',
        tenantId: DEFAULT_TENANT_ID,
        name: '1st',
        section: 'A',
        defaultMonthlyFee: 2500,
        defaultAdmissionFee: 2000,
        defaultAnnualCharges: 1500,
        defaultOtherCharges: 500,
        createdAt: '2026-12-01T00:00:00.000Z',
      } as any,
    ]);
    reactiveStore.setCollection('saasTenants', [
      {
        id: DEFAULT_TENANT_ID,
        schoolName: 'BLS Essakhel',
        status: 'active',
        metadata: {
          financeLaunch: {
            startYear: 2027,
            startMonth: 1,
            launchStartDate: '2027-01-01',
            annualCharges: { enabled: false, collectionYear: 2027, collectionMonth: null },
            otherCharges: { enabled: false, collectionYear: 2027, collectionMonth: null, label: 'Other Charges' },
          },
        },
      } as any,
    ]);
  });

  it('pre-launch (2026-12-27) Existing Student defaults to profile only (0 challans, 0 payments, 0 expenses; monthlyFee saved on student)', async () => {
    const res = await admitStudentWithInitialFees({
      name: '[QA] Existing Student',
      fatherName: 'Father One',
      classId: 'cls-1',
      phone: '03001112233',
      bFormNumber: '38301-1000001-1',
      admissionDate: '2026-12-27',
      admissionEntryMode: 'existing',
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 500,
      initialFeeCollected: 2500,
      createParentAccount: false,
    });

    expect(res.student.admissionDate?.startsWith('2026-12-27')).toBe(true);
    expect(res.student.monthlyFee).toBe(2500);
    expect(res.student.admissionFee).toBe(0);
    expect(res.student.annualCharges).toBe(0);
    expect(res.student.otherCharges).toBe(0);
    expect(res.feeRecords).toHaveLength(0);
    expect(res.feeRecord).toBeNull();
    expect(res.initialVoucherNo).toBeNull();

    const storedFees = reactiveStore.getCollection<any>('feeRecords', DEFAULT_TENANT_ID);
    const totalPayments = storedFees.reduce((sum, f) => sum + (f.payments?.length || 0), 0);
    const storedExpenses = reactiveStore.getCollection<any>('expenses', DEFAULT_TENANT_ID);
    expect(storedFees).toHaveLength(0);
    expect(totalPayments).toBe(0);
    expect(storedExpenses).toHaveLength(0);
  });

  it('pre-launch Existing Student with explicit skipInitialMonthlyChallan: false opts in to 1 monthly challan (January 2027)', async () => {
    const res = await admitStudentWithInitialFees({
      name: '[QA] Existing OptIn',
      fatherName: 'Father Two',
      classId: 'cls-1',
      phone: '03001112244',
      bFormNumber: '38301-1000002-2',
      admissionDate: '2026-12-27',
      admissionEntryMode: 'existing',
      skipInitialMonthlyChallan: false,
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 500,
      createParentAccount: false,
    });

    expect(res.student.admissionDate?.startsWith('2026-12-27')).toBe(true);
    expect(res.student.admissionFee).toBe(0);
    expect(res.student.annualCharges).toBe(0);
    expect(res.student.otherCharges).toBe(0);
    expect(res.feeRecords).toHaveLength(1);
    expect(res.feeRecords[0].feeType).toBe('monthly');
    expect(res.feeRecords[0].month).toBe('January');
    expect(res.feeRecords[0].year).toBe('2027');
    expect(res.feeRecords[0].totalFee).toBe(2500);
    expect(res.feeRecords[0].dueDate).toBe('2027-01-08');
  });

  it('pre-launch Existing Student with skipInitialMonthlyChallan: true saves profile only (0 vouchers, 0 payments, 0 expenses)', async () => {
    const res = await admitStudentWithInitialFees({
      name: '[QA] Profile Only',
      fatherName: 'Father Two B',
      classId: 'cls-1',
      phone: '03001112245',
      bFormNumber: '38301-1000012-2',
      admissionDate: '2026-12-27',
      admissionEntryMode: 'existing',
      skipInitialMonthlyChallan: true,
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 500,
      initialFeeCollected: 2500,
      createParentAccount: false,
    });

    expect(res.student.monthlyFee).toBe(2500);
    expect(res.feeRecords).toHaveLength(0);
    expect(res.feeRecord).toBeNull();
    expect(res.initialVoucherNo).toBeNull();
    const storedFees = reactiveStore.getCollection<any>('feeRecords', DEFAULT_TENANT_ID);
    const totalPayments = storedFees.reduce((sum, f) => sum + (f.payments?.length || 0), 0);
    const storedExpenses = reactiveStore.getCollection<any>('expenses', DEFAULT_TENANT_ID);
    expect(storedFees).toHaveLength(0);
    expect(totalPayments).toBe(0);
    expect(storedExpenses).toHaveLength(0);
  });

  it('pre-launch (2026-12-27) New Admission bills Admission + Annual + Monthly strictly for January 2027', async () => {
    const res = await admitStudentWithInitialFees({
      name: '[QA] Fresh Student PreLaunch',
      fatherName: 'Father Three',
      classId: 'cls-1',
      phone: '03001112255',
      bFormNumber: '3830110000033', // Undashed 13 digits — verifies auto-formatting!
      admissionDate: '2026-12-27',
      admissionEntryMode: 'new',
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 0,
      createParentAccount: false,
    });

    expect(res.student.admissionDate?.startsWith('2026-12-27')).toBe(true);
    expect(res.student.bFormNumber).toBe('38301-1000003-3');
    expect(res.feeRecords.map((f) => f.feeType).sort()).toEqual(['admission', 'annual', 'monthly']);
    for (const rec of res.feeRecords) {
      expect(rec.month).toBe('January');
      expect(rec.year).toBe('2027');
      expect(rec.dueDate).toBe('2027-01-08');
    }
  });

  it('post-launch (2027-02-10) New Admission bills February 2027 & post-launch Existing defaults to 0 challans (opt-in false bills March 2027 monthly only)', async () => {
    const freshFeb = await admitStudentWithInitialFees({
      name: '[QA] Fresh Feb',
      fatherName: 'Father Four',
      classId: 'cls-1',
      phone: '03001112266',
      bFormNumber: '38301-1000004-4',
      admissionDate: '2027-02-10',
      admissionEntryMode: 'new',
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 0,
      createParentAccount: false,
    });

    expect(freshFeb.feeRecords.map((f) => f.feeType).sort()).toEqual(['admission', 'annual', 'monthly']);
    for (const rec of freshFeb.feeRecords) {
      expect(rec.month).toBe('February');
      expect(rec.year).toBe('2027');
      expect(rec.dueDate).toBe('2027-02-10');
    }

    const existingMarDefault = await admitStudentWithInitialFees({
      name: '[QA] Existing Mar Default',
      fatherName: 'Father Five',
      classId: 'cls-1',
      phone: '03001112277',
      bFormNumber: '38301-1000005-5',
      admissionDate: '2027-03-05',
      admissionEntryMode: 'existing',
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 500,
      createParentAccount: false,
    });

    expect(existingMarDefault.student.monthlyFee).toBe(2500);
    expect(existingMarDefault.student.admissionFee).toBe(0);
    expect(existingMarDefault.student.annualCharges).toBe(0);
    expect(existingMarDefault.student.otherCharges).toBe(0);
    expect(existingMarDefault.feeRecords).toHaveLength(0);
    expect(existingMarDefault.feeRecord).toBeNull();

    const existingMarOptIn = await admitStudentWithInitialFees({
      name: '[QA] Existing Mar OptIn',
      fatherName: 'Father Five B',
      classId: 'cls-1',
      phone: '03001112278',
      bFormNumber: '38301-1000015-5',
      admissionDate: '2027-03-05',
      admissionEntryMode: 'existing',
      skipInitialMonthlyChallan: false,
      monthlyFee: 2500,
      admissionFee: 2000,
      annualCharges: 1500,
      otherCharges: 500,
      createParentAccount: false,
    });

    expect(existingMarOptIn.feeRecords).toHaveLength(1);
    expect(existingMarOptIn.feeRecords[0].feeType).toBe('monthly');
    expect(existingMarOptIn.feeRecords[0].month).toBe('March');
    expect(existingMarOptIn.feeRecords[0].year).toBe('2027');
    expect(existingMarOptIn.feeRecords[0].dueDate).toBe('2027-03-05');
  });

  it('hard-blocks student admission when NADRA B-Form is missing or not 13 digits', async () => {
    await expect(
      admitStudentWithInitialFees({
        name: '[QA] No BForm',
        fatherName: 'Father Six',
        classId: 'cls-1',
        phone: '03001112288',
        bFormNumber: '',
        admissionDate: '2026-12-27',
        admissionEntryMode: 'existing',
        monthlyFee: 2500,
        admissionFee: 0,
        annualCharges: 0,
        otherCharges: 0,
        createParentAccount: false,
      })
    ).rejects.toThrow(/B-Form Number.*13 digits/i);

    await expect(
      admitStudentWithInitialFees({
        name: '[QA] Short BForm',
        fatherName: 'Father Seven',
        classId: 'cls-1',
        phone: '03001112299',
        bFormNumber: '38301-1234',
        admissionDate: '2026-12-27',
        admissionEntryMode: 'existing',
        monthlyFee: 2500,
        admissionFee: 0,
        annualCharges: 0,
        otherCharges: 0,
        createParentAccount: false,
      })
    ).rejects.toThrow(/B-Form Number.*13 digits/i);
  });
});
