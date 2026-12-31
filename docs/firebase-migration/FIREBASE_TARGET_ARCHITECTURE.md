# Firebase Target Architecture (Option C — Cloud SQL PG + Cloud Run API)

> **Goal:** 100% replacement of Supabase with Firebase / Google Cloud infrastructure under **`bls.esakhel@gmail.com`**, preserving all 51 relational tables, 42 FKs, 552 CHECKs, 28 triggers, 20 PL/pgSQL RPCs, 407 users, offline-first SQLite/LAN/WebRTC sync, and Android/Web FCM.

---

## 1. End-to-End Target Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Clients (Zero Rewrite of UI / Offline Engines)"]
        Web["React/Vite Web & PWA<br/>(Firebase JS SDK v12)"]
        Desktop["Tauri v2 Desktop (Windows EXE)<br/>Rust SQLite (14 tables) + UDP LAN 53530"]
        Android["Capacitor 8 Android APK<br/>google-services.json + FCM"]
    end

    subgraph FB["Firebase Platform Services"]
        FBAuth["Firebase Authentication<br/>(Custom Tokens + Email/PW Staff)<br/>RS256 ID Tokens (1h TTL)"]
        AppCheck["Firebase App Check<br/>(reCAPTCHA v3 / Play Integrity)"]
        RTDB["Firebase Realtime Database<br/>1) WebRTC Signaling & Presence<br/>2) Zero-PII sync_ticks/{tenant}/{resource}"]
        Storage["Firebase Cloud Storage<br/>Bucket: profile-photos (512 KB)"]
        FCM["Firebase Cloud Messaging (v1)<br/>Android + Web Push (VAPID)"]
    end

    subgraph GCP["Google Cloud Backend (Private VPC / IAM)"]
        CR["Cloud Run API Gateway (Node/TS)<br/>Express/Fastify + Firebase Admin SDK<br/>+ pg Pool (Cloud SQL Auth Proxy)"]
        SM["Google Cloud Secret Manager<br/>DB creds, Ed25519 key, Push secret"]
        CSQL[("Cloud SQL for PostgreSQL<br/>Enterprise PG 15/16<br/>51+2 tables · 42 FKs · 552 CHECKs<br/>28 triggers · 20 PL/pgSQL RPCs")]
    end

    Web & Desktop & Android -->|"1. Sign in / Custom Token"| FBAuth
    Web & Desktop & Android -->|"2. HTTPS + Bearer ID Token<br/>+ App Check Header"| CR
    CR -->|"verifyIdToken(token, true)"| FBAuth
    CR -->|"SET LOCAL app.tenant_id/role/uid"| CSQL
    CR -->|"Emit zero-PII tick<br/>(version, updatedAt)"| RTDB
    CR -->|"Admin SDK FCM send"| FCM
    CR -->|"Load secrets"| SM
    Web & Desktop & Android <-->|"Listen sync_ticks & WebRTC"| RTDB
    Web & Desktop & Android -->|"Signed/Scoped Upload"| Storage
    FCM -->|"Push Alerts"| Android & Web
```

---

## 2. Cloud Run API Service Modules (Clean Minimal Surface)

A single stateless TypeScript Cloud Run container (`min-instances=0`, `max-instances=5`, concurrency `80`, region `asia-south1` Mumbai or `asia-northeast2` close to Pakistan latency) replaces **all** PostgREST + 3 Edge Functions:

| Route Group | Replaces | Responsibility |
|---|---|---|
| `POST /api/auth/login` | `bls-auth` `login` + `api.ts` server flows | Rate-limited (`auth_rate_limits`), PBKDF2-SHA256 password/PIN/parent-code verify, verified Family Login, silent rehash to 100k, mints Firebase Custom Token |
| `POST /api/auth/change-password` | `bls-auth` `change_password` | Requires `currentPassword` (self) or admin role (reset); updates Cloud SQL hash + Firebase Auth password + revokes refresh tokens |
| `POST /api/auth/verify` | `bls-auth` `verify` | Verifies Firebase ID Token + live `users` `status`/`is_archived`/`session_revoked_before` |
| `POST /api/activation/mint` | `bls-activation` | Verifies Firebase ID Token + role/permission ceiling; signs Ed25519 v2 offline activation bundle using Secret Manager key |
| `POST /api/push/{register,unregister,send}` | `bls-push` | Verifies Firebase ID Token + role/tenant/self-`sub`; manages `device_push_tokens`; sends FCM via `firebase-admin` messaging (no manual RS256 OAuth!) |
| `GET/POST/PUT/DELETE /api/data/:resource` | `supabaseSync.ts` `.from()` (17 LMS tables + `app_releases`) | Allowlisted table map, role/tenant/parent row filtering, strips sensitive credential fields on reads, batch upsert (`100`/chunk), emits RTDB `sync_tick` |
| `GET/POST/PATCH /api/erp/:table` | `erpService.ts` `.from()` (27 ERP tables) | Allowlisted ERP tables, enforces accounting RBAC + Maker-Checker + tenant scope, emits RTDB `sync_tick` |
| `POST /api/rpc/:fnName` | 9 `.rpc()` calls | Allowlisted map (`post_journal_entry_atomic`, `reverse_journal_entry_atomic`, `collect_fee_payment_atomic`, `get_student_fee_history`, `get_financial_statements`, `seed_tenant_accounting_defaults`, `next_campus_identifier`, `increment_tenant_ai_usage`, `reset_tenant_data_keep_users`) with strict role checks |
| `GET/POST/PATCH/DELETE /api/saas/:table` | `tenantManager.ts` (3 SaaS tables) | SuperAdmin-only writes; own-tenant read for active campus |
| `GET /health` | Health probe | Verifies Cloud SQL pool ping without exposing secrets |

---

## 3. Zero-PII Realtime Change Notification Design (RTDB `sync_ticks`)

Instead of exposing student names, phones, or fee amounts inside Firebase RTDB or paying for 27 Firestore collection listeners per device:

- **Path:** `tenants/{tenantId}/sync_ticks/{resource}` → `{ version: 1042, updatedAt: 1798681234567 }` (~45 bytes!)
- **Write:** Cloud Run updates the tick via Firebase Admin SDK immediately **after** Cloud SQL commit succeeds.
- **Read:** Client keeps **1** lightweight RTDB listener per tenant (only `tenants/{tenantId}/sync_ticks`), triggers incremental HTTPS pull (`GET /api/data/:resource?since=<cursor>`) with Firebase ID Token, and pulls strictly role-scoped rows from Cloud Run!
- **Existing RTDB paths untouched:** `tenants/{tenantId}/presence/*` and `tenants/{tenantId}/signals/*` remain completely isolated.

---

## 4. Target Database Connection & Environment Security

- Cloud SQL connects via **Cloud SQL Auth Proxy Unix socket** (zero public IP exposure, automatic TLS encryption, IAM-authenticated service account).
- Target schema adds the **2 missing migration tables** (`user_approval_requests`, `auth_rate_limits`) = **53 total tables**.
- Unify all Firebase configs under **one single project** (new BLS project in `bls.esakhel@gmail.com`) and configure `VITE_FIREBASE_VAPID_KEY` for Web Push.
