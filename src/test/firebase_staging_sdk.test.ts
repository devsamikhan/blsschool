import { describe, it, expect, afterEach } from 'vitest';
import {
  BLS_FIREBASE_APP_NAME,
  STAGING_PROJECT_IDENTIFIERS,
  buildPresencePath,
  buildProfilePhotoStoragePath,
  buildSignalPath,
  buildSyncTickPath,
  getFirebaseFoundationApp,
  getFirebaseRuntimeMeta,
  resetFirebaseFoundationApp,
  resolveFirebaseEnvironment,
  validateProfilePhotoFile,
  isTestRuntime,
  type FirebaseClientConfig,
} from '@/lib/firebase';

const STAGING_TEST_CONFIG: FirebaseClientConfig = {
  apiKey: 'test-non-production-key',
  authDomain: 'bls-essakhel-erp.firebaseapp.com',
  databaseURL: 'https://bls-essakhel-erp-default-rtdb.firebaseio.com',
  projectId: STAGING_PROJECT_IDENTIFIERS.projectId,
  storageBucket: 'bls-essakhel-erp.firebasestorage.app',
  messagingSenderId: STAGING_PROJECT_IDENTIFIERS.projectNumber,
  appId: STAGING_PROJECT_IDENTIFIERS.webAppId,
};

describe('Firebase Option C Staging SDK Foundation', () => {
  afterEach(async () => {
    await resetFirebaseFoundationApp();
  });

  it('pins verified staging identifiers for bls-essakhel-erp', () => {
    expect(STAGING_PROJECT_IDENTIFIERS.projectId).toBe('bls-essakhel-erp');
    expect(STAGING_PROJECT_IDENTIFIERS.projectNumber).toBe('84408735923');
    expect(STAGING_PROJECT_IDENTIFIERS.webAppId).toBe('1:84408735923:web:45b8c8970e0abb1c33b8c6');
    expect(STAGING_PROJECT_IDENTIFIERS.androidAppId).toBe('1:84408735923:android:de897b0f7ef9d1fe33b8c6');
    expect(STAGING_PROJECT_IDENTIFIERS.androidPackageName).toBe('com.bls.school.management');
  });

  it('detects test runtime and disables implicit initialization inside Vitest', () => {
    expect(isTestRuntime()).toBe(true);
    expect(getFirebaseFoundationApp()).toBeNull();
  });

  it('initializes dedicated named Firebase app without colliding with legacy default app', () => {
    const app1 = getFirebaseFoundationApp(STAGING_TEST_CONFIG);
    const app2 = getFirebaseFoundationApp(STAGING_TEST_CONFIG);
    expect(app1).not.toBeNull();
    expect(app1?.name).toBe(BLS_FIREBASE_APP_NAME);
    expect(app2).toBe(app1);
    expect(app1?.options.projectId).toBe('bls-essakhel-erp');
  });

  it('classifies environments and warns on deprecated demo project IDs', () => {
    expect(resolveFirebaseEnvironment('bls-essakhel-erp')).toBe('staging');
    expect(resolveFirebaseEnvironment('bls-school-system')).toBe('production');
    expect(resolveFirebaseEnvironment('unknown-id')).toBe('unknown');

    const demoMeta = getFirebaseRuntimeMeta({
      ...STAGING_TEST_CONFIG,
      projectId: 'bls-school-p2p',
    });
    expect(demoMeta.warnings.some((w) => w.includes('bls-school-p2p'))).toBe(true);

    const stagingMeta = getFirebaseRuntimeMeta(STAGING_TEST_CONFIG);
    expect(stagingMeta.env).toBe('staging');
    expect(stagingMeta.isConfigured).toBe(true);
    expect(stagingMeta.warnings.some((w) => w.includes('bls-school-p2p'))).toBe(false);
  });

  it('builds tenant-isolated RTDB paths and rejects forbidden RTDB key characters', () => {
    expect(buildSyncTickPath('bls-esakhel-main', 'feeRecords')).toBe(
      'tenants/bls-esakhel-main/sync_ticks/feeRecords'
    );
    expect(buildPresencePath('bls-esakhel-main', 'user-1')).toBe(
      'tenants/bls-esakhel-main/presence/user-1'
    );
    expect(buildSignalPath('bls-esakhel-main', 'user-1')).toBe(
      'tenants/bls-esakhel-main/signals/user-1'
    );
    expect(() => buildSyncTickPath('bad/tenant', 'users')).toThrow();
    expect(() => buildPresencePath('bls-esakhel-main', 'bad.user')).toThrow();
    expect(() => buildSignalPath('bls-esakhel-main', 'bad#id')).toThrow();
  });

  it('enforces profile-photos Storage path hygiene, MIME whitelist, and 512 KB cap', () => {
    expect(buildProfilePhotoStoragePath('bls-esakhel-main', 'student', 'photo-1.webp')).toBe(
      'profile-photos/bls-esakhel-main/student/photo-1.webp'
    );
    expect(() => buildProfilePhotoStoragePath('bls-esakhel-main', 'student', '../evil.jpg')).toThrow();
    expect(validateProfilePhotoFile(100_000, 'image/jpeg').valid).toBe(true);
    expect(validateProfilePhotoFile(100_000, 'image/png').valid).toBe(true);
    expect(validateProfilePhotoFile(512 * 1024, 'image/webp').valid).toBe(true);
    expect(validateProfilePhotoFile(512 * 1024 + 1, 'image/jpeg').valid).toBe(false);
    expect(validateProfilePhotoFile(10_000, 'image/svg+xml').valid).toBe(false);
    expect(validateProfilePhotoFile(0, 'image/png').valid).toBe(false);
  });
});
