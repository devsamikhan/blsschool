import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FINANCE_LAUNCH_CONFIG,
  PRE_LAUNCH_PURGE_MARKER_PREFIX,
  purgePreLaunchFinancialCachesOnce,
} from '@/lib/finance/launchConfig';

describe('Ultimate Master Execution Hardening Tests', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('purges pre-2027 financial outbox entries stored under `item` (not just `payload`)', () => {
    const tenantId = 'test-campus-purge';
    const outboxKey = `bls_supabase_outbox_v1_${tenantId}`;
    localStorage.setItem(
      outboxKey,
      JSON.stringify([
        {
          id: 'ob-pre-2027-fee',
          resource: 'feeRecords',
          mutationType: 'INSERT',
          item: { id: 'fee-2026', month: 'December 2026', dueDate: '2026-12-10', totalFee: 2500 },
        },
        {
          id: 'ob-2027-fee',
          resource: 'feeRecords',
          mutationType: 'INSERT',
          item: { id: 'fee-2027', month: 'January 2027', dueDate: '2027-01-08', totalFee: 2500 },
        },
        {
          id: 'ob-pre-2027-exp',
          resource: 'expenses',
          mutationType: 'INSERT',
          item: { id: 'exp-2026', date: '2026-12-15', amount: 1000 },
        },
        {
          id: 'ob-2027-exp',
          resource: 'expenses',
          mutationType: 'INSERT',
          item: { id: 'exp-2027', date: '2027-01-05', amount: 1000 },
        },
        {
          id: 'ob-user',
          resource: 'users',
          mutationType: 'UPDATE',
          item: { id: 'stu-1', name: 'Preserved User' },
        },
      ])
    );

    const ran = purgePreLaunchFinancialCachesOnce(tenantId, DEFAULT_FINANCE_LAUNCH_CONFIG);
    expect(ran).toBe(true);
    expect(localStorage.getItem(`${PRE_LAUNCH_PURGE_MARKER_PREFIX}${tenantId}`)).toBe('1');

    const remaining = JSON.parse(localStorage.getItem(outboxKey) || '[]') as Array<{ id: string }>;
    expect(remaining.map((r) => r.id)).toEqual(['ob-2027-fee', 'ob-2027-exp', 'ob-user']);
  });

  it('forwards currentPassword in changePasswordOnServer when server auth is enabled', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_ENABLE_SERVER_AUTH', 'true');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      status: 200,
      json: async () => ({ token: 'rotated-jwt', expiresAt: Date.now() + 60_000 }),
    } as Response);

    const mod = await import('@/lib/security/serverAuthClient');
    mod.setInMemoryServerJwt('initial-jwt', Date.now() + 60_000);
    const res = await mod.changePasswordOnServer('NewStrongPass!99', {
      currentPassword: 'OldPassword!1',
    });

    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body || '{}'));
    expect(body).toMatchObject({
      action: 'change_password',
      newPassword: 'NewStrongPass!99',
      currentPassword: 'OldPassword!1',
    });

    fetchSpy.mockRestore();
    vi.unstubAllEnvs();
  });
});
