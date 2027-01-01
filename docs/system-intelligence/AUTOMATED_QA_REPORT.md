# BLS ERP — Automated QA Report (Ultimate Master Execution)

**Date:** 2026-12-31  
**Version:** `2.2.14` (`20214`) — aligned across all 7 local manifests + live `public.app_releases`  
**Stack:** React + TypeScript + Vite 7.3.1 + Vitest 3.2.4 + Tauri v2 / Rust

## 1. Complete Automated Verification Suite

| Check | Command | Result | Exact Evidence |
| --- | --- | --- | --- |
| TypeScript | `npx tsc --noEmit` | **PASS (`exit 0`)** | Zero errors |
| Complete Vitest Suite | `npx vitest run` | **PASS (`53/53` files, `424/424` tests)** | `Duration 69.38s` — includes `realtime_engine.test.ts` (`10/10`), `realtime_surgical_sync.test.tsx` (`8/8`), `ultimate_hardening.test.ts` (`2/2`), `p0_security_and_auth_repairs.test.ts` (`7/7`), `p1_financial_integrity_repairs.test.ts` (`6/6`), `p4_sync_and_cache_repairs.test.ts` (`3/3`), `firebase_staging_sdk.test.ts` (`6/6`) |
| **Full Rust Unit Test Suite** | `cargo test --manifest-path src-tauri/Cargo.toml` | **PASS (`11/11`, `0.02s`)** | ALL 11 unit tests passed (LAN HMAC auth, replay rejection, strict LAN secret, immutable root admin trigger, 10 SQLite tables, Lamport clock, ledger/messenger delta ingestion, user migration, soft-deleted fee exclusion, 3 PDF URI/path safety tests) |
| Legacy Credential Migrator Syntax | `node --check scripts/security/migrate-legacy-credentials.mjs` | **PASS (`exit 0`)** | Clean ESM syntax, `--iterations` OWASP flag (not executed against prod) |
| **Isolated PostgreSQL 17.12 Migration & RLS Test** | Local disposable PG `17.12` cluster (`wal_level=logical`) | **PASS (`ALL_PG17_SYNTHETIC_STAGING_CHECKS_PASSED`)** | Ran `20261231000003` → `20261231000002` → `20261231000001` → `seed-synthetic-staging.sql` → `verify-rls-matrix.sql` → storage/RPC checks → idempotency re-runs of all 3 migrations |
| Production Build | `npm run build` | **PASS (`exit 0`)** | `3056 modules transformed`, PWA `sw.js` generated (`198 entries`, `37457.13 KiB` precache) |

## 2. Live Read-Only Production Evidence (`fudwnaokrqdjjuaiarjb`)
- **Database:** PostgreSQL `17.12.0.002`, `60` tables / `2,161` exact rows (`public`: `51`/`1,309`, `archive_pre_2027`: `8`/`595`, `archive_users_pre_phase1`: `1`/`257`).
- **Grants & RLS:** `51/51` `rls_enabled=true`, `rls_forced=false`; `48/51` grant `TRUNCATE, TRIGGER, REFERENCES` + full DML to `anon` & `authenticated`; `device_push_tokens_manage_own` fails open via `COALESCE`.
- **`SECURITY DEFINER`:** `11/11` return `checks_jwt=false` and grant `EXECUTE` to `PUBLIC` (`9` also `anon, authenticated`); `3` use `search_path=public`.
- **Orphan Records (Zero PII):** `2` pending `fee_records` (`2500` PKR each, `0` paid) + `2` `parent_notifications` (`type='fee'`), all created `2026-12-30` referencing two missing `users` IDs (`users-851f8c3f-...`, `users-3a04dc09-...`).
- **`parent_access_password` Classification:** `130` `student` + `103` `parent` = **`233`** rows (portal access code/PIN, separate from normal staff login passwords).
- **Backup Recheck:** Copy 1 verified (`572,349` B, SHA-256 `f79dc016...`, isolated PG `17.12` UTC restore `25/25` digests); Copy 2 OneDrive app NOT running (remote sync unconfirmed); Copy 3 USB missing (`USB_COUNT=0`).

## 3. Not Run (Externally Blocked)
- **Live two-browser staging Realtime test (9 scenarios) & 8-role SQL RLS test:** **BLOCKED** — only production project `fudwnaokrqdjjuaiarjb` exists. Complete turnkey staging harness delivered in `scripts/staging/`.
- **Production SQL migrations, credential rotation, deploys, OTA updates:** Prohibited without owner approval.
