# BLS ERP — Offline Sync Architecture

**Date:** 2026-12-31

## 1. Hybrid Coexistence Model

BLS ERP preserves local-first desktop/mobile responsiveness alongside Supabase cloud sync:

1. **Immediate Local Persistence:** Reads/writes hit `ReactiveStore` in-memory index + tenant-scoped `localStorage` (`bls_device_<tenantId>_<resource>`) and, on Tauri v2 desktop, native SQLite via `src-tauri/`.
2. **Idempotent Offline Outbox:** Mutations queue locally when offline and flush via `flushSupabaseOutbox()` when connectivity returns. Server-confirmed rows remain authoritative.
3. **Echo Suppression:** `supabaseSync.ts` tracks `recentlyPushedEchoes` so pushed mutations do not bounce back as duplicate remote events; cleared cleanly on stop/disconnect.
4. **LAN P2P Mesh & WebRTC:** `src/lib/p2p/tauriP2P.ts` syncs peers on local school Wi-Fi with tenant validation and payload sanitization (`__proto__`/`constructor`/`prototype` stripped). Added explicit `stop()` method to clear the 3s `pollInterval`, close `bls_p2p_mesh_stream_*`, and release WebRTC/native listeners.
5. **Cross-Tab Sync:** `BroadcastChannel('bls_lms_events')` syncs deltas across open browser tabs with active-tenant filtering inside `useResourceDelta`.

## 2. Known Offline Coexistence Limits & Open Items

- **`launchConfig.ts` Outbox Purge Bug:** Pre-launch outbox purge currently inspects `e.payload` instead of `e.item`. Fix before running any automated pre-launch purge flow against queued mutations.
- **Manual Sync Honesty:** `Header.tsx` and `AdminSettings.tsx` now surface `pendingOutboxCount`, `lastSyncedAt`, and `lastError` directly from `connectionMonitor`. When offline, manual sync warns that edits remain queued locally rather than falsely claiming `"Synced."`.
- **Single-Account Tab Switching:** Logout clears `bls_user`, `bls_session`, JWT, and calls `channelRegistry.disposeAll()`. Full multi-user conflict resolution for simultaneous offline edits to the same fee payment remains last-write-wins via Lamport clock + server confirmation.
- **Phase 3 Auth/RLS Interaction Note:** `src/lib/supabase/client.ts` passes `Authorization: Bearer <jwt>` to PostgREST and calls `realtime.setAuth(jwt)` when `bls-auth` JWTs are active. Once strict RLS (`20261231000003` + `20261224000001`) is enabled in staging/production, offline outbox flushing will require a valid non-expired server JWT (`bls-auth` refresh or re-login) — expired tokens will be rejected with `401` rather than writing anonymously.
