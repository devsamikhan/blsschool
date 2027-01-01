# BLS ERP — Remaining Risks & Phase 3 Release Blockers

**Date:** 2026-12-31

| Severity | ID | Area | Verified Evidence | Required Action Before Production GO |
| --- | --- | --- | --- | --- |
| **CRITICAL** | R-01 | `SECURITY DEFINER` RPCs | All 11 functions have `checks_jwt=false` & `PUBLIC` `EXECUTE` (9 also `anon, authenticated`); `reset_tenant_data_keep_users` is anonymously callable & uses `search_path=public`. | Review, test in staging, and apply `20261231000003_security_lockdown_definer_and_grants.sql`. |
| **CRITICAL** | R-02 | SQL Grants + RLS + `device_push_tokens` | 48/51 tables grant `TRUNCATE, TRIGGER, REFERENCES` + full DML to `anon` & `authenticated`; 31 ERP/SaaS + 17 LMS policies are open cross-tenant; `device_push_tokens_manage_own` fails open via `COALESCE(..., col)`. | Apply `20261231000003` + staged strict RLS (`20261224000001`) after server JWT cutover. |
| **CRITICAL** | R-03 | `storage.objects` (`profile-photos`) | Bucket `public=true` (`0` objects), all 4 policies granted to `{public}`. | Decide private vs public; recommended: private bucket + signed URLs + `20261231000002`. |
| **CRITICAL** | R-04 | Legacy Plaintext Credentials | `91` plaintext `password`, `1` plaintext `superadmin` `pin`, **`233` plaintext/other `parent_access_password`**, `156` `10k`-round hashes. | Rotate privileged secrets & run server-side in-place hashing migration. |
| **HIGH** | R-05 | Staging Environment & Live E2E | Only production project `fudwnaokrqdjjuaiarjb` exists; 9 two-browser Realtime scenarios NOT run against live WS. | Provision isolated staging project/branch & run full 9-scenario matrix. |
| **HIGH** | R-06 | Backup 3-2-1 Redundancy | Copy 1 verified (isolated PG `17.12` restore `25/25` digests); Copy 2 OneDrive app NOT running (remote upload unconfirmed); Copy 3 USB missing (`USB_COUNT=0`). | Start OneDrive & confirm green checkmark; copy `.dump.enc` to offline USB; save key in password manager. |
| **HIGH** | R-07 | `bls-auth` / `bls-push` Deployment | `app_jwt_*()` & `auth_rate_limits` not deployed on live; `BLS_ALLOWED_ORIGIN` defaults to `*`; `bls-push` hardened locally but deploy pending. | Configure secrets, deploy Edge Functions & DB rate-limit table on staging first. |
| **MEDIUM** | R-08 | `supabase_realtime` Publication | `17` tables missing (`27` published now; `44` after apply; `4` low-churn + `3` sensitive excluded). | Apply `20261231000001_complete_realtime_publication.sql` on staging then prod. |
| **LOW** | R-09 | `launchConfig.ts` Outbox Purge | Reads `e.payload` instead of `e.item`. | Patch field reference + add unit test. |
| **LOW** | R-10 | `H-08` Grading Policy | Passing threshold (`33%`/`40%`/`50%`) awaits owner sign-off. | Confirm single BLS grading policy. |
| **LOW** | R-11 | Data Integrity / Drift | `4` orphan rows (`eman`/`saim`); `19` core LMS tables lack FKs; `9/18` migration history drift. | Reconcile orphans & `schema_migrations`. |
| **INFO** | R-12 | Release Version | Locked at **`2.2.14` (`20214`)** across all 7 manifests + live `public.app_releases`. | Bump to `2.2.15` (`20215`) only when cutting an approved release. |
| **INFO** | R-13 | Firebase Deferred | `bls-essakhel-erp` (`#84408735923`, Spark `$0`) untouched. | Revisit only when explicitly ready. |
