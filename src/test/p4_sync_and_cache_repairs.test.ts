import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { setActiveTenantId } from '@/lib/saas/tenantManager';

const supabaseMocks = vi.hoisted(() => ({
  startSupabaseRealtimeEngine: vi.fn(async () => {}),
  stopSupabaseRealtimeEngine: vi.fn(async () => {}),
  pushMutationToSupabase: vi.fn(async () => true),
  flushSupabaseOutbox: vi.fn(async () => {}),
  syncSingleResource: vi.fn(async () => []),
}));

const p2pMocks = vi.hoisted(() => ({
  recordLocalMutation: vi.fn(),
}));

vi.mock('@/lib/supabase/supabaseSync', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase/supabaseSync')>(
    '@/lib/supabase/supabaseSync'
  );
  return {
    ...actual,
    startSupabaseRealtimeEngine: supabaseMocks.startSupabaseRealtimeEngine,
    stopSupabaseRealtimeEngine: supabaseMocks.stopSupabaseRealtimeEngine,
    pushMutationToSupabase: supabaseMocks.pushMutationToSupabase,
    flushSupabaseOutbox: supabaseMocks.flushSupabaseOutbox,
    syncSingleResource: supabaseMocks.syncSingleResource,
  };
});

vi.mock('@/lib/p2p/tauriP2P', () => ({
  tauriP2PEngine: {
    recordLocalMutation: p2pMocks.recordLocalMutation,
  },
}));

import { reactiveStore } from '@/lib/reactiveStore';
import { agentPolicyEngine } from '@/lib/agents/agentPolicyEngine';
import { EVENTS } from '@/lib/events';

describe('P4 Sync, Cache & Agent Repairs (H-03, M-03, M-04)', () => {
  const TEST_TENANT = 'tenant_p4_test';

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    setActiveTenantId(TEST_TENANT);
    reactiveStore.resetTenantRuntime(TEST_TENANT);
  });

  afterEach(() => {
    reactiveStore.flushPersistenceNow();
  });

  it('H-03: initSupabaseCloudSync purges pre-launch entries from memoryCache, idIndex, recordMeta, and pendingPersist using cacheKey', async () => {
    const staleFee = {
      id: 'fee-pre-2027',
      studentId: 'stu-1',
      studentName: 'Legacy Student',
      classId: 'cls-1',
      className: '5th A',
      feeType: 'monthly',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      dueDate: '2026-05-10',
      month: 'May',
      year: '2026',
      status: 'pending',
      createdAt: '2026-05-01T00:00:00.000Z',
      tenantId: TEST_TENANT,
    };
    const validFee = {
      ...staleFee,
      id: 'fee-2027',
      dueDate: '2027-01-10',
      month: 'January',
      year: '2027',
      createdAt: '2027-01-01T00:00:00.000Z',
    };

    // Seed localStorage and warm memoryCache, idIndex, recordMeta, and pendingPersist
    localStorage.setItem(
      `bls_device_${TEST_TENANT}_feeRecords`,
      JSON.stringify([staleFee, validFee])
    );
    localStorage.setItem(
      `bls_device_${TEST_TENANT}_expenses`,
      JSON.stringify([
        {
          id: 'exp-pre-2027',
          category: 'utilities',
          amount: 500,
          date: '2026-06-15',
          createdAt: '2026-06-15T00:00:00.000Z',
          tenantId: TEST_TENANT,
        },
      ])
    );

    const storeInternal = reactiveStore as unknown as {
      memoryCache: Map<string, unknown[]>;
      idIndex: Map<string, Map<string, number>>;
      recordMeta: Map<string, Map<string, unknown>>;
      pendingPersist: Map<string, unknown>;
    };

    // Populate caches via public API
    expect(reactiveStore.getCollection('feeRecords', TEST_TENANT)).toHaveLength(2);
    expect(reactiveStore.getCollection('expenses', TEST_TENANT)).toHaveLength(1);

    const feeCacheKey = `${TEST_TENANT}:feeRecords`;
    const expCacheKey = `${TEST_TENANT}:expenses`;
    storeInternal.recordMeta.set(
      feeCacheKey,
      new Map([['fee-pre-2027', { lamportClock: 1, updatedAtMs: 1, deviceId: 'dev' }]])
    );
    storeInternal.pendingPersist.set(feeCacheKey, {
      storageKey: `bls_device_${TEST_TENANT}_feeRecords`,
      items: [staleFee, validFee],
    });

    const dispatchedEvents: string[] = [];
    const onFee = () => dispatchedEvents.push('feeRecords');
    const onExp = () => dispatchedEvents.push('expenses');
    window.addEventListener(EVENTS.FEE_CHANGE, onFee);
    window.addEventListener(EVENTS.EXPENSE_CHANGE, onExp);

    try {
      await reactiveStore.initSupabaseCloudSync(true);
    } finally {
      window.removeEventListener(EVENTS.FEE_CHANGE, onFee);
      window.removeEventListener(EVENTS.EXPENSE_CHANGE, onExp);
    }

    // All internal maps keyed by cacheKey (`${tenantId}:${resource}`) must be cleared on purge
    expect(storeInternal.idIndex.has(feeCacheKey)).toBe(false);
    expect(storeInternal.recordMeta.has(feeCacheKey)).toBe(false);
    expect(storeInternal.pendingPersist.has(feeCacheKey)).toBe(false);
    expect(storeInternal.memoryCache.has(expCacheKey)).toBe(false);

    // Re-reading from localStorage yields only the post-launch 2027 record
    const afterFees = reactiveStore.getCollection<{ id: string }>('feeRecords', TEST_TENANT);
    expect(afterFees.map((f) => f.id)).toEqual(['fee-2027']);
    expect(reactiveStore.getCollection('expenses', TEST_TENANT)).toEqual([]);
    expect(dispatchedEvents).toContain('feeRecords');
    expect(dispatchedEvents).toContain('expenses');
  });

  it('M-03: NET-01..05 agents read tenant-scoped outbox key first and fall back to legacy key only when missing', async () => {
    const adminCaller = {
      id: 'adm-test-1',
      name: 'Campus Admin',
      role: 'admin' as const,
    };

    // Tenant-scoped key present with 2 queued mutations; legacy has 5 (tenant-scoped must win)
    localStorage.setItem(
      `bls_supabase_outbox_v1_${TEST_TENANT}`,
      JSON.stringify([{ id: 'm1' }, { id: 'm2' }])
    );
    localStorage.setItem(
      'bls_supabase_outbox_v1',
      JSON.stringify([{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }, { id: 'l4' }, { id: 'l5' }])
    );

    const tenantRes = await agentPolicyEngine.execute({
      agentId: 'NET-01',
      action: 'Check sync outbox',
      caller: adminCaller,
    });
    expect(tenantRes.ok).toBe(true);
    expect((tenantRes.data as { offlineOutboxCount: number }).offlineOutboxCount).toBe(2);
    expect(tenantRes.summary).toContain('Offline Outbox Queue: 2 item(s).');

    // Empty tenant-scoped array is still authoritative (must NOT fall back to legacy 5)
    localStorage.setItem(`bls_supabase_outbox_v1_${TEST_TENANT}`, '[]');
    const emptyTenantRes = await agentPolicyEngine.execute({
      agentId: 'NET-02',
      action: 'Check empty tenant outbox',
      caller: adminCaller,
    });
    expect(emptyTenantRes.ok).toBe(true);
    expect((emptyTenantRes.data as { offlineOutboxCount: number }).offlineOutboxCount).toBe(0);

    // When tenant-scoped key is absent, legacy fallback reports 5
    localStorage.removeItem(`bls_supabase_outbox_v1_${TEST_TENANT}`);
    const legacyRes = await agentPolicyEngine.execute({
      agentId: 'NET-03',
      action: 'Check legacy outbox fallback',
      caller: adminCaller,
    });
    expect(legacyRes.ok).toBe(true);
    expect((legacyRes.data as { offlineOutboxCount: number }).offlineOutboxCount).toBe(5);
  });

  it('M-04: mutateBatch broadcasts committed operations to tauriP2PEngine.recordLocalMutation and honors skipP2P', async () => {
    const items = [
      { id: 'cls-b1', name: 'Class 1', section: 'A', tenantId: TEST_TENANT },
      { id: 'cls-b2', name: 'Class 2', section: 'B', tenantId: TEST_TENANT },
    ];

    reactiveStore.mutateBatch(
      'classes',
      items.map((item) => ({ mutationType: 'INSERT' as const, item }))
    );

    // Wait for dynamic import('./p2p/tauriP2P') microtask chain
    await vi.waitFor(() => {
      expect(p2pMocks.recordLocalMutation).toHaveBeenCalledTimes(2);
    });
    expect(p2pMocks.recordLocalMutation).toHaveBeenCalledWith(
      'classes',
      'cls-b1',
      'INSERT',
      expect.objectContaining({ id: 'cls-b1', name: 'Class 1' })
    );
    expect(p2pMocks.recordLocalMutation).toHaveBeenCalledWith(
      'classes',
      'cls-b2',
      'INSERT',
      expect.objectContaining({ id: 'cls-b2', name: 'Class 2' })
    );

    // skipP2P: true suppresses LAN P2P broadcast
    p2pMocks.recordLocalMutation.mockClear();
    reactiveStore.mutateBatch(
      'classes',
      [{ mutationType: 'UPDATE', item: { id: 'cls-b1', name: 'Class 1 Updated', tenantId: TEST_TENANT } }],
      { skipP2P: true }
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(p2pMocks.recordLocalMutation).not.toHaveBeenCalled();
  });
});
