import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clientMockState = vi.hoisted(() => ({
  activeClient: null as any,
}));

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseClient: () => clientMockState.activeClient,
  isSupabaseConfigured: () => Boolean(clientMockState.activeClient),
  setSupabaseAccessToken: vi.fn(),
}));

import {
  channelRegistry,
  connectionMonitor,
  formatLastSyncedLabel,
} from '@/lib/realtime';
import {
  applyDeltaToList,
  dispatchResourceDelta,
  EVENTS,
  useEventListener,
  useResourceDelta,
} from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';

interface FakeChannel {
  topic: string;
  handlers: Array<{ table: string; cb: (payload: any) => void }>;
  subscribeCb: ((status: string) => void) | null;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
}

function createFakeSupabaseClient(name: string) {
  const channels: FakeChannel[] = [];
  const removeChannel = vi.fn((ch: FakeChannel) => {
    const idx = channels.indexOf(ch);
    if (idx >= 0) channels.splice(idx, 1);
    return Promise.resolve('ok');
  });
  const channel = vi.fn((topic: string) => {
    const ch: FakeChannel = {
      topic: `${name}:${topic}`,
      handlers: [],
      subscribeCb: null,
      on: vi.fn((_type: string, cfg: { table: string }, cb: (payload: any) => void) => {
        ch.handlers.push({ table: cfg.table, cb });
        return ch;
      }),
      subscribe: vi.fn((cb: (status: string) => void) => {
        ch.subscribeCb = cb;
        return ch;
      }),
    };
    channels.push(ch);
    return ch;
  });

  return { name, channels, channel, removeChannel };
}

describe('Realtime connectionMonitor', () => {
  const origOnLine = navigator.onLine;

  beforeEach(() => {
    connectionMonitor.resetForTest();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });

  afterEach(() => {
    connectionMonitor.resetForTest();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => origOnLine });
  });

  it('never reports LIVE when unconfigured or when WebSocket is not subscribed', () => {
    expect(connectionMonitor.getSnapshot().state).toBe('OFFLINE');

    connectionMonitor.update({ configured: true, online: true, wsConnected: false });
    expect(connectionMonitor.getSnapshot().state).toBe('RECONNECTING');

    connectionMonitor.update({ wsConnected: true });
    expect(connectionMonitor.getSnapshot().state).toBe('LIVE');

    // Dropping the socket must immediately leave LIVE
    connectionMonitor.update({ wsConnected: false });
    expect(connectionMonitor.getSnapshot().state).toBe('RECONNECTING');
  });

  it('transitions to OFFLINE immediately when browser goes offline', () => {
    connectionMonitor.update({ configured: true, online: true, wsConnected: true });
    expect(connectionMonitor.getSnapshot().state).toBe('LIVE');

    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
    const snap = connectionMonitor.getSnapshot();
    expect(snap.state).toBe('OFFLINE');
    expect(snap.wsConnected).toBe(false);
  });

  it('tracks concurrent sync operations and lastSyncedAt honestly', () => {
    connectionMonitor.update({ configured: true, online: true, wsConnected: true });
    const end1 = connectionMonitor.beginSyncOp();
    const end2 = connectionMonitor.beginSyncOp();
    expect(connectionMonitor.getSnapshot().state).toBe('SYNCING');
    expect(connectionMonitor.getSnapshot().activeSyncOps).toBe(2);

    end1();
    end1(); // idempotent
    expect(connectionMonitor.getSnapshot().state).toBe('SYNCING');
    expect(connectionMonitor.getSnapshot().activeSyncOps).toBe(1);

    end2();
    expect(connectionMonitor.getSnapshot().state).toBe('LIVE');

    const ts = new Date().toISOString();
    connectionMonitor.recordSyncSuccess(ts);
    expect(connectionMonitor.getSnapshot().lastSyncedAt).toBe(ts);
    expect(formatLastSyncedLabel(ts)).toBe('Just now');
    expect(formatLastSyncedLabel(null)).toBe('Not synced yet');

    connectionMonitor.recordSyncError('Network timeout');
    expect(connectionMonitor.getSnapshot().lastError).toBe('Network timeout');
    connectionMonitor.recordSyncSuccess(ts);
    expect(connectionMonitor.getSnapshot().lastError).toBeNull();
  });
});

describe('Realtime channelRegistry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    channelRegistry.disposeAll();
    connectionMonitor.resetForTest();
  });

  afterEach(() => {
    channelRegistry.disposeAll();
    clientMockState.activeClient = null;
    vi.useRealTimers();
  });

  it('reference-counts shared channels and removes on exact ownerClient', () => {
    const clientA = createFakeSupabaseClient('A');
    clientMockState.activeClient = clientA;

    const cb1 = vi.fn();
    const cb2 = vi.fn();

    const unsub1 = channelRegistry.subscribe({
      key: 'saas:global',
      tables: ['saas_tenants', 'saas_plans'],
      debounceMs: 100,
      onChange: cb1,
    });
    const unsub2 = channelRegistry.subscribe({
      key: 'saas:global',
      tables: ['saas_tenants', 'saas_plans'],
      debounceMs: 100,
      onChange: cb2,
    });

    // Exactly ONE channel created for 2 subscribers
    expect(clientA.channel).toHaveBeenCalledTimes(1);
    expect(channelRegistry.getActiveChannelCount()).toBe(1);
    expect(channelRegistry.getSubscriberCount('saas:global')).toBe(2);

    // Burst events are debounced to a single fanout call per subscriber
    const ch = clientA.channels[0];
    ch.subscribeCb?.('SUBSCRIBED');
    ch.handlers[0].cb({ eventType: 'UPDATE' });
    ch.handlers[0].cb({ eventType: 'UPDATE' });
    vi.advanceTimersByTime(120);
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);

    // Unsubscribing 1 keeps the shared channel alive
    unsub1();
    unsub1(); // idempotent
    expect(clientA.removeChannel).not.toHaveBeenCalled();
    expect(channelRegistry.getSubscriberCount('saas:global')).toBe(1);

    // Unsubscribing last tears down on ownerClient
    unsub2();
    expect(clientA.removeChannel).toHaveBeenCalledTimes(1);
    expect(channelRegistry.getActiveChannelCount()).toBe(0);
  });

  it('rebinds cleanly onto rotated SupabaseClient without leaking old client channel', () => {
    const clientA = createFakeSupabaseClient('A');
    const clientB = createFakeSupabaseClient('B');
    clientMockState.activeClient = clientA;

    const onChange = vi.fn();
    const unsub = channelRegistry.subscribe({
      key: 'erp:tenant-1',
      tables: ['journal_entries'],
      debounceMs: 50,
      onChange,
    });

    expect(clientA.channel).toHaveBeenCalledTimes(1);
    const oldChannel = clientA.channels[0];

    // Rotate client (simulates JWT refresh / login)
    clientMockState.activeClient = clientB;
    channelRegistry.rebindAll();

    // Old channel removed from clientA (NOT clientB!)
    expect(clientA.removeChannel).toHaveBeenCalledWith(oldChannel);
    expect(clientB.removeChannel).not.toHaveBeenCalled();
    expect(clientB.channel).toHaveBeenCalledTimes(1);

    unsub();
    expect(clientB.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('disposeAll tears down every active channel on logout', () => {
    const client = createFakeSupabaseClient('logout');
    clientMockState.activeClient = client;

    channelRegistry.subscribe({ key: 'erp:t1', tables: ['journal_entries'], onChange: vi.fn() });
    channelRegistry.subscribe({ key: 'saas:global', tables: ['saas_tenants'], onChange: vi.fn() });
    expect(channelRegistry.getActiveChannelCount()).toBe(2);

    channelRegistry.disposeAll();
    expect(channelRegistry.getActiveChannelCount()).toBe(0);
    expect(client.removeChannel).toHaveBeenCalledTimes(2);
    expect(connectionMonitor.getSnapshot().activeChannels).toBe(0);
  });
});

describe('events, cross-tenant deltas, and targeted store subscriptions', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps useEventListener subscription stable across inline callback re-renders', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    let latestValue = 0;
    const { rerender, unmount } = renderHook(
      ({ val }: { val: number }) => {
        useEventListener(EVENTS.FEE_CHANGE, () => {
          latestValue = val;
        });
      },
      { initialProps: { val: 1 } }
    );

    const addedCount = addSpy.mock.calls.filter((c) => c[0] === EVENTS.FEE_CHANGE).length;
    expect(addedCount).toBe(1);

    rerender({ val: 2 });
    rerender({ val: 3 });

    // Still only 1 listener registered despite new inline arrow functions!
    expect(addSpy.mock.calls.filter((c) => c[0] === EVENTS.FEE_CHANGE).length).toBe(1);
    expect(removeSpy.mock.calls.filter((c) => c[0] === EVENTS.FEE_CHANGE).length).toBe(0);

    // Invokes latest callback closure
    act(() => {
      window.dispatchEvent(new Event(EVENTS.FEE_CHANGE));
    });
    expect(latestValue).toBe(3);

    unmount();
    expect(removeSpy.mock.calls.filter((c) => c[0] === EVENTS.FEE_CHANGE).length).toBe(1);
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('filters cross-tenant deltas in useResourceDelta while allowing same-tenant updates', () => {
    localStorage.setItem('bls_user', JSON.stringify({ id: 'ADM1', role: 'admin', tenantId: 'campus-a' }));
    const received: string[] = [];

    const { unmount } = renderHook(() => {
      useResourceDelta<{ id: string; name: string }>('users', (delta) => {
        received.push(`${delta.mutationType}:${delta.id}:${delta.tenantId}`);
      });
    });

    act(() => {
      dispatchResourceDelta({
        resource: 'users',
        mutationType: 'INSERT',
        id: 'stu-b',
        tenantId: 'campus-b',
        item: { id: 'stu-b', name: 'Other Campus Student' },
      });
      dispatchResourceDelta({
        resource: 'users',
        mutationType: 'INSERT',
        id: 'stu-a',
        tenantId: 'campus-a',
        item: { id: 'stu-a', name: 'Campus A Student' },
      });
    });

    expect(received).toEqual(['INSERT:stu-a:campus-a']);
    unmount();
  });

  it('handles multi-user INSERT/UPDATE/DELETE idempotently via applyDeltaToList', () => {
    let students: Array<{ id: string; name: string; status: string }> = [
      { id: 's1', name: 'Ali', status: 'active' },
    ];

    // Admin A admits student s2
    students = applyDeltaToList(students, {
      resource: 'users',
      mutationType: 'INSERT',
      id: 's2',
      item: { id: 's2', name: 'Zara', status: 'active' },
    });
    // Duplicate echo of s2 does not create duplicate row
    students = applyDeltaToList(students, {
      resource: 'users',
      mutationType: 'INSERT',
      id: 's2',
      item: { id: 's2', name: 'Zara', status: 'active' },
    });
    expect(students).toHaveLength(2);

    // Admin A edits Zara's profile
    students = applyDeltaToList(students, {
      resource: 'users',
      mutationType: 'UPDATE',
      id: 's2',
      item: { id: 's2', name: 'Zara Khan', status: 'active' },
    });
    expect(students.find((s) => s.id === 's2')?.name).toBe('Zara Khan');

    // Admin A removes s1
    students = applyDeltaToList(students, {
      resource: 'users',
      mutationType: 'DELETE',
      id: 's1',
    });
    expect(students.map((s) => s.id)).toEqual(['s2']);
  });

  it('notifies reactiveStore.subscribeResource only for the targeted resource', () => {
    const feeHits = vi.fn();
    const expenseHits = vi.fn();

    const unsubFees = reactiveStore.subscribeResource('feeRecords', feeHits);
    const unsubExpenses = reactiveStore.subscribeResource('expenses', expenseHits);

    reactiveStore.setCollection('expenses', [
      { id: 'exp-rt-test', title: 'Stationery', amount: 500, tenantId: 'campus-default' },
    ]);

    expect(expenseHits).toHaveBeenCalledTimes(1);
    expect(feeHits).not.toHaveBeenCalled();

    unsubFees();
    unsubExpenses();
  });
});
