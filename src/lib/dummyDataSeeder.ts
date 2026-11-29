/**
 * cleanSlateReset.ts
 * ============================================================
 * CLEAN SLATE SYSTEM RESET
 * Clears all local & Supabase mock tables, hardcoded dummy users,
 * fake classes, test attendance logs, and sample grades.
 * Retains only the single default Root Admin (ADM001 / welcome123).
 * ============================================================
 */

import { reactiveStore } from './reactiveStore';
import {
  ALL_SYNCED_RESOURCES,
  pushMutationToSupabase,
} from './supabase/supabaseSync';

export const purgeAndBootstrapRootAdminOnly = async () => {
  console.log('[Clean Slate] Purging all mock/test data across Local + Supabase + SQLite...');

  try {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('admin_purge_all_mock_data');
      console.log('[Clean Slate] Native SQLite database purged cleanly.');
    }

    // 1. Delete existing non-Root-Admin rows remotely in Supabase & clear local reactive collections
    const deleteTasks: Promise<boolean>[] = [];
    for (const res of ALL_SYNCED_RESOURCES) {
      const current = reactiveStore.getCollection<any>(res);
      for (const item of current) {
        if (!item?.id) continue;
        if (res === 'users' && (item.id === 'user-root-admin' || item.schoolId === 'ADM001')) {
          continue;
        }
        deleteTasks.push(pushMutationToSupabase(res, 'DELETE', { id: item.id }));
      }
      reactiveStore.setCollection(res, []);
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`bls_device_${res}`);
        localStorage.removeItem(`bls_sb_seen_ids_v1_${res}`);
      }
    }

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('bls_supabase_outbox_v1');
    }

    if (deleteTasks.length > 0) {
      await Promise.allSettled(deleteTasks);
    }

    // 2. Ensure single Root Admin exists locally and in Supabase Cloud
    const rootAdmin = {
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
      studentId: '',
      subjects: [] as string[],
      profilePic: '',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    await reactiveStore.mutate('users', 'INSERT', rootAdmin);
    await pushMutationToSupabase('users', 'INSERT', rootAdmin);
    console.log('[Clean Slate] Root Admin (ADM001) bootstrapped across Local + Supabase.');
  } catch (err) {
    console.warn('[Clean Slate] Reset warning:', err);
  }
};

export const seedSystemDummyData = purgeAndBootstrapRootAdminOnly;
