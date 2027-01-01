/**
 * Canonical Real-Time Connection & Engine Types (BLS ERP)
 */

export type RealtimeConnectionState =
  | 'LIVE'
  | 'SYNCING'
  | 'RECONNECTING'
  | 'OFFLINE';

export interface RealtimeStatusSnapshot {
  /** Authoritative user-facing connection state — never reports LIVE when WS is down */
  state: RealtimeConnectionState;
  /** Whether Supabase backend env config is present */
  configured: boolean;
  /** Browser network connectivity (`navigator.onLine`) */
  online: boolean;
  /** Whether the active tenant's LMS Realtime WebSocket channel is truly SUBSCRIBED */
  wsConnected: boolean;
  /** True while an active reconnect backoff timer or retry is running */
  reconnecting: boolean;
  /** Number of active in-flight cloud sync operations */
  activeSyncOps: number;
  /** Number of pending mutations in the active tenant's offline outbox */
  pendingOutboxCount: number;
  /** Active shared WebSocket channels tracked by the central registry */
  activeChannels: number;
  /** ISO timestamp of the last CONFIRMED cloud sync operation (null before first success) */
  lastSyncedAt: string | null;
  /** Most recent sync or channel error message (null when healthy) */
  lastError: string | null;
  /** Active tenant ID associated with the LMS channel */
  tenantId: string | null;
}

export type RealtimeStatusListener = (snapshot: RealtimeStatusSnapshot) => void;

export interface ChannelSubscriptionRequest {
  /** Unique logical channel group key (e.g. `erp:<tenantId>` or `saas:global`) */
  key: string;
  /** Tables to listen to via Supabase `postgres_changes` */
  tables: readonly string[];
  /** Optional PostgREST row filter (e.g. `tenant_id=eq.bls-esakhel-main`) */
  filter?: string;
  /** Optional debounce window in ms (default 200ms) */
  debounceMs?: number;
  /** Callback invoked with changed table name & event type */
  onChange: (meta: { table: string; eventType: string }) => void;
}
