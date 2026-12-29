import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildCsvTemplate,
  executeBulkUserImport,
  parseUsersCsvText,
  validateBulkUserRows,
} from '@/lib/users/bulkUserImport';
import {
  DEFAULT_DIRECTORY_FILTERS,
  computeDirectoryCounts,
  filterDirectoryUsers,
} from '@/components/admin/UserBulkToolbar';
import {
  buildIdCardPrintHtml,
  downloadOrPrintA4IdCards,
  mapUsersToIdCards,
} from '@/lib/pdf/idCardPrinter';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  DEFAULT_TENANT_ID,
  setActiveTenantId,
  setImpersonatedTenantId,
} from '@/lib/saas/tenantManager';
import { Class, User } from '@/types';

const SAMPLE_CLASSES: Class[] = [
  {
    id: 'cls-5a',
    name: 'Class 5',
    section: 'A',
    maxStudents: 40,
    defaultMonthlyFee: 3000,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'cls-4b',
    name: 'Class 4',
    section: 'B',
    maxStudents: 40,
    defaultMonthlyFee: 2800,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeUser(overrides: Partial<User>): User {
  return {
    id: overrides.id || 'u-1',
    name: overrides.name || 'Test User',
    role: overrides.role || 'student',
    schoolId: overrides.schoolId || 'STU001',
    password: overrides.password || 'pass123',
    email: overrides.email ?? '',
    phone: overrides.phone ?? '+923001234567',
    whatsappPhone: overrides.whatsappPhone ?? '+923001234567',
    address: overrides.address ?? 'Esakhel, Mianwali',
    classId: overrides.classId ?? 'cls-5a',
    subjects: overrides.subjects ?? [],
    profilePic: overrides.profilePic ?? '',
    status: overrides.status ?? 'active',
    tenantId: overrides.tenantId ?? DEFAULT_TENANT_ID,
    createdAt: overrides.createdAt ?? '2026-02-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 2: Bulk User Import, Smart Directory Filters & A4 ID Cards', () => {
  beforeEach(() => {
    localStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseUsersCsvText (CSV & Excel TSV)', () => {
    it('parses BOM, CRLF, RFC-4180 quoted commas/quotes, and flexible column aliases', () => {
      const csv =
        '\uFEFF"Student_Name","Role","Class_Name","Mobile","WhatsApp_Phone","Father_Name","Reg_No","Monthly_Fee","Address"\r\n' +
        '"Muhammad ""Bilal"" Khan","student","5 (A)","0300-1234567","","Haji Abdul Rehman","BLS-21-0010","3,000","Mohalla Eidgah, Esakhel"\r\n' +
        '"Sadia Parveen","teacher","Class 4 (B)","03334455667","00923334455667","","","35000","Main Bazar, Esakhel"\r\n';

      const result = parseUsersCsvText(csv);
      expect(result.delimiter).toBe(',');
      expect(result.rows).toHaveLength(2);

      expect(result.rows[0].name).toBe('Muhammad "Bilal" Khan');
      expect(result.rows[0].role).toBe('student');
      expect(result.rows[0].className).toBe('5 (A)');
      expect(result.rows[0].phone).toBe('0300-1234567');
      expect(result.rows[0].fatherName).toBe('Haji Abdul Rehman');
      expect(result.rows[0].regNo).toBe('BLS-21-0010');
      expect(result.rows[0].monthlyFee).toBe(3000);
      expect(result.rows[0].address).toBe('Mohalla Eidgah, Esakhel');

      expect(result.rows[1].name).toBe('Sadia Parveen');
      expect(result.rows[1].role).toBe('teacher');
      expect(result.rows[1].monthlySalary).toBeUndefined();
    });

    it('parses Excel tab-separated (TSV) copy-paste cleanly', () => {
      const tsv =
        'full_name\trole\tclass\tphone\twhatsapp\tmonthly_salary\tdesignation\n' +
        'Ustad Tariq Mahmood\tteacher\tClass 5\t03459876543\t0345-9876543\t42000\tSenior Math Teacher\n';

      const result = parseUsersCsvText(tsv);
      expect(result.delimiter).toBe('\t');
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].name).toBe('Ustad Tariq Mahmood');
      expect(result.rows[0].role).toBe('teacher');
      expect(result.rows[0].className).toBe('Class 5');
      expect(result.rows[0].monthlySalary).toBe(42000);
      expect(result.rows[0].designation).toBe('Senior Math Teacher');
    });

    it('builds valid downloadable student and staff CSV templates with +923... phones', () => {
      const studentCsv = buildCsvTemplate('student');
      const staffCsv = buildCsvTemplate('staff');

      const parsedStudents = parseUsersCsvText(studentCsv);
      const parsedStaff = parseUsersCsvText(staffCsv);

      expect(parsedStudents.rows.length).toBeGreaterThanOrEqual(2);
      expect(parsedStudents.rows[0].phone).toMatch(/^\+923\d{9}$/);
      expect(parsedStaff.rows.length).toBeGreaterThanOrEqual(2);
      expect(parsedStaff.rows[0].phone).toMatch(/^\+923\d{9}$/);
    });
  });

  describe('validateBulkUserRows & executeBulkUserImport', () => {
    it('normalizes PK phones, resolves classes, rejects admin/superadmin & duplicates, and flags warnings', () => {
      const existingUsers: User[] = [
        makeUser({
          id: 'u-existing',
          name: 'Existing Student',
          role: 'student',
          schoolId: 'STU001',
          regNo: 'BLS-21-0001',
          email: 'existing@blsschool.edu.pk',
        }),
      ];

      const csv = [
        'name,role,class,phone,whatsapp,father_name,email,reg_no,b_form',
        'Valid Student,student,5 (A),03001234567,,Haji Khan,valid.stu@blsschool.edu.pk,BLS-21-0002,38301-1234567-1',
        'Admin Attempt,admin,Class 5,03001234568,,,admin2@blsschool.edu.pk,,',
        'SuperAdmin Attempt,superadmin,,03001234569,,,sup2@blsschool.edu.pk,,',
        ',student,Class 5,03001234570,,,,,',
        'Dup Reg Student,student,Class 5,03001234571,,,dup1@blsschool.edu.pk,BLS-21-0001,38301-1234567-2',
        'Dup Email Student,student,Class 5,03001234572,,,EXISTING@blsschool.edu.pk,BLS-21-0003,38301-1234567-3',
        'Dup In Csv One,student,Class 5,03001234573,03001234573,Father X,same@blsschool.edu.pk,BLS-21-0099,38301-1234567-4',
        'Dup In Csv Two,student,Class 5,03001234574,03001234574,Father Y,same@blsschool.edu.pk,BLS-21-0099,38301-1234567-5',
        'Warning Student,student,Class 99,12345,,,,,38301-1234567-6',
      ].join('\n');

      const parsed = parseUsersCsvText(csv);
      const result = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers,
        classes: SAMPLE_CLASSES,
      });

      expect(result.summary.total).toBe(9);
      // Row 1: valid
      expect(result.rows[0].status).toBe('valid');
      expect(result.rows[0].normalized.classId).toBe('cls-5a');
      expect(result.rows[0].normalized.phone).toBe('+923001234567');
      expect(result.rows[0].normalized.whatsappPhone).toBe('+923001234567');

      // Row 2 & 3: admin / superadmin rejected
      expect(result.rows[1].status).toBe('error');
      expect(result.rows[1].errors.join(' ')).toMatch(/restricted/i);
      expect(result.rows[2].status).toBe('error');
      expect(result.rows[2].errors.join(' ')).toMatch(/restricted/i);

      // Row 4: missing name
      expect(result.rows[3].status).toBe('error');
      expect(result.rows[3].errors.join(' ')).toMatch(/name is required/i);

      // Row 5: duplicate regNo against existingUsers
      expect(result.rows[4].status).toBe('error');
      expect(result.rows[4].errors.join(' ')).toMatch(/Duplicate Reg No/i);

      // Row 6: duplicate email against existingUsers (case-insensitive)
      expect(result.rows[5].status).toBe('error');
      expect(result.rows[5].errors.join(' ')).toMatch(/Duplicate email/i);

      // Row 7 valid, Row 8 duplicate regNo & email inside CSV
      expect(result.rows[6].status).toBe('valid');
      expect(result.rows[7].status).toBe('error');
      expect(result.rows[7].errors.join(' ')).toMatch(/found in CSV/i);

      // Row 9: warning (unmatched class & invalid PK phone)
      expect(result.rows[8].status).toBe('warning');
      expect(result.rows[8].canImport).toBe(true);
      expect(result.rows[8].warnings.length).toBeGreaterThanOrEqual(2);
    });

    it('executes sequential bulk user import and logs campus activity', async () => {
      const csv = [
        'name,role,class,phone,father_name,b_form',
        'Bilal Ahmed,student,Class 5 (A),03001112223,Tariq Ahmed,38301-2222333-4',
        'Hina Fatima,teacher,Class 4 (B),03339998887,,',
        'Bad Admin,admin,Class 5 (A),03004445556,,',
      ].join('\n');

      const parsed = parseUsersCsvText(csv);
      const validated = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers: [],
        classes: SAMPLE_CLASSES,
      });

      const execResult = await executeBulkUserImport({
        validRows: validated.rows,
        existingUsers: [],
        classes: SAMPLE_CLASSES,
        actorName: 'Principal Imran',
        actorRole: 'principal',
      });

      expect(execResult.created).toHaveLength(2);
      expect(execResult.failed).toHaveLength(0);
      expect(execResult.created[0].phone).toBe('+923001112223');
      expect(execResult.created[0].classId).toBe('cls-5a');
      expect(execResult.created[0].regNo).toMatch(/^BLS-/);
      expect(execResult.created[1].role).toBe('teacher');

      const logs = reactiveStore.getCollection<{ action: string; type: string }>(
        'activityLogs',
        DEFAULT_TENANT_ID
      );
      expect(logs.some((l) => l.action.includes('Bulk User Import'))).toBe(true);
    });

    it('preserves bFormNumber and assigns deterministic householdId for student-only CSV imports (BUG-010)', async () => {
      const csv = [
        'name,role,class,phone,father_name,father_cnic,b_form_number',
        'Hamza Raza,student,Class 5 (A),03001112233,Raza Khan,38302-1122334-5,38302-1000001-1',
        'Ayesha Raza,student,Class 4 (B),03001112233,Raza Khan,38302-1122334-5,38302-1000002-3',
        'Usman Ali,student,Class 5 (A),03005556677,Ali Nawaz,,38302-2000003-5',
      ].join('\n');

      const parsed = parseUsersCsvText(csv);
      const validated = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers: [],
        classes: SAMPLE_CLASSES,
      });

      expect(validated.rows[0].normalized.bFormNumber).toBe('38302-1000001-1');
      expect(validated.rows[1].normalized.bFormNumber).toBe('38302-1000002-3');
      expect(validated.rows[2].normalized.bFormNumber).toBe('38302-2000003-5');

      const execResult = await executeBulkUserImport({
        validRows: validated.rows,
        existingUsers: [],
        classes: SAMPLE_CLASSES,
        actorName: 'Principal Imran',
        actorRole: 'principal',
      });

      expect(execResult.created).toHaveLength(3);
      expect(execResult.failed).toHaveLength(0);

      const [hamza, ayesha, usman] = execResult.created;
      expect(hamza.bFormNumber).toBe('38302-1000001-1');
      expect(ayesha.bFormNumber).toBe('38302-1000002-3');
      expect(usman.bFormNumber).toBe('38302-2000003-5');

      expect(hamza.householdId).toBe('hh-3830211223345');
      expect(ayesha.householdId).toBe('hh-3830211223345');
      expect(usman.householdId).toBe('hh-3005556677');

      const storedUsers = reactiveStore.getCollection<User>('users', DEFAULT_TENANT_ID);
      const storedHamza = storedUsers.find((u) => u.id === hamza.id);
      const storedUsman = storedUsers.find((u) => u.id === usman.id);
      expect(storedHamza?.bFormNumber).toBe('38302-1000001-1');
      expect(storedHamza?.householdId).toBe('hh-3830211223345');
      expect(storedUsman?.bFormNumber).toBe('38302-2000003-5');
      expect(storedUsman?.householdId).toBe('hh-3005556677');
    });
  });

  describe('filterDirectoryUsers & computeDirectoryCounts', () => {
    const dirUsers: User[] = [
      makeUser({
        id: 'stu-complete',
        name: 'Ahsan Ali',
        role: 'student',
        schoolId: 'STU001',
        regNo: 'BLS-21-0001',
        classId: 'cls-5a',
        profilePic: 'data:image/png;base64,AAAA',
        whatsappPhone: '+923001111111',
        fatherName: 'Zafar Ali',
        fatherCnic: '38302-1111111-1',
        documents: {
          schoolCertAttached: true,
          formBAttached: true,
          fatherCnicAttached: true,
          picsAttached: true,
        },
      }),
      makeUser({
        id: 'stu-missing',
        name: 'Zainab Bibi',
        role: 'student',
        schoolId: 'STU002',
        regNo: 'BLS-21-0002',
        classId: 'cls-4b',
        profilePic: '',
        whatsappPhone: '',
        documents: {
          schoolCertAttached: true,
          formBAttached: false,
          fatherCnicAttached: true,
          picsAttached: false,
        },
      }),
      makeUser({
        id: 'par-linked',
        name: 'Zafar Ali Parent',
        role: 'parent',
        schoolId: 'PAR001',
        classId: '',
        studentIds: ['stu-complete'],
        profilePic: 'data:image/png;base64,BBBB',
        whatsappPhone: '+923001111111',
      }),
      makeUser({
        id: 'par-unlinked',
        name: 'Orphan Parent',
        role: 'parent',
        schoolId: 'PAR002',
        classId: '',
        studentIds: [],
        profilePic: '',
        whatsappPhone: '+923002222222',
      }),
      makeUser({
        id: 'tch-archived',
        name: 'Former Teacher',
        role: 'teacher',
        schoolId: 'TCH009',
        classId: '',
        status: 'inactive',
        isArchived: true,
        profilePic: '',
        whatsappPhone: '',
      }),
    ];

    it('filters by missing_docs, missing_photo, unlinked_parent, missing_whatsapp, archived, and searchQuery', () => {
      const missingDocs = filterDirectoryUsers(dirUsers, {
        ...DEFAULT_DIRECTORY_FILTERS,
        quickFlag: 'missing_docs',
      });
      expect(missingDocs.map((u) => u.id)).toEqual(['stu-missing']);

      const missingPhoto = filterDirectoryUsers(dirUsers, {
        ...DEFAULT_DIRECTORY_FILTERS,
        quickFlag: 'missing_photo',
      });
      expect(missingPhoto.map((u) => u.id)).toEqual(['stu-missing', 'par-unlinked', 'tch-archived']);

      const unlinkedParent = filterDirectoryUsers(dirUsers, {
        ...DEFAULT_DIRECTORY_FILTERS,
        quickFlag: 'unlinked_parent',
      });
      expect(unlinkedParent.map((u) => u.id)).toEqual(['stu-missing', 'par-unlinked']);

      const archived = filterDirectoryUsers(dirUsers, {
        ...DEFAULT_DIRECTORY_FILTERS,
        statusFilter: 'archived',
      });
      expect(archived.map((u) => u.id)).toEqual(['tch-archived']);

      const byFatherCnic = filterDirectoryUsers(dirUsers, {
        ...DEFAULT_DIRECTORY_FILTERS,
        searchQuery: '38302-1111111-1',
      });
      expect(byFatherCnic.map((u) => u.id)).toEqual(['stu-complete']);

      const counts = computeDirectoryCounts(dirUsers);
      expect(counts.total).toBe(5);
      expect(counts.archived).toBe(1);
      expect(counts.missing_docs).toBe(1);
      expect(counts.missing_whatsapp).toBe(2);
    });
  });

  describe('A4 Photo ID Cards HTML & Python PDF Engine Fallback', () => {
    it('builds Portrait A4 2x4 ID Card HTML with @page rules, +923... phones, QR SVG, role stamps & pagination', () => {
      localStorage.setItem(
        'bls_session',
        JSON.stringify({ name: 'Tariq Aziz', role: 'principal', schoolId: 'PRN001' })
      );

      const tenUsers: User[] = Array.from({ length: 10 }, (_, idx) =>
        makeUser({
          id: `u-${idx + 1}`,
          name: `Student ${idx + 1}`,
          role: idx === 0 ? 'teacher' : idx === 1 ? 'accountant' : 'student',
          schoolId: idx === 0 ? 'TCH001' : idx === 1 ? 'ACC001' : `STU00${idx + 1}`,
          regNo: idx >= 2 ? `BLS-21-000${idx + 1}` : undefined,
          phone: `0300123456${idx}`,
          whatsappPhone: '',
          classId: 'cls-5a',
          designation: idx === 0 ? 'Physics Teacher' : idx === 1 ? 'Accounts Officer' : undefined,
        })
      );

      const cards = mapUsersToIdCards(tenUsers, SAMPLE_CLASSES);
      expect(cards[0].emergencyPhone).toBe('+923001234560');

      const html = buildIdCardPrintHtml(cards, { schoolName: 'BLS Esakhel Campus' });

      expect(html).toContain('size: A4 portrait');
      expect(html).toContain('85.6mm');
      expect(html).toContain('FOLD');
      expect(html).toContain('break-inside: avoid');
      expect(html).toContain('TEACHER');
      expect(html).toContain('ACCOUNTANT');
      expect(html).toContain('STUDENT');
      expect(html).toContain('+923001234560');
      expect(html).toContain('<svg');
      expect(html).toContain('Printed By: <strong>Tariq Aziz (Principal)</strong>');
      expect(html).toContain('Page 1 of 3');
      expect(html).toContain('Page 3 of 3');

      const duplexHtml = buildIdCardPrintHtml(cards, {
        schoolName: 'BLS Esakhel Campus',
        printLayoutMode: 'duplex_sheet',
      });
      expect(duplexHtml).toContain('Page 1 of 4');
      expect(duplexHtml).toContain('Page 4 of 4');
    });

    it('uses Python PDF engine when online and falls back cleanly to window.open Print Preview when offline', async () => {
      const sampleUsers = [
        makeUser({
          id: 'u-1',
          name: 'Hamza Khan',
          role: 'student',
          schoolId: 'STU001',
          regNo: 'BLS-21-0001',
          phone: '03121234567',
        }),
      ];

      // 1. Online Python PDF response
      const originalCreateObjectUrl = URL.createObjectURL;
      const originalRevokeObjectUrl = URL.revokeObjectURL;
      const createObjectUrlMock = vi.fn().mockReturnValue('blob:mock-idcards');
      const revokeObjectUrlMock = vi.fn();
      URL.createObjectURL = createObjectUrlMock;
      URL.revokeObjectURL = revokeObjectUrlMock;

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(new Blob(['%PDF-1.4 mock'], { type: 'application/pdf' }), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        })
      );

      const onlineRes = await downloadOrPrintA4IdCards(sampleUsers, SAMPLE_CLASSES);
      expect(onlineRes).toEqual({ ok: true, mode: 'python_pdf', count: 1 });
      expect(fetchSpy).toHaveBeenCalledWith(
        'http://127.0.0.1:8787/api/pdf/id-cards',
        expect.objectContaining({ method: 'POST' })
      );
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;

      // 2. Offline / network error fallback -> window.open
      fetchSpy.mockRejectedValueOnce(new Error('Connection refused'));
      const docWriteSpy = vi.fn();
      const docOpenSpy = vi.fn();
      const docCloseSpy = vi.fn();
      const openSpy = vi.spyOn(window, 'open').mockReturnValue({
        document: {
          open: docOpenSpy,
          write: docWriteSpy,
          close: docCloseSpy,
        },
      } as unknown as Window);

      const fallbackRes = await downloadOrPrintA4IdCards(sampleUsers, SAMPLE_CLASSES, {
        printedByName: 'Admin Zahid',
        printedByRole: 'Admin',
      });

      expect(fallbackRes).toEqual({ ok: true, mode: 'print_preview', count: 1 });
      expect(openSpy).toHaveBeenCalledWith('', '_blank');
      expect(docWriteSpy).toHaveBeenCalledWith(
        expect.stringContaining('Printed By: <strong>Admin Zahid (Admin)</strong>')
      );
    });
  });
});
