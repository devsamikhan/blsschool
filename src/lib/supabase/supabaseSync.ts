import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { connectionMonitor } from '@/lib/realtime/connectionMonitor';
import { getSupabaseClient, isSupabaseConfigured } from './client';
import { dispatchCustomEvent, EVENTS, hasCollectionChanged } from '../events';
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

let cachedTenantLookup: {
  impersonated: string | null;
  rawUser: string | null;
  active: string | null;
  rawCfg: string | null;
  resolved: string;
} | null = null;

export function resolveActiveTenantIdFromStorage(): string {
  if (typeof localStorage === 'undefined') return DEFAULT_TENANT_ID;
  try {
    const impersonated = localStorage.getItem(TENANT_IMPERSONATION_STORAGE_KEY);
    const rawUser = localStorage.getItem('bls_user');
    const active = localStorage.getItem(TENANT_ACTIVE_STORAGE_KEY);
    const rawCfg = localStorage.getItem(TENANT_CONFIG_STORAGE_KEY);

    if (
      cachedTenantLookup &&
      cachedTenantLookup.impersonated === impersonated &&
      cachedTenantLookup.rawUser === rawUser &&
      cachedTenantLookup.active === active &&
      cachedTenantLookup.rawCfg === rawCfg
    ) {
      return cachedTenantLookup.resolved;
    }

    let resolved = DEFAULT_TENANT_ID;
    let parsedUser: { role?: string; tenantId?: string; isArchived?: boolean; status?: string } | null = null;

    if (rawUser) {
      try {
        parsedUser = JSON.parse(rawUser) as {
          role?: string;
          tenantId?: string;
          isArchived?: boolean;
          status?: string;
        };
      } catch {
        parsedUser = null;
      }
    }

    const isActiveSuperAdmin =
      parsedUser?.role === 'superadmin' &&
      !parsedUser.isArchived &&
      parsedUser.status !== 'inactive';

    if (isActiveSuperAdmin && impersonated && impersonated.trim()) {
      const normalized = normalizeTenantId(impersonated);
      if (normalized !== SUPERADMIN_TENANT_ID) {
        resolved = normalized;
        cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
        return resolved;
      }
    }

    if (parsedUser) {
      if (parsedUser.role === 'superadmin') {
        resolved = SUPERADMIN_TENANT_ID;
        cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
        return resolved;
      }
      if (parsedUser.role !== 'superadmin' && parsedUser.tenantId) {
        const normalized = normalizeTenantId(parsedUser.tenantId);
        if (normalized !== SUPERADMIN_TENANT_ID) {
          resolved = normalized;
          cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
          return resolved;
        }
      }
    }

    if (active && active.trim()) {
      const normalized = normalizeTenantId(active);
      if (normalized !== SUPERADMIN_TENANT_ID) {
        resolved = normalized;
        cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
        return resolved;
      }
    }

    if (rawCfg) {
      const parsedCfg = JSON.parse(rawCfg) as { tenantId?: string };
      if (parsedCfg?.tenantId) {
        const normalized = normalizeTenantId(parsedCfg.tenantId);
        if (normalized !== SUPERADMIN_TENANT_ID) {
          resolved = normalized;
          cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
          return resolved;
        }
      }
    }

    cachedTenantLookup = { impersonated, rawUser, active, rawCfg, resolved };
    return resolved;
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

export type SyncRecord = Record<string, unknown>;

interface OutboxEntry {
  id: string;
  resource: string;
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE';
  item: SyncRecord;
  tenantId?: string;
  queuedAt: string;
  attempts: number;
  nextRetryAt: string;
  lastError?: string;
}

interface DlqEntry extends OutboxEntry {
  quarantinedAt: string;
  reason: string;
}

const LEGACY_OUTBOX_KEY = 'bls_supabase_outbox_v1';
const DLQ_KEY_PREFIX = 'bls_supabase_dlq_v1_';
const LEGACY_SYNCED_IDS_PREFIX = 'bls_sb_seen_ids_v1_';
const APP_RELEASES_CACHE_KEY = 'bls_app_releases_cache';

const MAX_OUTBOX_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_DLQ_ENTRIES = 200;

function getOutboxKey(tenantId: string = resolveActiveTenantIdFromStorage()): string {
  return `${LEGACY_OUTBOX_KEY}_${normalizeTenantId(tenantId)}`;
}

function getDlqKey(tenantId: string = resolveActiveTenantIdFromStorage()): string {
  return `${DLQ_KEY_PREFIX}${normalizeTenantId(tenantId)}`;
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

interface RealtimeHandlers {
  tenantId?: string;
  getCollection: (resource: string) => unknown[];
  setCollection: (resource: string, items: unknown[]) => void;
  onRemoteDelta: (
    resource: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    item: SyncRecord
  ) => void;
}

const RECONNECT_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000] as const;
const OUTBOX_FLUSH_INTERVAL_MS = 10_000;
const REALTIME_DISCONNECTED_CATCHUP_MS = 15_000;
const REALTIME_HEALTHY_HEARTBEAT_MS = 300_000;
const OUTBOX_RETRY_DEBOUNCE_MS = 2_000;
const VISIBILITY_SYNC_COOLDOWN_MS = 30_000;
const CURSOR_OVERLAP_MS = 300_000;
const UPSERT_CHUNK_SIZE = 100;
const SYNC_CONCURRENCY_LIMIT = 4;
const SELF_ECHO_TTL_MS = 30_000;

const PRIORITY_SYNC_ORDER = ['users', 'classes', 'teacherClasses'] as const;
const PRIORITIZED_SYNC_RESOURCES = [
  ...PRIORITY_SYNC_ORDER.filter((r) => ALL_SYNCED_RESOURCES.includes(r)),
  ...ALL_SYNCED_RESOURCES.filter((r) => !(PRIORITY_SYNC_ORDER as readonly string[]).includes(r)),
];

let realtimeChannel: RealtimeChannel | null = null;
let realtimeChannelClient: SupabaseClient | null = null;
let realtimeChannelSubscribed = false;
let activeRealtimeTenantId: string | null = null;
let realtimeHandlers: RealtimeHandlers | null = null;
let lmsRealtimeSeq = 0;
let realtimeEpoch = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let catchupPollTimer: ReturnType<typeof setInterval> | null = null;
let outboxRetryTimer: ReturnType<typeof setTimeout> | null = null;
let onlineListenerBound = false;
let visibilityListenerBound = false;
let focusListenerBound = false;
let lastVisibilitySyncAt = 0;
let lastHealthySyncAt = 0;
let syncAllInFlight: { tenantId: string; promise: Promise<void> } | null = null;
const inFlightFlushes = new Map<string, Promise<number>>();
const pendingOutboxCountByTenant = new Map<string, number>();
const resourceSyncCursors = new Map<string, string>();
const writeSerializationQueues = new Map<string, Promise<unknown>>();
const recentlyPushedEchoes = new Map<
  string,
  { updatedAt: string; mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; expiresAt: number }
>();

function recordRecentPushEcho(
  resource: string,
  id: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  updatedAt?: unknown
) {
  const now = Date.now();
  if (recentlyPushedEchoes.size > 1000) {
    for (const [k, v] of recentlyPushedEchoes) {
      if (v.expiresAt <= now) {
        recentlyPushedEchoes.delete(k);
      }
    }
  }
  recentlyPushedEchoes.set(`${resource}:${id}`, {
    updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
    mutationType,
    expiresAt: now + SELF_ECHO_TTL_MS,
  });
}

function isSelfEchoRealtimeEvent(
  resource: string,
  id: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  updatedAt?: unknown
): boolean {
  const key = `${resource}:${id}`;
  const entry = recentlyPushedEchoes.get(key);
  if (!entry) return false;
  if (entry.expiresAt <= Date.now()) {
    recentlyPushedEchoes.delete(key);
    return false;
  }
  if (mutationType === 'DELETE' && entry.mutationType === 'DELETE') {
    recentlyPushedEchoes.delete(key);
    return true;
  }
  if (entry.updatedAt && typeof updatedAt === 'string' && entry.updatedAt === updatedAt) {
    return true;
  }
  return false;
}

const statusState: SupabaseSyncStatus = {
  enabled: isSupabaseConfigured(),
  connected: false,
  lastSyncedAt: null,
  pendingOutboxCount: 0,
  lastError: null,
};

function notifyStatusChange() {
  const pendingCount = readOutbox().length;
  statusState.pendingOutboxCount = pendingCount;
  connectionMonitor.update({
    configured: statusState.enabled,
    wsConnected: realtimeChannelSubscribed,
    reconnecting: Boolean(reconnectTimer),
    pendingOutboxCount: pendingCount,
    lastSyncedAt: statusState.lastSyncedAt,
    lastError: statusState.lastError,
    tenantId: activeRealtimeTenantId,
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(EVENTS.AGENT_EVENT, {
        detail: { source: 'supabase-sync', status: { ...statusState } },
      })
    );
  }
}

export function isRealtimeHealthy(): boolean {
  return (
    isSupabaseConfigured() &&
    (typeof navigator === 'undefined' || navigator.onLine !== false) &&
    realtimeChannelSubscribed
  );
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
    const parsed = raw ? (JSON.parse(raw) as Partial<OutboxEntry>[]) : [];
    const fallbackIso = new Date(0).toISOString();
    const mapped = parsed.map((entry) => ({
      id: String(entry.id || ''),
      resource: String(entry.resource || ''),
      mutationType: entry.mutationType || 'INSERT',
      item: entry.item || {},
      tenantId: entry.tenantId,
      queuedAt: entry.queuedAt || fallbackIso,
      attempts: typeof entry.attempts === 'number' && Number.isFinite(entry.attempts) ? entry.attempts : 0,
      nextRetryAt: entry.nextRetryAt || fallbackIso,
      ...(entry.lastError ? { lastError: entry.lastError } : {}),
    }));
    pendingOutboxCountByTenant.set(normalizedTenant, mapped.length);
    return mapped;
  } catch {
    pendingOutboxCountByTenant.set(normalizedTenant, 0);
    return [];
  }
}

function writeOutbox(entries: OutboxEntry[], tenantId: string = resolveActiveTenantIdFromStorage()) {
  if (typeof localStorage === 'undefined') return;
  const normalizedTenant = normalizeTenantId(tenantId);
  try {
    localStorage.setItem(getOutboxKey(normalizedTenant), JSON.stringify(entries));
    pendingOutboxCountByTenant.set(normalizedTenant, entries.length);
    if (normalizedTenant === resolveActiveTenantIdFromStorage()) {
      statusState.pendingOutboxCount = entries.length;
    }
  } catch {
    // Ignore storage quota errors
  }
}

function readDlq(tenantId: string = resolveActiveTenantIdFromStorage()): DlqEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getDlqKey(tenantId));
    return raw ? (JSON.parse(raw) as DlqEntry[]) : [];
  } catch {
    return [];
  }
}

function quarantineToDlq(
  entry: OutboxEntry,
  reason: string,
  tenantId: string = resolveActiveTenantIdFromStorage()
) {
  if (typeof localStorage === 'undefined') return;
  const normalizedTenant = normalizeTenantId(tenantId);
  try {
    const existing = readDlq(normalizedTenant);
    const next: DlqEntry[] = [
      ...existing,
      {
        ...entry,
        lastError: reason,
        quarantinedAt: new Date().toISOString(),
        reason,
      },
    ].slice(-MAX_DLQ_ENTRIES);
    localStorage.setItem(getDlqKey(normalizedTenant), JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export const UNIQUE_ID_CONFLICT_EVENT = 'bls-unique-id-conflict';

/**
 * Allocates a collision-free sequential identifier atomically via Postgres RPC
 * `public.next_campus_identifier`. Returns `null` when offline, unconfigured,
 * or when the RPC cannot be reached so callers can fall back seamlessly to
 * local sequence allocation.
 */
export async function allocateAtomicCampusIdentifier(params: {
  tenantId?: string;
  kind: string;
  prefix: string;
  pad?: number;
}): Promise<string | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return null;
  }
  const tenantId = normalizeTenantId(params.tenantId || resolveActiveTenantIdFromStorage());
  const kind = params.kind.trim();
  const prefix = params.prefix.trim();
  const pad = params.pad ?? 4;
  if (!kind || !prefix) return null;

  try {
    const { data, error } = await client.rpc('next_campus_identifier', {
      p_tenant_id: tenantId,
      p_kind: kind,
      p_prefix: prefix,
      p_pad: pad,
    });
    if (error || typeof data !== 'string') {
      return null;
    }
    const cleaned = data.trim();
    if (!cleaned || !cleaned.toUpperCase().startsWith(prefix.toUpperCase())) {
      return null;
    }
    return cleaned;
  } catch {
    return null;
  }
}

function getErrorDetails(err: unknown): { code: string; message: string } {
  if (err && typeof err === 'object') {
    const obj = err as { code?: unknown; message?: unknown };
    return {
      code: String(obj.code || '').toUpperCase(),
      message: typeof obj.message === 'string' && obj.message ? obj.message : 'Supabase error',
    };
  }
  return { code: '', message: typeof err === 'string' ? err : 'Supabase error' };
}

function isNonRetryableSupabaseError(err: unknown): boolean {
  const { code, message } = getErrorDetails(err);
  if (
    code.startsWith('22') ||
    code.startsWith('23') ||
    code === '42501' ||
    code.startsWith('PGRST')
  ) {
    return true;
  }
  const lowerMsg = message.toLowerCase();
  if (lowerMsg.includes('permanently locked') || lowerMsg.includes('user_tombstoned')) {
    return true;
  }
  return false;
}

function resolveItemTenantId(item?: SyncRecord): string {
  const raw = typeof item?.tenantId === 'string' ? item.tenantId : undefined;
  if (raw === SUPERADMIN_TENANT_ID) return SUPERADMIN_TENANT_ID;
  return normalizeTenantId(raw || resolveActiveTenantIdFromStorage());
}

function enqueueOutbox(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  item: SyncRecord,
  lastError?: string
) {
  const itemTenantId = resolveItemTenantId(item);
  const queue = readOutbox(itemTenantId).filter(
    (e) => !(e.resource === resource && e.item?.id === item?.id)
  );
  const nowIso = new Date().toISOString();
  queue.push({
    id: item.id || `${resource}-${Date.now()}`,
    resource,
    mutationType,
    item: { ...item, tenantId: itemTenantId },
    tenantId: itemTenantId,
    queuedAt: nowIso,
    attempts: 0,
    nextRetryAt: nowIso,
    ...(lastError ? { lastError } : {}),
  });
  writeOutbox(queue, itemTenantId);
  notifyStatusChange();
}

/**
 * Convert an app entity into normalized Postgres columns + full JSONB payload.
 */
export function buildSupabaseRow(resource: string, rawItem: SyncRecord): SyncRecord {
  const nowIso = new Date().toISOString();
  const resolvedTenant = resolveItemTenantId(rawItem);
  const item: Record<string, any> = { // eslint-disable-line @typescript-eslint/no-explicit-any -- internal JSONB field normalization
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
    case 'users': {
      // Never emit plaintext secrets when their corresponding PBKDF2 hash is already present.
      const hasPasswordHash =
        typeof item.passwordHash === 'string' && item.passwordHash.trim().length > 0;
      const hasPinHash =
        typeof item.pinHash === 'string' && item.pinHash.trim().length > 0;
      const hasParentAccessPasswordHash =
        typeof item.parentAccessPasswordHash === 'string' &&
        item.parentAccessPasswordHash.trim().length > 0;

      const userData =
        hasPasswordHash || hasPinHash || hasParentAccessPasswordHash ? { ...item } : item;
      if (hasPasswordHash) delete userData.password;
      if (hasPinHash) delete userData.pin;
      if (hasParentAccessPasswordHash) delete userData.parentAccessPassword;

      const sessionRevokedBefore =
        item.sessionRevokedBefore != null && Number.isFinite(Number(item.sessionRevokedBefore))
          ? Math.floor(Number(item.sessionRevokedBefore))
          : null;
      const lifecycleVersion =
        item.lifecycleVersion != null &&
        Number.isFinite(Number(item.lifecycleVersion)) &&
        Number(item.lifecycleVersion) >= 1
          ? Math.floor(Number(item.lifecycleVersion))
          : 1;

      return {
        ...base,
        data: userData,
        school_id: item.schoolId || null,
        reg_no: item.regNo || null,
        name: item.name || '',
        email: item.email || '',
        role: item.role || 'student',
        phone: item.phone || '',
        whatsapp_phone: item.whatsappPhone || '',
        parent_access_password: hasParentAccessPasswordHash
          ? ''
          : item.parentAccessPassword || '',
        pin: hasPinHash ? '' : item.pin || '',
        password: hasPasswordHash ? '' : item.password || '',
        class_id: item.classId || '',
        student_ids: Array.isArray(item.studentIds) ? item.studentIds : [],
        status: item.status || 'active',
        student_lifecycle_status: item.studentLifecycleStatus || 'active',
        is_archived: Boolean(item.isArchived ?? false),
        archived_at: item.archivedAt || null,
        deleted_at: item.deletedAt || null,
        session_revoked_before: sessionRevokedBefore,
        lifecycle_version: lifecycleVersion,
      };
    }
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

function normalizeCoalescedLifecycleStatus(val: unknown): unknown {
  if (typeof val === 'string' && val.trim().toLowerCase() === 'active') {
    return 'Active';
  }
  return val;
}

/**
 * Reconstruct full TypeScript entity from a Supabase Postgres row.
 */
export function entityFromSupabaseRow(row: SyncRecord): SyncRecord {
  const payload =
    row.data && typeof row.data === 'object' ? { ...(row.data as SyncRecord) } : {};
  const rawTenant = row.tenant_id || payload.tenantId;
  const resolvedTenant =
    rawTenant === SUPERADMIN_TENANT_ID
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(typeof rawTenant === 'string' ? rawTenant : undefined);
  const isAttendanceRow =
    'is_locked' in row ||
    ('class_id' in row && 'date' in row && 'records' in row);
  const isUserRow =
    'school_id' in row ||
    'reg_no' in row ||
    'whatsapp_phone' in row ||
    'parent_access_password' in row ||
    'student_lifecycle_status' in row;

  const userCoalesced: SyncRecord = {};
  if (isUserRow) {
    const schoolId = payload.schoolId ?? (row.school_id || undefined);
    const regNo = payload.regNo ?? (row.reg_no || undefined);
    const name = payload.name ?? row.name;
    const email = payload.email ?? row.email;
    const role = payload.role ?? row.role;
    const phone = payload.phone ?? row.phone;
    const whatsappPhone = payload.whatsappPhone ?? row.whatsapp_phone;
    const classId = payload.classId ?? row.class_id;
    const studentIds = Array.isArray(payload.studentIds)
      ? payload.studentIds
      : Array.isArray(row.student_ids)
        ? row.student_ids
        : undefined;
    const status = payload.status ?? row.status;
    const studentLifecycleStatus = normalizeCoalescedLifecycleStatus(
      payload.studentLifecycleStatus ?? row.student_lifecycle_status
    );
    const password =
      typeof payload.password === 'string' && payload.password.length > 0
        ? payload.password
        : typeof row.password === 'string' && row.password.length > 0
          ? row.password
          : undefined;
    const passwordHash =
      typeof payload.passwordHash === 'string' && payload.passwordHash.length > 0
        ? payload.passwordHash
        : typeof row.password_hash === 'string' && row.password_hash.length > 0
          ? row.password_hash
          : undefined;
    const pin =
      typeof payload.pin === 'string' && payload.pin.length > 0
        ? payload.pin
        : typeof row.pin === 'string' && row.pin.length > 0
          ? row.pin
          : undefined;
    const pinHash =
      typeof payload.pinHash === 'string' && payload.pinHash.length > 0
        ? payload.pinHash
        : typeof row.pin_hash === 'string' && row.pin_hash.length > 0
          ? row.pin_hash
          : undefined;
    const parentAccessPassword =
      typeof payload.parentAccessPassword === 'string' && payload.parentAccessPassword.length > 0
        ? payload.parentAccessPassword
        : typeof row.parent_access_password === 'string' && row.parent_access_password.length > 0
          ? row.parent_access_password
          : undefined;

    if (schoolId !== undefined) userCoalesced.schoolId = schoolId;
    if (regNo !== undefined) userCoalesced.regNo = regNo;
    if (name !== undefined) userCoalesced.name = name;
    if (email !== undefined) userCoalesced.email = email;
    if (role !== undefined) userCoalesced.role = role;
    if (phone !== undefined) userCoalesced.phone = phone;
    if (whatsappPhone !== undefined) userCoalesced.whatsappPhone = whatsappPhone;
    if (classId !== undefined) userCoalesced.classId = classId;
    if (studentIds !== undefined) userCoalesced.studentIds = studentIds;
    if (status !== undefined) userCoalesced.status = status;
    if (studentLifecycleStatus !== undefined) {
      userCoalesced.studentLifecycleStatus = studentLifecycleStatus;
    }
    if (password !== undefined) userCoalesced.password = password;
    if (passwordHash !== undefined) userCoalesced.passwordHash = passwordHash;
    if (pin !== undefined) userCoalesced.pin = pin;
    if (pinHash !== undefined) userCoalesced.pinHash = pinHash;
    if (parentAccessPassword !== undefined) {
      userCoalesced.parentAccessPassword = parentAccessPassword;
    }
    if (payload.mustChangePassword !== undefined || row.must_change_password !== undefined) {
      userCoalesced.mustChangePassword = Boolean(payload.mustChangePassword ?? row.must_change_password);
    }
    if (payload.sessionRevokedBefore !== undefined || row.session_revoked_before != null) {
      userCoalesced.sessionRevokedBefore = payload.sessionRevokedBefore ?? row.session_revoked_before;
    }
    if (payload.isArchived !== undefined || row.is_archived !== undefined) {
      userCoalesced.isArchived = Boolean(payload.isArchived ?? row.is_archived);
    }
    if (payload.householdId !== undefined || row.household_id) {
      userCoalesced.householdId = payload.householdId ?? row.household_id;
    }
    if (Array.isArray(payload.permissions) || Array.isArray(row.permissions)) {
      userCoalesced.permissions = Array.isArray(payload.permissions)
        ? payload.permissions
        : row.permissions;
    }
    if (payload.lastLoginAt !== undefined || row.last_login_at) {
      userCoalesced.lastLoginAt = payload.lastLoginAt ?? row.last_login_at;
    }
    if (payload.lastLoginDevice !== undefined || row.last_login_device) {
      userCoalesced.lastLoginDevice = payload.lastLoginDevice ?? row.last_login_device;
    }
    if (password || passwordHash || payload.hasPassword) {
      userCoalesced.hasPassword = true;
    }
    if (pin || pinHash || payload.hasPin) {
      userCoalesced.hasPin = true;
    }
    if (parentAccessPassword || payload.hasParentPin) {
      userCoalesced.hasParentPin = true;
    }
  }

  return {
    ...payload,
    ...userCoalesced,
    id: row.id || payload.id,
    tenantId: resolvedTenant,
    createdAt: payload.createdAt || row.created_at,
    updatedAt: payload.updatedAt || row.updated_at,
    ...(isAttendanceRow
      ? {
          classId: payload.classId ?? row.class_id,
          className: payload.className ?? row.class_name,
          date: payload.date ?? row.date,
          markedBy: payload.markedBy ?? row.marked_by,
          markedByName: payload.markedByName ?? row.marked_by_name,
          isLocked: payload.isLocked ?? row.is_locked,
          submittedAt: payload.submittedAt ?? row.submitted_at,
          records: Array.isArray(payload.records)
            ? payload.records
            : Array.isArray(row.records)
              ? row.records
              : [],
        }
      : {}),
  };
}

/**
 * Push a single mutation (INSERT / UPDATE / DELETE) to Supabase with offline outbox fallback.
 * Serialized per `${resource}:${id}` so rapid U1 -> U2 updates never invert on Postgres.
 */
export function pushMutationToSupabase<T extends object>(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  item: T
): Promise<boolean> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  const record = item as SyncRecord;
  if (!client || !table || !record?.id) return Promise.resolve(false);

  const queueKey = `${resource}:${String(record.id)}`;
  const previous = writeSerializationQueues.get(queueKey) ?? Promise.resolve();

  const task = previous
    .catch(() => {})
    .then(() => executePushMutationToSupabase(resource, mutationType, record));

  writeSerializationQueues.set(queueKey, task);
  task.finally(() => {
    if (writeSerializationQueues.get(queueKey) === task) {
      writeSerializationQueues.delete(queueKey);
    }
  });

  return task;
}

async function executePushMutationToSupabase(
  resource: string,
  mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
  record: SyncRecord
): Promise<boolean> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  if (!client || !table || !record?.id) return false;

  const rowTenantId = resolveItemTenantId(record);

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineMsg = 'Offline: mutation queued in outbox';
    statusState.connected = false;
    statusState.lastError = offlineMsg;
    enqueueOutbox(resource, mutationType, { ...record, tenantId: rowTenantId }, offlineMsg);
    scheduleOutboxFlush(rowTenantId);
    return false;
  }

  try {
    if (mutationType === 'DELETE') {
      recordRecentPushEcho(resource, String(record.id), 'DELETE');
      const { error } = await client
        .from(table)
        .delete()
        .eq('id', String(record.id))
        .eq('tenant_id', rowTenantId);
      if (error) throw error;
    } else {
      const activeSyncUser = getActiveSyncUserFromStorage();
      const isParentUserSession = activeSyncUser?.role === 'parent';
      if (resource === 'users' && mutationType === 'UPDATE' && isParentUserSession) {
        // Never let a credential-stripped parent cache overwrite `public.users` credentials in Postgres.
        return true;
      }
      const row = buildSupabaseRow(resource, { ...record, tenantId: rowTenantId });
      recordRecentPushEcho(resource, String(record.id), mutationType, row.updated_at);
      const { error } = await client
        .from(table)
        .upsert(row, { onConflict: 'id' });
      if (error) throw error;
    }

    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    statusState.lastError = null;
    return true;
  } catch (err: unknown) {
    const { code, message: msg } = getErrorDetails(err);
    // Never retry immutable attendance trigger rejections, tombstoned user conflicts, or non-retryable Postgres/PostgREST 4xx errors
    if (isNonRetryableSupabaseError(err)) {
      const lowerMsg = msg.toLowerCase();
      const isUniqueViolation = code === '23505';
      const displayMsg = isUniqueViolation
        ? `Unique ID conflict on ${resource} (${record.id}): another device already assigned this Registration No or School ID. ${msg}`
        : msg;
      statusState.lastError = displayMsg;
      if (lowerMsg.includes('user_tombstoned')) {
        console.warn(`[SupabaseSync] Dropping stale mutation for tombstoned user ${record.id}:`, msg);
      } else if (isUniqueViolation) {
        console.error(`[SupabaseSync] Unique ID conflict (23505) on ${resource} (${mutationType} ${record.id}):`, msg);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(UNIQUE_ID_CONFLICT_EVENT, {
              detail: {
                resource,
                id: String(record.id),
                tenantId: rowTenantId,
                code,
                message: displayMsg,
              },
            })
          );
        }
      } else {
        console.error(`[SupabaseSync] Non-retryable push failure on ${resource} (${mutationType} ${record.id}):`, msg);
      }
      if (!lowerMsg.includes('permanently locked') && !lowerMsg.includes('user_tombstoned')) {
        const nowIso = new Date().toISOString();
        quarantineToDlq(
          {
            id: String(record.id),
            resource,
            mutationType,
            item: { ...record, tenantId: rowTenantId },
            tenantId: rowTenantId,
            queuedAt: nowIso,
            attempts: 1,
            nextRetryAt: nowIso,
            lastError: displayMsg,
          },
          displayMsg,
          rowTenantId
        );
      }
      notifyStatusChange();
      return false;
    }
    statusState.connected = false;
    statusState.lastError = msg;
    enqueueOutbox(resource, mutationType, { ...record, tenantId: rowTenantId }, msg);
    scheduleOutboxFlush(rowTenantId);
    return false;
  }
}

/**
 * Flush queued offline mutations once connectivity is restored.
 * Uses a per-tenant mutex, chunked upserts (100 rows), and re-read/merge around async writes
 * so concurrent enqueueOutbox() calls are never clobbered.
 */
export async function flushSupabaseOutbox(tenantIdOverride?: string): Promise<number> {
  const client = getSupabaseClient();
  if (!client) return 0;

  const activeTenantId = normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());
  const existingFlight = inFlightFlushes.get(activeTenantId);
  if (existingFlight) {
    return existingFlight;
  }

  const flushPromise = (async (): Promise<number> => {
    const queue = readOutbox(activeTenantId);
    if (queue.length === 0) return 0;

    const nowMs = Date.now();
    const succeededKeys = new Map<string, string>();
    const quarantinedKeys = new Map<string, string>();
    const updatedEntries = new Map<string, OutboxEntry>();
    let flushed = 0;
    let lastFlushError: string | null = null;

    const recordEntryFailure = (entry: OutboxEntry, entryKey: string, err: unknown) => {
      const { code, message: msg } = getErrorDetails(err);
      const isUniqueViolation = code === '23505';
      const displayMsg = isUniqueViolation
        ? `Unique ID conflict on ${entry.resource} (${entry.item?.id ?? entry.id}): another device already assigned this Registration No or School ID. ${msg}`
        : msg;
      lastFlushError = displayMsg;
      const nextAttempts = (entry.attempts ?? 0) + 1;

      if (isNonRetryableSupabaseError(err) || nextAttempts >= MAX_OUTBOX_ATTEMPTS) {
        quarantinedKeys.set(entryKey, entry.queuedAt);
        const lowerMsg = String(msg).toLowerCase();
        const isTombstoned = lowerMsg.includes('user_tombstoned');
        if (isTombstoned) {
          console.warn(
            `[SupabaseSync] Dropping stale outbox entry for tombstoned user ${entry.item?.id ?? entry.id}`
          );
        } else {
          if (isUniqueViolation && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent(UNIQUE_ID_CONFLICT_EVENT, {
                detail: {
                  resource: entry.resource,
                  id: String(entry.item?.id ?? entry.id),
                  tenantId: activeTenantId,
                  code,
                  message: displayMsg,
                },
              })
            );
          }
          if (!lowerMsg.includes('permanently locked')) {
            quarantineToDlq(
              { ...entry, attempts: nextAttempts, lastError: displayMsg },
              displayMsg,
              activeTenantId
            );
          }
        }
      } else {
        const backoffMs = Math.min(
          BASE_BACKOFF_MS * Math.pow(2, entry.attempts ?? 0),
          MAX_BACKOFF_MS
        );
        updatedEntries.set(entryKey, {
          ...entry,
          attempts: nextAttempts,
          nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
          lastError: displayMsg,
        });
      }
    };

    const dueDeletes: Array<{ entry: OutboxEntry; entryKey: string; table: string; rowTenantId: string }> = [];
    const upsertsByTable = new Map<
      string,
      Array<{ entry: OutboxEntry; entryKey: string; row: SyncRecord }>
    >();

    for (const entry of queue) {
      const entryKey = `${entry.resource}::${entry.item?.id ?? entry.id}`;
      const table = RESOURCE_TO_TABLE[entry.resource];
      if (!table) {
        quarantinedKeys.set(entryKey, entry.queuedAt);
        quarantineToDlq(entry, `Unknown resource: ${entry.resource}`, activeTenantId);
        continue;
      }

      const nextRetryMs = entry.nextRetryAt ? Date.parse(entry.nextRetryAt) : 0;
      if (Number.isFinite(nextRetryMs) && nextRetryMs > nowMs) {
        continue;
      }

      const rowTenantId = entry.tenantId || resolveItemTenantId(entry.item);
      if (entry.mutationType === 'DELETE') {
        dueDeletes.push({ entry, entryKey, table, rowTenantId });
      } else {
        const row = buildSupabaseRow(entry.resource, { ...entry.item, tenantId: rowTenantId });
        let group = upsertsByTable.get(table);
        if (!group) {
          group = [];
          upsertsByTable.set(table, group);
        }
        group.push({ entry, entryKey, row });
      }
    }

    for (const { entry, entryKey, table, rowTenantId } of dueDeletes) {
      try {
        recordRecentPushEcho(entry.resource, String(entry.item.id), 'DELETE');
        const { error } = await client
          .from(table)
          .delete()
          .eq('id', entry.item.id)
          .eq('tenant_id', rowTenantId);
        if (error) throw error;
        succeededKeys.set(entryKey, entry.queuedAt);
        flushed += 1;
      } catch (err: unknown) {
        recordEntryFailure(entry, entryKey, err);
      }
    }

    for (const [table, group] of upsertsByTable) {
      for (let i = 0; i < group.length; i += UPSERT_CHUNK_SIZE) {
        const chunk = group.slice(i, i + UPSERT_CHUNK_SIZE);
        const rows = chunk.map((c) => c.row);
        for (const c of chunk) {
          recordRecentPushEcho(c.entry.resource, String(c.row.id), c.entry.mutationType, c.row.updated_at);
        }
        try {
          const { error } = await client.from(table).upsert(rows, { onConflict: 'id' });
          if (error) throw error;
          for (const c of chunk) {
            succeededKeys.set(c.entryKey, c.entry.queuedAt);
          }
          flushed += chunk.length;
        } catch (chunkErr: unknown) {
          if (chunk.length === 1) {
            recordEntryFailure(chunk[0].entry, chunk[0].entryKey, chunkErr);
          } else {
            // Isolate individual bad rows so healthy rows in the 100-row batch still flush
            for (const c of chunk) {
              try {
                const { error } = await client.from(table).upsert(c.row, { onConflict: 'id' });
                if (error) throw error;
                succeededKeys.set(c.entryKey, c.entry.queuedAt);
                flushed += 1;
              } catch (rowErr: unknown) {
                recordEntryFailure(c.entry, c.entryKey, rowErr);
              }
            }
          }
        }
      }
    }

    // Re-read outbox after async writes so concurrent enqueueOutbox() items are never clobbered
    const latestQueue = readOutbox(activeTenantId);
    const mergedRemaining: OutboxEntry[] = [];
    for (const latest of latestQueue) {
      const key = `${latest.resource}::${latest.item?.id ?? latest.id}`;
      if (succeededKeys.get(key) === latest.queuedAt) {
        continue;
      }
      if (quarantinedKeys.get(key) === latest.queuedAt) {
        continue;
      }
      const updated = updatedEntries.get(key);
      if (updated && updated.queuedAt === latest.queuedAt) {
        mergedRemaining.push(updated);
      } else {
        mergedRemaining.push(latest);
      }
    }

    writeOutbox(mergedRemaining, activeTenantId);

    if (lastFlushError) {
      statusState.connected = false;
      statusState.lastError = lastFlushError;
      notifyStatusChange();
    } else if (flushed > 0) {
      statusState.connected = true;
      statusState.lastSyncedAt = new Date().toISOString();
      statusState.lastError = null;
      notifyStatusChange();
    } else if (quarantinedKeys.size > 0) {
      notifyStatusChange();
    }

    return flushed;
  })().finally(() => {
    inFlightFlushes.delete(activeTenantId);
  });

  inFlightFlushes.set(activeTenantId, flushPromise);
  return flushPromise;
}

const PARENT_BLOCKED_SYNC_RESOURCES = new Set([
  'expenses',
  'dailyClosings',
  'admissions',
  'contactInquiries',
  'inventory',
  'activityLogs',
]);

const PARENT_STUDENT_SCOPED_RESOURCES = new Set([
  'feeRecords',
  'submissions',
  'examResults',
  'parentNotifications',
]);

const SENSITIVE_SYNC_FIELDS = [
  'password',
  'passwordHash',
  'pin',
  'pinHash',
  'parentAccessPassword',
  'parentAccessPasswordHash',
] as const;

interface ActiveSyncUserContext {
  id: string;
  role: string;
  studentIds: string[];
}

function getActiveSyncUserFromStorage(): ActiveSyncUserContext | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('bls_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown; role?: unknown; studentIds?: unknown };
    if (!parsed || typeof parsed !== 'object' || typeof parsed.role !== 'string') return null;
    return {
      id: typeof parsed.id === 'string' ? parsed.id : '',
      role: parsed.role,
      studentIds: Array.isArray(parsed.studentIds)
        ? parsed.studentIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
        : [],
    };
  } catch {
    return null;
  }
}

function stripSensitiveFieldsFromSyncRecord(row: SyncRecord): SyncRecord {
  let copy: SyncRecord | null = null;
  for (const key of SENSITIVE_SYNC_FIELDS) {
    if (key in row) {
      if (!copy) copy = { ...row };
      delete copy[key];
    }
  }
  return copy ?? row;
}

function filterSyncedRowsForParent(
  resource: string,
  rows: SyncRecord[],
  parentUser: ActiveSyncUserContext
): SyncRecord[] {
  if (PARENT_BLOCKED_SYNC_RESOURCES.has(resource)) {
    return [];
  }

  const allowedStudentIds = new Set(parentUser.studentIds);

  if (resource === 'users') {
    return rows
      .filter((r) => {
        const id = typeof r.id === 'string' ? r.id : '';
        return id === parentUser.id || allowedStudentIds.has(id);
      })
      .map(stripSensitiveFieldsFromSyncRecord);
  }

  if (PARENT_STUDENT_SCOPED_RESOURCES.has(resource)) {
    return rows.filter(
      (r) => typeof r.studentId === 'string' && allowedStudentIds.has(r.studentId)
    );
  }

  if (resource === 'attendance') {
    const scoped: SyncRecord[] = [];
    for (const r of rows) {
      const recs = Array.isArray(r.records) ? (r.records as SyncRecord[]) : [];
      const childRecs = recs.filter(
        (entry) => typeof entry?.studentId === 'string' && allowedStudentIds.has(entry.studentId)
      );
      if (childRecs.length > 0) {
        scoped.push({ ...r, records: childRecs });
      }
    }
    return scoped;
  }

  return rows.map(stripSensitiveFieldsFromSyncRecord);
}

/**
 * Fetch a table from Supabase scoped to a single tenant
 * (or cross-tenant ONLY when tenantIdOverride is '*'/'ALL' AND options.allowCrossTenant === true).
 * Supports incremental cursor fetching via options.sinceIso (.gte('updated_at', sinceIso)).
 */
export async function fetchResourceFromSupabase(
  resource: string,
  tenantIdOverride?: string | null,
  options?: { allowCrossTenant?: boolean; sinceIso?: string; forceFullSync?: boolean }
): Promise<SyncRecord[] | null> {
  const client = getSupabaseClient();
  const table = RESOURCE_TO_TABLE[resource];
  if (!client || !table) return null;

  const activeSyncUser = getActiveSyncUserFromStorage();
  if (activeSyncUser?.role === 'parent' && PARENT_BLOCKED_SYNC_RESOURCES.has(resource)) {
    return [];
  }

  const wantsCrossTenant = tenantIdOverride === '*' || tenantIdOverride === 'ALL';
  if (wantsCrossTenant && options?.allowCrossTenant !== true) {
    statusState.lastError = 'Cross-tenant fetch requires explicit { allowCrossTenant: true }';
    return null;
  }

  const isCrossTenant = wantsCrossTenant && options?.allowCrossTenant === true;
  const targetTenantId = isCrossTenant
    ? null
    : tenantIdOverride === SUPERADMIN_TENANT_ID
      ? SUPERADMIN_TENANT_ID
      : normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());

  const sinceIso = !options?.forceFullSync && options?.sinceIso ? options.sinceIso : undefined;

  try {
    const allRows: SyncRecord[] = [];
    const pageSize = 1000;
    let from = 0;

    while (true) {
      let query = client.from(table).select('*').order('id', { ascending: true });
      if (targetTenantId) {
        query = query.eq('tenant_id', targetTenantId);
      }
      if (sinceIso) {
        query = query.gte('updated_at', sinceIso);
      }
      const { data, error } = await query.range(from, from + pageSize - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      allRows.push(...(data as SyncRecord[]));
      if (data.length < pageSize) break;
      from += pageSize;
    }

    statusState.connected = true;
    statusState.lastSyncedAt = new Date().toISOString();
    statusState.lastError = null;
    const mapped = allRows.map(entityFromSupabaseRow);
    if (activeSyncUser?.role === 'parent') {
      return filterSyncedRowsForParent(resource, mapped, activeSyncUser);
    }
    return mapped;
  } catch (err: unknown) {
    statusState.connected = false;
    statusState.lastError = getErrorDetails(err).message;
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

function mergeSyncedAttendanceRecords(
  localRec: SyncRecord,
  remoteRec: SyncRecord,
  localTs: number,
  remoteTs: number
): { merged: SyncRecord; shouldPushUp: boolean } {
  const localLocked = localRec.isLocked !== false;
  const remoteLocked = remoteRec.isLocked !== false;
  const localNewer = localTs > remoteTs;

  const isExplicitLocalUnlock = remoteLocked && localRec.isLocked === false && localNewer;
  const isExplicitRemoteUnlock = localLocked && remoteRec.isLocked === false && remoteTs > localTs;

  const localEntries = Array.isArray(localRec.records) ? (localRec.records as SyncRecord[]) : [];
  const remoteEntries = Array.isArray(remoteRec.records) ? (remoteRec.records as SyncRecord[]) : [];

  const byStudentId = new Map<string, SyncRecord>();
  const preferLocal =
    (localLocked && !remoteLocked && !isExplicitRemoteUnlock) ||
    (localLocked === remoteLocked && localNewer);

  const lower = preferLocal ? remoteEntries : localEntries;
  const higher = preferLocal ? localEntries : remoteEntries;

  for (const entry of lower) {
    if (typeof entry?.studentId === 'string' && entry.studentId) {
      byStudentId.set(entry.studentId, entry);
    }
  }
  for (const entry of higher) {
    if (typeof entry?.studentId === 'string' && entry.studentId) {
      byStudentId.set(entry.studentId, entry);
    }
  }

  const mergedRecords = Array.from(byStudentId.values());
  const remoteStudentIds = new Set(
    remoteEntries.map((e) => e?.studentId).filter((s): s is string => typeof s === 'string')
  );
  const localAddedStudents = mergedRecords.some(
    (e) => typeof e?.studentId === 'string' && !remoteStudentIds.has(e.studentId)
  );

  const nextIsLocked = remoteLocked
    ? isExplicitLocalUnlock
      ? false
      : remoteRec.isLocked ?? true
    : localLocked && !isExplicitRemoteUnlock
      ? localRec.isLocked ?? true
      : false;

  const base = localNewer ? { ...remoteRec, ...localRec } : { ...localRec, ...remoteRec };
  const merged: SyncRecord = {
    ...base,
    isLocked: nextIsLocked,
    records: mergedRecords,
  };
  return {
    merged,
    shouldPushUp: localNewer || localAddedStudents || (localLocked && !remoteLocked && !isExplicitRemoteUnlock),
  };
}

function coalescePreservedUserCredentials(
  localRec: SyncRecord | undefined,
  remoteRec: SyncRecord,
  preserveEmptyRemote: boolean
): SyncRecord {
  if (!localRec) return remoteRec;
  let copy: SyncRecord | null = null;
  for (const key of SENSITIVE_SYNC_FIELDS) {
    const remoteVal = remoteRec[key];
    const localVal = localRec[key];
    const shouldPreserve =
      localVal !== undefined &&
      Boolean(localVal) &&
      (remoteVal === undefined || (preserveEmptyRemote && !remoteVal));
    if (shouldPreserve) {
      if (!copy) copy = { ...remoteRec };
      copy[key] = localVal;
    }
  }
  for (const flagKey of ['hasPassword', 'hasPin', 'hasParentPin'] as const) {
    if (localRec[flagKey] === true && remoteRec[flagKey] !== true) {
      if (!copy) copy = { ...remoteRec };
      copy[flagKey] = true;
    } else if (remoteRec[flagKey] === undefined && localRec[flagKey] !== undefined) {
      if (!copy) copy = { ...remoteRec };
      copy[flagKey] = localRec[flagKey];
    }
  }
  return copy ?? remoteRec;
}

function mergeParentAttendanceSubset(localRec: SyncRecord, remoteRec: SyncRecord): SyncRecord {
  const localEntries = Array.isArray(localRec.records) ? (localRec.records as SyncRecord[]) : [];
  const remoteEntries = Array.isArray(remoteRec.records) ? (remoteRec.records as SyncRecord[]) : [];
  const byStudentId = new Map<string, SyncRecord>();
  for (const entry of localEntries) {
    if (typeof entry?.studentId === 'string' && entry.studentId) {
      byStudentId.set(entry.studentId, entry);
    }
  }
  for (const entry of remoteEntries) {
    if (typeof entry?.studentId === 'string' && entry.studentId) {
      byStudentId.set(entry.studentId, entry);
    }
  }
  return {
    ...localRec,
    ...remoteRec,
    records: Array.from(byStudentId.values()),
  };
}

/**
 * Merge local cached records and remote Supabase records cleanly by ID & updatedAt,
 * using incremental cursors when available and respecting remote deletes on full syncs.
 */
export async function syncSingleResource<T extends object = SyncRecord>(
  resource: string,
  getLocal: () => T[],
  setLocal: (items: T[]) => void,
  tenantIdOverride?: string | null,
  options?: { forceFullSync?: boolean }
): Promise<T[]> {
  const targetTenantId = normalizeTenantId(tenantIdOverride || resolveActiveTenantIdFromStorage());
  if (targetTenantId === SUPERADMIN_TENANT_ID) {
    return getLocal();
  }
  const activeSyncUser = getActiveSyncUserFromStorage();
  const isParentUser = activeSyncUser?.role === 'parent';
  if (isParentUser && PARENT_BLOCKED_SYNC_RESOURCES.has(resource)) {
    return getLocal();
  }
  const cursorKey = `${targetTenantId}:${resource}`;
  const forceParentAttendanceFull = isParentUser && resource === 'attendance';
  const sinceIso =
    options?.forceFullSync || forceParentAttendanceFull
      ? undefined
      : resourceSyncCursors.get(cursorKey);
  const isIncremental = Boolean(sinceIso);
  const allowReconcile = !isIncremental && !isParentUser;

  const remote = await fetchResourceFromSupabase(resource, targetTenantId, {
    sinceIso,
    forceFullSync: options?.forceFullSync || forceParentAttendanceFull,
  });
  const local = getLocal();
  if (!remote) return local;

  const previouslySeen = readSeenRemoteIds(resource, targetTenantId);
  if (
    allowReconcile &&
    remote.length === 0 &&
    local.length > 0 &&
    previouslySeen.size > 0
  ) {
    statusState.lastError = `Aborted ${resource} sync: suspicious empty remote response`;
    notifyStatusChange();
    return local;
  }

  const pendingOutboxById = new Map<string, OutboxEntry>();
  for (const entry of readOutbox(targetTenantId)) {
    if (entry.resource === resource && entry.item?.id) {
      pendingOutboxById.set(String(entry.item.id), entry);
    }
  }

  const canPushResourceFromDevice = !isParentUser || resource === 'submissions';
  const mergedMap = new Map<string, SyncRecord>();
  const toPushUp: Array<{ mutationType: 'INSERT' | 'UPDATE'; item: SyncRecord }> = [];
  const nextSeenIds = allowReconcile ? new Set<string>() : new Set<string>(previouslySeen);

  if (!allowReconcile) {
    // Seed with existing valid local items so incremental or parent-scoped fetches never wipe local records
    for (const rawLocal of local) {
      const l = rawLocal as SyncRecord;
      const lId = typeof l?.id === 'string' || typeof l?.id === 'number' ? String(l.id) : '';
      if (!lId) continue;
      const rawTenant = typeof l.tenantId === 'string' ? l.tenantId : '';
      const itemTenant = rawTenant
        ? rawTenant === SUPERADMIN_TENANT_ID
          ? SUPERADMIN_TENANT_ID
          : normalizeTenantId(rawTenant)
        : targetTenantId;
      if (itemTenant !== targetTenantId) continue;
      if (pendingOutboxById.get(lId)?.mutationType === 'DELETE') continue;
      mergedMap.set(lId, rawTenant ? l : { ...l, tenantId: targetTenantId });
    }

    for (const r of remote) {
      const rId = typeof r?.id === 'string' || typeof r?.id === 'number' ? String(r.id) : '';
      if (!rId) continue;
      if (pendingOutboxById.get(rId)?.mutationType === 'DELETE') continue;

      const existingLocal = mergedMap.get(rId);
      const safeRemote =
        resource === 'users'
          ? coalescePreservedUserCredentials(existingLocal, r, true)
          : r;

      if (!existingLocal) {
        mergedMap.set(rId, safeRemote);
      } else {
        const localTs = new Date(
          (existingLocal.updatedAt as string | number | undefined) ||
            (existingLocal.createdAt as string | number | undefined) ||
            0
        ).getTime();
        const remoteTs = new Date(
          (safeRemote.updatedAt as string | number | undefined) ||
            (safeRemote.createdAt as string | number | undefined) ||
            0
        ).getTime();
        if (resource === 'attendance') {
          if (isParentUser) {
            mergedMap.set(rId, mergeParentAttendanceSubset(existingLocal, safeRemote));
          } else {
            const { merged, shouldPushUp } = mergeSyncedAttendanceRecords(
              existingLocal,
              safeRemote,
              localTs,
              remoteTs
            );
            mergedMap.set(rId, merged);
            if (shouldPushUp) {
              toPushUp.push({ mutationType: 'UPDATE', item: merged });
            }
          }
        } else if (remoteTs >= localTs || !canPushResourceFromDevice) {
          mergedMap.set(rId, safeRemote);
        } else {
          toPushUp.push({ mutationType: 'UPDATE', item: existingLocal });
        }
      }
      nextSeenIds.add(rId);
    }
  } else {
    for (const r of remote) {
      const rId = typeof r?.id === 'string' || typeof r?.id === 'number' ? String(r.id) : '';
      if (!rId) continue;
      // Prevent offline DELETE resurrection while a DELETE mutation is still pending in the outbox
      if (pendingOutboxById.get(rId)?.mutationType === 'DELETE') {
        continue;
      }
      mergedMap.set(rId, r);
      nextSeenIds.add(rId);
    }

    for (const rawLocal of local) {
      const l = rawLocal as SyncRecord;
      const lId = typeof l?.id === 'string' || typeof l?.id === 'number' ? String(l.id) : '';
      if (!lId) continue;
      // Skip records belonging to another tenant; default missing tenantId to targetTenantId
      const rawTenant = typeof l.tenantId === 'string' ? l.tenantId : '';
      const itemTenant = rawTenant
        ? rawTenant === SUPERADMIN_TENANT_ID
          ? SUPERADMIN_TENANT_ID
          : normalizeTenantId(rawTenant)
        : targetTenantId;
      if (itemTenant !== targetTenantId) {
        continue;
      }

      const pendingEntry = pendingOutboxById.get(lId);
      if (pendingEntry?.mutationType === 'DELETE') {
        continue;
      }

      const existing = mergedMap.get(lId);
      if (!existing) {
        // Respect remote DELETE unless this ID is currently pending in the tenant outbox
        if (previouslySeen.has(lId) && !pendingEntry) {
          continue;
        }
        const stamped: SyncRecord = { ...l, tenantId: rawTenant ? itemTenant : targetTenantId };
        mergedMap.set(lId, stamped);
        if (!pendingEntry && canPushResourceFromDevice) {
          toPushUp.push({ mutationType: 'INSERT', item: stamped });
        }
        nextSeenIds.add(lId);
      } else {
        const safeRemote =
          resource === 'users'
            ? coalescePreservedUserCredentials(l, existing, true)
            : existing;
        if (safeRemote !== existing) {
          mergedMap.set(lId, safeRemote);
        }
        const localTs = new Date(
          (l.updatedAt as string | number | undefined) || (l.createdAt as string | number | undefined) || 0
        ).getTime();
        const remoteTs = new Date(
          (safeRemote.updatedAt as string | number | undefined) ||
            (safeRemote.createdAt as string | number | undefined) ||
            0
        ).getTime();
        if (resource === 'attendance') {
          const stamped: SyncRecord = { ...l, tenantId: rawTenant ? itemTenant : targetTenantId };
          const { merged, shouldPushUp } = mergeSyncedAttendanceRecords(
            stamped,
            safeRemote,
            localTs,
            remoteTs
          );
          mergedMap.set(lId, merged);
          if (shouldPushUp) {
            toPushUp.push({ mutationType: 'UPDATE', item: merged });
          }
        } else if (localTs > remoteTs && canPushResourceFromDevice) {
          const stamped: SyncRecord = { ...l, tenantId: rawTenant ? itemTenant : targetTenantId };
          mergedMap.set(lId, stamped);
          toPushUp.push({ mutationType: 'UPDATE', item: stamped });
        }
      }
    }
  }

  if (!isParentUser) {
    writeSeenRemoteIds(resource, nextSeenIds, targetTenantId);
    let maxRemoteMs = 0;
    for (const r of remote) {
      const rawTs = r.updatedAt ?? r.updated_at ?? r.createdAt ?? r.created_at;
      const ms =
        typeof rawTs === 'string' || typeof rawTs === 'number' ? new Date(rawTs).getTime() : 0;
      if (Number.isFinite(ms) && ms > maxRemoteMs) {
        maxRemoteMs = ms;
      }
    }
    if (maxRemoteMs > 0) {
      // Clamp to local clock and keep a 5-minute overlap so minor device clock skew never hides new records.
      const safeCeilingMs = Math.min(maxRemoteMs, Date.now());
      resourceSyncCursors.set(
        cursorKey,
        new Date(Math.max(0, safeCeilingMs - CURSOR_OVERLAP_MS)).toISOString()
      );
    }
  }

  const mergedList = Array.from(mergedMap.values()) as T[];
  if (
    (allowReconcile || remote.length > 0) &&
    (Boolean(options?.forceFullSync) || hasCollectionChanged(local, mergedList))
  ) {
    setLocal(mergedList);
  }

  if (toPushUp.length > 0) {
    const client = getSupabaseClient();
    const table = RESOURCE_TO_TABLE[resource];
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;

    if (client && table && online) {
      const partialErrors: string[] = [];
      for (let i = 0; i < toPushUp.length; i += UPSERT_CHUNK_SIZE) {
        const chunk = toPushUp.slice(i, i + UPSERT_CHUNK_SIZE);
        const rows = chunk.map(({ item }) => {
          const row = buildSupabaseRow(resource, { ...item, tenantId: targetTenantId });
          recordRecentPushEcho(resource, String(row.id), 'UPDATE', row.updated_at);
          return row;
        });

        try {
          const { error } = await client.from(table).upsert(rows, { onConflict: 'id' });
          if (error) throw error;
        } catch {
          const settled = await Promise.allSettled(
            chunk.map(({ mutationType, item }) =>
              pushMutationToSupabase(resource, mutationType, item)
            )
          );
          for (const res of settled) {
            if (res.status === 'rejected') {
              partialErrors.push(getErrorDetails(res.reason).message);
            }
          }
        }
      }
      if (partialErrors.length > 0) {
        statusState.lastError = `Partial ${resource} push error: ${partialErrors[0]}`;
        notifyStatusChange();
      }
    } else {
      const settled = await Promise.allSettled(
        toPushUp.map(({ mutationType, item }) =>
          pushMutationToSupabase(resource, mutationType, item)
        )
      );
      const firstRejected = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (firstRejected) {
        statusState.lastError = getErrorDetails(firstRejected.reason).message;
        notifyStatusChange();
      }
    }
  }

  return mergedList;
}

function collectTenantsWithPendingOutbox(): string[] {
  const candidates = new Set<string>();
  const currentTenant = normalizeTenantId(
    realtimeHandlers?.tenantId || resolveActiveTenantIdFromStorage()
  );
  if (currentTenant && currentTenant !== SUPERADMIN_TENANT_ID) {
    candidates.add(currentTenant);
  }
  for (const [tenantId, count] of pendingOutboxCountByTenant.entries()) {
    if (count > 0 && tenantId !== SUPERADMIN_TENANT_ID) {
      candidates.add(tenantId);
    }
  }
  if (typeof localStorage !== 'undefined') {
    const prefix = `${LEGACY_OUTBOX_KEY}_`;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        const tenantId = normalizeTenantId(key.slice(prefix.length));
        if (tenantId && tenantId !== SUPERADMIN_TENANT_ID) {
          candidates.add(tenantId);
        }
      }
    }
  }

  const pendingTenants: string[] = [];
  for (const tenantId of candidates) {
    const knownCount = pendingOutboxCountByTenant.get(tenantId);
    if (knownCount === 0) continue;
    if (knownCount !== undefined && knownCount > 0) {
      pendingTenants.push(tenantId);
      continue;
    }
    if (readOutbox(tenantId).length > 0) {
      pendingTenants.push(tenantId);
    }
  }
  return pendingTenants;
}

function ensureOutboxFlushLoop(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    for (const tenantId of collectTenantsWithPendingOutbox()) {
      flushSupabaseOutbox(tenantId).catch(() => {});
    }
  }, OUTBOX_FLUSH_INTERVAL_MS);
}

function scheduleOutboxFlush(tenantId: string): void {
  bindLifecycleListeners();
  ensureOutboxFlushLoop();
  if (outboxRetryTimer) {
    clearTimeout(outboxRetryTimer);
    outboxRetryTimer = null;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  const normalizedTenant = normalizeTenantId(tenantId);
  outboxRetryTimer = setTimeout(() => {
    outboxRetryTimer = null;
    void flushSupabaseOutbox(normalizedTenant).catch(() => 0);
  }, OUTBOX_RETRY_DEBOUNCE_MS);
}

async function syncResourcesInChunks(
  getCollection: (resource: string) => unknown[],
  setCollection: (resource: string, items: unknown[]) => void,
  tenantId: string,
  options?: { forceFullSync?: boolean }
): Promise<void> {
  if (tenantId === SUPERADMIN_TENANT_ID) {
    return;
  }
  const activeSyncUser = getActiveSyncUserFromStorage();
  const isParent = activeSyncUser?.role === 'parent';
  const resourcesToSync = isParent
    ? PRIORITIZED_SYNC_RESOURCES.filter((r) => !PARENT_BLOCKED_SYNC_RESOURCES.has(r))
    : PRIORITIZED_SYNC_RESOURCES;

  const partialErrors: string[] = [];
  for (let i = 0; i < resourcesToSync.length; i += SYNC_CONCURRENCY_LIMIT) {
    const chunk = resourcesToSync.slice(i, i + SYNC_CONCURRENCY_LIMIT);
    const results = await Promise.allSettled(
      chunk.map((resource) =>
        syncSingleResource(
          resource,
          () => getCollection(resource),
          (items) => setCollection(resource, items),
          tenantId,
          options
        )
      )
    );
    for (let idx = 0; idx < results.length; idx++) {
      const res = results[idx];
      if (res.status === 'rejected') {
        partialErrors.push(`${chunk[idx]}: ${getErrorDetails(res.reason).message}`);
      }
    }
  }
  if (partialErrors.length > 0) {
    statusState.lastError = `Partial sync error (${partialErrors.length}): ${partialErrors[0]}`;
    notifyStatusChange();
  }
}

function triggerSyncAllResources(
  tenantId: string,
  options?: { forceFullSync?: boolean }
): Promise<void> {
  const currentHandlers = realtimeHandlers;
  if (!currentHandlers) return Promise.resolve();
  const normalizedTenant = normalizeTenantId(tenantId);
  if (normalizedTenant === SUPERADMIN_TENANT_ID) {
    return Promise.resolve();
  }
  if (syncAllInFlight && syncAllInFlight.tenantId === normalizedTenant && !options?.forceFullSync) {
    return syncAllInFlight.promise;
  }

  const promise = (async () => {
    await flushSupabaseOutbox(normalizedTenant).catch(() => 0);
    const latestHandlers = realtimeHandlers;
    if (!latestHandlers) return;
    const latestTenant = normalizeTenantId(
      latestHandlers.tenantId || resolveActiveTenantIdFromStorage()
    );
    if (latestTenant !== normalizedTenant) return;

    await syncResourcesInChunks(
      (res) => latestHandlers.getCollection(res),
      (res, items) => latestHandlers.setCollection(res, items),
      normalizedTenant,
      options
    );
    lastHealthySyncAt = Date.now();
  })().finally(() => {
    if (syncAllInFlight?.promise === promise) {
      syncAllInFlight = null;
    }
  });

  syncAllInFlight = { tenantId: normalizedTenant, promise };
  return promise;
}

function handleConnectivityRestored(): void {
  lastVisibilitySyncAt = Date.now();
  const currentHandlers = realtimeHandlers;
  const currentTenant = normalizeTenantId(
    currentHandlers?.tenantId || resolveActiveTenantIdFromStorage()
  );

  for (const tenantId of collectTenantsWithPendingOutbox()) {
    if (!currentHandlers || tenantId !== currentTenant) {
      void flushSupabaseOutbox(tenantId).catch(() => 0);
    }
  }

  if (!currentHandlers) {
    void flushSupabaseOutbox(currentTenant).catch(() => 0);
    return;
  }

  void triggerSyncAllResources(currentTenant);

  if (!realtimeChannelSubscribed && activeRealtimeTenantId === currentTenant) {
    const latestClient = getSupabaseClient();
    if (latestClient) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      subscribeLmsRealtimeChannel(latestClient, currentTenant, realtimeEpoch, true);
    }
  }
}

function ensureRealtimeCatchupLoop(): void {
  if (catchupPollTimer || typeof window === 'undefined') return;
  catchupPollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const handlers = realtimeHandlers;
    if (!handlers) return;
    const tenant = normalizeTenantId(handlers.tenantId || resolveActiveTenantIdFromStorage());
    if (tenant === SUPERADMIN_TENANT_ID) return;
    if (realtimeChannelSubscribed) {
      if (Date.now() - lastHealthySyncAt < REALTIME_HEALTHY_HEARTBEAT_MS) {
        return;
      }
    }
    void triggerSyncAllResources(tenant);
    if (!realtimeChannelSubscribed && activeRealtimeTenantId === tenant) {
      const latestClient = getSupabaseClient();
      if (latestClient && !reconnectTimer) {
        subscribeLmsRealtimeChannel(latestClient, tenant, realtimeEpoch, true);
      }
    }
  }, REALTIME_DISCONNECTED_CATCHUP_MS);
}

function bindLifecycleListeners(): void {
  if (!onlineListenerBound && typeof window !== 'undefined') {
    onlineListenerBound = true;
    window.addEventListener('online', handleConnectivityRestored);
  }
  if (!focusListenerBound && typeof window !== 'undefined') {
    focusListenerBound = true;
    window.addEventListener('focus', () => {
      const now = Date.now();
      if (now - lastVisibilitySyncAt < VISIBILITY_SYNC_COOLDOWN_MS) return;
      lastVisibilitySyncAt = now;
      handleConnectivityRestored();
    });
  }
  if (!visibilityListenerBound && typeof document !== 'undefined') {
    visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilitySyncAt < VISIBILITY_SYNC_COOLDOWN_MS) {
          return;
        }
        lastVisibilitySyncAt = now;
        handleConnectivityRestored();
      }
    });
  }
}

function scheduleRealtimeReconnect(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  tenantId: string,
  epoch: number
): void {
  if (reconnectTimer || !realtimeHandlers || epoch !== realtimeEpoch) return;
  const baseDelay = RECONNECT_BACKOFF_MS[Math.min(reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
  const delay = baseDelay + Math.floor(Math.random() * 500);
  reconnectAttempt += 1;
  connectionMonitor.update({ reconnecting: true, wsConnected: false });
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!realtimeHandlers || epoch !== realtimeEpoch || activeRealtimeTenantId !== tenantId) {
      return;
    }
    const latestClient = getSupabaseClient() || client;
    subscribeLmsRealtimeChannel(latestClient, tenantId, epoch, true);
  }, delay);
}

function subscribeLmsRealtimeChannel(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  activeTenantId: string,
  epoch: number,
  isReconnect: boolean
): void {
  if (epoch !== realtimeEpoch || !realtimeHandlers || activeRealtimeTenantId !== activeTenantId) {
    return;
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const prevChannel = realtimeChannel;
  const prevClient = realtimeChannelClient || client;
  realtimeChannel = null;
  realtimeChannelClient = null;
  if (prevChannel) {
    void prevClient.removeChannel(prevChannel).catch(() => {});
  }

  let channel = client.channel(`bls-lms-sync-${activeTenantId}-${++lmsRealtimeSeq}`);

  try {
    for (const table of Object.values(RESOURCE_TO_TABLE)) {
      channel = channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table,
          filter: `tenant_id=eq.${activeTenantId}`,
        },
        (payload: {
          table?: string;
          eventType?: string;
          old?: SyncRecord | null;
          new?: SyncRecord | null;
        }) => {
          const currentHandlers = realtimeHandlers;
          if (!currentHandlers || epoch !== realtimeEpoch) return;
          const tbl = payload.table || table;
          const resource = TABLE_TO_RESOURCE[tbl];
          if (!resource) return;
          const activeSyncUser = getActiveSyncUserFromStorage();
          if (activeSyncUser?.role === 'parent' && PARENT_BLOCKED_SYNC_RESOURCES.has(resource)) {
            return;
          }

          if (payload.eventType === 'DELETE') {
            const oldId = payload.old?.id;
            const rawOldTenant = typeof payload.old?.tenant_id === 'string' ? payload.old.tenant_id : '';
            const eventTenantId = rawOldTenant
              ? rawOldTenant === SUPERADMIN_TENANT_ID
                ? SUPERADMIN_TENANT_ID
                : normalizeTenantId(rawOldTenant)
              : activeTenantId;
            if (eventTenantId !== activeTenantId) return;
            if (oldId) {
              if (
                activeSyncUser?.role === 'parent' &&
                resource === 'users' &&
                String(oldId) !== activeSyncUser.id &&
                !activeSyncUser.studentIds.includes(String(oldId))
              ) {
                return;
              }
              if (isSelfEchoRealtimeEvent(resource, String(oldId), 'DELETE')) {
                return;
              }
              currentHandlers.onRemoteDelta(resource, 'DELETE', {
                id: oldId,
                tenantId: eventTenantId,
              });
            }
            return;
          }

          const record = payload.new ? entityFromSupabaseRow(payload.new) : null;
          if (record?.id) {
            if (record.tenantId !== activeTenantId) return;
            const type = payload.eventType === 'INSERT' ? 'INSERT' : 'UPDATE';
            if (isSelfEchoRealtimeEvent(resource, String(record.id), type, record.updatedAt)) {
              return;
            }
            if (activeSyncUser?.role === 'parent') {
              const filtered = filterSyncedRowsForParent(resource, [record], activeSyncUser);
              if (filtered.length === 0) {
                if (resource === 'attendance' && type === 'UPDATE') {
                  currentHandlers.onRemoteDelta(resource, 'DELETE', {
                    id: record.id,
                    tenantId: record.tenantId,
                  });
                }
                return;
              }
              currentHandlers.onRemoteDelta(resource, type, filtered[0]);
              return;
            }
            currentHandlers.onRemoteDelta(resource, type, record);
          }
        }
      );
    }

    realtimeChannel = channel;
    realtimeChannelClient = client;
    channel.subscribe((status, err) => {
      if (channel !== realtimeChannel || epoch !== realtimeEpoch || !realtimeHandlers) {
        return;
      }

      if (status === 'SUBSCRIBED') {
        const wasDisconnected = isReconnect || reconnectAttempt > 0;
        reconnectAttempt = 0;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        realtimeChannelSubscribed = true;
        if (lastHealthySyncAt === 0) {
          lastHealthySyncAt = Date.now();
        }
        statusState.connected = true;
        statusState.lastSyncedAt = new Date().toISOString();
        statusState.lastError = null;
        notifyStatusChange();
        if (wasDisconnected) {
          void triggerSyncAllResources(activeTenantId);
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        realtimeChannelSubscribed = false;
        statusState.connected = false;
        statusState.lastError =
          err?.message ||
          (status === 'TIMED_OUT'
            ? 'Realtime subscription timed out'
            : status === 'CLOSED'
              ? 'Realtime channel closed'
              : 'Realtime channel error');
        notifyStatusChange();
        scheduleRealtimeReconnect(client, activeTenantId, epoch);
      } else {
        realtimeChannelSubscribed = false;
        statusState.connected = false;
        notifyStatusChange();
      }
    });
  } catch (err: unknown) {
    realtimeChannelSubscribed = false;
    statusState.connected = false;
    statusState.lastError = getErrorDetails(err).message;
    notifyStatusChange();
    scheduleRealtimeReconnect(client, activeTenantId, epoch);
  }
}

export async function stopSupabaseRealtimeEngine(): Promise<void> {
  realtimeEpoch += 1;
  reconnectAttempt = 0;
  realtimeChannelSubscribed = false;
  lastHealthySyncAt = 0;
  resourceSyncCursors.clear();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (catchupPollTimer) {
    clearInterval(catchupPollTimer);
    catchupPollTimer = null;
  }
  if (outboxRetryTimer) {
    clearTimeout(outboxRetryTimer);
    outboxRetryTimer = null;
  }
  realtimeHandlers = null;
  recentlyPushedEchoes.clear();
  const channelToRemove = realtimeChannel;
  const ownerClient = realtimeChannelClient;
  realtimeChannel = null;
  realtimeChannelClient = null;
  activeRealtimeTenantId = null;
  statusState.connected = false;
  notifyStatusChange();

  const client = ownerClient || getSupabaseClient();
  if (channelToRemove && client) {
    try {
      await client.removeChannel(channelToRemove);
    } catch {
      /* ignore channel teardown error */
    }
  }
}

/**
 * Hydrate all 17 resources from Supabase for the active tenant and start tenant-scoped Postgres Realtime subscription.
 */
export async function startSupabaseRealtimeEngine(handlers: RealtimeHandlers): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;

  realtimeHandlers = handlers;
  const activeTenantId = normalizeTenantId(handlers.tenantId || resolveActiveTenantIdFromStorage());

  if (activeTenantId === SUPERADMIN_TENANT_ID) {
    await stopSupabaseRealtimeEngine();
    return;
  }

  if (realtimeChannel && activeRealtimeTenantId !== activeTenantId) {
    await stopSupabaseRealtimeEngine();
    realtimeHandlers = handlers;
  }

  // Rebind channel if active client instance rotated (e.g. JWT auth token upgrade)
  if (
    realtimeChannel &&
    activeRealtimeTenantId === activeTenantId &&
    realtimeChannelClient !== client
  ) {
    await stopSupabaseRealtimeEngine();
    realtimeHandlers = handlers;
  }

  if (realtimeChannel && activeRealtimeTenantId === activeTenantId) {
    if (!realtimeChannelSubscribed && !reconnectTimer) {
      subscribeLmsRealtimeChannel(client, activeTenantId, realtimeEpoch, true);
    }
    await triggerSyncAllResources(activeTenantId);
    return;
  }

  const myEpoch = ++realtimeEpoch;
  activeRealtimeTenantId = activeTenantId;

  bindLifecycleListeners();
  ensureOutboxFlushLoop();
  ensureRealtimeCatchupLoop();

  // Subscribe immediately so no mutations committed during initial chunk pull are missed.
  reconnectAttempt = 0;
  subscribeLmsRealtimeChannel(client, activeTenantId, myEpoch, false);

  await flushSupabaseOutbox(activeTenantId);
  if (myEpoch !== realtimeEpoch || !realtimeHandlers || activeRealtimeTenantId !== activeTenantId) {
    return;
  }

  await syncResourcesInChunks(
    (res) => handlers.getCollection(res),
    (res, items) => handlers.setCollection(res, items),
    activeTenantId
  );
  lastHealthySyncAt = Date.now();
}

// ─────────────────────────────────────────────────────────────────────────────
// APP RELEASES (WINDOWS / ANDROID / PWA OTA MANIFEST) CRUD
// ─────────────────────────────────────────────────────────────────────────────

function appReleaseFromRow(row: SyncRecord): AppRelease {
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
    updaterManifestUrl: String(row.updater_manifest_url ?? row.updaterManifestUrl ?? ''),
    updaterSignature: String(row.updater_signature ?? row.updaterSignature ?? ''),
    sha256: String(row.sha256 ?? ''),
    fileSizeBytes: Number(row.file_size_bytes ?? row.fileSizeBytes ?? 0),
    releaseNotes: String(row.release_notes ?? row.releaseNotes ?? ''),
    publishedBy: String(row.published_by ?? row.publishedBy ?? 'SUP001'),
    publishedAt: String(row.published_at ?? row.publishedAt ?? new Date().toISOString()),
    createdAt: typeof (row.created_at ?? row.createdAt) === 'string' ? String(row.created_at ?? row.createdAt) : undefined,
    updatedAt: typeof (row.updated_at ?? row.updatedAt) === 'string' ? String(row.updated_at ?? row.updatedAt) : undefined,
  };
}

function appReleaseToRow(release: Partial<AppRelease> & { id: string }): SyncRecord {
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

function assertSuperAdminSessionOrHeadless(action: string): void {
  if (typeof localStorage === 'undefined') return;
  let rawUser: string | null = null;
  try {
    rawUser = localStorage.getItem('bls_user');
  } catch {
    return;
  }
  if (!rawUser) return;

  let parsed: { role?: string; isArchived?: boolean; status?: string } | null = null;
  try {
    parsed = JSON.parse(rawUser) as { role?: string; isArchived?: boolean; status?: string };
  } catch {
    throw new Error(`Permission denied (${action}): invalid active user session.`);
  }
  if (!parsed || !parsed.role) return;
  if (parsed.role !== 'superadmin' || parsed.isArchived || parsed.status === 'inactive') {
    throw new Error(
      `Permission denied (${action}): Platform SuperAdmin session is required (active role: "${parsed.role}").`
    );
  }
}

export async function upsertAppRelease(
  release: Omit<AppRelease, 'id'> & { id?: string }
): Promise<AppRelease> {
  assertSuperAdminSessionOrHeadless('upsert app release');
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

  const client = getSupabaseClient();
  if (client) {
    const { data, error } = await client
      .from('app_releases')
      .upsert(appReleaseToRow(full), { onConflict: 'id' })
      .select()
      .single();
    if (error) {
      throw new Error(error.message || 'Failed to publish app release to cloud database.');
    }
    if (!data) {
      throw new Error('Cloud database returned no app release record after upsert.');
    }
    const mapped = appReleaseFromRow(data);
    const cached = readReleasesCache();
    writeReleasesCache([mapped, ...cached.filter((r) => r.id !== mapped.id)]);
    return mapped;
  }

  const cached = readReleasesCache();
  const nextCache = [full, ...cached.filter((r) => r.id !== id)];
  writeReleasesCache(nextCache);
  return full;
}

export async function deleteAppRelease(id: string): Promise<boolean> {
  assertSuperAdminSessionOrHeadless('delete app release');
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
