import { describe, expect, it } from 'vitest';
import type { Class, User } from '@/types';
import {
  buildRosterCsvData,
  buildRosterCsvFilename,
  formatPkPhoneForCsv,
} from '@/lib/users/rosterCsvExport';

const cls1A: Class = {
  id: 'cls-1a',
  name: '1st',
  section: 'A',
  defaultMonthlyFee: 2500,
  createdAt: '2026-12-01T00:00:00.000Z',
} as Class;

const parent: User = {
  id: 'par-1',
  name: 'Muhammad Akram',
  role: 'parent',
  schoolId: 'PAR001',
  password: 'secret-password-never-export',
  email: 'akram@example.com',
  phone: '+923001234567',
  whatsappPhone: '+923459876543',
  address: 'Esakhel',
  classId: '',
  studentIds: ['stu-1'],
  subjects: [],
  profilePic: '',
  status: 'active',
  fatherCnic: '38301-7654321-1',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const student: User = {
  id: 'stu-1',
  name: 'Ali Raza',
  role: 'student',
  schoolId: 'STU001',
  regNo: 'BLS-27-0001',
  password: 'secret-student-password',
  pin: '5519',
  parentAccessPassword: 'secret-parent-access',
  email: 'ali@example.com',
  phone: '+923001234567',
  whatsappPhone: '',
  address: 'Mohalla Niazi, Esakhel',
  classId: 'cls-1a',
  subjects: [],
  profilePic: '',
  status: 'active',
  studentLifecycleStatus: 'Active',
  bFormNumber: '38301-1234567-1',
  admissionDate: '2026-12-27T00:00:00.000Z',
  previousSchoolName: 'Al-Noor School',
  monthlyFee: 2500,
  discountType: 'Sibling 20%',
  admissionFee: 0,
  annualCharges: 0,
  otherCharges: 0,
  householdId: 'hh-3001234567',
  documents: {
    formBAttached: true,
    fatherCnicAttached: true,
    schoolCertAttached: false,
    picsAttached: true,
  },
  createdAt: '2026-12-27T00:00:00.000Z',
};

describe('rosterCsvExport (Manage Classes & Users CSV)', () => {
  it('formats Pakistani phones cleanly for Excel without leading + quote prefix', () => {
    expect(formatPkPhoneForCsv('+923001234567')).toBe('0300-1234567');
    expect(formatPkPhoneForCsv('03001234567')).toBe('0300-1234567');
    expect(formatPkPhoneForCsv('00923459876543')).toBe('0345-9876543');
    expect(formatPkPhoneForCsv('3001234567')).toBe('0300-1234567');
    expect(formatPkPhoneForCsv('')).toBe('');
  });

  it('builds complete 26-column student roster CSV with father name fallback, B-Form, phones, status, fees, and zero secrets', () => {
    const built = buildRosterCsvData([student], {
      classes: [cls1A],
      allUsers: [student, parent],
      mode: 'student',
    });

    expect(built.headers).toContain('Reg No');
    expect(built.headers).toContain('Student Name');
    expect(built.headers).toContain('Father Name');
    expect(built.headers).toContain('B-Form Number');
    expect(built.headers).toContain('Father CNIC');
    expect(built.headers).toContain('Call Phone');
    expect(built.headers).toContain('WhatsApp Number');
    expect(built.headers).toContain('Status');
    expect(built.headers).toContain('Net Monthly Fee (Rs)');
    expect(built.headers).toContain('Documents Verified');

    expect(built.csv.startsWith('\uFEFF')).toBe(true);
    expect(built.csv).toContain('"BLS-27-0001"');
    expect(built.csv).toContain('"Ali Raza"');
    expect(built.csv).toContain('"Muhammad Akram"');
    expect(built.csv).toContain('"38301-1234567-1"');
    expect(built.csv).toContain('"38301-7654321-1"');
    expect(built.csv).toContain('"0300-1234567"');
    expect(built.csv).toContain('"0345-9876543"'); // linked parent WhatsApp takes priority over call phone
    expect(built.csv).toContain('"2000"'); // Sibling 20% off 2500
    expect(built.csv).toContain('"Form-B; Father CNIC; Pics"');
    expect(built.csv).toContain('"2026-12-27"');
    expect(built.csv).toContain('"Active"');

    // Never leak credentials
    expect(built.csv).not.toContain('secret-student-password');
    expect(built.csv).not.toContain('secret-parent-access');
    expect(built.csv).not.toContain('5519');
  });

  it('neutralizes formula injection cells and generates smart class roster filenames', () => {
    const evil: User = {
      ...student,
      id: 'stu-evil',
      name: '=CMD|"/C calc"!A0',
    };
    const built = buildRosterCsvData([evil], {
      classes: [cls1A],
      allUsers: [evil],
      mode: 'student',
    });
    expect(built.csv).toContain('"\'=CMD|""/C calc""!A0"');

    expect(buildRosterCsvFilename('students', cls1A, '2026-12-29')).toBe(
      'bls_roster_1st_a_2026-12-29.csv'
    );
    expect(buildRosterCsvFilename('bls_student_roster_all', null, '2026-12-29')).toBe(
      'bls_student_roster_all_2026-12-29.csv'
    );
  });
});
