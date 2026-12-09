import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.JWT_SECRET = 'bls-unit-test-jwt-secret-key-at-least-32-chars!';
process.env.BLS_TEST_MODE = '1';

const { httpServer, __setPrismaForTest, io } = await import('../dist/index.js');

function createInMemoryPrisma(seed = {}) {
  let seq = 1;
  const stores = {
    user: new Map(),
    class: new Map(),
    homework: new Map(),
    submission: new Map(),
    teacherClass: new Map(),
    feeRecord: new Map(),
    expense: new Map(),
    announcement: new Map(),
    attendanceRecord: new Map(),
    examResult: new Map(),
    admissionApplication: new Map(),
    contactInquiry: new Map(),
    newsItem: new Map(),
    inventoryItem: new Map(),
    diary: new Map(),
  };

  for (const [model, rows] of Object.entries(seed)) {
    for (const row of rows) {
      stores[model].set(row.id, { ...row });
    }
  }

  const matchesWhere = (row, where = {}) => {
    for (const [k, cond] of Object.entries(where)) {
      const val = row[k];
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        if ('in' in cond) {
          if (!cond.in.includes(val)) return false;
        } else if ('contains' in cond) {
          if (typeof val !== 'string' || !val.includes(cond.contains)) return false;
        } else {
          return false;
        }
      } else if (val !== cond) {
        return false;
      }
    }
    return true;
  };

  const applySelect = (row, select) => {
    if (!select) return { ...row };
    const out = {};
    for (const [k, enabled] of Object.entries(select)) {
      if (enabled) out[k] = row[k];
    }
    return out;
  };

  const makeModelDelegate = (modelKey) => ({
    async findFirst({ where = {}, select } = {}) {
      for (const row of stores[modelKey].values()) {
        if (matchesWhere(row, where)) return applySelect(row, select);
      }
      return null;
    },
    async findUnique({ where = {}, select } = {}) {
      if (where.id !== undefined) {
        const row = stores[modelKey].get(where.id);
        return row ? applySelect(row, select) : null;
      }
      for (const row of stores[modelKey].values()) {
        if (matchesWhere(row, where)) return applySelect(row, select);
      }
      return null;
    },
    async findMany({ where = {}, select, take, skip = 0 } = {}) {
      let rows = [];
      for (const row of stores[modelKey].values()) {
        if (matchesWhere(row, where)) rows.push(applySelect(row, select));
      }
      if (skip > 0) rows = rows.slice(skip);
      if (typeof take === 'number') rows = rows.slice(0, take);
      return rows;
    },
    async create({ data }) {
      const id = data.id || `${modelKey}-${seq++}`;
      const record = { id, ...data };
      stores[modelKey].set(id, record);
      return { ...record };
    },
    async update({ where, data }) {
      const existing = stores[modelKey].get(where.id);
      if (!existing) throw new Error('Record not found');
      const updated = { ...existing, ...data };
      stores[modelKey].set(where.id, updated);
      return { ...updated };
    },
    async delete({ where }) {
      const existing = stores[modelKey].get(where.id);
      if (!existing) throw new Error('Record not found');
      stores[modelKey].delete(where.id);
      return { ...existing };
    },
  });

  const client = {
    $queryRaw: async () => [{ 1: 1 }],
    $disconnect: async () => {},
    stores,
  };

  for (const key of Object.keys(stores)) {
    client[key] = makeModelDelegate(key);
  }
  return client;
}

const pwdHash = await bcrypt.hash('SecretPass123!', 10);

const mockDb = createInMemoryPrisma({
  user: [
    { id: 'sup-1', name: 'Super Admin', role: 'superadmin', schoolId: 'SUP-001', password: pwdHash, status: 'active' },
    { id: 'adm-1', name: 'Campus Admin', role: 'admin', schoolId: 'ADM-001', password: pwdHash, status: 'active' },
    { id: 'prn-1', name: 'School Principal', role: 'principal', schoolId: 'PRN-001', password: pwdHash, status: 'active' },
    { id: 'acc-1', name: 'Accounts Officer', role: 'accountant', schoolId: 'ACC-001', password: pwdHash, status: 'active' },
    { id: 'tch-1', name: 'Teacher One', role: 'teacher', schoolId: 'TCH-001', password: pwdHash, status: 'active' },
    { id: 'stu-1', name: 'Student One', role: 'student', schoolId: 'STU-001', classId: 'cls-1', password: pwdHash, status: 'active' },
    { id: 'stu-2', name: 'Student Two', role: 'student', schoolId: 'STU-002', classId: 'cls-2', password: pwdHash, status: 'active' },
    { id: 'par-1', name: 'Parent One', role: 'parent', schoolId: 'PAR-001', studentIds: JSON.stringify(['stu-1']), password: pwdHash, status: 'active' },
    { id: 'plain-1', name: 'Legacy Plain', role: 'student', schoolId: 'PLAIN-001', classId: 'cls-1', password: 'plaintext-password', status: 'active' },
  ],
  class: [
    { id: 'cls-1', name: 'Grade 8', section: 'A', maxStudents: 40 },
    { id: 'cls-2', name: 'Grade 9', section: 'A', maxStudents: 40 },
  ],
  teacherClass: [
    { id: 'tc-1', teacherId: 'tch-1', classId: 'cls-1', subject: 'Math' },
  ],
  homework: [
    { id: 'hw-1', title: 'Algebra Set 1', subject: 'Math', description: '{"raw":"text"}', classId: 'cls-1', dueDate: '2026-12-20', createdBy: 'tch-1', teacherName: 'Teacher One', status: 'active', totalMarks: 20 },
    { id: 'hw-2', title: 'Physics Set 1', subject: 'Physics', description: 'Ch 2', classId: 'cls-2', dueDate: '2026-12-20', createdBy: 'adm-1', teacherName: 'Other Teacher', status: 'active', totalMarks: 20 },
  ],
  submission: [
    { id: 'sub-1', homeworkId: 'hw-1', studentId: 'stu-1', studentName: 'Student One', submissionText: '{"note":"not json object"}', status: 'pending' },
    { id: 'sub-2', homeworkId: 'hw-2', studentId: 'stu-2', studentName: 'Student Two', submissionText: 'Class 2 answer', status: 'pending' },
  ],
  feeRecord: [
    { id: 'fee-1', studentId: 'stu-1', studentName: 'Student One', classId: 'cls-1', className: 'Grade 8-A', feeType: 'Tuition', totalFee: 5000, paid: 5000, balance: 0, dueDate: '2026-12-10', status: 'paid', month: 'December', year: '2026' },
    { id: 'fee-2', studentId: 'stu-2', studentName: 'Student Two', classId: 'cls-2', className: 'Grade 9-A', feeType: 'Tuition', totalFee: 6000, paid: 0, balance: 6000, dueDate: '2026-12-10', status: 'pending', month: 'December', year: '2026' },
  ],
  attendanceRecord: [
    {
      id: 'att-1',
      classId: 'cls-1',
      date: '2026-12-09',
      markedBy: 'tch-1',
      records: JSON.stringify([
        { studentId: 'stu-1', status: 'present' },
        { studentId: 'stu-other', status: 'absent' },
      ]),
    },
    {
      id: 'att-2',
      classId: 'cls-2',
      date: '2026-12-09',
      markedBy: 'adm-1',
      records: JSON.stringify([{ studentId: 'stu-2', status: 'present' }]),
    },
  ],
  diary: [
    { id: 'dia-1', title: 'Math Diary', subject: 'Math', content: 'Revise Ch 1', classId: 'cls-1', teacherId: 'tch-1', teacherName: 'Teacher One', date: '2026-12-09' },
    { id: 'dia-2', title: 'Physics Diary', subject: 'Physics', content: 'Revise Ch 3', classId: 'cls-2', teacherId: 'adm-1', teacherName: 'Other', date: '2026-12-09' },
  ],
  examResult: [
    { id: 'ex-1', studentId: 'stu-1', classId: 'cls-1', session: '2026', exams: JSON.stringify([{ subject: 'Math', marks: 90 }]), attendance: 95, rank: '1', standing: 'A+', remarks: 'Good' },
    { id: 'ex-2', studentId: 'stu-2', classId: 'cls-2', session: '2026', exams: JSON.stringify([{ subject: 'Physics', marks: 80 }]), attendance: 90, rank: '2', standing: 'A', remarks: 'Good' },
  ],
  newsItem: Array.from({ length: 225 }, (_, i) => ({
    id: `news-${i + 1}`,
    title: `News ${i + 1}`,
    content: 'Campus update',
    category: 'General',
    imageUrl: '',
    author: 'Admin',
    publishedAt: '2026-12-01',
    isActive: true,
  })),
});

__setPrismaForTest(mockDb);

let baseUrl = '';
const tokens = {};

async function api(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

async function login(schoolId, password = 'SecretPass123!') {
  const res = await api('/auth/login', { method: 'POST', body: { schoolId, password } });
  assert.equal(res.status, 200, `Expected login 200 for ${schoolId}, got ${res.status}`);
  assert.ok(res.body.token);
  assert.equal(res.body.user.password, undefined, 'Password hash must never be exposed');
  return res.body.token;
}

test.before(async () => {
  await new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
  for (const [key, schoolId] of [
    ['superadmin', 'SUP-001'],
    ['admin', 'ADM-001'],
    ['principal', 'PRN-001'],
    ['accountant', 'ACC-001'],
    ['teacher', 'TCH-001'],
    ['student', 'STU-001'],
    ['parent', 'PAR-001'],
  ]) {
    tokens[key] = await login(schoolId);
  }
});

test.after(async () => {
  io.close();
  await new Promise((resolve) => httpServer.close(resolve));
});

test('Rejects unauthenticated requests and plaintext legacy passwords', async () => {
  const unauth = await api('/users');
  assert.equal(unauth.status, 401);

  const plainLogin = await api('/auth/login', {
    method: 'POST',
    body: { schoolId: 'PLAIN-001', password: 'plaintext-password' },
  });
  assert.equal(plainLogin.status, 401);
});

test('Superadmin RBAC works and teacher is blocked from feeRecords', async () => {
  const supUsers = await api('/users', { token: tokens.superadmin });
  assert.equal(supUsers.status, 200);
  assert.ok(Array.isArray(supUsers.body) && supUsers.body.length >= 7);

  const tchFees = await api('/feeRecords', { token: tokens.teacher });
  assert.equal(tchFees.status, 403);

  const tchFeeById = await api('/feeRecords/fee-1', { token: tokens.teacher });
  assert.equal(tchFeeById.status, 403);

  const accFees = await api('/feeRecords', { token: tokens.accountant });
  assert.equal(accFees.status, 200);
  assert.equal(accFees.body.length, 2);
});

test('TeacherClass membership enforced on teacher reads & writes', async () => {
  // Teacher reads own class homework & attendance
  const hwList = await api('/homework', { token: tokens.teacher });
  assert.equal(hwList.status, 200);
  assert.deepEqual(hwList.body.map((h) => h.id), ['hw-1']);

  // Querying unassigned class returns 403
  const hwOther = await api('/homework?classId=cls-2', { token: tokens.teacher });
  assert.equal(hwOther.status, 403);

  const attOther = await api('/attendance/att-2', { token: tokens.teacher });
  assert.equal(attOther.status, 403);

  const subOther = await api('/submissions/sub-2', { token: tokens.teacher });
  assert.equal(subOther.status, 403);

  const subList = await api('/submissions', { token: tokens.teacher });
  assert.equal(subList.status, 200);
  assert.deepEqual(subList.body.map((s) => s.id), ['sub-1']);

  // Creating homework/attendance/diary/examResults in unassigned class returns 403
  for (const [resPath, payload] of [
    ['/homework', { title: 'X', subject: 'Math', description: 'D', classId: 'cls-2', dueDate: '2026-12-25', teacherName: 'T' }],
    ['/attendance', { classId: 'cls-2', date: '2026-12-10', records: [] }],
    ['/diaries', { title: 'D', subject: 'Math', content: 'C', classId: 'cls-2', teacherName: 'T', date: '2026-12-10' }],
    ['/examResults', { studentId: 'stu-2', classId: 'cls-2', session: '2026', exams: [], attendance: 90, rank: '1', standing: 'A', remarks: 'Ok' }],
  ]) {
    const res = await api(resPath, { method: 'POST', token: tokens.teacher, body: payload });
    assert.equal(res.status, 403, `Expected 403 for teacher POST ${resPath} on unassigned class`);
  }

  // Creating in assigned class cls-1 succeeds
  const okHw = await api('/homework', {
    method: 'POST',
    token: tokens.teacher,
    body: { title: 'Algebra 2', subject: 'Math', description: 'D', classId: 'cls-1', dueDate: '2026-12-25', teacherName: 'Teacher One' },
  });
  assert.equal(okHw.status, 201);
  assert.equal(okHw.body.createdBy, 'tch-1');
});

test('Principal cannot create, promote, modify, or delete admin/superadmin', async () => {
  const createAdm = await api('/users', {
    method: 'POST',
    token: tokens.principal,
    body: { name: 'Rogue Admin', role: 'admin', password: 'Password123!' },
  });
  assert.equal(createAdm.status, 403);

  const createSup = await api('/users', {
    method: 'POST',
    token: tokens.principal,
    body: { name: 'Rogue Sup', role: 'superadmin', password: 'Password123!' },
  });
  assert.equal(createSup.status, 403);

  const promoteTch = await api('/users/tch-1', {
    method: 'PATCH',
    token: tokens.principal,
    body: { role: 'admin' },
  });
  assert.equal(promoteTch.status, 403);

  const editAdm = await api('/users/adm-1', {
    method: 'PATCH',
    token: tokens.principal,
    body: { name: 'Hacked' },
  });
  assert.equal(editAdm.status, 403);

  const delSup = await api('/users/sup-1', {
    method: 'DELETE',
    token: tokens.principal,
  });
  assert.equal(delSup.status, 403);

  // Admin also cannot create superadmin
  const admCreateSup = await api('/users', {
    method: 'POST',
    token: tokens.admin,
    body: { name: 'Esc Sup', role: 'superadmin', password: 'Password123!' },
  });
  assert.equal(admCreateSup.status, 403);

  // Superadmin CAN create admin
  const supCreateAdm = await api('/users', {
    method: 'POST',
    token: tokens.superadmin,
    body: { name: 'Valid Admin', role: 'admin', password: 'Password123!' },
  });
  assert.equal(supCreateAdm.status, 201);
});

test('Self password update requires currentPassword verification', async () => {
  const missingCurr = await api('/users/stu-1', {
    method: 'PATCH',
    token: tokens.student,
    body: { password: 'NewPassword123!' },
  });
  assert.equal(missingCurr.status, 400);

  const wrongCurr = await api('/users/stu-1', {
    method: 'PATCH',
    token: tokens.student,
    body: { currentPassword: 'WrongPassword', password: 'NewPassword123!' },
  });
  assert.equal(wrongCurr.status, 403);

  const validCurr = await api('/users/stu-1', {
    method: 'PATCH',
    token: tokens.student,
    body: { currentPassword: 'SecretPass123!', password: 'NewPassword123!' },
  });
  assert.equal(validCurr.status, 200);

  // Login works with new password
  const newToken = await login('STU-001', 'NewPassword123!');
  assert.ok(newToken);
  tokens.student = newToken;
});

test('Student & Parent scoped on attendance/homework/diaries and AttendanceRecord.records filtered', async () => {
  // Student attendance only shows cls-1 and only stu-1 inside records
  const stuAtt = await api('/attendance', { token: tokens.student });
  assert.equal(stuAtt.status, 200);
  assert.equal(stuAtt.body.length, 1);
  assert.equal(stuAtt.body[0].classId, 'cls-1');
  assert.deepEqual(stuAtt.body[0].records, [{ studentId: 'stu-1', status: 'present' }]);

  const stuAttOther = await api('/attendance/att-2', { token: tokens.student });
  assert.equal(stuAttOther.status, 403);

  const stuHwOther = await api('/homework?classId=cls-2', { token: tokens.student });
  assert.equal(stuHwOther.status, 403);

  const stuDiaryOther = await api('/diaries/dia-2', { token: tokens.student });
  assert.equal(stuDiaryOther.status, 403);

  // Parent scoped to linked child class (cls-1) & records
  const parAtt = await api('/attendance', { token: tokens.parent });
  assert.equal(parAtt.status, 200);
  assert.equal(parAtt.body.length, 1);
  assert.deepEqual(parAtt.body[0].records, [{ studentId: 'stu-1', status: 'present' }]);

  const parHwOther = await api('/homework/hw-2', { token: tokens.parent });
  assert.equal(parHwOther.status, 403);
});

test('Student POST /submissions enforces homework.classId === student.classId & sanitizeRecord skips non-JSON fields', async () => {
  const crossClassSub = await api('/submissions', {
    method: 'POST',
    token: tokens.student,
    body: { homeworkId: 'hw-2', submissionText: 'Trying cross-class submit' },
  });
  assert.equal(crossClassSub.status, 403);

  const validSub = await api('/submissions', {
    method: 'POST',
    token: tokens.student,
    body: { homeworkId: 'hw-1', submissionText: '{"literal":"keep-as-string"}' },
  });
  assert.equal(validSub.status, 201);
  assert.equal(validSub.body.studentId, 'stu-1');
  assert.equal(validSub.body.status, 'pending');
  assert.equal(typeof validSub.body.submissionText, 'string');
  assert.equal(validSub.body.submissionText, '{"literal":"keep-as-string"}');

  // Verify sanitizeRecord kept homework.description as string
  const hw = await api('/homework/hw-1', { token: tokens.student });
  assert.equal(hw.status, 200);
  assert.equal(typeof hw.body.description, 'string');
});

test('Pagination take cap defaults and caps to 200', async () => {
  const defaultList = await api('/news', { token: tokens.admin });
  assert.equal(defaultList.status, 200);
  assert.equal(defaultList.body.length, 200);

  const cappedList = await api('/news?take=999', { token: tokens.admin });
  assert.equal(cappedList.status, 200);
  assert.equal(cappedList.body.length, 200);

  const smallPage = await api('/news?take=5&skip=10', { token: tokens.admin });
  assert.equal(smallPage.status, 200);
  assert.equal(smallPage.body.length, 5);
  assert.equal(smallPage.body[0].id, 'news-11');

  const invalidTake = await api('/news?take=abc', { token: tokens.admin });
  assert.equal(invalidTake.status, 400);
});
