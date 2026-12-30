import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  buildBulk3PartChallanHtml,
  buildBulkChallanPythonPayload,
  buildOfficialFeeMessage,
  formatShortMonthYear,
  formatUnpaidMonthsSummary,
} from '@/lib/pdf/bulkChallanPrinter';
import {
  generateClientA4ChallanPdfBytes,
  generateClientA4ReceiptPdfBytes,
} from '@/lib/pdf/clientA4PdfEngine';
import { reactiveStore } from '@/lib/reactiveStore';
import { FeeVoucherModal } from '@/components/FeeVoucherModal';
import type { Class, FeeRecord, User } from '@/types';

function decodePdfBytes(bytes: Uint8Array): string {
  return new TextDecoder('latin1')
    .decode(bytes)
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function makeStudent(overrides: Partial<User> = {}): User {
  return {
    id: 'stu-adv-1',
    schoolId: 'STU-27-001',
    regNo: 'BLS-27-0001',
    name: 'Zainab Bibi',
    fatherName: 'Muhammad Imran',
    role: 'student',
    password: '',
    email: '',
    phone: '03001234567',
    whatsappPhone: '03001234567',
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    admissionDate: '2026-11-01',
    monthlyFee: 2500,
    discountType: 'None',
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeClass(overrides: Partial<Class> = {}): Class {
  return {
    id: 'cls-5a',
    name: 'Class 5',
    section: 'A',
    maxStudents: 40,
    defaultMonthlyFee: 2500,
    dueDayOfMonth: 8,
    defaultLateFine: 450,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFee(overrides: Partial<FeeRecord> = {}): FeeRecord {
  return {
    id: 'fee-default',
    studentId: 'stu-adv-1',
    studentName: 'Zainab Bibi',
    classId: 'cls-5a',
    className: 'Class 5 (A)',
    feeType: 'monthly',
    baseFee: 2500,
    totalFee: 2500,
    paid: 0,
    balance: 2500,
    dueDate: '2027-01-08',
    status: 'pending',
    month: 'January',
    year: '2027',
    payments: [],
    createdAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Advance Challan Arrears Carry-Forward & Explicit Unpaid Month Notice', () => {
  beforeEach(() => {
    localStorage.clear();
    reactiveStore.setCollection('users', []);
    reactiveStore.setCollection('classes', []);
    reactiveStore.setCollection('feeRecords', []);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 30, 10, 0, 0)); // Dec 30, 2026
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('formats short month-year labels and truncates >3 months cleanly', () => {
    expect(formatShortMonthYear('January', '2027')).toBe('Jan 2027');
    expect(formatShortMonthYear('February 2027')).toBe('Feb 2027');
    expect(formatShortMonthYear(3, 2027)).toBe('Mar 2027');
    expect(formatUnpaidMonthsSummary(['Jan 2027'])).toBe('Jan 2027');
    expect(formatUnpaidMonthsSummary(['Jan 2027', 'Feb 2027', 'Mar 2027'])).toBe(
      'Jan 2027, Feb 2027, Mar 2027'
    );
    expect(
      formatUnpaidMonthsSummary(['Jan 2027', 'Feb 2027', 'Mar 2027', 'Apr 2027'])
    ).toBe('Jan 2027, Feb 2027 +2 more');
  });

  it('bulk Feb 2027 challan printed on Dec 30, 2026 carries only on/after-launch billed arrears with zero late fine', () => {
    const stu = makeStudent();
    const cls = makeClass({ dueDayOfMonth: 8, defaultLateFine: 450 });
    const dummyDec2026 = makeFee({
      id: 'fee-dec-2026-dummy',
      month: 'December',
      year: '2026',
      dueDate: '2026-12-08',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'overdue',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const unpaidJan2027 = makeFee({
      id: 'fee-jan-2027',
      month: 'January',
      year: '2027',
      dueDate: '2027-01-08',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
    });
    // Partial Feb 2027 cycle with stale `paid: 0` but authoritative `payments[]` of 500
    const partialFeb2027 = makeFee({
      id: 'fee-feb-2027',
      month: 'February',
      year: '2027',
      dueDate: '2027-02-08',
      totalFee: 5000,
      paid: 0,
      balance: 4500,
      status: 'partial',
      payments: [
        {
          id: 'p-feb-1',
          amount: 500,
          date: '2026-12-29',
          method: 'cash',
          receiptNo: 'REC-FEB-1',
          receivedBy: 'Bilal',
        },
      ],
    });

    const payload = buildBulkChallanPythonPayload(
      [
        {
          student: stu,
          cls,
          studentFees: [dummyDec2026, unpaidJan2027, partialFeb2027],
        },
      ],
      { monthYear: 'February 2027' }
    );
    const challan = (payload.challans as Array<Record<string, unknown>>)[0];

    expect(challan.dueDate).toBe('2027-02-08');
    expect(challan.appliedLateFine).toBe(0);
    expect(challan.daysOverdue).toBe(0);
    expect(challan.arrearsAmount).toBe(2500);
    expect(challan.unpaidMonths).toEqual(['Jan 2027']);
    expect(challan.unpaidMonthsCount).toBe(1);
    expect(challan.receivedAmount).toBe(500); // via resolveReceivedAmount, NOT stale paid: 0
    expect(challan.totalPayable).toBe(5000); // 2500 Feb + 2500 Jan (NO Dec 2026 phantom!)

    const html = buildBulk3PartChallanHtml(
      [{ student: stu, cls, studentFees: [dummyDec2026, unpaidJan2027] }],
      { monthYear: 'February 2027' }
    );
    expect(html).toContain('Prev. Arrears (Jan 2027): Rs 2,500');
    expect(html).toContain('Previous Fee Unpaid: <strong>Jan 2027</strong> (Rs 2,500)');
    expect(html).not.toContain('Dec 2026');
    expect(html).toContain('08th February 2027');

    // When matchedCycle carries dueDate: '2027-02-08', displayDueLabel formats locally without UTC shift
    const matchedHtml = buildBulk3PartChallanHtml(
      [{ student: stu, cls, studentFees: [dummyDec2026, unpaidJan2027, partialFeb2027] }],
      { monthYear: 'February 2027' }
    );
    expect(matchedHtml).toContain('08/02/2027');

    // Custom dueDateOverride must be honored without UTC day shift
    const overridePayload = buildBulkChallanPythonPayload(
      [{ student: stu, cls, studentFees: [unpaidJan2027] }],
      { monthYear: 'February 2027', dueDateOverride: '2027-02-15' }
    );
    const overrideChallan = (overridePayload.challans as Array<Record<string, unknown>>)[0];
    expect(overrideChallan.dueDate).toBe('2027-02-15');
    expect(overrideChallan.dueDayOrdinal).toBe('15th');
    expect(overrideChallan.appliedLateFine).toBe(0);
    expect(overrideChallan.daysOverdue).toBe(0);
    const overrideHtml = buildBulk3PartChallanHtml(
      [{ student: stu, cls, studentFees: [unpaidJan2027] }],
      { monthYear: 'February 2027', dueDateOverride: '2027-02-15' }
    );
    expect(overrideHtml).toContain('15/02/2027');

    // Client A4 PDF renders explicit month labels instead of bare (1m)
    const pdfText = decodePdfBytes(generateClientA4ChallanPdfBytes(payload));
    expect(pdfText).toContain('Prev. Arrears (Jan 2027): Rs 2,500');
    expect(pdfText).toContain('Previous Fee Unpaid: Jan 2027 (Rs 2,500)');
    expect(pdfText).not.toContain('(1m)');
  });

  it('single Feb 2027 voucher exposes prior unpaid Jan 2027 as memo without mutating totalPayable or signedBalance', () => {
    const stu = makeStudent();
    const cls = makeClass({ defaultLateFine: 450 });
    const dummyDec2026 = makeFee({
      id: 'fee-dec-2026-dummy',
      month: 'December',
      year: '2026',
      dueDate: '2026-12-08',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'overdue',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const unpaidJan2027 = makeFee({
      id: 'fee-jan-2027',
      month: 'January',
      year: '2027',
      dueDate: '2027-01-08',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
    });
    const singleFeb2027 = makeFee({
      id: 'fee-feb-2027',
      month: 'February',
      year: '2027',
      dueDate: '2027-02-08',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
    });

    const payload = buildBulkChallanPythonPayload(
      [
        {
          student: stu,
          cls,
          studentFees: [dummyDec2026, unpaidJan2027, singleFeb2027],
          singleFee: singleFeb2027,
        },
      ],
      { monthYear: 'February 2027' }
    );
    const challan = (payload.challans as Array<Record<string, unknown>>)[0];

    expect(challan.totalPayable).toBe(2500);
    expect(challan.signedBalance).toBe(-2500);
    expect(challan.prevArrearsAmount).toBe(2500);
    expect(challan.prevUnpaidMonths).toEqual(['Jan 2027']);
    expect(challan.combinedWithArrears).toBe(5000);

    const html = buildBulk3PartChallanHtml(
      [
        {
          student: stu,
          cls,
          studentFees: [dummyDec2026, unpaidJan2027, singleFeb2027],
          singleFee: singleFeb2027,
        },
      ],
      { monthYear: 'February 2027' }
    );
    expect(html).toContain('Previous Unpaid Fee: <strong>Jan 2027</strong> (Rs 2,500)');
    expect(html).toContain('Total w/ Arrears: <strong>Rs 5,000</strong>');
    expect(html).not.toContain('Dec 2026');
    expect(html).toContain('- Rs 2,500');

    // Client PDF engines render memo strip cleanly for single challan & receipt
    const challanPdfText = decodePdfBytes(generateClientA4ChallanPdfBytes(payload));
    expect(challanPdfText).toContain('Previous Unpaid Fee: Jan 2027 (Rs 2,500)');
    expect(challanPdfText).toContain('Total w/ Arrears: Rs 5,000');

    const receiptPdfText = decodePdfBytes(
      generateClientA4ReceiptPdfBytes({
        studentName: stu.name,
        month: 'February',
        year: '2027',
        totalFee: 2500,
        amount: 0,
        balance: 2500,
        prevArrearsAmount: 2500,
        prevUnpaidMonths: ['Jan 2027'],
        combinedWithArrears: 5000,
      })
    );
    expect(receiptPdfText).toContain('Previous Unpaid Fee: Jan 2027 (Rs 2,500)');
    expect(receiptPdfText).toContain('Total w/ Arrears: Rs 5,000');

    // FeeVoucherModal renders memo strip in 2xA5, A4 Receipt, 80mm, and share preview + honors class defaultLateFine (450)
    reactiveStore.setCollection('users', [stu]);
    reactiveStore.setCollection('classes', [cls]);
    reactiveStore.setCollection('feeRecords', [dummyDec2026, unpaidJan2027, singleFeb2027]);

    render(
      React.createElement(FeeVoucherModal, {
        isOpen: true,
        onClose: () => {},
        fee: singleFeb2027,
        student: stu,
        studentFees: [dummyDec2026, unpaidJan2027, singleFeb2027],
      })
    );

    expect(screen.getAllByText(/Previous Unpaid Fee:/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Total w\/ Arrears:/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Rs 5,000/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Rs 450/).length).toBeGreaterThan(0); // class defaultLateFine, not hardcoded 300
    expect(screen.getAllByText('- Rs 2,500').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /A4\s*Receipt/i }));
    expect(screen.getAllByText(/Previous Unpaid Fee:/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Rs 5,000/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /80mm/i }));
    expect(screen.getAllByText(/Previous Unpaid Fee:/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Rs 5,000/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /WhatsApp PDF/i }));
    expect(
      screen.getByText(/Note: Previous unpaid fee — Jan 2027 \(Rs 2,500\) is also pending\./i)
    ).toBeTruthy();
  });

  it('buildOfficialFeeMessage includes previous unpaid month notice only when prevArrearsAmount > 0', () => {
    const withArrears = buildOfficialFeeMessage({
      kind: 'challan',
      schoolName: 'BLS',
      studentName: 'Zainab Bibi',
      periodLabel: 'February 2027',
      referenceNo: 'CH-100',
      status: 'pending',
      totalFee: 2500,
      paidAmount: 0,
      prevArrearsAmount: 2500,
      prevUnpaidMonths: ['Jan 2027'],
    });
    expect(withArrears).toContain(
      'Note: Previous unpaid fee — Jan 2027 (Rs 2,500) is also pending.'
    );

    const withoutArrears = buildOfficialFeeMessage({
      kind: 'challan',
      schoolName: 'BLS',
      studentName: 'Zainab Bibi',
      periodLabel: 'February 2027',
      referenceNo: 'CH-100',
      status: 'pending',
      totalFee: 2500,
      paidAmount: 0,
      prevArrearsAmount: 0,
      prevUnpaidMonths: [],
    });
    expect(withoutArrears).not.toContain('Previous unpaid fee');
  });
});
