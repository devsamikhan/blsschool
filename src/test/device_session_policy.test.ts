import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();

describe('serverAuthClient device session policy helpers', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_ENABLE_SERVER_AUTH', 'true');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-test');
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
    localStorage.clear();
  });

  it('persists a stable client deviceId across calls', async () => {
    const mod = await import('@/lib/security/serverAuthClient');
    const first = mod.getOrCreateClientDeviceId();
    const second = mod.getOrCreateClientDeviceId();
    expect(first.length).toBeGreaterThanOrEqual(6);
    expect(second).toBe(first);
  });

  it('sends device metadata on login and surfaces 409 PARENT_DEVICE_LOCKED cleanly', async () => {
    const mod = await import('@/lib/security/serverAuthClient');
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error:
            'This parent account is already logged in on another device (BLS Android App). Please log out from that device first, or contact the school office to release your device.',
          code: 'PARENT_DEVICE_LOCKED',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await mod.loginWithServerAuth('BLS-27-0224', '1234', 'bls-esakhel-main');
    expect(res.ok).toBe(false);
    expect(res.unavailable).toBeUndefined();
    expect(res.error).toContain('already logged in on another device');

    const sentBody = JSON.parse(String(mockFetch.mock.calls[0][1]?.body || '{}'));
    expect(sentBody.action).toBe('login');
    expect(typeof sentBody.deviceId).toBe('string');
    expect(sentBody.deviceId.length).toBeGreaterThanOrEqual(6);
    expect(typeof sentBody.deviceLabel).toBe('string');
    expect(['windows', 'android', 'web']).toContain(sentBody.platform);
  });

  it('calls logout and revoke_user_sessions with bearer JWT', async () => {
    const mod = await import('@/lib/security/serverAuthClient');
    mod.setInMemoryServerJwt('jwt-test-token', Date.now() + 60_000);

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await mod.logoutFromServerAuth();
    expect(JSON.parse(String(mockFetch.mock.calls[0][1]?.body || '{}'))).toEqual({
      action: 'logout',
    });
    expect(mockFetch.mock.calls[0][1]?.headers?.Authorization).toBe('Bearer jwt-test-token');

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ ok: true, revokedCount: 1, sessionRevokedBefore: 123456 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const revokeRes = await mod.revokeUserSessionsOnServer('par-1', 'bls-esakhel-main');
    expect(revokeRes).toEqual({ ok: true, revokedCount: 1, sessionRevokedBefore: 123456 });
    expect(JSON.parse(String(mockFetch.mock.calls[1][1]?.body || '{}'))).toEqual({
      action: 'revoke_user_sessions',
      targetUserId: 'par-1',
      targetTenantId: 'bls-esakhel-main',
    });
  });
});
