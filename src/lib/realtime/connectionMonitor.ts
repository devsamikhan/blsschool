/**
 * Central Authoritative Real-Time Connection Monitor.
 *
 * Single source of truth for UI connection badges (`Header`, `SyncStatus`, `AdminSettings`).
 * Strictly distinguishes:
 *   - `OFFLINE`: `!navigator.onLine` or backend unconfigured
 *   - `SYNCING`: one or more cloud sync reads/writes actively in flight (while online)
 *   - `LIVE`: online AND LMS Realtime WebSocket is genuinely `SUBSCRIBED`
 *   - `RECONNECTING`: online, backend configured, WS NOT yet subscribed (never fakes LIVE!)
 */

import type {
  RealtimeConnectionState,
  RealtimeStatusListener,
  RealtimeStatusSnapshot,
} from './types';

function readBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

function deriveState(raw: {
  configured: boolean;
  online: boolean;
  wsConnected: boolean;
  activeSyncOps: number;
}): RealtimeConnectionState {
  if (!raw.online || !raw.configured) return 'OFFLINE';
  if (raw.activeSyncOps > 0) return 'SYNCING';
  if (raw.wsConnected) return 'LIVE';
  return 'RECONNECTING';
}

interface InternalStatus {
  configured: boolean;
  online: boolean;
  wsConnected: boolean;
  reconnecting: boolean;
  activeSyncOps: number;
  pendingOutboxCount: number;
  activeChannels: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  tenantId: string | null;
}

class RealtimeConnectionMonitor {
  private status: InternalStatus = {
    configured: false,
    online: readBrowserOnline(),
    wsConnected: false,
    reconnecting: false,
    activeSyncOps: 0,
    pendingOutboxCount: 0,
    activeChannels: 0,
    lastSyncedAt: null,
    lastError: null,
    tenantId: null,
  };

  private listeners = new Set<RealtimeStatusListener>();
  private browserListenersBound = false;

  private ensureBrowserListeners(): void {
    if (this.browserListenersBound || typeof window === 'undefined') return;
    this.browserListenersBound = true;
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
  }

  private handleOnline = (): void => {
    this.update({ online: true });
  };

  private handleOffline = (): void => {
    this.update({ online: false, wsConnected: false, reconnecting: false });
  };

  getSnapshot(): RealtimeStatusSnapshot {
    const online = readBrowserOnline();
    if (online !== this.status.online) {
      this.status = { ...this.status, online };
      if (!online) {
        this.status.wsConnected = false;
        this.status.reconnecting = false;
      }
    }
    return {
      ...this.status,
      state: deriveState(this.status),
    };
  }

  update(patch: Partial<InternalStatus>): void {
    const next: InternalStatus = { ...this.status, ...patch };
    if (patch.activeSyncOps !== undefined && next.activeSyncOps < 0) {
      next.activeSyncOps = 0;
    }
    const prevSnapshot = deriveState(this.status);
    const nextSnapshot = deriveState(next);
    const changed =
      prevSnapshot !== nextSnapshot ||
      next.configured !== this.status.configured ||
      next.online !== this.status.online ||
      next.wsConnected !== this.status.wsConnected ||
      next.reconnecting !== this.status.reconnecting ||
      next.activeSyncOps !== this.status.activeSyncOps ||
      next.pendingOutboxCount !== this.status.pendingOutboxCount ||
      next.activeChannels !== this.status.activeChannels ||
      next.lastSyncedAt !== this.status.lastSyncedAt ||
      next.lastError !== this.status.lastError ||
      next.tenantId !== this.status.tenantId;

    this.status = next;
    if (changed) {
      this.emit();
    }
  }

  beginSyncOp(): () => void {
    this.update({ activeSyncOps: this.status.activeSyncOps + 1 });
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.update({ activeSyncOps: Math.max(0, this.status.activeSyncOps - 1) });
    };
  }

  recordSyncSuccess(isoTime: string = new Date().toISOString()): void {
    this.update({ lastSyncedAt: isoTime, lastError: null });
  }

  recordSyncError(message: string): void {
    this.update({ lastError: message });
  }

  subscribe(listener: RealtimeStatusListener): () => void {
    this.ensureBrowserListeners();
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Keep other listeners healthy
      }
    }
  }

  /** Test helper — resets monitor state without tearing down browser window bindings */
  resetForTest(): void {
    this.status = {
      configured: false,
      online: readBrowserOnline(),
      wsConnected: false,
      reconnecting: false,
      activeSyncOps: 0,
      pendingOutboxCount: 0,
      activeChannels: 0,
      lastSyncedAt: null,
      lastError: null,
      tenantId: null,
    };
    this.listeners.clear();
  }
}

export const connectionMonitor = new RealtimeConnectionMonitor();

/**
 * React-friendly helper to get a human-readable relative time label.
 */
export function formatLastSyncedLabel(lastSyncedAt: string | null): string {
  if (!lastSyncedAt) return 'Not synced yet';
  const ms = Date.parse(lastSyncedAt);
  if (!Number.isFinite(ms)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ms).toLocaleDateString();
}
