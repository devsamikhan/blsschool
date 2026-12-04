/**
 * reactiveStore.ts
 * ============================================================
 * UNIFIED REACTIVE DATA STORE & CRDT EVENT SOURCE ENGINE
 * Local-First, Zero-Latency In-Memory State with
 * Monotonic Lamport Logical Clocks and Real-Time Multi-Node Mesh Sync.
 * Multi-Tenant Scoped (bls_device_${tenantId}_${resource})
 * ============================================================
 */

import { dispatchCustomEvent, EVENTS } from './events';
import { dummyUsers } from '../data/users';
import {
  ALL_SYNCED_RESOURCES,
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  flushSupabaseOutbox,
  normalizeTenantId,
  pushMutationToSupabase,
  resolveActiveTenantIdFromStorage,
  startSupabaseRealtimeEngine,
  stopSupabaseRealtimeEngine,
  syncSingleResource,
} from './supabase/supabaseSync';
import { getEffectiveTenantStatus, getTenantRecordById } from './saas/tenantManager';

export interface DeltaMutation<T = any> {
  id: string;
  resource: string;
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
  item: T;
  tenantId?: string;
  lamportClock: number;
  deviceId: string;
  timestamp: string;
}

export type StoreSubscriber = (resource: string, data: any[]) => void;

export function normalizeResource(resource: string): string {
  const map: Record<string, string> = {
    submission: 'submissions',
    submissions: 'submissions',
    homework: 'homework',
    homeworks: 'homework',
    user: 'users',
    users: 'users',
    class: 'classes',
    classes: 'classes',
    attendance: 'attendance',
    attendance_records: 'attendance',
    attendanceRecords: 'attendance',
    fee: 'feeRecords',
    fees: 'feeRecords',
    fee_records: 'feeRecords',
    feeRecords: 'feeRecords',
    expense: 'expenses',
    expenses: 'expenses',
    ledger: 'expenses',
    announcement: 'announcements',
    announcements: 'announcements',
    teacher_class: 'teacherClasses',
    teacherClass: 'teacherClasses',
    teacherClasses: 'teacherClasses',
    exam_result: 'examResults',
    examResult: 'examResults',
    examResults: 'examResults',
    grade_records: 'examResults',
    gradeRecords: 'examResults',
    news: 'news',
    news_items: 'news',
    newsItems: 'news',
    inventory: 'inventory',
    inventory_items: 'inventory',
    inventoryItems: 'inventory',
    admission: 'admissions',
    admissions: 'admissions',
    contact_inquiry: 'contactInquiries',
    contact_inquiries: 'contactInquiries',
    contactInquiries: 'contactInquiries',
    inquiries: 'contactInquiries',
    daily_closing: 'dailyClosings',
    daily_closings: 'dailyClosings',
    dailyClosings: 'dailyClosings',
    activity_log: 'activityLogs',
    activity_logs: 'activityLogs',
    activityLogs: 'activityLogs',
    parent_notification: 'parentNotifications',
    parent_notifications: 'parentNotifications',
    parentNotification: 'parentNotifications',
    parentNotifications: 'parentNotifications',
  };
  return map[resource] || resource;
}

class ReactiveStore {
  private memoryCache: Map<string, any[]> = new Map();
  private subscribers: Set<StoreSubscriber> = new Set();
  private lamportClock: number = 1;
  private deviceId: string = 'node-' + Math.random().toString(36).substring(2, 9);
  private syncChannel: BroadcastChannel | null = null;
  private supabaseBootPromise: Promise<void> | null = null;
  private supabaseBootTenantId: string | null = null;
  private supabaseBootEpoch: number = 0;

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      this.syncChannel = new BroadcastChannel('bls_reactive_store_mesh');
      this.syncChannel.onmessage = (event) => {
        if (event.data && event.data.type === 'REACTIVE_DELTA') {
          this.applyIncomingDelta(event.data.delta, false);
        }
      };
    }
  }

  private getActiveTenantId(): string {
    return resolveActiveTenantIdFromStorage();
  }

  private resolveBucketTenantId(tenantId?: string | null): string {
    if (!tenantId) return this.getActiveTenantId();
    if (tenantId === SUPERADMIN_TENANT_ID) return SUPERADMIN_TENANT_ID;
    return normalizeTenantId(tenantId);
  }

  private getCacheKey(resource: string, tenantId: string): string {
    return `${tenantId}:${resource}`;
  }

  private getStorageKey(resource: string, tenantId: string): string {
    return `bls_device_${tenantId}_${resource}`;
  }

  // ─────────────────────────────────────────
  // IN-MEMORY CACHE INITIALIZATION (TENANT SCOPED)
  // ─────────────────────────────────────────
  public getCollection<T>(rawResource: string, tenantIdOverride?: string): T[] {
    const resource = normalizeResource(rawResource);
    const tenantId = this.resolveBucketTenantId(tenantIdOverride);
    const cacheKey = this.getCacheKey(resource, tenantId);

    if (this.memoryCache.has(cacheKey)) {
      return this.memoryCache.get(cacheKey)! as T[];
    }

    let data: T[] = [];
    try {
      const scopedKey = this.getStorageKey(resource, tenantId);
      let raw = typeof localStorage !== 'undefined' ? localStorage.getItem(scopedKey) : null;

      // Seamless one-time migration of legacy untagged keys into DEFAULT_TENANT_ID
      if (!raw && tenantId === DEFAULT_TENANT_ID && typeof localStorage !== 'undefined') {
        const legacyKey = `bls_device_${resource}`;
        const legacyRaw = localStorage.getItem(legacyKey);
        if (legacyRaw) {
          localStorage.setItem(scopedKey, legacyRaw);
          localStorage.removeItem(legacyKey);
          raw = legacyRaw;
        }
      }

      if (raw) {
        const parsed = JSON.parse(raw);
        data = Array.isArray(parsed)
          ? parsed.filter((item: any) => {
              const id = String(item?.id || '');
              // Block stale legacy placeholder records while preserving each tenant's admin & platform superadmin
              if (id === 'admin-1' || /^(homework|submissions|feeRecords|expenses)-178668\d+/.test(id)) {
                return false;
              }
              return true;
            })
          : [];
      } else if (resource === 'users' && tenantId === DEFAULT_TENANT_ID) {
        data = dummyUsers as unknown as T[];
      }
    } catch {
      data =
        resource === 'users' && tenantId === DEFAULT_TENANT_ID
          ? (dummyUsers as unknown as T[])
          : [];
    }

    this.memoryCache.set(cacheKey, data);
    return data;
  }

  public setCollection<T>(rawResource: string, items: T[], tenantIdOverride?: string) {
    const resource = normalizeResource(rawResource);
    const tenantId = this.resolveBucketTenantId(tenantIdOverride);
    const cacheKey = this.getCacheKey(resource, tenantId);

    this.memoryCache.set(cacheKey, items);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.getStorageKey(resource, tenantId), JSON.stringify(items));
      }
    } catch (e) {
      console.warn('[ReactiveStore] Storage quota warning:', e);
    }

    if (tenantId === this.getActiveTenantId()) {
      this.notifySubscribers(resource, items);
    }
  }

  private isSuperAdminSession(options?: { superadminContext?: boolean }): boolean {
    if (options?.superadminContext) return true;
    if (typeof localStorage === 'undefined') return false;
    try {
      const rawUser = localStorage.getItem('bls_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser) as { role?: string };
        if (parsed?.role === 'superadmin') return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  // ─────────────────────────────────────────
  // CRDT MUTATION ENGINE (0ms Optimistic)
  // ─────────────────────────────────────────
  public mutate<T extends { id?: string; tenantId?: string }>(
    rawResource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: T,
    options?: { superadminContext?: boolean }
  ): T {
    const resource = normalizeResource(rawResource);
    const activeTenantId = this.getActiveTenantId();
    const isSuperAdmin = this.isSuperAdminSession(options);

    const targetTenantId =
      isSuperAdmin && item?.tenantId
        ? item.tenantId === SUPERADMIN_TENANT_ID
          ? SUPERADMIN_TENANT_ID
          : normalizeTenantId(item.tenantId)
        : activeTenantId;

    if (!isSuperAdmin) {
      const tenant = getTenantRecordById(targetTenantId);
      const effectiveStatus = getEffectiveTenantStatus(tenant);
      if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
        throw new Error(
          `Tenant "${targetTenantId}" is ${effectiveStatus}. Write mutations are blocked.`
        );
      }
    }

    this.lamportClock += 1;

    const currentList = this.getCollection<any>(resource, targetTenantId);
    const targetId = item.id || `${resource}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const fullItem = {
      ...item,
      id: targetId,
      tenantId: targetTenantId,
      updatedAt: new Date().toISOString(),
    };

    let updatedList: any[] = [];
    let committedItem: any = fullItem;

    if (mutationType === 'INSERT') {
      const existingIdx = currentList.findIndex((i) => i.id === targetId);
      if (existingIdx >= 0) {
        committedItem = { ...currentList[existingIdx], ...fullItem };
        updatedList = currentList.map((i) => (i.id === targetId ? committedItem : i));
      } else {
        updatedList = [fullItem, ...currentList];
      }
    } else if (mutationType === 'UPDATE') {
      const existing = currentList.find((i) => i.id === targetId);
      if (existing) {
        committedItem = {
          ...existing,
          ...fullItem,
          tenantId: item.tenantId ? targetTenantId : existing.tenantId || targetTenantId,
        };
        updatedList = currentList.map((i) => (i.id === targetId ? committedItem : i));
      } else {
        updatedList = [fullItem, ...currentList];
      }
    } else if (mutationType === 'DELETE') {
      const existing = currentList.find((i) => i.id === targetId);
      if (
        resource === 'users' &&
        (targetId === 'user-root-admin' ||
          targetId === 'user-superadmin' ||
          existing?.schoolId === 'ADM001' ||
          existing?.schoolId === 'SUP001' ||
          existing?.role === 'superadmin' ||
          existing?.role === 'admin')
      ) {
        return (existing || fullItem) as T;
      }
      committedItem = existing ? { ...existing, id: targetId, tenantId: existing.tenantId || targetTenantId } : fullItem;
      updatedList = currentList.filter((i) => i.id !== targetId);
    }

    // 1. Commit to memory & LocalStorage instantly (0ms)
    this.setCollection(resource, updatedList, targetTenantId);

    // 2. Dispatch UI change event if mutation applies to currently active tenant
    if (targetTenantId === activeTenantId) {
      this.dispatchResourceEvent(resource);
    }

    // 3. Construct Delta Mutation using full merged entity
    const delta: DeltaMutation = {
      id: `delta-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      resource,
      mutationType,
      item: committedItem,
      tenantId: targetTenantId,
      lamportClock: this.lamportClock,
      deviceId: this.deviceId,
      timestamp: new Date().toISOString(),
    };

    // 4. Broadcast across local tabs & background worker
    try {
      this.syncChannel?.postMessage({ type: 'REACTIVE_DELTA', delta });
    } catch { /* ignore */ }

    // 5. Broadcast to Tauri Native Mesh & SQLite changelog
    try {
      import('./p2p/tauriP2P').then(({ tauriP2PEngine }) => {
        tauriP2PEngine.recordLocalMutation(resource, targetId, mutationType, committedItem);
      });
    } catch { /* ignore */ }

    // 6. Push mutation to Supabase PostgreSQL Cloud Database (with offline outbox fallback)
    if (ALL_SYNCED_RESOURCES.includes(resource)) {
      void pushMutationToSupabase(resource, mutationType, committedItem)
        .then((pushed) => {
          if (pushed) {
            void flushSupabaseOutbox(targetTenantId).catch(() => {});
          }
        })
        .catch(() => { /* queued in outbox */ });
    }

    return committedItem as T;
  }

  /**
   * Reset in-memory cache and Supabase realtime subscription when switching / impersonating tenants.
   */
  public resetTenantRuntime(tenantId?: string): void {
    const nextTenantId = this.resolveBucketTenantId(tenantId);
    this.memoryCache.clear();
    this.supabaseBootEpoch += 1;
    this.supabaseBootPromise = null;
    this.supabaseBootTenantId = null;
    stopSupabaseRealtimeEngine().catch(() => {});

    if (typeof window !== 'undefined') {
      ALL_SYNCED_RESOURCES.forEach((res) => {
        this.dispatchResourceEvent(res);
      });
      window.dispatchEvent(
        new CustomEvent('bls-tenant-runtime-reset', { detail: { tenantId: nextTenantId } })
      );
    }
  }

  /**
   * Hydrate all LMS collections from Supabase Cloud Database and subscribe to Postgres Realtime for active tenant.
   */
  public initSupabaseCloudSync(): Promise<void> {
    const activeTenantId = this.getActiveTenantId();
    if (this.supabaseBootPromise && this.supabaseBootTenantId === activeTenantId) {
      return this.supabaseBootPromise;
    }

    const epoch = ++this.supabaseBootEpoch;
    const previousTenantId = this.supabaseBootTenantId;
    this.supabaseBootTenantId = activeTenantId;

    const bootPromise = (async () => {
      if (previousTenantId && previousTenantId !== activeTenantId) {
        await stopSupabaseRealtimeEngine().catch(() => {});
      }
      if (epoch !== this.supabaseBootEpoch || this.getActiveTenantId() !== activeTenantId) {
        return;
      }

      await startSupabaseRealtimeEngine({
        tenantId: activeTenantId,
        getCollection: (res) => this.getCollection(res, activeTenantId),
        setCollection: (res, items) => {
          this.setCollection(res, items, activeTenantId);
          if (activeTenantId === this.getActiveTenantId()) {
            this.dispatchResourceEvent(res);
          }
        },
        onRemoteDelta: (resource, mutationType, item) => {
          this.applyIncomingDelta(
            {
              id: `sb-rt-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              resource,
              mutationType,
              item,
              tenantId: item?.tenantId || activeTenantId,
              lamportClock: this.lamportClock + 1,
              deviceId: 'supabase-realtime',
              timestamp: new Date().toISOString(),
            },
            true
          );
        },
      });
    })().catch((err) => {
      console.warn('[ReactiveStore] Supabase bootstrap warning:', err);
      if (epoch === this.supabaseBootEpoch) {
        this.supabaseBootPromise = null;
        this.supabaseBootTenantId = null;
      }
    });

    this.supabaseBootPromise = bootPromise;
    return bootPromise;
  }

  /**
   * Pull latest rows for a single resource from Supabase and merge with local cache.
   */
  public async syncResource<T>(rawResource: string, tenantIdOverride?: string): Promise<T[]> {
    const resource = normalizeResource(rawResource);
    const tenantId = this.resolveBucketTenantId(tenantIdOverride);
    if (!ALL_SYNCED_RESOURCES.includes(resource)) {
      return this.getCollection<T>(resource, tenantId);
    }
    const merged = await syncSingleResource(
      resource,
      () => this.getCollection<T>(resource, tenantId),
      (items) => {
        this.setCollection(resource, items, tenantId);
        if (tenantId === this.getActiveTenantId()) {
          this.dispatchResourceEvent(resource);
        }
      },
      tenantId
    );
    return merged as T[];
  }

  // ─────────────────────────────────────────
  // INCOMING DELTA INGESTION & CONFLICT MERGE
  // ─────────────────────────────────────────
  public applyIncomingDelta(delta: DeltaMutation, broadcastLocally: boolean = false) {
    if (!delta || !delta.resource || !delta.item) return;
    const rawDeltaTenant =
      typeof delta.tenantId === 'string' && delta.tenantId.trim()
        ? delta.tenantId.trim()
        : typeof delta.item?.tenantId === 'string' && delta.item.tenantId.trim()
          ? delta.item.tenantId.trim()
          : '';
    if (!rawDeltaTenant) {
      return;
    }

    const resource = normalizeResource(delta.resource);
    const activeTenantId = this.getActiveTenantId();
    const deltaTenantId =
      rawDeltaTenant === SUPERADMIN_TENANT_ID
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(rawDeltaTenant);

    // Prevent cross-tenant BroadcastChannel/Realtime pollution
    if (deltaTenantId !== activeTenantId) {
      return;
    }

    // Advance local Lamport logical clock
    if (delta.lamportClock >= this.lamportClock) {
      this.lamportClock = delta.lamportClock + 1;
    }

    const currentList = this.getCollection<any>(resource, activeTenantId);
    const targetId = delta.item.id;
    let updatedList: any[] = [];
    const stampedItem =
      delta.mutationType === 'DELETE'
        ? delta.item
        : { ...delta.item, tenantId: delta.item.tenantId || activeTenantId };

    if (delta.mutationType === 'INSERT') {
      const exists = currentList.some((i) => i.id === targetId);
      if (!exists) {
        updatedList = [stampedItem, ...currentList];
      } else {
        updatedList = currentList.map((i) => (i.id === targetId ? { ...i, ...stampedItem } : i));
      }
    } else if (delta.mutationType === 'UPDATE') {
      const exists = currentList.some((i) => i.id === targetId);
      if (exists) {
        updatedList = currentList.map((i) => (i.id === targetId ? { ...i, ...stampedItem } : i));
      } else {
        updatedList = [stampedItem, ...currentList];
      }
    } else if (delta.mutationType === 'DELETE') {
      updatedList = currentList.filter((i) => i.id !== targetId);
    }

    // Commit to in-memory store
    this.setCollection(resource, updatedList, activeTenantId);
    this.dispatchResourceEvent(resource);

    if (broadcastLocally) {
      try {
        this.syncChannel?.postMessage({
          type: 'REACTIVE_DELTA',
          delta: { ...delta, resource, tenantId: activeTenantId },
        });
      } catch { /* ignore */ }
    }
  }

  // ─────────────────────────────────────────
  // SUBSCRIPTIONS & EVENT DISPATCHING
  // ─────────────────────────────────────────
  public subscribe(subscriber: StoreSubscriber) {
    this.subscribers.add(subscriber);
    return () => this.subscribers.delete(subscriber);
  }

  private notifySubscribers(rawResource: string, data: any[]) {
    const resource = normalizeResource(rawResource);
    this.subscribers.forEach((cb) => {
      try {
        cb(resource, data);
      } catch (e) {
        console.error('[ReactiveStore] Subscriber callback error:', e);
      }
    });
  }

  private dispatchResourceEvent(rawResource: string) {
    if (typeof window === 'undefined') return;
    const resource = normalizeResource(rawResource);
    const eventMap: Record<string, string> = {
      users: EVENTS.USER_CHANGE,
      classes: EVENTS.CLASS_CHANGE,
      homework: EVENTS.HOMEWORK_CHANGE,
      submissions: EVENTS.SUBMISSION_CHANGE,
      feeRecords: EVENTS.FEE_CHANGE,
      expenses: EVENTS.EXPENSE_CHANGE,
      announcements: EVENTS.ANNOUNCEMENT_CHANGE,
      attendance: EVENTS.ATTENDANCE_CHANGE,
      admissions: EVENTS.ADMISSION_CHANGE,
      contactInquiries: EVENTS.INQUIRY_CHANGE,
      teacherClasses: EVENTS.CLASS_CHANGE,
      examResults: 'exam-results-change',
      news: EVENTS.NEWS_CHANGE,
      inventory: EVENTS.INVENTORY_CHANGE,
      dailyClosings: EVENTS.DAILY_CLOSING_CHANGE,
      activityLogs: EVENTS.ACTIVITY_LOG_CHANGE,
      parentNotifications: EVENTS.PARENT_NOTIFICATION_CHANGE,
    };

    const eventToFire = eventMap[resource];
    if (eventToFire) {
      try {
        dispatchCustomEvent(eventToFire);
      } catch {
        window.dispatchEvent(new Event(eventToFire));
      }
    }
  }
}

export const reactiveStore = new ReactiveStore();
