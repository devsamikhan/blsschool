/**
 * dummyDataSeeder.ts (cleanSlateReset)
 * ============================================================
 * TENANT-SCOPED CLEAN SLATE SYSTEM RESET
 * Clears mock/test data strictly for the active campus (`activeTenantId`).
 * Preserves Platform SuperAdmin (SUP001), other tenants' data,
 * and the active campus's single Root Admin account.
 * ============================================================
 */

import { reactiveStore } from './reactiveStore';
import { getSupabaseClient } from './supabase/client';
import {
  ALL_SYNCED_RESOURCES,
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  pushMutationToSupabase,
} from './supabase/supabaseSync';
import { assertTenantIsolation, getActiveTenantId } from './saas/tenantManager';
import { hashCredentialSecret } from './security/credentialCrypto';
import { getActiveAuthenticatedUser } from './security/rbacEngine';
import type { UserRole } from '../types';

export interface CleanSlateResetOptions {
  confirmTenantId?: string;
  actorRole?: UserRole;
  initialAdminPassword?: string;
}

const isDevOrTestRuntime = (): boolean => {
  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as { env?: { DEV?: boolean; MODE?: string } }).env
      : undefined;
  if (metaEnv?.DEV || metaEnv?.MODE === 'test') return true;
  return typeof process !== 'undefined' && Boolean(process.env?.VITEST);
};

export const purgeAndBootstrapRootAdminOnly = async (
  opts?: CleanSlateResetOptions
) => {
  const activeTenantId = getActiveTenantId();
  if (!activeTenantId || activeTenantId === SUPERADMIN_TENANT_ID) {
    console.warn('[Clean Slate] Refusing purge on invalid or platform-superadmin scope.');
    return;
  }

  if (!opts?.confirmTenantId || opts.confirmTenantId !== activeTenantId) {
    throw new Error(
      `[Clean Slate] Confirmation required: pass confirmTenantId="${activeTenantId}" to perform a campus reset.`
    );
  }

  const activeUser = getActiveAuthenticatedUser();
  const effectiveRole = activeUser?.role ?? opts?.actorRole;
  if (effectiveRole !== 'admin' && effectiveRole !== 'superadmin') {
    throw new Error(
      `[Clean Slate] Unauthorized role "${effectiveRole ?? 'none'}": only Root Admin or SuperAdmin can perform a campus reset.`
    );
  }
  if (opts?.actorRole && opts.actorRole !== 'admin' && opts.actorRole !== 'superadmin') {
    throw new Error(
      `[Clean Slate] Unauthorized role "${opts.actorRole}": only Root Admin or SuperAdmin can perform a campus reset.`
    );
  }

  console.log(`[Clean Slate] Purging campus data for tenant "${activeTenantId}" across Local + Supabase + SQLite...`);

  try {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('admin_purge_all_mock_data', { tenantId: activeTenantId });
      console.log('[Clean Slate] Native SQLite database purged cleanly.');
    }

    const existingUsers = reactiveStore.getCollection<any>('users', activeTenantId);
    const preservedCampusAdmin = existingUsers.find(
      (u) =>
        assertTenantIsolation(u?.tenantId, activeTenantId) &&
        (u?.id === 'user-root-admin' || u?.schoolId === 'ADM001' || u?.role === 'admin') &&
        u?.id !== 'admin-1'
    );

    // 1. Delete existing non-Root-Admin, non-SuperAdmin rows strictly for activeTenantId
    const deleteTasks: Array<{ resource: string; id: string; promise: Promise<boolean> }> = [];
    for (const res of ALL_SYNCED_RESOURCES) {
      const current = reactiveStore.getCollection<any>(res, activeTenantId);
      const retainedItems: any[] = [];

      for (const item of current) {
        if (!item?.id) continue;

        // Never delete Platform SuperAdmin or records belonging to another tenant
        if (
          res === 'users' &&
          (item.id === 'user-superadmin' ||
            item.schoolId === 'SUP001' ||
            item.role === 'superadmin')
        ) {
          retainedItems.push(item);
          continue;
        }

        if (!assertTenantIsolation(item.tenantId, activeTenantId)) {
          retainedItems.push(item);
          continue;
        }

        // Preserve the existing campus Root Admin record in-place (never wipe or reset password)
        if (
          res === 'users' &&
          (item.id === 'user-root-admin' ||
            item.schoolId === 'ADM001' ||
            item.role === 'admin') &&
          item.id !== 'admin-1'
        ) {
          retainedItems.push(item);
          continue;
        }

        deleteTasks.push({
          resource: res,
          id: item.id,
          promise: pushMutationToSupabase(res, 'DELETE', {
            id: item.id,
            tenantId: activeTenantId,
          }),
        });
      }

      reactiveStore.setCollection(res, retainedItems, activeTenantId);
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`bls_supabase_outbox_v1_${activeTenantId}`);
      if (activeTenantId === DEFAULT_TENANT_ID) {
        localStorage.removeItem('bls_supabase_outbox_v1');
      }
    }

    if (deleteTasks.length > 0) {
      const hasSupabase = Boolean(getSupabaseClient());
      const settled = await Promise.allSettled(deleteTasks.map((t) => t.promise));
      const failures: string[] = [];
      settled.forEach((result, idx) => {
        const task = deleteTasks[idx];
        if (result.status === 'rejected') {
          failures.push(`${task.resource}:${task.id} (${String(result.reason)})`);
        } else if (hasSupabase && result.value === false) {
          failures.push(`${task.resource}:${task.id}`);
        }
      });
      if (failures.length > 0) {
        const message = `[Clean Slate] Supabase delete failed for ${failures.length} record(s): ${failures.slice(0, 5).join(', ')}`;
        console.error(message);
        throw new Error(message);
      }
    }

    // 2. Preserve existing campus Root Admin, or bootstrap Root Admin only with an explicit password / env var (never hardcoded in prod)
    if (!preservedCampusAdmin && activeTenantId === DEFAULT_TENANT_ID) {
      const envBootstrapPassword =
        typeof import.meta !== 'undefined'
          ? (
              (import.meta as { env?: { VITE_BOOTSTRAP_ADMIN_PASSWORD?: string } }).env
                ?.VITE_BOOTSTRAP_ADMIN_PASSWORD || ''
            ).trim()
          : '';
      const resolvedBootstrapPassword =
        opts?.initialAdminPassword?.trim() ||
        envBootstrapPassword ||
        (isDevOrTestRuntime() ? 'welcome123' : '');
      if (!resolvedBootstrapPassword) {
        throw new Error(
          '[Clean Slate] Cannot bootstrap a new Root Admin without a password. Provide initialAdminPassword or configure VITE_BOOTSTRAP_ADMIN_PASSWORD.'
        );
      }
      const passwordHash = await hashCredentialSecret(resolvedBootstrapPassword);
      const defaultRootAdmin = {
        id: 'user-root-admin',
        name: 'Institutional Root Admin',
        role: 'admin' as const,
        schoolId: 'ADM001',
        password: '',
        passwordHash,
        hasPassword: true,
        mustChangePassword: true,
        passwordUpdatedAt: new Date().toISOString(),
        email: 'admin@blsschool.edu.pk',
        phone: '+92 300 0000000',
        address: 'BLS Esakhel Campus Master Node',
        status: 'active' as const,
        classId: '',
        studentIds: [] as string[],
        subjects: [] as string[],
        profilePic: '',
        tenantId: DEFAULT_TENANT_ID,
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      await reactiveStore.mutate('users', 'INSERT', defaultRootAdmin);
      await pushMutationToSupabase('users', 'INSERT', defaultRootAdmin);
      console.log(`[Clean Slate] Root Admin (${defaultRootAdmin.schoolId}) bootstrapped for tenant "${activeTenantId}".`);
    } else if (preservedCampusAdmin) {
      console.log(
        `[Clean Slate] Preserved existing Root Admin (${preservedCampusAdmin.schoolId || preservedCampusAdmin.id}) for tenant "${activeTenantId}".`
      );
    }
  } catch (err) {
    console.error('[Clean Slate] Reset failed:', err);
    throw err;
  }
};

export const seedSystemDummyData = purgeAndBootstrapRootAdminOnly;
