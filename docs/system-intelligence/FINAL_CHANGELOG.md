# BLS ERP — Final Changelog (Phases 1–3 + Ultimate Master Execution)

**Date:** 2026-12-31

## Ultimate Master Execution Additions & Fixes

### Added
- `scripts/security/migrate-legacy-credentials.mjs` — Dry-run-by-default PBKDF2-SHA256 `100,000`-round migrator (zero plaintext output; requires `--apply --confirm-backup`).
- `scripts/staging/{seed-synthetic-staging.sql,verify-rls-matrix.sql,README.md}` — Complete isolated two-tenant staging seed, RLS/`SECURITY DEFINER` SQL assertions, and runbook.
- `src/test/ultimate_hardening.test.ts` — Verifies `launchConfig.ts` `e.item` outbox purge fix and `serverAuthClient.ts` `currentPassword` forwarding (`2/2` pass).
- `docs/system-intelligence/ULTIMATE_BLS_ERP_COMPLETION_REPORT.md` — Consolidated final CTO report and single owner-action table.

### Fixed
- `supabase/functions/bls-auth/index.ts` & `bls-push/index.ts` — Fixed per-request CORS origin matching on non-OPTIONS responses (`_jsonResponse` + `buildCorsHeaders(req)`) and wired persistent `auth_rate_limits` fallback in `bls-auth`.
- `scripts/security/migrate-legacy-credentials.mjs` — Added configurable `--iterations` OWASP calibration (`100,000` default, up to `600,000`).
- `supabase/migrations/20261231000002` & `20261231000003` — Added missing `DROP POLICY IF EXISTS` idempotency guards (verified via double-run in real isolated PostgreSQL `17.12`).
- `src/lib/finance/launchConfig.ts` — Fixed `purgePreLaunchFinancialCachesOnce()` to inspect `e.item ?? e.payload` (prevents pre-2027 queued `OutboxEntry.item` rows from resurrecting!).
- `src/lib/accounting/erpService.ts` — Added `budget_lines` and `fee_structures` to `REALTIME_TABLES` (matches all 13 ERP tables in `20261231000001`).
- `src/lib/storage/profilePhotoStorage.ts` — Added `resolveProfilePhotoSignedUrl()` and optional `VITE_PROFILE_PHOTOS_PRIVATE=true` private-bucket mode.
- `supabase/functions/bls-auth/index.ts` & `bls-push/index.ts` — Upgraded `BLS_ALLOWED_ORIGIN` to comma-separated allowlist matching with `Vary: Origin`.
- `src/pages/shared/StudentCardsPage.tsx` & `TeacherCardsPage.tsx` — Narrowed broad `storage` listeners to skip unrelated `localStorage` writes.

## Phase 3 Security Hardening, Audit & Validation

### Added
- `supabase/migrations/20261231000003_security_lockdown_definer_and_grants.sql` — Prepared SQL lockdown blueprint deploying `app_jwt_*()` helpers, `auth_rate_limits`, stripping `TRUNCATE`/`TRIGGER`/`REFERENCES` from `PUBLIC`/`anon`/`authenticated` across all 51 tables, fixing the fail-open `device_push_tokens_manage_own` `COALESCE` policy, and revoking `PUBLIC`/`anon` `EXECUTE` from all 11 `SECURITY DEFINER` RPCs (**NOT applied to live DB**).
- `docs/system-intelligence/PHASE_3_STAGING_VALIDATION_REPORT.md` — Full Phase 3 audit, RLS/grants matrix, `SECURITY DEFINER` inventory, JWT flow audit, staging requirements, 9-scenario matrix, backup redundancy check, and 12-condition `NO-GO` gate.

### Fixed
- `src/lib/security/serverAuthClient.ts` — Updated `changePasswordOnServer()` to accept optional `{ currentPassword, targetUserId, targetTenantId }` matching `bls-auth`'s strict requirement for self-service password changes.

### Updated Docs
- `SECURITY_AUDIT.md`, `DATABASE_INTEGRITY_AUDIT.md`, `OFFLINE_SYNC_ARCHITECTURE.md`, `REALTIME_IMPLEMENTATION_REPORT.md`, `REALTIME_MODULE_COVERAGE.md`, `AUTOMATED_QA_REPORT.md`, `PRODUCTION_READINESS_REPORT.md`, `REMAINING_RISKS.md`, `FINAL_CHANGELOG.md`.

## Phase 2 Summary
- Synced `package-lock.json` root version (`"2.2.11"` → `"2.2.14"`) matching live `public.app_releases` and all 6 other release manifests.
- Created `supabase/migrations/20261231000002_harden_profile_photos_storage_rls.sql` (**NOT applied**).
- Reconciled `supabase_realtime` across all 51 `public` tables (`27` published + `17` in `20261231000001` + `4` excluded low-churn + `3` excluded sensitive).

## Phase 1 Summary
- Created `src/lib/realtime/{types,connectionMonitor,channelRegistry,index}.ts`, `src/test/realtime_engine.test.ts` (`10/10`), and `supabase/migrations/20261231000001_complete_realtime_publication.sql` (**NOT applied**).
- Wired honest `LIVE`/`SYNCING`/`RECONNECTING`/`OFFLINE` UX, shared ref-counted channels (`erp:<tenantId>`, `saas:global`), socket teardown on JWT rotation/logout, tenant-guarded deltas, and `tauriP2P.stop()`.
- Fixed `channelRegistry.ts` concurrent-mount reconnect bug (`connecting: boolean` guard).

## Unchanged / Prohibited
- Zero production migrations applied, zero production records modified, zero Firebase billing/migration actions, zero deploys/OTA releases, zero Git commits, zero secret values exposed.
