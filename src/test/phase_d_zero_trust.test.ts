import { afterEach, describe, expect, it } from 'vitest';
import {
  getInMemoryServerJwt,
  isServerAuthEnabled,
  setInMemoryServerJwt,
} from '@/lib/security/serverAuthClient';
import { getSupabaseAccessToken, setSupabaseAccessToken } from '@/lib/supabase/client';

describe('Phase D: Server JWT Auth Client & Token State Isolation', () => {
  afterEach(() => {
    setInMemoryServerJwt(null);
    setSupabaseAccessToken(null);
  });

  it('defaults to local-first compatibility mode when VITE_ENABLE_SERVER_AUTH is unset', () => {
    expect(isServerAuthEnabled()).toBe(false);
  });

  it('stores valid server JWTs strictly in memory and expires them 30s before exp', () => {
    expect(getInMemoryServerJwt()).toBeNull();

    setInMemoryServerJwt('header.payload.sig', Date.now() + 60_000);
    expect(getInMemoryServerJwt()).toBe('header.payload.sig');

    // Within 30s expiry grace window -> treated as expired
    setInMemoryServerJwt('header.payload.expiring', Date.now() + 10_000);
    expect(getInMemoryServerJwt()).toBeNull();

    setInMemoryServerJwt(null);
    expect(getInMemoryServerJwt()).toBeNull();
  });

  it('updates and clears the Supabase client Bearer access token cleanly on login/logout', () => {
    expect(getSupabaseAccessToken()).toBeNull();
    setSupabaseAccessToken('jwt.token.value');
    expect(getSupabaseAccessToken()).toBe('jwt.token.value');
    setSupabaseAccessToken('   ');
    expect(getSupabaseAccessToken()).toBeNull();
  });
});
