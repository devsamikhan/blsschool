import express from 'express';
import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import jwt, { JwtPayload } from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

dotenv.config();

// ─── CRITICAL STARTUP SECURITY VALIDATION ───
const JWT_SECRET_RAW = process.env.JWT_SECRET;
if (!JWT_SECRET_RAW || JWT_SECRET_RAW.length < 32) {
  console.error('[FATAL] JWT_SECRET environment variable must be set and at least 32 characters long.');
  process.exit(1);
}
const JWT_SECRET: string = JWT_SECRET_RAW;

const DEFAULT_DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const ALLOWED_ORIGINS: string[] = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const EFFECTIVE_ORIGINS = ALLOWED_ORIGINS.length > 0 ? ALLOWED_ORIGINS : DEFAULT_DEV_ORIGINS;

const VALID_ROLES = [
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'accountant',
  'teacher',
  'student',
  'parent',
] as const;
type Role = (typeof VALID_ROLES)[number];

const TEACHER_ATTENDANCE_CLASS_ID = '__TEACHER_ATTENDANCE__';

interface AuthTokenPayload extends JwtPayload {
  id: string;
  role: Role;
  schoolId: string;
  tenantId?: string;
}

interface AuthenticatedRequest extends express.Request {
  user?: AuthTokenPayload;
}

// ─── SYSTEM STARTUP LOGS (NO SECRETS OR URL PREVIEWS) ───
console.log('[System] Environment initialized:', {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: process.env.PORT || '3001',
  GAS_CONFIGURED: Boolean(process.env.VITE_GAS_URL),
  CORS_ORIGINS_COUNT: EFFECTIVE_ORIGINS.length,
});

const modelMap: Record<string, keyof PrismaClient> = {
  users: 'user',
  classes: 'class',
  homework: 'homework',
  submissions: 'submission',
  teacherClasses: 'teacherClass',
  feeRecords: 'feeRecord',
  expenses: 'expense',
  announcements: 'announcement',
  attendance: 'attendanceRecord',
  examResults: 'examResult',
  admissions: 'admissionApplication',
  contactInquiries: 'contactInquiry',
  news: 'newsItem',
  inventory: 'inventoryItem',
  diaries: 'diary',
};

// Sensitive resources bypass the in-memory cache entirely
const SENSITIVE_RESOURCES = new Set<string>([
  'users',
  'feeRecords',
  'expenses',
  'admissions',
  'contactInquiries',
  'submissions',
  'examResults',
]);

// ─── PER-RESOURCE QUERY & BODY FIELD ALLOWLISTS ───
const ALLOWED_QUERY_FIELDS: Record<string, readonly string[]> = {
  users: ['id', 'name', 'role', 'role_like', 'schoolId', 'classId', 'status'],
  classes: ['id', 'name', 'section'],
  homework: ['id', 'classId', 'subject', 'createdBy', 'status', 'dueDate'],
  submissions: ['id', 'homeworkId', 'studentId', 'status'],
  teacherClasses: ['id', 'teacherId', 'classId', 'subject'],
  feeRecords: ['id', 'studentId', 'classId', 'feeType', 'status', 'month', 'year', 'isLeakage'],
  expenses: ['id', 'category', 'date', 'approvedBy'],
  announcements: ['id', 'type', 'priority', 'isActive', 'targetRoles_like', 'createdBy'],
  attendance: ['id', 'classId', 'date', 'markedBy'],
  examResults: ['id', 'studentId', 'classId', 'session'],
  admissions: ['id', 'status', 'gradeAppliedFor'],
  contactInquiries: ['id', 'status'],
  news: ['id', 'category', 'isActive', 'author'],
  inventory: ['id', 'category', 'condition', 'status', 'location', 'assignedTo'],
  diaries: ['id', 'classId', 'teacherId', 'subject', 'date'],
};

const ALLOWED_CREATE_FIELDS: Record<string, readonly string[]> = {
  users: ['name', 'role', 'schoolId', 'password', 'email', 'phone', 'address', 'classId', 'studentIds', 'subjects', 'profilePic', 'status'],
  classes: ['name', 'section', 'maxStudents'],
  homework: ['title', 'subject', 'description', 'classId', 'dueDate', 'createdBy', 'teacherName', 'attachments', 'status', 'totalMarks'],
  submissions: ['homeworkId', 'studentId', 'studentName', 'submissionText', 'attachments', 'status', 'marks', 'totalMarks', 'feedback', 'checkedAt', 'checkedBy'],
  teacherClasses: ['teacherId', 'classId', 'subject'],
  feeRecords: ['studentId', 'studentName', 'classId', 'className', 'feeType', 'totalFee', 'paid', 'balance', 'dueDate', 'status', 'month', 'year', 'concessionAmount', 'concessionType', 'isLeakage', 'payments'],
  expenses: ['date', 'category', 'amount', 'description', 'paidTo', 'paymentMethod', 'receiptNo', 'approvedBy'],
  announcements: ['title', 'message', 'type', 'priority', 'targetRoles', 'targetClasses', 'createdBy', 'createdByName', 'createdByRole', 'isActive', 'expiresAt'],
  attendance: ['classId', 'date', 'records', 'markedBy'],
  examResults: ['studentId', 'classId', 'session', 'exams', 'attendance', 'rank', 'standing', 'remarks'],
  admissions: ['studentName', 'fatherName', 'dateOfBirth', 'gender', 'previousSchool', 'gradeAppliedFor', 'address', 'parentPhone', 'parentEmail'],
  contactInquiries: ['name', 'email', 'message'],
  news: ['title', 'content', 'category', 'imageUrl', 'author', 'publishedAt', 'isActive'],
  inventory: ['name', 'category', 'quantity', 'condition', 'location', 'assignedTo', 'purchaseDate', 'cost', 'lastChecked', 'status'],
  diaries: ['title', 'subject', 'content', 'classId', 'teacherId', 'teacherName', 'date'],
};

const ALLOWED_UPDATE_FIELDS: Record<string, readonly string[]> = {
  ...ALLOWED_CREATE_FIELDS,
  users: ['name', 'role', 'password', 'email', 'phone', 'address', 'classId', 'studentIds', 'subjects', 'profilePic', 'status'],
  admissions: [...ALLOWED_CREATE_FIELDS.admissions, 'status'],
  contactInquiries: [...ALLOWED_CREATE_FIELDS.contactInquiries, 'status'],
};

const USER_SELF_UPDATE_FIELDS: readonly string[] = ['name', 'email', 'phone', 'address', 'profilePic', 'password'];
const STUDENT_SUBMISSION_CREATE_FIELDS: readonly string[] = ['homeworkId', 'submissionText', 'attachments'];
const STUDENT_SUBMISSION_UPDATE_FIELDS: readonly string[] = ['submissionText', 'attachments'];

const JSON_FIELDS_BY_MODEL = new Set<string>([
  'studentIds',
  'subjects',
  'attachments',
  'payments',
  'targetRoles',
  'targetClasses',
  'records',
  'exams',
]);

// ─── RBAC MATRIX ───
interface ResourceRBAC {
  read: readonly Role[];
  create: readonly Role[];
  update: readonly Role[];
  delete: readonly Role[];
}

const RBAC_POLICY: Record<string, ResourceRBAC> = {
  users: {
    read: VALID_ROLES, // student/parent scoped to self (and parent's linked studentIds)
    create: ['superadmin', 'admin', 'principal'],
    update: VALID_ROLES, // non-admin/principal scoped to self + USER_SELF_UPDATE_FIELDS
    delete: ['superadmin', 'admin', 'principal'],
  },
  classes: {
    read: VALID_ROLES,
    create: ['superadmin', 'admin', 'principal'],
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  homework: {
    read: ['superadmin', 'admin', 'principal', 'teacher', 'student', 'parent'],
    create: ['superadmin', 'admin', 'principal', 'teacher'],
    update: ['superadmin', 'admin', 'principal', 'teacher'],
    delete: ['superadmin', 'admin', 'principal', 'teacher'],
  },
  submissions: {
    read: ['superadmin', 'admin', 'principal', 'teacher', 'student', 'parent'], // student/parent/teacher scoped
    create: ['superadmin', 'admin', 'principal', 'teacher', 'student'],
    update: ['superadmin', 'admin', 'principal', 'teacher', 'student'],
    delete: ['superadmin', 'admin', 'principal', 'student'],
  },
  teacherClasses: {
    read: VALID_ROLES,
    create: ['superadmin', 'admin', 'principal'],
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  feeRecords: {
    read: ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'student', 'parent'], // student/parent scoped; teacher excluded
    create: ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant'],
    update: ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant'],
    delete: ['superadmin', 'admin', 'principal', 'accountant'],
  },
  expenses: {
    read: ['superadmin', 'admin', 'principal', 'accountant'],
    create: ['superadmin', 'admin', 'principal', 'accountant'],
    update: ['superadmin', 'admin', 'principal', 'accountant'],
    delete: ['superadmin', 'admin', 'principal', 'accountant'],
  },
  announcements: {
    read: VALID_ROLES,
    create: ['superadmin', 'admin', 'principal'],
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  attendance: {
    read: VALID_ROLES, // student/parent/teacher scoped; accountant strictly scoped to __TEACHER_ATTENDANCE__
    create: ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'teacher'],
    update: ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'teacher'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  examResults: {
    read: ['superadmin', 'admin', 'principal', 'teacher', 'student', 'parent'], // student/parent/teacher scoped
    create: ['superadmin', 'admin', 'principal', 'teacher'],
    update: ['superadmin', 'admin', 'principal', 'teacher'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  admissions: {
    read: ['superadmin', 'admin', 'principal'],
    create: ['superadmin', 'admin', 'principal'], // public anonymous POST handled by dedicated /admissions route
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  contactInquiries: {
    read: ['superadmin', 'admin', 'principal'],
    create: ['superadmin', 'admin', 'principal'], // public anonymous POST handled by dedicated /contactInquiries route
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  news: {
    read: VALID_ROLES,
    create: ['superadmin', 'admin', 'principal'],
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  inventory: {
    read: ['superadmin', 'admin', 'principal', 'accountant', 'teacher'],
    create: ['superadmin', 'admin', 'principal'],
    update: ['superadmin', 'admin', 'principal'],
    delete: ['superadmin', 'admin', 'principal'],
  },
  diaries: {
    read: ['superadmin', 'admin', 'principal', 'teacher', 'student', 'parent'], // student/parent/teacher scoped
    create: ['superadmin', 'admin', 'principal', 'teacher'],
    update: ['superadmin', 'admin', 'principal', 'teacher'],
    delete: ['superadmin', 'admin', 'principal', 'teacher'],
  },
};

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

const corsOriginValidator = (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
  if (!origin) return callback(null, true);
  if (EFFECTIVE_ORIGINS.includes(origin)) return callback(null, true);
  return callback(new Error('CORS_NOT_ALLOWED'));
};

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: corsOriginValidator,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    credentials: true,
  },
});

let prisma = new PrismaClient();
const PORT = process.env.PORT || 3001;
const GAS_URL = process.env.VITE_GAS_URL || '';
const MAX_PAGE_SIZE = 200;

export const __setPrismaForTest = (mockClient: PrismaClient) => {
  prisma = mockClient;
};

// ─── SECURITY HEADERS MIDDLEWARE ───
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// ─── RATE LIMITING ENGINE (IN-MEMORY, DEPENDENCY-FREE) ───
interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const createRateLimiter = (windowMs: number, maxRequests: number, name: string) => {
  const store = new Map<string, RateLimitEntry>();

  const timer = setInterval(() => {
    const now = Date.now();
    store.forEach((entry, key) => {
      if (entry.resetAt <= now) store.delete(key);
    });
  }, Math.min(windowMs, 60_000));
  timer.unref();

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${name}:${clientIp}`;
    const now = Date.now();
    const existing = store.get(key);

    if (!existing || existing.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (existing.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    existing.count += 1;
    return next();
  };
};

const loginLimiter = createRateLimiter(15 * 60 * 1000, 10, 'login');
const publicFormLimiter = createRateLimiter(15 * 60 * 1000, 10, 'public-form');
const apiLimiter = createRateLimiter(60 * 1000, 200, 'api');

app.use(
  cors({
    origin: corsOriginValidator,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(apiLimiter);

/**
 * ─── Google Apps Script Sync (Server-Side) ───
 * Uses POST JSON body with minimal non-PII notification metadata so PII is never leaked in URL query params.
 */
async function syncToGAS(payload: Record<string, unknown>, type: 'admission' | 'inquiry' | 'diary') {
  if (!GAS_URL) {
    return;
  }

  try {
    const response = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, ...payload }),
    });

    if (!response.ok) {
      console.error(`[GAS Sync] ${type} delivery failed with status ${response.status}`);
    }
  } catch (err) {
    console.error(`[GAS Sync] Error during ${type} transmission:`, (err as Error).message);
  }
}

// ─── HEALTH CHECK & DB STABILITY ───
app.get('/health', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', database: 'connected', socket: 'active' });
  } catch (err) {
    console.error('[Health Check] Database error:', (err as Error).message);
    res.status(503).json({ status: 'degraded', database: 'disconnected' });
  }
});

// ─── STARTUP DATABASE CHECK ───
const checkDatabase = async () => {
  try {
    console.log('[Prisma] Initiating heartbeat check...');
    await prisma.$queryRaw`SELECT 1`;
    console.log('[Prisma] Database heartbeat: Operational.');
  } catch (err) {
    console.error('[Prisma] Connection Critical:', (err as Error).message);
    console.warn('[System] Entering DEGRADED mode. Features requiring DB will fail gracefully.');
  }
};
if (require.main === module && !process.env.BLS_TEST_MODE) {
  void checkDatabase();
}

// ─── ACTIVE USER & TENANT VERIFICATION HELPERS (R-11) ───
async function verifyActiveTokenClaims(
  payload: AuthTokenPayload
): Promise<{ ok: true; user: AuthTokenPayload } | { ok: false; status: number; error: string }> {
  if (!payload || typeof payload !== 'object' || !payload.id || !VALID_ROLES.includes(payload.role)) {
    return { ok: false, status: 403, error: 'Invalid token claims.' };
  }

  let dbUser: Record<string, unknown> | null = null;
  try {
    dbUser = (await prisma.user.findUnique({
      where: { id: payload.id },
    })) as unknown as Record<string, unknown> | null;
  } catch (err) {
    console.error('[Auth Recheck Error]:', (err as Error).message);
    return { ok: false, status: 503, error: 'Unable to verify active account status.' };
  }

  if (!dbUser) {
    return { ok: false, status: 401, error: 'Account not found or removed.' };
  }
  if (dbUser.isArchived === true || String(dbUser.status || '').toLowerCase() !== 'active') {
    return { ok: false, status: 403, error: 'Account is inactive, archived, or disabled.' };
  }
  const dbRole = String(dbUser.role || '');
  if (!VALID_ROLES.includes(dbRole as Role) || dbRole !== payload.role) {
    return { ok: false, status: 403, error: 'Account role has changed. Please sign in again.' };
  }
  const revokedBefore = Number(dbUser.sessionRevokedBefore || 0);
  const tokenIssuedAtMs = typeof payload.iat === 'number' ? payload.iat * 1000 : 0;
  if (Number.isFinite(revokedBefore) && revokedBefore > 0 && tokenIssuedAtMs < revokedBefore) {
    return { ok: false, status: 401, error: 'Session has been revoked. Please sign in again.' };
  }

  const dbTenantId = typeof dbUser.tenantId === 'string' && dbUser.tenantId.trim()
    ? dbUser.tenantId.trim()
    : undefined;
  if (dbTenantId && payload.tenantId && payload.tenantId !== dbTenantId) {
    return { ok: false, status: 403, error: 'Tenant claim mismatch. Please sign in again.' };
  }

  return {
    ok: true,
    user: {
      ...payload,
      role: dbRole as Role,
      schoolId: typeof dbUser.schoolId === 'string' ? dbUser.schoolId : payload.schoolId,
      ...(dbTenantId || payload.tenantId ? { tenantId: dbTenantId || payload.tenantId } : {}),
    },
  };
}

function matchesTenantScope(record: Record<string, unknown>, user: AuthTokenPayload): boolean {
  if (user.role === 'superadmin') return true;
  if (!user.tenantId) return true;
  const recordTenant = typeof record.tenantId === 'string' ? record.tenantId.trim() : '';
  if (!recordTenant) return true;
  return recordTenant === user.tenantId;
}

function disconnectUserSockets(userId: string) {
  io.in(`user:${userId}`).disconnectSockets(true);
}

// ─── SOCKET.IO AUTHENTICATION & SYNC ───
io.use(async (socket, next) => {
  const authToken =
    (typeof socket.handshake.auth?.token === 'string' && socket.handshake.auth.token) ||
    (typeof socket.handshake.headers?.authorization === 'string' &&
      socket.handshake.headers.authorization.startsWith('Bearer ') &&
      socket.handshake.headers.authorization.slice(7));

  if (!authToken) {
    return next(new Error('Unauthorized: Missing authentication token.'));
  }

  try {
    const decoded = jwt.verify(authToken, JWT_SECRET, { algorithms: ['HS256'] }) as AuthTokenPayload;
    const verification = await verifyActiveTokenClaims(decoded);
    if (!verification.ok) {
      return next(new Error(`Unauthorized: ${verification.error}`));
    }
    socket.data.user = verification.user;
    return next();
  } catch {
    return next(new Error('Unauthorized: Invalid or expired token.'));
  }
});

io.on('connection', (socket) => {
  const user = socket.data.user as AuthTokenPayload | undefined;
  if (user) {
    void socket.join(`role:${user.role}`);
    void socket.join(`user:${user.id}`);
    if (user.tenantId) {
      void socket.join(`tenant:${user.tenantId}`);
    }
  }
  console.log('[Socket] Authenticated peer connected:', socket.id);
  socket.on('disconnect', () => console.log('[Socket] Peer disconnected:', socket.id));
});

// ─── HIGH-SPEED BOUNDED IN-MEMORY CACHE ENGINE ───
const cacheStore = new Map<string, { data: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 15000;
const CACHE_MAX_ENTRIES = 1000;

const sweepExpiredCache = () => {
  const now = Date.now();
  cacheStore.forEach((entry, key) => {
    if (entry.expiresAt <= now) cacheStore.delete(key);
  });
};

const cacheSweepTimer = setInterval(sweepExpiredCache, 30_000);
cacheSweepTimer.unref();

const getCached = (key: string) => {
  const cached = cacheStore.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  cacheStore.delete(key);
  return null;
};

const setCached = (key: string, data: unknown) => {
  if (!cacheStore.has(key) && cacheStore.size >= CACHE_MAX_ENTRIES) {
    sweepExpiredCache();
    while (cacheStore.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = cacheStore.keys().next().value;
      if (oldestKey === undefined) break;
      cacheStore.delete(oldestKey);
    }
  }
  cacheStore.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
};

const invalidateResourceCache = (resource: string) => {
  const keysToDel: string[] = [];
  cacheStore.forEach((_, key) => {
    if (key.startsWith(`/${resource}:`)) keysToDel.push(key);
  });
  keysToDel.forEach((k) => cacheStore.delete(k));
};

const broadcastSync = (resource: string, action: string, data?: Record<string, unknown>) => {
  invalidateResourceCache(resource);
  const payload = {
    resource,
    action,
    id: data?.id,
    timestamp: new Date().toISOString(),
  };

  if (resource === 'admissions' || resource === 'contactInquiries') {
    io.to(['role:superadmin', 'role:admin', 'role:principal']).emit('data-updated', payload);
    return;
  }
  if (resource === 'expenses') {
    io.to(['role:superadmin', 'role:admin', 'role:principal', 'role:accountant']).emit('data-updated', payload);
    return;
  }
  if (resource === 'feeRecords') {
    const rooms = ['role:superadmin', 'role:admin', 'role:principal', 'role:vice_principal', 'role:accountant'];
    if (typeof data?.studentId === 'string') rooms.push(`user:${data.studentId}`);
    io.to(rooms).emit('data-updated', payload);
    return;
  }
  if (resource === 'attendance') {
    const rooms =
      data?.classId === TEACHER_ATTENDANCE_CLASS_ID
        ? ['role:superadmin', 'role:admin', 'role:principal', 'role:vice_principal', 'role:accountant']
        : ['role:superadmin', 'role:admin', 'role:principal', 'role:vice_principal', 'role:teacher'];
    io.to(rooms).emit('data-updated', payload);
    return;
  }
  if (resource === 'users') {
    const rooms = ['role:superadmin', 'role:admin', 'role:principal'];
    if (typeof data?.id === 'string') rooms.push(`user:${data.id}`);
    io.to(rooms).emit('data-updated', payload);
    return;
  }
  if (resource === 'submissions' || resource === 'examResults') {
    const rooms = ['role:superadmin', 'role:admin', 'role:principal', 'role:teacher'];
    if (typeof data?.studentId === 'string') rooms.push(`user:${data.studentId}`);
    io.to(rooms).emit('data-updated', payload);
    return;
  }
  if (resource === 'inventory') {
    io.to(['role:superadmin', 'role:admin', 'role:principal', 'role:accountant', 'role:teacher']).emit('data-updated', payload);
    return;
  }

  io.emit('data-updated', payload);
};

// ─── UTILITIES & SANITIZATION ───
const generateSchoolId = (role: string): string => {
  const now = new Date();
  const year = now.getFullYear();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');

  const prefixes: Record<string, string> = {
    superadmin: 'SUP',
    admin: 'ADM',
    principal: 'PRN',
    vice_principal: 'VP',
    accountant: 'ACC',
    teacher: 'TCH',
    student: 'STU',
    parent: 'PAR',
  };

  const rolePrefix = prefixes[role] || 'USR';
  const session = role === 'student' ? 'ACAD' : 'FAC';
  const hex = randomInt(0, 65536).toString(16).toUpperCase().padStart(4, '0');

  return `${rolePrefix}-${year}${month}-${session}-${hex}`;
};

const pickAllowedFields = (body: unknown, allowedFields: readonly string[]): Record<string, unknown> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {};
  }
  const source = body as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(source, field) && source[field] !== undefined) {
      picked[field] = source[field];
    }
  }
  return picked;
};

const serializeJsonFields = (data: Record<string, unknown>) => {
  for (const k of Object.keys(data)) {
    if (typeof data[k] === 'object' && data[k] !== null) {
      data[k] = JSON.stringify(data[k]);
    }
  }
};

const sanitizeRecord = (modelName: keyof PrismaClient, item: Record<string, unknown>): Record<string, unknown> => {
  const parsed: Record<string, unknown> = { ...item };
  if (modelName === 'user') {
    delete parsed.password;
  }
  for (const k of Object.keys(parsed)) {
    const val = parsed[k];
    if (typeof val === 'string' && JSON_FIELDS_BY_MODEL.has(k)) {
      try {
        parsed[k] = JSON.parse(val);
      } catch {
        // Keep original string if not valid JSON
      }
    }
  }
  return parsed;
};

const getParentLinkedStudentIds = async (parentId: string): Promise<string[]> => {
  const parent = await prisma.user.findUnique({
    where: { id: parentId },
    select: { studentIds: true },
  });
  if (!parent?.studentIds) return [];
  try {
    const parsed = JSON.parse(parent.studentIds);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

const getTeacherAssignedClassIds = async (teacherId: string): Promise<string[]> => {
  const rows = await prisma.teacherClass.findMany({
    where: { teacherId },
    select: { classId: true },
  });
  return Array.from(new Set(rows.map((r) => r.classId).filter((cid): cid is string => typeof cid === 'string' && cid.length > 0)));
};

const getStudentClassId = async (studentId: string): Promise<string | null> => {
  const student = await prisma.user.findUnique({
    where: { id: studentId },
    select: { classId: true },
  });
  return student?.classId || null;
};

const getParentScope = async (parentId: string): Promise<{ linkedIds: string[]; classIds: string[] }> => {
  const linkedIds = await getParentLinkedStudentIds(parentId);
  if (linkedIds.length === 0) return { linkedIds: [], classIds: [] };
  const children = await prisma.user.findMany({
    where: { id: { in: linkedIds } },
    select: { classId: true },
  });
  const classIds = Array.from(
    new Set(children.map((c) => c.classId).filter((cid): cid is string => typeof cid === 'string' && cid.length > 0))
  );
  return { linkedIds, classIds };
};

const filterAttendanceRecordsForStudents = (
  record: Record<string, unknown>,
  allowedStudentIds: Set<string>
): Record<string, unknown> => {
  if (!Array.isArray(record.records)) {
    return { ...record, records: [] };
  }
  return {
    ...record,
    records: record.records.filter(
      (entry) =>
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).studentId === 'string' &&
        allowedStudentIds.has((entry as Record<string, unknown>).studentId as string)
    ),
  };
};

// ─── AUTHENTICATION ───
app.post('/auth/login', loginLimiter, async (req, res) => {
  const { schoolId, password } = req.body ?? {};
  if (typeof schoolId !== 'string' || typeof password !== 'string' || !schoolId.trim() || !password) {
    return res.status(400).json({ error: 'Missing or invalid credentials.' });
  }

  try {
    const user = await prisma.user.findFirst({
      where: {
        schoolId: schoolId.trim(),
        status: 'active',
      },
    });

    if (!user || (user as unknown as Record<string, unknown>).isArchived === true) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }
    if (!VALID_ROLES.includes(user.role as Role)) {
      return res.status(403).json({ error: 'Account role is not authorized.' });
    }

    // Strict bcrypt verification only (no plaintext fallback)
    if (!user.password.startsWith('$2a$') && !user.password.startsWith('$2b$')) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }

    const userRecord = user as unknown as Record<string, unknown>;
    const tenantId =
      typeof userRecord.tenantId === 'string' && userRecord.tenantId.trim()
        ? userRecord.tenantId.trim()
        : undefined;
    const safeUser = sanitizeRecord('user', userRecord);
    const token = jwt.sign(
      { id: user.id, role: user.role, schoolId: user.schoolId, ...(tenantId ? { tenantId } : {}) },
      JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '7d' }
    );

    return res.json({ token, user: safeUser });
  } catch (err) {
    console.error('[Auth Error]:', (err as Error).message);
    return res.status(500).json({ error: 'Authentication service error.' });
  }
});

// ─── PUBLIC ANONYMOUS FORM ROUTES (RATE-LIMITED & MASS-ASSIGNMENT PROTECTED) ───
app.post('/admissions', publicFormLimiter, async (req, res) => {
  try {
    const data = pickAllowedFields(req.body, ALLOWED_CREATE_FIELDS.admissions);
    const required = ['studentName', 'fatherName', 'dateOfBirth', 'gender', 'gradeAppliedFor', 'address', 'parentPhone', 'parentEmail'];
    for (const field of required) {
      if (typeof data[field] !== 'string' || !(data[field] as string).trim()) {
        return res.status(400).json({ error: `Missing required field: ${field}` });
      }
    }
    data.previousSchool = typeof data.previousSchool === 'string' ? data.previousSchool : '';
    data.status = 'pending';

    serializeJsonFields(data);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const created = await prisma.admissionApplication.create({ data: data as any });
    broadcastSync('admissions', 'create', created);

    void syncToGAS(
      {
        id: created.id,
        gradeAppliedFor: created.gradeAppliedFor,
        status: created.status,
        submittedAt: created.submittedAt,
      },
      'admission'
    );

    return res.status(201).json(created);
  } catch (err) {
    console.error('[Public Admissions Error]:', (err as Error).message);
    return res.status(500).json({ error: 'Unable to submit admission application.' });
  }
});

app.post('/contactInquiries', publicFormLimiter, async (req, res) => {
  try {
    const data = pickAllowedFields(req.body, ALLOWED_CREATE_FIELDS.contactInquiries);
    for (const field of ['name', 'email', 'message']) {
      if (typeof data[field] !== 'string' || !(data[field] as string).trim()) {
        return res.status(400).json({ error: `Missing required field: ${field}` });
      }
    }
    data.status = 'pending';

    serializeJsonFields(data);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const created = await prisma.contactInquiry.create({ data: data as any });
    broadcastSync('contactInquiries', 'create', created);

    void syncToGAS(
      {
        id: created.id,
        status: created.status,
        submittedAt: created.submittedAt,
      },
      'inquiry'
    );

    return res.status(201).json(created);
  } catch (err) {
    console.error('[Public Inquiry Error]:', (err as Error).message);
    return res.status(500).json({ error: 'Unable to submit contact inquiry.' });
  }
});

// ─── JWT AUTHENTICATION MIDDLEWARE (EXACT PUBLIC METHOD+PATH MATCHING) ───
const PUBLIC_ROUTES: ReadonlyArray<{ method: string; path: string }> = [
  { method: 'POST', path: '/auth/login' },
  { method: 'GET', path: '/health' },
  { method: 'POST', path: '/admissions' },
  { method: 'POST', path: '/contactInquiries' },
];

const authenticateToken = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const normalizedPath = req.path === '/' ? '/' : req.path.replace(/\/+$/, '');
  const isPublic = PUBLIC_ROUTES.some(
    (route) => route.method === req.method && route.path === normalizedPath
  );
  if (isPublic) return next();

  const authHeader = req.headers['authorization'];
  const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token provided. Access denied.' });

  let payload: AuthTokenPayload;
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (!decoded || typeof decoded !== 'object') {
      return res.status(403).json({ error: 'Token is invalid or expired.' });
    }
    payload = decoded as AuthTokenPayload;
  } catch {
    return res.status(403).json({ error: 'Token is invalid or expired.' });
  }

  const verification = await verifyActiveTokenClaims(payload);
  if (!verification.ok) {
    return res.status(verification.status).json({ error: verification.error });
  }
  (req as AuthenticatedRequest).user = verification.user;
  return next();
};

// Apply Global Protection to all remaining routes
app.use(authenticateToken);

// ─── PROTECTED RESOURCE ROUTES WITH STRICT RBAC, OWNERSHIP & FIELD ALLOWLISTS ───

// Generic GET all / query
app.get('/:resource', async (req, res) => {
  const resource = req.params.resource;
  const modelName = modelMap[resource];
  const rbac = RBAC_POLICY[resource];
  if (!modelName || !rbac) return res.status(404).json({ error: 'Resource not found' });

  const user = (req as AuthenticatedRequest).user;
  if (!user || !rbac.read.includes(user.role)) {
    return res.status(403).json({ error: 'Security Violation: Insufficient permissions.' });
  }

  // Validate pagination parameters
  let take = MAX_PAGE_SIZE;
  if (req.query.take !== undefined) {
    if (typeof req.query.take !== 'string' || !/^\d+$/.test(req.query.take)) {
      return res.status(400).json({ error: 'Invalid pagination parameter: take' });
    }
    const parsedTake = Number(req.query.take);
    if (!Number.isInteger(parsedTake) || parsedTake < 1) {
      return res.status(400).json({ error: 'Pagination parameter take must be >= 1' });
    }
    take = Math.min(parsedTake, MAX_PAGE_SIZE);
  }

  let skip: number | undefined;
  if (req.query.skip !== undefined) {
    if (typeof req.query.skip !== 'string' || !/^\d+$/.test(req.query.skip)) {
      return res.status(400).json({ error: 'Invalid pagination parameter: skip' });
    }
    skip = Number(req.query.skip);
  }

  // Validate query parameters against per-resource allowlist & reject operator injection
  const allowedQuery = ALLOWED_QUERY_FIELDS[resource] || [];
  const where: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(req.query)) {
    if (key === 'take' || key === 'skip') continue;
    if (!allowedQuery.includes(key)) {
      return res.status(400).json({ error: `Invalid query parameter: ${key}` });
    }
    if (typeof value !== 'string') {
      return res.status(400).json({ error: `Invalid query value type for: ${key}` });
    }
    if (key === 'role_like') {
      where['role'] = { contains: value };
    } else if (key === 'targetRoles_like') {
      where['targetRoles'] = { contains: value };
    } else if (key === 'isActive' || key === 'isLeakage') {
      if (value !== 'true' && value !== 'false') {
        return res.status(400).json({ error: `Invalid boolean query value for: ${key}` });
      }
      where[key] = value === 'true';
    } else {
      where[key] = value;
    }
  }

  let attendanceAllowedStudentIds: Set<string> | null = null;
  let teacherUserScopeClassIds: Set<string> | null = null;

  // Ownership & class scoping for student / parent / teacher / accountant
  if (user.role === 'student') {
    if (resource === 'users') {
      where['id'] = user.id;
    } else if (['submissions', 'feeRecords', 'examResults'].includes(resource)) {
      where['studentId'] = user.id;
    } else if (['attendance', 'homework', 'diaries', 'teacherClasses'].includes(resource)) {
      const studentClassId = await getStudentClassId(user.id);
      if (!studentClassId) return res.json([]);
      if (typeof where.classId === 'string' && where.classId !== studentClassId) {
        return res.status(403).json({ error: 'Security Violation: Access denied for another class.' });
      }
      where['classId'] = studentClassId;
      if (resource === 'attendance') {
        attendanceAllowedStudentIds = new Set([user.id]);
      }
    }
  } else if (user.role === 'parent') {
    if (resource === 'users' || ['submissions', 'feeRecords', 'examResults'].includes(resource)) {
      const linkedIds = await getParentLinkedStudentIds(user.id);
      if (resource === 'users') {
        where['id'] = { in: [user.id, ...linkedIds] };
      } else {
        if (linkedIds.length === 0) return res.json([]);
        where['studentId'] = { in: linkedIds };
      }
    } else if (['attendance', 'homework', 'diaries', 'teacherClasses'].includes(resource)) {
      const { linkedIds, classIds } = await getParentScope(user.id);
      if (linkedIds.length === 0 || classIds.length === 0) return res.json([]);
      if (typeof where.classId === 'string' && !classIds.includes(where.classId)) {
        return res.status(403).json({ error: 'Security Violation: Access denied for another class.' });
      }
      if (!where.classId) {
        where['classId'] = { in: classIds };
      }
      if (resource === 'attendance') {
        attendanceAllowedStudentIds = new Set(linkedIds);
      }
    }
  } else if (user.role === 'accountant' && resource === 'attendance') {
    if (typeof where.classId === 'string' && where.classId !== TEACHER_ATTENDANCE_CLASS_ID) {
      return res.status(403).json({
        error: 'Security Violation: Accountants can only access teaching staff attendance.',
      });
    }
    where['classId'] = TEACHER_ATTENDANCE_CLASS_ID;
  } else if (user.role === 'teacher') {
    if (resource === 'users') {
      const assignedClassIds = await getTeacherAssignedClassIds(user.id);
      teacherUserScopeClassIds = new Set(assignedClassIds);
    } else if (resource === 'teacherClasses') {
      where['teacherId'] = user.id;
    } else if (['attendance', 'homework', 'diaries', 'examResults'].includes(resource)) {
      const assignedClassIds = await getTeacherAssignedClassIds(user.id);
      if (typeof where.classId === 'string') {
        if (!assignedClassIds.includes(where.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
        }
      } else {
        if (assignedClassIds.length === 0) return res.json([]);
        where['classId'] = { in: assignedClassIds };
      }
    } else if (resource === 'submissions') {
      const assignedClassIds = await getTeacherAssignedClassIds(user.id);
      if (assignedClassIds.length === 0) return res.json([]);
      if (typeof where.homeworkId === 'string') {
        const hw = await prisma.homework.findUnique({
          where: { id: where.homeworkId },
          select: { classId: true },
        });
        if (!hw || !assignedClassIds.includes(hw.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this homework class.' });
        }
      } else {
        const hwList = await prisma.homework.findMany({
          where: { classId: { in: assignedClassIds } },
          select: { id: true },
        });
        const hwIds = hwList.map((h) => h.id);
        if (hwIds.length === 0) return res.json([]);
        where['homeworkId'] = { in: hwIds };
      }
    }
  }

  const useCache = !SENSITIVE_RESOURCES.has(resource);
  const cacheKey = `/${resource}:${user.role}:${user.id}:${user.tenantId || 'default'}:${req.originalUrl}`;
  if (useCache) {
    const cachedData = getCached(cacheKey);
    if (cachedData) {
      res.setHeader('X-Cache-Hit', 'true');
      return res.json(cachedData);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = prisma[modelName] as any;
  try {
    const items = (await model.findMany({
      where,
      take,
      ...(skip !== undefined ? { skip } : {}),
    })) as Record<string, unknown>[];
    let parsedItems = items
      .filter((item) => matchesTenantScope(item, user))
      .map((item) => sanitizeRecord(modelName, item));
    if (teacherUserScopeClassIds) {
      const allowedClasses = teacherUserScopeClassIds;
      parsedItems = parsedItems.filter(
        (item) =>
          item.id === user.id ||
          (item.role === 'student' &&
            typeof item.classId === 'string' &&
            allowedClasses.has(item.classId))
      );
    }
    if (attendanceAllowedStudentIds) {
      const allowedSet = attendanceAllowedStudentIds;
      parsedItems = parsedItems.map((item) => filterAttendanceRecordsForStudents(item, allowedSet));
    }

    if (useCache) {
      setCached(cacheKey, parsedItems);
      res.setHeader('X-Cache-Hit', 'false');
    }
    return res.json(parsedItems);
  } catch (err) {
    console.error(`[GET Error] ${resource}:`, (err as Error).message);
    return res.status(500).json({ error: 'Unable to retrieve records.' });
  }
});

// Generic GET by ID
app.get('/:resource/:id', async (req, res) => {
  const resource = req.params.resource;
  const modelName = modelMap[resource];
  const rbac = RBAC_POLICY[resource];
  if (!modelName || !rbac) return res.status(404).json({ error: 'Resource not found' });

  const user = (req as AuthenticatedRequest).user;
  if (!user || !rbac.read.includes(user.role)) {
    return res.status(403).json({ error: 'Security Violation: Insufficient permissions.' });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = prisma[modelName] as any;
  try {
    const item = (await model.findUnique({ where: { id: req.params.id } })) as Record<string, unknown> | null;
    if (!item) return res.status(404).json({ error: 'Not found' });
    if (!matchesTenantScope(item, user)) {
      return res.status(403).json({ error: 'Security Violation: Cross-tenant access denied.' });
    }

    let attendanceAllowedStudentIds: Set<string> | null = null;

    // Ownership & class checks for student, parent, accountant & teacher
    if (user.role === 'student') {
      if (resource === 'users' && item.id !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Access denied.' });
      }
      if (['submissions', 'feeRecords', 'examResults'].includes(resource) && item.studentId !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Access denied.' });
      }
      if (['attendance', 'homework', 'diaries', 'teacherClasses'].includes(resource)) {
        const studentClassId = await getStudentClassId(user.id);
        if (!studentClassId || item.classId !== studentClassId) {
          return res.status(403).json({ error: 'Security Violation: Access denied.' });
        }
        if (resource === 'attendance') {
          attendanceAllowedStudentIds = new Set([user.id]);
        }
      }
    } else if (user.role === 'parent') {
      if (resource === 'users' || ['submissions', 'feeRecords', 'examResults'].includes(resource)) {
        const linkedIds = await getParentLinkedStudentIds(user.id);
        const targetId = resource === 'users' ? item.id : item.studentId;
        const allowedIds = resource === 'users' ? [user.id, ...linkedIds] : linkedIds;
        if (typeof targetId !== 'string' || !allowedIds.includes(targetId)) {
          return res.status(403).json({ error: 'Security Violation: Access denied.' });
        }
      } else if (['attendance', 'homework', 'diaries', 'teacherClasses'].includes(resource)) {
        const { linkedIds, classIds } = await getParentScope(user.id);
        if (linkedIds.length === 0 || typeof item.classId !== 'string' || !classIds.includes(item.classId)) {
          return res.status(403).json({ error: 'Security Violation: Access denied.' });
        }
        if (resource === 'attendance') {
          attendanceAllowedStudentIds = new Set(linkedIds);
        }
      }
    } else if (user.role === 'accountant' && resource === 'attendance') {
      if (item.classId !== TEACHER_ATTENDANCE_CLASS_ID) {
        return res.status(403).json({
          error: 'Security Violation: Accountants can only access teaching staff attendance.',
        });
      }
    } else if (user.role === 'teacher') {
      if (resource === 'users') {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        const isAllowedStudent =
          item.role === 'student' &&
          typeof item.classId === 'string' &&
          assignedClassIds.includes(item.classId);
        if (item.id !== user.id && !isAllowedStudent) {
          return res.status(403).json({ error: 'Security Violation: Access denied.' });
        }
      } else if (resource === 'teacherClasses' && item.teacherId !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Access denied.' });
      } else if (['attendance', 'homework', 'diaries', 'examResults'].includes(resource)) {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        if (typeof item.classId !== 'string' || !assignedClassIds.includes(item.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
        }
      } else if (resource === 'submissions') {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        const hw = await prisma.homework.findUnique({
          where: { id: String(item.homeworkId || '') },
          select: { classId: true },
        });
        if (!hw || !assignedClassIds.includes(hw.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this homework class.' });
        }
      }
    }

    let sanitized = sanitizeRecord(modelName, item);
    if (attendanceAllowedStudentIds) {
      sanitized = filterAttendanceRecordsForStudents(sanitized, attendanceAllowedStudentIds);
    }
    return res.json(sanitized);
  } catch (err) {
    console.error(`[GET/:id Error] ${resource}:`, (err as Error).message);
    return res.status(500).json({ error: 'Unable to retrieve record.' });
  }
});

// Generic POST
app.post('/:resource', async (req, res) => {
  const resource = req.params.resource;
  const modelName = modelMap[resource];
  const rbac = RBAC_POLICY[resource];
  if (!modelName || !rbac) return res.status(404).json({ error: 'Resource not found' });

  const user = (req as AuthenticatedRequest).user;
  if (!user || !rbac.create.includes(user.role)) {
    return res.status(403).json({ error: 'Security Violation: Insufficient permissions.' });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = prisma[modelName] as any;

  try {
    let allowedFields = ALLOWED_CREATE_FIELDS[resource] || [];
    if (resource === 'submissions' && user.role === 'student') {
      allowedFields = STUDENT_SUBMISSION_CREATE_FIELDS;
    }

    const data = pickAllowedFields(req.body, allowedFields);

    if (modelName === 'user') {
      if (typeof data.role !== 'string' || !VALID_ROLES.includes(data.role as Role)) {
        return res.status(400).json({ error: 'Invalid or missing user role.' });
      }
      if (user.role === 'principal' && ['admin', 'superadmin'].includes(data.role)) {
        return res.status(403).json({ error: 'Security Violation: Principals cannot create admin or superadmin accounts.' });
      }
      if (user.role === 'admin' && data.role === 'superadmin') {
        return res.status(403).json({ error: 'Security Violation: Only superadmin can create superadmin accounts.' });
      }
      if (typeof data.password !== 'string' || data.password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
      }
      if (typeof data.schoolId !== 'string' || !data.schoolId.trim()) {
        data.schoolId = generateSchoolId(data.role);
      }
      data.password = await bcrypt.hash(data.password, 10);
    }

    if (resource === 'submissions' && user.role === 'student') {
      if (typeof data.homeworkId !== 'string' || !data.homeworkId.trim()) {
        return res.status(400).json({ error: 'Missing required field: homeworkId' });
      }
      const homework = await prisma.homework.findUnique({
        where: { id: data.homeworkId },
        select: { id: true, classId: true },
      });
      if (!homework) {
        return res.status(404).json({ error: 'Homework not found.' });
      }
      const dbUser = await prisma.user.findUnique({
        where: { id: user.id },
        select: { name: true, classId: true },
      });
      if (!dbUser?.classId || homework.classId !== dbUser.classId) {
        return res.status(403).json({ error: 'Security Violation: Cannot submit homework for another class.' });
      }
      data.studentId = user.id;
      data.studentName = dbUser.name || user.schoolId;
      data.status = 'pending';
    }

    if (
      user.role !== 'superadmin' &&
      user.tenantId &&
      req.body &&
      typeof req.body === 'object' &&
      typeof (req.body as Record<string, unknown>).tenantId === 'string' &&
      (req.body as Record<string, unknown>).tenantId !== user.tenantId
    ) {
      return res.status(403).json({ error: 'Security Violation: Cross-tenant write denied.' });
    }

    if (user.role === 'accountant' && resource === 'attendance') {
      if (data.classId !== TEACHER_ATTENDANCE_CLASS_ID) {
        return res.status(403).json({
          error: 'Security Violation: Accountants can only record teaching staff attendance.',
        });
      }
      data.markedBy = user.id;
    }

    if (user.role === 'vice_principal' && resource === 'attendance') {
      data.markedBy = user.id;
    }

    if (user.role === 'teacher') {
      if (['attendance', 'homework', 'diaries', 'examResults'].includes(resource)) {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        if (typeof data.classId !== 'string' || !assignedClassIds.includes(data.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
        }
      } else if (resource === 'submissions') {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        const hw = await prisma.homework.findUnique({
          where: { id: String(data.homeworkId || '') },
          select: { classId: true },
        });
        if (!hw || !assignedClassIds.includes(hw.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this homework class.' });
        }
      }
    }

    if (resource === 'homework' && user.role === 'teacher') {
      data.createdBy = user.id;
    }

    if (resource === 'diaries' && user.role === 'teacher') {
      data.teacherId = user.id;
    }

    if (resource === 'attendance' && user.role === 'teacher') {
      data.markedBy = user.id;
    }

    serializeJsonFields(data);
    const created = (await model.create({ data })) as Record<string, unknown>;

    if (resource === 'diaries') {
      void syncToGAS(
        {
          id: created.id,
          title: created.title,
          subject: created.subject,
          classId: created.classId,
          date: created.date,
        },
        'diary'
      );
    }

    broadcastSync(resource, 'create', created);
    return res.status(201).json(sanitizeRecord(modelName, created));
  } catch (err) {
    console.error(`[POST Error] ${resource}:`, (err as Error).message);
    return res.status(500).json({ error: 'Data persistence error.' });
  }
});

// Generic PATCH
app.patch('/:resource/:id', async (req, res) => {
  const resource = req.params.resource;
  const modelName = modelMap[resource];
  const rbac = RBAC_POLICY[resource];
  if (!modelName || !rbac) return res.status(404).json({ error: 'Resource not found' });

  const user = (req as AuthenticatedRequest).user;
  if (!user || !rbac.update.includes(user.role)) {
    return res.status(403).json({ error: 'Security Violation: Insufficient permissions.' });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = prisma[modelName] as any;

  try {
    const existing = (await model.findUnique({ where: { id: req.params.id } })) as Record<string, unknown> | null;
    if (!existing) return res.status(404).json({ error: 'Not found' });
    if (!matchesTenantScope(existing, user)) {
      return res.status(403).json({ error: 'Security Violation: Cross-tenant modification denied.' });
    }

    let allowedFields = ALLOWED_UPDATE_FIELDS[resource] || [];

    if (user.role === 'accountant' && resource === 'attendance') {
      if (existing.classId !== TEACHER_ATTENDANCE_CLASS_ID) {
        return res.status(403).json({
          error: 'Security Violation: Accountants can only update teaching staff attendance.',
        });
      }
    }

    // Ownership & field-level restrictions
    if (resource === 'users' && !['superadmin', 'admin', 'principal'].includes(user.role)) {
      if (existing.id !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Cannot modify another user.' });
      }
      allowedFields = USER_SELF_UPDATE_FIELDS;
    }

    if (resource === 'submissions' && user.role === 'student') {
      if (existing.studentId !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Cannot modify another student submission.' });
      }
      if (existing.status !== 'pending') {
        return res.status(403).json({ error: 'Cannot modify a submission after it has been graded.' });
      }
      allowedFields = STUDENT_SUBMISSION_UPDATE_FIELDS;
    }

    if (resource === 'homework' && user.role === 'teacher' && existing.createdBy !== user.id) {
      return res.status(403).json({ error: 'Security Violation: Cannot modify another teacher homework.' });
    }

    if (resource === 'diaries' && user.role === 'teacher' && existing.teacherId !== user.id) {
      return res.status(403).json({ error: 'Security Violation: Cannot modify another teacher diary.' });
    }

    const data = pickAllowedFields(req.body, allowedFields);
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'No valid updatable fields provided.' });
    }

    if (
      user.role === 'accountant' &&
      resource === 'attendance' &&
      data.classId !== undefined &&
      data.classId !== TEACHER_ATTENDANCE_CLASS_ID
    ) {
      return res.status(403).json({
        error: 'Security Violation: Cannot reassign teaching staff attendance to another class.',
      });
    }

    if (user.role === 'teacher') {
      if (['attendance', 'homework', 'diaries', 'examResults'].includes(resource)) {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        if (typeof existing.classId !== 'string' || !assignedClassIds.includes(existing.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
        }
        if (data.classId !== undefined && (typeof data.classId !== 'string' || !assignedClassIds.includes(data.classId))) {
          return res.status(403).json({ error: 'Security Violation: Cannot reassign record to an unassigned class.' });
        }
      } else if (resource === 'submissions') {
        const assignedClassIds = await getTeacherAssignedClassIds(user.id);
        const hw = await prisma.homework.findUnique({
          where: { id: String(existing.homeworkId || '') },
          select: { classId: true },
        });
        if (!hw || !assignedClassIds.includes(hw.classId)) {
          return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this homework class.' });
        }
      }
    }

    if (modelName === 'user') {
      if (data.role !== undefined && (typeof data.role !== 'string' || !VALID_ROLES.includes(data.role as Role))) {
        return res.status(400).json({ error: 'Invalid user role.' });
      }
      if (
        user.role === 'principal' &&
        (['admin', 'superadmin'].includes(String(existing.role || '')) ||
          ['admin', 'superadmin'].includes(String(data.role || '')))
      ) {
        return res.status(403).json({ error: 'Security Violation: Principals cannot modify or assign admin or superadmin roles.' });
      }
      if (user.role === 'admin' && (existing.role === 'superadmin' || data.role === 'superadmin')) {
        return res.status(403).json({ error: 'Security Violation: Only superadmin can modify or assign superadmin accounts.' });
      }
      if (data.password !== undefined) {
        if (typeof data.password !== 'string' || data.password.length < 6) {
          return res.status(400).json({ error: 'Password must be at least 6 characters.' });
        }
        if (existing.id === user.id) {
          const currentPassword = (req.body as Record<string, unknown> | undefined)?.currentPassword;
          if (typeof currentPassword !== 'string' || !currentPassword) {
            return res.status(400).json({ error: 'Current password is required to update your password.' });
          }
          const validCurrent = await bcrypt.compare(currentPassword, String(existing.password || ''));
          if (!validCurrent) {
            return res.status(403).json({ error: 'Current password is incorrect.' });
          }
        }
        // Always hash provided password (no pre-hashed $2a$/$2b$ skip)
        data.password = await bcrypt.hash(data.password, 10);
      }
    }

    serializeJsonFields(data);
    const updated = (await model.update({ where: { id: req.params.id }, data })) as Record<string, unknown>;

    if (
      resource === 'users' &&
      ((data.status !== undefined && String(data.status).toLowerCase() !== 'active') ||
        (data.role !== undefined && data.role !== existing.role))
    ) {
      disconnectUserSockets(req.params.id);
    }

    broadcastSync(resource, 'update', {
      id: req.params.id,
      ...(resource === 'attendance' ? { classId: updated.classId ?? existing.classId } : {}),
    });
    return res.json(sanitizeRecord(modelName, updated));
  } catch (err) {
    console.error(`[PATCH Error] ${resource}:`, (err as Error).message);
    return res.status(500).json({ error: 'Unable to update record.' });
  }
});

// Generic DELETE
app.delete('/:resource/:id', async (req, res) => {
  const resource = req.params.resource;
  const modelName = modelMap[resource];
  const rbac = RBAC_POLICY[resource];
  if (!modelName || !rbac) return res.status(404).json({ error: 'Resource not found' });

  const user = (req as AuthenticatedRequest).user;
  if (!user || !rbac.delete.includes(user.role)) {
    return res.status(403).json({ error: 'Security Violation: Insufficient permissions.' });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = prisma[modelName] as any;
  try {
    const existing = (await model.findUnique({ where: { id: req.params.id } })) as Record<string, unknown> | null;
    if (!existing) return res.status(404).json({ error: 'Not found' });
    if (!matchesTenantScope(existing, user)) {
      return res.status(403).json({ error: 'Security Violation: Cross-tenant delete denied.' });
    }

    if (resource === 'users') {
      if (user.role === 'principal' && ['admin', 'superadmin'].includes(String(existing.role || ''))) {
        return res.status(403).json({ error: 'Security Violation: Principals cannot delete admin or superadmin accounts.' });
      }
      if (user.role === 'admin' && existing.role === 'superadmin') {
        return res.status(403).json({ error: 'Security Violation: Only superadmin can delete superadmin accounts.' });
      }
    }

    if (resource === 'submissions' && user.role === 'student') {
      if (existing.studentId !== user.id || existing.status !== 'pending') {
        return res.status(403).json({ error: 'Security Violation: Cannot delete this submission.' });
      }
    }

    if (resource === 'homework' && user.role === 'teacher') {
      const assignedClassIds = await getTeacherAssignedClassIds(user.id);
      if (typeof existing.classId !== 'string' || !assignedClassIds.includes(existing.classId)) {
        return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
      }
      if (existing.createdBy !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Cannot delete another teacher homework.' });
      }
    }

    if (resource === 'diaries' && user.role === 'teacher') {
      const assignedClassIds = await getTeacherAssignedClassIds(user.id);
      if (typeof existing.classId !== 'string' || !assignedClassIds.includes(existing.classId)) {
        return res.status(403).json({ error: 'Security Violation: Teacher is not assigned to this class.' });
      }
      if (existing.teacherId !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Cannot delete another teacher diary.' });
      }
    }

    await model.delete({ where: { id: req.params.id } });
    if (resource === 'users') {
      disconnectUserSockets(req.params.id);
    }
    broadcastSync(resource, 'delete', { id: req.params.id });
    return res.json({});
  } catch (err) {
    console.error(`[DELETE Error] ${resource}:`, (err as Error).message);
    return res.status(500).json({ error: 'Unable to delete record.' });
  }
});

// ─── GLOBAL ERROR HANDLER ───
app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err.message === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
  }
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({ error: 'Request payload too large.' });
  }
  if (err instanceof SyntaxError && err.status === 400) {
    return res.status(400).json({ error: 'Malformed JSON payload.' });
  }
  console.error('[Fatal Error]:', err.message);
  return res.status(500).json({ error: 'Internal system fault. Administrative logs recorded.' });
});

const shutdownGracefully = async (signalName: string) => {
  console.log(`[System] Received ${signalName}, closing server and disconnecting Prisma...`);
  clearInterval(cacheSweepTimer);
  io.close();
  httpServer.close(async () => {
    try {
      await prisma.$disconnect();
    } catch (err) {
      console.error('[Prisma] Error during disconnect:', (err as Error).message);
    }
    process.exit(0);
  });
};

if (require.main === module && !process.env.BLS_TEST_MODE) {
  process.on('SIGTERM', () => void shutdownGracefully('SIGTERM'));
  process.on('SIGINT', () => void shutdownGracefully('SIGINT'));

  httpServer.listen(PORT, () => {
    console.log(`Express server + High-Integrity Sync running on http://localhost:${PORT}`);
  });
}

export { app, httpServer, io, prisma, shutdownGracefully };
