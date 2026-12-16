import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  generateClientA4ChallanPdfBytes,
  generateClientA4IdCardsPdfBytes,
  generateClientA4ReceiptPdfBytes,
  generateClientA4ReportPdfBytes,
} from '../lib/pdf/clientA4PdfEngine';
import {
  printHtmlContentSafely,
  stripUnsafePrintCloseScripts,
} from '../lib/pdf/printBridge';
import {
  PYTHON_PDF_ENGINE_URL,
  checkPythonPdfEngineHealth,
  downloadA4ReportViaPythonOrPrint,
  downloadSmartA4Pdf,
  tryDownloadPythonA4Pdf,
} from '../lib/pdf/pythonPrintClient';
import {
  buildBulk3PartChallanHtml,
  buildBulkChallanPythonPayload,
  downloadSmartBulk3PartChallanPdf,
  openBulk3PartChallanPrintWindow,
} from '../lib/pdf/bulkChallanPrinter';
import { downloadSmartIdCardsPdf } from '../lib/pdf/idCardPrinter';
import { Class, FeeRecord, User } from '../types';

function decodePdfBytes(bytes: Uint8Array): string {
  return new TextDecoder('latin1')
    .decode(bytes)
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function makeStudent(idx: number, overrides: Partial<User> = {}): User {
  const num = String(idx).padStart(2, '0');
  return {
    id: `stu-${num}`,
    schoolId: `STU-26-00${num}`,
    regNo: `BLS-26-00${num}`,
    name: `Student ${num}`,
    fatherName: `Guardian ${num}`,
    role: 'student',
    email: `stu${num}@bls.edu.pk`,
    phone: `030012345${num}`,
    whatsappPhone: `031212345${num}`,
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    monthlyFee: 3000,
    createdAt: '2026-03-01T09:00:00Z',
    ...overrides,
  };
}

const SAMPLE_CLASS: Class = {
  id: 'cls-5a',
  name: 'Class 5',
  section: 'A',
  maxStudents: 40,
  defaultMonthlyFee: 3000,
  dueDayOfMonth: 8,
  defaultLateFine: 300,
  createdAt: '2026-01-01T00:00:00Z',
};

describe('Client-Side Zero-Dependency A4 PDF Engine & Safe Print Bridge', () => {
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      'bls_session',
      JSON.stringify({ name: 'Bilal Ahmad', role: 'accountant', schoolId: 'ACC-01' })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  describe('1. clientA4PdfEngine.ts binary PDF generators', () => {
    it('generates single-student Landscape A4 3-Part Challan PDF with +923... phones and audit stamps', () => {
      const bytes = generateClientA4ChallanPdfBytes({
        schoolName: 'BISMILLAH LOGICAL SCHOOL (BLS)',
        voucherNo: 'CHL-BLS-26-0001',
        studentName: 'Amina Bibi',
        fatherName: 'Saeed Khan',
        regNo: 'BLS-26-0001',
        className: 'Class 5 (A)',
        month: 'November',
        year: '2026',
        dueDayOrdinal: '08th',
        contact: '03001234567',
        baseFee: 3000,
        concessionAmount: 500,
        concessionType: 'Sibling',
        lateFine: 300,
        primaryPayableAmount: 2500,
        payableAfterDueDate: 2800,
        printedBy: 'Bilal Ahmad (Accountant)',
        receivedBy: 'Sanaullah (Accountant)',
      });

      const pdf = decodePdfBytes(bytes);
      expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
      expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
      expect(pdf).toContain('/MediaBox [0 0 841.89 595.28]');
      expect(pdf).toContain('/Count 1');
      expect(pdf).toContain('SCHOOL COPY');
      expect(pdf).toContain('ACCOUNTS COPY');
      expect(pdf).toContain('STUDENT / PARENT COPY');
      expect(pdf).toContain('+923001234567');
      expect(pdf).toContain('Payable By Due Date:');
      expect(pdf).toContain('After Due Date:');
      expect(pdf).toContain('Two Thousand Five Hundred Rupees Only');
      expect(pdf).toContain('Printed By: Bilal Ahmad (Accountant)');
      expect(pdf).toContain('Received By: Sanaullah (Accountant)');
    });

    it('generates multi-page bulk 12-student Landscape A4 Challan PDF (/Count 12)', () => {
      const items = Array.from({ length: 12 }, (_, idx) => ({
        student: makeStudent(idx + 1),
        cls: SAMPLE_CLASS,
        studentFees: [] as FeeRecord[],
      }));
      const payload = buildBulkChallanPythonPayload(items, {
        monthYear: 'November 2026',
        dueDayOfMonth: 8,
        lateFine: 300,
        printedByName: 'Tariq Aziz',
        printedByRole: 'Principal',
        receivedByName: 'Kashif Raza',
        receivedByRole: 'Accountant',
      });

      const bytes = generateClientA4ChallanPdfBytes(payload);
      const pdf = decodePdfBytes(bytes);
      expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
      expect(pdf).toContain('/Count 12');
      expect(pdf).toContain('+923121234501');
      expect(pdf).toContain('+923121234512');
      expect(pdf).toContain('Printed By: Tariq Aziz (Principal)');
      expect(pdf).toContain('Received By: Kashif Raza (Accountant)');
    });

    it('generates Portrait A4 Official Fee Payment Receipt PDF with Amount Received, In Words & audit stamps', () => {
      const bytes = generateClientA4ReceiptPdfBytes({
        schoolName: 'BLS Esakhel Campus',
        voucherNo: 'REC-2026-0042',
        status: 'PAID',
        studentName: 'Usman Ali',
        fatherName: 'Zafar Iqbal',
        regNo: 'BLS-26-0042',
        className: 'Class 6 (B)',
        contact: '03339876543',
        paymentDate: '2026-11-05',
        paymentMethod: 'jazzcash',
        reference: 'JC-99182',
        month: 'November',
        year: '2026',
        baseFee: 3500,
        concessionAmount: 500,
        concessionType: 'Merit',
        amount: 3000,
        balance: 0,
        receivedBy: 'Bilal Ahmad (Accountant)',
        printedBy: 'Tariq Aziz (Principal)',
      });

      const pdf = decodePdfBytes(bytes);
      expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
      expect(pdf).toContain('/MediaBox [0 0 595.28 841.89]');
      expect(pdf).toContain('/Count 1');
      expect(pdf).toContain('OFFICIAL FEE PAYMENT RECEIPT');
      expect(pdf).toContain('REC-2026-0042');
      expect(pdf).toContain('+923339876543');
      expect(pdf).toContain('AMOUNT RECEIVED');
      expect(pdf).toContain('Three Thousand Rupees Only');
      expect(pdf).toContain('Received By: Bilal Ahmad (Accountant)');
      expect(pdf).toContain('Printed By: Tariq Aziz (Principal)');
    });

    it('generates multi-page Portrait A4 Report PDF with KPI cards, multi-section tables, repeated headers & Page X of Y', () => {
      const manyRows = Array.from({ length: 60 }, (_, idx) => [
        `BLS-26-${String(idx + 1).padStart(4, '0')}`,
        `Student Record ${idx + 1}`,
        'Class 5 (A)',
        '3,000',
        idx % 3 === 0 ? 'PAID' : 'PENDING',
      ]);

      const bytes = generateClientA4ReportPdfBytes({
        title: 'Monthly Fee Collection & Arrears Ledger',
        subtitle: 'Session 2026-2027 • Campus Audit',
        docRef: 'FIN-REP-2026-11',
        schoolName: 'BLS School System',
        printedBy: 'Bilal Ahmad (Accountant)',
        summary: [
          { label: 'Total Billed', value: 'Rs 180,000' },
          { label: 'Collected', value: 'Rs 120,000' },
          { label: 'Pending', value: 'Rs 60,000' },
          { label: 'Collection Rate', value: '66.7%' },
        ],
        sections: [
          {
            heading: 'Section A: Student Fee Register',
            headers: ['Reg No', 'Student Name', 'Class', 'Amount', 'Status'],
            rows: manyRows,
            summary: [{ label: 'Total Students', value: 60 }],
          },
          {
            heading: 'Section B: Daily Cash Summary',
            headers: ['Channel', 'Receipts', 'Total (Rs)'],
            rows: [
              ['Cash Counter', 24, '72,000'],
              ['JazzCash / Bank', 16, '48,000'],
            ],
          },
        ],
      });

      const pdf = decodePdfBytes(bytes);
      expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
      expect(pdf).toContain('Monthly Fee Collection & Arrears Ledger');
      expect(pdf).toContain('Section A: Student Fee Register');
      expect(pdf).toContain('Section B: Daily Cash Summary');
      expect(pdf).toContain('Printed By: Bilal Ahmad (Accountant)');
      expect(pdf).toContain('Page 1 of 2');
      expect(pdf).toContain('Page 2 of 2');
      expect(pdf).toContain('/Count 2');
    });

    it('generates multi-page Portrait A4 8-up ID Cards PDF with +923... phones and role badges', () => {
      const cards = Array.from({ length: 10 }, (_, idx) => ({
        id: `u-${idx + 1}`,
        name: `Member ${idx + 1}`,
        role: idx === 0 ? 'teacher' : idx === 1 ? 'accountant' : 'student',
        schoolId: `ID-0${idx + 1}`,
        regNo: `BLS-26-00${idx + 1}`,
        classLabel: idx >= 2 ? 'Class 5 (A)' : undefined,
        designation: idx === 0 ? 'Science Teacher' : idx === 1 ? 'Senior Accountant' : undefined,
        fatherName: 'Muhammad Akram',
        emergencyPhone: `030198765${String(idx).padStart(2, '0')}`,
      }));

      const bytes = generateClientA4IdCardsPdfBytes({
        schoolName: 'BLS Esakhel Campus',
        academicYear: '2026-2027',
        printedBy: 'Admin Zahid (Admin)',
        cards,
      });

      const pdf = decodePdfBytes(bytes);
      expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
      expect(pdf).toContain('/Count 3');
      expect(pdf).toContain('TEACHER');
      expect(pdf).toContain('ACCOUNTANT');
      expect(pdf).toContain('STUDENT');
      expect(pdf).toContain('+923019876500');
      expect(pdf).toContain('Printed By: Admin Zahid (Admin)');
      expect(pdf).toContain('Page 1 of 3');
      expect(pdf).toContain('Page 3 of 3');

      // Explicit duplex_sheet mode: 8 cards per 2-page cycle (10 cards => 4 pages)
      const duplexPdf = decodePdfBytes(
        generateClientA4IdCardsPdfBytes({
          schoolName: 'BLS Esakhel Campus',
          academicYear: '2026-2027',
          printedBy: 'Admin Zahid (Admin)',
          printLayoutMode: 'duplex_sheet',
          cards,
        })
      );
      expect(duplexPdf).toContain('/Count 4');
      expect(duplexPdf).toContain('Page 4 of 4');
    });
  });

  describe('2. Safe Iframe Print Bridge & Script Sanitization', () => {
    it('strips premature window.close() calls cleanly', () => {
      const raw = '<html><body>Hi<script>setTimeout(function(){ window.print(); window.close(); }, 350);</script></body></html>';
      const cleaned = stripUnsafePrintCloseScripts(raw);
      expect(cleaned).not.toContain('window.close()');
      expect(cleaned).toContain('Hi');
    });

    it('prints via hidden offscreen iframe without triggering window.open popups when frameWin.print exists', () => {
      vi.useFakeTimers();
      const openSpy = vi.spyOn(window, 'open');
      const fakeFramePrint = vi.fn();
      const fakeFrameFocus = vi.fn();
      const fakeDocOpen = vi.fn();
      const fakeDocWrite = vi.fn();
      const fakeDocClose = vi.fn();

      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        if (tagName.toLowerCase() === 'iframe') {
          const el = origCreateElement('iframe');
          Object.defineProperty(el, 'contentWindow', {
            value: {
              focus: fakeFrameFocus,
              print: fakeFramePrint,
              addEventListener: vi.fn(),
              document: {
                open: fakeDocOpen,
                write: fakeDocWrite,
                close: fakeDocClose,
              },
            },
          });
          Object.defineProperty(el, 'contentDocument', {
            value: {
              open: fakeDocOpen,
              write: fakeDocWrite,
              close: fakeDocClose,
            },
          });
          return el;
        }
        return origCreateElement(tagName);
      });

      const result = printHtmlContentSafely('<html><body><h1>Challan</h1><script>window.close();</script></body></html>');
      expect(result).toEqual({ ok: true, method: 'iframe' });
      expect(openSpy).not.toHaveBeenCalled();
      expect(fakeDocWrite).toHaveBeenCalledWith(expect.stringContaining('<h1>Challan</h1>'));

      vi.advanceTimersByTime(200);
      expect(fakeFrameFocus).toHaveBeenCalledTimes(1);
      expect(fakeFramePrint).toHaveBeenCalledTimes(1);
    });

    it('falls back cleanly to .html blob download when popups are blocked and iframe.print is unavailable', () => {
      vi.spyOn(window, 'open').mockReturnValue(null);
      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        const el = origCreateElement(tagName);
        if (tagName.toLowerCase() === 'iframe') {
          Object.defineProperty(el, 'contentWindow', { value: null });
          Object.defineProperty(el, 'contentDocument', { value: null });
        }
        return el;
      });
      const createUrlMock = vi.fn().mockReturnValue('blob:safe-html');
      URL.createObjectURL = createUrlMock;
      URL.revokeObjectURL = vi.fn();

      const result = printHtmlContentSafely('<html><body>Report</body></html>', {
        downloadFallbackFilename: 'monthly_report.html',
      });
      expect(result).toEqual({ ok: true, method: 'download' });
      expect(createUrlMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Smart Python -> Client PDF Failover & Bulk Challan Normalization', () => {
    it('fast health probe detects offline Python (<800ms) and downloadSmartA4Pdf falls back to client_pdf', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('ECONNREFUSED'));

      const createUrlMock = vi.fn().mockReturnValue('blob:client-pdf');
      URL.createObjectURL = createUrlMock;
      URL.revokeObjectURL = vi.fn();

      const healthy = await checkPythonPdfEngineHealth(200);
      expect(healthy).toBe(false);

      const res = await downloadSmartA4Pdf(
        'receipt',
        {
          voucherNo: 'REC-99',
          studentName: 'Hina Gul',
          amount: 4500,
          contact: '03451112233',
        },
        'Receipt_REC-99.pdf'
      );

      expect(res).toEqual({ ok: true, mode: 'client_pdf', filename: 'Receipt_REC-99.pdf' });
      expect(createUrlMock).toHaveBeenCalledTimes(1);
      const passedBlob = createUrlMock.mock.calls[0][0] as Blob;
      expect(passedBlob.type).toBe('application/pdf');
      expect(passedBlob.size).toBeGreaterThan(400);
      expect(fetchSpy).toHaveBeenCalledWith(
        `${PYTHON_PDF_ENGINE_URL}/health`,
        expect.objectContaining({ method: 'GET' })
      );
    });

    it('uses python_pdf when /health and /api/pdf/challan succeed', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/health')) {
          return new Response(JSON.stringify({ ok: true, engine: 'python-pillow-a4' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(new Blob(['%PDF-1.4 python-mock'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      });

      const createUrlMock = vi.fn().mockReturnValue('blob:py-pdf');
      URL.createObjectURL = createUrlMock;
      URL.revokeObjectURL = vi.fn();

      const res = await downloadSmartA4Pdf('challan', { studentName: 'Ali' }, 'challan.pdf');
      expect(res).toEqual({ ok: true, mode: 'python_pdf', filename: 'challan.pdf' });
      expect(fetchSpy).toHaveBeenCalledWith(
        `${PYTHON_PDF_ENGINE_URL}/api/pdf/challan`,
        expect.objectContaining({ method: 'POST' })
      );
      expect(createUrlMock).toHaveBeenCalledTimes(1);
    });

    it('downloadA4ReportViaPythonOrPrint and tryDownloadPythonA4Pdf download real client PDFs offline without failing', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'));
      const createUrlMock = vi.fn().mockReturnValue('blob:offline-report');
      URL.createObjectURL = createUrlMock;
      URL.revokeObjectURL = vi.fn();

      const fallbackPrintSpy = vi.fn();
      const okReport = await downloadA4ReportViaPythonOrPrint(
        {
          title: 'Annual Fee Summary',
          headers: ['Class', 'Collected'],
          rows: [['Class 5', '50,000']],
        },
        fallbackPrintSpy
      );

      expect(okReport).toBe(true);
      expect(fallbackPrintSpy).not.toHaveBeenCalled();

      const okVoucher = await tryDownloadPythonA4Pdf(
        'challan',
        { studentName: 'Zaid', baseFee: 2500 },
        'zaid_challan.pdf'
      );
      expect(okVoucher).toBe(true);
      expect(createUrlMock).toHaveBeenCalledTimes(2);
    });

    it('normalizes Pakistani contacts (+923...) in bulkChallanPrinter and downloads offline A4 PDF & ID cards', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'));
      const createUrlMock = vi.fn().mockReturnValue('blob:bulk');
      URL.createObjectURL = createUrlMock;
      URL.revokeObjectURL = vi.fn();

      const student = makeStudent(7, { phone: '03007778899', whatsappPhone: '' });
      const html = buildBulk3PartChallanHtml(
        [{ student, cls: SAMPLE_CLASS, studentFees: [] }],
        { monthYear: 'December 2026' }
      );
      expect(html).toContain('+923007778899');

      const bulkRes = await downloadSmartBulk3PartChallanPdf(
        [{ student, cls: SAMPLE_CLASS, studentFees: [] }],
        { monthYear: 'December 2026' }
      );
      expect(bulkRes.ok).toBe(true);
      expect(bulkRes.mode).toBe('client_pdf');

      vi.spyOn(window, 'open').mockReturnValue({
        document: { open: vi.fn(), write: vi.fn(), close: vi.fn() },
      } as unknown as Window);
      expect(
        openBulk3PartChallanPrintWindow(
          [{ student, cls: SAMPLE_CLASS, studentFees: [] }],
          { monthYear: 'December 2026' }
        )
      ).toBe(true);

      const idRes = await downloadSmartIdCardsPdf([student], [SAMPLE_CLASS]);
      expect(idRes.ok).toBe(true);
      expect(idRes.mode).toBe('client_pdf');
    });
  });
});
