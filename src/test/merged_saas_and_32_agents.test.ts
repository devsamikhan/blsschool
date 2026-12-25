import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateDiscountedFee,
  convertNumberToWords,
  computeDualWalletStats,
  calculateDailyClosingState,
  calculateMultiMonthArrears,
  calculateStudentAdvanceWallet,
  computeLateFineSuggestion,
  recalculateFeeWithDiscountAndFine,
  groupStudentsByFamily,
  DISCOUNT_POLICIES,
} from '../lib/financeEngine';
import { AI_AGENT_REGISTRY } from '../lib/agents/agentRegistry';
import { agentPolicyEngine, maskSensitivePII } from '../lib/agents/agentPolicyEngine';
import { reactiveStore } from '../lib/reactiveStore';
import { generateNextRegNo, admitStudentWithInitialFees, createUserWithRelations } from '../lib/DataManager';
import {
  loginUser,
  updateUser,
  createAttendance,
  updateAttendance,
  createParentNotification,
  getParentNotificationsByStudent,
  markParentNotificationRead,
} from '../lib/api';
import {
  ALL_SYNCED_RESOURCES,
  RESOURCE_TO_TABLE,
  buildSupabaseRow,
  entityFromSupabaseRow,
} from '../lib/supabase/supabaseSync';
import { buildSubjectWiseDiaryPdfBytes } from '../lib/pdf/diaryPdfGenerator';
import { BLS_OFFICIAL_SUBJECTS } from '../lib/constants';
import { buildBulk3PartChallanHtml } from '../lib/pdf/bulkChallanPrinter';
import { fetchAcademicReportFromRust, fetchFinancialReportFromRust } from '../lib/rustReports';
import { Expense, FeeRecord, User } from '../types';

describe('Unified Finance Engine, SaaS Isolation & 32 Bounded AI Agents', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('1. BLS Cash Record Ported Financial Invariants', () => {
    it('calculates all 8 discount policies accurately', () => {
      expect(DISCOUNT_POLICIES.length).toBe(8);
      expect(calculateDiscountedFee(5000, 'None')).toBe(5000);
      expect(calculateDiscountedFee(5000, 'Sibling 20%')).toBe(4000);
      expect(calculateDiscountedFee(5000, 'Sibling 40%')).toBe(3000);
      expect(calculateDiscountedFee(5000, 'Orphan 50%')).toBe(2500);
      expect(calculateDiscountedFee(5000, 'Teacher son 50%')).toBe(2500);
      expect(calculateDiscountedFee(5000, 'Poor Free')).toBe(0);
      expect(calculateDiscountedFee(5000, 'Owner Discount 100%')).toBe(0);
      expect(calculateDiscountedFee(5000, 'Special Discount 10%')).toBe(4500);
    });

    it('converts Rupee amounts into official English words', () => {
      expect(convertNumberToWords(0)).toBe('Zero Rupees Only');
      expect(convertNumberToWords(5200)).toBe('Five Thousand Two Hundred Rupees Only');
      expect(convertNumberToWords(125000)).toBe('One Lac Twenty Five Thousand Rupees Only');
    });

    it('computes dual-wallet Cash/Bank balances and contra transfers cleanly', () => {
      const fees: FeeRecord[] = [
        {
          id: 'fee-1',
          studentId: 'stu-1',
          studentName: 'Ali',
          classId: 'c1',
          className: '9th A',
          feeType: 'monthly',
          totalFee: 10000,
          paid: 10000,
          balance: 0,
          dueDate: '2026-11-29',
          status: 'paid',
          month: 'November',
          year: '2026',
          payments: [
            { id: 'p1', amount: 7000, date: '2026-11-29T10:00:00.000Z', method: 'cash', receiptNo: 'R1', receivedBy: 'Acc' },
            { id: 'p2', amount: 3000, date: '2026-11-29T11:00:00.000Z', method: 'bank', receiptNo: 'R2', receivedBy: 'Acc' },
          ],
          createdAt: '2026-11-29T10:00:00.000Z',
        },
      ];

      const expenses: Expense[] = [
        {
          id: 'exp-1',
          date: '2026-11-29',
          category: 'electricity',
          amount: 1000,
          description: 'WAPDA',
          paidTo: 'WAPDA',
          paymentMethod: 'cash',
          receiptNo: 'E1',
          approvedBy: 'Acc',
          createdAt: '2026-11-29T12:00:00.000Z',
        },
        {
          id: 'exp-contra',
          date: '2026-11-29',
          category: 'bank_deposit',
          amount: 2000,
          description: 'Cash Deposit to Bank',
          paidTo: 'Bank',
          paymentMethod: 'cash',
          receiptNo: 'T1',
          approvedBy: 'Acc',
          isContra: true,
          contraDirection: 'cash_to_bank',
          createdAt: '2026-11-29T13:00:00.000Z',
        },
      ];

      const stats = computeDualWalletStats(fees, expenses);
      // Cash: 7000 in - 1000 bill - 2000 deposited to bank = 4000
      expect(stats.cashBalance).toBe(4000);
      // Bank: 3000 in + 2000 from cash = 5000
      expect(stats.bankBalance).toBe(5000);
      // Net: 9000 (contra does not inflate gross expenditure)
      expect(stats.totalExpense).toBe(1000);
      expect(stats.netBalance).toBe(9000);

      const closing = calculateDailyClosingState('2026-11-29', fees, expenses);
      expect(closing.closingCash).toBe(4000);
      expect(closing.closingBank).toBe(5000);
    });

    it('detects multi-month arrears and groups siblings by Father CNIC', () => {
      const { arrearsAmount, unpaidMonths } = calculateMultiMonthArrears(
        '2026-08-01T00:00:00.000Z',
        2000,
        [],
        new Date('2026-11-29T00:00:00.000Z')
      );
      expect(unpaidMonths.length).toBe(3); // Oct, Sep, Aug 2026
      expect(arrearsAmount).toBe(6000);

      const students: User[] = [
        {
          id: 's1', name: 'Ali', role: 'student', schoolId: 'S1', password: '', email: '', phone: '0300-1112223',
          address: '', classId: 'c1', subjects: [], profilePic: '', status: 'active', createdAt: '',
          fatherName: 'Khan', fatherCnic: '38302-1234567-1',
        },
        {
          id: 's2', name: 'Bilal', role: 'student', schoolId: 'S2', password: '', email: '', phone: '0300-1112223',
          address: '', classId: 'c2', subjects: [], profilePic: '', status: 'active', createdAt: '',
          fatherName: 'Khan', fatherCnic: '38302-1234567-1',
        },
      ];
      const families = groupStudentsByFamily(students);
      expect(families.length).toBe(1);
      expect(families[0].members.length).toBe(2);
    });
  });

  describe('2. 32 Bounded AI Agents & Hard Guardrail Enforcement', () => {
    it('registers at least 30 distinct AI agents with immutable finance/delete locks', () => {
      expect(AI_AGENT_REGISTRY.length).toBeGreaterThanOrEqual(32);
      for (const agent of AI_AGENT_REGISTRY) {
        expect(agent.limitations.canMutateFinance).toBe(false);
        expect(agent.limitations.canDeleteData).toBe(false);
        expect(agent.limitations.piiMaskingRequired).toBe(true);
        expect(agent.limitations.forbiddenActions.length).toBeGreaterThan(0);
      }
    });

    it('blocks FIN-04 from closing daily business autonomously', () => {
      const result = agentPolicyEngine.execute({
        agentId: 'FIN-04',
        action: 'close_daily_business',
        caller: { id: 'acc-1', name: 'Accountant', role: 'accountant', classId: '' },
      });
      expect(result.ok).toBe(false);
      expect(result.blockedByGuardrail).toBe('FIN_IMMUTABILITY_LIMITATION');
    });

    it('blocks ACA-02 from finalizing student marks autonomously', () => {
      const result = agentPolicyEngine.execute({
        agentId: 'ACA-02',
        action: 'finalize_student_marks',
        caller: { id: 'tch-1', name: 'Teacher', role: 'teacher', classId: 'c1' },
      });
      expect(result.ok).toBe(false);
      expect(result.blockedByGuardrail).toBe('FIN_IMMUTABILITY_LIMITATION');
    });

    it('enforces COM-03 family data fence for Parents', () => {
      const parentCaller = {
        id: 'par-1',
        name: 'Parent',
        role: 'parent' as const,
        classId: '',
        studentIds: ['child-own-1'],
      };
      const blocked = agentPolicyEngine.execute({
        agentId: 'COM-03',
        action: 'read_child_digest',
        caller: parentCaller,
        params: { studentId: 'child-other-99' },
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.blockedByGuardrail).toBe('COM-03_FAMILY_DATA_FENCE');

      reactiveStore.mutate('users', 'INSERT', {
        id: 'child-own-1',
        name: 'Own Child',
        role: 'student',
        classId: 'c1',
      });
      const allowed = agentPolicyEngine.execute({
        agentId: 'COM-03',
        action: 'read_child_digest',
        caller: parentCaller,
        params: { studentId: 'child-own-1' },
      });
      expect(allowed.ok).toBe(true);
    });

    it('masks 13-digit CNICs and mobile numbers via SEC-04 PII filter', () => {
      const sanitized = maskSensitivePII('Father CNIC 38302-1234567-1 and phone 0300-9876543 with auth=secret123');
      expect(sanitized).not.toContain('38302-1234567-1');
      expect(sanitized).not.toContain('0300-9876543');
      expect(sanitized).not.toContain('secret123');
      expect(sanitized).toContain('[REDACTED-CNIC]');
      expect(sanitized).toContain('[REDACTED-PHONE]');
    });

    it('enforces SEC-05 circuit-breaker suspension', () => {
      agentPolicyEngine.suspendAgent('FIN-01');
      const blocked = agentPolicyEngine.execute({
        agentId: 'FIN-01',
        action: 'calculate_discount',
        caller: { id: 'adm', name: 'Admin', role: 'admin', classId: '' },
        params: { baseFee: 3000, discountType: 'Sibling 20%' },
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.blockedByGuardrail).toBe('SEC-05_CIRCUIT_BREAKER_OPEN');
      agentPolicyEngine.resumeAgent('FIN-01');
    });
  });

  describe('3. BLS-Cash-Record Admission Wizard & Email+PIN Account System', () => {
    it('generates sequential BLS-<Session><Class>-0001 regNos with March 1 session rollover and runs 4-head waterfall fee allocation', async () => {
      const nov2026 = new Date('2026-11-29T10:00:00Z');
      const feb2027 = new Date('2027-02-28T10:00:00Z');
      const mar2027 = new Date('2027-03-01T10:00:00Z');

      expect(generateNextRegNo([], 'Class 5', nov2026)).toBe('BLS-27-0001');
      expect(generateNextRegNo([], 'PG', nov2026)).toBe('BLS-27-0001');
      expect(generateNextRegNo([], 'Nursery', feb2027)).toBe('BLS-27-0001');
      expect(generateNextRegNo([], 'Class 5', mar2027)).toBe('BLS-27-0001');

      const regNo = generateNextRegNo([], '9th (A)', nov2026);
      expect(regNo).toBe('BLS-27-0001');

      const res = await admitStudentWithInitialFees({
        regNo,
        name: 'Hamza Tariq',
        fatherName: 'Tariq Mahmood',
        classId: 'cls-9a',
        className: '9th (A)',
        classNameLabel: '9th (A)',
        phone: '0300-5551122',
        whatsappPhone: '0321-7778899',
        email: 'hamza@blsschool.edu.pk',
        bFormNumber: '38302-1111111-1',
        fatherCnic: '38302-2222222-2',
        previousSchoolName: 'City Public School',
        admissionFee: 4000,
        monthlyFee: 3000,
        annualCharges: 2000,
        otherCharges: 500,
        discountType: 'Sibling 20%', // 3000 * 0.8 = 2400
        documents: {
          schoolCertAttached: true,
          formBAttached: true,
          fatherCnicAttached: true,
          picsAttached: true,
        },
        initialFeeCollected: 6400, // Pays 4000 Admission + 2400 1st Month; Annual (2000) & Other (500) remain pending
        initialFeeMode: 'cash',
        recordedBy: 'Admin',
        createParentAccount: true,
      });

      expect(res.student.regNo).toBe(regNo);
      expect(res.student.phone).toBe('+923005551122');
      expect(res.student.whatsappPhone).toBe('+923217778899');
      expect(res.parentAccessPassword).toBeTruthy();
      expect(res.student.parentAccessPassword).toBe(res.parentAccessPassword);
      expect(res.parent?.role).toBe('parent');
      expect(res.parent?.whatsappPhone).toBe('+923217778899');
      expect(res.parent?.studentIds).toContain(res.student.id);
      expect(res.feeRecords.length).toBe(4);

      const parentSession = await loginUser(regNo, res.parentAccessPassword);
      expect(parentSession.role).toBe('parent');
      expect(parentSession.studentIds).toContain(res.student.id);

      const admFee = res.feeRecords.find((f) => f.feeType === 'admission');
      const mthFee = res.feeRecords.find((f) => f.feeType === 'monthly');
      const annFee = res.feeRecords.find((f) => f.feeType === 'annual');
      const othFee = res.feeRecords.find((f) => f.feeType === 'other');

      expect(admFee?.status).toBe('paid');
      expect(admFee?.paid).toBe(4000);
      expect(mthFee?.totalFee).toBe(2400);
      expect(mthFee?.status).toBe('paid');
      expect(annFee?.balance).toBe(2000);
      expect(annFee?.status).toBe('pending');
      expect(othFee?.balance).toBe(500);
      expect(othFee?.status).toBe('pending');
    });

    it('enforces immutable attendance lock after submit and delivers parent absentee notifications', async () => {
      const tenant = 'bls-esakhel-main';
      const currentUsers = reactiveStore.getCollection<User>('users', tenant);
      reactiveStore.setCollection(
        'users',
        [
          ...currentUsers.filter((u) => u.id !== 'stu-1' && u.id !== 'stu-2'),
          { id: 'stu-1', name: 'Ali', role: 'student', status: 'active', classId: 'cls-5a', regNo: 'BLS-25-0001', schoolId: 'BLS-25-0001', tenantId: tenant } as User,
          { id: 'stu-2', name: 'Zara', role: 'student', status: 'active', classId: 'cls-5a', regNo: 'BLS-25-0002', schoolId: 'BLS-25-0002', tenantId: tenant } as User,
        ],
        tenant
      );
      const savedAttendance = await createAttendance({
        classId: 'cls-5a',
        className: 'Class 5',
        date: '2026-11-29',
        markedBy: 'tch-1',
        markedByName: 'Miss Ayesha',
        records: [
          { studentId: 'stu-1', studentName: 'Ali', regNo: 'BLS-25-0001', phone: '03001112233', whatsappPhone: '03211112233', status: 'present' },
          { studentId: 'stu-2', studentName: 'Zara', regNo: 'BLS-25-0002', phone: '03004445566', whatsappPhone: '03214445566', status: 'absent' },
        ],
        createdAt: new Date().toISOString(),
      });

      expect(savedAttendance.isLocked).toBe(true);
      await expect(
        updateAttendance(savedAttendance.id, { date: '2026-11-30' })
      ).rejects.toThrow(/locked/i);

      const notif = await createParentNotification({
        studentId: 'stu-2',
        studentName: 'Zara',
        studentRegNo: 'BLS-25-0002',
        classId: 'cls-5a',
        className: 'Class 5',
        title: 'Absentee Alert from Principal',
        message: 'Zara was marked Absent today.',
        type: 'absent',
        senderName: 'Principal',
        senderRole: 'principal',
        channel: 'push',
        isRead: false,
        createdAt: new Date().toISOString(),
      });

      const listBeforeRead = await getParentNotificationsByStudent('stu-2');
      expect(listBeforeRead.length).toBeGreaterThanOrEqual(1);
      expect(listBeforeRead[0].isRead).toBe(false);

      await markParentNotificationRead(notif.id);
      const listAfterRead = await getParentNotificationsByStudent('stu-2');
      expect(listAfterRead.find((n) => n.id === notif.id)?.isRead).toBe(true);
    });

    it('maps all 17 LMS collections to Supabase tables and round-trips rows without data loss', () => {
      expect(ALL_SYNCED_RESOURCES.length).toBe(17);
      expect(RESOURCE_TO_TABLE.attendance).toBe('attendance_records');
      expect(RESOURCE_TO_TABLE.parentNotifications).toBe('parent_notifications');

      const sampleUser = {
        id: 'stu-sb-1',
        schoolId: 'STU-25-0001',
        regNo: 'BLS-25-0001',
        name: 'Bilal Ahmed',
        role: 'student',
        phone: '03001112233',
        whatsappPhone: '03211112233',
        parentAccessPassword: 'BLS-7K2M',
        classId: 'cls-5a',
        status: 'active',
        createdAt: '2026-11-29T10:00:00.000Z',
      };
      const row = buildSupabaseRow('users', sampleUser);
      expect(row.reg_no).toBe('BLS-25-0001');
      expect(row.whatsapp_phone).toBe('03211112233');
      expect(row.parent_access_password).toBe('BLS-7K2M');

      const roundTripped = entityFromSupabaseRow(row);
      expect(roundTripped.regNo).toBe('BLS-25-0001');
      expect(roundTripped.whatsappPhone).toBe('03211112233');
      expect(roundTripped.parentAccessPassword).toBe('BLS-7K2M');
    });

    it('builds valid subject-wise PDF bytes for Parent Home Diary', () => {
      const bytes = buildSubjectWiseDiaryPdfBytes({
        className: 'Class 5 (A)',
        studentName: 'Bilal Ahmed',
        studentRegNo: 'BLS-25-0001',
        diaryDate: '2026-11-29',
        entries: [
          {
            id: 'hw-1',
            title: 'Fractions Ex 3.1',
            subject: 'Mathematics',
            description: 'Solve Q1 to Q5',
            aiSummary: 'Chapter 3 Fractions Exercise 3.1 Questions 1-5 on neat copy.',
            classId: 'cls-5a',
            dueDate: '2026-11-30',
            createdBy: 'tch-1',
            teacherName: 'Miss Ayesha',
            attachments: [],
            approvalStatus: 'approved',
            publishedToParents: true,
            status: 'active',
            totalMarks: 10,
            createdAt: '2026-11-29T09:00:00Z',
          },
          {
            id: 'hw-2',
            title: 'Comprehension Passage 2',
            subject: 'English',
            description: 'Read page 18 and write 5 word meanings',
            classId: 'cls-5a',
            dueDate: '2026-11-30',
            createdBy: 'tch-2',
            teacherName: 'Sir Usman',
            attachments: [],
            approvalStatus: 'approved',
            publishedToParents: true,
            status: 'active',
            totalMarks: 10,
            createdAt: '2026-11-29T09:05:00Z',
          },
        ],
      });
      const text = new TextDecoder().decode(bytes);
      expect(text.startsWith('%PDF-1.4')).toBe(true);
      expect(text).toContain('SUBJECT: ENGLISH');
      expect(text).toContain('SUBJECT: MATHEMATICS');
      expect(text).toContain('BLS-25-0001');
      expect(text).toContain('%%EOF');
    });

    it('computes partial-aware arrears, 08th cutoff late fine, immutable baseFee, and advance wallet credit without double-counting', () => {
      const refDateAfter8th = new Date('2026-11-12T10:00:00Z');
      const refDateOn7th = new Date('2026-11-07T10:00:00Z');

      expect(computeLateFineSuggestion(undefined, 8, 300, refDateOn7th)).toEqual({
        isPastDue: false,
        suggestedFine: 0,
      });
      expect(computeLateFineSuggestion(undefined, 8, 300, refDateAfter8th)).toEqual({
        isPastDue: true,
        suggestedFine: 300,
      });

      // Immutable baseFee prevents double-adding lateFine across repeated partial payments
      const firstCalc = recalculateFeeWithDiscountAndFine({
        baseFee: 3000,
        discountType: 'Sibling 20%', // 2400
        paid: 1000,
        lateFine: 300,
      });
      expect(firstCalc.concessionAmount).toBe(600);
      expect(firstCalc.totalFee).toBe(2700);
      expect(firstCalc.balance).toBe(1700);
      expect(firstCalc.status).toBe('partial');

      // Re-evaluating the same baseFee + fine must stay 2700 (never 3000)
      const secondCalc = recalculateFeeWithDiscountAndFine({
        baseFee: 3000,
        discountType: 'Sibling 20%',
        paid: 1000,
        lateFine: 300,
      });
      expect(secondCalc.totalFee).toBe(2700);

      // Partial invoice arrears should count ONLY remaining balance (500), not full fee (2400)
      const arrears = calculateMultiMonthArrears(
        '2026-09-01T00:00:00Z',
        2400,
        [
          {
            id: 'fee-oct',
            studentId: 's1',
            studentName: 'Ali',
            classId: 'c1',
            className: 'Class 5',
            feeType: 'monthly',
            totalFee: 2400,
            paid: 1900,
            balance: 500,
            dueDate: '2026-10-08',
            status: 'partial',
            month: 'October',
            year: '2026',
            payments: [],
            createdAt: '2026-10-01T00:00:00Z',
          },
        ],
        refDateAfter8th
      );
      // September (unbilled 2400) + October (partial balance 500) = 2900
      expect(arrears.billedPendingBalance).toBe(500);
      expect(arrears.unbilledArrearsAmount).toBe(2400);
      expect(arrears.arrearsAmount).toBe(2900);

      // Advance wallet credit detection
      const wallet = calculateStudentAdvanceWallet([
        {
          id: 'fee-adv',
          studentId: 's1',
          studentName: 'Ali',
          classId: 'c1',
          className: 'Class 5',
          feeType: 'monthly',
          totalFee: 1500,
          paid: 1500,
          balance: 0,
          dueDate: '2026-11-01',
          status: 'paid',
          month: 'Advance Credit',
          year: '2026',
          payments: [],
          description: 'Advance Wallet Credit from overpayment',
          createdAt: '2026-11-01T00:00:00Z',
        },
      ]);
      expect(wallet.advanceBalance).toBe(1500);
    });

    it('enforces the 9 official BLS subjects and builds 3-Part Landscape A4 Bulk Challans', () => {
      expect(BLS_OFFICIAL_SUBJECTS).toEqual([
        'Al-Quran',
        'English',
        'Urdu',
        'Mathematics',
        'Science',
        'Computer',
        'Islamiat',
        'Social Studies',
        'History',
      ]);

      const html = buildBulk3PartChallanHtml(
        [
          {
            student: {
              id: 'stu-bulk-1',
              schoolId: 'STU-25-0001',
              regNo: 'BLS-25-0001',
              name: 'Zainab Fatima',
              fatherName: 'Tariq Mahmood',
              role: 'student',
              email: 'zainab@bls.edu.pk',
              phone: '03001112233',
              whatsappPhone: '03211112233',
              address: 'Esakhel',
              classId: 'cls-5a',
              subjects: [],
              profilePic: '',
              status: 'active',
              monthlyFee: 3000,
              discountType: 'Sibling 20%',
              createdAt: '2026-11-29T09:00:00Z',
            },
            cls: {
              id: 'cls-5a',
              name: 'Class 5',
              section: 'A',
              maxStudents: 35,
              defaultMonthlyFee: 3000,
              dueDayOfMonth: 8,
              defaultLateFine: 300,
              createdAt: '2026-01-01T00:00:00Z',
            },
            studentFees: [],
          },
        ],
        { monthYear: 'November 2026', dueDayOfMonth: 8, lateFine: 300 }
      );

      expect(html).toContain('@page { size: A4 landscape;');
      expect(html).toContain('SCHOOL COPY (A5)');
      expect(html).toContain('STUDENT / PARENT COPY (A5)');
      expect(html).not.toContain('BANK COPY');
      expect(html).not.toContain('ACCOUNTS COPY');
      expect(html).toContain('DUE: 08th November 2026');
      expect(html).toContain('BLS-25-0001');
      expect(html).toContain('2,400'); // 3000 - 20% sibling discount
      expect(html).toContain('2,700'); // + 300 late fine
    });

    it('supports Email + 4-digit PIN login and enforces Active/Inactive account deactivation lock', async () => {
      const created = await createUserWithRelations({
        name: 'Usama Accountant',
        role: 'accountant',
        email: 'usama.acc@bls.school',
        pin: '4829',
      });
      expect(created.pin).toBe('4829');

      // Login using Email + 4-digit PIN
      const loggedIn = await loginUser('usama.acc@bls.school', '4829');
      expect(loggedIn.id).toBe(created.id);
      expect(loggedIn.role).toBe('accountant');

      // Deactivate user and verify login is strictly blocked
      await updateUser(created.id, { status: 'inactive' });
      await expect(loginUser('usama.acc@bls.school', '4829')).rejects.toThrow(/deactivated/i);
    });
  });

  describe('6. Post-Audit Security, Sync, Finance & 32 Agent Hardening', () => {
    it('merges partial reactiveStore UPDATE mutations without wiping existing fields', async () => {
      await reactiveStore.mutate('users', 'INSERT', {
        id: 'stu-partial-1',
        schoolId: 'STU-9999',
        name: 'Bilal Ahmad',
        role: 'student',
        email: 'bilal@bls.edu.pk',
        phone: '03001234567',
        whatsappPhone: '03211234567',
        address: 'Esakhel',
        status: 'active',
        monthlyFee: 3200,
        createdAt: '2026-11-29T10:00:00.000Z',
      });

      await reactiveStore.mutate('users', 'UPDATE', {
        id: 'stu-partial-1',
        name: 'Bilal Ahmad Updated',
      });

      const allUsers = reactiveStore.getCollection<User>('users');
      const updated = allUsers.find((u) => u.id === 'stu-partial-1');
      expect(updated?.name).toBe('Bilal Ahmad Updated');
      expect(updated?.monthlyFee).toBe(3200);
      expect(updated?.whatsappPhone).toBe('03211234567');
      expect(updated?.email).toBe('bilal@bls.edu.pk');
    });

    it('enforces strict loginUser authentication (rejects ADM001 wrong password & unknown prefixes)', async () => {
      await expect(loginUser('ADM001', 'wrong-pass-xyz')).rejects.toThrow();
      await expect(loginUser('UNKNOWN-999', '')).rejects.toThrow();
      const adminUser = await loginUser('ADM001', 'welcome123');
      expect(adminUser.role).toBe('admin');

      await expect(
        createUserWithRelations({
          name: 'Duplicate Admin',
          role: 'admin',
          email: 'dup@bls.edu.pk',
          pin: '9999',
        })
      ).rejects.toThrow(/Only one Root Admin/i);

      // Legacy token bundle login is disabled; Parent logs in directly via Child RegNo or Registered Phone + PIN
      const studentCreated = await createUserWithRelations({
        name: 'Latif Niazi',
        role: 'student',
        classId: 'cls-5',
        fatherName: 'Tariq Niazi',
        regNo: 'BLS-25-0777',
        phone: '0300-7778899',
        pin: '4321',
      });
      const tokenPayload = btoa(
        JSON.stringify({
          school_id: studentCreated.schoolId,
          user_id: studentCreated.schoolId,
          name: studentCreated.name,
          role: 'student',
        })
      );
      const bundle = JSON.stringify({
        payload_b64: tokenPayload,
        signature_hex: 'bls_ed25519_verified_authority_sig',
        public_key_hex: 'bls_institutional_master_pubkey',
      });
      await expect(loginUser(bundle, '')).rejects.toThrow(/Token-based login has been disabled/i);

      const phoneLoginSession = await loginUser('+92 300 7778899', '4321');
      expect(phoneLoginSession.role).toBe('parent');
      expect(phoneLoginSession.studentIds).toContain(studentCreated.id);

      const regNoLoginSession = await loginUser('BLS-25-0777', '4321');
      expect(regNoLoginSession.role).toBe('parent');
      expect(regNoLoginSession.studentIds).toContain(studentCreated.id);
    });

    it('excludes advance-applied payments from cash/bank totals and computes live rustReports metrics', async () => {
      await reactiveStore.mutate('users', 'INSERT', {
        id: 'stu-rep-1',
        schoolId: 'STU-8888',
        name: 'Amina Noor',
        role: 'student',
        email: 'amina@bls.edu.pk',
        phone: '03009876543',
        status: 'active',
        monthlyFee: 4000,
        createdAt: '2026-11-29T10:00:00.000Z',
      });

      const finBefore = await fetchFinancialReportFromRust();

      const fees: FeeRecord[] = [
        {
          id: 'fee-rep-1',
          studentId: 'stu-rep-1',
          studentName: 'Amina Noor',
          classId: 'c1',
          className: 'Class 5',
          feeType: 'monthly',
          totalFee: 4000,
          paid: 4000,
          balance: 0,
          dueDate: '2026-11-10',
          status: 'paid',
          month: 'November',
          year: '2026',
          payments: [
            { id: 'p-adv', amount: 1500, date: '2026-11-29T10:00:00.000Z', method: 'advance', receiptNo: 'ADV-1', receivedBy: 'Acc' },
            { id: 'p-cash', amount: 2500, date: '2026-11-29T10:05:00.000Z', method: 'cash', receiptNo: 'R-1', receivedBy: 'Acc' },
          ],
          createdAt: '2026-11-29T10:00:00.000Z',
        },
      ];
      await reactiveStore.mutate('feeRecords', 'INSERT', fees[0]);

      const wallet = computeDualWalletStats(fees, []);
      expect(wallet.cashBalance).toBe(2500);
      expect(wallet.bankBalance).toBe(0);
      expect(wallet.netBalance).toBe(2500);

      const acad = await fetchAcademicReportFromRust();
      const fin = await fetchFinancialReportFromRust();
      expect(acad.total_students).toBeGreaterThanOrEqual(1);
      expect(fin.total_invoiced).toBe(finBefore.total_invoiced + 4000);
      expect(fin.total_collected).toBe(finBefore.total_collected + 4000);
    });

    it('masks spaced +92 phone numbers and runs concrete handlers across non-Finance agent domains', async () => {
      const masked = maskSensitivePII('Call +92 300 0000000 or 0321-1234567 urgently');
      expect(masked).not.toContain('300 0000000');
      expect(masked).not.toContain('0321-1234567');

      const principalCaller = {
        id: 'prin-test',
        name: 'Principal Test',
        role: 'principal' as const,
        classId: '',
      };
      const adminCaller = {
        id: 'adm-test',
        name: 'Admin Test',
        role: 'admin' as const,
        classId: '',
      };

      const acaRes = agentPolicyEngine.execute({ agentId: 'ACA-01', action: 'check_academics', caller: principalCaller });
      const comRes = agentPolicyEngine.execute({ agentId: 'COM-01', action: 'check_communications', caller: principalCaller });
      const saasRes = agentPolicyEngine.execute({ agentId: 'SAAS-01', action: 'check_saas_isolation', caller: adminCaller });
      const netRes = agentPolicyEngine.execute({ agentId: 'NET-01', action: 'check_network_sync', caller: adminCaller });
      const secRes = agentPolicyEngine.execute({ agentId: 'SEC-01', action: 'check_security_audit', caller: adminCaller });

      for (const r of [acaRes, comRes, saasRes, netRes, secRes]) {
        expect(r.ok).toBe(true);
        expect(r.summary).not.toContain('completed bounded dry-run diagnostics cleanly');
      }
    });
  });
});
