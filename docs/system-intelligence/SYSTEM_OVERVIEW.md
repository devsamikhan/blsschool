# BLS School Management System — System Overview

> **Generated:** 2026-12-31 · **Mode:** Strictly Read-Only Discovery Blueprint  
> **App Version:** `v2.2.14` (Build `20214`) · **Primary Live Supabase Project:** `fudwnaokrqdjjuaiarjb` (`bls`, `ap-northeast-2`)  
> **Official Financial Launch Date:** `2027-01-01` (tenant-configurable via `saas_tenants.metadata.financeLaunch`)

---

## 1. Executive Summary

The **BLS School Management System** is a **multi-tenant, local-first, cross-platform School ERP & LMS** running from a single React/TypeScript codebase across **Web/PWA**, **Windows Desktop (Tauri v2 + Rust + embedded SQLite)**, and **Android Mobile (Capacitor v8 + native printing + FCM push)**.

Instead of talking directly to a traditional REST server for every click, the active client operates **local-first**:

1. Every operational write goes through `src/lib/api.ts` → `executeLocalWrite()` → `reactiveStore.mutate()`.
2. Changes commit synchronously to tenant-namespaced `localStorage` (`bls_device_<tenantId>_<resource>`), broadcast instantly across tabs via `BroadcastChannel`, optionally replicate across a campus LAN via Tauri UDP (`port 53530`) / WebRTC, and asynchronously sync to **Supabase PostgreSQL** with an offline retry outbox and DLQ.
3. The **Double-Entry Accounting ERP** (`src/lib/accounting/erpService.ts`) talks directly to Supabase PostgreSQL tables and atomic `SECURITY DEFINER` RPCs (with localStorage fallback when offline), bridged from operational fee/expense records via idempotent journal posting keys.
4. Three **Supabase Edge Functions** provide custom HS256 JWT authentication (`bls-auth`), Ed25519 v2 desktop activation signing (`bls-activation`), and Firebase Cloud Messaging HTTP v1 push dispatch (`bls-push`).
5. An optional **local Python PDF microservice** (`backend_python/server.py`, port `8787`) produces high-resolution rasterized A4 challans, receipts, reports, and CR80 ID cards, with automatic failover to a zero-dependency pure-JS PDF engine (`src/lib/pdf/clientA4PdfEngine.ts`).

---

## 2. Technology Stack Matrix

| Layer | Technology | Status | Primary Evidence |
|---|---|---|---|
| **Frontend SPA / PWA** | React `18.3.1`, Vite `7.3.1`, TypeScript `5.8.3`, Tailwind CSS, Radix/shadcn UI, `vite-plugin-pwa`, TanStack Query `5.83`, React Router `6.30` | `IMPLEMENTED AND VERIFIED` | `package.json:1-121`, `src/App.tsx:1-383` |
| **Desktop Shell** | Tauri `2.11.x` (Rust), SQLite WAL (`rusqlite`/embedded), UDP LAN Mesh (`53530`), Ed25519 activation, OTA updater | `IMPLEMENTED AND VERIFIED` | `src-tauri/src/main.rs`, `daemons.rs`, `db.rs`, `activation.rs`, `reports.rs` |
| **Mobile Shell** | Capacitor `8.6.3` (Android), `@capacitor/push-notifications` `8.1.4`, custom `ApkUpdaterPlugin` / native print bridge | `IMPLEMENTED AND VERIFIED` | `android/app/build.gradle`, `src/lib/notifications/fcmPushService.ts` |
| **Primary Cloud DB** | Supabase PostgreSQL (`51` public tables, `197` constraints / `42` FKs, `20` functions, `34` triggers, `100` RLS policies) + Realtime + Storage (`profile-photos`) | `IMPLEMENTED AND VERIFIED` | Live `information_schema` & `supabase/migrations/*.sql` |
| **Cloud Edge Functions** | Deno / Supabase Edge Functions: `bls-auth`, `bls-activation`, `bls-push` | `IMPLEMENTED AND VERIFIED` | `supabase/functions/*/index.ts` |
| **Push Notifications** | Firebase Cloud Messaging HTTP v1 (`bls-school-system`), Android channel `bls_alerts` (`importance: 5`), Web SW | `PARTIALLY IMPLEMENTED` *(client + edge ready; `FIREBASE_SERVICE_ACCOUNT_JSON` secret required in Supabase)* | `src/lib/notifications/fcmPushService.ts`, `public/firebase-messaging-sw.js`, `supabase/functions/bls-push/index.ts` |
| **PDF & Printing** | Python `ThreadingHTTPServer` (`backend_python/server.py` + `a4_pdf_engine.py`, port `8787`) + pure-JS `clientA4PdfEngine.ts` + `printBridge.ts` | `IMPLEMENTED AND VERIFIED` | `backend_python/server.py`, `src/lib/pdf/pythonPrintClient.ts`, `src/lib/pdf/clientA4PdfEngine.ts` |
| **LAN / WebRTC P2P** | Tauri UDP mesh (`daemons.rs`) + WebRTC DataChannel (`webrtcManager.ts`) + Firebase RTDB signaling (`firebaseSignaling.ts`) | `PARTIALLY IMPLEMENTED` *(random UUID secret fallback breaks multi-PC UDP mesh unless paired)* | `src-tauri/src/daemons.rs:78-115`, `src/lib/p2p/*` |
| **AI Features** | 32 deterministic rule-based agents (`agentRegistry.ts` / `agentPolicyEngine.ts`) + 1 live Gemini call (`gemini-2.5-flash` homework summarizer) | `PARTIALLY IMPLEMENTED` *(32 agents make 0 LLM calls; 15 SaaS/Net/Sec agents are 3-line stubs)* | `src/lib/agents/agentPolicyEngine.ts:1091-1135`, `src/lib/ai/geminiHomeworkSummarizer.ts` |
| **Legacy Node Backend** | Express `5.2.1` + Prisma `5.22.0` + Socket.IO `4.8.3` (`backend/`) | `PARTIALLY IMPLEMENTED` *(optional/legacy; disabled unless `VITE_ENABLE_LOCAL_API=true`)* | `backend/src/index.ts`, `backend/prisma/schema.prisma` |
| **Legacy Rust Backend** | Axum `0.7` + SQLx SQLite + `socketioxide` (`backend_rust/`) | `PARTIALLY IMPLEMENTED` *(incomplete prototype; `POST`/`PATCH` are stubs that do not persist)* | `backend_rust/src/routes/mod.rs:483-552,629-684` |

---

## 3. Live Production Snapshot (2026-12-31)

Queried read-only from Supabase project `fudwnaokrqdjjuaiarjb`:

| Metric | Value | Notes |
|---|---:|---|
| Active Campus Tenants (`saas_tenants`) | **2** | `bls-esakhel-main` (BLS Essakhel), `bls-hassan-campus` (BLS Hassan Campus) |
| SaaS Plans (`saas_plans`) | **3** | Configured multi-tenant tiers |
| Total `users` | **407** | Students, parents, teachers, accountants, principals, vice principals, admins, superadmin |
| Total `classes` | **10** | Active school classes & sections |
| Total `fee_records` | **219** | Operational fee challans (re-populated Dec 30–31 for Jan 2027 cycle) |
| Total `parent_notifications` | **222** | Parent alerts log |
| Total `attendance_records` | **2** | Attendance registers |
| Total `activity_logs` | **263** | Immutable operational audit trail |
| Total `accounting_audit_logs` | **13** | Immutable accounting audit trail |
| Total `chart_of_accounts` | **42** | 21 default accounts × 2 tenants |
| Total `accounting_periods` | **24** | 12 monthly periods × 2 tenants |
| Total `fiscal_years` | **2** | 1 fiscal year × 2 tenants |
| Total `bank_accounts` | **2** | 1 default bank account × 2 tenants |
| Total `app_releases` | **75** | OTA update catalog (Windows, Android, PWA up to `v2.2.14`) |
| ERP Transactional Tables (`journal_entries`, `expense_entries`, `income_entries`, `payments`, `vendor_bills`, `payroll_runs`, `assets`, `budgets`, `fee_invoices`) | **0** | Clean slate ahead of January 1, 2027 official launch |

---

## 4. Roles Supported in Codebase

| Role | Routed Home | Primary Scope | Status |
|---|---|---|---|
| `superadmin` | `/superadmin/dashboard` | SaaS control plane, tenants, plans, OTA releases, impersonation | `IMPLEMENTED AND VERIFIED` |
| `admin` | `/admin/dashboard` | Users, admissions, classes, teacher assignment, bulk ops, QR gate, ID cards, fees (`/admin/fees`), accounting ERP, settings | `IMPLEMENTED AND VERIFIED` |
| `principal` | `/principal/dashboard` | Academic oversight, student & teacher attendance, classes, teachers, students, exams/results, diaries, announcements, news, reports, approvals | `IMPLEMENTED AND VERIFIED` |
| `vice_principal` | `/vice_principal/dashboard` | Strictly Teacher Attendance, Student Attendance & Fee Collection/Ledger | `IMPLEMENTED AND VERIFIED` |
| `accountant` | `/accountant/dashboard` | Fees, student ledgers, expenses, daily closing, ERP hub, financial reports, teacher attendance & teacher ID cards | `IMPLEMENTED AND VERIFIED` |
| `teacher` | `/teacher/dashboard` | Attendance & Class Diary only *(exam marks entry page exists unrouted)* | `IMPLEMENTED AND VERIFIED` |
| `parent` | `/parent/dashboard` | Linked children overview, attendance, fee challans, class diary, notifications | `IMPLEMENTED AND VERIFIED` |
| `student` | Redirected to `/login` | Disabled in `src/App.tsx:303`; parents handle student portal access | `NOT IMPLEMENTED` *(intentionally disabled)* |

---

## 5. Documentation Index (`docs/system-intelligence/`)

1. [SYSTEM_OVERVIEW.md](./SYSTEM_OVERVIEW.md) — Executive summary, stack, live DB snapshot, roles.
2. [PROJECT_STRUCTURE.md](./PROJECT_STRUCTURE.md) — Complete directory map, active vs legacy/orphaned files.
3. [COMPLETE_MODULE_CATALOG.md](./COMPLETE_MODULE_CATALOG.md) — All 27 investigation areas with status & submodules.
4. [MASTER_ARCHITECTURE_GRAPH.md](./MASTER_ARCHITECTURE_GRAPH.md) — Diagrams A (Overall), C (Frontend), D (Backend).
5. [MODULE_DEPENDENCY_GRAPH.md](./MODULE_DEPENDENCY_GRAPH.md) — Diagrams B (Module Dependencies), L (Cross-Module Data Flow).
6. [DATABASE_ER_DIAGRAM.md](./DATABASE_ER_DIAGRAM.md) — Diagram E (all 51 tables, 42 FKs, soft links, constraints, triggers, RLS).
7. [API_ARCHITECTURE.md](./API_ARCHITECTURE.md) — Diagram F (`api.ts` 124 exports, Edge Functions, RPCs, Python, Tauri, legacy APIs).
8. [FRONTEND_BACKEND_FLOW.md](./FRONTEND_BACKEND_FLOW.md) — Diagram G (Auth, RBAC, write pipeline, sync, outbox, realtime).
9. [BUSINESS_LOGIC_MAP.md](./BUSINESS_LOGIC_MAP.md) — Exact formulas, rules, validations & failure scenarios per module.
10. [STUDENT_LIFECYCLE.md](./STUDENT_LIFECYCLE.md) — Diagram H (7 creation paths, admission waterfall, duplicates, promotion, archive, SLC).
11. [FEE_ACCOUNTING_FLOW.md](./FEE_ACCOUNTING_FLOW.md) — Diagram I (Operational vs ERP dual track, COA, challans, arrears, payroll).
12. [ATTENDANCE_EXAMINATION_FLOW.md](./ATTENDANCE_EXAMINATION_FLOW.md) — Diagrams J (Attendance) & K (Exams/Results/Diaries).
13. [LOGIC_PROBLEMS_AND_RISKS.md](./LOGIC_PROBLEMS_AND_RISKS.md) — Complete classified register of all bugs, risks & gaps.
14. [SYSTEM_DISCOVERY_REPORT.md](./SYSTEM_DISCOVERY_REPORT.md) — Final Phase 9 executive counts, risk heatmap & repair roadmap.
