import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient, isSupabaseConfigured } from './client';
import { dispatchCustomEvent, EVENTS } from '../events';
import type { AppRelease } from '@/types';

export const DEFAULT_TENANT_ID = 'bls-esakhel-main';
export const DEFAULT_SCHOOL_CODE = 'BLS-ESAKHEL-01';
export const SUPERADMIN_TENANT_ID = 'platform-superadmin';

export const TENANT_IMPERSONATION_STORAGE_KEY = 'bls_saas_impersonated_tenant_id';
export const TENANT_ACTIVE_STORAGE_KEY = 'bls_saas_active_tenant_id';
export const TENANT_CONFIG_STORAGE_KEY = 'bls_saas_tenant_config';

export function normalizeTenantId(id?: string | null): string {
  const cleaned = (id || '').trim();
  if (!cleaned) return DEFAULT_TENANT_ID;
  const upper = cleaned.toUpperCase();
  if (upper === DEFAULT_SCHOOL_CODE || upper === 'BLS-ESAKHEL-MAIN') {
    return DEFAULT_TENANT_ID;
  }
  if (cleaned.toLowerCase() === SUPERADMIN_TENANT_ID) {
    return SUPERADMIN_TENANT_ID;
  }
  return cleaned;
}

export function resolveActiveTenantIdFromStorage(): string {
  if (typeof localStorage === 'undefined') return DEFAULT_TENANT_ID;
  try {
    const impersonated = localStorage.getItem(TENANT_IMPERSONATION_STORAGE_KEY);
    if (impersonated && impersonated.trim()) {
      const normalized = normalizeTenantId(impersonated);
      if (normalized !== SUPERADMIN_TENANT_ID) return normalized;
    }

    const rawUser = localStorage.getItem('bls_user');
    if (rawUser) {
      const parsed = JSON.parse(rawUser) as { role?: string; tenantId?: string };
      if (parsed && parsed.role !== 'superadmin' && parsed.tenantId) {
        const normalized = normalizeTenantId(parsed.tenantId);
        if (normalized !== SUPERADMIN_TENANT_ID) return normalized;
      }
    }

    const active = localStorage.getItem(TENANT_ACTIVE_STORAGE_KEY);
    if (active && active.trim()) {
      const normalized = normalizeTenantId(active);
      if (normalized !== SUPERADMIN_TENANT_ID) return normalized;
    }

    const rawCfg = localStorage.getItem(TENANT_CONFIG_STORAGE_KEY);
    if (rawCfg) {
      const parsedCfg = JSON.parse(rawCfg) as { tenantId?: string };
      if (parsedCfg?.tenantId) {
        const normalized = normalizeTenantId(parsedCfg.tenantId);
        if (normalized !== SUPERADMIN_TENANT_ID) return normalized;
      }
    }
  } catch {
    /* ignore storage parse errors */
  }
  return DEFAULT_TENANT_ID;
}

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
  tenantId?: string;
  queuedAt: string;
}

const LEGACY_OUTBOX_KEY = 'bls_supabase_outbox_v1';
const LEGACY_SYNCED_IDS_PREFIX = 'bls_sb_seen_ids_v1_';
const APP_RELEASES_CACHE_KEY = 'bls_app_releases_cache';

function getOutboxKey(tenantId: string = resolveActiveTenantIdFromStorage()): string {
  return `${LEGACY_OUTBOX_KEY}_${normalizeTenantId(tenantId)}`;
}

function getSeenIdsKey(resource: string, tenantId: string = resolveActiveTenantIdFromStorage()): string {
  return `${LEGACY_SYNCED_IDS_PREFIX}${normalizeTenantId(tenantId)}_${resource}`;
}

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
let activeRealtimeTenantId: string | null = null;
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
    window.dispatchEvent(
      new CustomEvent(EVENTS.AGENT_EVENT, {
        detail: { source: 'supabase-sync', status: { ...statusState } },
      })
    );
    dispatchCustomEvent(EVENTS.AGENT_EVENT);
  }
}

export function getSupabaseSyncStatus(): SupabaseSyncStatus {
  statusState.pendingOutboxCount = readOutbox().length;
  return { ...statusState };
}

function readOutbox(tenantId: string = resolveActiveTenantIdFromStorage()): OutboxEntry[] {
  if (typeof localStorage === 'undefined') return [];
  const normalizedTenant = normalizeTenantId(tenantId);
  const scopedKey = getOutboxKey(normalizedTenant);
  try {
    let raw = localStorage.getItem(scopedKey);
    if (!raw && normalizedTenant === DEFAULT_TENANT_ID) {
      const legacyRaw = localStorage.getItem(LEGACY_OUTBOX_KEY);
      if (legacyRaw) {
        localStorage.setItem(scopedKey, legacyRaw);
        localStorage.removeItem(LEGACY_OUTBOX_KEY);
        raw = legacyRaw;
      }
    }
    return raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
  } catch {
    return [];
  }
}

function writeOutbox(entries: OutboxEntry[], tenantId: string = resolveActiveTenantIdFromStorage()) {
  if (typeof localStorage === 'undefined') return;
  const normalizedTenant = normalizeTenantId(tenantId);
  try {
    localStorage.setItem(getOutboxKey(normalizedTenant), JSON.stringify(entries));
    if (normalizedTenant === resolveActiveTenantIdFromStorage()) {
      statusState.pendingOutboxCount = entries.length;
    }
  } catch {
    // Ignore storage quota errors
  }
}

function resolveItemTenantId(item?: Record<string, any>): string {
  const raw = item?.tenantId;
  if (raw === SUPERADMIN_TENANT_ID) return SUPERADMIN_TENANT_ID;
  return normalizeTenantId(raw || resolveActiveTenantIdFromStorage());
}

function enqueueOutbox(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  item: Record<string, any>
) {
  const itemTenantId = resolveItemTenantId(item);
  const queue = readOutbox(itemTenantId).filter(
    (e) => !(e.resource === resource && e.item?.id === item?.id)
  );
  queue.push({
    id: item.id || `${resource}-${Date.now()}`,
    resource,
    mutationType,
    item: { ...item, tenantId: itemTenantId },
    tenantId: itemTenantId,
    queuedAt: new Date().toISOString(),
  });
  writeOutbox(queue, itemTenantId);
  notifyStatusChange();
}

/**
 * Convert an app entity into normalized Postgres columns + full JSONB payload.
 */
export function buildSupabaseRow(resource: string, rawItem: Record<string, any>): Record<string, any> {
  const nowIso = new Date().toISOString();
  const resolvedTenant = resolveItemTenantId(rawItem);
  const item: Record<string, any> = {
    ...rawItem,
    id: String(rawItem.id),
    tenantId: resolvedTenant,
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
  const rawTenant = row.tenant_id || payload.tenantId;
  const resolvedTenant =
    rawTenant === SUPERADMIN_TENANT_ID
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(rawTenant);
  return {
    ...payload,
    id: row.id || payload.id,
    tenantId: resolvedTenant,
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

  const rowTenantId = resolveItemTenantId(item);

  try {
    if (mutationType === 'DELETE') {
      const { error } = await client
        .from(table)
        .delete()
        .eq('id', String(item.id))
        .eq('tenant_id', rowTenantId);
      if (error) throw error;
    } else {
      const row = buildSupabaseRow(resource, { ...item, tenantId: rowTenantId });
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
    enqueueOutbox(resource, mutationType, { ...item, tenantId: rowTenantId });
    return false;
  }
}

/**
 * Flush queued offline mutations once connectivity is restored.
 */
export async function flushSupabaseOutbox(tenantIdOverride?: string): Promise<number> {
  const client = getSupabaseClient();
  if (!client) return 0;

  const activeTenantId = normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());
  const queue = readOutbox(activeTenantId);
  if (queue.length === 0) return 0;

  const remaining: OutboxEntry[] = [];
  let flushed = 0;

  for (const entry of queue) {
    const table = RESOURCE_TO_TABLE[entry.resource];
    if (!table) continue;
    const rowTenantId = entry.tenantId || resolveItemTenantId(entry.item);
    try {
      if (entry.mutationType === 'DELETE') {
        const { error } = await client
          .from(table)
          .delete()
          .eq('id', entry.item.id)
          .eq('tenant_id', rowTenantId);
        if (error) throw error;
      } else {
        const row = buildSupabaseRow(entry.resource, { ...entry.item, tenantId: rowTenantId });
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

  writeOutbox(remaining, activeTenantId);
  if (flushed > 0) {
    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    notifyStatusChange();
  }
  return flushed;
}

/**
 * Fetch an entire table from Supabase scoped to a single tenant (or cross-tenant when tenantIdOverride is '*').
 */
export async function fetchResourceFromSupabase(
  resource: string,
  tenantIdOverride?: string | null
): Promise<any[] | null> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  if (!client || !table) return null;

  const isCrossTenant = tenantIdOverride === '*' || tenantIdOverride === 'ALL';
  const targetTenantId = isCrossTenant
    ? null
    : tenantIdOverride === SUPERADMIN_TENANT_ID
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());

  try {
    const allRows: any[] = [];
    const pageSize = 1000;
    let from = 0;

    while (true) {
      let query = client.from(table).select('*');
      if (targetTenantId) {
        query = query.eq('tenant_id', targetTenantId);
      }
      const { data, error } = await query.range(from, from + pageSize - 1);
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

function readSeenRemoteIds(resource: string, tenantId: string = resolveActiveTenantIdFromStorage()): Set<string> {
  if (typeof localStorage === 'undefined') return new Set();
  const normalizedTenant = normalizeTenantId(tenantId);
  const scopedKey = getSeenIdsKey(resource, normalizedTenant);
  try {
    let raw = localStorage.getItem(scopedKey);
    if (!raw && normalizedTenant === DEFAULT_TENANT_ID) {
      const legacyKey = `${LEGACY_SYNCED_IDS_PREFIX}${resource}`;
      const legacyRaw = localStorage.getItem(legacyKey);
      if (legacyRaw) {
        localStorage.setItem(scopedKey, legacyRaw);
        localStorage.removeItem(legacyKey);
        raw = legacyRaw;
      }
    }
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenRemoteIds(
  resource: string,
  ids: Set<string>,
  tenantId: string = resolveActiveTenantIdFromStorage()
) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(getSeenIdsKey(resource, tenantId), JSON.stringify(Array.from(ids)));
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
  setLocal: (items: any[]) => void,
  tenantIdOverride?: string | null
): Promise<any[]> {
  const targetTenantId = normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());
  const remote = await fetchResourceFromSupabase(resource, targetTenantId);
  const local = getLocal();
  if (!remote) return local;

  const previouslySeen = readSeenRemoteIds(resource, targetTenantId);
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
    // Skip records belonging to another tenant
    const itemTenant = l.tenantId
      ? l.tenantId === SUPERADMIN_TENANT_ID
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(l.tenantId)
      : DEFAULT_TENANT_ID;
    if (itemTenant !== targetTenantId && itemTenant !== SUPERADMIN_TENANT_ID) {
      continue;
    }

    const existing = mergedMap.get(l.id);
    if (!existing) {
      // If it was previously synced from Supabase and is now missing remotely, respect remote DELETE
      if (previouslySeen.has(l.id)) {
        continue;
      }
      const stamped = { ...l, tenantId: l.tenantId || targetTenantId };
      mergedMap.set(l.id, stamped);
      toPushUp.push(stamped);
      nextSeenIds.add(l.id);
    } else {
      const localTs = new Date(l.updatedAt || l.createdAt || 0).getTime();
      const remoteTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
      if (localTs > remoteTs) {
        const stamped = { ...l, tenantId: l.tenantId || targetTenantId };
        mergedMap.set(l.id, stamped);
        toPushUp.push(stamped);
      }
    }
  }

  writeSeenRemoteIds(resource, nextSeenIds, targetTenantId);

  const mergedList = Array.from(mergedMap.values());
  setLocal(mergedList);

  if (toPushUp.length > 0) {
    for (const item of toPushUp) {
      pushMutationToSupabase(resource, 'INSERT', item).catch(() => {});
    }
  }

  return mergedList;
}

export async function stopSupabaseRealtimeEngine(): Promise<void> {
  const client = getSupabaseClient();
  if (realtimeChannel && client) {
    try {
      await client.removeChannel(realtimeChannel);
    } catch {
      /* ignore channel teardown error */
    }
  }
  realtimeChannel = null;
  activeRealtimeTenantId = null;
  statusState.connected = false;
  notifyStatusChange();
}

/**
 * Hydrate all 17 resources from Supabase for the active tenant and start tenant-scoped Postgres Realtime subscription.
 */
export async function startSupabaseRealtimeEngine(handlers: {
  tenantId?: string;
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

  const activeTenantId = normalizeTenantId(handlers.tenantId || resolveActiveTenantIdFromStorage());

  if (realtimeChannel && activeRealtimeTenantId !== activeTenantId) {
    await stopSupabaseRealtimeEngine();
  }

  await flushSupabaseOutbox(activeTenantId);

  await Promise.allSettled(
    ALL_SYNCED_RESOURCES.map((resource) =>
      syncSingleResource(
        resource,
        () => handlers.getCollection(resource),
        (items) => handlers.setCollection(resource, items),
        activeTenantId
      )
    )
  );

  if (!onlineListenerBound && typeof window !== 'undefined') {
    onlineListenerBound = true;
    window.addEventListener('online', () => {
      const currentTenant = resolveActiveTenantIdFromStorage();
      flushSupabaseOutbox(currentTenant).then(() => {
        ALL_SYNCED_RESOURCES.forEach((resource) => {
          syncSingleResource(
            resource,
            () => handlers.getCollection(resource),
            (items) => handlers.setCollection(resource, items),
            currentTenant
          );
        });
      });
    });
  }

  if (!flushTimer) {
    flushTimer = setInterval(() => {
      flushSupabaseOutbox(resolveActiveTenantIdFromStorage()).catch(() => {});
    }, 30_000);
  }

  if (realtimeChannel && activeRealtimeTenantId === activeTenantId) return;

  activeRealtimeTenantId = activeTenantId;
  let channel = client.channel(`bls-lms-sync-${activeTenantId}`);

  for (const table of Object.values(RESOURCE_TO_TABLE)) {
    channel = channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table,
        filter: `tenant_id=eq.${activeTenantId}`,
      },
      (payload: any) => {
        const tbl = payload.table || table;
        const resource = TABLE_TO_RESOURCE[tbl];
        if (!resource) return;

        if (payload.eventType === 'DELETE') {
          const oldId = payload.old?.id;
          if (oldId) {
            handlers.onRemoteDelta(resource, 'DELETE', {
              id: oldId,
              tenantId: payload.old?.tenant_id || activeTenantId,
            });
          }
          return;
        }

        const record = payload.new ? entityFromSupabaseRow(payload.new) : null;
        if (record?.id) {
          const type = payload.eventType === 'INSERT' ? 'INSERT' : 'UPDATE';
          handlers.onRemoteDelta(resource, type, record);
        }
      }
    );
  }

  realtimeChannel = channel.subscribe((status) => {
    statusState.connected = status === 'SUBSCRIBED';
    if (status === 'SUBSCRIBED') {
      statusState.lastSyncedAt = new Date().toISOString();
      statusState.lastError = null;
    }
    notifyStatusChange();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// APP RELEASES (WINDOWS / ANDROID / PWA OTA MANIFEST) CRUD
// ─────────────────────────────────────────────────────────────────────────────

function appReleaseFromRow(row: Record<string, any>): AppRelease {
  return {
    id: String(row.id),
    platform: (row.platform || 'windows') as AppRelease['platform'],
    channel: (row.channel || 'stable') as AppRelease['channel'],
    version: String(row.version || '2.1.0'),
    buildNumber: Number(row.build_number ?? row.buildNumber ?? 20100),
    minSupportedVersion: String(row.min_supported_version ?? row.minSupportedVersion ?? '1.0.0'),
    isMandatory: Boolean(row.is_mandatory ?? row.isMandatory ?? false),
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : Boolean(row.isActive ?? true),
    downloadUrl: String(row.download_url ?? row.downloadUrl ?? ''),
    updaterManifestUrl: row.updater_manifest_url ?? row.updaterManifestUrl ?? '',
    updaterSignature: row.updater_signature ?? row.updaterSignature ?? '',
    sha256: row.sha256 ?? '',
    fileSizeBytes: Number(row.file_size_bytes ?? row.fileSizeBytes ?? 0),
    releaseNotes: String(row.release_notes ?? row.releaseNotes ?? ''),
    publishedBy: String(row.published_by ?? row.publishedBy ?? 'SUP001'),
    publishedAt: String(row.published_at ?? row.publishedAt ?? new Date().toISOString()),
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  };
}

function appReleaseToRow(release: Partial<AppRelease> & { id: string }): Record<string, any> {
  const nowIso = new Date().toISOString();
  return {
    id: release.id,
    platform: release.platform || 'windows',
    channel: release.channel || 'stable',
    version: release.version || '2.1.0',
    build_number: Number(release.buildNumber ?? 20100),
    min_supported_version: release.minSupportedVersion || '1.0.0',
    is_mandatory: Boolean(release.isMandatory ?? false),
    is_active: release.isActive ?? true,
    download_url: release.downloadUrl || '',
    updater_manifest_url: release.updaterManifestUrl || '',
    updater_signature: release.updaterSignature || '',
    sha256: release.sha256 || '',
    file_size_bytes: Number(release.fileSizeBytes ?? 0),
    release_notes: release.releaseNotes || '',
    published_by: release.publishedBy || 'SUP001',
    published_at: release.publishedAt || nowIso,
    updated_at: nowIso,
  };
}

function readReleasesCache(): AppRelease[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(APP_RELEASES_CACHE_KEY);
    return raw ? (JSON.parse(raw) as AppRelease[]) : [];
  } catch {
    return [];
  }
}

function writeReleasesCache(releases: AppRelease[]) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(APP_RELEASES_CACHE_KEY, JSON.stringify(releases));
  } catch {
    /* ignore */
  }
}

export async function fetchAppReleases(filters?: {
  platform?: AppRelease['platform'];
  channel?: AppRelease['channel'];
  activeOnly?: boolean;
}): Promise<AppRelease[]> {
  const client = getSupabaseClient();
  let list: AppRelease[] = [];

  if (client) {
    try {
      const { data, error } = await client
        .from('app_releases')
        .select('*')
        .order('build_number', { ascending: false });
      if (!error && Array.isArray(data)) {
        list = data.map(appReleaseFromRow);
        writeReleasesCache(list);
      } else {
        list = readReleasesCache();
      }
    } catch {
      list = readReleasesCache();
    }
  } else {
    list = readReleasesCache();
  }

  return list.filter((rel) => {
    if (filters?.platform && rel.platform !== filters.platform && rel.platform !== 'all') {
      return false;
    }
    if (filters?.channel && rel.channel !== filters.channel) {
      return false;
    }
    if (filters?.activeOnly && !rel.isActive) {
      return false;
    }
    return true;
  });
}

export async function upsertAppRelease(
  release: Omit<AppRelease, 'id'> & { id?: string }
): Promise<AppRelease> {
  const nowIso = new Date().toISOString();
  const id =
    release.id ||
    `rel-${release.platform || 'windows'}-${(release.version || '2.1.0').replace(/[^a-zA-Z0-9]+/g, '-')}-${Date.now()}`;
  const full: AppRelease = {
    ...release,
    id,
    publishedAt: release.publishedAt || nowIso,
    createdAt: release.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const cached = readReleasesCache();
  const nextCache = [full, ...cached.filter((r) => r.id !== id)];
  writeReleasesCache(nextCache);

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('app_releases')
        .upsert(appReleaseToRow(full), { onConflict: 'id' })
        .select()
        .single();
      if (!error && data) {
        const mapped = appReleaseFromRow(data);
        writeReleasesCache([mapped, ...cached.filter((r) => r.id !== mapped.id)]);
        return mapped;
      }
    } catch {
      /* offline cache remains updated */
    }
  }

  return full;
}

export async function deleteAppRelease(id: string): Promise<boolean> {
  const cached = readReleasesCache();
  writeReleasesCache(cached.filter((r) => r.id !== id));

  const client = getSupabaseClient();
  if (client) {
    try {
      const { error } = await client.from('app_releases').delete().eq('id', id);
      if (error) return false;
    } catch {
      return false;
    }
  }
  return true;
}
