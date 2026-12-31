# Existing Supabase Architecture (Verified Source & Live DB Audit)

> **Audited Live Project:** Supabase PostgreSQL `fudwnaokrqdjjuaiarjb` (`bls`, `ap-northeast-2`) · **Date:** 2026-12-31  
> **Codebase:** `blsschool-main - Copy` (`v2.2.14` / Build `20214`, `@supabase/supabase-js` `^2.119.2`)

---

## 1. Actual Current Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Multi-Platform Clients"]
        Web["React/Vite Web & PWA"]
        Desktop["Tauri v2 Desktop (Windows EXE)<br/>Rust SQLite (14 tables) + UDP LAN 53530"]
        Android["Capacitor 8 Android APK<br/>FCM + @capacitor/push-notifications"]
    end

    subgraph Local["Local-First State & Offline Layer"]
        RS["reactiveStore.ts<br/>localStorage (bls_device_*)"]
        IDB["localSecureCache.ts<br/>IndexedDB AES-256-GCM"]
        ERP_C["bls_erp_cache_*"]
        OB["Outbox & DLQ<br/>bls_supabase_outbox_v1_*"]
    end

    subgraph Supabase["Supabase Platform (fudwnaokrqdjjuaiarjb)"]
        PG["PostgreSQL (51 live tables, 42 FKs,<br/>552 CHECKs, 28 triggers, 20 PL/pgSQL RPCs)"]
        RT["Realtime postgres_changes<br/>(17 LMS + 10 ERP tables)"]
        ST["Storage: profile-photos<br/>(512 KB, 0 objects)"]
        EF1["Edge: bls-auth<br/>(HS256 JWT, PBKDF2)"]
        EF2["Edge: bls-activation<br/>(Ed25519 v2)"]
        EF3["Edge: bls-push<br/>(FCM HTTP v1; local fix undeployed)"]
        AUTH["GoTrue auth.users<br/>(0 ROWS — UNUSED!)"]
    end

    subgraph ExistingFB["Existing Firebase Usage"]
        RTDB["Firebase RTDB<br/>(WebRTC Signaling & Presence)"]
        FCM["Firebase Cloud Messaging<br/>(bls-school-system)"]
    end

    Web & Desktop & Android --> RS & ERP_C & OB
    RS --> IDB
    RS <-->|"supabaseSync.ts"| PG
    RS <-->|"bls-lms-sync-*"| RT
    ERP_C <-->|"erpService.ts (27 tables, 6 RPCs)"| PG
    ERP_C <-->|"bls-erp-sync-*"| RT
    Web & Desktop & Android -->|"profilePhotoStorage.ts"| ST
    Web & Desktop & Android -->|"fetch (optional flag)"| EF1 & EF2
    Web & Desktop & Android -->|"functions.invoke"| EF3
    EF3 -->|"RS256 OAuth"| FCM
    Web & Desktop & Android <-->|"firebaseSignaling.ts"| RTDB
```

---

## 2. Verified Supabase Footprint Summary

| Component | Verified Count / State | Key Evidence |
|---|---|---|
| `@supabase/supabase-js` imports | **3 files** | `client.ts` (104L), `supabaseSync.ts` (2,572L), `erpService.ts` (4,747L) |
| `supabase.auth.*` calls | **0** | Auth is 100% custom (`public.users` + `bls-auth` HS256 JWT) |
| `auth.users` rows | **0** | GoTrue unused; all **407** users reside in `public.users` |
| Live `public` base tables | **51** (`1,307` total rows) | Migrations define `53` (`user_approval_requests` & `auth_rate_limits` missing in live DB) |
| Constraints | `51` PK · `42` FK · `23` UQ · `552` CHECK | All 42 FKs reside in ERP/SaaS; 0 FKs in core 19 LMS tables |
| Triggers & Functions | `28` triggers · `20` functions (`11` `SECURITY DEFINER`) | Audit/journal immutability, closed period, locked attendance, lifecycle sync |
| RLS Policies | `100` policies (`49/51` permissive) | `campus_id_counters` & `user_sessions` deny-all; `device_push_tokens` fails open without JWT |
| Frontend `.rpc()` calls | **9** | 6 ERP + `reset_tenant_data_keep_users` + `increment_tenant_ai_usage` + `next_campus_identifier` |
| Realtime channels | **2** | `bls-lms-sync-*` (17 tables) + `bls-erp-sync-*` (10 tables) |
| Storage buckets | **1** (`profile-photos`) | Public-read, 512 KB, JPEG/PNG/WebP, **`0` objects / `0` bytes** |
| Edge Functions | **3** | `bls-auth`, `bls-activation`, `bls-push` *(no `supabase/config.toml`)* |
| PostgreSQL extensions | **5** | `plpgsql`, `pgcrypto`, `uuid-ossp`, `pg_stat_statements`, **`supabase_vault` (Supabase-only)** |
| Env vars in `.env` / code | `4` client vars | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_ANON_KEY`, `VITE_ENABLE_SERVER_AUTH` |
| Test files mocking Supabase | **12** | In `src/test/` |
| Native Android / Python / Express / Rust backend Supabase calls | **0** | Only Tauri CSP (`tauri.conf.json`) allowlists `*.supabase.co` |

---

## 3. Existing Firebase Fragmentation Discovered

Three different Firebase project IDs appear across the repository (must be unified during migration):
1. **`bls-school-system`** — `.env`, `android/app/google-services.json`, `public/firebase-messaging-sw.js`, `tenantManager.ts` (live FCM + RTDB).
2. **`bls-school-p2p`** — fallback literals inside `src/lib/p2p/firebaseConfig.ts`.
3. **`bls-school`** — legacy/duplicate file `src/services/firebaseMessaging.ts`.

Also note: **`VITE_FIREBASE_VAPID_KEY` is missing from `.env`** (Web Push registration currently skips with `missing_vapid_key`).
