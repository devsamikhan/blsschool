import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactiveStore } from '@/lib/reactiveStore';
import { resetTenantDataKeepUsers } from '@/lib/maintenance/resetDataKeepUsers';

const mockRpc = vi.fn();

vi.mock('@/lib/supabase/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/supabase/client')>();
  return {
    ...actual,
    getSupabaseClient: () => ({
      rpc: mockRpc,
    }),
  };
});

describe('resetTenantDataKeepUsers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockRpc.mockReset();
  });

  it('rejects non-admin roles immediately without calling RPC or wiping local caches', async () => {
    reactiveStore.setCollection('users', [{ id: 'u1', name: 'Ali', role: 'student' }], 'bls-esakhel-main');
    reactiveStore.setCollection('expenses', [{ id: 'e1', amount: 500 }], 'bls-esakhel-main');

    await expect(
      resetTenantDataKeepUsers({
        tenantId: 'bls-esakhel-main',
        actorId: 'TCH001',
        actorRole: 'teacher',
        includeAccounting: true,
        includeOperations: true,
        includeFeeRecords: false,
      })
    ).rejects.toThrow(/Permission denied/i);

    expect(mockRpc).not.toHaveBeenCalled();
    expect(reactiveStore.getCollection('expenses', 'bls-esakhel-main')).toHaveLength(1);
  });

  it('calls reset_tenant_data_keep_users RPC, clears selected local caches, strips outbox, and preserves users/classes/feeRecords', async () => {
    const tid = 'bls-esakhel-main';
    reactiveStore.setCollection('users', [{ id: 'u1', name: 'Admin', role: 'admin' }], tid);
    reactiveStore.setCollection('classes', [{ id: 'c1', name: 'Nursery' }], tid);
    reactiveStore.setCollection('feeRecords', [{ id: 'f1', month: 'January', year: '2027' }], tid);
    reactiveStore.setCollection('expenses', [{ id: 'e1', amount: 5000 }], tid);
    reactiveStore.setCollection('attendance', [{ id: 'a1' }], tid);
    window.localStorage.setItem(`bls_erp_cache_${tid}`, '{"stale":true}');
    window.localStorage.setItem(
      `bls_supabase_outbox_v1_${tid}`,
      JSON.stringify([
        { resource: 'expense_entries', payload: { id: 'e1' } },
        { resource: 'fee_records', payload: { id: 'f1' } },
        { resource: 'users', payload: { id: 'u1' } },
      ])
    );

    mockRpc.mockResolvedValue({
      data: { ok: true, tenant_id: tid, total_deleted: 28, counts: { journal_entries: 8, expense_entries: 2 } },
      error: null,
    });

    const result = await resetTenantDataKeepUsers({
      tenantId: tid,
      actorId: 'ADM001',
      actorRole: 'admin',
      includeAccounting: true,
      includeOperations: true,
      includeFeeRecords: false,
    });

    expect(mockRpc).toHaveBeenCalledWith('reset_tenant_data_keep_users', {
      p_tenant_id: tid,
      p_include_accounting: true,
      p_include_operations: true,
      p_include_fee_records: false,
      p_actor_id: 'ADM001',
    });
    expect(result.ok).toBe(true);
    expect(result.cloudExecuted).toBe(true);
    expect(result.totalDeleted).toBe(28);

    // Wiped caches cleared
    expect(reactiveStore.getCollection('expenses', tid)).toHaveLength(0);
    expect(reactiveStore.getCollection('attendance', tid)).toHaveLength(0);
    expect(window.localStorage.getItem(`bls_erp_cache_${tid}`)).toBeNull();

    // Preserved collections untouched
    expect(reactiveStore.getCollection('users', tid)).toHaveLength(1);
    expect(reactiveStore.getCollection('classes', tid)).toHaveLength(1);
    expect(reactiveStore.getCollection('feeRecords', tid)).toHaveLength(1);

    // Outbox removed wiped resources while keeping users & fee_records
    const outboxAfter = JSON.parse(window.localStorage.getItem(`bls_supabase_outbox_v1_${tid}`) || '[]');
    expect(outboxAfter.map((x: { resource: string }) => x.resource)).toEqual(['fee_records', 'users']);
  });
});
