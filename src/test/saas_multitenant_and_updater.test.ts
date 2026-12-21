import { describe, it, expect, beforeEach } from 'vitest';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  DEFAULT_TENANT_ID,
  DEFAULT_SCHOOL_CODE,
  normalizeTenantId,
  setActiveTenantId,
  getActiveTenantId,
  setImpersonatedTenantId,
  getImpersonatedTenantId,
  assertTenantIsolation,
  hasModuleEnabled,
  onboardNewSchool,
} from '@/lib/saas/tenantManager';
import { loginUser, getAllUsers, createUser } from '@/lib/api';
import {
  compareSemver,
  versionToBuildNumber,
  getUpdateChannel,
  setUpdateChannel,
} from '@/lib/updater/updateService';
import { SaaSTenant } from '@/types';

describe('Multi-Tenant SaaS Control Plane, SuperAdmin & OTA Updater', () => {
  beforeEach(() => {
    localStorage.clear();
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
  });

  it('normalizes legacy default school code BLS-ESAKHEL-01 to canonical bls-esakhel-main', () => {
    expect(DEFAULT_TENANT_ID).toBe('bls-esakhel-main');
    expect(DEFAULT_SCHOOL_CODE).toBe('BLS-ESAKHEL-01');
    expect(normalizeTenantId('BLS-ESAKHEL-01')).toBe('bls-esakhel-main');
    expect(normalizeTenantId('')).toBe('bls-esakhel-main');
    expect(normalizeTenantId(undefined)).toBe('bls-esakhel-main');
    expect(normalizeTenantId('al-noor-campus')).toBe('al-noor-campus');
  });

  it('enforces strict tenant isolation for secondary tenants while keeping default campus backwards compatible', () => {
    expect(assertTenantIsolation(undefined, DEFAULT_TENANT_ID)).toBe(true);
    expect(assertTenantIsolation('bls-esakhel-main', DEFAULT_TENANT_ID)).toBe(true);
    expect(assertTenantIsolation(undefined, 'campus-b')).toBe(false);
    expect(assertTenantIsolation('bls-esakhel-main', 'campus-b')).toBe(false);
    expect(assertTenantIsolation('campus-b', 'campus-b')).toBe(true);
  });

  it('authenticates platform superadmin SUP001 and supports campus onboarding with isolated Root Admin', async () => {
    const superAdmin = await loginUser('SUP001', 'superadmin123');
    expect(superAdmin.role).toBe('superadmin');
    expect(superAdmin.schoolId).toBe('SUP001');

    const { tenant, adminUser } = await onboardNewSchool({
      schoolName: 'Al-Noor Public School',
      schoolCode: 'ALNOOR-02',
      planId: 'finance_pro',
      adminName: 'Principal Tariq',
      adminEmail: 'admin@alnoor.edu.pk',
      adminPassword: 'Password@123',
      address: 'Mianwali Road',
      phone: '+92 301 1112233',
      academicYear: '2026-2027',
    });

    expect(tenant.id).toBeTruthy();
    expect(tenant.schoolCode).toBe('ALNOOR-02');
    expect(adminUser.role).toBe('admin');
    expect(adminUser.tenantId).toBe(tenant.id);

    // Impersonate newly created tenant as active SuperAdmin and verify its users are strictly isolated
    localStorage.setItem('bls_user', JSON.stringify(superAdmin));
    setImpersonatedTenantId(tenant.id);
    expect(getImpersonatedTenantId()).toBe(tenant.id);
    expect(getActiveTenantId()).toBe(tenant.id);

    reactiveStore.mutate('classes', 'INSERT', {
      id: 'cls-alnoor-1',
      name: '1st',
      section: 'A',
      maxStudents: 35,
      subjects: ['English', 'Math'],
      createdAt: new Date().toISOString(),
    });

    const tenantUsers = await getAllUsers();
    expect(tenantUsers.some((u) => u.email === 'admin@alnoor.edu.pk')).toBe(true);
    expect(tenantUsers.some((u) => u.email === 'admin@blsschool.edu.pk')).toBe(false);

    // Prevent creating a second root admin inside the same tenant
    await expect(
      createUser({
        name: 'Second Admin',
        role: 'admin',
        schoolId: 'ADM999',
        password: 'pass',
        email: 'second@alnoor.edu.pk',
        phone: '+92 300 0000002',
        address: 'Campus B',
        classId: '',
        subjects: [],
        profilePic: '',
        status: 'active',
        createdAt: new Date().toISOString(),
      })
    ).rejects.toThrow();

    // Exit impersonation back to default campus — secondary class must not leak here
    setImpersonatedTenantId(null);
    setActiveTenantId(DEFAULT_TENANT_ID);
    const defaultClasses = reactiveStore.getCollection('classes');
    expect(defaultClasses.some((c: any) => c.id === 'cls-alnoor-1')).toBe(false);
  });

  it('enforces per-tenant SaaS module feature flags cleanly', () => {
    const restrictedTenant: SaaSTenant = {
      id: 'campus-basic',
      schoolCode: 'BASIC-01',
      schoolName: 'Basic School',
      academicYear: '2026-2027',
      planId: 'campus_offline',
      status: 'active',
      cloudSyncMode: 'lan_only',
      enabledModules: {
        fees: false,
        diaries: true,
        attendance: true,
        inventory: false,
        p2p_mesh: true,
        cloud_sync: false,
        ai_agents: false,
        pro_print: true,
      },
      aiCallsThisMonth: 0,
    };

    expect(hasModuleEnabled('fees', restrictedTenant)).toBe(false);
    expect(hasModuleEnabled('inventory', restrictedTenant)).toBe(false);
    expect(hasModuleEnabled('diaries', restrictedTenant)).toBe(true);
    expect(hasModuleEnabled('attendance', restrictedTenant)).toBe(true);
  });

  it('computes SemVer ordering, Android versionCode, and update channels accurately', () => {
    expect(compareSemver('2.2.0', '2.1.0')).toBeGreaterThan(0);
    expect(compareSemver('2.1.0', '2.1.0')).toBe(0);
    expect(compareSemver('1.9.9', '2.0.0')).toBeLessThan(0);
    expect(versionToBuildNumber('2.1.0')).toBe(20100);
    expect(versionToBuildNumber('2.12.3')).toBe(21203);

    expect(getUpdateChannel()).toBe('stable');
    setUpdateChannel('beta');
    expect(getUpdateChannel()).toBe('beta');
    setUpdateChannel('stable');
  });
});
