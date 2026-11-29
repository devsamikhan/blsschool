/**
 * tauriBridge.ts
 * ============================================================
 * TAURI DESKTOP WINDOWS IPC BRIDGE
 * Interfaces React frontend with Rust Native Backend and embedded SQLite DB.
 * ============================================================
 */

import { invoke } from '@tauri-apps/api/core';

export interface SystemInfo {
  app_name: string;
  version: string;
  os: string;
  native_db_status: string;
}

export const isTauriDesktop = (): boolean => {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
};

export const getNativeSystemInfo = async (): Promise<SystemInfo | null> => {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke<SystemInfo>('get_system_info');
  } catch (e) {
    console.warn('[TauriBridge] Native command failed:', e);
    return null;
  }
};

export const queryNativeSqlite = async (table: string): Promise<string | null> => {
  if (!isTauriDesktop()) return null;
  try {
    return await invoke<string>('query_native_sqlite', { table });
  } catch (e) {
    console.warn('[TauriBridge] SQLite query error:', e);
    return null;
  }
};
