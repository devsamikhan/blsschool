# Master Architecture Graphs (Diagrams A, C, D)

> Contains **Diagram A (Overall System Architecture)**, **Diagram C (Frontend Architecture)**, and **Diagram D (Backend & Runtime Architecture)**. All nodes and edges map strictly to verified source code.

---

## Diagram A — Overall System Architecture Graph

```mermaid
flowchart TB
  subgraph Clients["Client Runtimes (Single React/TS Codebase)"]
    WEB["Web / PWA Browser\n(vite-plugin-pwa)"]
    WIN["Windows Desktop\n(Tauri v2 + Rust)"]
    AND["Android Mobile\n(Capacitor v8)"]
  end

  subgraph LocalLayer["Local-First State & Persistence"]
    RS["reactiveStore.ts\n(bls_device_tenant_resource)"]
    OB["Offline Outbox + DLQ\n(bls_supabase_outbox_v1_tenant)"]
    EVT["events.ts\n(CustomEvent + BroadcastChannel)"]
    SQLITE["Tauri SQLite WAL\n(src-tauri/src/db.rs)"]
    LAN["LAN UDP Mesh :53530\n(daemons.rs + HMAC-SHA256)"]
    WEBRTC["WebRTC DataChannel\n(webrtcManager.ts)"]
  end

  subgraph Cloud["Active Cloud Backend (Supabase: fudwnaokrqdjjuaiarjb)"]
    PG["PostgreSQL 51 Tables\n(20 RPCs, 34 Triggers, 100 RLS)"]
    RT["Supabase Realtime\n(postgres_changes x 17 tables)"]
    STORAGE["Storage Bucket\n(profile-photos)"]
    EF_AUTH["Edge Fn: bls-auth\n(HS256 JWT + PBKDF2)"]
    EF_ACT["Edge Fn: bls-activation\n(Ed25519 v2 Signer)"]
    EF_PUSH["Edge Fn: bls-push\n(UNAUTHENTICATED - Risk!)"]
  end

  subgraph External["External & Local Auxiliary Services"]
    FCM["Firebase FCM HTTP v1\n(bls-school-system)"]
    FB_RTDB["Firebase RTDB\n(WebRTC Signaling)"]
    GEMINI["Gemini API\n(gemini-2.5-flash)"]
    GH["GitHub Releases\n(OTA EXE / APK / latest.json)"]
    PY["Python PDF Server :8787\n(backend_python/server.py)"]
    WA["WhatsApp / Native SMS\n(Client URI Launchers)"]
  end

  subgraph Legacy["Optional / Legacy Backends (Disabled by default)"]
    NODE["Node/Express/Prisma :3001\n(backend/)"]
    RUST["Axum/SQLx Prototype\n(backend_rust/ - POST/PATCH stubs)"]
  end

  WEB --> RS
  WIN --> RS
  AND --> RS
  WIN --> SQLITE
  SQLITE <--> LAN
  RS <--> EVT
  RS <--> OB
  RS <--> WEBRTC
  WEBRTC <--> FB_RTDB

  OB -- "Chunked Upserts + RPCs" --> PG
  PG -- "Realtime Deltas" --> RT
  RT --> RS
  WEB & WIN & AND -- "Photo Uploads" --> STORAGE
  WEB & WIN & AND -- "Optional VITE_ENABLE_SERVER_AUTH" --> EF_AUTH
  WIN -- "Desktop Activation" --> EF_ACT
  WEB & WIN & AND -- "Push Token & Send" --> EF_PUSH
  EF_PUSH --> FCM
  FCM --> AND
  FCM --> WEB

  WEB & WIN & AND -- "Homework Summary" --> GEMINI
  WEB & WIN & AND -- "OTA Check/Download" --> GH
  WEB & WIN & AND -- "800ms Health Probe -> PDF" --> PY
  WEB & WIN & AND --> WA

  WEB -. "Only if VITE_ENABLE_LOCAL_API=true" .-> NODE
  WEB -. "Legacy / WS protocol mismatch" .-> RUST
```

---

## Diagram C — Frontend Architecture Graph

```mermaid
flowchart TD
  MAIN["src/main.tsx"] --> APP["src/App.tsx\n(BrowserRouter + ErrorBoundary + Suspense)"]

  subgraph Providers["Global Context Providers"]
    THEME["ThemeProvider (next-themes)"]
    ACT["ActivationProvider"]
    AUTH["AuthProvider (AuthContext.tsx)"]
    LANG["LanguageProvider"]
    TOAST["Toaster (sonner)"]
  end

  APP --> Providers
  Providers --> GUARDS["Route Guards:\nRequireAuth / RequireModule / RequireAnyModule"]
  GUARDS --> GLOBAL["Global Overlays:\nOfflineStatus, UpdateManagerModal,\nForcePasswordChangeModal, GlobalUserProfileHost"]
  GUARDS --> LAYOUT["DashboardLayout\n(Sidebar + Header + MobileBottomNav + CommandPalette)"]

  subgraph Portals["Role Portals (Lazy-Loaded Pages)"]
    SA["/superadmin/*\nDashboard, Tenants, Plans, Releases"]
    AD["/admin/*\nDashboard, Users, Classes, TeacherAssignment,\nSettings, BulkOps, QrAttendance, StudentCards,\nFees, AccountingERP, StudentLedger"]
    PR["/principal/*\nDashboard, Attendance, TeacherAttendance,\nClasses, Teachers, Students, Cards, Reports,\nExamResults, Announcements, News, Diaries, Approvals"]
    VP["/vice_principal/*\nDashboard, TeacherAttendance,\nAttendance, Fees, StudentLedger"]
    AC["/accountant/*\nDashboard, Fees, StudentLedger, Expenses,\nReports, TeacherAttendance, TeacherCards, ERP Hub"]
    TE["/teacher/*\nDashboard, Attendance, Diary"]
    PA["/parent/*\nDashboard, Fees, Diary"]
  end

  LAYOUT --> Portals

  subgraph Engines["Frontend Domain Engines (src/lib/)"]
    API["api.ts (124 exports)"]
    DM["DataManager.ts"]
    FE["financeEngine.ts + launchConfig.ts"]
    ERP["erpService.ts + ledgerEngine.ts + teacherPayrollEngine.ts"]
    ATT["qrAttendanceEngine.ts + teacherAttendanceEngine.ts"]
    SEC["rbacEngine.ts + credentialCrypto.ts + serverAuthClient.ts"]
    ID["studentIdentity.ts + users/*"]
    PDF["bulkChallanPrinter + clientA4PdfEngine + idCardPrinter +\nschoolDailyAttendanceReport + teacherPaySlipPrinter + diaryPdfGenerator"]
    SEARCH["smartSearch.ts"]
    AG["agentRegistry (32) + agentPolicyEngine"]
    RESET["maintenance/resetDataKeepUsers.ts"]
  end

  Portals --> Engines
  Engines --> STORE["reactiveStore.ts + events.ts + TanStack Query"]
  STORE --> SYNC["supabaseSync.ts + client.ts"]
  ERP --> SYNC
```

---

## Diagram D — Backend & Native Runtime Architecture Graph

```mermaid
flowchart LR
  subgraph ActiveCloud["Active Cloud Layer (Supabase)"]
    REST["PostgREST API\n(51 RLS-enabled tables)"]
    RPCS["20 PostgreSQL Functions\n(11 SECURITY DEFINER RPCs)"]
    TRIG["34 DB Triggers\n(Audit Immutability, Closed Period,\nAttendance Lock, Lifecycle Sync)"]
    REAL["Realtime Engine\n(postgres_changes)"]
    BUCK["Storage: profile-photos"]
    E1["bls-auth (HS256 JWT)"]
    E2["bls-activation (Ed25519)"]
    E3["bls-push (FCM v1)"]
  end

  subgraph DesktopNative["Desktop Native (src-tauri/src/)"]
    TM["main.rs (20 Tauri Commands)"]
    TDB["db.rs (SQLite WAL + changelog)"]
    TDAEM["daemons.rs (UDP 53530 HMAC)"]
    TACT["activation.rs (Ed25519 v1/v2)"]
    TREP["reports.rs (SQLite Reports)"]
    TDISC["discovery.rs (ORPHANED)"]
  end

  subgraph LocalPdf["Local PDF Engine (backend_python/)"]
    PYS["server.py (ThreadingHTTPServer :8787)\n/health, /api/pdf/{challan,receipt,report,id-cards}"]
    PYE["a4_pdf_engine.py (Pillow Raster PDF)"]
  end

  subgraph LegacyBackends["Legacy / Optional Backends"]
    EXP["backend/src/index.ts\nExpress 5 + Prisma 5 (15 models) + Socket.IO"]
    AX["backend_rust/src/routes/mod.rs\nAxum + SQLx SQLite (POST/PATCH stubs)"]
  end

  REST --> RPCS
  REST --> TRIG
  RPCS --> TRIG
  REST --> REAL
  E1 --> REST
  E2 --> REST
  E3 --> REST
  TM --> TDB
  TM --> TDAEM
  TM --> TACT
  TM --> TREP
  PYS --> PYE
```

> **Confidence Level:** `IMPLEMENTED AND VERIFIED` — Derived directly from `src/App.tsx`, `src/lib/*`, `src-tauri/src/*`, `supabase/functions/*`, `backend_python/*`, `backend/*`, `backend_rust/*`, and live Supabase `information_schema`.
