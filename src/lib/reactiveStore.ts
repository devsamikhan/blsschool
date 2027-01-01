/**
 * reactiveStore.ts
 * ============================================================
 * UNIFIED REACTIVE DATA STORE & CRDT EVENT SOURCE ENGINE
 * Local-First, Zero-Latency In-Memory State with
 * Monotonic Lamport Logical Clocks and Real-Time Multi-Node Mesh Sync.
 * Multi-Tenant Scoped (bls_device_${tenantId}_${resource})
 * ============================================================
 */

import {
  dispatchCollectionSync,
  dispatchCustomEvent,
  dispatchResourceDelta,
  EVENTS,
  hasCollectionChanged,
} from './events';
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
import {
  getFinanceLaunchConfig,
  purgePreLaunchFinancialCachesOnce,
} from './finance/launchConfig';
import { connectionMonitor } from './realtime';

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

function parseTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

const COALESCE_ITEM_THRESHOLD = 250;
const COALESCE_DEBOUNCE_MS = 120;
const RECENT_COMMIT_TTL_MS = 60_000;
const STORAGE_QUOTA_WARN_COOLDOWN_MS = 10_000;
const OVERSIZED_SINGLE_WRITE_BYTES = 4 * 1024 * 1024;

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

export interface StorageQuotaWarningDetail {
  storageKey: string;
  resource?: string;
  estimatedBytes: number;
  error: string;
  isOversized?: boolean;
}

export type StorageQuotaErrorHandler = (detail: StorageQuotaWarningDetail) => void;

interface RecordVersionMeta {
  lamportClock: number;
  updatedAtMs: number;
  deviceId: string;
}

class ReactiveStore {
  private memoryCache: Map<string, any[]> = new Map();
  private idIndex: Map<string, Map<string, number>> = new Map();
  private recordMeta: Map<string, Map<string, RecordVersionMeta>> = new Map();
  private recentLocalCommits: Map<
    string,
    { updatedAt: string; mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; expiresAt: number }
  > = new Map();
  private pendingPersist: Map<string, { storageKey: string; items: any[] }> = new Map();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private lifecycleFlushBound: boolean = false;
  private lastRawBlsUser: string | null | undefined = undefined;
  private cachedIsSuperAdmin: boolean = false;
  private subscribers: Set<StoreSubscriber> = new Set();
  private subscribersByResource: Map<string, Set<StoreSubscriber>> = new Map();
  private lamportClock: number = 1;
  private idSeq: number = 0;
  private deviceId: string = 'node-' + Math.random().toString(36).substring(2, 9);

  private generateUniqueId(prefix: string): string {
    this.idSeq += 1;
    if (
      typeof globalThis.crypto !== 'undefined' &&
      typeof globalThis.crypto.randomUUID === 'function'
    ) {
      return `${prefix}-${globalThis.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now()}-${this.idSeq}-${Math.floor(Math.random() * 10000)}`;
  }
  private syncChannel: BroadcastChannel | null = null;
  private supabaseBootPromise: Promise<void> | null = null;
  private supabaseBootTenantId: string | null = null;
  private supabaseBootEpoch: number = 0;
  private storageQuotaExceeded: boolean = false;
  private lastQuotaWarningAt: number = 0;
  private quotaErrorHandler: StorageQuotaErrorHandler | null = null;

  public setQuotaErrorHandler(handler: StorageQuotaErrorHandler | null): void {
    this.quotaErrorHandler = handler;
  }

  public hasStorageQuotaWarning(): boolean {
    return this.storageQuotaExceeded;
  }

  public clearStorageQuotaWarning(): void {
    this.storageQuotaExceeded = false;
  }

  private emitStorageQuotaWarning(detail: StorageQuotaWarningDetail): void {
    this.storageQuotaExceeded = true;
    const now = Date.now();
    const shouldBroadcast = now - this.lastQuotaWarningAt >= STORAGE_QUOTA_WARN_COOLDOWN_MS;
    if (shouldBroadcast) {
      this.lastQuotaWarningAt = now;
    }
    console.error(
      `[ReactiveStore] Storage quota error for "${detail.storageKey}" (~${Math.round(detail.estimatedBytes / 1024)} KB):`,
      detail.error
    );
    if (this.quotaErrorHandler) {
      try {
        this.quotaErrorHandler(detail);
      } catch {
        // Never allow warning callback to crash store commits
      }
    }
    if (shouldBroadcast && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('bls-storage-quota-warning', { detail })
        );
      } catch {
        // ignore event dispatch errors
      }
    }
  }

  private persistCollectionToLocalStorage(
    storageKey: string,
    items: any[],
    resource?: string,
    throwOnQuotaError = false
  ): boolean {
    if (typeof localStorage === 'undefined') return true;
    let serialized = '';
    try {
      serialized = JSON.stringify(items);
    } catch (e) {
      this.emitStorageQuotaWarning({
        storageKey,
        resource,
        estimatedBytes: 0,
        error: e instanceof Error ? e.message : String(e),
      });
      if (throwOnQuotaError) throw e;
      return false;
    }

    const estimatedBytes = serialized.length * 2;
    if (estimatedBytes > OVERSIZED_SINGLE_WRITE_BYTES) {
      const oversizeErr = new Error(
        `Serialized collection "${storageKey}" exceeds safe single-write threshold (~${Math.round(estimatedBytes / 1024)} KB).`
      );
      this.emitStorageQuotaWarning({
        storageKey,
        resource,
        estimatedBytes,
        error: oversizeErr.message,
        isOversized: true,
      });
      if (throwOnQuotaError) throw oversizeErr;
    }

    try {
      localStorage.setItem(storageKey, serialized);
      return true;
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (isQuotaExceededError(e)) {
        this.emitStorageQuotaWarning({
          storageKey,
          resource,
          estimatedBytes,
          error: errMsg,
        });
        if (throwOnQuotaError) throw e;
      } else {
        this.emitStorageQuotaWarning({
          storageKey,
          resource,
          estimatedBytes,
          error: errMsg,
        });
      }
      return false;
    }
  }

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.syncChannel = new BroadcastChannel('bls_reactive_store_mesh');
        this.syncChannel.onmessage = (event) => {
          if (event.data && event.data.type === 'REACTIVE_DELTA') {
            this.applyIncomingDelta(event.data.delta, false);
          } else if (event.data && event.data.type === 'REACTIVE_DELTA_BATCH' && Array.isArray(event.data.deltas)) {
            this.applyIncomingDeltaBatch(event.data.deltas, false);
          }
        };
      } catch {
        this.syncChannel = null;
      }
    }
    this.bindLifecycleFlush();
  }

  private bindLifecycleFlush(): void {
    if (this.lifecycleFlushBound || typeof window === 'undefined') return;
    this.lifecycleFlushBound = true;
    const handleFlush = () => {
      this.flushPersistenceNow();
    };
    window.addEventListener('pagehide', handleFlush);
    window.addEventListener('beforeunload', handleFlush);
  }

  public flushPersistenceNow(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.pendingPersist.size === 0 || typeof localStorage === 'undefined') {
      this.pendingPersist.clear();
      return;
    }
    const entries = Array.from(this.pendingPersist.values());
    this.pendingPersist.clear();
    for (const { storageKey, items } of entries) {
      this.persistCollectionToLocalStorage(storageKey, items, undefined, false);
    }
  }

  private scheduleCoalescedPersist(cacheKey: string, storageKey: string, items: any[]): void {
    this.bindLifecycleFlush();
    this.pendingPersist.set(cacheKey, { storageKey, items });
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushPersistenceNow();
    }, COALESCE_DEBOUNCE_MS);
  }

  private rebuildIndex(cacheKey: string, items: any[]): Map<string, number> {
    const map = new Map<string, number>();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.id !== undefined && item.id !== null) {
        map.set(String(item.id), i);
      }
    }
    this.idIndex.set(cacheKey, map);
    return map;
  }

  private getOrCreateIndex(cacheKey: string, items: any[]): Map<string, number> {
    const existing = this.idIndex.get(cacheKey);
    if (existing) return existing;
    return this.rebuildIndex(cacheKey, items);
  }

  private getOrCreateMetaMap(cacheKey: string): Map<string, RecordVersionMeta> {
    let map = this.recordMeta.get(cacheKey);
    if (!map) {
      map = new Map<string, RecordVersionMeta>();
      this.recordMeta.set(cacheKey, map);
    }
    return map;
  }

  private recordLocalCommit(
    cacheKey: string,
    id: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    updatedAt?: string
  ): void {
    const now = Date.now();
    if (this.recentLocalCommits.size > 1000) {
      for (const [k, v] of this.recentLocalCommits) {
        if (v.expiresAt <= now) this.recentLocalCommits.delete(k);
      }
    }
    this.recentLocalCommits.set(`${cacheKey}:${id}`, {
      updatedAt: updatedAt || '',
      mutationType,
      expiresAt: now + RECENT_COMMIT_TTL_MS,
    });
  }

  private isRedundantLocalEcho(
    cacheKey: string,
    id: string,
    delta: DeltaMutation
  ): boolean {
    if (delta.deviceId && delta.deviceId === this.deviceId) {
      return true;
    }
    if (delta.deviceId !== 'supabase-realtime') {
      return false;
    }
    const key = `${cacheKey}:${id}`;
    const recent = this.recentLocalCommits.get(key);
    if (!recent) return false;
    if (recent.expiresAt <= Date.now()) {
      this.recentLocalCommits.delete(key);
      return false;
    }
    if (delta.mutationType === 'DELETE' && recent.mutationType === 'DELETE') {
      this.recentLocalCommits.delete(key);
      return true;
    }
    const incomingUpdatedAt = typeof delta.item?.updatedAt === 'string' ? delta.item.updatedAt : '';
    if (recent.updatedAt && incomingUpdatedAt && recent.updatedAt === incomingUpdatedAt) {
      return true;
    }
    return false;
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
      const cached = this.memoryCache.get(cacheKey)! as T[];
      if (!this.idIndex.has(cacheKey)) {
        this.rebuildIndex(cacheKey, cached);
      }
      return cached;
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
    this.rebuildIndex(cacheKey, data);
    return data;
  }

  public getById<T>(rawResource: string, id: string, tenantIdOverride?: string): T | undefined {
    if (!id) return undefined;
    const resource = normalizeResource(rawResource);
    const tenantId = this.resolveBucketTenantId(tenantIdOverride);
    const collection = this.getCollection<T>(resource, tenantId);
    const cacheKey = this.getCacheKey(resource, tenantId);
    const idx = this.idIndex.get(cacheKey)?.get(String(id));
    if (idx === undefined) return undefined;
    return collection[idx];
  }

  private commitCollection<T>(
    resource: string,
    tenantId: string,
    items: T[],
    options?: {
      skipIndexRebuild?: boolean;
      deferPersist?: boolean;
      skipNotify?: boolean;
      throwOnQuotaError?: boolean;
    }
  ): void {
    const cacheKey = this.getCacheKey(resource, tenantId);
    const storageKey = this.getStorageKey(resource, tenantId);

    this.memoryCache.set(cacheKey, items);
    if (!options?.skipIndexRebuild) {
      this.rebuildIndex(cacheKey, items);
    }

    const shouldDefer = Boolean(options?.deferPersist) || items.length > COALESCE_ITEM_THRESHOLD;
    if (shouldDefer) {
      this.scheduleCoalescedPersist(cacheKey, storageKey, items);
    } else {
      this.pendingPersist.delete(cacheKey);
      this.persistCollectionToLocalStorage(
        storageKey,
        items,
        resource,
        Boolean(options?.throwOnQuotaError)
      );
    }

    if (!options?.skipNotify && tenantId === this.getActiveTenantId()) {
      this.notifySubscribers(resource, items);
    }
  }

  public setCollection<T>(rawResource: string, items: T[], tenantIdOverride?: string): boolean {
    const resource = normalizeResource(rawResource);
    const tenantId = this.resolveBucketTenantId(tenantIdOverride);
    const prevItems = this.getCollection<T>(resource, tenantId);
    const changed = hasCollectionChanged(prevItems, items);
    this.commitCollection(resource, tenantId, items, { skipNotify: !changed });
    if (changed) {
      dispatchCollectionSync(resource, tenantId);
      if (tenantId === this.getActiveTenantId()) {
        this.dispatchResourceEvent(resource);
      }
    }
    return changed;
  }

  private isSuperAdminSession(options?: { superadminContext?: boolean }): boolean {
    if (options && typeof options === 'object' && options.superadminContext) return true;
    if (typeof localStorage === 'undefined') return false;
    const rawUser = localStorage.getItem('bls_user');
    if (rawUser !== this.lastRawBlsUser) {
      this.lastRawBlsUser = rawUser;
      this.cachedIsSuperAdmin = false;
      if (rawUser) {
        try {
          const parsed = JSON.parse(rawUser) as { role?: string };
          this.cachedIsSuperAdmin = parsed?.role === 'superadmin';
        } catch {
          this.cachedIsSuperAdmin = false;
        }
      }
    }
    return this.cachedIsSuperAdmin;
  }

  /**
   * Merge user records without letting stripped fields or empty strings wipe valid credentials.
   */
  private mergeUserRecordsNonDestructively(
    existing: any,
    incoming: any,
    options?: { allowTimestampedClear?: boolean }
  ): any {
    const merged = { ...existing, ...incoming };
    const existingPwdAt = parseTimestampMs(existing?.passwordUpdatedAt);
    const incomingPwdAt = parseTimestampMs(incoming?.passwordUpdatedAt);
    const hasNewerPasswordTimestamp =
      Boolean(options?.allowTimestampedClear) &&
      incomingPwdAt > 0 &&
      incomingPwdAt > existingPwdAt;

    const existingPinAt = parseTimestampMs(existing?.pinUpdatedAt);
    const incomingPinAt = parseTimestampMs(incoming?.pinUpdatedAt);
    const hasNewerPinTimestamp =
      Boolean(options?.allowTimestampedClear) &&
      incomingPinAt > 0 &&
      incomingPinAt > existingPinAt;

    const existingParentPwdAt = parseTimestampMs(existing?.parentAccessUpdatedAt);
    const incomingParentPwdAt = parseTimestampMs(incoming?.parentAccessUpdatedAt);
    const hasNewerParentPwdTimestamp =
      Boolean(options?.allowTimestampedClear) &&
      incomingParentPwdAt > 0 &&
      incomingParentPwdAt > existingParentPwdAt;

    const hasIncomingPasswordHash =
      typeof incoming?.passwordHash === 'string' && incoming.passwordHash.length > 0;
    const hasIncomingPlainPassword =
      typeof incoming?.password === 'string' && incoming.password.length > 0;
    if (!hasIncomingPasswordHash) {
      if (
        existing?.passwordHash &&
        (incoming?.passwordHash === undefined || !hasNewerPasswordTimestamp)
      ) {
        merged.passwordHash = existing.passwordHash;
      }
      if (!hasIncomingPlainPassword && existing?.password && !hasNewerPasswordTimestamp) {
        merged.password = existing.password;
      }
    }

    const hasIncomingPinHash =
      typeof incoming?.pinHash === 'string' && incoming.pinHash.length > 0;
    const hasIncomingPlainPin =
      typeof incoming?.pin === 'string' && incoming.pin.length > 0;
    if (!hasIncomingPinHash) {
      if (existing?.pinHash && (incoming?.pinHash === undefined || !hasNewerPinTimestamp)) {
        merged.pinHash = existing.pinHash;
      }
      if (!hasIncomingPlainPin && existing?.pin && !hasNewerPinTimestamp) {
        merged.pin = existing.pin;
      }
    }

    const hasIncomingParentAccess =
      typeof incoming?.parentAccessPassword === 'string' &&
      incoming.parentAccessPassword.length > 0;
    const hasIncomingParentAccessHash =
      typeof incoming?.parentAccessPasswordHash === 'string' &&
      incoming.parentAccessPasswordHash.length > 0;
    if (!hasIncomingParentAccessHash) {
      if (
        existing?.parentAccessPasswordHash &&
        (incoming?.parentAccessPasswordHash === undefined || !hasNewerParentPwdTimestamp)
      ) {
        merged.parentAccessPasswordHash = existing.parentAccessPasswordHash;
      }
      if (!hasIncomingParentAccess && existing?.parentAccessPassword) {
        if (incoming?.parentAccessPassword === undefined || !hasNewerParentPwdTimestamp) {
          merged.parentAccessPassword = existing.parentAccessPassword;
        }
      }
    }

    if (merged.password || merged.passwordHash || existing?.hasPassword) {
      merged.hasPassword = true;
    }
    if (merged.pin || merged.pinHash || existing?.hasPin) {
      merged.hasPin = true;
    }
    if (merged.parentAccessPassword || merged.parentAccessPasswordHash || existing?.hasParentPin) {
      merged.hasParentPin = true;
    }

    return merged;
  }

  private applySingleOpToWorkingList(
    workingList: any[],
    indexMap: Map<string, number>,
    metaMap: Map<string, RecordVersionMeta>,
    resource: string,
    targetTenantId: string,
    cacheKey: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: any,
    nowIso: string
  ): { committedItem: any; blocked?: boolean } {
    this.lamportClock += 1;
    const targetId = String(item?.id || this.generateUniqueId(resource));
    const fullItem = {
      ...item,
      id: targetId,
      tenantId: targetTenantId,
      updatedAt: nowIso,
    };

    const existingIdx = indexMap.get(targetId);
    const existing = existingIdx !== undefined ? workingList[existingIdx] : undefined;
    let committedItem: any = fullItem;

    if (mutationType === 'INSERT') {
      if (existingIdx !== undefined && existing) {
        committedItem =
          resource === 'users'
            ? this.mergeUserRecordsNonDestructively(existing, fullItem)
            : { ...existing, ...fullItem };
        workingList[existingIdx] = committedItem;
      } else {
        indexMap.set(targetId, workingList.length);
        workingList.push(fullItem);
      }
    } else if (mutationType === 'UPDATE') {
      if (existingIdx !== undefined && existing) {
        const nextUpdate = {
          ...fullItem,
          tenantId: item?.tenantId ? targetTenantId : existing.tenantId || targetTenantId,
        };
        committedItem =
          resource === 'users'
            ? this.mergeUserRecordsNonDestructively(existing, nextUpdate)
            : { ...existing, ...nextUpdate };
        workingList[existingIdx] = committedItem;
      } else {
        indexMap.set(targetId, workingList.length);
        workingList.push(fullItem);
      }
    } else if (mutationType === 'DELETE') {
      if (
        resource === 'users' &&
        (targetId === 'user-root-admin' ||
          targetId === 'user-superadmin' ||
          existing?.schoolId === 'ADM001' ||
          existing?.schoolId === 'SUP001' ||
          existing?.role === 'superadmin' ||
          existing?.role === 'admin')
      ) {
        return { committedItem: existing || fullItem, blocked: true };
      }
      committedItem = existing
        ? { ...existing, id: targetId, tenantId: existing.tenantId || targetTenantId }
        : fullItem;
      if (existingIdx !== undefined) {
        const lastIdx = workingList.length - 1;
        if (existingIdx !== lastIdx) {
          const lastItem = workingList[lastIdx];
          workingList[existingIdx] = lastItem;
          if (lastItem && lastItem.id !== undefined && lastItem.id !== null) {
            indexMap.set(String(lastItem.id), existingIdx);
          }
        }
        workingList.pop();
        indexMap.delete(targetId);
      }
      metaMap.delete(targetId);
    }

    if (mutationType !== 'DELETE') {
      metaMap.set(targetId, {
        lamportClock: this.lamportClock,
        updatedAtMs: parseTimestampMs(committedItem.updatedAt),
        deviceId: this.deviceId,
      });
    }
    this.recordLocalCommit(cacheKey, targetId, mutationType, committedItem.updatedAt);

    return { committedItem };
  }

  // ─────────────────────────────────────────
  // CRDT MUTATION ENGINE (0ms Optimistic)
  // ─────────────────────────────────────────
  public mutate<T extends { id?: string; tenantId?: string }>(
    rawResource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: T,
    options?: {
      silent?: boolean;
      force?: boolean;
      deferPersist?: boolean;
      skipP2P?: boolean;
      superadminContext?: boolean;
      targetTenantId?: string;
    }
  ): T {
    const resource = normalizeResource(rawResource);
    const activeTenantId = this.getActiveTenantId();
    const isSuperAdmin = this.isSuperAdminSession(options);

    const targetTenantId = options?.targetTenantId
      ? this.resolveBucketTenantId(options.targetTenantId)
      : isSuperAdmin && item?.tenantId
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

    const currentList = this.getCollection<any>(resource, targetTenantId);
    const cacheKey = this.getCacheKey(resource, targetTenantId);
    const indexMap = this.getOrCreateIndex(cacheKey, currentList);
    const metaMap = this.getOrCreateMetaMap(cacheKey);
    const workingList = currentList.slice();
    const nowIso = new Date().toISOString();

    const { committedItem, blocked } = this.applySingleOpToWorkingList(
      workingList,
      indexMap,
      metaMap,
      resource,
      targetTenantId,
      cacheKey,
      mutationType,
      item,
      nowIso
    );

    if (blocked) {
      return committedItem as T;
    }

    // 1. Commit to memory synchronously & persist (coalesced when >250 items)
    this.commitCollection(resource, targetTenantId, workingList, {
      skipIndexRebuild: true,
      deferPersist: options?.deferPersist,
      skipNotify: options?.silent,
    });

    // 3. Construct Delta Mutation using full merged entity
    const delta: DeltaMutation = {
      id: this.generateUniqueId('delta'),
      resource,
      mutationType,
      item: committedItem,
      tenantId: targetTenantId,
      lamportClock: this.lamportClock,
      deviceId: this.deviceId,
      timestamp: nowIso,
    };

    // 4. Broadcast delta to sibling tabs BEFORE firing UI event so they never read stale state
    try {
      this.syncChannel?.postMessage({ type: 'REACTIVE_DELTA', delta });
    } catch { /* ignore */ }

    // 5. Dispatch UI change event if mutation applies to currently active tenant
    if (!options?.silent && targetTenantId === activeTenantId) {
      this.emitResourceDelta(
        resource,
        mutationType,
        String(committedItem.id),
        targetTenantId,
        mutationType === 'DELETE' ? undefined : committedItem
      );
      this.dispatchResourceEvent(resource);
    }

    // 5. Broadcast to Tauri Native Mesh & SQLite changelog
    const targetId = String(committedItem.id);
    if (!options?.skipP2P) {
      try {
        import('./p2p/tauriP2P').then(({ tauriP2PEngine }) => {
          tauriP2PEngine.recordLocalMutation(resource, targetId, mutationType, committedItem);
        });
      } catch { /* ignore */ }
    }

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

  public mutateBatch<T extends { id?: string; tenantId?: string }>(
    rawResource: string,
    ops: Array<{ mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; item: T }>,
    options?: { superadminContext?: boolean; skipCloudEcho?: boolean; skipP2P?: boolean }
  ): T[] {
    if (!ops || ops.length === 0) return [];
    const resource = normalizeResource(rawResource);
    const activeTenantId = this.getActiveTenantId();
    const isSuperAdmin = this.isSuperAdminSession(options);

    // Group ops by resolved targetTenantId so multi-tenant superadmin batches remain strictly isolated
    const opsByTenant = new Map<string, Array<{ mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; item: T }>>();
    for (const op of ops) {
      const targetTenantId =
        isSuperAdmin && op.item?.tenantId
          ? op.item.tenantId === SUPERADMIN_TENANT_ID
            ? SUPERADMIN_TENANT_ID
            : normalizeTenantId(op.item.tenantId)
          : activeTenantId;

      let list = opsByTenant.get(targetTenantId);
      if (!list) {
        list = [];
        opsByTenant.set(targetTenantId, list);
      }
      list.push(op);
    }

    if (!isSuperAdmin) {
      for (const targetTenantId of opsByTenant.keys()) {
        const tenant = getTenantRecordById(targetTenantId);
        const effectiveStatus = getEffectiveTenantStatus(tenant);
        if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
          throw new Error(
            `Tenant "${targetTenantId}" is ${effectiveStatus}. Write mutations are blocked.`
          );
        }
      }
    }

    const committedAll: T[] = [];
    const allDeltas: DeltaMutation[] = [];
    const p2pOps: Array<{
      resource: string;
      targetId: string;
      mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
      committedItem: any;
    }> = [];
    const shouldPushCloud = !options?.skipCloudEcho && ALL_SYNCED_RESOURCES.includes(resource);
    const shouldBroadcastP2P = !options?.skipP2P;
    const nowIso = new Date().toISOString();

    for (const [targetTenantId, tenantOps] of opsByTenant) {
      const currentList = this.getCollection<any>(resource, targetTenantId);
      const cacheKey = this.getCacheKey(resource, targetTenantId);
      const indexMap = this.getOrCreateIndex(cacheKey, currentList);
      const metaMap = this.getOrCreateMetaMap(cacheKey);
      const workingList = currentList.slice();

      const tenantDeltas: DeltaMutation[] = [];

      for (const { mutationType, item } of tenantOps) {
        const { committedItem, blocked } = this.applySingleOpToWorkingList(
          workingList,
          indexMap,
          metaMap,
          resource,
          targetTenantId,
          cacheKey,
          mutationType,
          item,
          nowIso
        );
        committedAll.push(committedItem as T);
        if (blocked) continue;

        const batchDelta: DeltaMutation = {
          id: this.generateUniqueId('delta'),
          resource,
          mutationType,
          item: committedItem,
          tenantId: targetTenantId,
          lamportClock: this.lamportClock,
          deviceId: this.deviceId,
          timestamp: nowIso,
        };
        allDeltas.push(batchDelta);
        tenantDeltas.push(batchDelta);

        if (shouldBroadcastP2P) {
          p2pOps.push({
            resource,
            targetId: String(committedItem.id),
            mutationType,
            committedItem,
          });
        }

        if (shouldPushCloud) {
          void pushMutationToSupabase(resource, mutationType, committedItem).catch(() => {});
        }
      }

      this.commitCollection(resource, targetTenantId, workingList, {
        skipIndexRebuild: true,
        deferPersist: true,
      });

      if (targetTenantId === activeTenantId) {
        if (tenantDeltas.length <= 50) {
          for (const d of tenantDeltas) {
            this.emitResourceDelta(
              resource,
              d.mutationType,
              String(d.item?.id ?? ''),
              targetTenantId,
              d.mutationType === 'DELETE' ? undefined : d.item
            );
          }
        } else {
          dispatchCollectionSync(resource, targetTenantId);
        }
        this.dispatchResourceEvent(resource);
      }
    }

    if (allDeltas.length > 0) {
      try {
        this.syncChannel?.postMessage({ type: 'REACTIVE_DELTA_BATCH', deltas: allDeltas });
      } catch { /* ignore */ }
    }

    if (p2pOps.length > 0) {
      try {
        import('./p2p/tauriP2P')
          .then(({ tauriP2PEngine }) => {
            for (const op of p2pOps) {
              tauriP2PEngine.recordLocalMutation(
                op.resource,
                op.targetId,
                op.mutationType,
                op.committedItem
              );
            }
          })
          .catch(() => { /* ignore */ });
      } catch { /* ignore */ }
    }

    return committedAll;
  }

  /**
   * Reset in-memory cache and Supabase realtime subscription when switching / impersonating tenants.
   */
  public resetTenantRuntime(tenantId?: string): void {
    const nextTenantId = this.resolveBucketTenantId(tenantId);
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.pendingPersist.clear();
    this.memoryCache.clear();
    this.idIndex.clear();
    this.recordMeta.clear();
    this.recentLocalCommits.clear();
    this.lastRawBlsUser = undefined;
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
   * Pass `forceRefresh = true` from Sync Now buttons or post-login hooks to pull live changes immediately.
   */
  public initSupabaseCloudSync(forceRefresh = false): Promise<void> {
    const activeTenantId = this.getActiveTenantId();
    if (!forceRefresh && this.supabaseBootPromise && this.supabaseBootTenantId === activeTenantId) {
      return this.supabaseBootPromise;
    }

    const epoch = ++this.supabaseBootEpoch;
    const previousTenantId = this.supabaseBootTenantId;
    this.supabaseBootTenantId = activeTenantId;

    const bootPromise = (async () => {
      // One-time safe purge of stale pre-launch local caches & outbox mutations before syncing
      try {
        const launchCfg = getFinanceLaunchConfig(getTenantRecordById(activeTenantId));
        if (purgePreLaunchFinancialCachesOnce(activeTenantId, launchCfg)) {
          for (const res of ['feeRecords', 'expenses', 'dailyClosings', 'parentNotifications']) {
            const cacheKey = this.getCacheKey(res, activeTenantId);
            this.memoryCache.delete(cacheKey);
            this.idIndex.delete(cacheKey);
            this.recordMeta.delete(cacheKey);
            this.pendingPersist.delete(cacheKey);
          }
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            this.dispatchResourceEvent('feeRecords');
            this.dispatchResourceEvent('expenses');
          }
        }
      } catch {
        // Non-fatal
      }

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
          const changed = this.setCollection(res, items, activeTenantId);
          if (changed && activeTenantId === this.getActiveTenantId()) {
            this.dispatchResourceEvent(res);
          }
        },
        onRemoteDelta: (resource, mutationType, item) => {
          this.applyIncomingDelta(
            {
              id: this.generateUniqueId('sb-rt'),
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
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ReactiveStore] Supabase bootstrap warning:', err);
      connectionMonitor.recordSyncError(msg);
      if (epoch === this.supabaseBootEpoch) {
        this.supabaseBootPromise = null;
        this.supabaseBootTenantId = null;
      }
      if (forceRefresh) {
        throw err instanceof Error ? err : new Error(msg);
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
        const changed = this.setCollection(resource, items, tenantId);
        if (changed && tenantId === this.getActiveTenantId()) {
          this.dispatchResourceEvent(resource);
        }
      },
      tenantId
    );
    return merged as T[];
  }

  private mergeAttendanceIncomingItem(
    existing: any,
    incoming: any,
    existingTs: number,
    incomingTs: number,
    existingClock: number,
    incomingClock: number
  ): any | null {
    const existingLocked = existing.isLocked !== false;
    const incomingLocked = incoming.isLocked !== false;
    const incomingIsNewer =
      existingTs > 0 && incomingTs > 0
        ? incomingTs > existingTs || (incomingTs === existingTs && incomingClock > existingClock)
        : incomingTs > existingTs || incomingClock > existingClock;

    const isExplicitNewerUnlock =
      existingLocked &&
      incoming.isLocked === false &&
      (incomingTs > existingTs ||
        (existingTs === 0 && incomingTs === 0 && incomingClock > existingClock));

    if (existingLocked && incoming.isLocked === false && !isExplicitNewerUnlock) {
      // Stale or concurrent unlocked delta must never unlock an already-locked register
      if (incomingTs > 0 && existingTs > 0 && incomingTs <= existingTs) {
        return null;
      }
      if (incomingTs === 0 && existingTs === 0 && incomingClock <= existingClock) {
        return null;
      }
    }

    const existingRecs: any[] = Array.isArray(existing.records) ? existing.records : [];
    const incomingRecs: any[] = Array.isArray(incoming.records) ? incoming.records : [];

    let mergedRecords: any[];
    if (incomingRecs.length === 0 && incomingIsNewer && !existingLocked) {
      mergedRecords = [];
    } else {
      const byStudentId = new Map<string, any>();
      const preferIncoming =
        (incomingLocked && !existingLocked) ||
        (incomingLocked === existingLocked && (incomingIsNewer || incomingTs === existingTs));

      const lowerPriority = preferIncoming ? existingRecs : incomingRecs;
      const higherPriority = preferIncoming ? incomingRecs : existingRecs;
      for (const rec of lowerPriority) {
        if (rec?.studentId) byStudentId.set(String(rec.studentId), rec);
      }
      for (const rec of higherPriority) {
        if (rec?.studentId) byStudentId.set(String(rec.studentId), rec);
      }
      mergedRecords = Array.from(byStudentId.values());
    }

    const nextIsLocked = existingLocked
      ? isExplicitNewerUnlock
        ? false
        : existing.isLocked ?? true
      : incomingLocked
        ? incoming.isLocked ?? true
        : false;

    const base = incomingIsNewer ? { ...existing, ...incoming } : { ...incoming, ...existing };
    return {
      ...base,
      id: existing.id || incoming.id,
      tenantId: existing.tenantId || incoming.tenantId,
      isLocked: nextIsLocked,
      records: mergedRecords,
      updatedAt:
        incomingTs >= existingTs
          ? incoming.updatedAt || existing.updatedAt
          : existing.updatedAt || incoming.updatedAt,
    };
  }

  private applyIncomingDeltaToWorkingList(
    workingList: any[],
    indexMap: Map<string, number>,
    metaMap: Map<string, RecordVersionMeta>,
    cacheKey: string,
    activeTenantId: string,
    delta: DeltaMutation
  ): { applied: boolean; committedItem?: any } {
    const rawTargetId = delta.item?.id;
    if (rawTargetId === undefined || rawTargetId === null) return { applied: false };
    const targetId = String(rawTargetId);

    if (this.isRedundantLocalEcho(cacheKey, targetId, delta)) {
      return { applied: false };
    }

    const resource = normalizeResource(delta.resource);
    const existingIdx = indexMap.get(targetId);
    const existing = existingIdx !== undefined ? workingList[existingIdx] : undefined;
    const existingMeta = metaMap.get(targetId);
    const incomingClock = typeof delta.lamportClock === 'number' ? delta.lamportClock : 0;
    const existingClock = existingMeta?.lamportClock ?? 0;
    const incomingTs =
      parseTimestampMs(delta.item?.updatedAt) || parseTimestampMs(delta.timestamp);
    const existingTs = parseTimestampMs(existing?.updatedAt);

    const stampedItem =
      delta.mutationType === 'DELETE'
        ? delta.item
        : { ...delta.item, id: targetId, tenantId: delta.item.tenantId || activeTenantId };

    if (delta.mutationType === 'INSERT') {
      let committedItem: any = stampedItem;
      if (existingIdx === undefined || !existing) {
        indexMap.set(targetId, workingList.length);
        workingList.push(stampedItem);
      } else if (resource === 'attendance') {
        const merged = this.mergeAttendanceIncomingItem(
          existing,
          stampedItem,
          existingTs,
          incomingTs,
          existingClock,
          incomingClock
        );
        if (!merged) return { applied: false };
        committedItem = merged;
        workingList[existingIdx] = merged;
      } else {
        // LWW check on upsert-style INSERT collision
        if (existingTs > 0 && incomingTs > 0 && incomingTs < existingTs) {
          return { applied: false };
        }
        committedItem =
          resource === 'users'
            ? this.mergeUserRecordsNonDestructively(existing, stampedItem, {
                allowTimestampedClear: true,
              })
            : { ...existing, ...stampedItem };
        workingList[existingIdx] = committedItem;
      }
      metaMap.set(targetId, {
        lamportClock: Math.max(existingClock, incomingClock),
        updatedAtMs: Math.max(existingTs, incomingTs),
        deviceId: delta.deviceId || '',
      });
      return { applied: true, committedItem };
    }

    if (delta.mutationType === 'UPDATE') {
      let committedItem: any = stampedItem;
      if (existingIdx !== undefined && existing) {
        if (resource === 'attendance') {
          const merged = this.mergeAttendanceIncomingItem(
            existing,
            stampedItem,
            existingTs,
            incomingTs,
            existingClock,
            incomingClock
          );
          if (!merged) return { applied: false };
          committedItem = merged;
          workingList[existingIdx] = merged;
        } else {
          // LWW conflict guard: reject stale updates by updatedAt or Lamport clock
          if (existingTs > 0 && incomingTs > 0) {
            if (incomingTs < existingTs) {
              return { applied: false };
            }
            if (
              incomingTs === existingTs &&
              existingClock > 0 &&
              incomingClock > 0 &&
              incomingClock <= existingClock
            ) {
              return { applied: false };
            }
          } else if (
            existingClock > 0 &&
            incomingClock > 0 &&
            incomingClock < existingClock
          ) {
            return { applied: false };
          }

          committedItem =
            resource === 'users'
              ? this.mergeUserRecordsNonDestructively(existing, stampedItem, {
                  allowTimestampedClear: true,
                })
              : { ...existing, ...stampedItem };
          workingList[existingIdx] = committedItem;
        }
      } else {
        indexMap.set(targetId, workingList.length);
        workingList.push(stampedItem);
      }
      metaMap.set(targetId, {
        lamportClock: Math.max(existingClock, incomingClock),
        updatedAtMs: Math.max(existingTs, incomingTs),
        deviceId: delta.deviceId || '',
      });
      return { applied: true, committedItem };
    }

    if (delta.mutationType === 'DELETE') {
      if (existingIdx === undefined) {
        return { applied: false };
      }
      if (
        resource === 'users' &&
        (targetId === 'user-root-admin' ||
          targetId === 'user-superadmin' ||
          existing?.schoolId === 'ADM001' ||
          existing?.schoolId === 'SUP001' ||
          existing?.role === 'superadmin' ||
          existing?.role === 'admin')
      ) {
        return { applied: false };
      }
      const lastIdx = workingList.length - 1;
      if (existingIdx !== lastIdx) {
        const lastItem = workingList[lastIdx];
        workingList[existingIdx] = lastItem;
        if (lastItem && lastItem.id !== undefined && lastItem.id !== null) {
          indexMap.set(String(lastItem.id), existingIdx);
        }
      }
      workingList.pop();
      indexMap.delete(targetId);
      metaMap.delete(targetId);
      return { applied: true, committedItem: existing };
    }

    return { applied: false };
  }

  private validateAndNormalizeDelta(
    delta: DeltaMutation,
    activeTenantId: string
  ): { resource: string; tenantId: string } | null {
    if (!delta || !delta.resource || !delta.item) return null;
    const rawDeltaTenant =
      typeof delta.tenantId === 'string' && delta.tenantId.trim()
        ? delta.tenantId.trim()
        : typeof delta.item?.tenantId === 'string' && delta.item.tenantId.trim()
          ? delta.item.tenantId.trim()
          : '';
    if (!rawDeltaTenant) {
      return null;
    }

    const resource = normalizeResource(delta.resource);
    const deltaTenantId =
      rawDeltaTenant === SUPERADMIN_TENANT_ID
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(rawDeltaTenant);

    // Prevent cross-tenant BroadcastChannel/Realtime pollution
    if (deltaTenantId !== activeTenantId) {
      return null;
    }

    if (delta.lamportClock >= this.lamportClock) {
      this.lamportClock = delta.lamportClock + 1;
    }

    return { resource, tenantId: deltaTenantId };
  }

  // ─────────────────────────────────────────
  // INCOMING DELTA INGESTION & CONFLICT MERGE
  // ─────────────────────────────────────────
  public applyIncomingDelta(delta: DeltaMutation, broadcastLocally: boolean = false) {
    const activeTenantId = this.getActiveTenantId();
    const resolved = this.validateAndNormalizeDelta(delta, activeTenantId);
    if (!resolved) return;

    const { resource } = resolved;
    const currentList = this.getCollection<any>(resource, activeTenantId);
    const cacheKey = this.getCacheKey(resource, activeTenantId);
    const indexMap = this.getOrCreateIndex(cacheKey, currentList);
    const metaMap = this.getOrCreateMetaMap(cacheKey);
    const workingList = currentList.slice();

    const { applied, committedItem } = this.applyIncomingDeltaToWorkingList(
      workingList,
      indexMap,
      metaMap,
      cacheKey,
      activeTenantId,
      delta
    );
    if (!applied) return;

    this.commitCollection(resource, activeTenantId, workingList, { skipIndexRebuild: true });
    this.emitResourceDelta(
      resource,
      delta.mutationType,
      String(delta.item?.id ?? committedItem?.id ?? ''),
      activeTenantId,
      delta.mutationType === 'DELETE' ? undefined : committedItem
    );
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

  public applyIncomingDeltaBatch(deltas: DeltaMutation[], broadcastLocally: boolean = false) {
    if (!Array.isArray(deltas) || deltas.length === 0) return;
    const activeTenantId = this.getActiveTenantId();
    const deltasByResource = new Map<string, DeltaMutation[]>();

    for (const delta of deltas) {
      const resolved = this.validateAndNormalizeDelta(delta, activeTenantId);
      if (!resolved) continue;
      let group = deltasByResource.get(resolved.resource);
      if (!group) {
        group = [];
        deltasByResource.set(resolved.resource, group);
      }
      group.push(delta);
    }

    const broadcastDeltas: DeltaMutation[] = [];

    for (const [resource, resourceDeltas] of deltasByResource) {
      const currentList = this.getCollection<any>(resource, activeTenantId);
      const cacheKey = this.getCacheKey(resource, activeTenantId);
      const indexMap = this.getOrCreateIndex(cacheKey, currentList);
      const metaMap = this.getOrCreateMetaMap(cacheKey);
      const workingList = currentList.slice();
      const appliedPayloads: Array<{ mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; id: string; item?: any }> = [];

      for (const delta of resourceDeltas) {
        const { applied, committedItem } = this.applyIncomingDeltaToWorkingList(
          workingList,
          indexMap,
          metaMap,
          cacheKey,
          activeTenantId,
          delta
        );
        if (applied) {
          appliedPayloads.push({
            mutationType: delta.mutationType,
            id: String(delta.item?.id ?? committedItem?.id ?? ''),
            item: delta.mutationType === 'DELETE' ? undefined : committedItem,
          });
          if (broadcastLocally) {
            broadcastDeltas.push({ ...delta, resource, tenantId: activeTenantId });
          }
        }
      }

      if (appliedPayloads.length > 0) {
        this.commitCollection(resource, activeTenantId, workingList, {
          skipIndexRebuild: true,
          deferPersist: true,
        });
        if (appliedPayloads.length <= 50) {
          for (const p of appliedPayloads) {
            this.emitResourceDelta(resource, p.mutationType, p.id, activeTenantId, p.item);
          }
        } else {
          dispatchCollectionSync(resource, activeTenantId);
        }
        this.dispatchResourceEvent(resource);
      }
    }

    if (broadcastLocally && broadcastDeltas.length > 0) {
      try {
        this.syncChannel?.postMessage({
          type: 'REACTIVE_DELTA_BATCH',
          deltas: broadcastDeltas,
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

  /**
   * Targeted subscription for a single normalized resource — unrelated
   * collection writes will never wake this callback.
   */
  public subscribeResource(rawResource: string, subscriber: StoreSubscriber) {
    const resource = normalizeResource(rawResource);
    let bucket = this.subscribersByResource.get(resource);
    if (!bucket) {
      bucket = new Set();
      this.subscribersByResource.set(resource, bucket);
    }
    bucket.add(subscriber);
    return () => {
      const current = this.subscribersByResource.get(resource);
      if (!current) return;
      current.delete(subscriber);
      if (current.size === 0) {
        this.subscribersByResource.delete(resource);
      }
    };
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
    const scoped = this.subscribersByResource.get(resource);
    if (scoped) {
      scoped.forEach((cb) => {
        try {
          cb(resource, data);
        } catch (e) {
          console.error('[ReactiveStore] Resource subscriber callback error:', e);
        }
      });
    }
  }

  private emitResourceDelta(
    resource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    id: string,
    tenantId: string,
    item?: any
  ): void {
    if (typeof window === 'undefined' || !id) return;
    if (mutationType === 'DELETE') {
      dispatchResourceDelta({ resource, mutationType: 'DELETE', id, tenantId });
    } else {
      dispatchResourceDelta({ resource, mutationType, id, item, tenantId });
    }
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
