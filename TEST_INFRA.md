# E2E Test Infra: BLS School Management System

## Test Philosophy
- Opaque-box, requirement-driven, offline-first. No dependency on implementation design internals.
- Systematic 4-tier methodology: Category-Partition (Tier 1), Boundary Value Analysis (Tier 2), Pairwise Combinations (Tier 3), Real-World Workloads (Tier 4).

## Feature Inventory & Test Coverage Mapping
| # | Feature | Requirement Source | Tier 1 (Happy-Path) | Tier 2 (Boundary/Fault) | Tier 3 (Pairwise) | Tier 4 (Workloads) |
|---|---------|-------------------|:-------------------:|:-----------------------:|:-----------------:|:------------------:|
| 1 | SQLite WAL Storage Engine | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 2 | 10-Table Schema & Entities | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 3 | Lamport Clocks & Delta Journal | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 4 | Fast IPC & Connection Pooling | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 5 | Ed25519 Token Security | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 6 | UDP Multicast/Broadcast Beacon (Port 53530) | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ | ✓ |
| 7 | CRDT LWW Delta Replication (<1KB, <150ms) | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ | ✓ |
| 8 | Cloudflare WAN Tunnel & WebSockets | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ | ✓ |
| 9 | Split-Brain Partition Convergence (0 Loss) | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ | ✓ |
| 10 | Role-Guarded Dynamic Channels | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 11 | 1-Click Base64 Voice Notes & Waveform | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 12 | Real-Time Cross-Window Event Broadcasting | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 13 | Multi-Agent Security & Verification | ORIGINAL_REQUEST §Verification | 5 | 5 | ✓ | ✓ |

## Test Architecture
- **Runner**: Vitest with jsdom environment, React SWC plugin, and `@` path alias (`npx vitest run`).
- **Test Suites**:
  - `src/test/multi_agent_system.test.ts`: 17 tests validating institutional multi-tenant user flows (Root Admin, Teacher, Student, Accountant, Reactive mesh sync).
  - `src/test/network_and_data_flow.test.ts`: 9 tests validating LAN discovery, burst attendance throughput (<150ms), micro-delta size (<1KB), split-brain CRDT convergence, and Ed25519 authentication with Base64 audio notes.
  - `src/test/p2pSync.test.ts`: 3 tests validating WebRTC and Web Crypto AES-GCM data channels.
  - `src/test/example.test.ts`: Base harness sanity.
- **Pass/Fail Semantics**: 100% test pass rate with exit code 0.

## Real-World Application Scenarios (Tier 4)
| # | Scenario | Features Exercised | Target Metrics |
|---|----------|--------------------|----------------|
| S1 | Institutional Multi-Tenant Rollout | F1, F2, F5, F10 | Clean boot with ADM001, create staff & classes |
| S2 | High-Speed Classroom Attendance Run | F3, F4, F7, F12 | 50 attendance records synced across mesh in < 150ms |
| S3 | Offline Campus Network Split & Reconnect | F3, F7, F9 | Concurrent offline edits merge deterministically with 0 data loss |
| S4 | WAN Remote Campus & Emergency Announcements | F8, F10, F11, F12 | Cloudflare tunnel pairing, voice note memo delivery, sub-millisecond store updates |
| S5 | Complete Packaging & Compilation Verification | F13 | `tsc --noEmit` 0 errors, `tauri build` .exe & .msi production installers |

## Coverage Thresholds
- Tier 1: ≥ 5 per feature
- Tier 2: ≥ 5 boundary/fault cases per feature
- Tier 3: Pairwise interaction coverage for all critical state flows
- Tier 4: 5 realistic institutional application scenarios
- **Total Test Cases**: ≥ 30 automated test assertions passing 100%.
