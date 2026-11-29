import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient, isSupabaseConfigured } from './client';
import { dispatchCustomEvent, EVENTS } from '../events';

export interface SupabaseSyncStatus {
  enabled: boolean;
  connected: boolean;
  lastSyncedAt: string | null;
  pendingOutboxCount: number;
  lastError: string | null;
}

interface OutboxEntry {
  id: string;
  resource: string;
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
  item: Record<string, any>;
  queuedAt: string;
}

const OUTBOX_KEY = 'bls_supabase_outbox_v1';
const DEFAULT_TENANT = 'bls-esakhel-main';

export const RESOURCE_TO_TABLE: Record<string, string> = {
  users: 'users',
  classes: 'classes',
  teacherClasses: 'teacher_classes',
  homework: 'homework',
  submissions: 'submissions',
  attendance: 'attendance_records',
  feeRecords: 'fee_records',
  expenses: 'expenses',
  dailyClosings: 'daily_closings',
  announcements: 'announcements',
  parentNotifications: 'parent_notifications',
  examResults: 'exam_results',
  admissions: 'admissions',
  contactInquiries: 'contact_inquiries',
  news: 'news_items',
  inventory: 'inventory_items',
  activityLogs: 'activity_logs',
};

export const TABLE_TO_RESOURCE: Record<string, string> = Object.fromEntries(
  Object.entries(RESOURCE_TO_TABLE).map(([res, tbl]) => [tbl, res])
);

export const ALL_SYNCED_RESOURCES = Object.keys(RESOURCE_TO_TABLE);

let realtimeChannel: RealtimeChannel | null = null;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let onlineListenerBound = false;

const statusState: SupabaseSyncStatus = {
  enabled: isSupabaseConfigured(),
  connected: false,
  lastSyncedAt: null,
  pendingOutboxCount: 0,
  lastError: null,
};

function notifyStatusChange() {
  if (typeof window !== 'undefined') {
    dispatchCustomEvent(EVENTS.AGENT_EVENT, {
      source: 'supabase-sync',
      status: { ...statusState },
    });
  }
}

export function getSupabaseSyncStatus(): SupabaseSyncStatus {
  statusState.pendingOutboxCount = readOutbox().length;
  return { ...statusState };
}

function readOutbox(): OutboxEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    return raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(entries: OutboxEntry[]) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(entries));
    statusState.pendingOutboxCount = entries.length;
  } catch {
    // Ignore storage quota errors
  }
}

function enqueueOutbox(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  item: Record<string, any>
) {
  const queue = readOutbox().filter(
    (e) => !(e.resource === resource && e.item?.id === item?.id)
  );
  queue.push({
    id: item.id || `${resource}-${Date.now()}`,
    resource,
    mutationType,
    item,
    queuedAt: new Date().toISOString(),
  });
  writeOutbox(queue);
  notifyStatusChange();
}

/**
 * Convert an app entity into normalized Postgres columns + full JSONB payload.
 */
export function buildSupabaseRow(resource: string, rawItem: Record<string, any>): Record<string, any> {
  const nowIso = new Date().toISOString();
  const item = {
    ...rawItem,
    id: String(rawItem.id),
    tenantId: rawItem.tenantId || DEFAULT_TENANT,
    updatedAt: rawItem.updatedAt || nowIso,
    createdAt: rawItem.createdAt || nowIso,
  };

  const base = {
    id: item.id,
    tenant_id: item.tenantId,
    data: item,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  };

  switch (resource) {
    case 'users':
      return {
        ...base,
        school_id: item.schoolId || null,
        reg_no: item.regNo || null,
        name: item.name || '',
        email: item.email || '',
        role: item.role || 'student',
        phone: item.phone || '',
        whatsapp_phone: item.whatsappPhone || '',
        parent_access_password: item.parentAccessPassword || '',
        pin: item.pin || '',
        password: item.password || '',
        class_id: item.classId || '',
        student_ids: Array.isArray(item.studentIds) ? item.studentIds : [],
        status: item.status || 'active',
        student_lifecycle_status: item.studentLifecycleStatus || 'active',
      };
    case 'classes':
      return {
        ...base,
        name: item.name || '',
        section: item.section || '',
        teacher_id: item.teacherId || '',
        student_ids: Array.isArray(item.studentIds) ? item.studentIds : [],
        default_monthly_fee: Number(item.defaultMonthlyFee ?? 0),
        default_admission_fee: Number(item.defaultAdmissionFee ?? 0),
        default_annual_charges: Number(item.defaultAnnualCharges ?? 0),
        default_other_charges: Number(item.defaultOtherCharges ?? 0),
        due_day_of_month: Number(item.dueDayOfMonth ?? 8),
        default_late_fine: Number(item.defaultLateFine ?? 300),
      };
    case 'teacherClasses':
      return {
        ...base,
        teacher_id: item.teacherId || '',
        class_id: item.classId || '',
        subject: item.subject || '',
      };
    case 'homework':
      return {
        ...base,
        title: item.title || '',
        subject: item.subject || '',
        class_id: item.classId || '',
        due_date: item.dueDate || '',
        created_by: item.createdBy || '',
        status: item.status || 'active',
      };
    case 'submissions':
      return {
        ...base,
        homework_id: item.homeworkId || '',
        student_id: item.studentId || '',
        status: item.status || 'pending',
        marks: item.marks ?? null,
        submitted_at: item.submittedAt || '',
      };
    case 'attendance':
      return {
        ...base,
        class_id: item.classId || '',
        class_name: item.className || '',
        date: item.date || '',
        marked_by: item.markedBy || '',
        marked_by_name: item.markedByName || '',
        is_locked: item.isLocked ?? true,
        submitted_at: item.submittedAt || nowIso,
        records: Array.isArray(item.records) ? item.records : [],
      };
    case 'feeRecords':
      return {
        ...base,
        student_id: item.studentId || '',
        student_name: item.studentName || '',
        class_id: item.classId || '',
        fee_type: item.feeType || 'monthly',
        month: item.month || '',
        year: String(item.year || ''),
        due_date: item.dueDate || '',
        base_fee: Number(item.baseFee ?? item.totalFee ?? 0),
        total_fee: Number(item.totalFee ?? 0),
        paid: Number(item.paid ?? 0),
        balance: Number(item.balance ?? 0),
        concession_amount: Number(item.concessionAmount ?? 0),
        concession_type: item.concessionType || 'None',
        late_fine: Number(item.lateFine ?? 0),
        status: item.status || 'pending',
        voucher_no: item.voucherNo || '',
        payment_mode: item.paymentMode || 'cash',
        recorded_by: item.recordedBy || '',
        is_deleted: Boolean(item.isDeleted),
        payments: Array.isArray(item.payments) ? item.payments : [],
      };
    case 'expenses':
      return {
        ...base,
        title: item.title || '',
        category: item.category || 'other',
        amount: Number(item.amount ?? 0),
        payment_method: item.paymentMethod || 'cash',
        receipt_no: item.receiptNo || '',
        is_deleted: Boolean(item.isDeleted),
      };
    case 'dailyClosings':
      return {
        ...base,
        date_string: item.dateString || '',
        opening_cash: Number(item.openingCash ?? 0),
        opening_bank: Number(item.openingBank ?? 0),
        closing_cash: Number(item.closingCash ?? 0),
        closing_bank: Number(item.closingBank ?? 0),
        is_closed: Boolean(item.isClosed),
        closed_by: item.closedBy || '',
        closed_at: item.closedAt || '',
      };
    case 'announcements':
      return {
        ...base,
        title: item.title || '',
        type: item.type || 'general',
        priority: item.priority || 'normal',
        is_active: item.isActive ?? true,
        created_by: item.createdBy || '',
      };
    case 'parentNotifications':
      return {
        ...base,
        student_id: item.studentId || '',
        student_name: item.studentName || '',
        student_reg_no: item.studentRegNo || '',
        class_id: item.classId || '',
        title: item.title || '',
        message: item.message || '',
        type: item.type || 'general',
        sender_name: item.senderName || '',
        sender_role: item.senderRole || '',
        channel: item.channel || 'push',
        is_read: Boolean(item.isRead),
      };
    case 'examResults':
      return {
        ...base,
        student_id: item.studentId || '',
        class_id: item.classId || '',
        session: item.session || '',
        standing: item.standing || 'PROMOTED',
        rank: item.rank || '',
      };
    case 'admissions':
      return {
        ...base,
        student_name: item.studentName || '',
        father_name: item.fatherName || '',
        grade_applied_for: item.gradeAppliedFor || '',
        parent_phone: item.parentPhone || '',
        status: item.status || 'pending',
        submitted_at: item.submittedAt || '',
      };
    case 'contactInquiries':
      return {
        ...base,
        name: item.name || '',
        email: item.email || '',
        status: item.status || 'unread',
        submitted_at: item.submittedAt || '',
      };
    case 'news':
      return {
        ...base,
        title: item.title || '',
        category: item.category || 'academic',
        is_active: item.isActive ?? true,
        published_at: item.publishedAt || '',
      };
    case 'inventory':
      return {
        ...base,
        name: item.name || '',
        category: item.category || 'other',
        quantity: Number(item.quantity ?? 0),
        status: item.status || 'in-use',
      };
    case 'activityLogs':
      return {
        ...base,
        action: item.action || '',
        user_name: item.user || '',
        role: item.role || '',
        log_type: item.type || 'system',
        timestamp: item.timestamp || nowIso,
      };
    default:
      return base;
  }
}

/**
 * Reconstruct full TypeScript entity from a Supabase Postgres row.
 */
export function entityFromSupabaseRow(row: Record<string, any>): Record<string, any> {
  const payload =
    row.data && typeof row.data === 'object' ? { ...row.data } : {};
  return {
    ...payload,
    id: row.id || payload.id,
    tenantId: row.tenant_id || payload.tenantId || DEFAULT_TENANT,
    createdAt: payload.createdAt || row.created_at,
    updatedAt: payload.updatedAt || row.updated_at,
  };
}

/**
 * Push a single mutation (INSERT / UPDATE / DELETE) to Supabase with offline outbox fallback.
 */
export async function pushMutationToSupabase(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  item: Record<string, any>
): Promise<boolean> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  if (!client || !table || !item?.id) return false;

  try {
    if (mutationType === 'DELETE') {
      const { error } = await client.from(table).delete().eq('id', String(item.id));
      if (error) throw error;
    } else {
      const row = buildSupabaseRow(resource, item);
      const { error } = await client
        .from(table)
        .upsert(row, { onConflict: 'id' });
      if (error) throw error;
    }

    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    statusState.lastError = null;
    return true;
  } catch (err: any) {
    const msg = err?.message || 'Supabase write failed';
    // Never retry immutable attendance trigger rejections
    if (typeof msg === 'string' && msg.toLowerCase().includes('permanently locked')) {
      statusState.lastError = msg;
      return false;
    }
    statusState.connected = false;
    statusState.lastError = msg;
    enqueueOutbox(resource, mutationType, item);
    return false;
  }
}

/**
 * Flush queued offline mutations once connectivity is restored.
 */
export async function flushSupabaseOutbox(): Promise<number> {
  const client = getSupabaseClient();
  if (!client) return 0;

  const queue = readOutbox();
  if (queue.length === 0) return 0;

  const remaining: OutboxEntry[] = [];
  let flushed = 0;

  for (const entry of queue) {
    const table = RESOURCE_TO_TABLE[entry.resource];
    if (!table) continue;
    try {
      if (entry.mutationType === 'DELETE') {
        const { error } = await client.from(table).delete().eq('id', entry.item.id);
        if (error) throw error;
      } else {
        const row = buildSupabaseRow(entry.resource, entry.item);
        const { error } = await client.from(table).upsert(row, { onConflict: 'id' });
        if (error) throw error;
      }
      flushed += 1;
    } catch (err: any) {
      const msg = err?.message || '';
      if (!msg.toLowerCase().includes('permanently locked')) {
        remaining.push(entry);
      }
    }
  }

  writeOutbox(remaining);
  if (flushed > 0) {
    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    notifyStatusChange();
  }
  return flushed;
}

/**
 * Fetch an entire table from Supabase and return merged entities.
 */
export async function fetchResourceFromSupabase(resource: string): Promise<any[] | null> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  if (!client || !table) return null;

  try {
    const allRows: any[] = [];
    const pageSize = 1000;
    let from = 0;

    while (true) {
      const { data, error } = await client
        .from(table)
        .select('*')
        .range(from, from + pageSize - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (data.length < pageSize) break;
      from += pageSize;
    }

    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    statusState.lastError = null;
    return allRows.map(entityFromSupabaseRow);
  } catch (err: any) {
    statusState.connected = false;
    statusState.lastError = err?.message || 'Supabase fetch error';
    return null;
  }
}

const SYNCED_IDS_PREFIX = 'bls_sb_seen_ids_v1_';

function readSeenRemoteIds(resource: string): Set<string> {
  if (typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(`${SYNCED_IDS_PREFIX}${resource}`);
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenRemoteIds(resource: string, ids: Set<string>) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${SYNCED_IDS_PREFIX}${resource}`, JSON.stringify(Array.from(ids)));
  } catch {
    // Ignore quota warnings
  }
}

/**
 * Merge local cached records and remote Supabase records cleanly by ID & updatedAt,
 * respecting remote deletes via seen-ID tracking so deleted items don't resurrect.
 */
export async function syncSingleResource(
  resource: string,
  getLocal: () => any[],
  setLocal: (items: any[]) => void
): Promise<any[]> {
  const remote = await fetchResourceFromSupabase(resource);
  const local = getLocal();
  if (!remote) return local;

  const previouslySeen = readSeenRemoteIds(resource);
  const mergedMap = new Map<string, any>();
  const toPushUp: any[] = [];
  const nextSeenIds = new Set<string>();

  for (const r of remote) {
    if (r?.id) {
      mergedMap.set(r.id, r);
      nextSeenIds.add(r.id);
    }
  }

  for (const l of local) {
    if (!l?.id) continue;
    const existing = mergedMap.get(l.id);
    if (!existing) {
      // If it was previously synced from Supabase and is now missing remotely, respect remote DELETE
      if (previouslySeen.has(l.id)) {
        continue;
      }
      mergedMap.set(l.id, l);
      toPushUp.push(l);
      nextSeenIds.add(l.id);
    } else {
      const localTs = new Date(l.updatedAt || l.createdAt || 0).getTime();
      const remoteTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
      if (localTs > remoteTs) {
        mergedMap.set(l.id, l);
        toPushUp.push(l);
      }
    }
  }

  writeSeenRemoteIds(resource, nextSeenIds);

  const mergedList = Array.from(mergedMap.values());
  setLocal(mergedList);

  if (toPushUp.length > 0) {
    for (const item of toPushUp) {
      pushMutationToSupabase(resource, 'INSERT', item).catch(() => {});
    }
  }

  return mergedList;
}

/**
 * Hydrate all 17 resources from Supabase and start WebSocket Postgres Realtime subscription.
 */
export async function startSupabaseRealtimeEngine(handlers: {
  getCollection: (resource: string) => any[];
  setCollection: (resource: string, items: any[]) => void;
  onRemoteDelta: (
    resource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: any
  ) => void;
}): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;

  await flushSupabaseOutbox();

  await Promise.allSettled(
    ALL_SYNCED_RESOURCES.map((resource) =>
      syncSingleResource(
        resource,
        () => handlers.getCollection(resource),
        (items) => handlers.setCollection(resource, items)
      )
    )
  );

  if (!onlineListenerBound && typeof window !== 'undefined') {
    onlineListenerBound = true;
    window.addEventListener('online', () => {
      flushSupabaseOutbox().then(() => {
        ALL_SYNCED_RESOURCES.forEach((resource) => {
          syncSingleResource(
            resource,
            () => handlers.getCollection(resource),
            (items) => handlers.setCollection(resource, items)
          );
        });
      });
    });
  }

  if (!flushTimer) {
    flushTimer = setInterval(() => {
      flushSupabaseOutbox().catch(() => {});
    }, 30_000);
  }

  if (realtimeChannel) return;

  realtimeChannel = client
    .channel('bls-lms-postgres-sync')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public' },
      (payload: any) => {
        const resource = TABLE_TO_RESOURCE[payload.table];
        if (!resource) return;

        if (payload.eventType === 'DELETE') {
          const oldId = payload.old?.id;
          if (oldId) {
            handlers.onRemoteDelta(resource, 'DELETE', { id: oldId });
          }
          return;
        }

        const record = payload.new ? entityFromSupabaseRow(payload.new) : null;
        if (record?.id) {
          const type = payload.eventType === 'INSERT' ? 'INSERT' : 'UPDATE';
          handlers.onRemoteDelta(resource, type, record);
        }
      }
    )
    .subscribe((status) => {
      statusState.connected = status === 'SUBSCRIBED';
      if (status === 'SUBSCRIBED') {
        statusState.lastSyncedAt = new Date().toISOString();
        statusState.lastError = null;
      }
      notifyStatusChange();
    });
}
