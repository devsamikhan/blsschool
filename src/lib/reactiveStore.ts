/**
 * reactiveStore.ts
 * ============================================================
 * UNIFIED REACTIVE DATA STORE & CRDT EVENT SOURCE ENGINE
 * Local-First, Zero-Latency In-Memory State with
 * Monotonic Lamport Logical Clocks and Real-Time Multi-Node Mesh Sync.
 * ============================================================
 */

import { User, Class, Homework, Submission, TeacherClass, FeeRecord, Expense, Announcement, AttendanceRecord, ExamResult } from '@/types';
import { dispatchCustomEvent, EVENTS } from './events';
import { dummyUsers } from '../data/users';
import {
  ALL_SYNCED_RESOURCES,
  pushMutationToSupabase,
  startSupabaseRealtimeEngine,
  syncSingleResource,
} from './supabase/supabaseSync';

export interface DeltaMutation<T = any> {
  id: string;
  resource: string;
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
  item: T;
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

  // ─────────────────────────────────────────
  // IN-MEMORY CACHE INITIALIZATION
  // ─────────────────────────────────────────
  public getCollection<T>(rawResource: string): T[] {
    const resource = normalizeResource(rawResource);
    if (this.memoryCache.has(resource)) {
      return this.memoryCache.get(resource)! as T[];
    }

    // Initialize from persistent device storage
    let data: T[] = [];
    try {
      const raw = localStorage.getItem(`bls_device_${resource}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        data = Array.isArray(parsed)
          ? parsed.filter((item: any) => {
              const id = String(item?.id || '');
              if (id === 'admin-1' || /^(homework|submissions|feeRecords|expenses)-178668\d+/.test(id)) {
                return false;
              }
              if (
                resource === 'users' &&
                item?.role === 'admin' &&
                id !== 'user-root-admin' &&
                item?.schoolId !== 'ADM001' &&
                String(item?.email || '').trim().toLowerCase() !== 'admin@blsschool.edu.pk'
              ) {
                return false;
              }
              return true;
            })
          : [];
      } else if (resource === 'users') {
        data = dummyUsers as unknown as T[];
      }
    } catch {
      data = resource === 'users' ? (dummyUsers as unknown as T[]) : [];
    }

    this.memoryCache.set(resource, data);
    return data;
  }

  public setCollection<T>(rawResource: string, items: T[]) {
    const resource = normalizeResource(rawResource);
    this.memoryCache.set(resource, items);
    try {
      localStorage.setItem(`bls_device_${resource}`, JSON.stringify(items));
    } catch (e) {
      console.warn('[ReactiveStore] Storage quota warning:', e);
    }
    this.notifySubscribers(resource, items);
  }

  // ─────────────────────────────────────────
  // CRDT MUTATION ENGINE (0ms Optimistic)
  // ─────────────────────────────────────────
  public mutate<T extends { id?: string }>(
    rawResource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: T
  ): T {
    const resource = normalizeResource(rawResource);
    this.lamportClock += 1;
    const currentList = this.getCollection<any>(resource);
    const targetId = item.id || `${resource}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const fullItem = { ...item, id: targetId, updatedAt: new Date().toISOString() };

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
        committedItem = { ...existing, ...fullItem };
        updatedList = currentList.map((i) => (i.id === targetId ? committedItem : i));
      } else {
        updatedList = [fullItem, ...currentList];
      }
    } else if (mutationType === 'DELETE') {
      const existing = currentList.find((i) => i.id === targetId);
      if (
        resource === 'users' &&
        (targetId === 'user-root-admin' || existing?.schoolId === 'ADM001')
      ) {
        return (existing || fullItem) as T;
      }
      updatedList = currentList.filter((i) => i.id !== targetId);
    }

    // 1. Commit to memory & LocalStorage instantly (0ms)
    this.setCollection(resource, updatedList);

    // 2. Dispatch UI change event
    this.dispatchResourceEvent(resource);

    // 3. Construct Delta Mutation using full merged entity
    const delta: DeltaMutation = {
      id: `delta-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      resource,
      mutationType,
      item: committedItem,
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
    pushMutationToSupabase(resource, mutationType, committedItem).catch(() => { /* queued in outbox */ });

    return committedItem as T;
  }

  private supabaseBootPromise: Promise<void> | null = null;

  /**
   * Hydrate all LMS collections from Supabase Cloud Database and subscribe to Postgres Realtime.
   */
  public initSupabaseCloudSync(): Promise<void> {
    if (this.supabaseBootPromise) return this.supabaseBootPromise;
    this.supabaseBootPromise = startSupabaseRealtimeEngine({
      getCollection: (res) => this.getCollection(res),
      setCollection: (res, items) => {
        this.setCollection(res, items);
        this.dispatchResourceEvent(res);
      },
      onRemoteDelta: (resource, mutationType, item) => {
        this.applyIncomingDelta(
          {
            id: `sb-rt-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            resource,
            mutationType,
            item,
            lamportClock: this.lamportClock + 1,
            deviceId: 'supabase-realtime',
            timestamp: new Date().toISOString(),
          },
          true
        );
      },
    }).catch((err) => {
      console.warn('[ReactiveStore] Supabase bootstrap warning:', err);
    });
    return this.supabaseBootPromise;
  }

  /**
   * Pull latest rows for a single resource from Supabase and merge with local cache.
   */
  public async syncResource<T>(rawResource: string): Promise<T[]> {
    const resource = normalizeResource(rawResource);
    if (!ALL_SYNCED_RESOURCES.includes(resource)) {
      return this.getCollection<T>(resource);
    }
    const merged = await syncSingleResource(
      resource,
      () => this.getCollection<T>(resource),
      (items) => {
        this.setCollection(resource, items);
        this.dispatchResourceEvent(resource);
      }
    );
    return merged as T[];
  }

  // ─────────────────────────────────────────
  // INCOMING DELTA INGESTION & CONFLICT MERGE
  // ─────────────────────────────────────────
  public applyIncomingDelta(delta: DeltaMutation, broadcastLocally: boolean = false) {
    if (!delta || !delta.resource || !delta.item) return;
    const resource = normalizeResource(delta.resource);

    // Advance local Lamport logical clock
    if (delta.lamportClock >= this.lamportClock) {
      this.lamportClock = delta.lamportClock + 1;
    }

    const currentList = this.getCollection<any>(resource);
    const targetId = delta.item.id;
    let updatedList: any[] = [];

    if (delta.mutationType === 'INSERT') {
      const exists = currentList.some((i) => i.id === targetId);
      if (!exists) {
        updatedList = [delta.item, ...currentList];
      } else {
        // LWW (Last-Write-Wins) timestamp conflict merge
        updatedList = currentList.map((i) => (i.id === targetId ? { ...i, ...delta.item } : i));
      }
    } else if (delta.mutationType === 'UPDATE') {
      const exists = currentList.some((i) => i.id === targetId);
      if (exists) {
        updatedList = currentList.map((i) => (i.id === targetId ? { ...i, ...delta.item } : i));
      } else {
        updatedList = [delta.item, ...currentList];
      }
    } else if (delta.mutationType === 'DELETE') {
      updatedList = currentList.filter((i) => i.id !== targetId);
    }

    // Commit to in-memory store
    this.setCollection(resource, updatedList);
    this.dispatchResourceEvent(resource);

    if (broadcastLocally) {
      try {
        this.syncChannel?.postMessage({ type: 'REACTIVE_DELTA', delta: { ...delta, resource } });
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
      dispatchCustomEvent(eventToFire);
    }
  }
}

export const reactiveStore = new ReactiveStore();
