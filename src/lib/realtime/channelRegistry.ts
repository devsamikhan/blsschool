/**
 * Reference-Counted Central Supabase Realtime Channel Registry.
 *
 * Guarantees:
 * - Multiple React components listening to the same logical channel key (e.g. `erp:<tenantId>`
 *   or `saas:global`) SHARE ONE single WebSocket channel — zero duplicate subscriptions.
 * - Remembers the exact `SupabaseClient` instance that opened each channel so cleanup
 *   ALWAYS calls `ownerClient.removeChannel(channel)` (prevents leaked sockets on JWT rotation!).
 * - Rebinds automatically if the active client instance changes (e.g. login / token refresh).
 * - Jittered exponential backoff (`2s -> 5s -> 15s -> 30s`) with clean teardown on refCount === 0.
 * - Deduplicates rapid burst events via per-subscriber debounce.
 */

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '@/lib/supabase/client';
import { connectionMonitor } from './connectionMonitor';
import type { ChannelSubscriptionRequest } from './types';

interface SubscriberEntry {
  debounceMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  onChange: (meta: { table: string; eventType: string }) => void;
}

interface ManagedChannelEntry {
  key: string;
  tables: readonly string[];
  filter?: string;
  ownerClient: SupabaseClient | null;
  channel: RealtimeChannel | null;
  subscribers: Set<SubscriberEntry>;
  subscribed: boolean;
  connecting: boolean;
  disposed: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  seq: number;
}

const RECONNECT_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000];

function computeJitteredBackoff(attempt: number): number {
  const base = RECONNECT_BACKOFF_MS[Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1)];
  const jitter = Math.floor(Math.random() * 500);
  return base + jitter;
}

class RealtimeChannelRegistry {
  private entries = new Map<string, ManagedChannelEntry>();
  private globalListenersBound = false;

  private updateMonitorCount(): void {
    let active = 0;
    for (const entry of this.entries.values()) {
      if (entry.channel) active++;
    }
    connectionMonitor.update({ activeChannels: active });
  }

  private ensureGlobalListeners(): void {
    if (this.globalListenersBound || typeof window === 'undefined') return;
    this.globalListenersBound = true;
    window.addEventListener('online', this.handleConnectivityEvent);
    document.addEventListener('visibilitychange', this.handleVisibilityEvent);
  }

  private handleConnectivityEvent = (): void => {
    for (const entry of this.entries.values()) {
      if (entry.disposed) continue;
      entry.reconnectAttempt = 0;
      this.ensureConnected(entry, true);
      this.fanout(entry, { table: '*', eventType: 'RECONNECT' });
    }
  };

  private handleVisibilityEvent = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      for (const entry of this.entries.values()) {
        if (entry.disposed) continue;
        if (!entry.subscribed) {
          this.ensureConnected(entry, true);
        }
      }
    }
  };

  private fanout(entry: ManagedChannelEntry, meta: { table: string; eventType: string }): void {
    for (const sub of entry.subscribers) {
      if (sub.timer) clearTimeout(sub.timer);
      sub.timer = setTimeout(() => {
        sub.timer = null;
        try {
          sub.onChange(meta);
        } catch {
          // Isolate listener errors
        }
      }, sub.debounceMs);
    }
  }

  private detachChannel(entry: ManagedChannelEntry): void {
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }
    entry.subscribed = false;
    entry.connecting = false;
    const prevChannel = entry.channel;
    const prevClient = entry.ownerClient;
    entry.channel = null;
    entry.ownerClient = null;
    if (prevChannel && prevClient) {
      try {
        void prevClient.removeChannel(prevChannel).catch(() => {});
      } catch {
        // Ignore teardown failures on closed sockets
      }
    }
    this.updateMonitorCount();
  }

  private scheduleReconnect(entry: ManagedChannelEntry): void {
    if (entry.disposed || entry.subscribers.size === 0 || entry.reconnectTimer) return;
    const delay = computeJitteredBackoff(entry.reconnectAttempt++);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      if (entry.disposed || entry.subscribers.size === 0) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.scheduleReconnect(entry);
        return;
      }
      this.ensureConnected(entry, true);
    }, delay);
  }

  private ensureConnected(entry: ManagedChannelEntry, force = false): void {
    if (entry.disposed || entry.subscribers.size === 0) return;
    const client = getSupabaseClient();
    if (!client) {
      this.detachChannel(entry);
      return;
    }

    // Already subscribed OR actively connecting on this exact client instance
    if (!force && entry.channel && entry.ownerClient === client && (entry.subscribed || entry.connecting)) {
      return;
    }

    this.detachChannel(entry);
    const channelName = `bls-reg-${entry.key.replace(/[^a-zA-Z0-9_-]/g, '_')}-${++entry.seq}`;
    const channel = client.channel(channelName);

    for (const table of entry.tables) {
      const config: {
        event: '*';
        schema: 'public';
        table: string;
        filter?: string;
      } = {
        event: '*',
        schema: 'public',
        table,
        ...(entry.filter ? { filter: entry.filter } : {}),
      };
      channel.on('postgres_changes', config, (payload) => {
        this.fanout(entry, {
          table,
          eventType: String((payload as { eventType?: string })?.eventType || '*'),
        });
      });
    }

    entry.ownerClient = client;
    entry.channel = channel;
    entry.connecting = true;
    this.updateMonitorCount();

    channel.subscribe((status) => {
      if (entry.disposed || entry.channel !== channel) return;
      if (status === 'SUBSCRIBED') {
        entry.subscribed = true;
        entry.connecting = false;
        entry.reconnectAttempt = 0;
        if (entry.reconnectTimer) {
          clearTimeout(entry.reconnectTimer);
          entry.reconnectTimer = null;
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        entry.subscribed = false;
        entry.connecting = false;
        this.scheduleReconnect(entry);
      }
    });
  }

  /**
   * Subscribe to a shared, reference-counted channel group.
   * Returns an idempotent unsubscribe function.
   */
  subscribe(req: ChannelSubscriptionRequest): () => void {
    this.ensureGlobalListeners();
    let entry = this.entries.get(req.key);
    if (!entry) {
      entry = {
        key: req.key,
        tables: req.tables,
        filter: req.filter,
        ownerClient: null,
        channel: null,
        subscribers: new Set(),
        subscribed: false,
        connecting: false,
        disposed: false,
        reconnectAttempt: 0,
        reconnectTimer: null,
        seq: 0,
      };
      this.entries.set(req.key, entry);
    }

    const sub: SubscriberEntry = {
      debounceMs: req.debounceMs ?? 200,
      timer: null,
      onChange: req.onChange,
    };
    entry.subscribers.add(sub);
    this.ensureConnected(entry);

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      if (sub.timer) {
        clearTimeout(sub.timer);
        sub.timer = null;
      }
      const current = this.entries.get(req.key);
      if (!current) return;
      current.subscribers.delete(sub);
      if (current.subscribers.size === 0) {
        current.disposed = true;
        this.detachChannel(current);
        this.entries.delete(req.key);
      }
    };
  }

  /**
   * Rebinds all active shared channels onto the latest `SupabaseClient` instance
   * (called automatically after `setSupabaseAccessToken()` rotates JWT).
   */
  rebindAll(): void {
    for (const entry of this.entries.values()) {
      if (entry.disposed || entry.subscribers.size === 0) continue;
      entry.reconnectAttempt = 0;
      this.ensureConnected(entry, true);
    }
  }

  /** Returns active unique channel count for monitoring / diagnostics / tests */
  getActiveChannelCount(): number {
    return this.entries.size;
  }

  /** Returns subscriber count for a logical channel key (used by unit tests) */
  getSubscriberCount(key: string): number {
    return this.entries.get(key)?.subscribers.size ?? 0;
  }

  /** Tears down all active shared channels cleanly (e.g. on logout) */
  disposeAll(): void {
    for (const entry of this.entries.values()) {
      entry.disposed = true;
      for (const sub of entry.subscribers) {
        if (sub.timer) clearTimeout(sub.timer);
      }
      entry.subscribers.clear();
      this.detachChannel(entry);
    }
    this.entries.clear();
    this.updateMonitorCount();
  }
}

export const channelRegistry = new RealtimeChannelRegistry();
