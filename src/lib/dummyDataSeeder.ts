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
import {
  ALL_SYNCED_RESOURCES,
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  pushMutationToSupabase,
} from './supabase/supabaseSync';
import { assertTenantIsolation, getActiveTenantId } from './saas/tenantManager';

export const purgeAndBootstrapRootAdminOnly = async () => {
  const activeTenantId = getActiveTenantId();
  if (activeTenantId === SUPERADMIN_TENANT_ID) {
    console.warn('[Clean Slate] Refusing purge on platform-superadmin scope.');
    return;
  }

  console.log(`[Clean Slate] Purging campus data for tenant "${activeTenantId}" across Local + Supabase + SQLite...`);

  try {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('admin_purge_all_mock_data');
      console.log('[Clean Slate] Native SQLite database purged cleanly.');
    }

    const existingUsers = reactiveStore.getCollection<any>('users', activeTenantId);
    const preservedCampusAdmin = existingUsers.find(
      (u) =>
        assertTenantIsolation(u?.tenantId, activeTenantId) &&
        u?.role === 'admin' &&
        u?.id !== 'admin-1'
    );

    // 1. Delete existing non-Root-Admin, non-SuperAdmin rows strictly for activeTenantId
    const deleteTasks: Promise<boolean>[] = [];
    for (const res of ALL_SYNCED_RESOURCES) {
      const current = reactiveStore.getCollection<any>(res, activeTenantId);
      const retainedOtherTenantItems: any[] = [];

      for (const item of current) {
        if (!item?.id) continue;

        // Never delete Platform SuperAdmin or records belonging to another tenant
        if (
          res === 'users' &&
          (item.id === 'user-superadmin' ||
            item.schoolId === 'SUP001' ||
            item.role === 'superadmin')
        ) {
          retainedOtherTenantItems.push(item);
          continue;
        }

        if (!assertTenantIsolation(item.tenantId, activeTenantId)) {
          retainedOtherTenantItems.push(item);
          continue;
        }

        // Preserve the campus root admin in users
        if (
          res === 'users' &&
          (item.id === 'user-root-admin' ||
            item.schoolId === 'ADM001' ||
            item.role === 'admin')
        ) {
          continue;
        }

        deleteTasks.push(
          pushMutationToSupabase(res, 'DELETE', {
            id: item.id,
            tenantId: activeTenantId,
          })
        );
      }

      reactiveStore.setCollection(res, retainedOtherTenantItems, activeTenantId);

      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`bls_device_${activeTenantId}_${res}`);
        localStorage.removeItem(`bls_sb_seen_ids_v1_${activeTenantId}_${res}`);
        if (activeTenantId === DEFAULT_TENANT_ID) {
          localStorage.removeItem(`bls_device_${res}`);
          localStorage.removeItem(`bls_sb_seen_ids_v1_${res}`);
        }
      }
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(`bls_supabase_outbox_v1_${activeTenantId}`);
      if (activeTenantId === DEFAULT_TENANT_ID) {
        localStorage.removeItem('bls_supabase_outbox_v1');
      }
    }

    if (deleteTasks.length > 0) {
      await Promise.allSettled(deleteTasks);
    }

    // 2. Ensure campus Root Admin exists locally and in Supabase Cloud for activeTenantId
    const rootAdmin =
      activeTenantId === DEFAULT_TENANT_ID
        ? {
            id: 'user-root-admin',
            name: 'Institutional Root Admin',
            role: 'admin' as const,
            schoolId: 'ADM001',
            password: 'welcome123',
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
          }
        : preservedCampusAdmin
          ? { ...preservedCampusAdmin, tenantId: activeTenantId }
          : null;

    if (rootAdmin) {
      await reactiveStore.mutate('users', 'INSERT', rootAdmin);
      await pushMutationToSupabase('users', 'INSERT', rootAdmin);
      console.log(`[Clean Slate] Root Admin (${rootAdmin.schoolId}) bootstrapped for tenant "${activeTenantId}".`);
    }
  } catch (err) {
    console.warn('[Clean Slate] Reset warning:', err);
  }
};

export const seedSystemDummyData = purgeAndBootstrapRootAdminOnly;
