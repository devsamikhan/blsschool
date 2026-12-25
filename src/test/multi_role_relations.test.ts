import { describe, it, expect, beforeEach } from 'vitest';
import {
  createClass,
  getAllClasses,
  createUser,
  assignClassToTeacher,
  getTeacherClasses,
  createHomework,
  getHomeworkByClass,
  createSubmission,
  getSubmissionsByHomework,
  getSubmissionsByStudent,
  updateSubmission,
  createAttendance,
  getAttendanceByClass,
  createExamResult,
  getExamResultsByStudent,
  createFeeRecord,
  getFeeRecordsByStudent,
  addPaymentToFeeRecord,
  createAnnouncement,
  getAllAnnouncements,
} from '../lib/api';

describe('Institutional Multi-Role Relationships & Real-World Data Flow Suite', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('1. Admin & Principal Provisioning & Class Mapping', () => {
    it('should create classes and assign teachers and students accurately', async () => {
      const newClass = await createClass({
        name: '9th',
        section: 'A',
        maxStudents: 35,
      });
      expect(newClass.id).toBeDefined();

      const classes = await getAllClasses();
      expect(classes.some((c) => c.id === newClass.id && c.name === '9th')).toBe(true);

      const teacher = await createUser({
        schoolId: 'TCH-001',
        name: 'Sir Ahmad',
        role: 'teacher',
        email: 'ahmad@blsschool.edu',
        phone: '0300-1112233',
        status: 'active',
        subjects: ['Mathematics'],
        classId: newClass.id,
      });
      expect(teacher.id).toBeDefined();

      await assignClassToTeacher({
        teacherId: teacher.id,
        classId: newClass.id,
        subject: 'Mathematics',
      });

      const teacherAssignedClasses = await getTeacherClasses(teacher.id);
      expect(teacherAssignedClasses.length).toBeGreaterThanOrEqual(1);
      expect(teacherAssignedClasses.some((tc) => tc.classId === newClass.id)).toBe(true);

      const student = await createUser({
        schoolId: 'STU-101',
        name: 'Ali Khan',
        role: 'student',
        classId: newClass.id,
        status: 'active',
        guardianName: 'Khan Baba',
        guardianPhone: '0300-9998877',
      });
      expect(student.classId).toBe(newClass.id);

      const parent = await createUser({
        schoolId: 'PAR-201',
        name: 'Khan Baba',
        role: 'parent',
        phone: '0300-9998877',
        status: 'active',
      });
      expect(parent.role).toBe('parent');
    });
  });

  describe('2. Complete Homework Creation, Digital Submission & Grading Flow', () => {
    it('should allow teacher to post homework, student to submit, and teacher to evaluate', async () => {
      const classId = 'cls-grade-9a';
      const teacherId = 'tch-prof-ahmad';
      const studentId = 'stu-ali-khan';

      const homework = await createHomework({
        title: 'Quadratic Equations Exercise 1.2',
        subject: 'Mathematics',
        description: 'Complete questions 1 to 10 on page 45.',
        classId,
        dueDate: '2026-08-30T23:59:59.000Z',
        createdBy: teacherId,
        teacherName: 'Sir Ahmad',
        totalMarks: 50,
        status: 'active',
        createdAt: new Date().toISOString(),
      });
      expect(homework.id).toBeDefined();

      const classHomeworkList = await getHomeworkByClass(classId);
      expect(classHomeworkList.some((h) => h.id === homework.id)).toBe(true);

      const submission = await createSubmission({
        homeworkId: homework.id,
        studentId,
        studentName: 'Ali Khan',
        submissionText: 'Here is my solved homework for Quadratic Equations.',
        attachments: ['homework_answers.pdf'],
        submittedAt: new Date().toISOString(),
        status: 'pending',
        marks: null,
        totalMarks: 50,
        feedback: '',
        checkedAt: '',
        checkedBy: '',
      });
      expect(submission.id).toBeDefined();
      expect(submission.status).toBe('pending');

      const submissionsForTeacher = await getSubmissionsByHomework(homework.id);
      expect(submissionsForTeacher.length).toBe(1);
      expect(submissionsForTeacher[0].studentName).toBe('Ali Khan');
      expect(submissionsForTeacher[0].status).toBe('pending');

      const gradedSubmission = await updateSubmission(submission.id, {
        status: 'checked',
        marks: 48,
        feedback: 'Excellent work! Very clean step-by-step working.',
        checkedAt: new Date().toISOString(),
        checkedBy: teacherId,
      });
      expect(gradedSubmission.status).toBe('checked');
      expect(gradedSubmission.marks).toBe(48);

      const studentSubs = await getSubmissionsByStudent(studentId);
      const studentCheckedSub = studentSubs.find((s) => s.homeworkId === homework.id);
      expect(studentCheckedSub).toBeDefined();
      expect(studentCheckedSub?.marks).toBe(48);
      expect(studentCheckedSub?.feedback).toContain('Excellent work');
    });
  });

  describe('3. Teacher Attendance Recording & Student/Parent Monitoring', () => {
    it('should save attendance and allow tracking attendance records', async () => {
      const classId = 'cls-grade-9a';
      const today = '2026-08-22';

      const s1 = await createUser({ schoolId: 'STU-ATT-1', name: 'Ali Raza', role: 'student', status: 'active', classId });
      const s2 = await createUser({ schoolId: 'STU-ATT-2', name: 'Sara Khan', role: 'student', status: 'active', classId });
      const s3 = await createUser({ schoolId: 'STU-ATT-3', name: 'Hamza Shah', role: 'student', status: 'active', classId });

      const attendance = await createAttendance({
        classId,
        date: today,
        records: [
          { studentId: s1.id, status: 'present' },
          { studentId: s2.id, status: 'present' },
          { studentId: s3.id, status: 'absent' },
        ],
        markedBy: 'tch-prof-ahmad',
        timestamp: new Date().toISOString(),
      });
      expect(attendance.id).toBeDefined();

      const classAttendance = await getAttendanceByClass(classId);
      expect(classAttendance.length).toBeGreaterThanOrEqual(1);
      const todayRecord = classAttendance.find((a) => a.date === today);
      expect(todayRecord).toBeDefined();
      expect(todayRecord?.records.length).toBe(3);
    });
  });

  describe('4. Academic Exams Marks Entry & Report Cards', () => {
    it('should record subject exam marks and compute average percentage', async () => {
      const studentId = 'stu-ali-khan';
      const classId = 'cls-grade-9a';

      await createExamResult({
        studentId,
        classId,
        examTitle: 'Midterm Term Examination 2026',
        subject: 'Mathematics',
        obtainedMarks: 94,
        totalMarks: 100,
        grade: 'A+',
        remarks: 'Outstanding performance',
      });

      await createExamResult({
        studentId,
        classId,
        examTitle: 'Midterm Term Examination 2026',
        subject: 'Physics',
        obtainedMarks: 88,
        totalMarks: 100,
        grade: 'A',
        remarks: 'Very Good',
      });

      const studentResults = await getExamResultsByStudent(studentId);
      expect(studentResults.length).toBe(2);

      const totalObtained = studentResults.reduce((s, r) => s + r.obtainedMarks, 0);
      const totalPossible = studentResults.reduce((s, r) => s + r.totalMarks, 0);
      const percentage = (totalObtained / totalPossible) * 100;

      expect(percentage).toBe(91);
    });
  });

  describe('5. Fee Record Generation, Partial & Full Payment Collection', () => {
    it('should generate fee vouchers and accurately calculate balances on payment', async () => {
      const studentId = 'stu-ali-khan';

      const fee = await createFeeRecord({
        studentId,
        studentName: 'Ali Khan',
        classId: 'cls-grade-9a',
        feeType: 'Monthly Tuition',
        month: 'August',
        year: '2026',
        totalFee: 3500,
        paid: 0,
        balance: 3500,
        status: 'pending',
        dueDate: '2026-08-25',
        payments: [],
      });
      expect(fee.id).toBeDefined();
      expect(fee.balance).toBe(3500);

      const partialFee = await addPaymentToFeeRecord(fee.id, 2000, 'REC-9001');
      expect(partialFee.paid).toBe(2000);
      expect(partialFee.balance).toBe(1500);
      expect(partialFee.status).toBe('partial');

      const settledFee = await addPaymentToFeeRecord(fee.id, 1500, 'REC-9002');
      expect(settledFee.paid).toBe(3500);
      expect(settledFee.balance).toBe(0);
      expect(settledFee.status).toBe('paid');

      const studentFees = await getFeeRecordsByStudent(studentId);
      const aliFee = studentFees.find((f) => f.id === fee.id);
      expect(aliFee?.status).toBe('paid');
      expect(aliFee?.payments?.length).toBe(2);
    });
  });

  describe('6. Emergency & Routine Announcements Broadcast', () => {
    it('should broadcast announcements to all system users and departments', async () => {
      await createAnnouncement({
        title: 'Annual Sports Gala 2026 Dates Announced',
        message: 'The Annual Sports Gala will commence next Monday.',
        type: 'general',
        createdBy: 'adm-001',
        createdByName: 'Principal Office',
        targetClasses: ['all'],
        createdAt: new Date().toISOString(),
      });

      const announcements = await getAllAnnouncements();
      expect(announcements.length).toBeGreaterThanOrEqual(1);
      expect(announcements.some((a) => a.title.includes('Sports Gala'))).toBe(true);
    });
  });
});
