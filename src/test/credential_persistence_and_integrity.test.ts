import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Class, SaaSTenant, User, UserRole } from '@/types';
import {
  createUser,
  getAllUsers,
  getUserById,
  loginUser,
  sanitizeUser,
  updateUser,
} from '@/lib/api';
import { createUserWithRelations, updateUserWithRelations } from '@/lib/DataManager';
import { reactiveStore } from '@/lib/reactiveStore';
import { dispatchCustomEvent, EVENTS } from '@/lib/events';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  clearSaasMetadataCache,
  setActiveTenantId,
  setImpersonatedTenantId,
  upsertSaasTenant,
} from '@/lib/saas/tenantManager';
import { hashCredentialSecret, verifyCredentialSecret } from '@/lib/security/credentialCrypto';
import {
  assertActivePermission,
  assertActiveRoleOrHeadless,
  executeApprovedRequestAction,
  getEffectivePermissions,
  listApprovalRequests,
  reviewApprovalRequest,
  revokeAllUserSessions,
  submitApprovalRequest,
} from '@/lib/security/rbacEngine';
import { executeBulkUserImport, validateBulkUserRows } from '@/lib/users/bulkUserImport';
import * as supabaseClientModule from '@/lib/supabase/client';
import { syncSingleResource } from '@/lib/supabase/supabaseSync';
import { AuthProvider, createSealedSessionToken } from '@/contexts/AuthContext';
import { AuthContext, useAuth, type AuthContextType } from '@/contexts/AuthContext/AuthContext';
import { UserProfileDrawer } from '@/components/admin/UserProfileDrawer';
import { UserSecurityRbacModal } from '@/components/admin/UserSecurityRbacModal';
import { ApprovalQueuePanel } from '@/components/admin/ApprovalQueuePanel';
import {
  buildTenantBackupSnapshot,
  validateAndRestoreTenantBackup,
} from '@/pages/admin/AdminSettings';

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

function makeAuthContextValue(user: User | null): AuthContextType {
  return {
    user,
    isAuthenticated: Boolean(user),
    login: async () => {},
    logout: () => {},
    isLoading: false,
    isResumedSession: false,
    activeTenantId: user?.tenantId || DEFAULT_TENANT_ID,
    activeTenant: null,
    impersonatedTenantId: null,
    impersonateTenant: async () => {},
    exitImpersonation: async () => {},
    refreshTenantConfig: async () => null,
  };
}

describe('Zero-Data-Loss Credential Persistence & Integrity Suite', () => {
  const sampleClass: Class = {
    id: 'cls-5a',
    name: 'Class 5',
    section: 'A',
    maxStudents: 40,
    defaultMonthlyFee: 2500,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    reactiveStore.setCollection('classes', [sampleClass], DEFAULT_TENANT_ID);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearSaasMetadataCache();
    vi.restoreAllMocks();
  });

  it('1. sanitizeUser emits hasPassword, hasPin, hasParentPin while stripping secrets and preserving hashes in reactiveStore', async () => {
    const passHash = await hashCredentialSecret('TeacherPass#99');
    const pinHash = await hashCredentialSecret('4829');
    const created = await createUser({
      name: 'Hafiz Usman',
      role: 'student',
      schoolId: 'STU901',
      regNo: 'BLS-26-9001',
      classId: sampleClass.id,
      phone: '03001112233',
      password: '',
      passwordHash: passHash,
      pin: '',
      pinHash,
      parentAccessPassword: 'PAR-KEY-901',
      email: 'usman901@blsschool.edu.pk',
      address: 'Esakhel',
      subjects: [],
      profilePic: '',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const sanitizedFlagged = created as User & {
      hasPassword?: boolean;
      hasPin?: boolean;
      hasParentPin?: boolean;
    };
    expect(sanitizedFlagged.hasPassword).toBe(true);
    expect(sanitizedFlagged.hasPin).toBe(true);
    expect(sanitizedFlagged.hasParentPin).toBe(true);
    expect(created.password).toBeUndefined();
    expect(created.passwordHash).toBeUndefined();
    expect(created.pin).toBeUndefined();
    expect(created.pinHash).toBeUndefined();

    // Direct sanitizeUser on already-sanitized or raw records keeps flags accurate
    const direct = sanitizeUser({
      ...makeUser({ id: 'raw-1', role: 'teacher', passwordHash: passHash, pinHash }),
      parentAccessPassword: 'PAR-77',
    }) as User & { hasPassword?: boolean; hasPin?: boolean; hasParentPin?: boolean };
    expect(direct.hasPassword).toBe(true);
    expect(direct.hasPin).toBe(true);
    expect(direct.hasParentPin).toBe(true);
    expect(direct.passwordHash).toBeUndefined();
    expect(direct.pinHash).toBeUndefined();
    expect(direct.parentAccessPassword).toBeUndefined();

    // reactiveStore retains real hashes and parentAccessPassword untouched
    const rawInStore = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === created.id)!;
    expect(rawInStore.passwordHash).toBe(passHash);
    expect(rawInStore.pinHash).toBe(pinHash);
    expect(rawInStore.parentAccessPassword).toBe('PAR-KEY-901');

    // getAllUsers & getUserById return sanitized objects with flags and strip parentAccessPassword
    const allUsers = await getAllUsers();
    const fetched = await getUserById(created.id);
    const listedUser = allUsers.find((u) => u.id === created.id) as typeof sanitizedFlagged;
    expect(listedUser?.hasPassword).toBe(true);
    expect(listedUser?.parentAccessPassword).toBeUndefined();
    expect((fetched as typeof sanitizedFlagged)?.hasPin).toBe(true);
    expect((fetched as typeof sanitizedFlagged)?.hasParentPin).toBe(true);
    expect(fetched?.parentAccessPassword).toBeUndefined();
  });

  it('2. Editing a Student or Parent with blank credentials in updateUserWithRelations / updateUser preserves all credentials and keeps login working', async () => {
    const student = await createUserWithRelations({
      name: 'Ayesha Khan',
      role: 'student',
      regNo: 'BLS-26-0101',
      classId: sampleClass.id,
      phone: '03005551122',
      password: 'StudentPass#101',
      pin: '4829',
      parentAccessPassword: 'FAM-KEY-101',
    });

    const parent = await createUserWithRelations({
      name: 'Imran Khan',
      role: 'parent',
      phone: '03005551122',
      studentIds: [student.id],
      password: 'ParentPass#101',
      pin: '7391',
      parentAccessPassword: 'PAR-KEY-101',
    });

    // Edit Student leaving password, pin, parentAccessPassword blank
    await updateUserWithRelations(student.id, {
      name: 'Ayesha Imran Khan',
      phone: '03005551199',
      password: '',
      pin: '',
      parentAccessPassword: '',
    });

    // Edit Parent leaving password, pin, parentAccessPassword blank via updateUser
    await updateUser(parent.id, {
      name: 'Imran Khan Senior',
      phone: '03005551199',
      password: '',
      pin: '',
      parentAccessPassword: '',
    });

    const storeUsers = reactiveStore.getCollection<User>('users', DEFAULT_TENANT_ID);
    const storedStudent = storeUsers.find((u) => u.id === student.id)!;
    const storedParent = storeUsers.find((u) => u.id === parent.id)!;

    expect(storedStudent.name).toBe('Ayesha Imran Khan');
    expect(storedStudent.passwordHash).toBeTruthy();
    expect(storedStudent.pinHash).toBeTruthy();
    expect(storedStudent.parentAccessPassword).toBe('FAM-KEY-101');

    expect(storedParent.name).toBe('Imran Khan Senior');
    expect(storedParent.passwordHash).toBeTruthy();
    expect(storedParent.pinHash).toBeTruthy();
    expect(storedParent.parentAccessPassword).toBe('PAR-KEY-101');

    // Verify all existing credentials still authenticate via loginUser
    const stuPinLogin = await loginUser('BLS-26-0101', '4829');
    expect(stuPinLogin.role).toBe('parent');
    expect(stuPinLogin.studentIds).toContain(student.id);

    const parentPassLogin = await loginUser(parent.schoolId, 'ParentPass#101');
    expect(parentPassLogin.id).toBe(parent.id);

    const parentKeyLogin = await loginUser(parent.schoolId, 'PAR-KEY-101');
    expect(parentKeyLogin.id).toBe(parent.id);
  });

  it('3. Updating PIN or Password in updateUser preserves existing parentAccessPassword', async () => {
    const stu = await createUserWithRelations({
      name: 'Bilal Ahmed',
      role: 'student',
      regNo: 'BLS-26-0202',
      classId: sampleClass.id,
      phone: '03006667788',
      password: 'InitPass#202',
      pin: '4829',
      parentAccessPassword: 'KEEP-PARENT-KEY-202',
    });

    await updateUser(stu.id, { pin: '5937' });
    let stored = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === stu.id)!;
    expect(stored.parentAccessPassword).toBe('KEEP-PARENT-KEY-202');
    expect((await verifyCredentialSecret('5937', stored.pinHash)).matched).toBe(true);

    await updateUser(stu.id, { password: 'UpdatedPass#202' });
    stored = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === stu.id)!;
    expect(stored.parentAccessPassword).toBe('KEEP-PARENT-KEY-202');
    expect((await verifyCredentialSecret('UpdatedPass#202', stored.passwordHash)).matched).toBe(
      true
    );

    const logged = await loginUser('BLS-26-0202', 'KEEP-PARENT-KEY-202');
    expect(logged.role).toBe('parent');
    expect(logged.studentIds).toContain(stu.id);
  });

  it('4. Cross-tenant loginUser preserves the full user object and credentials in target campus store', async () => {
    const otherTenant: SaaSTenant = await upsertSaasTenant({
      id: 'campus-lahore-02',
      schoolCode: 'BLS-LHR-02',
      schoolName: 'BLS Lahore Campus',
      status: 'active',
    });

    const passHash = await hashCredentialSecret('LahoreAdmin#2026');
    const pinHash = await hashCredentialSecret('6173');
    const fullCampusPrincipal = makeUser({
      id: 'usr-lhr-prn-1',
      name: 'Principal Nadia Tariq',
      role: 'principal',
      schoolId: 'PRN002',
      email: 'nadia@lhr.blsschool.edu.pk',
      phone: '+923211112233',
      designation: 'Campus Principal',
      monthlySalary: 95000,
      passwordHash: passHash,
      pinHash,
      tenantId: otherTenant.id,
    });
    reactiveStore.setCollection('users', [fullCampusPrincipal], otherTenant.id);

    // Start from another activeTenantId (platform-superadmin)
    setActiveTenantId(SUPERADMIN_TENANT_ID);
    const loggedIn = await loginUser('PRN002', 'LahoreAdmin#2026', 'BLS-LHR-02');
    expect(loggedIn.id).toBe('usr-lhr-prn-1');
    expect(loggedIn.tenantId).toBe(otherTenant.id);
    expect(loggedIn.designation).toBe('Campus Principal');

    // Stored record in target campus bucket must retain full fields and hashes (no 4-field stub overwrite)
    const persisted = reactiveStore
      .getCollection<User>('users', otherTenant.id)
      .find((u) => u.id === 'usr-lhr-prn-1')!;
    expect(persisted.name).toBe('Principal Nadia Tariq');
    expect(persisted.designation).toBe('Campus Principal');
    expect(persisted.monthlySalary).toBe(95000);
    expect(persisted.passwordHash).toBe(passHash);
    expect(persisted.pinHash).toBe(pinHash);
    expect(persisted.lastLoginAt).toBeTruthy();

    // SuperAdmin bucket must NOT be polluted with campus user stub
    const superBucket = reactiveStore.getCollection<User>('users', SUPERADMIN_TENANT_ID);
    expect(superBucket.some((u) => u.id === 'usr-lhr-prn-1')).toBe(false);
  });

  it('5. supabaseSync parent filtering preserves local campus staff/student records and hashes without overwriting local users', async () => {
    const adminPassHash = await hashCredentialSecret('AdminSecret#1');
    const childPinHash = await hashCredentialSecret('4829');
    const siblingPinHash = await hashCredentialSecret('7391');

    const localAdmin = makeUser({
      id: 'user-root-admin',
      name: 'Root Admin',
      role: 'admin',
      schoolId: 'ADM001',
      passwordHash: adminPassHash,
      tenantId: DEFAULT_TENANT_ID,
    });
    const localChild = makeUser({
      id: 'stu-child-1',
      name: 'Zainab',
      role: 'student',
      schoolId: 'STU001',
      regNo: 'BLS-26-0001',
      pinHash: childPinHash,
      parentAccessPassword: 'PAR-ZAINAB-1',
      tenantId: DEFAULT_TENANT_ID,
    });
    const localOtherStudent = makeUser({
      id: 'stu-other-2',
      name: 'Hamza',
      role: 'student',
      schoolId: 'STU002',
      regNo: 'BLS-26-0002',
      pinHash: siblingPinHash,
      tenantId: DEFAULT_TENANT_ID,
    });
    const localParent = makeUser({
      id: 'par-1',
      name: 'Guardian Zainab',
      role: 'parent',
      schoolId: 'PAR001',
      studentIds: ['stu-child-1'],
      parentAccessPassword: 'PAR-GUARD-1',
      tenantId: DEFAULT_TENANT_ID,
    });

    reactiveStore.setCollection(
      'users',
      [localAdmin, localChild, localOtherStudent, localParent],
      DEFAULT_TENANT_ID
    );
    localStorage.setItem(
      'bls_user',
      JSON.stringify(sanitizeUser({ ...localParent, tenantId: DEFAULT_TENANT_ID }))
    );

    // Mock Supabase returning remote parent-filtered/stripped rows (plus another campus user row)
    const remoteRows = [
      {
        id: 'par-1',
        name: 'Guardian Zainab Updated',
        role: 'parent',
        school_id: 'PAR001',
        student_ids: ['stu-child-1'],
        status: 'active',
        tenant_id: DEFAULT_TENANT_ID,
        updated_at: '2026-12-15T10:00:00.000Z',
        password_hash: '',
        pin_hash: '',
        parent_access_password: '',
      },
      {
        id: 'stu-child-1',
        name: 'Zainab',
        role: 'student',
        school_id: 'STU001',
        reg_no: 'BLS-26-0001',
        status: 'active',
        tenant_id: DEFAULT_TENANT_ID,
        updated_at: '2026-12-15T10:00:00.000Z',
        pin_hash: '',
        parent_access_password: '',
      },
      {
        id: 'stu-other-2',
        name: 'Hamza',
        role: 'student',
        school_id: 'STU002',
        status: 'active',
        tenant_id: DEFAULT_TENANT_ID,
      },
    ];

    const queryBuilder: any = {
      select: vi.fn(() => queryBuilder),
      order: vi.fn(() => queryBuilder),
      eq: vi.fn(() => queryBuilder),
      gte: vi.fn(() => queryBuilder),
      range: vi.fn(async () => ({ data: remoteRows, error: null })),
    };
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      from: vi.fn(() => queryBuilder),
    } as any);

    const syncedUsers = await syncSingleResource<User>(
      'users',
      () => reactiveStore.getCollection<User>('users', DEFAULT_TENANT_ID),
      (items) => reactiveStore.setCollection('users', items, DEFAULT_TENANT_ID),
      DEFAULT_TENANT_ID
    );

    // Local admin and other student must NOT be wiped by parent sync
    expect(syncedUsers.find((u) => u.id === 'user-root-admin')?.passwordHash).toBe(adminPassHash);
    expect(syncedUsers.find((u) => u.id === 'stu-other-2')?.pinHash).toBe(siblingPinHash);

    // Parent and linked child keep their local hashes/parentAccessPassword even when remote stripped them
    const syncedChild = syncedUsers.find((u) => u.id === 'stu-child-1')!;
    const syncedParent = syncedUsers.find((u) => u.id === 'par-1')!;
    expect(syncedChild.pinHash).toBe(childPinHash);
    expect(syncedChild.parentAccessPassword).toBe('PAR-ZAINAB-1');
    expect(syncedParent.parentAccessPassword).toBe('PAR-GUARD-1');
    expect(syncedParent.name).toBe('Guardian Zainab Updated');
  });

  it('6. executeBulkUserImport returns usable issuedCredentials (4-digit PINs / passwords) that authenticate via loginUser', async () => {
    const validation = validateBulkUserRows({
      rows: [
        {
          rowNumber: 2,
          name: 'Saadullah Khan',
          role: 'student',
          className: 'Class 5 (A)',
          regNo: 'BLS-26-5001',
          fatherName: 'Tariq Khan',
          phone: '03017778899',
          whatsappPhone: '03017778899',
          email: '',
          discountType: 'None',
          monthlyFee: '2500',
          address: 'Esakhel',
          designation: '',
          cnic: '',
          bFormNumber: '38301-5556667-8',
          fatherCnic: '',
          monthlySalary: '',
          qualification: '',
          password: '',
          pin: '',
        },
        {
          rowNumber: 3,
          name: 'Ustad Farooq',
          role: 'teacher',
          className: 'Class 5 (A)',
          regNo: '',
          fatherName: '',
          phone: '03028889900',
          whatsappPhone: '03028889900',
          email: 'farooq@blsschool.edu.pk',
          discountType: '',
          monthlyFee: '',
          address: 'Esakhel',
          designation: 'Science Teacher',
          cnic: '',
          fatherCnic: '',
          monthlySalary: '35000',
          qualification: 'M.Sc',
          password: '',
          pin: '',
        },
      ],
      existingUsers: [],
      classes: [sampleClass],
      actorRole: 'admin',
    });

    const result = await executeBulkUserImport({
      validRows: validation.rows,
      existingUsers: [],
      classes: [sampleClass],
      actorName: 'Root Admin',
      actorRole: 'admin',
      tenantId: DEFAULT_TENANT_ID,
    });

    expect(result.created).toHaveLength(2);
    expect(result.failed).toHaveLength(0);
    expect(result.issuedCredentials).toHaveLength(2);

    const stuCred = result.issuedCredentials.find((c) => c.role === 'student')!;
    const tchCred = result.issuedCredentials.find((c) => c.role === 'teacher')!;

    expect(stuCred.issuedPin).toMatch(/^\d{4}$/);
    expect(stuCred.issuedPassword).toBeTruthy();
    expect(tchCred.issuedPassword).toBeTruthy();

    // Verify imported student authenticates via RegNo + issued 4-digit PIN
    const parentSession = await loginUser(stuCred.regNo || stuCred.schoolId, stuCred.issuedPin!);
    expect(parentSession.role).toBe('parent');

    // Verify imported teacher authenticates via schoolId + issued password
    const teacherSession = await loginUser(tchCred.schoolId, tchCred.issuedPassword!);
    expect(teacherSession.role).toBe('teacher');
    expect(teacherSession.schoolId).toBe(tchCred.schoolId);
  });

  it('7. UserProfileDrawer displays Configured status for sanitized flags and UserSecurityRbacModal defaults mustChangePassword=false with status badges', () => {
    const sanitizedTarget = sanitizeUser({
      ...makeUser({
        id: 'stu-drawer-1',
        name: 'Sanaullah',
        role: 'student',
        regNo: 'BLS-26-7777',
        passwordHash: 'pbkdf2$sha256$120000$salt$hash',
        pinHash: 'pbkdf2$sha256$120000$salt$pinhash',
        parentAccessPassword: 'PAR-7777',
        passwordUpdatedAt: '2026-12-01T10:00:00.000Z',
      }),
    });

    const drawerAdmin = makeUser({ id: 'adm-1', role: 'admin', name: 'Root Admin' });
    const { unmount } = render(
      React.createElement(
        AuthContext.Provider,
        { value: makeAuthContextValue(drawerAdmin) },
        React.createElement(UserProfileDrawer, {
          isOpen: true,
          onClose: () => {},
          user: sanitizedTarget,
          allUsers: [sanitizedTarget, drawerAdmin],
          classes: [sampleClass],
        })
      )
    );

    expect(screen.getByText(/Password: Configured/i)).toBeInTheDocument();
    expect(screen.getByText(/PIN: 4-Digit PIN Set/i)).toBeInTheDocument();
    expect(screen.getByText(/Parent Key: Configured/i)).toBeInTheDocument();
    unmount();

    // UserSecurityRbacModal defaults mustChangePassword=false and shows status badges
    render(
      React.createElement(UserSecurityRbacModal, {
        isOpen: true,
        onClose: () => {},
        targetUser: sanitizedTarget,
        actorName: 'Root Admin',
        actorRole: 'admin',
      })
    );

    fireEvent.click(screen.getByRole('tab', { name: /credential/i }));

    expect(screen.getByText(/Password: Already Configured/i)).toBeInTheDocument();
    expect(screen.getByText(/PIN: 4-Digit PIN Set/i)).toBeInTheDocument();
    expect(screen.getByText(/Parent Key: Configured/i)).toBeInTheDocument();

    const forceChangeCheckbox = screen.getByRole('checkbox', {
      name: /require user to change this password on their next login/i,
    }) as HTMLInputElement;
    expect(forceChangeCheckbox.checked).toBe(false);
  });

  it('8. executeApprovedRequestAction & ApprovalQueuePanel execute all approved actions cleanly without wiping credentials', async () => {
    const stuPassHash = await hashCredentialSecret('StuPass#88');
    const stuPinHash = await hashCredentialSecret('4829');
    const tchPassHash = await hashCredentialSecret('TchPass#88');

    const student = makeUser({
      id: 'stu-apr-1',
      name: 'Noman Ali',
      role: 'student',
      schoolId: 'STU801',
      regNo: 'BLS-26-8001',
      discountType: 'None',
      monthlyFee: 3000,
      passwordHash: stuPassHash,
      pinHash: stuPinHash,
      parentAccessPassword: 'PAR-NOMAN-1',
    });
    const teacher = makeUser({
      id: 'tch-apr-1',
      name: 'Sir Kamran',
      role: 'teacher',
      schoolId: 'TCH801',
      monthlySalary: 32000,
      passwordHash: tchPassHash,
    });
    reactiveStore.setCollection('users', [student, teacher], DEFAULT_TENANT_ID);

    // 8a. fee_concession_change via ApprovalQueuePanel UI
    const feeReq = submitApprovalRequest({
      actionType: 'fee_concession_change',
      targetUserId: student.id,
      targetUserName: student.name,
      requestedBy: 'Accountant Desk',
      requestedById: 'acc-1',
      requestedByRole: 'accountant',
      reason: 'Sibling 40% concession approved',
      payload: { discountType: 'Sibling 40%', monthlyFee: 1800 },
      tenantId: DEFAULT_TENANT_ID,
    });

    const onApprovedAction = vi.fn();
    render(
      React.createElement(ApprovalQueuePanel, {
        currentUser: {
          id: 'prn-1',
          name: 'Principal Khan',
          role: 'principal',
          tenantId: DEFAULT_TENANT_ID,
        },
        tenantId: DEFAULT_TENANT_ID,
        onApprovedAction,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: /^approve$/i }));
    await waitFor(() => {
      expect(onApprovedAction).toHaveBeenCalledTimes(1);
    });

    let updatedStudent = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === student.id)!;
    expect(updatedStudent.discountType).toBe('Sibling 40%');
    expect(updatedStudent.monthlyFee).toBe(1800);
    expect(updatedStudent.passwordHash).toBe(stuPassHash);
    expect(updatedStudent.pinHash).toBe(stuPinHash);
    expect(updatedStudent.parentAccessPassword).toBe('PAR-NOMAN-1');

    // Duplicate direct execution guard blocks re-executing already approved/executed request
    const dupResult = executeApprovedRequestAction(feeReq, DEFAULT_TENANT_ID);
    expect(dupResult.executed).toBe(false);

    // 8b. salary_change & permission_escalation on teacher
    const salReq = submitApprovalRequest({
      actionType: 'salary_change',
      targetUserId: teacher.id,
      targetUserName: teacher.name,
      requestedBy: 'Accountant Desk',
      requestedById: 'acc-1',
      requestedByRole: 'accountant',
      reason: 'Annual increment',
      payload: { monthlySalary: 42000 },
      tenantId: DEFAULT_TENANT_ID,
    });
    reviewApprovalRequest({
      requestId: salReq.id,
      decision: 'approved',
      reviewerName: 'Root Admin',
      reviewerRole: 'admin',
      reviewerId: 'adm-1',
      tenantId: DEFAULT_TENANT_ID,
    });

    const permReq = submitApprovalRequest({
      actionType: 'permission_escalation',
      targetUserId: teacher.id,
      targetUserName: teacher.name,
      requestedBy: 'Principal Khan',
      requestedById: 'prn-1',
      requestedByRole: 'principal',
      reason: 'Allow attendance unlock',
      payload: { permissions: ['attendance.unlock', 'invalid.perm'] },
      tenantId: DEFAULT_TENANT_ID,
    });
    reviewApprovalRequest({
      requestId: permReq.id,
      decision: 'approved',
      reviewerName: 'Root Admin',
      reviewerRole: 'admin',
      reviewerId: 'adm-1',
      tenantId: DEFAULT_TENANT_ID,
    });

    let updatedTeacher = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === teacher.id)!;
    expect(updatedTeacher.monthlySalary).toBe(42000);
    expect(getEffectivePermissions(updatedTeacher)).toContain('attendance.unlock');
    expect(getEffectivePermissions(updatedTeacher)).not.toContain('invalid.perm' as any);
    expect(updatedTeacher.passwordHash).toBe(tchPassHash);

    // 8c. student_strike_off & user_archive preserve credentials
    const strikeReq = submitApprovalRequest({
      actionType: 'student_strike_off',
      targetUserId: student.id,
      targetUserName: student.name,
      requestedBy: 'Principal Khan',
      requestedById: 'prn-1',
      requestedByRole: 'principal',
      reason: 'Long absence',
      payload: { lifecycleStatus: 'Struck Off' },
      tenantId: DEFAULT_TENANT_ID,
    });
    reviewApprovalRequest({
      requestId: strikeReq.id,
      decision: 'approved',
      reviewerName: 'Root Admin',
      reviewerRole: 'admin',
      reviewerId: 'adm-1',
      tenantId: DEFAULT_TENANT_ID,
    });

    updatedStudent = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === student.id)!;
    expect(updatedStudent.studentLifecycleStatus).toBe('Struck Off');
    expect(updatedStudent.status).toBe('inactive');
    expect(updatedStudent.passwordHash).toBe(stuPassHash);
    expect(updatedStudent.pinHash).toBe(stuPinHash);
    expect(updatedStudent.parentAccessPassword).toBe('PAR-NOMAN-1');

    const archReq = submitApprovalRequest({
      actionType: 'user_archive',
      targetUserId: teacher.id,
      targetUserName: teacher.name,
      requestedBy: 'Principal Khan',
      requestedById: 'prn-1',
      requestedByRole: 'principal',
      reason: 'Resigned',
      payload: {},
      tenantId: DEFAULT_TENANT_ID,
    });
    reviewApprovalRequest({
      requestId: archReq.id,
      decision: 'approved',
      reviewerName: 'Root Admin',
      reviewerRole: 'admin',
      reviewerId: 'adm-1',
      tenantId: DEFAULT_TENANT_ID,
    });

    updatedTeacher = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === teacher.id)!;
    expect(updatedTeacher.isArchived).toBe(true);
    expect(updatedTeacher.status).toBe('inactive');
    expect(updatedTeacher.archivedBy).toBe('Root Admin');
    expect(updatedTeacher.passwordHash).toBe(tchPassHash);
  });

  it('9. AuthContext handleUserChange preserves parent regNo, merged sibling studentIds & tenantId, and RBAC fails closed on forged/revoked sessions', async () => {
    const stu1 = makeUser({
      id: 'stu-sib-a',
      name: 'Child A',
      role: 'student',
      regNo: 'BLS-26-0011',
      studentLifecycleStatus: 'Active',
      tenantId: DEFAULT_TENANT_ID,
    });
    const stu2 = makeUser({
      id: 'stu-sib-b',
      name: 'Child B',
      role: 'student',
      regNo: 'BLS-26-0012',
      studentLifecycleStatus: 'Active',
      tenantId: DEFAULT_TENANT_ID,
    });
    const parentInStore = makeUser({
      id: 'par-sib-main',
      name: 'Guardian Main',
      role: 'parent',
      schoolId: 'PAR900',
      studentIds: [stu1.id],
      tenantId: '',
      passwordHash: 'pbkdf2$sha256$120000$s$h',
    });
    reactiveStore.setCollection('users', [stu1, stu2, parentInStore], DEFAULT_TENANT_ID);

    // Active parent session carries virtual regNo + discovered sibling stu2
    const activeParentSession: User = {
      ...sanitizeUser(parentInStore),
      regNo: 'BLS-26-0011',
      studentIds: [stu1.id, stu2.id],
      tenantId: DEFAULT_TENANT_ID,
    };
    const token = createSealedSessionToken(activeParentSession, Date.now() + 60_000, 5000);
    localStorage.setItem('bls_user', JSON.stringify(activeParentSession));
    localStorage.setItem('bls_session', token);

    function SessionProbe() {
      const { user, isLoading } = useAuth();
      if (isLoading) return React.createElement('div', null, 'loading');
      return React.createElement(
        'div',
        { 'data-testid': 'session-probe' },
        JSON.stringify({
          regNo: user?.regNo,
          studentIds: user?.studentIds,
          tenantId: user?.tenantId,
          hasPassword: (user as User & { hasPassword?: boolean })?.hasPassword,
        })
      );
    }

    render(React.createElement(AuthProvider, null, React.createElement(SessionProbe)));

    await waitFor(() => {
      const el = screen.getByTestId('session-probe');
      const parsed = JSON.parse(el.textContent || '{}');
      expect(parsed.regNo).toBe('BLS-26-0011');
      expect(parsed.studentIds).toEqual(expect.arrayContaining([stu1.id, stu2.id]));
      expect(parsed.tenantId).toBe(DEFAULT_TENANT_ID);
      expect(parsed.hasPassword).toBe(true);
    });

    // Trigger EVENTS.USER_CHANGE and verify virtual regNo & sibling studentIds do NOT vanish
    dispatchCustomEvent(EVENTS.USER_CHANGE);
    await waitFor(() => {
      const parsed = JSON.parse(screen.getByTestId('session-probe').textContent || '{}');
      expect(parsed.regNo).toBe('BLS-26-0011');
      expect(parsed.studentIds).toEqual(expect.arrayContaining([stu1.id, stu2.id]));
    });

    // RBAC fails closed when bls_session is forged or revoked via sessionRevokedBefore
    const adminUser = makeUser({ id: 'adm-rbac', role: 'admin', tenantId: DEFAULT_TENANT_ID });
    reactiveStore.setCollection('users', [adminUser], DEFAULT_TENANT_ID);
    const validTok = createSealedSessionToken(adminUser, Date.now() + 60_000, 1000);
    localStorage.setItem('bls_user', JSON.stringify(adminUser));
    localStorage.setItem('bls_session', validTok);
    expect(assertActiveRoleOrHeadless(['admin'], 'test_valid')?.id).toBe('adm-rbac');

    // Forged token
    localStorage.setItem('bls_session', btoa('forged-unsealed-token'));
    expect(() => assertActiveRoleOrHeadless(['admin'], 'test_forged')).toThrow(/Permission denied/i);
    expect(() => assertActivePermission('users.create', 'test_forged')).toThrow(
      /Permission denied/i
    );

    // Revoked session via sessionRevokedBefore
    localStorage.setItem('bls_session', validTok);
    const cutoff = revokeAllUserSessions(adminUser.id, 'SuperAdmin', DEFAULT_TENANT_ID);
    reactiveStore.setCollection(
      'users',
      [{ ...adminUser, sessionRevokedBefore: cutoff }],
      DEFAULT_TENANT_ID
    );
    expect(() => assertActiveRoleOrHeadless(['admin'], 'test_revoked')).toThrow(/revoked/i);
  });

  it('10. AdminSettings Backup Export/Restore preserves approvals, ERP caches & credentials while rejecting superadmin tampering and empty Root Admin overwrite', async () => {
    const rootHash = await hashCredentialSecret('RootSecure#2026');
    const teacherHash = await hashCredentialSecret('TeacherSecure#2026');
    const teacherPinHash = await hashCredentialSecret('4829');

    const rootAdmin = makeUser({
      id: 'user-root-admin',
      name: 'Root Admin',
      role: 'admin',
      schoolId: 'ADM001',
      passwordHash: rootHash,
      tenantId: DEFAULT_TENANT_ID,
    });
    const teacher = makeUser({
      id: 'tch-bak-1',
      name: 'Teacher Backup',
      role: 'teacher',
      schoolId: 'TCH001',
      passwordHash: teacherHash,
      pinHash: teacherPinHash,
      parentAccessPassword: 'PAR-BAK-1',
      tenantId: DEFAULT_TENANT_ID,
    });
    reactiveStore.setCollection('users', [rootAdmin, teacher], DEFAULT_TENANT_ID);

    submitApprovalRequest({
      actionType: 'salary_change',
      targetUserId: teacher.id,
      targetUserName: teacher.name,
      requestedBy: 'Accountant',
      requestedByRole: 'accountant',
      reason: 'Backup test request',
      payload: { monthlySalary: 45000 },
      tenantId: DEFAULT_TENANT_ID,
    });
    localStorage.setItem(
      `bls_erp_cache_${DEFAULT_TENANT_ID}`,
      JSON.stringify({ accounts: [{ id: 'acc-1000', code: '1000', name: 'Cash' }] })
    );

    const backup = buildTenantBackupSnapshot({
      tenantId: DEFAULT_TENANT_ID,
      institution: 'BLS Esakhel',
      metadata: {
        schoolName: 'BLS Esakhel',
        schoolCode: 'BLS-ESAKHEL-01',
        address: 'Esakhel',
        phone: '+923001234567',
        academicYear: '2026-2027',
        logoUrl: '/assets/logo.png',
      },
    });

    expect(backup.extraCaches[`bls_user_approvals_v1_${DEFAULT_TENANT_ID}`]).toHaveLength(1);
    expect(backup.extraCaches[`bls_erp_cache_${DEFAULT_TENANT_ID}`]).toBeDefined();

    // 10a. Reject tampering role: 'superadmin' into a campus tenant
    const tamperedSuperAdminBackup = structuredClone(backup);
    tamperedSuperAdminBackup.resources.users.push({
      id: 'evil-sup',
      name: 'Tampered SuperAdmin',
      role: 'superadmin',
      tenantId: DEFAULT_TENANT_ID,
    });
    await expect(
      validateAndRestoreTenantBackup(tamperedSuperAdminBackup, DEFAULT_TENANT_ID)
    ).rejects.toThrow(/superadmin role cannot be restored/i);

    // 10b. Reject empty destructive overwrite of user-root-admin credentials
    const emptyRootCredsBackup = structuredClone(backup);
    emptyRootCredsBackup.resources.users = emptyRootCredsBackup.resources.users.map((u: User) =>
      u.id === 'user-root-admin' ? { ...u, password: '', passwordHash: '' } : u
    );
    await expect(
      validateAndRestoreTenantBackup(emptyRootCredsBackup, DEFAULT_TENANT_ID)
    ).rejects.toThrow(/lacks password and credential hash/i);

    // 10c. Preserve existing credentials on normal user rows when backup omits hashes, and restore extraCaches
    const hashlessTeacherBackup = structuredClone(backup);
    hashlessTeacherBackup.resources.users = hashlessTeacherBackup.resources.users.map((u: User) =>
      u.id === teacher.id
        ? { ...u, name: 'Teacher Restored', password: '', passwordHash: '', pin: '', pinHash: '', parentAccessPassword: '' }
        : u
    );
    localStorage.removeItem(`bls_user_approvals_v1_${DEFAULT_TENANT_ID}`);
    localStorage.removeItem(`bls_erp_cache_${DEFAULT_TENANT_ID}`);

    await validateAndRestoreTenantBackup(hashlessTeacherBackup, DEFAULT_TENANT_ID);

    const restoredTeacher = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === teacher.id)!;
    expect(restoredTeacher.name).toBe('Teacher Restored');
    expect(restoredTeacher.passwordHash).toBe(teacherHash);
    expect(restoredTeacher.pinHash).toBe(teacherPinHash);
    expect(restoredTeacher.parentAccessPassword).toBe('PAR-BAK-1');

    expect(listApprovalRequests(DEFAULT_TENANT_ID)).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(`bls_erp_cache_${DEFAULT_TENANT_ID}`) || '{}')).toEqual({
      accounts: [{ id: 'acc-1000', code: '1000', name: 'Cash' }],
    });
  });
});
