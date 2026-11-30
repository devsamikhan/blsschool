import {
  User,
  Class,
  Homework,
  Submission,
  TeacherClass,
  FeeRecord,
  Expense,
  Announcement,
  AttendanceRecord,
  ExamResult,
  AdmissionApplication,
  ContactInquiry,
  NewsItem,
  InventoryItem,
  DailyClosing,
  ActivityLogEntry,
  ParentNotification,
} from '../types';
import { dispatchCustomEvent, EVENTS } from './events';
import { dummyUsers } from '../data/users';

const API_BASE = import.meta.env.VITE_API_URL || 'http://127.0.0.1:3001';

// Local-First Device Storage Database Wrapper
const getLocalStorageData = <T>(key: string, defaultValue: T): T => {
  try {
    const item = localStorage.getItem(`bls_device_${key}`);
    return item ? (JSON.parse(item) as T) : defaultValue;
  } catch (e) {
    return defaultValue;
  }
};

const setLocalStorageData = <T>(key: string, value: T): T => {
  try {
    localStorage.setItem(`bls_device_${key}`, JSON.stringify(value));
  } catch (e) {
    console.error('[Device Storage Error]', e);
  }
  return value;
};

import { reactiveStore, DeltaMutation } from './reactiveStore';
import { getSupabaseClient } from './supabase/client';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  assertTenantIsolation,
  fetchAllSaasTenants,
  getActiveTenantId,
  getDefaultTenantRecord,
  normalizeTenantId,
  setActiveTenantId,
} from './saas/tenantManager';
import type { SaaSTenant } from '../types';

// Generic Local-First API Fetcher with In-Memory Reactive Cache & Remote Mirroring
export async function fetchAPI<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const method = options?.method || 'GET';
  const cleanEndpoint = endpoint.split('?')[0].replace(/^\/api\//, '').replace(/^\//, '');
  const resource = cleanEndpoint.split('/')[0];
  const resourceId = cleanEndpoint.split('/')[1];
  const activeTenantId = getActiveTenantId();

  // Optional Legacy Local Express Mirroring (disabled by default since Supabase is primary cloud DB)
  if (import.meta.env.VITE_ENABLE_LOCAL_API === 'true') {
    try {
      const token = localStorage.getItem('auth_token');
      const headers: HeadersInit = {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      };

      fetch(`${API_BASE}${endpoint.startsWith('/api') ? endpoint : `/api/${cleanEndpoint}`}`, {
        ...options,
        headers: { ...headers, ...(options?.headers || {}) },
      }).catch(() => {/* ignore background offline error */});
    } catch (e) { /* ignore */ }
  }

  if (method === 'GET') {
    const collection = reactiveStore
      .getCollection<any>(resource, activeTenantId)
      .filter((item) => assertTenantIsolation(item?.tenantId, activeTenantId));
    if (resourceId) {
      const item = collection.find(i => i.id === resourceId);
      return item as T;
    }
    return collection as unknown as T;
  }

  if (method === 'POST') {
    const newItem = JSON.parse(options?.body as string || '{}');
    const saved = reactiveStore.mutate(resource, 'INSERT', newItem);
    return saved as T;
  }

  if (method === 'PATCH' || method === 'PUT') {
    const updateData = JSON.parse(options?.body as string || '{}');
    const targetPayload = { ...updateData, id: resourceId || updateData.id };
    const updated = reactiveStore.mutate(resource, 'UPDATE', targetPayload);
    return updated as T;
  }

  if (method === 'DELETE') {
    reactiveStore.mutate(resource, 'DELETE', { id: resourceId });
    return {} as T;
  }

  return reactiveStore
    .getCollection<any>(resource, activeTenantId)
    .filter((item) => assertTenantIsolation(item?.tenantId, activeTenantId)) as unknown as T;
}

// Function to apply incoming remote delta to device storage & memory cache
export const applyRemoteDeltaToStorage = (resource: string, mutationType: string, item: any) => {
  const delta: DeltaMutation = {
    id: `remote-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    resource,
    mutationType: mutationType as 'INSERT' | 'UPDATE' | 'DELETE',
    item,
    lamportClock: Date.now(),
    deviceId: 'remote-peer',
    timestamp: new Date().toISOString(),
  };
  reactiveStore.applyIncomingDelta(delta, false);
};

// Initial Default Collections for Clean Production Initialization
function getDefaultInitialCollection(resource: string): any[] {
  if (resource === 'users') return dummyUsers;
  return [];
}

// Event Sync Dispatcher
function triggerAutoSyncEvent(resource: string) {
  const eventMap: Record<string, string> = {
    'users': EVENTS.USER_CHANGE,
    'classes': EVENTS.CLASS_CHANGE,
    'homework': EVENTS.HOMEWORK_CHANGE,
    'submissions': EVENTS.SUBMISSION_CHANGE,
    'feeRecords': EVENTS.FEE_CHANGE,
    'expenses': EVENTS.EXPENSE_CHANGE,
    'announcements': EVENTS.ANNOUNCEMENT_CHANGE,
    'attendance': EVENTS.ATTENDANCE_CHANGE,
    'admissions': EVENTS.ADMISSION_CHANGE,
    'contactInquiries': EVENTS.INQUIRY_CHANGE,
    'news': EVENTS.NEWS_CHANGE,
    'inventory': EVENTS.INVENTORY_CHANGE || 'inventory-storage-change',
    'teacherClasses': EVENTS.CLASS_CHANGE
  };
  const eventToFire = eventMap[resource];
  if (eventToFire) {
    console.log(`[Device Storage Auto-Sync] Dispatching ${eventToFire} for resource ${resource}`);
    dispatchCustomEvent(eventToFire);
  }
}

// Security Helper: Strip password while preserving admin-shareable 4-digit PIN
export const sanitizeUser = (user: User): User => {
  const sanitized = { ...user };
  delete (sanitized as Partial<User> & { password?: string }).password;
  return sanitized;
};

// Users API
export const getAllUsers = async () => {
  const users = await fetchAPI<User[]>('/users');
  return users.map(sanitizeUser);
};

export const getUserById = async (id: string) => {
  const user = await fetchAPI<User>(`/users/${id}`);
  return user ? sanitizeUser(user) : null;
};
export const getUser = getUserById;

export const getUsersByRole = async (role: string) => {
  const users = await fetchAPI<User[]>('/users');
  return users.filter(u => u.role === role).map(sanitizeUser);
};

export const createUser = async (user: Omit<User, 'id'>) => {
  if (user.role === 'superadmin') {
    throw new Error('SuperAdmin accounts cannot be created via campus user management.');
  }
  const targetTenantId = normalizeTenantId(user.tenantId || getActiveTenantId());
  if (user.role === 'admin') {
    const existingUsers = reactiveStore
      .getCollection<User>('users', targetTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));
    const hasTenantAdmin = existingUsers.some((u) => u.role === 'admin');
    if (hasTenantAdmin) {
      throw new Error(
        'Only one Root Admin (admin@blsschool.edu.pk / ADM001) is allowed per campus. Additional Admin accounts cannot be created.'
      );
    }
  }
  const saved = await fetchAPI<User>('/users', {
    method: 'POST',
    body: JSON.stringify({ ...user, tenantId: targetTenantId }),
  });
  return sanitizeUser(saved);
};

export const updateUser = async (id: string, data: Partial<User>) => {
  if (data.role === 'superadmin' && id !== 'user-superadmin') {
    throw new Error('SuperAdmin role cannot be assigned to campus accounts.');
  }
  if (data.role === 'admin') {
    const activeTenantId = getActiveTenantId();
    const existingUsers = reactiveStore
      .getCollection<User>('users', activeTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
    const currentUser = existingUsers.find((u) => u.id === id);
    const otherAdmin = existingUsers.find((u) => u.role === 'admin' && u.id !== id);
    if (id !== 'user-root-admin' && currentUser?.role !== 'admin' && otherAdmin) {
      throw new Error('Only one Root Admin (ADM001) is allowed per campus.');
    }
  }
  const updated = await fetchAPI<User>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
  return sanitizeUser(updated);
};

export const deleteUser = (id: string) => fetchAPI<void>(`/users/${id}`, { method: 'DELETE' });

/**
 * Resolves a Student record or Student token into the linked Parent Portal session.
 * Keeps student data attached via `studentIds` & `regNo` while always logging into `'parent'`.
 */
export const resolveStudentToParentSession = (
  student: Partial<User> | undefined,
  allUsers: User[],
  fallbackSchoolId = '',
  fallbackName = 'Parent'
): User => {
  if (student?.status === 'inactive') {
    throw new Error('Student account has been deactivated by Administrator.');
  }
  const resolvedTenantId = normalizeTenantId(student?.tenantId || getActiveTenantId());
  const linkedParents = student?.id
    ? allUsers.filter(
        (u) =>
          u.role === 'parent' &&
          assertTenantIsolation(u.tenantId, resolvedTenantId) &&
          Array.isArray(u.studentIds) &&
          u.studentIds.includes(student.id!)
      )
    : [];
  const activeLinkedParent = linkedParents.find((p) => p.status !== 'inactive');
  if (linkedParents.length > 0 && !activeLinkedParent) {
    throw new Error('Parent account has been deactivated by Administrator.');
  }
  if (activeLinkedParent && student?.id) {
    return sanitizeUser({
      ...activeLinkedParent,
      studentIds: Array.from(new Set([...(activeLinkedParent.studentIds || []), student.id])),
      regNo: student.regNo || activeLinkedParent.regNo,
      tenantId: student.tenantId || activeLinkedParent.tenantId || resolvedTenantId,
    });
  }
  const safeIdBase = (student?.id || fallbackSchoolId || 'student')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-');
  return sanitizeUser({
    id: student?.id ? `parent-${student.id}` : `parent-${safeIdBase}`,
    schoolId: student?.regNo || student?.schoolId || fallbackSchoolId,
    regNo: student?.regNo || fallbackSchoolId,
    name: student?.fatherName
      ? `${student.fatherName} (Parent)`
      : `Parent of ${student?.name || fallbackName}`,
    email: student?.email || `${safeIdBase}@blsschool.edu.pk`,
    role: 'parent',
    phone: student?.phone || '',
    whatsappPhone: student?.whatsappPhone || student?.phone || '',
    address: student?.address || '',
    classId: student?.classId || '',
    studentIds: student?.id ? [student.id] : [],
    subjects: [],
    profilePic: student?.profilePic || '',
    status: 'active',
    tenantId: resolvedTenantId,
    createdAt: student?.createdAt || new Date().toISOString(),
  } as User);
};

async function findSuperAdminRecord(): Promise<User | null> {
  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('users')
        .select('*')
        .eq('id', 'user-superadmin')
        .maybeSingle();
      if (!error && data) {
        const payload = data.data && typeof data.data === 'object' ? data.data : {};
        return {
          ...payload,
          id: data.id,
          schoolId: data.school_id || payload.schoolId || 'SUP001',
          name: data.name || payload.name || 'Platform Super Admin',
          email: data.email || payload.email || 'superadmin@blsschool.edu.pk',
          role: 'superadmin',
          password: data.password || payload.password || 'superadmin123',
          pin: data.pin || payload.pin || '0001',
          status: data.status || payload.status || 'active',
          tenantId: SUPERADMIN_TENANT_ID,
          classId: '',
          subjects: [],
          phone: data.phone || payload.phone || '+92 300 0000001',
          address: payload.address || 'SaaS Platform Control Plane',
          profilePic: payload.profilePic || '',
          createdAt: data.created_at || payload.createdAt || '2026-01-01T00:00:00.000Z',
        } as User;
      }
    } catch {
      /* fallback to local */
    }
  }

  const localSuper = reactiveStore
    .getCollection<User>('users', SUPERADMIN_TENANT_ID)
    .find((u) => u.id === 'user-superadmin' || u.schoolId === 'SUP001');
  if (localSuper) return localSuper;

  return dummyUsers.find((u) => u.id === 'user-superadmin' || u.schoolId === 'SUP001') || null;
}

export const loginUser = async (
  schoolId: string,
  password: string,
  optionalTenantCode?: string
): Promise<User> => {
  const cleanId = schoolId.trim();
  const cleanPass = password.trim();
  const cleanUpperId = cleanId.toUpperCase();

  // 0A. PLATFORM SUPERADMIN AUTHENTICATION (SUP001 / superadmin@blsschool.edu.pk)
  if (
    cleanUpperId === 'SUP001' ||
    cleanUpperId === 'SUPERADMIN@BLSSCHOOL.EDU.PK' ||
    cleanUpperId === 'USER-SUPERADMIN'
  ) {
    const superAdmin = await findSuperAdminRecord();
    if (!superAdmin) {
      throw new Error('Platform SuperAdmin account is not configured.');
    }
    if (superAdmin.status === 'inactive') {
      throw new Error('Account has been deactivated by Administrator.');
    }
    const expectedPass = superAdmin.password || 'superadmin123';
    const expectedPin = superAdmin.pin ? String(superAdmin.pin).trim() : '';
    if (cleanPass === expectedPass || (expectedPin !== '' && cleanPass === expectedPin)) {
      return sanitizeUser({ ...superAdmin, tenantId: SUPERADMIN_TENANT_ID });
    }
    throw new Error('Invalid SuperAdmin credentials. Please verify password or PIN.');
  }

  // 0B. TOKEN BUNDLE RECOGNITION & INSTANT AUTHENTICATION
  if (cleanId.includes('payload_b64') || cleanId.length > 50) {
    try {
      let parsed: any;
      try {
        parsed = JSON.parse(cleanId);
        if (parsed.payload_b64) parsed = JSON.parse(atob(parsed.payload_b64));
      } catch {
        parsed = JSON.parse(atob(cleanId));
      }

      if (parsed && (parsed.school_id || parsed.user_id || parsed.schoolId || parsed.userId)) {
        const targetId = (parsed.school_id || parsed.schoolId || parsed.user_id || parsed.userId || '').toUpperCase();
        const role = (parsed.role || 'student').toLowerCase();
        const name = parsed.name || 'Authenticated Member';

        const tenants = await fetchAllSaasTenants().catch(() => []);
        let tokenTenantId = normalizeTenantId(parsed.tenant_id || parsed.tenantId || optionalTenantCode || getActiveTenantId());
        if (optionalTenantCode?.trim()) {
          const matchedTenant = tenants.find(
            (t) =>
              t.schoolCode.toUpperCase() === optionalTenantCode.trim().toUpperCase() ||
              t.id.toLowerCase() === optionalTenantCode.trim().toLowerCase()
          );
          if (matchedTenant) tokenTenantId = matchedTenant.id;
        }
        const tokenTenant = tenants.find((t) => t.id === tokenTenantId);
        if (tokenTenant?.status === 'suspended') {
          throw new Error(`Campus "${tokenTenant.schoolName}" is currently suspended. Please contact billing support.`);
        }
        if (tokenTenant?.status === 'archived') {
          throw new Error(`Campus "${tokenTenant.schoolName}" has been archived.`);
        }

        await reactiveStore.syncResource('users', tokenTenantId).catch(() => {});
        const rawUsers = reactiveStore
          .getCollection<any>('users', tokenTenantId)
          .filter((u) => assertTenantIsolation(u.tenantId, tokenTenantId));
        let found = rawUsers.find(
          u => u.schoolId?.toUpperCase() === targetId || u.regNo?.toUpperCase() === targetId || u.id?.toUpperCase() === targetId
        );
        if (!found) {
          found = reactiveStore.mutate('users', 'INSERT', {
            id: `user-${targetId.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
            schoolId: targetId,
            name: name,
            role: role as any,
            email: `${targetId.toLowerCase()}@blsschool.edu.pk`,
            status: 'active',
            tenantId: tokenTenantId,
            createdAt: new Date().toISOString(),
          });
        }
        if (found.status === 'inactive') {
          throw new Error('Account has been deactivated by Administrator.');
        }
        setActiveTenantId(tokenTenantId);
        if ((found.role || role) === 'student') {
          return resolveStudentToParentSession({ ...found, tenantId: tokenTenantId }, rawUsers, targetId, name);
        }
        return sanitizeUser({ ...found, tenantId: tokenTenantId });
      }
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes('deactivated') ||
          err.message.includes('disabled') ||
          err.message.includes('suspended') ||
          err.message.includes('archived'))
      ) {
        throw err;
      }
      // Continue to standard password check
    }
  }

  // 1. RESOLVE TARGET CAMPUS (optionalTenantCode -> global Supabase email lookup -> activeTenantId)
  const tenants = await fetchAllSaasTenants().catch(() => []);
  let resolvedTenant: SaaSTenant | undefined;

  if (optionalTenantCode && optionalTenantCode.trim()) {
    const cleanCode = optionalTenantCode.trim();
    resolvedTenant = tenants.find(
      (t) =>
        t.schoolCode.trim().toUpperCase() === cleanCode.toUpperCase() ||
        t.id.toLowerCase() === cleanCode.toLowerCase() ||
        t.id === normalizeTenantId(cleanCode)
    );
    if (!resolvedTenant) {
      throw new Error(`School Code "${cleanCode}" not found. Please check your campus code.`);
    }
  } else if (cleanId.includes('@')) {
    const client = getSupabaseClient();
    if (client) {
      try {
        const { data } = await client
          .from('users')
          .select('id, tenant_id, role')
          .ilike('email', cleanId);
        const nonSuper = (data || []).filter((r: any) => r.role !== 'superadmin');
        const uniqueTenants = Array.from(
          new Set(nonSuper.map((r: any) => normalizeTenantId(r.tenant_id)))
        );
        if (uniqueTenants.length > 1) {
          throw new Error('Multiple campuses match this email. Please provide your School Code.');
        }
        if (uniqueTenants.length === 1) {
          resolvedTenant =
            tenants.find((t) => t.id === uniqueTenants[0]) ||
            getDefaultTenantRecord(uniqueTenants[0]);
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('Multiple campuses')) {
          throw err;
        }
      }
    }

    // Offline multi-tenant email check across cached tenants
    if (!resolvedTenant && tenants.length > 1) {
      const matchingTenants: SaaSTenant[] = [];
      for (const t of tenants) {
        const usersInTenant = reactiveStore.getCollection<User>('users', t.id);
        if (usersInTenant.some((u) => u.email?.trim().toLowerCase() === cleanId.toLowerCase())) {
          matchingTenants.push(t);
        }
      }
      if (matchingTenants.length === 1) {
        resolvedTenant = matchingTenants[0];
      } else if (matchingTenants.length > 1) {
        throw new Error('Multiple campuses match this email. Please provide your School Code.');
      }
    }
  }

  if (!resolvedTenant) {
    const activeId = getActiveTenantId();
    resolvedTenant =
      tenants.find((t) => t.id === activeId) || getDefaultTenantRecord(activeId);
  }

  // Enforce campus lifecycle lock
  if (resolvedTenant.status === 'suspended') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" is currently suspended. Please contact SaaS support.`
    );
  }
  if (resolvedTenant.status === 'archived') {
    throw new Error(
      `Campus "${resolvedTenant.schoolName}" has been archived and access is disabled.`
    );
  }

  const resolvedTenantId = normalizeTenantId(resolvedTenant.id);

  // Sync latest users from Supabase Cloud DB for resolved campus (no-op in offline/unit tests)
  await reactiveStore.syncResource('users', resolvedTenantId).catch(() => {});

  const rawUsers = reactiveStore
    .getCollection<any>('users', resolvedTenantId)
    .filter((u) => assertTenantIsolation(u.tenantId, resolvedTenantId));

  // 2. MASTER ROOT ADMIN GUARANTEE FOR DEFAULT ESAKHEL CAMPUS
  if (resolvedTenantId === DEFAULT_TENANT_ID) {
    const storedRootAdmin = rawUsers.find(
      (u) => u.id === 'user-root-admin' || u.schoolId === 'ADM001'
    );
    if (
      cleanUpperId === 'ADM001' ||
      cleanUpperId === 'ADMIN' ||
      cleanUpperId === 'ADMIN-001' ||
      cleanUpperId === 'ADMIN001' ||
      cleanUpperId === 'ADMIN@BLSSCHOOL.EDU' ||
      cleanUpperId === 'ADMIN@BLSSCHOOL.EDU.PK' ||
      cleanUpperId === 'BLS.ESAKHEL@GMAIL.COM' ||
      cleanUpperId === 'USER-ROOT-ADMIN'
    ) {
      const rootPassword = storedRootAdmin?.password || 'welcome123';
      const rootPin = storedRootAdmin?.pin ? String(storedRootAdmin.pin).trim() : '';
      if (cleanPass === rootPassword || (rootPin !== '' && cleanPass === rootPin)) {
        const masterAdmin: User = storedRootAdmin || {
          id: 'user-root-admin',
          name: 'Institutional Root Admin',
          role: 'admin',
          schoolId: 'ADM001',
          password: 'welcome123',
          email: 'admin@blsschool.edu.pk',
          phone: '+92 300 0000000',
          address: 'BLS Esakhel Campus Master Node',
          classId: '',
          studentIds: [],
          profilePic: '',
          status: 'active',
          subjects: [],
          tenantId: DEFAULT_TENANT_ID,
          createdAt: '2026-01-01T00:00:00.000Z',
        };

        if (!storedRootAdmin) {
          reactiveStore.mutate('users', 'INSERT', {
            ...masterAdmin,
            password: 'welcome123',
            tenantId: DEFAULT_TENANT_ID,
          } as any);
        }

        setActiveTenantId(DEFAULT_TENANT_ID);
        return sanitizeUser({ ...masterAdmin, tenantId: DEFAULT_TENANT_ID });
      }
    }
  }

  // 3a. Direct Parent Portal Login via Child Registration ID (e.g., BLS-25-0001) + App-Generated Parent Password
  const studentByRegNo = rawUsers.find(
    u => u.role === 'student' && u.regNo?.trim().toUpperCase() === cleanUpperId
  );
  if (studentByRegNo) {
    const linkedParents = rawUsers.filter(
      u => u.role === 'parent' && Array.isArray(u.studentIds) && u.studentIds.includes(studentByRegNo.id)
    );
    const matchesStudentParentPass =
      Boolean(studentByRegNo.parentAccessPassword) &&
      String(studentByRegNo.parentAccessPassword).trim() === cleanPass;
    const matchedLinkedParent = linkedParents.find(
      p =>
        String(p.password || '').trim() === cleanPass ||
        (p.pin !== undefined && p.pin !== null && String(p.pin).trim() !== '' && String(p.pin).trim() === cleanPass)
    );

    if (matchesStudentParentPass || matchedLinkedParent) {
      setActiveTenantId(resolvedTenantId);
      if (matchedLinkedParent) {
        if (studentByRegNo.status === 'inactive') {
          throw new Error('Student account has been deactivated by Administrator.');
        }
        if (matchedLinkedParent.status === 'inactive') {
          throw new Error('Parent account has been deactivated by Administrator.');
        }
        return sanitizeUser({
          ...matchedLinkedParent,
          studentIds: Array.from(new Set([...(matchedLinkedParent.studentIds || []), studentByRegNo.id])),
          regNo: studentByRegNo.regNo,
          tenantId: studentByRegNo.tenantId || matchedLinkedParent.tenantId || resolvedTenantId,
        });
      }
      return resolveStudentToParentSession(
        { ...studentByRegNo, tenantId: studentByRegNo.tenantId || resolvedTenantId },
        rawUsers
      );
    }
  }

  // 3b. Exact match by schoolId, regNo, email, name, or id using normalized cleanUpperId + stored password or 4-digit PIN
  const found = rawUsers.find(u =>
    (u.schoolId?.trim().toUpperCase() === cleanUpperId ||
     u.regNo?.trim().toUpperCase() === cleanUpperId ||
     u.name?.trim().toUpperCase() === cleanUpperId ||
     u.email?.trim().toUpperCase() === cleanUpperId ||
     u.id?.trim().toUpperCase() === cleanUpperId) &&
    ((u.password && u.password === cleanPass) ||
     (u.pin !== undefined && u.pin !== null && String(u.pin).trim() !== '' && String(u.pin).trim() === cleanPass))
  );

  if (!found) {
    const inactiveMatch = rawUsers.find(u =>
      (u.schoolId?.trim().toUpperCase() === cleanUpperId ||
       u.regNo?.trim().toUpperCase() === cleanUpperId ||
       u.email?.trim().toUpperCase() === cleanUpperId ||
       u.id?.trim().toUpperCase() === cleanUpperId) &&
      u.status === 'inactive'
    );
    if (inactiveMatch) {
      throw new Error('Account has been deactivated by Administrator.');
    }
  }

  if (found) {
    if (found.status === 'inactive') {
      throw new Error('Account has been deactivated by Administrator.');
    }
    if (found.role === 'student') {
      throw new Error('Student portal is disabled. Please login with your Parent account (Child RegNo & Parent PIN).');
    }
    setActiveTenantId(resolvedTenantId);
    return sanitizeUser({ ...found, tenantId: resolvedTenantId });
  }

  throw new Error('Invalid School ID, Email, or Password/PIN. Please check your credentials (Default: ADM001 / welcome123).');
};

// Classes API
export const getAllClasses = () => fetchAPI<Class[]>('/classes');
export const getClassById = (id: string) => fetchAPI<Class>(`/classes/${id}`);
export const getClass = getClassById;
export const createClass = (data: Omit<Class, 'id'>) => fetchAPI<Class>('/classes', { method: 'POST', body: JSON.stringify(data) });
export const updateClass = (id: string, data: Partial<Class>) => fetchAPI<Class>(`/classes/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteClass = (id: string) => fetchAPI<void>(`/classes/${id}`, { method: 'DELETE' });

// Homework API
export const getAllHomework = () => fetchAPI<Homework[]>('/homework');
export const getHomeworkByTeacher = async (teacherId: string) => {
  const list = await fetchAPI<Homework[]>('/homework');
  return list.filter(h => h.createdBy === teacherId || (h as any).teacherId === teacherId);
};
export const getHomeworkByClass = async (classId: string) => {
  const list = await fetchAPI<Homework[]>('/homework');
  return list.filter(h => h.classId === classId);
};
export const createHomework = (data: Omit<Homework, 'id'>) => fetchAPI<Homework>('/homework', { method: 'POST', body: JSON.stringify(data) });

// Submissions API
export const getAllSubmissions = () => fetchAPI<Submission[]>('/submissions');
export const getSubmissionsByStudent = async (studentId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.filter(s => s.studentId === studentId || (s as any).student_id === studentId);
};
export const getSubmissionsByHomework = async (homeworkId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.filter(s => s.homeworkId === homeworkId || (s as any).homework_id === homeworkId);
};
export const getSubmissionByHomeworkAndStudent = async (homeworkId: string, studentId: string) => {
  const list = await fetchAPI<Submission[]>('/submissions');
  return list.find(s => 
    (s.homeworkId === homeworkId || (s as any).homework_id === homeworkId) &&
    (s.studentId === studentId || (s as any).student_id === studentId)
  ) || null;
};
export const createSubmission = (data: Omit<Submission, 'id'>) => fetchAPI<Submission>('/submissions', { method: 'POST', body: JSON.stringify(data) });
export const updateSubmission = (id: string, data: Partial<Submission>) => fetchAPI<Submission>(`/submissions/${id}`, { method: 'PATCH', body: JSON.stringify(data) });

// Teacher-Class Relations API
export const getAllTeacherClasses = () => fetchAPI<TeacherClass[]>('/teacherClasses');

export const getTeacherClasses = async (teacherId: string) => {
  const list = await fetchAPI<TeacherClass[]>('/teacherClasses');
  
  // 1. Direct or unpacked object matching
  const matched = list.filter((tc: any) => {
    const rawTId = typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId;
    return rawTId === teacherId;
  });

  if (matched.length > 0) {
    return matched.map((tc: any) => ({
      id: tc.id,
      teacherId: typeof tc.teacherId === 'object' ? tc.teacherId?.teacherId : tc.teacherId,
      classId: typeof tc.classId === 'object' ? tc.classId?.classId : tc.classId,
      subject: tc.subject || 'All Subjects',
      createdAt: tc.createdAt || new Date().toISOString(),
    }));
  }

  // 2. Intelligent Fallback: Check if teacher user record has classId directly!
  try {
    const activeTenantId = getActiveTenantId();
    const rawUsers = reactiveStore
      .getCollection<User>('users', activeTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
    const user = rawUsers.find((u) => u.id === teacherId || u.schoolId === teacherId);
    if (user && user.classId) {
      return [
        {
          id: `tc-${teacherId}-${user.classId}`,
          teacherId: user.id || teacherId,
          classId: user.classId,
          subject: user.subjects && user.subjects.length > 0 ? user.subjects[0] : 'All Subjects',
          tenantId: activeTenantId,
          createdAt: user.createdAt || new Date().toISOString(),
        },
      ];
    }
  } catch (e) {
    /* ignore */
  }

  return [];
};

export const assignClassToTeacher = async (
  teacherIdOrObj: string | { teacherId: string; classId: string; subject?: string },
  classId?: string,
  subject?: string
) => {
  let tId = '';
  let cId = '';
  let sub = 'All Subjects';

  if (typeof teacherIdOrObj === 'string') {
    tId = teacherIdOrObj;
    cId = classId || '';
    sub = subject || 'All Subjects';
  } else if (teacherIdOrObj !== null) {
    tId = teacherIdOrObj.teacherId;
    cId = teacherIdOrObj.classId;
    sub = teacherIdOrObj.subject || 'All Subjects';
  }

  // Auto-sync classId directly to teacher user account!
  if (tId && cId) {
    try {
      const activeTenantId = getActiveTenantId();
      const users = reactiveStore
        .getCollection<User>('users', activeTenantId)
        .filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
      const targetUser = users.find((u) => u.id === tId || u.schoolId === tId);
      if (targetUser) {
        const existingSubjects = targetUser.subjects || [];
        const updatedSubjects = existingSubjects.includes(sub)
          ? existingSubjects
          : [...existingSubjects, sub].filter(Boolean);

        reactiveStore.mutate('users', 'UPDATE', {
          ...targetUser,
          classId: cId,
          subjects: updatedSubjects,
        });
      }
    } catch {}
  }

  return fetchAPI<TeacherClass>('/teacherClasses', {
    method: 'POST',
    body: JSON.stringify({ teacherId: tId, classId: cId, subject: sub }),
  });
};

export const assignTeacherToClass = assignClassToTeacher;
export const removeClassFromTeacher = async (id: string) => fetchAPI<void>(`/teacherClasses/${id}`, { method: 'DELETE' });
export const removeTeacherFromClass = removeClassFromTeacher;

export const getAllStudents = async () => {
  const users = await getAllUsers();
  return users.filter(u => u.role === 'student');
};
export const getAllTeachers = async () => {
  const users = await getAllUsers();
  return users.filter(u => u.role === 'teacher');
};

// Fee Records API
export const getAllFeeRecords = async () => {
  const list = await fetchAPI<FeeRecord[]>('/feeRecords');
  return list.filter(f => !f.isDeleted);
};
export const getAllFeeRecordsWithDeleted = () => fetchAPI<FeeRecord[]>('/feeRecords');
export const getFeeRecordsByStudent = async (studentId: string) => {
  const list = await getAllFeeRecords();
  return list.filter(f => f.studentId === studentId);
};
export const createFeeRecord = (data: Omit<FeeRecord, 'id'>) => fetchAPI<FeeRecord>('/feeRecords', { method: 'POST', body: JSON.stringify(data) });
export const updateFeeRecord = (id: string, data: Partial<FeeRecord>) => fetchAPI<FeeRecord>(`/feeRecords/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const addPaymentToFeeRecord = async (
  feeId: string,
  amount: number,
  receiptNo: string,
  method: 'cash' | 'bank' | 'online' | 'cheque' = 'cash',
  receivedBy: string = 'Accountant'
) => {
  const fee = await fetchAPI<FeeRecord>(`/feeRecords/${feeId}`);
  if (!fee) throw new Error('Fee record not found');
  const paid = (fee.paid || 0) + amount;
  const balance = Math.max(0, (fee.totalFee || 0) - paid);
  const status = balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  const payments = [
    ...(fee.payments || []),
    { id: `pay-${Date.now()}`, amount, date: new Date().toISOString(), method, receiptNo, receivedBy }
  ];
  return updateFeeRecord(feeId, { paid, balance, status, payments, paymentMode: method === 'cash' ? 'cash' : 'bank' });
};
export const softDeleteFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: true });
export const restoreFeeRecord = (id: string) => updateFeeRecord(id, { isDeleted: false });
export const getRevenueLeakage = (feeRecords: FeeRecord[]) => feeRecords.filter(f => !f.isDeleted).reduce((sum, f) => sum + (f.balance || 0), 0);
export const getOverdueRecords = (feeRecords: FeeRecord[]) => feeRecords.filter(f => !f.isDeleted && (f.status === 'pending' || f.status === 'partial'));

// Expenses & Contra Transfers API
export const getAllExpenses = async () => {
  const list = await fetchAPI<Expense[]>('/expenses');
  return list.filter(e => !e.isDeleted);
};
export const getAllExpensesWithDeleted = () => fetchAPI<Expense[]>('/expenses');
export const createExpense = (data: Omit<Expense, 'id'>) => fetchAPI<Expense>('/expenses', { method: 'POST', body: JSON.stringify(data) });
export const updateExpense = (id: string, data: Partial<Expense>) => fetchAPI<Expense>(`/expenses/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteExpense = (id: string) => fetchAPI<void>(`/expenses/${id}`, { method: 'DELETE' });
export const softDeleteExpense = (id: string) => updateExpense(id, { isDeleted: true });
export const restoreExpense = (id: string) => updateExpense(id, { isDeleted: false });

export const recordContraTransfer = async (data: {
  direction: 'cash_to_bank' | 'bank_to_cash';
  amount: number;
  remarks: string;
  recordedBy: string;
}) => {
  const voucherNo = `BLS-TRN-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`;
  const isCashToBank = data.direction === 'cash_to_bank';
  return createExpense({
    date: new Date().toISOString().split('T')[0],
    category: isCashToBank ? 'bank_deposit' : 'cash_withdrawal',
    amount: data.amount,
    description: `${isCashToBank ? 'Cash Deposit to Bank' : 'Cash Withdrawal from Bank'}${data.remarks ? ` - ${data.remarks}` : ''}`,
    paidTo: isCashToBank ? 'School Bank Account' : 'School Cash Box',
    paymentMethod: isCashToBank ? 'cash' : 'bank',
    receiptNo: voucherNo,
    approvedBy: data.recordedBy,
    recordedBy: data.recordedBy,
    isContra: true,
    contraDirection: data.direction,
    pairVoucherNo: voucherNo,
    createdAt: new Date().toISOString(),
  });
};

// Daily Closings API
export const getAllDailyClosings = () => fetchAPI<DailyClosing[]>('/dailyClosings');
export const saveDailyClosing = (data: DailyClosing) =>
  fetchAPI<DailyClosing>('/dailyClosings', { method: 'POST', body: JSON.stringify(data) });
export const reopenDailyClosing = (id: string) =>
  fetchAPI<DailyClosing>(`/dailyClosings/${id}`, { method: 'PATCH', body: JSON.stringify({ isClosed: false }) });

// Activity Logs API
export const getAllActivityLogs = () => fetchAPI<ActivityLogEntry[]>('/activityLogs');
export const recordActivityLog = (entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>) =>
  fetchAPI<ActivityLogEntry>('/activityLogs', {
    method: 'POST',
    body: JSON.stringify({
      ...entry,
      timestamp: new Date().toISOString(),
    }),
  });

// Bulk Class Promotion & Annual Session Rollover
export const bulkPromoteClassWithRollover = async (params: {
  sourceClassId: string;
  targetClassId: string;
  applyAnnualCharges?: boolean;
  annualChargeAmount?: number;
  recordedBy: string;
}) => {
  const allUsers = await getAllUsers();
  const students = allUsers.filter(
    (u) => u.role === 'student' && u.classId === params.sourceClassId && u.status === 'active'
  );
  const allClasses = await getAllClasses();
  const targetClass = allClasses.find((c) => c.id === params.targetClassId);

  for (const s of students) {
    await updateUser(s.id, { classId: params.targetClassId });
    if (params.applyAnnualCharges && (params.annualChargeAmount || s.annualCharges || 0) > 0) {
      const amt = params.annualChargeAmount || s.annualCharges || 0;
      await createFeeRecord({
        studentId: s.id,
        studentName: s.name,
        classId: params.targetClassId,
        className: targetClass ? `${targetClass.name} ${targetClass.section}` : 'Promoted Class',
        feeType: 'annual',
        totalFee: amt,
        paid: 0,
        balance: amt,
        dueDate: new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0],
        status: 'pending',
        month: new Date().toLocaleString('en-US', { month: 'long' }),
        year: String(new Date().getFullYear()),
        payments: [],
        recordedBy: params.recordedBy,
        createdAt: new Date().toISOString(),
      });
    }
  }

  await recordActivityLog({
    action: `Promoted ${students.length} students to ${targetClass ? `${targetClass.name} ${targetClass.section}` : params.targetClassId}${params.applyAnnualCharges ? ' with Annual Charges Rollover' : ''}`,
    user: params.recordedBy,
    role: 'admin',
    type: 'user_management',
  });

  return students.length;
};

// Announcements API
export const getAllAnnouncements = () => fetchAPI<Announcement[]>('/announcements');
export const createAnnouncement = (data: Omit<Announcement, 'id'>) => fetchAPI<Announcement>('/announcements', { method: 'POST', body: JSON.stringify(data) });
export const updateAnnouncement = (id: string, data: Partial<Announcement>) => fetchAPI<Announcement>(`/announcements/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteAnnouncement = (id: string) => fetchAPI<void>(`/announcements/${id}`, { method: 'DELETE' });

// Attendance API
export const getAllAttendance = () => fetchAPI<AttendanceRecord[]>('/attendance');
export const getAttendanceByDate = async (date: string) => {
  const list = await fetchAPI<AttendanceRecord[]>('/attendance');
  return list.filter(a => a.date === date);
};
export const getAttendanceByClass = async (classId: string) => {
  const list = await fetchAPI<AttendanceRecord[]>('/attendance');
  return list.filter(a => a.classId === classId);
};
export const createAttendance = async (data: Omit<AttendanceRecord, 'id'>) => {
  const activeTenantId = getActiveTenantId();
  const existing = reactiveStore
    .getCollection<AttendanceRecord>('attendance', activeTenantId)
    .filter((a) => assertTenantIsolation(a.tenantId, activeTenantId))
    .find(a => a.classId === data.classId && a.date === data.date);
  if (existing) {
    throw new Error('Attendance for this class and date has already been submitted and locked.');
  }
  return fetchAPI<AttendanceRecord>('/attendance', {
    method: 'POST',
    body: JSON.stringify({
      ...data,
      isLocked: data.isLocked ?? true,
      submittedAt: data.submittedAt || new Date().toISOString(),
    }),
  });
};
export const updateAttendance = async (id: string, data: Partial<AttendanceRecord>) => {
  const existing = await fetchAPI<AttendanceRecord>(`/attendance/${id}`);
  if (existing?.isLocked) {
    throw new Error('Attendance has already been submitted and locked. It cannot be edited.');
  }
  return fetchAPI<AttendanceRecord>(`/attendance/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
};

// Exam Results API
export const getAllExamResults = () => fetchAPI<ExamResult[]>('/examResults');
export const getExamResultsByClass = async (classId: string) => {
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.classId === classId);
};
export const getExamResultsByStudent = async (studentId: string) => {
  const list = await fetchAPI<ExamResult[]>('/examResults');
  return list.filter(r => r.studentId === studentId);
};
export const getExamResultById = (id: string) => fetchAPI<ExamResult>(`/examResults/${id}`);
export const createExamResult = (data: Omit<ExamResult, 'id'>) => fetchAPI<ExamResult>('/examResults', { method: 'POST', body: JSON.stringify(data) });
export const updateExamResult = (id: string, data: Partial<ExamResult>) => fetchAPI<ExamResult>(`/examResults/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteExamResult = (id: string) => fetchAPI<void>(`/examResults/${id}`, { method: 'DELETE' });

export const getAverageResultByClass = (examResults: ExamResult[], classes: Class[]) => {
  return classes.map(c => {
    const classResults = examResults.filter(r => r.classId === c.id);
    if (classResults.length === 0) {
      return { name: `${c.name} ${c.section}`, average: 0 };
    }
    const avg =
      classResults.reduce((s, r) => {
        const obt = (r.exams || []).reduce((acc, ex) => acc + (Number(ex.obtainedMarks) || 0), 0);
        const tot = (r.exams || []).reduce((acc, ex) => acc + (Number(ex.totalMarks) || 0), 0);
        return s + (tot > 0 ? (obt / tot) * 100 : 0);
      }, 0) / classResults.length;
    return { name: `${c.name} ${c.section}`, average: Math.round(avg) };
  });
};

// Admissions & Inquiries API
export const getAllAdmissions = () => fetchAPI<AdmissionApplication[]>('/admissions');
export const getAdmissionById = (id: string) => fetchAPI<AdmissionApplication>(`/admissions/${id}`);
export const createAdmission = (data: Omit<AdmissionApplication, 'id'>) => fetchAPI<AdmissionApplication>('/admissions', { method: 'POST', body: JSON.stringify(data) });
export const updateAdmission = (id: string, data: Partial<AdmissionApplication>) => fetchAPI<AdmissionApplication>(`/admissions/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteAdmission = (id: string) => fetchAPI<void>(`/admissions/${id}`, { method: 'DELETE' });

export const getAllContactInquiries = () => fetchAPI<ContactInquiry[]>('/contactInquiries');
export const getAllInquiries = getAllContactInquiries;
export const getInquiryById = (id: string) => fetchAPI<ContactInquiry>(`/contactInquiries/${id}`);
export const createContactInquiry = (data: Omit<ContactInquiry, 'id'>) => fetchAPI<ContactInquiry>('/contactInquiries', { method: 'POST', body: JSON.stringify(data) });
export const createInquiry = createContactInquiry;
export const updateContactInquiry = (id: string, data: Partial<ContactInquiry>) => fetchAPI<ContactInquiry>(`/contactInquiries/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const updateInquiry = updateContactInquiry;
export const deleteContactInquiry = (id: string) => fetchAPI<void>(`/contactInquiries/${id}`, { method: 'DELETE' });
export const deleteInquiry = deleteContactInquiry;

// News API
export const getAllNews = () => fetchAPI<NewsItem[]>('/news');
export const getNewsById = (id: string) => fetchAPI<NewsItem>(`/news/${id}`);
export const createNews = (data: Omit<NewsItem, 'id'>) => fetchAPI<NewsItem>('/news', { method: 'POST', body: JSON.stringify(data) });
export const updateNews = (id: string, data: Partial<NewsItem>) => fetchAPI<NewsItem>(`/news/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteNews = (id: string) => fetchAPI<void>(`/news/${id}`, { method: 'DELETE' });

// Inventory API
export const getAllInventoryItems = () => fetchAPI<InventoryItem[]>('/inventory');
export const getAllInventory = getAllInventoryItems;
export const getInventoryById = (id: string) => fetchAPI<InventoryItem>(`/inventory/${id}`);
export const createInventoryItem = (data: Omit<InventoryItem, 'id'>) => fetchAPI<InventoryItem>('/inventory', { method: 'POST', body: JSON.stringify(data) });
export const updateInventoryItem = (id: string, data: Partial<InventoryItem>) => fetchAPI<InventoryItem>(`/inventory/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteInventoryItem = (id: string) => fetchAPI<void>(`/inventory/${id}`, { method: 'DELETE' });

// Additional Aliases & Helpers
export const getHomeworkById = (id: string) => fetchAPI<Homework>(`/homework/${id}`);
export const deleteHomework = (id: string) => fetchAPI<void>(`/homework/${id}`, { method: 'DELETE' });
export const updateHomework = (id: string, data: Partial<Homework>) => fetchAPI<Homework>(`/homework/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
export const deleteFeeRecord = (id: string) => fetchAPI<void>(`/feeRecords/${id}`, { method: 'DELETE' });

// Parent Notifications API (Absentee Alerts, Principal Built-In Notices, Fee/Diary Push)
export const getAllParentNotifications = () => fetchAPI<ParentNotification[]>('/parentNotifications');
export const getParentNotificationsByStudent = async (studentId: string) => {
  const list = await fetchAPI<ParentNotification[]>('/parentNotifications');
  return list
    .filter(n => n.studentId === studentId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
};
export const createParentNotification = (data: Omit<ParentNotification, 'id'>) =>
  fetchAPI<ParentNotification>('/parentNotifications', {
    method: 'POST',
    body: JSON.stringify({
      ...data,
      isRead: data.isRead ?? false,
      createdAt: data.createdAt || new Date().toISOString(),
    }),
  });
export const markParentNotificationRead = (id: string) =>
  fetchAPI<ParentNotification>(`/parentNotifications/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ isRead: true }),
  });

// Supabase Cloud Database Sync Helpers
export const hydrateSupabaseDatabase = () => reactiveStore.initSupabaseCloudSync();
export const syncResourceFromSupabase = <T>(resource: string) => reactiveStore.syncResource<T>(resource);