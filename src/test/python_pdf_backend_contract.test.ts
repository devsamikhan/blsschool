import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBulkChallanPythonPayload,
  BulkChallanStudentInput,
  tryDownloadBulk3PartChallanPythonPdf,
} from '@/lib/pdf/bulkChallanPrinter';
import {
  A4ReportPayload,
  downloadA4ReportViaPythonOrPrint,
  downloadSmartA4Pdf,
  formatActorLabel,
  PYTHON_PDF_ENGINE_URL,
  tryDownloadPythonA4Pdf,
} from '@/lib/pdf/pythonPrintClient';
import { DEFAULT_TENANT_ID } from '@/lib/saas/tenantManager';
import { Class, FeeRecord, User } from '@/types';

const SAMPLE_CLASS: Class = {
  id: 'cls-5a',
  name: 'Class 5',
  section: 'A',
  maxStudents: 40,
  defaultMonthlyFee: 3000,
  defaultAnnualCharges: 500,
  defaultOtherCharges: 200,
  defaultLateFine: 300,
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function makeStudent(overrides: Partial<User>): User {
  return {
    id: overrides.id || 'stu-1',
    name: overrides.name || 'Ayesha Bibi',
    role: 'student',
    schoolId: overrides.schoolId || 'STU001',
    password: 'pass',
    email: '',
    phone: overrides.phone || '+923001234567',
    whatsappPhone: overrides.whatsappPhone || '+923001234567',
    address: 'Esakhel, Mianwali',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    fatherName: overrides.fatherName || 'Tariq Mahmood',
    regNo: overrides.regNo || 'BLS-26-0001',
    monthlyFee: overrides.monthlyFee ?? 3000,
    discountType: overrides.discountType || 'None',
    admissionDate: '2026-04-01T00:00:00.000Z',
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFee(overrides: Partial<FeeRecord>): FeeRecord {
  return {
    id: overrides.id || 'fee-1',
    studentId: overrides.studentId || 'stu-1',
    studentName: overrides.studentName || 'Ayesha Bibi',
    classId: 'cls-5a',
    className: 'Class 5 (A)',
    month: overrides.month || 'May',
    year: overrides.year || 2026,
    feeType: 'tuition',
    totalFee: overrides.totalFee ?? 3000,
    paid: overrides.paid ?? 0,
    balance: overrides.balance ?? 3000,
    status: overrides.status || 'pending',
    dueDate: '2026-05-08',
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-05-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Python A4 PDF Engine & Batch Protocol Contract', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    localStorage.setItem(
      'bls_session',
      JSON.stringify({ name: 'Ali', role: 'admin', schoolId: 'ADM001' })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds bulk 3-part challan payload matching Python challans[] batch contract without duplicate role suffixes', () => {
    const items: BulkChallanStudentInput[] = [
      {
        student: makeStudent({
          id: 'stu-1',
          name: 'Ayesha Bibi',
          regNo: 'BLS-26-0001',
          discountType: 'Sibling 20%',
        }),
        cls: SAMPLE_CLASS,
        studentFees: [
          makeFee({
            id: 'fee-apr',
            studentId: 'stu-1',
            month: 'April',
            year: 2026,
            totalFee: 2400,
            paid: 2400,
            balance: 0,
            status: 'paid',
            payments: [
              {
                id: 'pmt-1',
                amount: 2400,
                date: '2026-04-05',
                method: 'cash',
                receiptNo: 'REC-100',
                receivedBy: 'Sara',
              },
            ],
          }),
          makeFee({
            id: 'fee-may',
            studentId: 'stu-1',
            month: 'May',
            year: 2026,
            totalFee: 2400,
            paid: 2400,
            balance: 0,
            status: 'paid',
            payments: [
              {
                id: 'pmt-2',
                amount: 2400,
                date: '2026-05-04',
                method: 'cash',
                receiptNo: 'REC-101',
                receivedBy: 'Sara (Accountant)',
              },
            ],
          }),
        ],
      },
      {
        student: makeStudent({
          id: 'stu-2',
          name: 'Bilal Ahmad',
          regNo: 'BLS-26-0002',
          whatsappPhone: '+923121234567',
        }),
        cls: SAMPLE_CLASS,
        studentFees: [],
      },
    ];

    const payload = buildBulkChallanPythonPayload(items, {
      monthYear: 'May 2026',
      dueDayOfMonth: 8,
      includeAnnualAndOther: true,
      schoolName: 'BISMILLAH LOGICAL SCHOOL (BLS)',
    });

    expect(payload.schoolName).toBe('BISMILLAH LOGICAL SCHOOL (BLS)');
    expect(payload.monthYear).toBe('May 2026');
    expect(payload.dueDayOfMonth).toBe(8);
    expect(payload.orientation).toBe('landscape');
    expect(payload.paperSize).toBe('A4');
    expect(payload.printedBy).toBe('Ali (Admin)');
    expect(payload.printedByName).toBe('Ali');
    expect(payload.printedByRole).toBe('Admin');
    expect(payload.printedBy).not.toMatch(/\([^)]+\)\s*\([^)]+\)/);

    const challans = payload.challans as Array<Record<string, unknown>>;
    expect(Array.isArray(challans)).toBe(true);
    expect(challans).toHaveLength(2);

    expect(challans[0]).toMatchObject({
      challanNo: 'CHL-BLS-26-0001',
      monthYear: 'May 2026',
      dueDayOrdinal: '08th',
      studentId: 'stu-1',
      studentName: 'Ayesha Bibi',
      regNo: 'BLS-26-0001',
      className: 'Class 5 (A)',
      contact: '+923001234567',
      grossMonthly: 3000,
      discountPolicy: 'Sibling 20%',
      discountAmount: 600,
      annualAndOther: 700,
      printedBy: 'Ali (Admin)',
      receivedBy: 'Sara (Accountant)',
    });
    expect(challans[1]).toMatchObject({
      challanNo: 'CHL-BLS-26-0002',
      studentId: 'stu-2',
      studentName: 'Bilal Ahmad',
      contact: '+923121234567',
      grossMonthly: 3000,
      discountAmount: 0,
      annualAndOther: 700,
      lateFine: 300,
      receivedBy: null,
    });
    expect((challans[1].totalAfterDue as number) - (challans[1].totalWithinDue as number)).toBe(300);
  });

  it('probes /health, posts bulk challan payload to Python engine, and falls back across candidate paths on 404', async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:bulk-challans');
    URL.revokeObjectURL = vi.fn();

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, engine: 'python-pillow-a4' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4 bulk'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

    try {
      const ok = await tryDownloadBulk3PartChallanPythonPdf(
        [{ student: makeStudent({}), cls: SAMPLE_CLASS, studentFees: [] }],
        { monthYear: 'May 2026' }
      );
      expect(ok).toBe(true);
      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        `${PYTHON_PDF_ENGINE_URL}/health`,
        expect.objectContaining({ method: 'GET' })
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        `${PYTHON_PDF_ENGINE_URL}/api/pdf/challan`,
        expect.objectContaining({ method: 'POST' })
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        3,
        `${PYTHON_PDF_ENGINE_URL}/pdf/challan`,
        expect.objectContaining({ method: 'POST' })
      );

      const sentBody = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body));
      expect(sentBody.printedBy).toBe('Ali (Admin)');
      expect(sentBody.printedByName).toBe('Ali');
      expect(sentBody.printedByRole).toBe('Admin');
      expect(Array.isArray(sentBody.challans)).toBe(true);
      expect(sentBody.challans).toHaveLength(1);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('sends multi-section report payloads with heading, headers, summary, and orientation cleanly', async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:report');
    URL.revokeObjectURL = vi.fn();

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, engine: 'python-pillow-a4' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Blob(['%PDF-1.4 report'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

    const fallbackFn = vi.fn();
    const reportPayload: A4ReportPayload = {
      title: 'Student Financial Statement',
      subtitle: 'Ayesha Bibi (BLS-26-0001)',
      docRef: 'STU-BLS-26-0001',
      schoolName: 'BLS School System',
      orientation: 'landscape',
      summary: [
        { label: 'Total Invoiced', value: 'Rs 6,000' },
        { label: 'Balance Due', value: 'Rs 3,000' },
      ],
      sections: [
        {
          heading: 'Fee Invoices',
          headers: ['Invoice No', 'Month', 'Total', 'Paid', 'Balance', 'Status'],
          rows: [['INV-001', 'May 2026', '3000.00', '0.00', '3000.00', 'PENDING']],
          summary: [{ label: 'Open Invoices', value: '1' }],
        },
      ],
    };

    try {
      const ok = await downloadA4ReportViaPythonOrPrint(reportPayload, fallbackFn);
      expect(ok).toBe(true);
      expect(fallbackFn).not.toHaveBeenCalled();

      expect(fetchSpy).toHaveBeenNthCalledWith(
        1,
        `${PYTHON_PDF_ENGINE_URL}/health`,
        expect.objectContaining({ method: 'GET' })
      );
      expect(fetchSpy).toHaveBeenNthCalledWith(
        2,
        `${PYTHON_PDF_ENGINE_URL}/api/pdf/report`,
        expect.objectContaining({ method: 'POST' })
      );
      const body = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body));
      expect(body.orientation).toBe('landscape');
      expect(body.printedBy).toBe('Ali (Admin)');
      expect(body.printedByName).toBe('Ali');
      expect(body.printedByRole).toBe('Admin');
      expect(body.sections[0].heading).toBe('Fee Invoices');
      expect(body.sections[0].headers).toHaveLength(6);
      expect(body.sections[0].summary).toEqual([{ label: 'Open Invoices', value: '1' }]);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('prevents duplicate actor role suffixes in formatActorLabel and receipt payloads (online & offline)', async () => {
    expect(formatActorLabel('Ali (Admin)', 'Admin')).toBe('Ali (Admin)');
    expect(formatActorLabel('Sara', 'accountant')).toBe('Sara (Accountant)');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockRejectedValueOnce(new Error('offline during post'));

    const okStrict = await tryDownloadPythonA4Pdf(
      'receipt',
      {
        receiptNo: 'REC-001',
        studentName: 'Hamza Khan',
        amountPaid: 3000,
        receivedBy: formatActorLabel('Sara (Accountant)', 'Accountant'),
      },
      'receipt.pdf',
      { enableClientPdfFallback: false }
    );
    expect(okStrict).toBe(false);
    const body = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body));
    expect(body.printedBy).toBe('Ali (Admin)');
    expect(body.receivedBy).toBe('Sara (Accountant)');

    // Smart fallback when Python health check fails offline
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:client-pdf');
    URL.revokeObjectURL = vi.fn();
    try {
      vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED'));
      const smartRes = await downloadSmartA4Pdf(
        'receipt',
        { receiptNo: 'REC-001', studentName: 'Hamza Khan', amountPaid: 3000 },
        'receipt.pdf'
      );
      expect(smartRes.ok).toBe(true);
      expect(smartRes.mode).toBe('client_pdf');
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('keeps Python server.py and a4_pdf_engine.py contracts aligned with frontend routes & schema keys', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const serverSrc = fs.readFileSync(path.join(repoRoot, 'backend_python', 'server.py'), 'utf-8');
    const engineSrc = fs.readFileSync(path.join(repoRoot, 'backend_python', 'a4_pdf_engine.py'), 'utf-8');

    // Server body limit, origins & routes
    expect(serverSrc).toContain('16 * 1024 * 1024');
    for (const origin of [
      'http://127.0.0.1:8080',
      'http://127.0.0.1:5173',
      'http://localhost',
      'https://localhost',
      'capacitor://localhost',
      'app://localhost',
    ]) {
      expect(serverSrc).toContain(origin);
    }
    for (const route of [
      '"/api/pdf/challan"',
      '"/pdf/challan"',
      '"/challan"',
      '"/api/pdf/challans"',
      '"/pdf/challans"',
      '"/api/pdf/receipt"',
      '"/receipt"',
      '"/api/pdf/report"',
      '"/report"',
      '"/api/pdf/id-cards"',
      '"/pdf/id-cards"',
    ]) {
      expect(serverSrc).toContain(route);
    }

    // Engine bulk challans, audit stamps, and report headers/heading/summary support
    expect(engineSrc).toContain('def _render_single_challan_page(');
    expect(engineSrc).toContain('data.get("challans")');
    expect(engineSrc).toContain('def _format_actor_stamp(');
    expect(engineSrc).toContain('printedByName');
    expect(engineSrc).toContain('printedByRole');
    expect(engineSrc).toContain('receivedByName');
    expect(engineSrc).toContain('receivedByRole');
    expect(engineSrc).toContain('sec.get("headers")');
    expect(engineSrc).toContain('sec.get("heading")');
    expect(engineSrc).toContain('data.get("headers")');
    expect(engineSrc).toContain('sec.get("summary")');
    expect(engineSrc).toContain('A4_LANDSCAPE_SIZE if orientation == "landscape"');
  });
});
