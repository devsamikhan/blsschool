import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { User, UserPermissionKey } from '@/types';
import * as apiModule from '@/lib/api';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  hashCredentialSecret,
  isHashedCredential,
  timingSafeEqual,
  validatePasswordStrength,
  verifyCredentialSecret,
} from '@/lib/security/credentialCrypto';
import {
  ALL_PERMISSION_DEFINITIONS,
  DEFAULT_ROLE_PERMISSIONS,
  detectCurrentDeviceInfo,
  getEffectivePermissions,
  getUserTrackedSessions,
  hasUserPermission,
  listApprovalRequests,
  recordUserSessionLogin,
  reviewApprovalRequest,
  revokeAllUserSessions,
  submitApprovalRequest,
} from '@/lib/security/rbacEngine';
import { ApprovalQueuePanel } from '@/components/admin/ApprovalQueuePanel';
import { ForcePasswordChangeModal } from '@/components/auth/ForcePasswordChangeModal';
import { UserSecurityRbacModal } from '@/components/admin/UserSecurityRbacModal';

describe('Phase 3: Salted Credential Crypto', () => {
  it('hashes credentials into canonical pbkdf2$sha256$<iterations>$<salt>$<derived> format with unique salts', async () => {
    const hash1 = await hashCredentialSecret('CampusSecure#2026');
    const hash2 = await hashCredentialSecret('CampusSecure#2026');

    expect(isHashedCredential(hash1)).toBe(true);
    expect(isHashedCredential(hash2)).toBe(true);
    expect(hash1).not.toBe(hash2);

    const parts = hash1.split('$');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('pbkdf2');
    expect(parts[1]).toBe('sha256');
    expect(Number(parts[2])).toBeGreaterThanOrEqual(10_000);
    expect(parts[3]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[4]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects empty secret in hashCredentialSecret and invalid formats in isHashedCredential', async () => {
    await expect(hashCredentialSecret('')).rejects.toThrow();

    expect(isHashedCredential(null)).toBe(false);
    expect(isHashedCredential(undefined)).toBe(false);
    expect(isHashedCredential('welcome123')).toBe(false);
    expect(isHashedCredential('pbkdf2$sha256$500$abcd$ef01')).toBe(false);
    expect(isHashedCredential('sha256$10000$abcd$ef01')).toBe(false);
  });

  it('verifies hashed credentials with constant-time comparison and needsRehash=false', async () => {
    const storedHash = await hashCredentialSecret('MyStrongPass99');

    const ok = await verifyCredentialSecret('MyStrongPass99', storedHash, 'welcome123');
    expect(ok).toEqual({ matched: true, needsRehash: false });

    const wrong = await verifyCredentialSecret('WrongPass99', storedHash, 'WrongPass99');
    expect(wrong).toEqual({ matched: false, needsRehash: false });

    const emptyCandidate = await verifyCredentialSecret('', storedHash, 'welcome123');
    expect(emptyCandidate).toEqual({ matched: false, needsRehash: false });
  });

  it('falls back to legacyPlaintext when no hash is stored and flags needsRehash=true', async () => {
    const legacyMatch = await verifyCredentialSecret('welcome123', '', 'welcome123');
    expect(legacyMatch).toEqual({ matched: true, needsRehash: true });

    const legacyAdminMatch = await verifyCredentialSecret('superadmin123', null, 'superadmin123');
    expect(legacyAdminMatch).toEqual({ matched: true, needsRehash: true });

    const legacyPinMatch = await verifyCredentialSecret('4829', undefined, '4829');
    expect(legacyPinMatch).toEqual({ matched: true, needsRehash: true });

    const legacyMismatch = await verifyCredentialSecret('wrong', '', 'welcome123');
    expect(legacyMismatch).toEqual({ matched: false, needsRehash: false });
  });

  it('produces identical PBKDF2-SHA256 hashes under the pure-JS fallback when crypto.subtle is unavailable', async () => {
    const webCryptoHash = await hashCredentialSecret('CrossEnvTest!42');
    const originalCrypto = globalThis.crypto;

    // Simulate an environment where crypto.subtle is completely absent
    vi.stubGlobal('crypto', {
      getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto),
      subtle: undefined,
    });

    try {
      const verifiedByPureJs = await verifyCredentialSecret('CrossEnvTest!42', webCryptoHash);
      expect(verifiedByPureJs).toEqual({ matched: true, needsRehash: false });

      const pureJsHash = await hashCredentialSecret('PureJsPin99');
      expect(isHashedCredential(pureJsHash)).toBe(true);

      vi.unstubAllGlobals();
      const verifiedByWebCrypto = await verifyCredentialSecret('PureJsPin99', pureJsHash);
      expect(verifiedByWebCrypto).toEqual({ matched: true, needsRehash: false });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20000);

  it('performs constant-time comparison across equal, unequal, and differing length strings', () => {
    expect(timingSafeEqual('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqual('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
  });

  it('validates password and PIN strength rules', () => {
    expect(validatePasswordStrength('12345', 'password').valid).toBe(false);
    expect(validatePasswordStrength('   abc   ', 'password').valid).toBe(false);
    expect(validatePasswordStrength('welcome123', 'password').valid).toBe(false);
    expect(validatePasswordStrength('Welcome123', 'password').valid).toBe(false);
    expect(validatePasswordStrength('BlsStaff@2026', 'password')).toEqual({ valid: true });

    expect(validatePasswordStrength('0000', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('1234', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('1111', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('0001', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('123', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('1234567', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('12ab', 'pin').valid).toBe(false);
    expect(validatePasswordStrength('4829', 'pin')).toEqual({ valid: true });
    expect(validatePasswordStrength('593820', 'pin')).toEqual({ valid: true });
  });
});

describe('Phase 3: RBAC Permissions, Session Revocation & Maker-Checker Queue', () => {
  const TEST_TENANT = 'bls-test-phase3';

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defines all 12 permission keys across 3 groups and enforces role defaults', () => {
    const expectedKeys: UserPermissionKey[] = [
      'users.view',
      'users.create',
      'users.edit',
      'users.archive',
      'users.reset_credentials',
      'users.manage_permissions',
      'fees.collect',
      'fees.waive',
      'salary.disburse',
      'attendance.unlock',
      'reports.export',
      'approvals.review',
    ];
    const definedKeys = ALL_PERMISSION_DEFINITIONS.map((d) => d.key);
    expect(definedKeys).toHaveLength(12);
    for (const key of expectedKeys) {
      expect(definedKeys).toContain(key);
    }

    expect(getEffectivePermissions({ role: 'admin' })).toHaveLength(12);
    expect(getEffectivePermissions({ role: 'superadmin' })).toHaveLength(12);
    expect(getEffectivePermissions({ role: 'principal' })).toEqual(DEFAULT_ROLE_PERMISSIONS.principal);
    expect(getEffectivePermissions({ role: 'accountant' })).toEqual(DEFAULT_ROLE_PERMISSIONS.accountant);
    expect(getEffectivePermissions({ role: 'teacher' })).toEqual(['users.view', 'reports.export']);
    expect(getEffectivePermissions({ role: 'parent' })).toEqual([]);
    expect(getEffectivePermissions({ role: 'student' })).toEqual([]);
    expect(getEffectivePermissions(null)).toEqual([]);
  });

  it('supports per-user custom permission overrides while safeguarding admin/superadmin', () => {
    const customTeacher: Pick<User, 'role' | 'permissions'> = {
      role: 'teacher',
      permissions: ['users.view', 'fees.collect'],
    };
    expect(hasUserPermission(customTeacher, 'fees.collect')).toBe(true);
    expect(hasUserPermission(customTeacher, 'reports.export')).toBe(false);

    const restrictedTeacher: Pick<User, 'role' | 'permissions'> = {
      role: 'teacher',
      permissions: [],
    };
    expect(getEffectivePermissions(restrictedTeacher)).toEqual([]);

    const adminWithEmptyOverride: Pick<User, 'role' | 'permissions'> = {
      role: 'admin',
      permissions: [],
    };
    expect(hasUserPermission(adminWithEmptyOverride, 'users.manage_permissions')).toBe(true);
  });

  it('tracks login sessions per device and invalidates sessions prior to sessionRevokedBefore', () => {
    const device = detectCurrentDeviceInfo();
    expect(['windows', 'android', 'web']).toContain(device.platform);
    expect(device.deviceLabel.length).toBeGreaterThan(0);

    const t1 = 1_700_000_000_000;
    const t2 = 1_700_000_005_000;
    recordUserSessionLogin('teacher-1', t1, TEST_TENANT);
    recordUserSessionLogin('teacher-1', t2, TEST_TENANT);

    const activeSessions = getUserTrackedSessions('teacher-1', 0, TEST_TENANT);
    expect(activeSessions).toHaveLength(2);
    expect(activeSessions.every((s) => !s.revoked)).toBe(true);

    const cutoff = revokeAllUserSessions('teacher-1', 'Root Admin', TEST_TENANT);
    expect(cutoff).toBeGreaterThan(t2);

    const revokedSessions = getUserTrackedSessions('teacher-1', cutoff, TEST_TENANT);
    expect(revokedSessions).toHaveLength(2);
    expect(revokedSessions.every((s) => s.revoked === true)).toBe(true);

    // New login after cutoff remains active
    const t3 = cutoff + 1000;
    recordUserSessionLogin('teacher-1', t3, TEST_TENANT);
    const mixedSessions = getUserTrackedSessions('teacher-1', cutoff, TEST_TENANT);
    expect(mixedSessions[0].issuedAt).toBe(t3);
    expect(mixedSessions[0].revoked).toBe(false);
    expect(mixedSessions[1].revoked).toBe(true);
  });

  it('submits Maker-Checker requests and restricts approval/rejection to Admin, Principal, or SuperAdmin', () => {
    reactiveStore.setCollection(
      'users',
      [
        {
          id: 'stu-101',
          name: 'Ali Raza',
          role: 'student',
          schoolId: 'STU101',
          regNo: '2026-5A-101',
          password: '',
          email: '',
          phone: '+923001234567',
          whatsappPhone: '+923001234567',
          address: 'Esakhel',
          classId: 'cls-5a',
          subjects: [],
          profilePic: '',
          status: 'active',
          tenantId: TEST_TENANT,
          createdAt: '2026-01-01T00:00:00.000Z',
        } as User,
      ],
      TEST_TENANT
    );
    const created = submitApprovalRequest({
      actionType: 'fee_concession_change',
      targetUserId: 'stu-101',
      targetUserName: 'Ali Raza',
      requestedBy: 'Bilal Accountant',
      requestedById: 'acc-1',
      requestedByRole: 'accountant',
      reason: 'Orphan 50% policy verification',
      payload: { discountType: 'Orphan 50%' },
      tenantId: TEST_TENANT,
    });

    expect(created.status).toBe('pending');
    expect(listApprovalRequests(TEST_TENANT)).toHaveLength(1);

    expect(() =>
      reviewApprovalRequest({
        requestId: created.id,
        decision: 'approved',
        reviewerName: 'Teacher Sara',
        reviewerRole: 'teacher',
        tenantId: TEST_TENANT,
      })
    ).toThrow(/not authorized/i);

    expect(() =>
      reviewApprovalRequest({
        requestId: created.id,
        decision: 'approved',
        reviewerName: 'Bilal Accountant',
        reviewerRole: 'accountant',
        tenantId: TEST_TENANT,
      })
    ).toThrow(/not authorized/i);

    const approved = reviewApprovalRequest({
      requestId: created.id,
      decision: 'approved',
      reviewerName: 'Campus Principal',
      reviewerRole: 'principal',
      reviewNote: 'Verified documents',
      tenantId: TEST_TENANT,
    });

    expect(approved.status).toBe('approved');
    expect(approved.reviewedBy).toBe('Campus Principal');
    expect(approved.reviewNote).toBe('Verified documents');

    expect(() =>
      reviewApprovalRequest({
        requestId: created.id,
        decision: 'rejected',
        reviewerName: 'Root Admin',
        reviewerRole: 'admin',
        tenantId: TEST_TENANT,
      })
    ).toThrow(/already approved/i);
  });
});

describe('Phase 3: Security & RBAC UI Components', () => {
  const sampleTeacher: User = {
    id: 'usr-teacher-99',
    name: 'Ustad Tariq',
    role: 'teacher',
    schoolId: 'TCH099',
    password: '',
    email: 'tariq@blsschool.edu',
    phone: '+923001234567',
    whatsappPhone: '+923001234567',
    address: 'Esakhel',
    classId: 'cls-1',
    subjects: ['Math'],
    profilePic: '',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    mustChangePassword: true,
    tenantId: 'bls-ui-test',
  };

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders ForcePasswordChangeModal when mustChangePassword=true and saves PBKDF2 hash via changeOwnPassword', async () => {
    const changeSpy = vi
      .spyOn(apiModule, 'changeOwnPassword')
      .mockImplementation(async (_id, newPassword) => {
        expect(newPassword).toBe('TariqSecure#99');
        return {
          ...sampleTeacher,
          password: '',
          passwordHash: 'pbkdf2$100000$salt$hash',
          mustChangePassword: false,
          sessionRevokedBefore: Date.now(),
        };
      });
    vi.spyOn(apiModule, 'recordActivityLog').mockResolvedValue({} as never);
    const onPasswordUpdated = vi.fn();

    render(
      React.createElement(ForcePasswordChangeModal, {
        isOpen: true,
        user: sampleTeacher,
        onPasswordUpdated,
      })
    );

    expect(screen.getByText('Personal Password Required')).toBeInTheDocument();

    const newPwdInput = screen.getByLabelText('New Personal Password');
    const confirmPwdInput = screen.getByLabelText('Confirm Personal Password');
    const submitBtn = screen.getByRole('button', { name: /save personal password/i });

    expect(submitBtn).toBeDisabled();

    fireEvent.change(newPwdInput, { target: { value: 'welcome123' } });
    fireEvent.change(confirmPwdInput, { target: { value: 'welcome123' } });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(newPwdInput, { target: { value: 'TariqSecure#99' } });
    fireEvent.change(confirmPwdInput, { target: { value: 'TariqSecure#99' } });
    expect(submitBtn).not.toBeDisabled();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(changeSpy).toHaveBeenCalledTimes(1);
    });

    const [updatedId, updatedPassword] = changeSpy.mock.calls[0];
    expect(updatedId).toBe(sampleTeacher.id);
    expect(updatedPassword).toBe('TariqSecure#99');
    expect(onPasswordUpdated).toHaveBeenCalledTimes(1);
  });

  it('renders ApprovalQueuePanel and lets Principal approve a pending request', async () => {
    reactiveStore.setCollection(
      'users',
      [
        {
          ...sampleTeacher,
          id: 'usr-old-1',
          name: 'Former Clerk',
          role: 'accountant',
          schoolId: 'ACC099',
          tenantId: 'bls-ui-test',
        },
      ],
      'bls-ui-test'
    );
    submitApprovalRequest({
      actionType: 'user_archive',
      targetUserId: 'usr-old-1',
      targetUserName: 'Former Clerk',
      requestedBy: 'Admin Assistant',
      requestedByRole: 'accountant',
      reason: 'Resigned end of term',
      payload: {},
      tenantId: 'bls-ui-test',
    });

    render(
      React.createElement(ApprovalQueuePanel, {
        currentUser: {
          id: 'pri-1',
          name: 'Principal Khan',
          role: 'principal',
          tenantId: 'bls-ui-test',
        },
        tenantId: 'bls-ui-test',
      })
    );

    expect(screen.getByText('Former Clerk')).toBeInTheDocument();
    const noteInput = screen.getByLabelText('Review note for Former Clerk');
    fireEvent.change(noteInput, { target: { value: 'Clearance verified' } });
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm approval/i }));

    await waitFor(() => {
      expect(screen.getByText('No pending approval requests')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /history \(1\)/i }));
    expect(screen.getByText('Former Clerk')).toBeInTheDocument();
    expect(screen.getByText(/Clearance verified/)).toBeInTheDocument();
  });

  it('renders UserSecurityRbacModal tabs and revokes all active sessions', async () => {
    recordUserSessionLogin(sampleTeacher.id, Date.now() - 5000, sampleTeacher.tenantId);

    const updateSpy = vi
      .spyOn(apiModule, 'updateUser')
      .mockImplementation(async (_id, patch) => ({ ...sampleTeacher, ...patch }));
    vi.spyOn(apiModule, 'recordActivityLog').mockResolvedValue({} as never);

    render(
      React.createElement(UserSecurityRbacModal, {
        isOpen: true,
        onClose: () => {},
        targetUser: sampleTeacher,
        actorName: 'Root Admin',
        actorRole: 'admin',
      })
    );

    expect(screen.getByText('Permissions Matrix')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /devices & force logout/i }));

    const revokeBtn = screen.getByRole('button', {
      name: /revoke all active sessions/i,
    });
    fireEvent.click(revokeBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        sampleTeacher.id,
        expect.objectContaining({ sessionRevokedBefore: expect.any(Number) })
      );
    });
    expect(screen.getByText('Revoked')).toBeInTheDocument();
  });
});
