import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { FeeRecord, User } from '@/types';
import {
  cleanFatherName,
  resolveChallanReference,
  resolveLinkedStudentUser,
  resolveStudentFatherName,
  resolveStudentRegNo,
} from '@/lib/studentIdentity';
import { buildBulk3PartChallanHtml } from '@/lib/pdf/bulkChallanPrinter';
import { generateClientA4ChallanPdfBytes } from '@/lib/pdf/clientA4PdfEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import { FeeVoucherModal } from '@/components/FeeVoucherModal';

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: overrides.id || 'stu-1',
    name: overrides.name || 'Ali Hassan',
    role: overrides.role || 'student',
    schoolId: overrides.schoolId || '',
    password: '',
    email: '',
    phone: overrides.phone || '',
    address: '',
    classId: overrides.classId || 'cls-pg-a',
    subjects: [],
    profilePic: '',
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeFee(overrides: Partial<FeeRecord> = {}): FeeRecord {
  return {
    id: overrides.id || 'feeRecords-1796340997816-445',
    studentId: overrides.studentId || 'users-1796340997801-811',
    studentName: overrides.studentName || 'Ali Hassan',
    classId: overrides.classId || 'cls-pg-a',
    className: overrides.className || 'PG (A)',
    feeType: overrides.feeType || 'annual',
    totalFee: overrides.totalFee ?? 4000,
    paid: overrides.paid ?? 0,
    balance: overrides.balance ?? 4000,
    dueDate: overrides.dueDate || '2026-12-03',
    status: overrides.status || 'overdue',
    month: overrides.month || 'December',
    year: overrides.year || '2026',
    payments: overrides.payments || [],
    voucherNo: overrides.voucherNo ?? '',
    createdAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

describe('studentIdentity & FeeVoucherModal father name resolution', () => {
  beforeEach(() => {
    localStorage.clear();
    reactiveStore.setCollection('users', []);
  });

  it('rejects bare placeholder "Guardian" while keeping legitimate names', () => {
    expect(cleanFatherName('Guardian')).toBe('');
    expect(cleanFatherName('  guardian  ')).toBe('');
    expect(cleanFatherName('N/A')).toBe('');
    expect(cleanFatherName('—')).toBe('');
    expect(cleanFatherName('Haseeb Arshad Hashmi')).toBe('Haseeb Arshad Hashmi');
    expect(cleanFatherName('Haseeb Arshad Hashmi (Parent)')).toBe('Haseeb Arshad Hashmi');
    expect(cleanFatherName('Guardian 1')).toBe('Guardian 1');
  });

  it('resolves father name from explicit, snake_case, snapshot, and linked parent records', () => {
    const direct = makeUser({ id: 's1', fatherName: 'Haseeb Arshad Hashmi' });
    expect(resolveStudentFatherName({ student: direct })).toBe('Haseeb Arshad Hashmi');

    const snakeCase = { ...makeUser({ id: 's2' }), father_name: 'Muhammad Akram' } as unknown as User;
    expect(resolveStudentFatherName({ student: snakeCase })).toBe('Muhammad Akram');

    const placeholderWithParent = makeUser({
      id: 's3',
      fatherName: 'Guardian',
      phone: '0300-1234567',
    });
    const linkedParent = makeUser({
      id: 'p3',
      role: 'parent',
      name: 'Tariq Mahmood (Parent)',
      studentIds: ['s3'],
    });
    expect(
      resolveStudentFatherName({ student: placeholderWithParent, allUsers: [linkedParent] })
    ).toBe('Tariq Mahmood');

    const phoneStudent = makeUser({ id: 's4', fatherName: '', phone: '03001112233' });
    const phoneParent = makeUser({
      id: 'p4',
      role: 'parent',
      name: 'Zafar Iqbal',
      whatsappPhone: '+923001112233',
    });
    expect(
      resolveStudentFatherName({ student: phoneStudent, allUsers: [phoneParent] })
    ).toBe('Zafar Iqbal');

    const feeWithSnapshot = {
      ...makeFee({ id: 'f5', studentId: 'missing-5' }),
      fatherName: 'Imran Khan',
    } as FeeRecord;
    expect(resolveStudentFatherName({ fee: feeWithSnapshot })).toBe('Imran Khan');

    const householdStudent = makeUser({ id: 's6', householdId: 'hh-42' });
    const householdParent = makeUser({
      id: 'p6',
      role: 'parent',
      name: 'Sajid Hussain',
      householdId: 'hh-42',
    });
    expect(
      resolveStudentFatherName({ student: householdStudent, allUsers: [householdParent] })
    ).toBe('Sajid Hussain');
  });

  it('returns clean fallback "—" for orphaned student with no father name anywhere', () => {
    const fee = makeFee();
    const res = resolveLinkedStudentUser(fee, null, []);
    expect(res.resolvedStudent).toBeNull();
    expect(res.isOrphanedStudent).toBe(true);
    expect(resolveStudentFatherName({ student: res.resolvedStudent, fee, allUsers: [] })).toBe('—');
    expect(resolveStudentRegNo({ student: res.resolvedStudent, fee, allUsers: [] })).toBe('N/A');
  });

  it('produces clean challan references instead of truncated #FEERECOR', () => {
    expect(resolveChallanReference(makeFee({ id: 'feeRecords-1796340997816-445', voucherNo: '' }))).toBe(
      'CH-97816445'
    );
    expect(resolveChallanReference(makeFee({ voucherNo: 'VCH-2026-099' }))).toBe('VCH-2026-099');
  });

  it('renders orphaned annual overdue challan without "Guardian" or "#FEERECOR"', () => {
    const fee = makeFee();
    render(<FeeVoucherModal isOpen={true} onClose={() => {}} fee={fee} student={null} />);

    expect(screen.queryByText('Guardian')).toBeNull();
    expect(screen.queryByText(/FEERECOR/i)).toBeNull();
    expect(screen.getAllByText('CH-97816445').length).toBeGreaterThan(0);
    expect(screen.getAllByText('annual fee').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Rs 4,000').length).toBeGreaterThan(0);
    expect(screen.getByText(/Student profile not linked in Users directory/i)).toBeTruthy();
  });

  it('renders real father name in FeeVoucherModal when student exists in Users directory', () => {
    const student = makeUser({
      id: 'users-real-1',
      name: 'Ali Hassan Shah',
      regNo: 'BLS-26-0042',
      fatherName: 'Haseeb Arshad Hashmi',
    });
    reactiveStore.setCollection('users', [student]);
    const fee = makeFee({
      id: 'feeRecords-1796340997816-999',
      studentId: 'users-real-1',
      studentName: 'Ali Hassan Shah',
      feeType: 'monthly',
      totalFee: 3000,
      balance: 3000,
    });

    render(<FeeVoucherModal isOpen={true} onClose={() => {}} fee={fee} student={null} />);

    expect(screen.getAllByText('Haseeb Arshad Hashmi').length).toBeGreaterThan(0);
    expect(screen.getAllByText('BLS-26-0042').length).toBeGreaterThan(0);
    expect(screen.queryByText('Guardian')).toBeNull();
    expect(screen.queryByText(/Student profile not linked/i)).toBeNull();
  });

  it('never injects bare "Guardian" fallback in bulk HTML or client PDF engines', () => {
    const orphanStudent = makeUser({ id: 'users-orphan', fatherName: 'Guardian' });
    const html = buildBulk3PartChallanHtml(
      [{ student: orphanStudent, studentFees: [makeFee({ studentId: 'users-orphan' })], singleFee: makeFee({ studentId: 'users-orphan' }) }],
      { monthYear: 'December 2026' }
    );
    expect(html).not.toContain('>Guardian<');
    expect(html).not.toContain('#FEERECOR');

    const bytes = generateClientA4ChallanPdfBytes({
      studentName: 'Ali Hassan',
      fatherName: 'Guardian',
      className: 'PG (A)',
      month: 'December',
      year: '2026',
      totalPayable: 4000,
    });
    const pdfText = new TextDecoder('latin1').decode(bytes);
    expect(pdfText).not.toContain('(Guardian) Tj');
  });
});
