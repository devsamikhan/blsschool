# Architecture Decision Record (ADR-001): Target Firebase Architecture

- **Status:** PROPOSED (Planning Phase — Awaiting Explicit User Approval Before Execution)
- **Date:** 2026-12-31
- **Decision Makers:** Principal Architect & BLS School Management System Owner
- **Context:** Complete migration off Supabase (`fudwnaokrqdjjuaiarjb`) onto Firebase / Google Cloud infrastructure (`bls.esakhel@gmail.com`) with **ZERO data loss, ZERO user loss, and ZERO financial history loss**.

---

## Decision

Adopt **Option C: Firebase Authentication + Cloud SQL for PostgreSQL + Cloud Run TypeScript API Gateway (Firebase Admin SDK)**, complemented by existing Firebase services:
- **Firebase Authentication** (Custom Tokens minted server-side + optional Email/Password for staff)
- **Cloud SQL for PostgreSQL** (Enterprise Edition, PG 15/16, private VPC/Cloud SQL Auth Proxy) — hosts all **51 tables** verbatim
- **Google Cloud Run** (single Node/TypeScript API service) — replaces PostgREST, `bls-auth`, `bls-activation`, `bls-push`, and hosts authorization middleware
- **Firebase Realtime Database (RTDB)** — retained for WebRTC signaling/presence **plus** lightweight zero-PII invalidation ticks (`tenants/{tenantId}/sync_ticks/{resource}`) to trigger fast delta pulls without exposing data
- **Firebase Cloud Storage** — replaces Supabase Storage bucket `profile-photos` (512 KB, jpeg/png/webp)
- **Firebase Cloud Messaging (FCM)** — already wired on Android (`google-services.json` + `@capacitor/push-notifications`) and Web (`firebase-messaging-sw.js`)
- **Firebase App Check** — protects public endpoints and API gateway from automated abuse

---

## Rationale

1. **Zero Data Loss & Exact Financial Fidelity:** Live Supabase audit verified `51` base tables, `42` foreign keys, `552` `CHECK` constraints, `23` `UNIQUE` constraints, `28` triggers (audit immutability, posted journal immutability, closed-period guard, locked attendance guard, user lifecycle sync), and `20` PL/pgSQL functions (incl. `post_journal_entry_atomic`, `reverse_journal_entry_atomic`, `collect_fee_payment_atomic`, `get_financial_statements`, `next_campus_identifier`, `reset_tenant_data_keep_users`). Cloud SQL PostgreSQL runs the **exact same engine** — every constraint, trigger, `numeric(19,4)` calculation, and RPC transfers cleanly with zero semantic drift.
2. **Auth Reality (`0` rows in `auth.users`, `407` rows in `public.users`):** `403` of `407` live users (all `186` parents + `217` students) have **no email address**, with `11` parent and `36` student shared-phone collisions, plus dual `passwordHash` + `pinHash` credentials and passwordless Phone+RegNo Family Login. Only a server-side Firebase Admin SDK auth endpoint minting **Custom Tokens** preserves 100% of existing UIDs and login UX without colliding emails/phones or losing credentials.
3. **Eliminates Critical Supabase Security Gaps (`C-01`, `C-02`):** Today `49/51` live Supabase tables have permissive RLS (`qual=true` or `id <> ''`) and `bls-push` is undeployed. Routing **100%** of DB access through Cloud Run (no public PostgREST exposure!) with Firebase ID Token verification, tenant-scoped PostgreSQL session variables (`SET LOCAL app.tenant_id`, `SET LOCAL app.user_role`, `SET LOCAL app.user_id`), and strict DB RLS enforces true defense-in-depth multi-tenant isolation.
4. **Offline-First Multi-Platform Compatibility:** `reactiveStore`, `localSecureCache` (IndexedDB), `bls_erp_cache_*`, `supabaseSync` outbox/DLQ, Tauri/Rust SQLite (`src-tauri/src/db.rs`), and LAN UDP mesh (`53530`) remain intact — we replace only the remote HTTP/WebSocket transport adapter.
5. **Reuses Already-Deployed Firebase Assets:** FCM & RTDB are already integrated in Web and Android. (Project ID consolidation required: align `bls-school-p2p` fallback and legacy `bls-school` file with the final target Firebase project ID.)
6. **Low Vendor Lock-In & Manageable Cost:** Estimated `~$18–$35/month` baseline for 2–10 campuses (details in [COST_AND_SCALABILITY_ANALYSIS.md](./COST_AND_SCALABILITY_ANALYSIS.md)). Pure PostgreSQL keeps future migration portability trivial.

---

## Rejected Alternatives

- **Option A (Firebase Data Connect / SQL Connect):** Rejected as primary transport because GraphQL-centric operations cannot cleanly expose dynamic JSONB queries, ad-hoc ERP filters, and all 20 existing PL/pgSQL RPCs without maintaining two API layers (Data Connect + Cloud Functions).
- **Option B (Cloud Firestore):** Rejected due to unacceptable financial/accounting risk (no FKs, no `CHECK` constraints, no `numeric(19,4)`, 500-write tx limit, no column-level security for credential hashes, 1 MiB doc ceiling on `attendance.records[]`/`fee_records.payments[]`, and 8–14 week rewrite of `erpService.ts` + `api.ts`).

---

## Consequences

- **Positive:** 1:1 schema/RPC/trigger transfer, verified zero financial rounding drift, unified Google Cloud billing & secrets (Secret Manager), strict server-side RBAC, fastest path to production cutover.
- **Trade-offs:** Requires maintaining one containerized Cloud Run service (`~500–800` lines of clean TypeScript routes) and managing a small Cloud SQL instance (~`$16–$30/mo` vs `$0` Spark tier). Also requires **Blaze plan** on Firebase and Google Cloud billing enabled (with budget alerts configured!).
