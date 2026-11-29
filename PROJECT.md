# Project: BLS School Management System Native Rust & Zero-Trust P2P Mesh

## Architecture
The system consists of a high-performance offline-first native desktop/mobile application (Tauri v2 + Rust) paired with a reactive TypeScript/React frontend, embedded SQLite WAL database, Tokio UDP multicast/broadcast mesh discovery, Ed25519 cryptographic token validation, and Cloudflare Zero-Trust WAN tunneling.

### Core Modules
1. **Storage Engine (`src-tauri/src/db.rs`, `main.rs`)**:
   - Embedded SQLite in WAL mode (`PRAGMA synchronous = NORMAL`, `cache_size = -64000`, `temp_store = MEMORY`).
   - Shared `Arc<Mutex<Connection>>` in `AppState` for sub-1ms query and write response.
   - Monotonic Lamport Vector Clocks and delta replication changelog (`sync_changelog`).
   - All 10 required institutional tables: `users`, `classes`, `attendance_records`, `homework`, `submissions`, `fee_records`, `ledger` (expenses), `grade_records`, `announcements`, `messenger` (messages).
   - Immutable Root Admin (`ADM001`) with SQL delete abort triggers.
2. **Cryptographic Security (`src-tauri/src/activation.rs`, `main.rs`)**:
   - Ed25519 asymmetric signature generation and verification for institutional activation tokens and session passes.
   - Zero-privilege privilege escalation protection on mutating Tauri IPC commands.
3. **P2P LAN Mesh & WAN Sync (`src-tauri/src/daemons.rs`, `tunnel.rs`, `src/lib/p2p/tauriP2P.ts`, `reactiveStore.ts`)**:
   - Tokio non-blocking UDP multicast/broadcast beaconing on port `53530` with startup burst (< 2s discovery).
   - Bidirectional CRDT Last-Write-Wins (LWW) delta replication over local Wi-Fi.
   - Compact micro-delta serialization (< 1 KB per mutation, avg ~200B) with 50 burst attendance sync in < 150ms.
   - Cloudflare Zero-Trust WAN Tunnel host/client pairing & WebSocket fallback relay for remote campuses.
   - Deterministic split-brain partition convergence with 0 data loss.
4. **Institutional Real-Time Communication Suite (`src/lib/messengerEngine.ts`, `src/components/messenger/InstitutionalMessenger.tsx`, `src/services/voiceRecorder.ts`)**:
   - Role-guarded dynamic channels (`School-Wide Announcements`, `Faculty & Staff Lounge`, `Academic Desks`).
   - 1-Click Base64 voice audio notes with live waveform capture and low-bandwidth delivery.
   - Real-time cross-window / edge device event broadcasting with reactive store updates.

---

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | SQLite WAL Storage Engine | Sub-5ms database boots cleanly with 0 mock data & immutable Root Admin ADM001 | M1 | ORIGINAL_REQUEST §R1 |
| 2 | 10-Table Complete Schema | Full schemas for users, classes, attendance, homework, submissions, fee_records, ledger, grade_records, announcements, messenger | M1 | ORIGINAL_REQUEST §R1 |
| 3 | Lamport Clocks & Delta Journal | Monotonic Lamport vector clocks & `sync_changelog` delta tracking | M1 | ORIGINAL_REQUEST §R1 |
| 4 | Connection Pooling & Fast IPC | Shared `Arc<Mutex<Connection>>` in AppState & Tauri command registration | M1 | Survey Report 1 |
| 5 | Ed25519 Token Validation | Cryptographic Ed25519 token validation & zero-privilege privilege escalation protection | M2 | ORIGINAL_REQUEST §R1 |
| 6 | UDP Subnet Discovery | Tokio UDP multicast/broadcast beaconing on port 53530 (< 2s peer discovery) | M3 | ORIGINAL_REQUEST §R2 |
| 7 | CRDT LWW Delta Replication | Bidirectional local Wi-Fi sync with micro-delta payload < 1KB & burst sync < 150ms | M3 | ORIGINAL_REQUEST §R2 |
| 8 | Cloudflare WAN Tunnel & WebSockets | Cloudflare Zero-Trust tunnel & WebSocket fallback relay for remote campuses | M4 | ORIGINAL_REQUEST §R2 |
| 9 | Split-Brain Convergence | Deterministic conflict-free convergence upon network reconnection with 0 data loss | M4 | ORIGINAL_REQUEST §R2 |
| 10 | Role-Guarded Channels | Institutional dynamic channels (Announcements, Staff Lounge, Academic Desks) | M5 | ORIGINAL_REQUEST §R3 |
| 11 | Base64 Voice Audio Notes | 1-Click Base64 voice notes with live waveform capture & playback | M5 | ORIGINAL_REQUEST §R3 |
| 12 | Real-Time Event Broadcasting | Sub-millisecond reactive store updates across all windows & devices | M5 | ORIGINAL_REQUEST §R3 |
| 13 | Comprehensive Verification | 100% Vitest pass, 0 TypeScript diagnostics, Tauri .msi/.exe release build | M6 | ORIGINAL_REQUEST §Verification |

---

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Storage Engine & Delta Journal | SQLite WAL, 10-table schema, `ledger`/`messenger` deltas, AppState pooling | none | IN_PROGRESS |
| M2 | Cryptographic Security & Auth | Ed25519 token verification & IPC command authorization guards | M1 | PLANNED |
| M3 | LAN Mesh & CRDT Replication | Tokio UDP port 53530 burst discovery, CRDT LWW sync, <1KB deltas | M1 | PLANNED |
| M4 | WAN Tunnel & Split-Brain Sync | Cloudflare Zero-Trust WAN Tunnel, WebSocket relay, deterministic partition convergence | M3 | PLANNED |
| M5 | Real-Time Communication Suite | Role-guarded channels, 1-click Base64 voice notes, live waveform, event hub | M1, M3 | PLANNED |
| M6 | E2E Testing & Final Verification | Full Vitest test suites (100% pass), `tsc --noEmit` (0 errors), `tauri build` release installers, forensic audit | M1..M5 | PLANNED |

---

## Interface Contracts

### Rust Storage ↔ Rust Delta Handler (`src-tauri/src/db.rs`)
- `record_mutation(conn, entity, entity_id, mutation_type, payload, device_id) -> Result<i64, String>`
- `apply_remote_delta(conn, mutation_id, entity, entity_id, mutation_type, payload, lamport_clock, device_id, timestamp) -> Result<(), String>`
- Handles entities: `users`, `classes`, `attendance_records`, `homework`, `submissions`, `fee_records`, `ledger`, `grade_records`, `announcements`, `messenger` / `messages`.

### Rust Backend ↔ Tauri IPC (`src-tauri/src/main.rs`)
- `get_system_info() -> SystemInfo`
- `get_network_topology(state) -> Vec<ActivePeer>`
- `record_mutation(state, entity, entity_id, mutation_type, payload, device_id) -> Result<MutationResult, String>`
- `get_pending_sync_mutations(state, since_clock) -> Result<Vec<SyncMutation>, String>`
- `apply_remote_delta(state, mutation_id, entity, entity_id, mutation_type, payload, lamport_clock, device_id, timestamp) -> Result<bool, String>`
- `compact_sync_changelog(state, retain_days) -> Result<usize, String>`
- `start_lan_discovery(state) -> Result<(), String>`
- `get_discovered_peers(state) -> Result<Vec<ActivePeer>, String>`
- `query_native_sqlite(state, table, limit) -> Result<Vec<serde_json::Value>, String>`

### P2P Mesh ↔ Reactive Store (`src/lib/p2p/tauriP2P.ts` ↔ `src/lib/reactiveStore.ts`)
- Delta format:
  ```json
  {
    "id": "uuid-v4",
    "entity": "attendance_records",
    "entity_id": "att-123",
    "mutation_type": "INSERT|UPDATE|DELETE",
    "payload": { ... },
    "lamport_clock": 42,
    "device_id": "node-alpha",
    "timestamp": 1771234567890
  }
  ```

---

## Code Layout
- `src-tauri/src/main.rs`: Tauri v2 application setup, AppState, IPC command registrations.
- `src-tauri/src/db.rs`: SQLite WAL storage, schemas, monotonic Lamport clocks, delta ingestion.
- `src-tauri/src/activation.rs`: Ed25519 cryptographic token generation and verification.
- `src-tauri/src/daemons.rs`: Tokio UDP multicast/broadcast discovery on port 53530.
- `src-tauri/src/tunnel.rs`: Cloudflare Zero-Trust WAN Tunnel manager.
- `src-tauri/src/mesh_engine.rs`: Multi-protocol routing engine.
- `src/lib/reactiveStore.ts`: In-memory reactive store with Lamport clock and multi-window sync.
- `src/lib/p2p/tauriP2P.ts`: Native Tauri P2P bridge.
- `src/lib/messengerEngine.ts`: Dynamic role-guarded channel manager.
- `src/components/messenger/InstitutionalMessenger.tsx`: Institutional messenger UI with voice memos and live waveform.
- `src/test/`: Vitest test suites (`example.test.ts`, `p2pSync.test.ts`, `multi_agent_system.test.ts`, `network_and_data_flow.test.ts`).
