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

const VALID_ROLES = ['admin', 'principal', 'accountant', 'teacher', 'student', 'parent'] as const;
type Role = (typeof VALID_ROLES)[number];

interface AuthTokenPayload extends JwtPayload {
  id: string;
  role: Role;
  schoolId: string;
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
    create: ['admin', 'principal'],
    update: VALID_ROLES, // non-admin/principal scoped to self + USER_SELF_UPDATE_FIELDS
    delete: ['admin', 'principal'],
  },
  classes: {
    read: VALID_ROLES,
    create: ['admin', 'principal'],
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  homework: {
    read: VALID_ROLES,
    create: ['admin', 'principal', 'teacher'],
    update: ['admin', 'principal', 'teacher'],
    delete: ['admin', 'principal', 'teacher'],
  },
  submissions: {
    read: VALID_ROLES, // student/parent scoped
    create: ['admin', 'principal', 'teacher', 'student'],
    update: ['admin', 'principal', 'teacher', 'student'],
    delete: ['admin', 'principal', 'student'],
  },
  teacherClasses: {
    read: VALID_ROLES,
    create: ['admin', 'principal'],
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  feeRecords: {
    read: VALID_ROLES, // student/parent scoped
    create: ['admin', 'principal', 'accountant'],
    update: ['admin', 'principal', 'accountant'],
    delete: ['admin', 'principal', 'accountant'],
  },
  expenses: {
    read: ['admin', 'principal', 'accountant'],
    create: ['admin', 'principal', 'accountant'],
    update: ['admin', 'principal', 'accountant'],
    delete: ['admin', 'principal', 'accountant'],
  },
  announcements: {
    read: VALID_ROLES,
    create: ['admin', 'principal'],
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  attendance: {
    read: VALID_ROLES,
    create: ['admin', 'principal', 'teacher'],
    update: ['admin', 'principal', 'teacher'],
    delete: ['admin', 'principal'],
  },
  examResults: {
    read: VALID_ROLES, // student/parent scoped
    create: ['admin', 'principal', 'teacher'],
    update: ['admin', 'principal', 'teacher'],
    delete: ['admin', 'principal'],
  },
  admissions: {
    read: ['admin', 'principal'],
    create: ['admin', 'principal'], // public anonymous POST handled by dedicated /admissions route
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  contactInquiries: {
    read: ['admin', 'principal'],
    create: ['admin', 'principal'], // public anonymous POST handled by dedicated /contactInquiries route
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  news: {
    read: VALID_ROLES,
    create: ['admin', 'principal'],
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  inventory: {
    read: ['admin', 'principal', 'accountant', 'teacher'],
    create: ['admin', 'principal'],
    update: ['admin', 'principal'],
    delete: ['admin', 'principal'],
  },
  diaries: {
    read: VALID_ROLES,
    create: ['admin', 'principal', 'teacher'],
    update: ['admin', 'principal', 'teacher'],
    delete: ['admin', 'principal', 'teacher'],
  },
};

const app = express();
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

const prisma = new PrismaClient();
const PORT = process.env.PORT || 3001;
const GAS_URL = process.env.VITE_GAS_URL || '';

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
checkDatabase();

// ─── SOCKET.IO AUTHENTICATION & SYNC ───
io.use((socket, next) => {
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
    if (!decoded || typeof decoded !== 'object' || !decoded.id || !decoded.role) {
      return next(new Error('Unauthorized: Invalid token payload.'));
    }
    socket.data.user = decoded;
    return next();
  } catch {
    return next(new Error('Unauthorized: Invalid or expired token.'));
  }
});

io.on('connection', (socket) => {
  console.log('[Socket] Authenticated peer connected:', socket.id);
  socket.on('disconnect', () => console.log('[Socket] Peer disconnected:', socket.id));
});

// ─── HIGH-SPEED IN-MEMORY CACHE ENGINE ───
const cacheStore = new Map<string, { data: unknown; expiresAt: number }>();
const CACHE_TTL_MS = 15000;

const getCached = (key: string) => {
  const cached = cacheStore.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  cacheStore.delete(key);
  return null;
};

const setCached = (key: string, data: unknown) => {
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
  io.emit('data-updated', payload);
};

// ─── UTILITIES & SANITIZATION ───
const generateSchoolId = (role: string): string => {
  const now = new Date();
  const year = now.getFullYear();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');

  const prefixes: Record<string, string> = {
    admin: 'ADM',
    accountant: 'ACC',
    principal: 'PRN',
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
    if (
      typeof val === 'string' &&
      (JSON_FIELDS_BY_MODEL.has(k) || val.startsWith('[') || val.startsWith('{'))
    ) {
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

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }

    // Strict bcrypt verification only (no plaintext fallback)
    if (!user.password.startsWith('$2a$') && !user.password.startsWith('$2b$')) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive.' });
    }

    const safeUser = sanitizeRecord('user', user as unknown as Record<string, unknown>);
    const token = jwt.sign(
      { id: user.id, role: user.role, schoolId: user.schoolId },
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

const authenticateToken = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const normalizedPath = req.path === '/' ? '/' : req.path.replace(/\/+$/, '');
  const isPublic = PUBLIC_ROUTES.some(
    (route) => route.method === req.method && route.path === normalizedPath
  );
  if (isPublic) return next();

  const authHeader = req.headers['authorization'];
  const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token provided. Access denied.' });

  jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }, (err, decoded) => {
    if (err || !decoded || typeof decoded !== 'object') {
      return res.status(403).json({ error: 'Token is invalid or expired.' });
    }
    const payload = decoded as AuthTokenPayload;
    if (!payload.id || !VALID_ROLES.includes(payload.role)) {
      return res.status(403).json({ error: 'Invalid token claims.' });
    }
    (req as AuthenticatedRequest).user = payload;
    return next();
  });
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

  // Validate query parameters against per-resource allowlist & reject operator injection
  const allowedQuery = ALLOWED_QUERY_FIELDS[resource] || [];
  const where: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(req.query)) {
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

  // Ownership scoping for student / parent on sensitive resources
  if (user.role === 'student') {
    if (resource === 'users') {
      where['id'] = user.id;
    } else if (['submissions', 'feeRecords', 'examResults'].includes(resource)) {
      where['studentId'] = user.id;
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
    }
  }

  const useCache = !SENSITIVE_RESOURCES.has(resource);
  const cacheKey = `/${resource}:${user.role}:${user.id}:${req.originalUrl}`;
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
    const items = (await model.findMany({ where })) as Record<string, unknown>[];
    const parsedItems = items.map((item) => sanitizeRecord(modelName, item));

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

    // Ownership checks for student & parent
    if (user.role === 'student') {
      if (resource === 'users' && item.id !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Access denied.' });
      }
      if (['submissions', 'feeRecords', 'examResults'].includes(resource) && item.studentId !== user.id) {
        return res.status(403).json({ error: 'Security Violation: Access denied.' });
      }
    } else if (user.role === 'parent') {
      if (resource === 'users' || ['submissions', 'feeRecords', 'examResults'].includes(resource)) {
        const linkedIds = await getParentLinkedStudentIds(user.id);
        const targetId = resource === 'users' ? item.id : item.studentId;
        const allowedIds = resource === 'users' ? [user.id, ...linkedIds] : linkedIds;
        if (typeof targetId !== 'string' || !allowedIds.includes(targetId)) {
          return res.status(403).json({ error: 'Security Violation: Access denied.' });
        }
      }
    }

    return res.json(sanitizeRecord(modelName, item));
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
      if (typeof data.password !== 'string' || data.password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
      }
      if (typeof data.schoolId !== 'string' || !data.schoolId.trim()) {
        data.schoolId = generateSchoolId(data.role);
      }
      data.password = await bcrypt.hash(data.password, 10);
    }

    if (resource === 'submissions' && user.role === 'student') {
      data.studentId = user.id;
      const dbUser = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true } });
      data.studentName = dbUser?.name || user.schoolId;
      data.status = 'pending';
    }

    if (resource === 'homework' && user.role === 'teacher') {
      data.createdBy = user.id;
    }

    if (resource === 'diaries' && user.role === 'teacher') {
      data.teacherId = user.id;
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

    let allowedFields = ALLOWED_UPDATE_FIELDS[resource] || [];

    // Ownership & field-level restrictions
    if (resource === 'users' && !['admin', 'principal'].includes(user.role)) {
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

    if (modelName === 'user') {
      if (data.role !== undefined && (typeof data.role !== 'string' || !VALID_ROLES.includes(data.role as Role))) {
        return res.status(400).json({ error: 'Invalid user role.' });
      }
      if (data.password !== undefined) {
        if (typeof data.password !== 'string' || data.password.length < 6) {
          return res.status(400).json({ error: 'Password must be at least 6 characters.' });
        }
        // Always hash provided password (no pre-hashed $2a$/$2b$ skip)
        data.password = await bcrypt.hash(data.password, 10);
      }
    }

    serializeJsonFields(data);
    const updated = (await model.update({ where: { id: req.params.id }, data })) as Record<string, unknown>;

    broadcastSync(resource, 'update', { id: req.params.id });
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

    if (resource === 'submissions' && user.role === 'student') {
      if (existing.studentId !== user.id || existing.status !== 'pending') {
        return res.status(403).json({ error: 'Security Violation: Cannot delete this submission.' });
      }
    }

    if (resource === 'homework' && user.role === 'teacher' && existing.createdBy !== user.id) {
      return res.status(403).json({ error: 'Security Violation: Cannot delete another teacher homework.' });
    }

    if (resource === 'diaries' && user.role === 'teacher' && existing.teacherId !== user.id) {
      return res.status(403).json({ error: 'Security Violation: Cannot delete another teacher diary.' });
    }

    await model.delete({ where: { id: req.params.id } });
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

httpServer.listen(PORT, () => {
  console.log(`Express server + High-Integrity Sync running on http://localhost:${PORT}`);
});
