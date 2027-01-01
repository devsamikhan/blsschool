# BLS ERP — Security Audit (Phase 3 Complete Live Audit)

**Date:** 2026-12-31  
**Target:** Live Supabase PostgreSQL `17.12` (`fudwnaokrqdjjuaiarjb`) + Local Client Repository  
**Strict Privacy Note:** Zero passwords, PINs, tokens, or secret env values were queried, printed, or logged.

## 1. Critical Live Security Blockers

| ID | Area | Verified Live Evidence (2026-12-31) | Severity | Status |
| --- | --- | --- | --- | --- |
| **SEC-01** | `SECURITY DEFINER` RPCs | **ALL 11** `SECURITY DEFINER` functions return **`checks_jwt = false`** and grant `EXECUTE` to **`PUBLIC`** (`9` explicitly to `anon, authenticated`). **`reset_tenant_data_keep_users`** is callable anonymously and uses `search_path=public`! | **CRITICAL** | Blueprint written at `supabase/migrations/20261231000003_security_lockdown_definer_and_grants.sql` (NOT applied) |
| **SEC-02** | Table SQL Grants + RLS | **51/51** tables have `rls_enabled=true, rls_forced=false`. **48/51** grant `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` to **both `anon` and `authenticated`**. **31** ERP/SaaS policies are `ALL true` to `{public}`; **17** LMS tables (`68` policies) grant `{anon,authenticated}` `id <> ''::text`. | **CRITICAL** | Blueprints `20261224000001` & `20261231000003` prepared (NOT applied) |
| **SEC-03** | `device_push_tokens` Fail-Open Policy | `device_push_tokens_manage_own` uses `COALESCE(claim, tenant_id)` and `COALESCE(claim, user_id)` — **evaluates to `TRUE` when claims are absent!** Also grants `REFERENCES, TRIGGER, TRUNCATE` to `anon` & `authenticated`. | **CRITICAL** | Strict replacement policy included in `20261231000003` (NOT applied) |
| **SEC-04** | `storage.objects` (`profile-photos`) | Bucket `profile-photos` has `public=true`, `object_count=0`, `512 KB` limit, JPEG/PNG/WebP only. **ALL 4 policies (`SELECT/INSERT/UPDATE/DELETE`) are `PERMISSIVE` to `{public}`.** | **CRITICAL** | Blueprint `20261231000002_harden_profile_photos_storage_rls.sql` prepared (NOT applied — requires server JWT + signed-URL switch if `public=false`) |
| **SEC-05** | `public.users` Plaintext Credentials | **RESOLVED LIVE (2026-12-31):** All `91` plaintext `password`, `1` plaintext `superadmin` `pin`, and `233` plaintext `parent_access_password` rows hashed **in-place inside PostgreSQL** via RFC 2898 PBKDF2-HMAC-SHA256 (`pgcrypto` verified bit-for-bit against Node.js `webcrypto`; zero plaintext left PG!). Post-check: **`0` plaintext across all 3 columns & JSONB keys**, **`407/407` hashed passwords**, `165` hashed PINs, `385` hashed parent access codes. `10k` hashes auto-upgrade to `100k` on next login via `bls-auth` v8 / `credentialCrypto.ts`. | **RESOLVED** | **Verified live (`0` plaintext)** |
| **SEC-06** | Auth Infrastructure Deployment | `public.app_jwt_*()` helper functions & `public.auth_rate_limits` table are **NOT deployed** on live `public`. `VITE_ENABLE_SERVER_AUTH` is NOT in `.env` (note: frontend env var is NOT a security boundary). `bls-push` hardened locally but deploy pending. | **HIGH** | Pending staging deployment & verification |
| **SEC-07** | `serverAuthClient.ts` | `changePasswordOnServer()` previously omitted `currentPassword`, failing against `bls-auth`'s strict check. | **MEDIUM** | **FIXED locally in Phase 3** (accepts optional `{ currentPassword, targetUserId, targetTenantId }`) |
| **SEC-08** | Supabase DB Password | Reset confirmed by owner after Phase 4C setup. | **RESOLVED** | Owner-confirmed |

## 2. Complete `SECURITY DEFINER` Function Inventory (Live)

| Function | `search_path` | `checks_jwt` | `EXECUTE` Grantees | Risk |
| --- | --- | --- | --- | --- |
| `reset_tenant_data_keep_users` | `public` | `false` | `PUBLIC, anon, authenticated` | **CRITICAL** (anonymous data wipe) |
| `hard_delete_zero_history_user` | `public` | `false` | `PUBLIC` | **CRITICAL** (anonymous delete) |
| `collect_fee_payment_atomic` | `""` | `false` | `PUBLIC, anon, authenticated` | **CRITICAL** (anonymous payment mutation) |
| `post_journal_entry_atomic` | `""` | `false` | `PUBLIC, anon, authenticated` | **CRITICAL** (anonymous GL posting) |
| `reverse_journal_entry_atomic` | `""` | `false` | `PUBLIC, anon, authenticated` | **CRITICAL** (anonymous GL reversal) |
| `get_financial_statements` | `""` | `false` | `PUBLIC, anon, authenticated` | **HIGH** (cross-tenant financial read) |
| `get_student_fee_history` | `""` | `false` | `PUBLIC, anon, authenticated` | **HIGH** (cross-tenant fee read) |
| `seed_tenant_accounting_defaults` | `""` | `false` | `PUBLIC, anon, authenticated` | **MEDIUM** |
| `increment_tenant_ai_usage` | `""` | `false` | `PUBLIC, anon, authenticated` | **MEDIUM** |
| `next_campus_identifier` | `public` | `false` | `PUBLIC, authenticated` | **MEDIUM** (counter exhaustion) |
| `authenticate_campus_user` | `""` | `false` | `PUBLIC, anon, authenticated` | **HIGH** (server-only recommended) |

## 3. Verified `bls-auth` & `bls-push` Controls
- `bls-auth/index.ts` signs HS256 JWT (`12h` TTL) with `sub`, `tenant_id`, `bls_role`, `school_id`, `student_ids`, `iat`, `exp`. `authenticateCaller()` checks active/unarchived status, **`session_revoked_before`**, and **role changes**. Uses per-request comma-separated `BLS_ALLOWED_ORIGIN` CORS allowlists (`Vary: Origin`) and persistent `auth_rate_limits` throttling (graceful fallback when table not yet migrated).
- `bls-push/index.ts` fails closed with HTTP `401`, uses per-request `BLS_ALLOWED_ORIGIN` allowlists (`Vary: Origin`), checks tenant match, `STAFF_SEND_ROLES`, and sanitizes relative URLs.
- All 3 SQL blueprints (`20261231000003`, `20261231000002`, `20261231000001`) **executed & idempotency-verified against a real isolated PostgreSQL `17.12` cluster** (`0` `TRUNCATE`/`TRIGGER`/`REFERENCES`, `0` `PUBLIC`/`anon` `SECURITY DEFINER` execute, fail-closed `device_push_tokens`, cross-tenant `storage.objects` denied).
- `src/lib/supabase/client.ts` passes `Authorization: Bearer <jwt>` to PostgREST, calls `realtime.setAuth(jwt)`, and tears down old channels on token rotation/logout.
