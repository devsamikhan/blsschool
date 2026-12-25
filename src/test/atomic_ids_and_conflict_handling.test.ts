import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as supabaseClientModule from '@/lib/supabase/client';
import {
  UNIQUE_ID_CONFLICT_EVENT,
  allocateAtomicCampusIdentifier,
  getSupabaseSyncStatus,
  pushMutationToSupabase,
} from '@/lib/supabase/supabaseSync';
import { DEFAULT_TENANT_ID, setActiveTenantId } from '@/lib/saas/tenantManager';

describe('allocateAtomicCampusIdentifier & 23505 conflict handling', () => {
  const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalOnLineDescriptor) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLineDescriptor);
    }
  });

  it('returns null when browser is offline without invoking Supabase RPC', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    });
    const clientSpy = vi.spyOn(supabaseClientModule, 'getSupabaseClient');

    const result = await allocateAtomicCampusIdentifier({
      tenantId: DEFAULT_TENANT_ID,
      kind: 'student_reg',
      prefix: 'BLS-27-',
      pad: 4,
    });

    expect(result).toBeNull();
    expect(clientSpy).not.toHaveBeenCalled();
  });

  it('returns RPC-allocated identifier when online and prefix matches', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    const rpcMock = vi.fn().mockResolvedValue({ data: 'BLS-27-0144', error: null });
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      rpc: rpcMock,
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);

    const result = await allocateAtomicCampusIdentifier({
      tenantId: DEFAULT_TENANT_ID,
      kind: 'student_reg',
      prefix: 'BLS-27-',
      pad: 4,
    });

    expect(result).toBe('BLS-27-0144');
    expect(rpcMock).toHaveBeenCalledWith('next_campus_identifier', {
      p_tenant_id: DEFAULT_TENANT_ID,
      p_kind: 'student_reg',
      p_prefix: 'BLS-27-',
      p_pad: 4,
    });
  });

  it('returns null safely when RPC returns an error or mismatched prefix', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    vi.spyOn(supabaseClientModule, 'isSupabaseConfigured').mockReturnValue(true);

    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'network timeout' } }),
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);
    expect(
      await allocateAtomicCampusIdentifier({
        tenantId: DEFAULT_TENANT_ID,
        kind: 'student_reg',
        prefix: 'BLS-27-',
        pad: 4,
      })
    ).toBeNull();

    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: 'WRONG-0001', error: null }),
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);
    expect(
      await allocateAtomicCampusIdentifier({
        tenantId: DEFAULT_TENANT_ID,
        kind: 'student_reg',
        prefix: 'BLS-27-',
        pad: 4,
      })
    ).toBeNull();
  });

  it('dispatches UNIQUE_ID_CONFLICT_EVENT and does not retry on Postgres 23505', async () => {
    vi.spyOn(supabaseClientModule, 'getSupabaseClient').mockReturnValue({
      from: vi.fn().mockReturnValue({
        upsert: vi.fn().mockResolvedValue({
          error: {
            code: '23505',
            message: 'duplicate key value violates unique constraint "uq_users_tenant_reg_no"',
          },
        }),
      }),
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseClient>);

    const events: Array<Record<string, unknown>> = [];
    const onConflict = (e: Event) => {
      events.push((e as CustomEvent<Record<string, unknown>>).detail);
    };
    window.addEventListener(UNIQUE_ID_CONFLICT_EVENT, onConflict);

    try {
      const ok = await pushMutationToSupabase('users', 'INSERT', {
        id: 'stu-collision-1',
        tenantId: DEFAULT_TENANT_ID,
        role: 'student',
        name: 'Test Collision',
        schoolId: 'STU141',
        regNo: 'BLS-27-0144',
      });

      expect(ok).toBe(false);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        resource: 'users',
        id: 'stu-collision-1',
        tenantId: DEFAULT_TENANT_ID,
        code: '23505',
      });
      expect(getSupabaseSyncStatus().lastError).toContain('Unique ID conflict');
    } finally {
      window.removeEventListener(UNIQUE_ID_CONFLICT_EVENT, onConflict);
    }
  });
});
