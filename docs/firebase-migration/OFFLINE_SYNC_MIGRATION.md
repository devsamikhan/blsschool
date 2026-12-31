# Offline-First Sync, SQLite, Tauri LAN & WebRTC Preservation Strategy

> **Key Principle:** Do **NOT** rip out `reactiveStore.ts`, Tauri SQLite (`src-tauri/src/db.rs`), LAN UDP Mesh (`53530`), WebRTC, or the tenant-scoped offline Outbox/DLQ. Swap **only** the cloud transport adapter behind `syncAdapter.ts`.

---

## 1. Preserved Offline Stack (Unchanged vs. Adapted)

| Layer | Component | Action During Migration |
|---|---|---|
| **In-memory + `localStorage` cache** | `src/lib/reactiveStore.ts` (`bls_device_${tenantId}_${resource}`) | **KEEP** (120ms coalesce, 4 MB quota warning, `BroadcastChannel` cross-tab sync, Lamport clock, non-destructive user/attendance merges) |
| **Encrypted Web P2P Cache** | `src/lib/storage/localSecureCache.ts` (IndexedDB AES-256-GCM) | **KEEP** unchanged |
| **ERP Local Cache** | `bls_erp_cache_${tenantId}` (`erpService.ts`) | **KEEP** unchanged |
| **Outbox & DLQ** | `bls_supabase_outbox_v1_${tenantId}` / `dlq_v1` | **KEEP** semantics (rename key with one-time migration to `bls_cloud_outbox_v1_${tenantId}` OR retain compatibility reader so 0 queued writes are lost!). **Fix `launchConfig.ts` bug:** read `e.item`, NOT `e.payload`! |
| **Desktop SQLite (`rusqlite`)** | `src-tauri/src/db.rs` (`bls_distributed.db`, 14 tables, WAL) | **KEEP** unchanged (no official Rust Firebase SDK exists anyway; WebView JS handles HTTPS sync) |
| **Desktop LAN Mesh** | `src-tauri/src/daemons.rs` (UDP `53530`, HMAC-SHA256) | **KEEP** (note existing `H-25`: pair secret provisioning still on backlog) |
| **WebRTC Direct Sync** | `src/lib/p2p/webrtcManager.ts` + `firebaseSignaling.ts` | **KEEP** (already uses Firebase RTDB `presence/*` & `signals/*`!) |
| **Cloud Transport Adapter** | `client.ts` + `supabaseSync.ts` | **SWAP** Supabase REST/WS calls → Cloud Run HTTPS JSON API + RTDB `sync_ticks` listener |

---

## 2. Offline Mutation Flow & Conflict Resolution

1. **Optimistic Local Commit:** User action writes to `reactiveStore` → persists to `localStorage` → broadcasts on `BroadcastChannel` → records in Tauri `sync_changelog` (if desktop) → enqueues in tenant Outbox.
2. **Idempotency Guarantee:** Every write carries client UUID `id`, `updatedAt`, `lamportClock`, and (for financials) `idempotency_key` (`op-fee-*`, `op-fee-restore-*-r${seq}`). Cloud Run executes `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE EXCLUDED.updated_at >= table.updated_at` (server-enforced LWW, rejecting stale overwrites!).
3. **Locked & Tombstone Guards Preserved:**
   - Locked `attendance_records` cannot be unlocked by stale offline replay (PG trigger raises exception → client drops from retry queue without DLQ).
   - Hard-deleted/tombstoned users return `user_tombstoned` → client drops mutation (no resurrection!).
   - Protected `ADM001`/`SUP001`/`user-root-admin`/`user-superadmin` cannot be deleted.
   - `23505` unique conflict triggers `UNIQUE_ID_CONFLICT_EVENT` toast.
4. **Retry & Backoff (Unchanged):** `100` rows/chunk, per-row fallback on batch error, `MAX_OUTBOX_ATTEMPTS = 8`, `30s → 15m` exponential backoff, `MAX_DLQ_ENTRIES = 200`, 10s flush loop, 15s catchup poll when RTDB tick stream disconnects / 5m heartbeat when healthy.
5. **Account Switching & Tenant Isolation:** On logout/switch, `resetTenantRuntime()` clears runtime memory, increments boot epoch, detaches RTDB `sync_ticks` listener, clears Firebase Auth ID token (`signOut()`), and isolates outbox/DLQ strictly by `${tenantId}`.
6. **Known Pre-Existing SQLite Gaps (Track Post-Migration, Not Blockers):** `src-tauri/src/db.rs` lacks `tenant_id` column, 6 LMS tables, all 26 ERP tables, and `DELETE` handling for 7 tables (`submissions`, `attendance_records`, `fee_records`, `grade_records`, `announcements`, `daily_closings`, `activity_logs`).
