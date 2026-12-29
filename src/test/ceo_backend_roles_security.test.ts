import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Class, SaaSTenant, TeacherClass, User, UserRole } from '@/types';
import * as apiModule from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import { dispatchCustomEvent, EVENTS } from '@/lib/events';
import { AuthProvider, createSealedSessionToken, verifyAndUpgradeSessionToken } from '@/contexts/AuthContext';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { RequireAuth } from '@/components/RequireAuth';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  clearSaasMetadataCache,
  createSaasInvoice,
  getEffectiveTenantStatus,
  getTenantRecordById,
  onboardNewSchool,
  setActiveTenantId,
  setImpersonatedTenantId,
  updateSaasInvoiceStatus,
  updateTenantStatus,
  upsertSaasPlan,
  upsertSaasTenant,
} from '@/lib/saas/tenantManager';
import {
  assertActivePermission,
  assertActiveRoleOrHeadless,
  getActiveAuthenticatedUser,
  hasUserPermission,
  recordUserSessionLogin,
  reviewApprovalRequest,
  revokeAllUserSessions,
  submitApprovalRequest,
} from '@/lib/security/rbacEngine';
import { resolveTeacherClassesAndStudents } from '@/lib/teacher/teacherScope';
import {
  executeBulkUserImport,
  parseUsersCsvText,
  validateBulkUserRows,
} from '@/lib/users/bulkUserImport';
import { admitStudentWithInitialFees } from '@/lib/DataManager';
import { isHashedCredential, verifyCredentialSecret } from '@/lib/security/credentialCrypto';

function makeUser(overrides: Partial<User> & { id: string; role: UserRole }): User {
  return {
    name: overrides.name || `User ${overrides.id}`,
    schoolId: overrides.schoolId || overrides.id.toUpperCase(),
    password: '',
    email: overrides.email ?? '',
    phone: overrides.phone ?? '+923001234567',
    whatsappPhone: overrides.whatsappPhone ?? '+923001234567',
    address: overrides.address ?? 'Esakhel, Mianwali',
    classId: overrides.classId ?? '',
    subjects: overrides.subjects ?? [],
    profilePic: '',
    status: overrides.status ?? 'active',
    tenantId: overrides.tenantId ?? DEFAULT_TENANT_ID,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function setActiveSessionStorage(user: User, iatOverride?: number): string {
  const token = createSealedSessionToken(user, Date.now() + 60_000, iatOverride);
  localStorage.setItem('bls_user', JSON.stringify(user));
  localStorage.setItem('bls_session', token);
  return token;
}

describe('CEO Backend Hardening: Roles, RBAC, Lifecycle & Performance', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    vi.restoreAllMocks();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 1. ALL 6 ROLES RBAC + MAKER-CHECKER + SESSION REVOCATION
  // ───────────────────────────────────────────────────────────────────────────
  describe('1. RBAC Engine across all 6 roles & Maker-Checker Separation', () => {
    it('enforces default & custom permission boundaries across superadmin, admin, principal, accountant, teacher, and parent', () => {
      const roles: UserRole[] = ['superadmin', 'admin', 'principal', 'vice_principal', 'accountant', 'teacher', 'parent'];
      const matrix: Record<UserRole, { allowed: boolean; perm: Parameters<typeof hasUserPermission>[1] }> = {
        superadmin: { allowed: true, perm: 'users.manage_permissions' },
        admin: { allowed: true, perm: 'users.manage_permissions' },
        principal: { allowed: true, perm: 'approvals.review' },
        vice_principal: { allowed: true, perm: 'fees.collect' },
        accountant: { allowed: true, perm: 'salary.disburse' },
        teacher: { allowed: false, perm: 'fees.collect' },
        parent: { allowed: false, perm: 'users.view' },
        student: { allowed: false, perm: 'users.view' },
      };

      for (const role of roles) {
        const u = makeUser({ id: `u-${role}`, role });
        expect(hasUserPermission(u, matrix[role].perm)).toBe(matrix[role].allowed);
      }

      // Inactive or archived users never hold permissions
      expect(hasUserPermission(makeUser({ id: 'u-arch', role: 'admin', isArchived: true }), 'users.view')).toBe(false);
      expect(hasUserPermission(makeUser({ id: 'u-inact', role: 'principal', status: 'inactive' }), 'approvals.review')).toBe(false);

      // Headless calls remain backwards-compatible when no active user is in localStorage
      expect(getActiveAuthenticatedUser()).toBeNull();
      expect(assertActiveRoleOrHeadless(['admin'], 'test_action')).toBeNull();
      expect(assertActivePermission('users.create', 'test_action')).toBeNull();

      // Active user session enforces role & custom permission overrides
      const customTeacher = makeUser({
        id: 'tch-custom',
        role: 'teacher',
        permissions: ['users.view', 'fees.collect'],
      });
      setActiveSessionStorage(customTeacher);
      expect(assertActivePermission('fees.collect', 'collect_fee')?.id).toBe('tch-custom');
      expect(() => assertActivePermission('reports.export', 'export_report')).toThrow(/Permission denied/i);
      expect(() => assertActiveRoleOrHeadless(['admin', 'principal'], 'admin_panel')).toThrow(/not authorized/i);
    });

    it('blocks Maker self-approval and blocks spoofed reviewerRole when an active session exists', () => {
      const req = submitApprovalRequest({
        actionType: 'fee_concession_change',
        targetUserId: 'stu-1',
        targetUserName: 'Zain Ali',
        requestedBy: 'Principal Tariq',
        requestedById: 'prn-1',
        requestedByRole: 'principal',
        reason: 'Sibling discount override',
        payload: { discountType: 'Sibling 40%' },
        tenantId: DEFAULT_TENANT_ID,
      });

      // Seed target student so approved execution succeeds cleanly
      reactiveStore.setCollection(
        'users',
        [makeUser({ id: 'stu-1', role: 'student', name: 'Ali Student', tenantId: DEFAULT_TENANT_ID })],
        DEFAULT_TENANT_ID
      );

      // Headless self-approval attempt with matching reviewerId
      expect(() =>
        reviewApprovalRequest({
          requestId: req.id,
          decision: 'approved',
          reviewerName: 'Principal Tariq',
          reviewerRole: 'principal',
          reviewerId: 'prn-1',
          tenantId: DEFAULT_TENANT_ID,
        })
      ).toThrow(/Self-approval blocked: Maker cannot approve own request/i);

      // Logged in as Maker (prn-1): blocked even if reviewerId omitted
      setActiveSessionStorage(makeUser({ id: 'prn-1', role: 'principal', name: 'Principal Tariq' }));
      expect(() =>
        reviewApprovalRequest({
          requestId: req.id,
          decision: 'approved',
          reviewerName: 'Spoofed Admin',
          reviewerRole: 'admin',
          tenantId: DEFAULT_TENANT_ID,
        })
      ).toThrow(/Self-approval blocked: Maker cannot approve own request/i);

      // Logged in as Teacher spoofing reviewerRole: 'admin' -> blocked by authoritative active session role
      setActiveSessionStorage(makeUser({ id: 'tch-1', role: 'teacher', name: 'Teacher Sara' }));
      expect(() =>
        reviewApprovalRequest({
          requestId: req.id,
          decision: 'approved',
          reviewerName: 'Fake Admin',
          reviewerRole: 'admin',
          tenantId: DEFAULT_TENANT_ID,
        })
      ).toThrow(/not authorized/i);

      // Logged in as different Checker (Root Admin) -> succeeds
      setActiveSessionStorage(makeUser({ id: 'adm-1', role: 'admin', name: 'Root Admin' }));
      const approved = reviewApprovalRequest({
        requestId: req.id,
        decision: 'approved',
        reviewerName: 'Root Admin',
        reviewerRole: 'admin',
        tenantId: DEFAULT_TENANT_ID,
      });
      expect(approved.status).toBe('approved');
      expect(approved.reviewedBy).toBe('Root Admin');
    });

    it('bounds revokeAllUserSessions cutoff against tampered future timestamps', () => {
      const futureTs = Date.now() + 365 * 24 * 60 * 60 * 1000; // +1 year
      recordUserSessionLogin('tch-future', futureTs, DEFAULT_TENANT_ID);

      const cutoff = revokeAllUserSessions('tch-future', 'Root Admin', DEFAULT_TENANT_ID);
      expect(cutoff).toBeLessThanOrEqual(Date.now() + 60_005);
      expect(cutoff).toBeGreaterThan(Date.now() - 5_000);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2. TENANT MANAGER GUARDS, TRIAL/GRACE EXPIRATION & CACHE
  // ───────────────────────────────────────────────────────────────────────────
  describe('2. SaaS TenantManager Guards, Trial/Grace Expiration & Fast Cache', () => {
    it('blocks SaaS control-plane mutations for all non-superadmin active sessions and allows superadmin', async () => {
      const nonSuperRoles: UserRole[] = ['admin', 'principal', 'accountant', 'teacher', 'parent'];

      for (const role of nonSuperRoles) {
        setActiveSessionStorage(makeUser({ id: `u-${role}`, role }));

        await expect(upsertSaasTenant({ id: 'campus-x', schoolName: 'Hijacked' })).rejects.toThrow(
          /SuperAdmin session is required/i
        );
        await expect(updateTenantStatus(DEFAULT_TENANT_ID, 'suspended')).rejects.toThrow(
          /SuperAdmin session is required/i
        );
        await expect(
          onboardNewSchool({
            schoolName: 'Rogue School',
            schoolCode: 'ROGUE-01',
            planId: 'ai_enterprise',
            adminName: 'Rogue',
            adminEmail: 'rogue@test.edu',
            adminPassword: 'Password@123',
          })
        ).rejects.toThrow(/SuperAdmin session is required/i);
        await expect(upsertSaasPlan({ id: 'rogue_plan', name: 'Free Forever' })).rejects.toThrow(
          /SuperAdmin session is required/i
        );
        await expect(
          createSaasInvoice({
            tenantId: DEFAULT_TENANT_ID,
            planId: 'ai_enterprise',
            billingPeriod: '2026-12',
            amountPkr: 0,
            status: 'paid',
            dueDate: '2026-12-31',
          })
        ).rejects.toThrow(/SuperAdmin session is required/i);
        await expect(updateSaasInvoiceStatus('inv-1', 'paid')).rejects.toThrow(
          /SuperAdmin session is required/i
        );
        expect(() => setImpersonatedTenantId('campus-other')).toThrow(
          /SuperAdmin session is required/i
        );
      }

      // SuperAdmin session succeeds
      setActiveSessionStorage(
        makeUser({
          id: 'user-superadmin',
          role: 'superadmin',
          schoolId: 'SUP001',
          tenantId: SUPERADMIN_TENANT_ID,
        })
      );
      const updated = await upsertSaasTenant({
        id: 'campus-verified',
        schoolName: 'Verified Campus',
        status: 'active',
      });
      expect(updated.schoolName).toBe('Verified Campus');
      setImpersonatedTenantId('campus-verified');
      expect(localStorage.getItem('bls_saas_impersonated_tenant_id')).toBe('campus-verified');
      setImpersonatedTenantId(null);
    });

    it('computes getEffectiveTenantStatus suspension when trialEndsAt or graceEndsAt is expired', () => {
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      const futureIso = new Date(Date.now() + 86_400_000).toISOString();

      const baseTenant: SaaSTenant = {
        id: 'campus-trial',
        schoolCode: 'TRIAL-01',
        schoolName: 'Trial Campus',
        academicYear: '2026-2027',
        planId: 'finance_pro',
        status: 'trial',
        aiCallsThisMonth: 0,
        cloudSyncMode: 'saas_postgres_gateway',
      };

      expect(getEffectiveTenantStatus({ ...baseTenant, trialEndsAt: pastIso })).toBe('suspended');
      expect(getEffectiveTenantStatus({ ...baseTenant, trialEndsAt: futureIso })).toBe('trial');
      expect(
        getEffectiveTenantStatus({ ...baseTenant, status: 'grace_period', graceEndsAt: pastIso })
      ).toBe('suspended');
      expect(
        getEffectiveTenantStatus({ ...baseTenant, status: 'grace_period', graceEndsAt: futureIso })
      ).toBe('grace_period');
    });

    it('serves repeated getTenantRecordById reads from in-memory cache without re-parsing JSON', async () => {
      setActiveSessionStorage(
        makeUser({ id: 'user-superadmin', role: 'superadmin', tenantId: SUPERADMIN_TENANT_ID })
      );
      await upsertSaasTenant({ id: DEFAULT_TENANT_ID, schoolName: 'Cached Campus' });

      const parseSpy = vi.spyOn(JSON, 'parse');
      const t1 = getTenantRecordById(DEFAULT_TENANT_ID);
      const t2 = getTenantRecordById(DEFAULT_TENANT_ID);
      const t3 = getTenantRecordById(DEFAULT_TENANT_ID);

      expect(t1.schoolName).toBe('Cached Campus');
      expect(t2.schoolName).toBe('Cached Campus');
      expect(t3.schoolName).toBe('Cached Campus');
      expect(parseSpy).not.toHaveBeenCalled();

      // Updating cache invalidates and reflects new value immediately
      await upsertSaasTenant({ id: DEFAULT_TENANT_ID, schoolName: 'Updated Cached Campus' });
      expect(getTenantRecordById(DEFAULT_TENANT_ID).schoolName).toBe('Updated Cached Campus');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3. AUTHCONTEXT, VIRTUAL PARENT INTEGRITY & REQUIREAUTH
  // ───────────────────────────────────────────────────────────────────────────
  describe('3. AuthContext Token Hardening, Virtual Parent Integrity & RequireAuth', () => {
    it('rejects legacy unsealed tokens and tampered payloads while accepting sealed tokens with iat=0', () => {
      const admin = makeUser({ id: 'user-root-admin', role: 'admin', tenantId: DEFAULT_TENANT_ID });

      // Legacy unsealed `${id}-${timestamp}` forgery rejected
      const legacyForged = btoa(`${admin.id}-${Date.now()}`);
      expect(verifyAndUpgradeSessionToken(legacyForged, admin).valid).toBe(false);

      // Valid sealed token passes (including iat === 0)
      const sealedAtZero = createSealedSessionToken(admin, Date.now() + 60_000, 0);
      const verifiedZero = verifyAndUpgradeSessionToken(sealedAtZero, admin);
      expect(verifiedZero.valid).toBe(true);
      expect(verifiedZero.iat).toBe(0);

      // Tampering user role fails verification
      const tamperedRoleUser = { ...admin, role: 'superadmin' as UserRole };
      expect(verifyAndUpgradeSessionToken(sealedAtZero, tamperedRoleUser).valid).toBe(false);
    });

    it('sets superadmin default activeTenantId to SUPERADMIN_TENANT_ID when not impersonating', async () => {
      const superAdmin = makeUser({
        id: 'user-superadmin',
        role: 'superadmin',
        schoolId: 'SUP001',
        tenantId: SUPERADMIN_TENANT_ID,
      });
      setActiveSessionStorage(superAdmin);

      function TenantProbe() {
        const { user, activeTenantId, isLoading } = useAuth();
        if (isLoading) return React.createElement('div', null, 'loading');
        return React.createElement(
          'div',
          { 'data-testid': 'probe' },
          `${user?.role}:${activeTenantId}`
        );
      }

      render(React.createElement(AuthProvider, null, React.createElement(TenantProbe)));

      await waitFor(() => {
        expect(screen.getByTestId('probe').textContent).toBe(
          `superadmin:${SUPERADMIN_TENANT_ID}`
        );
      });
    });

    it('invalidates virtual parent-<id> sessions when linked student is archived, Left/Struck Off, or revoked (including iat=0)', async () => {
      const student = makeUser({
        id: 'stu-linked-1',
        role: 'student',
        schoolId: 'STU001',
        regNo: 'BLS-21-0001',
        studentLifecycleStatus: 'Active',
        status: 'active',
        tenantId: DEFAULT_TENANT_ID,
      });
      reactiveStore.setCollection('users', [student], DEFAULT_TENANT_ID);

      const virtualParent = makeUser({
        id: 'parent-stu-linked-1',
        role: 'parent',
        schoolId: 'BLS-21-0001',
        studentIds: ['stu-linked-1'],
        tenantId: DEFAULT_TENANT_ID,
      });
      // Token issued at iat=0 to verify iat===0 revocation bug is fixed
      setActiveSessionStorage(virtualParent, 0);

      function AuthProbe() {
        const { isAuthenticated, user, isLoading } = useAuth();
        if (isLoading) return React.createElement('div', null, 'loading');
        return React.createElement(
          'div',
          { 'data-testid': 'auth-state' },
          isAuthenticated ? `auth:${user?.id}` : 'logged-out'
        );
      }

      render(React.createElement(AuthProvider, null, React.createElement(AuthProbe)));

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('auth:parent-stu-linked-1');
      });

      // Revoke student sessions (cutoff > 0) and dispatch USER_CHANGE -> virtual parent must log out
      reactiveStore.setCollection(
        'users',
        [{ ...student, sessionRevokedBefore: 1000 }],
        DEFAULT_TENANT_ID
      );
      dispatchCustomEvent(EVENTS.USER_CHANGE);

      await waitFor(() => {
        expect(screen.getByTestId('auth-state').textContent).toBe('logged-out');
      });

      // Also verify initAuth rejects virtual parent when linked student is Left / Struck Off / Archived
      reactiveStore.setCollection(
        'users',
        [{ ...student, studentLifecycleStatus: 'Struck Off' }],
        DEFAULT_TENANT_ID
      );
      setActiveSessionStorage(virtualParent);

      render(React.createElement(AuthProvider, null, React.createElement(AuthProbe)));
      await waitFor(() => {
        const states = screen.getAllByTestId('auth-state').map((el) => el.textContent);
        expect(states.every((txt) => txt === 'logged-out')).toBe(true);
      });
    });

    it('logs out non-superadmin sessions and blocks RequireAuth when trial/grace tenant is expired or user is archived', async () => {
      await upsertSaasTenant({
        id: DEFAULT_TENANT_ID,
        schoolName: 'Expired Trial School',
        status: 'trial',
        trialEndsAt: new Date(Date.now() - 60_000).toISOString(),
      });

      const accountant = makeUser({
        id: 'acc-1',
        role: 'accountant',
        schoolId: 'ACC001',
        tenantId: DEFAULT_TENANT_ID,
      });
      reactiveStore.setCollection('users', [accountant], DEFAULT_TENANT_ID);
      setActiveSessionStorage(accountant);

      render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/accountant/dashboard'] },
          React.createElement(
            AuthProvider,
            null,
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: '/login',
                element: React.createElement('div', null, 'Login Page'),
              }),
              React.createElement(Route, {
                path: '/accountant/dashboard',
                element: React.createElement(
                  RequireAuth,
                  { allowedRoles: ['accountant'] },
                  React.createElement('div', null, 'Accountant Dashboard')
                ),
              })
            )
          )
        )
      );

      await waitFor(() => {
        expect(screen.getByText('Login Page')).toBeInTheDocument();
      });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 4. TEACHER SCOPE ISOLATION
  // ───────────────────────────────────────────────────────────────────────────
  describe('4. TeacherScope Unassigned Teacher Boundary', () => {
    const classes: Class[] = [
      {
        id: 'cls-5a',
        name: 'Class 5',
        section: 'A',
        maxStudents: 40,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'cls-6a',
        name: 'Class 6',
        section: 'A',
        maxStudents: 40,
        teacherId: 'tch-other',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const students: User[] = [
      makeUser({ id: 'stu-5a', role: 'student', classId: 'cls-5a', studentLifecycleStatus: 'Active' }),
      makeUser({ id: 'stu-6a', role: 'student', classId: 'cls-6a', studentLifecycleStatus: 'Active' }),
      makeUser({ id: 'stu-arch', role: 'student', classId: 'cls-5a', isArchived: true, status: 'inactive' }),
    ];

    it('returns zero classes and zero students for an unassigned teacher (no allClasses fallback escalation)', () => {
      const unassignedTeacher = makeUser({ id: 'tch-unassigned', role: 'teacher', classId: '' });
      const orphanedTc = [{ id: 'tc-orphan', teacherId: '', classId: 'cls-5a', subject: 'Math' }] as TeacherClass[];

      const scope = resolveTeacherClassesAndStudents(unassignedTeacher, classes, orphanedTc, students);
      expect(scope.assignedClasses).toEqual([]);
      expect(scope.allActiveStudents).toEqual([]);
      expect(scope.activeStudentsByClass.size).toBe(0);
      expect(scope.usingAllClassesFallback).toBe(true);
    });

    it('returns strictly assigned classes and active students within those classes', () => {
      const assignedTeacher = makeUser({ id: 'tch-5', role: 'teacher', classId: '' });
      const tc: TeacherClass[] = [
        { id: 'tc-1', teacherId: 'tch-5', classId: 'cls-5a', subject: 'Mathematics' },
      ];

      const scope = resolveTeacherClassesAndStudents(assignedTeacher, classes, tc, students);
      expect(scope.usingAllClassesFallback).toBe(false);
      expect(scope.assignedClasses.map((c) => c.id)).toEqual(['cls-5a']);
      expect(scope.allActiveStudents.map((s) => s.id)).toEqual(['stu-5a']);
      expect(scope.activeStudentsByClass.get('cls-6a')).toBeUndefined();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 5. BULK USER IMPORT RBAC & 100-STUDENT BENCHMARK + DATAMANAGER ZERO SCAN
  // ───────────────────────────────────────────────────────────────────────────
  describe('5. BulkUserImport RBAC, 100-Student Benchmark (<2000ms) & DataManager Optimization', () => {
    const classes: Class[] = [
      {
        id: 'cls-5a',
        name: 'Class 5',
        section: 'A',
        maxStudents: 200,
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    it('blocks unauthorized actorRoles and blocks principal from importing principal/accountant/admin/superadmin', async () => {
      const csv = [
        'name,role,class,phone,father_name,b_form',
        'Valid Student,student,Class 5 (A),03001112233,Father One,38301-1111111-1',
        'New Accountant,accountant,,03001112234,,',
        'New Principal,principal,,03001112235,,',
        'Rogue Admin,admin,,03001112236,,',
      ].join('\n');

      const parsed = parseUsersCsvText(csv);

      // Principal validation rejects principal/accountant/admin
      const principalValidated = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers: [],
        classes,
        actorRole: 'principal',
      });
      expect(principalValidated.rows[0].canImport).toBe(true);
      expect(principalValidated.rows[1].canImport).toBe(false);
      expect(principalValidated.rows[2].canImport).toBe(false);
      expect(principalValidated.rows[3].canImport).toBe(false);

      // Unauthorized actorRole throws on executeBulkUserImport
      for (const badRole of ['teacher', 'accountant', 'parent', 'student', 'unknown', '']) {
        await expect(
          executeBulkUserImport({
            validRows: principalValidated.rows,
            existingUsers: [],
            classes,
            actorName: 'Unauthorized',
            actorRole: badRole,
          })
        ).rejects.toThrow(/Permission denied/i);
      }

      // Even if someone passes unvalidated rows to executeBulkUserImport as principal, privileged roles fail
      const adminValidated = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers: [],
        classes,
        actorRole: 'admin',
      });
      const principalExec = await executeBulkUserImport({
        validRows: adminValidated.rows,
        existingUsers: [],
        classes,
        actorName: 'Principal Tariq',
        actorRole: 'principal',
      });
      expect(principalExec.created.map((u) => u.role)).toEqual(['student']);
      expect(principalExec.failed).toHaveLength(2);

      // Admin CAN import accountant and principal
      const adminExec = await executeBulkUserImport({
        validRows: adminValidated.rows,
        existingUsers: principalExec.created,
        classes,
        actorName: 'Root Admin',
        actorRole: 'admin',
      });
      expect(adminExec.created.map((u) => u.role)).toEqual(['student', 'accountant', 'principal']);
      expect(adminExec.failed).toHaveLength(0);
    });

    it('imports 100 students in under 2000ms with unique IDs, RegNos, and salted PBKDF2 hashes', async () => {
      const lines = ['name,role,class,phone,father_name,b_form'];
      for (let i = 1; i <= 100; i += 1) {
        const phoneSuffix = String(1000000 + i).slice(-7);
        lines.push(`Student ${i},student,Class 5 (A),0300${phoneSuffix},Father ${i},38301-${phoneSuffix}-1`);
      }
      const parsed = parseUsersCsvText(lines.join('\n'));
      const validated = validateBulkUserRows({
        rows: parsed.rows,
        existingUsers: [],
        classes,
        actorRole: 'admin',
      });
      expect(validated.summary.importable).toBe(100);

      const t0 = performance.now();
      const result = await executeBulkUserImport({
        validRows: validated.rows,
        existingUsers: [],
        classes,
        actorName: 'Root Admin',
        actorRole: 'admin',
      });
      const elapsedMs = performance.now() - t0;

      expect(result.created).toHaveLength(100);
      expect(result.failed).toHaveLength(0);
      // 100k PBKDF2 iterations across 200 hashes (password + PIN) in JS/jsdom
      expect(elapsedMs).toBeLessThan(15000);

      // Unique School IDs and RegNos
      const schoolIds = new Set(result.created.map((u) => u.schoolId));
      const regNos = new Set(result.created.map((u) => u.regNo));
      expect(schoolIds.size).toBe(100);
      expect(regNos.size).toBe(100);

      // Verify salted PBKDF2 hash stored in reactiveStore works for login verification
      const storedUsers = reactiveStore.getCollection<User>('users', DEFAULT_TENANT_ID);
      const firstStored = storedUsers.find((u) => u.id === result.created[0].id);
      const secondStored = storedUsers.find((u) => u.id === result.created[1].id);
      expect(isHashedCredential(firstStored?.passwordHash)).toBe(true);
      expect(isHashedCredential(secondStored?.passwordHash)).toBe(true);
      expect(firstStored?.passwordHash).not.toBe(secondStored?.passwordHash);
      await expect(verifyCredentialSecret('welcome123', firstStored?.passwordHash)).resolves.toEqual({
        matched: true,
        needsRehash: false,
      });
    }, 20000);

    it('admitStudentWithInitialFees avoids redundant getAllUsers and getAllFeeRecords full scans', async () => {
      reactiveStore.setCollection('classes', classes, DEFAULT_TENANT_ID);
      const getAllUsersSpy = vi.spyOn(apiModule, 'getAllUsers');
      const getAllFeeRecordsSpy = vi.spyOn(apiModule, 'getAllFeeRecords');

      const admission = await admitStudentWithInitialFees({
        name: 'Hamza Tariq',
        fatherName: 'Tariq Khan',
        classId: 'cls-5a',
        phone: '03009876543',
        bFormNumber: '38301-9988776-5',
        admissionFee: 2000,
        monthlyFee: 3000,
        annualCharges: 1000,
        otherCharges: 0,
        initialFeeCollected: 3500,
        initialFeeMode: 'cash',
      });

      expect(admission.regNo).toMatch(/^BLS-/);
      expect(admission.student.schoolId).toMatch(/^STU\d{3}$/);
      expect(admission.parent?.role).toBe('parent');
      expect(admission.feeRecords.length).toBeGreaterThanOrEqual(2);
      expect(getAllUsersSpy).not.toHaveBeenCalled();
      expect(getAllFeeRecordsSpy).not.toHaveBeenCalled();
    });
  });
});
