# BLS ERP — Final System Architecture

**Date:** 2026-12-31  
**Locked Production Backend:** Supabase PostgreSQL 17.12 (`fudwnaokrqdjjuaiarjb`, `ap-northeast-2`)  
**Deferred Future Platform:** Firebase `bls-essakhel-erp` (`#84408735923`, Spark free — preparation retained, no migration executed)  
**Client Platforms:** Web / PWA (React + TypeScript + Vite), Desktop (Tauri v2 + Rust + SQLite), Android (Capacitor)

---

## 1. End-to-End Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Client Applications (Web / Tauri / Android)"]
    UI["React 18 Pages & Components"]
    QC["TanStack Query (SaaS / SuperAdmin)"]
    RS["ReactiveStore (Local-First CRDT Cache)"]
    RT["src/lib/realtime (channelRegistry + connectionMonitor)"]
    OUT["Offline Outbox (localStorage / SQLite)"]
    P2P["LAN P2P Mesh & WebRTC (tauriP2P.ts)"]
  end

  subgraph Services["Domain Services"]
    API["src/lib/api.ts & DataManager"]
    FIN["financeEngine.ts & erpService.ts"]
    AUTH["AuthContext & serverAuthClient"]
    FCM["fcmPushService.ts"]
  end

  subgraph Cloud["Supabase Production Stack (PRIMARY)"]
    PG["PostgreSQL 17.12 (60 tables, 3 schemas)"]
    SBRT["Supabase Realtime (supabase_realtime publication)"]
    EDGE["Edge Functions (bls-auth, bls-push)"]
    STOR["Storage Bucket (profile-photos)"]
  end

  UI --> API
  UI --> QC
  UI --> FIN
  API --> RS
  RS --> OUT
  RS --> P2P
  FIN --> PG
  AUTH --> EDGE
  OUT -->|"Flush on online"| PG
  PG --> SBRT
  SBRT -->|"postgres_changes"| RT
  RT -->|"Delta / Targeted Invalidation"| RS
  RT -->|"Targeted invalidateQueries"| QC
  RS -->|"useEventListener / useResourceDelta"| UI
  QC --> UI
  AUTH -->|"rebindAll() / disposeAll()"| RT
  UI --> STOR
  UI --> FCM
```

## 2. Real-Time Event Flow (`PostgreSQL -> Realtime -> UI`)

```mermaid
sequenceDiagram
  participant A as Admin / Accountant A
  participant PG as Supabase PostgreSQL 17.12
  participant PUB as supabase_realtime Publication
  participant REG as channelRegistry (Shared WS)
  participant MON as connectionMonitor
  participant RS as ReactiveStore / QueryClient
  participant B as Admin / Accountant B

  A->>PG: INSERT / UPDATE / DELETE (with tenant_id)
  PG->>PUB: Logical replication WAL event
  PUB->>REG: postgres_changes payload
  REG->>MON: wsConnected = true (LIVE)
  alt LMS Collections (17+4 tables)
    REG->>RS: applyIncomingDelta() / dispatchResourceDelta()
    RS->>B: useResourceDelta() / useEventListener() surgical patch
  else ERP Accounting (21 tables)
    REG->>RS: Debounced silentRefresh() on erp:<tenant>
    RS->>B: Refresh accounting bundle without skeleton flash
  else SaaS Control Plane (4 tables)
    REG->>RS: Targeted invalidateQueries on saas:global
    RS->>B: React Query updates changed slice only
  end
```

## 3. Offline-First & Sync Flow (`SQLite -> Outbox -> Supabase`)

```mermaid
flowchart TD
  W["User Mutation (Create / Edit / Delete)"] --> L["Immediate Write to ReactiveStore + SQLite"]
  L --> UI["Instant Optimistic UI Update"]
  L --> Q["Append Idempotent Entry to Offline Outbox"]
  Q --> C{"Online & Token Valid?"}
  C -- "No" --> WAIT["Remain Queued · Header Shows OFFLINE + Pending Count"]
  WAIT -->|"window 'online' event"| C
  C -- "Yes" --> PUSH["Push to Supabase (beginSyncOp -> SYNCING)"]
  PUSH -- "Success" --> ACK["Remove from Outbox · recordSyncSuccess(lastSyncedAt)"]
  ACK --> ECHO["Suppress Self-Echo via recentlyPushedEchoes"]
  PUSH -- "Error" --> ERR["Retain in Outbox · recordSyncError() · Retry Backoff"]
```

## 4. Architectural Boundaries

| Layer | Directory / Files | Responsibility |
| --- | --- | --- |
| UI Pages | `src/pages/{admin,accountant,principal,teacher,student,parent,superadmin}` | Views, forms, charts, zero full-page reloads on ordinary updates |
| Shared Shell | `src/components/layout/Header.tsx`, `src/components/common/SyncStatus.tsx` | Honest `LIVE / SYNCING / RECONNECTING / OFFLINE` indicator & manual sync |
| Real-Time Core | `src/lib/realtime/{types,connectionMonitor,channelRegistry,index}.ts` | Single source of truth for connection state & ref-counted WS channels |
| Event Bus | `src/lib/events.ts` | Stable `useEventListener`, tenant-guarded `useResourceDelta`, `applyDeltaToList`, cross-tab `BroadcastChannel` |
| Local State | `src/lib/reactiveStore.ts` | Multi-tenant local-first cache, Lamport clocks, `subscribeResource()`, echo suppression |
| Cloud Sync | `src/lib/supabase/{client,supabaseSync}.ts` | JWT-aware client caching, socket teardown on token change, LMS realtime engine |
| Accounting ERP | `src/lib/accounting/erpService.ts`, `src/components/accounting/useAccountingErp.ts` | Double-entry GL, silent refresh, shared `erp:<tenant>` realtime channel |
| P2P / Desktop | `src/lib/p2p/tauriP2P.ts`, `src-tauri/` | Tauri v2 SQLite bridge, LAN discovery, WebRTC delta mesh with clean `stop()` teardown |
| Firebase Staging | `src/lib/firebase/*`, `config/firebase/staging/*` | Prepared for future `bls-essakhel-erp` migration; **inactive in runtime** |
