import { useEffect, useRef } from 'react';

export const EVENTS = {
  HOMEWORK_CHANGE: 'homework-storage-change',
  SUBMISSION_CHANGE: 'submission-storage-change',
  USER_CHANGE: 'user-storage-change',
  CLASS_CHANGE: 'class-storage-change',
  ANNOUNCEMENT_CHANGE: 'announcement-storage-change',
  FEE_CHANGE: 'fee-storage-change',
  ATTENDANCE_CHANGE: 'attendance-storage-change',
  ADMISSION_CHANGE: 'admission-storage-change',
  INQUIRY_CHANGE: 'inquiry-storage-change',
  NEWS_CHANGE: 'news-storage-change',
  EXPENSE_CHANGE: 'expense-storage-change',
  INVENTORY_CHANGE: 'inventory-storage-change',
  DAILY_CLOSING_CHANGE: 'daily-closing-storage-change',
  ACTIVITY_LOG_CHANGE: 'activity-log-storage-change',
  PARENT_NOTIFICATION_CHANGE: 'parent-notification-change',
  EXAM_RESULT_CHANGE: 'exam-results-change',
  SAAS_CHANGE: 'saas-change',
  AGENT_EVENT: 'bls-agent-event',
};

// BroadcastChannel singleton for cross-tab real-time communication
let channel: BroadcastChannel | null = null;
let channelInitialized = false;

function getEventsChannel(): BroadcastChannel | null {
  if (channelInitialized) return channel;
  channelInitialized = true;
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      channel = new BroadcastChannel('bls_lms_events');
    } catch {
      channel = null;
    }
  }
  return channel;
}

const pendingBatchedEvents = new Set<string>();
let batchFlushScheduled = false;

export function flushBatchedResourceEvents() {
  batchFlushScheduled = false;
  if (pendingBatchedEvents.size === 0) return;
  const eventsToFire = Array.from(pendingBatchedEvents);
  pendingBatchedEvents.clear();
  for (const eventName of eventsToFire) {
    dispatchCustomEvent(eventName);
  }
}

export function dispatchBatchedResourceEvent(eventNames: string | string[]) {
  if (typeof window === 'undefined') return;
  if (Array.isArray(eventNames)) {
    for (const name of eventNames) {
      if (name) pendingBatchedEvents.add(name);
    }
  } else if (eventNames) {
    pendingBatchedEvents.add(eventNames);
  }
  if (!batchFlushScheduled && pendingBatchedEvents.size > 0) {
    batchFlushScheduled = true;
    const schedule = typeof queueMicrotask === 'function'
      ? queueMicrotask
      : (cb: () => void) => Promise.resolve().then(cb);
    schedule(flushBatchedResourceEvents);
  }
}

export function dispatchCustomEvent(eventName: string) {
  if (typeof window === 'undefined') return;
  // Fire in current tab
  window.dispatchEvent(new Event(eventName));
  // Fire in all other open tabs too
  try {
    getEventsChannel()?.postMessage({ eventName });
  } catch {
    /* ignore closed/unsupported BroadcastChannel */
  }
}

export function useEventListener(eventName: string, callback: () => void) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const invoke = () => callbackRef.current();
    // Listen in current tab
    window.addEventListener(eventName, invoke);

    // Listen from other tabs via BroadcastChannel
    const activeChannel = getEventsChannel();
    const handleBroadcast = (e: MessageEvent) => {
      if (e.data?.eventName === eventName) {
        callbackRef.current();
      }
    };
    activeChannel?.addEventListener('message', handleBroadcast);

    return () => {
      window.removeEventListener(eventName, invoke);
      activeChannel?.removeEventListener('message', handleBroadcast);
    };
  }, [eventName]);
}

export const RESOURCE_DELTA_EVENT_PREFIX = 'bls-delta:';

export interface ResourceDeltaPayload<T = any> {
  resource: string;
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
  id: string;
  item?: T;
  tenantId?: string;
}

/**
 * Dispatch a surgical per-resource row-level delta (`bls-delta:${resource}`)
 * to both the current tab and sibling tabs via BroadcastChannel.
 */
export function dispatchResourceDelta<T = any>(payload: ResourceDeltaPayload<T>): void {
  if (typeof window === 'undefined' || !payload?.resource || !payload?.id) return;
  const eventName = `${RESOURCE_DELTA_EVENT_PREFIX}${payload.resource}`;
  window.dispatchEvent(new CustomEvent<ResourceDeltaPayload<T>>(eventName, { detail: payload }));
  try {
    getEventsChannel()?.postMessage({ deltaEventName: eventName, delta: payload });
  } catch {
    /* ignore closed/unsupported BroadcastChannel */
  }
}

function readActiveTabTenantId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const impersonated = localStorage.getItem('bls_impersonated_tenant_id');
    if (impersonated && impersonated.trim()) return impersonated.trim();
    const rawUser = localStorage.getItem('bls_user');
    if (!rawUser) return null;
    const parsed = JSON.parse(rawUser) as { tenantId?: string };
    return typeof parsed?.tenantId === 'string' && parsed.tenantId.trim()
      ? parsed.tenantId.trim()
      : null;
  } catch {
    return null;
  }
}

/**
 * Subscribe to row-level deltas for a single resource.
 * Listeners for one resource never wake up when unrelated resources mutate,
 * and cross-tenant broadcasts from sibling tabs are filtered out.
 */
export function useResourceDelta<T = any>(
  resource: string,
  callback: (delta: ResourceDeltaPayload<T>) => void
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (typeof window === 'undefined' || !resource) return;
    const eventName = `${RESOURCE_DELTA_EVENT_PREFIX}${resource}`;

    const isSameTenant = (delta: ResourceDeltaPayload<T>): boolean => {
      if (!delta?.tenantId) return true;
      const tabTenant = readActiveTabTenantId();
      if (!tabTenant || tabTenant === 'platform-superadmin') return true;
      return delta.tenantId === tabTenant;
    };

    const handleLocal = (e: Event) => {
      const detail = (e as CustomEvent<ResourceDeltaPayload<T>>).detail;
      if (detail && detail.resource === resource && isSameTenant(detail)) {
        callbackRef.current(detail);
      }
    };

    window.addEventListener(eventName, handleLocal);

    const activeChannel = getEventsChannel();
    const handleBroadcast = (e: MessageEvent) => {
      if (e.data?.deltaEventName === eventName && e.data?.delta) {
        const delta = e.data.delta as ResourceDeltaPayload<T>;
        if (isSameTenant(delta)) {
          callbackRef.current(delta);
        }
      }
    };
    activeChannel?.addEventListener('message', handleBroadcast);

    return () => {
      window.removeEventListener(eventName, handleLocal);
      activeChannel?.removeEventListener('message', handleBroadcast);
    };
  }, [resource]);
}

/**
 * Apply a single row-level delta to a list without replacing unaffected row references.
 */
export function applyDeltaToList<T extends { id: string }>(
  prev: T[],
  delta: ResourceDeltaPayload<T>,
  opts?: { prepend?: boolean }
): T[] {
  if (!delta?.id) return prev;
  const targetId = String(delta.id);
  const idx = prev.findIndex((row) => String(row?.id) === targetId);

  if (delta.mutationType === 'DELETE') {
    if (idx === -1) return prev;
    const next = prev.slice();
    next.splice(idx, 1);
    return next;
  }

  if (!delta.item) return prev;

  if (idx !== -1) {
    if (prev[idx] === delta.item) return prev;
    const next = prev.slice();
    next[idx] = delta.item;
    return next;
  }

  const prepend = opts?.prepend ?? true;
  return prepend ? [delta.item, ...prev] : [...prev, delta.item];
}

function hasItemChanged(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return false;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return true;
  }
  const recA = a as Record<string, any>;
  const recB = b as Record<string, any>;
  const hasId = recA.id !== undefined && recB.id !== undefined;
  const tsA = recA.updatedAt ?? recA.updated_at ?? recA.createdAt ?? recA.created_at;
  const tsB = recB.updatedAt ?? recB.updated_at ?? recB.createdAt ?? recB.created_at;
  const hasTs = tsA !== undefined || tsB !== undefined;

  if (!hasId || !hasTs) {
    const keysA = Object.keys(recA);
    const keysB = Object.keys(recB);
    if (keysA.length !== keysB.length) return true;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (!Object.prototype.hasOwnProperty.call(recB, k)) return true;
      if (!Object.is(recA[k], recB[k])) return true;
    }
    return false;
  }

  if (String(recA.id) !== String(recB.id)) return true;
  if (
    recA.updatedAt !== recB.updatedAt ||
    recA.updated_at !== recB.updated_at ||
    recA.createdAt !== recB.createdAt ||
    recA.created_at !== recB.created_at
  ) {
    return true;
  }
  if (
    recA.status !== recB.status ||
    recA.paid !== recB.paid ||
    recA.balance !== recB.balance ||
    recA.totalFee !== recB.totalFee ||
    recA.baseFee !== recB.baseFee ||
    recA.monthlyFee !== recB.monthlyFee ||
    recA.discountType !== recB.discountType ||
    recA.concessionType !== recB.concessionType ||
    recA.concessionAmount !== recB.concessionAmount ||
    recA.lateFine !== recB.lateFine ||
    recA.studentName !== recB.studentName ||
    recA.className !== recB.className ||
    recA.feeType !== recB.feeType ||
    recA.regNo !== recB.regNo ||
    recA.fatherName !== recB.fatherName ||
    recA.phone !== recB.phone ||
    recA.whatsappPhone !== recB.whatsappPhone ||
    recA.name !== recB.name ||
    recA.isArchived !== recB.isArchived ||
    recA.isDeleted !== recB.isDeleted ||
    recA.classId !== recB.classId ||
    recA.role !== recB.role ||
    recA.amount !== recB.amount ||
    recA.approvedBy !== recB.approvedBy ||
    recA.profilePic !== recB.profilePic ||
    recA.records?.length !== recB.records?.length ||
    recA.payments?.length !== recB.payments?.length ||
    recA.isLocked !== recB.isLocked
  ) {
    return true;
  }
  return false;
}

export const COLLECTION_SYNC_EVENT_PREFIX = 'bls-collection-sync:';

export interface CollectionSyncPayload {
  resource: string;
  tenantId?: string;
}

export function dispatchCollectionSync(resource: string, tenantId?: string): void {
  if (typeof window === 'undefined') return;
  const eventName = `${COLLECTION_SYNC_EVENT_PREFIX}${resource}`;
  window.dispatchEvent(
    new CustomEvent<CollectionSyncPayload>(eventName, {
      detail: { resource, tenantId },
    })
  );
}

export function useCollectionSync(
  resource: string,
  callback: (payload: CollectionSyncPayload) => void
): void {
  const savedCallback = useRef(callback);

  useEffect(() => {
    savedCallback.current = callback;
  }, [callback]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const eventName = `${COLLECTION_SYNC_EVENT_PREFIX}${resource}`;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<CollectionSyncPayload>).detail || { resource };
      savedCallback.current(detail);
    };
    window.addEventListener(eventName, handler);
    return () => {
      window.removeEventListener(eventName, handler);
    };
  }, [resource]);
}

/**
 * Fast O(N) diff check avoiding deep JSON.stringify on large payloads (e.g., base64 avatars).
 */
export function hasCollectionChanged(prev: unknown[], next: unknown[]): boolean {
  if (prev === next) return false;
  if (!Array.isArray(prev) || !Array.isArray(next)) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (hasItemChanged(prev[i], next[i])) return true;
  }
  return false;
}