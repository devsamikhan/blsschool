import { dispatchBatchedResourceEvent, EVENTS } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { getSupabaseClient } from '@/lib/supabase/client';
import { normalizeTenantId } from '@/lib/saas/tenantManager';

export interface ResetDataKeepUsersOptions {
  tenantId: string;
  actorId: string;
  actorRole?: string;
  includeAccounting: boolean;
  includeOperations: boolean;
  includeFeeRecords: boolean;
}

export interface ResetDataKeepUsersResult {
  ok: true;
  tenantId: string;
  totalDeleted: number;
  counts: Record<string, number>;
  cloudExecuted: boolean;
}

const ACCOUNTING_LOCAL_COLLECTIONS = ['expenses', 'dailyClosings'] as const;
const OPERATIONS_LOCAL_COLLECTIONS = [
  'attendance',
  'homework',
  'submissions',
  'examResults',
  'announcements',
  'newsItems',
  'parentNotifications',
  'admissions',
  'inventory',
] as const;

const ACCOUNTING_OUTBOX_RESOURCES = new Set([
  'expenses',
  'dailyclosings',
  'daily_closings',
  'expense_entries',
  'income_entries',
  'journal_entries',
  'journal_lines',
  'payments',
  'refunds',
  'vendor_bills',
  'vendor_payments',
  'vendors',
  'bank_transactions',
  'bank_reconciliations',
  'payroll_runs',
  'payroll_items',
  'assets',
  'depreciation_entries',
  'budgets',
  'budget_lines',
]);

const OPERATIONS_OUTBOX_RESOURCES = new Set([
  'attendance',
  'attendance_records',
  'homework',
  'submissions',
  'examresults',
  'exam_results',
  'announcements',
  'newsitems',
  'news_items',
  'parentnotifications',
  'parent_notifications',
  'admissions',
  'inventory',
  'inventory_items',
]);

function isAllowedAdminRole(role?: string): boolean {
  const normalized = String(role || '').trim().toLowerCase();
  return normalized === 'admin' || normalized === 'superadmin';
}

function clearLocalCachesForReset(options: ResetDataKeepUsersOptions, safeTenantId: string): number {
  let localCleared = 0;

  if (options.includeAccounting) {
    for (const col of ACCOUNTING_LOCAL_COLLECTIONS) {
      const existing = reactiveStore.getCollection(col, safeTenantId);
      localCleared += existing.length;
      reactiveStore.setCollection(col, [], safeTenantId);
    }
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(`bls_erp_cache_${safeTenantId}`);
    }
  }

  if (options.includeOperations) {
    for (const col of OPERATIONS_LOCAL_COLLECTIONS) {
      const existing = reactiveStore.getCollection(col, safeTenantId);
      localCleared += existing.length;
      reactiveStore.setCollection(col, [], safeTenantId);
    }
  }

  if (options.includeFeeRecords) {
    const existingFees = reactiveStore.getCollection('feeRecords', safeTenantId);
    localCleared += existingFees.length;
    reactiveStore.setCollection('feeRecords', [], safeTenantId);
  }

  // Strip matching queued Supabase outbox mutations so wiped dummy data NEVER resurrects
  if (typeof window !== 'undefined' && window.localStorage) {
    for (const outboxKey of [`bls_supabase_outbox_v1_${safeTenantId}`, 'bls_supabase_outbox_v1']) {
      try {
        const raw = window.localStorage.getItem(outboxKey);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) continue;
        const kept = parsed.filter((entry) => {
          if (!entry || typeof entry !== 'object') return false;
          const res = String((entry as { resource?: string }).resource || '').toLowerCase();
          if (options.includeAccounting && ACCOUNTING_OUTBOX_RESOURCES.has(res)) return false;
          if (options.includeOperations && OPERATIONS_OUTBOX_RESOURCES.has(res)) return false;
          if (options.includeFeeRecords && (res === 'feerecords' || res === 'fee_records')) return false;
          return true;
        });
        window.localStorage.setItem(outboxKey, JSON.stringify(kept));
      } catch {
        // Ignore malformed local outbox entries safely
      }
    }
  }

  return localCleared;
}

/**
 * Safely wipes selected operational/accounting data for the active campus tenant
 * while strictly preserving ALL `users`, login credentials, `classes`, campus settings,
 * chart of accounts, fiscal years, accounting periods, and append-only audit logs.
 */
export async function resetTenantDataKeepUsers(
  options: ResetDataKeepUsersOptions
): Promise<ResetDataKeepUsersResult> {
  if (!isAllowedAdminRole(options.actorRole)) {
    throw new Error('Permission denied: Only Admin or SuperAdmin can reset campus data.');
  }

  const safeTenantId = normalizeTenantId(options.tenantId);
  if (!safeTenantId || safeTenantId === 'platform-superadmin') {
    throw new Error('Please switch to a valid campus tenant before resetting data.');
  }

  if (!options.includeAccounting && !options.includeOperations && !options.includeFeeRecords) {
    throw new Error('Select at least one data group to clear.');
  }

  let totalDeleted = 0;
  let counts: Record<string, number> = {};
  let cloudExecuted = false;

  const supabase = getSupabaseClient();
  if (supabase) {
    const { data, error } = await supabase.rpc('reset_tenant_data_keep_users', {
      p_tenant_id: safeTenantId,
      p_include_accounting: options.includeAccounting,
      p_include_operations: options.includeOperations,
      p_include_fee_records: options.includeFeeRecords,
      p_actor_id: options.actorId || 'admin',
    });

    if (error) {
      throw new Error(error.message || 'Failed to reset cloud data.');
    }

    cloudExecuted = true;
    const payload = (data && typeof data === 'object' ? data : {}) as {
      total_deleted?: number;
      counts?: Record<string, number>;
    };
    totalDeleted = Number(payload.total_deleted || 0);
    counts = payload.counts && typeof payload.counts === 'object' ? payload.counts : {};
  }

  const localCleared = clearLocalCachesForReset(options, safeTenantId);
  if (!cloudExecuted) {
    totalDeleted = localCleared;
  }

  // Trigger live UI updates across all mounted modules
  const eventsToEmit: string[] = [];
  if (options.includeAccounting) {
    eventsToEmit.push(EVENTS.EXPENSE_CHANGE, EVENTS.DAILY_CLOSING_CHANGE);
  }
  if (options.includeOperations) {
    eventsToEmit.push(
      EVENTS.ATTENDANCE_CHANGE,
      EVENTS.HOMEWORK_CHANGE,
      EVENTS.SUBMISSION_CHANGE,
      EVENTS.EXAM_RESULT_CHANGE,
      EVENTS.ANNOUNCEMENT_CHANGE,
      EVENTS.NEWS_CHANGE,
      EVENTS.PARENT_NOTIFICATION_CHANGE,
      EVENTS.ADMISSION_CHANGE,
      EVENTS.INVENTORY_CHANGE
    );
  }
  if (options.includeFeeRecords) {
    eventsToEmit.push(EVENTS.FEE_CHANGE);
  }
  if (eventsToEmit.length > 0) {
    dispatchBatchedResourceEvent(eventsToEmit);
  }

  return {
    ok: true,
    tenantId: safeTenantId,
    totalDeleted,
    counts,
    cloudExecuted,
  };
}
