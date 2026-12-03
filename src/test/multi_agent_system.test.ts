import { describe, it, expect, beforeAll } from 'vitest';
import { reactiveStore } from '../lib/reactiveStore';
import { 
  createUserWithRelations, 
  updateUserWithRelations, 
  createNewClass 
} from '../lib/DataManager';
import { 
  getTeacherClasses, 
  getAllClasses, 
  getAllUsers, 
  createHomework, 
  getHomeworkByTeacher,
  getHomeworkByClass,
  createSubmission,
  getSubmissionsByHomework,
  updateSubmission,
  createAttendance,
  getAttendanceByClass,
  createFeeRecord,
  getFeeRecordsByStudent,
  addPaymentToFeeRecord,
  createExpense,
  getAllExpenses,
  loginUser
} from '../lib/api';
import { generateEd25519SignedBundle } from '../lib/tokenGenerator';
import { messengerEngine } from '../lib/messengerEngine';
import { User, Class, Homework } from '../types';

describe('🏫 Multi-Agent Autonomous System Verification Swarm', () => {

  let class9A: Class;
  let teacherUser: User;
  let studentUser: User;
  let accountantUser: User;
  let homeworkTask: Homework;

  beforeAll(() => {
    // Clear storage for fresh test run
    localStorage.clear();
  });

  // ─────────────────────────────────────────
  // 1. 👑 AGENT 1: ROOT ADMIN TESTER
  // ─────────────────────────────────────────
  describe('👑 Agent 1: Root Administrator Tester', () => {
    it('should authenticate Root Admin with default credentials', async () => {
      const admin = await loginUser('ADM001', 'welcome123');
      expect(admin).toBeDefined();
      expect(admin.role).toBe('admin');
      expect(admin.schoolId).toBe('ADM001');
    });

    it('should provision a new institutional Class (9th - Section A)', async () => {
      class9A = await createNewClass('9th', 'A');
      expect(class9A).toBeDefined();
      expect(class9A.name).toBe('9th');
      expect(class9A.section).toBe('A');

      const allClasses = await getAllClasses();
      expect(allClasses.some(c => c.id === class9A.id)).toBe(true);
    });

    it('should create and assign Faculty Teacher to Class 9-A with Cryptographic Pass', async () => {
      teacherUser = await createUserWithRelations({
        name: 'Prof. Tariq Mahmood',
        role: 'teacher',
        classId: class9A.id,
        subjects: ['Mathematics', 'Physics'],
        phone: '0300-1234567',
        password: 'securePass123',
      });

      expect(teacherUser).toBeDefined();
      expect(teacherUser.role).toBe('teacher');
      expect(teacherUser.classId).toBe(class9A.id);

      // Verify Ed25519 Cryptographic Token Generation
      const tokenBundle = generateEd25519SignedBundle(teacherUser);
      expect(tokenBundle.token).toBeDefined();
      expect(tokenBundle.token.length).toBeGreaterThan(20);
      expect(tokenBundle.algorithm).toBe('Ed25519-SHA512');
      expect(tokenBundle.payload.school_id).toBe(teacherUser.schoolId);
    });

    it('should enroll Student into Class 9-A', async () => {
      studentUser = await createUserWithRelations({
        name: 'Ali Raza Khan',
        role: 'student',
        classId: class9A.id,
        phone: '0321-9876543',
        password: 'studentPass123',
      });

      expect(studentUser).toBeDefined();
      expect(studentUser.role).toBe('student');
      expect(studentUser.classId).toBe(class9A.id);
    });

    it('should provision Chief Accountant Account', async () => {
      accountantUser = await createUserWithRelations({
        name: 'Haji Aslam (Accountant)',
        role: 'accountant',
        password: 'accountantPass123',
      });

      expect(accountantUser).toBeDefined();
      expect(accountantUser.role).toBe('accountant');
    });
  });

  // ─────────────────────────────────────────
  // 2. 🧑‍🏫 AGENT 2: FACULTY TEACHER TESTER
  // ─────────────────────────────────────────
  describe('🧑‍🏫 Agent 2: Faculty Teacher Tester', () => {
    it('should authenticate Teacher and retrieve assigned Class 9-A instantly', async () => {
      const loggedTeacher = await loginUser(teacherUser.schoolId, 'securePass123');
      expect(loggedTeacher.id).toBe(teacherUser.id);

      const assignedClasses = await getTeacherClasses(teacherUser.id);
      expect(assignedClasses.length).toBeGreaterThanOrEqual(1);
      expect(assignedClasses.some(tc => tc.classId === class9A.id)).toBe(true);
    });

    it('should mark Daily Attendance for Class 9-A', async () => {
      const today = new Date().toISOString().split('T')[0];
      const attendanceRecord = await createAttendance({
        classId: class9A.id,
        date: today,
        markedBy: teacherUser.id,
        records: [
          {
            studentId: studentUser.id,
            studentName: studentUser.name,
            status: 'present',
            remarks: 'On time in class',
          }
        ]
      });

      expect(attendanceRecord).toBeDefined();
      expect(attendanceRecord.classId).toBe(class9A.id);

      const classAttendance = await getAttendanceByClass(class9A.id);
      expect(classAttendance.length).toBeGreaterThan(0);
      expect(classAttendance[0].records[0].status).toBe('present');
    });

    it('should create Mathematics Homework for Class 9-A', async () => {
      homeworkTask = await createHomework({
        title: 'Quadratic Equations Exercise 2.1',
        description: 'Solve questions 1 to 5 from chapter 2 in neat notebook.',
        classId: class9A.id,
        teacherId: teacherUser.id,
        teacherName: teacherUser.name,
        subject: 'Mathematics',
        dueDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        totalMarks: 10,
        createdAt: new Date().toISOString(),
      });

      expect(homeworkTask).toBeDefined();
      expect(homeworkTask.id).toBeDefined();

      const teacherHomework = await getHomeworkByTeacher(teacherUser.id);
      expect(teacherHomework.some(h => h.id === homeworkTask.id)).toBe(true);
    });

    it('should broadcast message & Voice Note to Class 9-A Channel', () => {
      const msg = messengerEngine.sendTextMessage({
        channelId: `chan-class-${class9A.id}`,
        sender: teacherUser,
        content: 'Dear Students, please submit your homework before 5 PM tomorrow.',
      });

      expect(msg).toBeDefined();
      expect(msg.type).toBe('text');

      const voiceMsg = messengerEngine.sendVoiceNote({
        channelId: `chan-class-${class9A.id}`,
        sender: teacherUser,
        audioBase64: 'data:audio/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAA',
        durationSeconds: 5,
      });

      expect(voiceMsg).toBeDefined();
      expect(voiceMsg.type).toBe('voice');
      expect(voiceMsg.audioDurationSeconds).toBe(5);

      const channelMsgs = messengerEngine.getMessagesForChannel(`chan-class-${class9A.id}`);
      expect(channelMsgs.length).toBe(2);
    });
  });

  // ─────────────────────────────────────────
  // 3. 🎒 AGENT 3: ENROLLED STUDENT TESTER
  // ─────────────────────────────────────────
  describe('🎒 Agent 3: Enrolled Student Portal Lock & Homework Record', () => {
    it('blocks direct Student portal login (Parents handle student portal) and returns homework feed by class', async () => {
      await expect(loginUser(studentUser.schoolId, 'studentPass123')).rejects.toThrow(/student portal is disabled/i);

      const studentHomeworkFeed = await getHomeworkByClass(studentUser.classId!);
      expect(studentHomeworkFeed.length).toBeGreaterThan(0);
      expect(studentHomeworkFeed.some(h => h.id === homeworkTask.id)).toBe(true);
    });

    it('should submit Homework solution text', async () => {
      const submission = await createSubmission({
        homeworkId: homeworkTask.id,
        studentId: studentUser.id,
        studentName: studentUser.name,
        submissionText: 'Completed questions 1 to 5 on pages 45-47.',
        submittedAt: new Date().toISOString(),
        status: 'pending',
        marks: null,
        feedback: null,
      });

      expect(submission).toBeDefined();
      expect(submission.status).toBe('pending');

      const classSubmissions = await getSubmissionsByHomework(homeworkTask.id);
      expect(classSubmissions.length).toBe(1);
      expect(classSubmissions[0].studentId).toBe(studentUser.id);
    });

    it('should allow Teacher to grade Student submission', async () => {
      const submissions = await getSubmissionsByHomework(homeworkTask.id);
      const studentSub = submissions[0];

      const graded = await updateSubmission(studentSub.id, {
        marks: 10,
        feedback: 'Excellent handwriting and all steps correct!',
        status: 'checked',
      });

      expect(graded.marks).toBe(10);
      expect(graded.status).toBe('checked');
      expect(graded.feedback).toContain('Excellent');
    });
  });

  // ─────────────────────────────────────────
  // 4. 💼 AGENT 4: CHIEF ACCOUNTANT TESTER
  // ─────────────────────────────────────────
  describe('💼 Agent 4: Chief Accountant Tester', () => {
    let feeVoucherId: string;

    it('should authenticate Accountant and issue Fee Voucher for Student', async () => {
      const loggedAcc = await loginUser(accountantUser.schoolId, 'accountantPass123');
      expect(loggedAcc.role).toBe('accountant');

      const feeRecord = await createFeeRecord({
        studentId: studentUser.id,
        studentName: studentUser.name,
        classId: class9A.id,
        feeType: 'Monthly Tuition',
        month: 'August',
        year: '2026',
        totalFee: 3500,
        paid: 0,
        balance: 3500,
        status: 'pending',
        dueDate: '2026-08-25',
      });

      expect(feeRecord).toBeDefined();
      expect(feeRecord.totalFee).toBe(3500);
      expect(feeRecord.balance).toBe(3500);
      expect(feeRecord.status).toBe('pending');

      feeVoucherId = feeRecord.id;
    });

    it('should collect payment and update Ledger balance to Paid with receipt', async () => {
      const updatedFee = await addPaymentToFeeRecord(feeVoucherId, 3500, 'REC-90812');
      expect(updatedFee.paid).toBe(3500);
      expect(updatedFee.balance).toBe(0);
      expect(updatedFee.status).toBe('paid');
      expect(updatedFee.payments?.length).toBe(1);
      expect(updatedFee.payments?.[0].receiptNo).toBe('REC-90812');
    });

    it('should record school operational expense and verify Ledger integrity', async () => {
      const expense = await createExpense({
        title: 'Electricity Bill - Admin Block',
        category: 'Utilities',
        amount: 1200,
        date: new Date().toISOString().split('T')[0],
        recordedBy: accountantUser.name,
        paymentMethod: 'Bank Transfer',
      });

      expect(expense).toBeDefined();
      expect(expense.amount).toBe(1200);

      const allExpenses = await getAllExpenses();
      expect(allExpenses.some(e => e.id === expense.id)).toBe(true);
    });
  });

  // ─────────────────────────────────────────
  // 5. 🌐 AGENT 5: REACTIVE CRDT & MESH SYNC TESTER
  // ─────────────────────────────────────────
  describe('🌐 Agent 5: Reactive CRDT & Mesh Sync Tester', () => {
    it('should preserve in-memory zero-latency state across all collections', () => {
      const users = reactiveStore.getCollection<User>('users');
      const classes = reactiveStore.getCollection<Class>('classes');
      const homework = reactiveStore.getCollection<Homework>('homework');
      const messages = reactiveStore.getCollection<any>('messages');

      expect(users.length).toBeGreaterThanOrEqual(4); // Admin, Teacher, Student, Accountant
      expect(classes.length).toBeGreaterThanOrEqual(1); // Class 9-A
      expect(homework.length).toBeGreaterThanOrEqual(1);
      expect(messages.length).toBeGreaterThanOrEqual(2);
    });

    it('should handle CRDT LWW Delta Merging without data corruption', () => {
      const initialUsersCount = reactiveStore.getCollection<User>('users').length;

      // Simulate remote delta injection from peer node
      reactiveStore.applyIncomingDelta({
        id: 'delta-remote-999',
        resource: 'users',
        mutationType: 'INSERT',
        tenantId: 'bls-esakhel-main',
        item: {
          id: 'user-remote-peer',
          name: 'External Peer Node Teacher',
          schoolId: 'TCH-2026-PEER-1',
          role: 'teacher',
          status: 'active',
          tenantId: 'bls-esakhel-main',
        },
        lamportClock: 9999,
        deviceId: 'node-remote-mesh-1',
        timestamp: new Date().toISOString(),
      });

      const updatedUsers = reactiveStore.getCollection<User>('users');
      expect(updatedUsers.length).toBe(initialUsersCount + 1);
      expect(updatedUsers.some(u => u.id === 'user-remote-peer')).toBe(true);
    });
  });

});
