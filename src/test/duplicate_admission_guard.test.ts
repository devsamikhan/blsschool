import { describe, expect, it, beforeEach } from 'vitest';
import {
  findDuplicateStudentMatches,
  formatDuplicateAdmissionError,
} from '@/lib/studentIdentity';
import { admitStudentWithInitialFees } from '@/lib/DataManager';
import { reactiveStore } from '@/lib/reactiveStore';
import type { Class, User } from '@/types';

const TENANT_ID = 'bls-esakhel-main';

const mockClass: Class = {
  id: 'cls-prep-a',
  name: 'Prep',
  section: 'A',
  tenantId: TENANT_ID,
  defaultMonthlyFee: 2500,
  defaultAdmissionFee: 4000,
  defaultAnnualCharges: 3000,
};

const existingArfa: User = {
  id: 'stu-arfa-1',
  schoolId: 'STU001',
  regNo: 'BLS-2Prep-0012',
  name: 'Arfa Eman',
  fatherName: 'Mughees Ahman Khan',
  role: 'student',
  classId: 'cls-prep-a',
  phone: '+923056489712',
  whatsappPhone: '+923056489712',
  bFormNumber: '38301-1234567-2',
  fatherCnic: '38301-7654321-1',
  status: 'active',
  studentLifecycleStatus: 'Active',
  tenantId: TENANT_ID,
  email: '',
};

const archivedStudent: User = {
  ...existingArfa,
  id: 'stu-archived-1',
  name: 'Old Student',
  regNo: 'BLS-2Prep-0099',
  bFormNumber: '38301-9999999-1',
  isArchived: true,
  status: 'inactive',
};

describe('Duplicate Admission Guard', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('bls_active_tenant_id', TENANT_ID);
    reactiveStore.setCollection('classes', [mockClass], TENANT_ID);
    reactiveStore.setCollection('users', [existingArfa, archivedStudent], TENANT_ID);
    reactiveStore.setCollection('feeRecords', [], TENANT_ID);
  });

  it('detects hard duplicates by exact 13-digit B-Form or Reg No (ignoring formatting)', () => {
    const byBForm = findDuplicateStudentMatches(
      {
        name: 'Different Name',
        fatherName: 'Different Father',
        bFormNumber: '3830112345672',
        tenantId: TENANT_ID,
      },
      [existingArfa]
    );
    expect(byBForm).toHaveLength(1);
    expect(byBForm[0].severity).toBe('hard');
    expect(byBForm[0].reasons).toContain('b_form');

    const byRegNo = findDuplicateStudentMatches(
      {
        name: 'Another Child',
        fatherName: 'Another Father',
        regNo: 'bls-2prep-0012',
        tenantId: TENANT_ID,
      },
      [existingArfa]
    );
    expect(byRegNo).toHaveLength(1);
    expect(byRegNo[0].severity).toBe('hard');
    expect(byRegNo[0].reasons).toContain('reg_no');
  });

  it('detects strong duplicates by Student Name + Father Name or Name + Class + Phone', () => {
    const byNameFather = findDuplicateStudentMatches(
      {
        name: '  arfa   eman ',
        fatherName: 'MUGHEES AHMAN KHAN',
        tenantId: TENANT_ID,
      },
      [existingArfa]
    );
    expect(byNameFather).toHaveLength(1);
    expect(byNameFather[0].severity).toBe('strong');
    expect(byNameFather[0].reasons).toContain('name_and_father');
    expect(formatDuplicateAdmissionError(byNameFather[0])).toContain('Arfa Eman');
    expect(formatDuplicateAdmissionError(byNameFather[0])).toContain('BLS-2Prep-0012');

    const byNameClassPhone = findDuplicateStudentMatches(
      {
        name: 'Arfa Eman',
        fatherName: 'Slightly Different Spelling',
        classId: 'cls-prep-a',
        phone: '0305-6489712',
        tenantId: TENANT_ID,
      },
      [existingArfa]
    );
    expect(byNameClassPhone).toHaveLength(1);
    expect(byNameClassPhone[0].severity).toBe('strong');
    expect(byNameClassPhone[0].reasons).toContain('name_class_and_phone');
  });

  it('is sibling-safe and ignores archived students or different tenants', () => {
    const sibling = findDuplicateStudentMatches(
      {
        name: 'Zainab Eman',
        fatherName: 'Mughees Ahman Khan',
        classId: 'cls-prep-a',
        phone: '0305-6489712',
        tenantId: TENANT_ID,
      },
      [existingArfa]
    );
    expect(sibling).toHaveLength(0);

    const archivedMatch = findDuplicateStudentMatches(
      {
        name: 'Old Student',
        fatherName: 'Mughees Ahman Khan',
        bFormNumber: '38301-9999999-1',
        tenantId: TENANT_ID,
      },
      [archivedStudent]
    );
    expect(archivedMatch).toHaveLength(0);

    const otherTenant = findDuplicateStudentMatches(
      {
        name: 'Arfa Eman',
        fatherName: 'Mughees Ahman Khan',
        bFormNumber: '38301-1234567-2',
        tenantId: 'other-campus',
      },
      [existingArfa]
    );
    expect(otherTenant).toHaveLength(0);
  });

  it('blocks duplicate admission in DataManager.admitStudentWithInitialFees (hard and strong)', async () => {
    await expect(
      admitStudentWithInitialFees({
        name: 'Arfa Eman',
        fatherName: 'Mughees Ahman Khan',
        classId: 'cls-prep-a',
        phone: '+923056489712',
        bFormNumber: '38301-7777777-7',
        admissionFee: 4000,
        monthlyFee: 2500,
        annualCharges: 3000,
        otherCharges: 0,
      })
    ).rejects.toThrow(/Duplicate admission blocked/i);

    // Even with allowDuplicateIdentity: true, exact B-Form match is HARD blocked
    await expect(
      admitStudentWithInitialFees({
        name: 'Arfa Eman',
        fatherName: 'Mughees Ahman Khan',
        classId: 'cls-prep-a',
        phone: '+923056489712',
        bFormNumber: '38301-1234567-2',
        admissionFee: 4000,
        monthlyFee: 2500,
        annualCharges: 3000,
        otherCharges: 0,
        allowDuplicateIdentity: true,
      })
    ).rejects.toThrow(/Same B-Form/i);
  });

  it('allows explicit override for strong name-only match when B-Form differs', async () => {
    const result = await admitStudentWithInitialFees({
      name: 'Arfa Eman',
      fatherName: 'Mughees Ahman Khan',
      classId: 'cls-prep-a',
      phone: '+923009998877',
      bFormNumber: '38301-8888888-8',
      admissionFee: 4000,
      monthlyFee: 2500,
      annualCharges: 3000,
      otherCharges: 0,
      allowDuplicateIdentity: true,
    });
    expect(result.student.name).toBe('Arfa Eman');
    expect(result.student.id).not.toBe(existingArfa.id);
  });
});
