# Firebase Target Architecture Options Comparison

> **Objective Evaluation** comparing all three requested architectures against the **verified** live BLS School Management System (`51` PostgreSQL tables, `42` FKs, `552` CHECK constraints, `28` triggers, `20` PL/pgSQL functions, `407` active users in `public.users`, `0` users in `auth.users`, Tauri/Rust SQLite, Capacitor Android, offline outbox, WebRTC/RTDB signaling, FCM).

---

## Comparison Matrix

| Criterion | Option A: Firebase Auth + SQL Connect (Data Connect) + Cloud SQL PG | Option B: Firebase Auth + Cloud Firestore | **Option C (RECOMMENDED): Firebase Auth + Cloud SQL PG + Cloud Run API (Admin SDK)** |
|---|---|---|---|
| **Relational Data Compatibility** | High (native Cloud SQL PG), but GraphQL schema layer restricts dynamic filters/JSONB | **Poor** (NoSQL document store; loses joins, subqueries, aggregations) | **100% Native** (exact PostgreSQL engine & SQL semantics) |
| **51-Table Schema Preservation** | Partial (requires GraphQL wrapper modeling; `jsonb` columns awkward) | **None** (complete denormalized redesign required) | **100% Exact** (`pg_dump`/`pg_restore` preserves all 51 tables) |
| **FKs, CHECKs & Unique Constraints** | Preserved in DB (`42` FK, `552` CHECK, `23` UNIQUE) | **Lost** (no FKs, no CHECKs, no composite UNIQUE; manual lock docs) | **100% Preserved** (`51` PK, `42` FK, `23` UNIQUE, `552` CHECK) |
| **Complex SQL Queries & ERP Reports** | Constrained by generated GraphQL operations | **Very Poor** (no `GROUP BY`, `SUM` joins, running balances; requires materialized counters) | **100% Native** (`get_financial_statements`, `get_student_fee_history`, exact SQL) |
| **Financial Transactions (`numeric(19,4)`)** | Good via DB, awkward to invoke `post_journal_entry_atomic` PL/pgSQL RPCs | **High Risk** (500-write tx limit, IEEE-754 float risks unless integer cents rewrite) | **100% Exact** (ACID PostgreSQL tx + `numeric(19,4)` + immutable triggers) |
| **Double-Entry Accounting & Triggers** | DB triggers work, **20 PL/pgSQL RPCs** need wrapper endpoints | **Requires full rewrite** of `erpService.ts` (4,747 lines) + triggers → Cloud Functions | **100% Preserved** (all 28 triggers & 20 PL/pgSQL functions intact) |
| **Multi-Tenant Security & RLS** | CEL `@auth` rules in Data Connect (good, separate mental model) | Rules lack column-level security (forces splitting `passwordHash`/`pinHash` out of `users`) | **Strongest** (Firebase ID Token verified server-side + PostgreSQL RLS with `app.tenant_id` GUC + zero direct DB exposure) |
| **Authentication (407 `public.users`, 0 emails for 403 users)** | Needs custom backend anyway for PIN / Family Login / shared phones | Needs custom backend anyway for PIN / Family Login / shared phones | **Natural Fit** (Cloud Run `/auth/*` verifies PBKDF2/PIN/Family Login & mints Firebase Custom Tokens) |
| **Offline-First Capabilities** | Web/mobile caching limited; relies on existing `reactiveStore` | Native SDK offline cache (good, **but** overlaps 4 existing local stores) | **Preserves Working Architecture** (`reactiveStore` + `localSecureCache` + outbox + SQLite untouched) |
| **Realtime Updates** | Limited vs Supabase `postgres_changes` | Best-in-class `onSnapshot` (watch listener read costs: 27 listeners/client!) | **Clean Hybrid:** Existing Firebase RTDB emits tiny zero-PII invalidation ticks (`sync_ticks/{resource}`) → HTTPS delta pull |
| **React + TypeScript Integration** | Generated SDK (large refactor of `api.ts` + `erpService.ts`) | Full SDK rewrite across 17 synced + 27 ERP resources | **Minimal Swap** (replace transport inside `client.ts`/`supabaseSync.ts`/`erpService.ts`) |
| **Tauri & Rust Compatibility** | No official Rust Data Connect SDK (JS WebView only) | No official Rust Firestore SDK (JS WebView only) | **Excellent** (standard HTTPS JSON API; Rust SQLite & LAN mesh untouched) |
| **Capacitor Android Compatibility** | JS WebView + native FCM | JS WebView + native SDK | **Excellent** (existing `@capacitor/push-notifications` + standard HTTPS JSON) |
| **Operational Complexity** | Medium (Cloud SQL + Data Connect + Cloud Functions for auth/RPC) | Low ops, **Extreme** code complexity & regression risk | **Medium-Low** (1 Cloud SQL PG + 1 Cloud Run container + 0 extra abstractions) |
| **Scalability** | Scales with Cloud SQL instance | Very high read/write scale (cost scales with doc reads!) | High (Cloud Run auto-scales 0→N; Cloud SQL scales vertically + read replicas) |
| **Estimated Baseline Cost (2–10 campuses)** | `~$16–$30/mo` (Cloud SQL + ops) | `~$0–$25/mo` (risk of read spikes on 27 listeners/device) | **`~$18–$35/mo`** (Cloud SQL Enterprise + Cloud Run free tier + Auth `$0` ≤50k MAU) |
| **Vendor Lock-In** | Medium (GraphQL Data Connect DSL) | **High** (Firestore data model & Rules) | **Very Low** (standard PostgreSQL + portable Node/TS API + Firebase Auth) |
| **Migration Effort & Risk** | **High** (3–5 weeks; rewrite dynamic RPC/filter paths) | **Very High** (8–14 weeks; extreme financial data-loss/drift risk) | **Lowest & Safest** (2–4 weeks; zero schema loss, 1:1 SQL fidelity) |

---

## Key Takeaway

Choosing **Option B (Firestore)** for a double-entry School Accounting ERP with `552` SQL `CHECK` constraints, `42` foreign keys, `28` immutability triggers, `20` PL/pgSQL RPCs, and `numeric(19,4)` decimal math introduces severe financial integrity risk and forces an unnecessary 8–14 week rewrite.

Choosing **Option C (Firebase Auth + Cloud SQL PostgreSQL + Cloud Run API + Firebase RTDB sync ticks + FCM + Firebase Storage)** delivers **complete Supabase replacement** on Google Cloud / Firebase infrastructure while preserving **100%** of relational integrity, existing user identities, historical accounting precision, and offline-first multi-platform behavior.
