# BLS ERP — Real-Time Architecture

**Date:** 2026-12-31  
**Core Package:** `src/lib/realtime/`

## 1. Design Principles

1. **One Authoritative Connection State:** `connectionMonitor` is the single source of truth for `LIVE`, `SYNCING`, `RECONNECTING`, `OFFLINE`, `pendingOutboxCount`, `lastSyncedAt`, and `lastError`. **The UI never shows `LIVE` when `!navigator.onLine`, backend is unconfigured, or the WebSocket is not `SUBSCRIBED`.**
2. **Shared Reference-Counted Channels:** `channelRegistry` guarantees multiple components listening to the same key (`erp:<tenantId>`, `saas:global`) share **one** Supabase Realtime channel. Channels tear down only when `refCount === 0`.
3. **Owner-Client Cleanup (Zero Socket Leaks):** Every managed channel tracks the exact `SupabaseClient` instance (`ownerClient`) that opened it. On JWT rotation or logout, teardown always runs against `ownerClient.removeChannel(channel)`.
4. **Tenant Isolation Everywhere:** `useResourceDelta` validates `tenantId` against the active tab tenant (allowing `platform-superadmin`). Cross-tenant `BroadcastChannel` payloads are discarded before reaching UI state.
5. **No Full-Page Reloads / No Skeleton Flashes:** Data updates flow via row-level `applyDeltaToList`, targeted `queryClient.invalidateQueries`, and ERP `silentRefresh()`.

## 2. State Machine (`connectionMonitor`)

```mermaid
stateDiagram-v2
  [*] --> OFFLINE: "!navigator.onLine OR !configured"
  OFFLINE --> RECONNECTING: "online && configured && !wsConnected"
  RECONNECTING --> LIVE: "WebSocket SUBSCRIBED"
  LIVE --> RECONNECTING: "CHANNEL_ERROR / TIMED_OUT / CLOSED"
  LIVE --> SYNCING: "beginSyncOp() (activeSyncOps > 0)"
  RECONNECTING --> SYNCING: "beginSyncOp() (activeSyncOps > 0)"
  SYNCING --> LIVE: "activeSyncOps == 0 && wsConnected"
  SYNCING --> RECONNECTING: "activeSyncOps == 0 && !wsConnected"
  LIVE --> OFFLINE: "window offline event"
  SYNCING --> OFFLINE: "window offline event"
  RECONNECTING --> OFFLINE: "window offline event"
```

## 3. Channel Inventory

| Channel Key | Owner | Tables | Consumers | Debounce |
| --- | --- | --- | --- | --- |
| `bls-lms-sync-<tenantId>` | `supabaseSync.ts` | 17 synced LMS tables (+ 4 prepared in migration) | `ReactiveStore` → all role dashboards & tables | Event-driven + echo suppression |
| `erp:<tenantId>` | `channelRegistry` via `erpService.ts` | 21 accounting / ERP tables | `useAccountingErp`, `AccountantErpHub`, `AccountantDashboard` | `200 ms` per subscriber |
| `saas:global` | `channelRegistry` | `saas_tenants`, `saas_plans`, `saas_invoices`, `app_releases` | `SuperAdminDashboard`, `SuperAdminTenants`, `SuperAdminPlans`, `SuperAdminReleases` | `250 ms` per subscriber |

## 4. Reconnection & Token Rotation

- **Backoff:** Jittered exponential backoff (`2s`, `5s`, `15s`, `30s` + random `0–500ms` jitter) prevents thundering-herd reconnect storms after school Wi-Fi blips.
- **Visibility & Online Recovery:** Returning to a visible tab or receiving `window.online` checks unsubscribed entries and triggers reconnect + fanout.
- **JWT Rotation:** `setSupabaseAccessToken()` cleans up the previous cached client's channels and disconnects its socket before nulling the client; `AuthContext` immediately calls `channelRegistry.rebindAll()`.
- **Logout:** `AuthContext.logout()` calls `channelRegistry.disposeAll()`.
