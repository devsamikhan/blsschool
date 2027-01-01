# BLS ERP — Phase 3 Staging Validation & Release-Gate Report

**Date:** 2026-12-31  
**Primary Production Project:** `fudwnaokrqdjjuaiarjb` (`bls`, `ap-northeast-2`, PostgreSQL `17.12.0.002`)  
**Deferred Future Platform:** Firebase `bls-essakhel-erp` (`#84408735923`, Spark `$0` — untouched)  
**Authoritative Version:** `2.2.14` (`20214`) — preserved unchanged across all 7 manifests + live `public.app_releases`  
**FINAL PHASE 3 DECISION:** **`NO-GO`**

---

## 1. Staging Infrastructure Blocker
`supabase.list_projects()` confirmed **only ONE Supabase project exists**: `fudwnaokrqdjjuaiarjb` (production).  
No isolated staging Supabase project or database branch is provisioned. Per strict non-negotiable rules, **zero** production migrations, write tests, or synthetic records were applied to production.

### Required Owner Action to Unblock Staging
1. Provision a separate **Supabase Staging Project** (or enable a dedicated isolated database branch) with zero production student/parent/financial data.
2. Seed synthetic test tenants (`test-campus-a`, `test-campus-b`) and synthetic accounts for all 8 roles (`anon`, `student`, `parent`, `teacher`, `accountant`, `admin`, `principal`, `superadmin`).
3. Configure separate staging secrets (`BLS_JWT_SECRET` matching staging Supabase JWT secret, `BLS_PUSH_SECRET`, `BLS_ALLOWED_ORIGIN`).
4. Deploy `bls-auth` and hardened `bls-push` Edge Functions to staging.
5. Apply staging migrations in order:
   - `20261231000003_security_lockdown_definer_and_grants.sql`
   - `20261224000001_strict_rls_and_remove_header_trust.sql` (strict tenant/role RLS)
   - `20261231000002_harden_profile_photos_storage_rls.sql` (private bucket + tenant policies)
   - `20261231000001_complete_realtime_publication.sql` (17 missing tables → 44 published total)

---

## 2. Live Read-Only Security & RLS Audit Matrix (Production `fudwnaokrqdjjuaiarjb`)

| Category | Count | Live RLS Enabled | Live SQL Grants (`anon`/`authenticated`) | Cross-Tenant / Anon Exposure |
| --- | ---: | --- | --- | --- |
| ERP tables (`bls_erp_all`) | 27 | `true` (`forced=false`) | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES` to **both** `anon` & `authenticated` | **YES — `ALL` `qual=true`, `with_check=true` to `{public}`** |
| SaaS tables (`bls_saas_all`) | 4 | `true` (`forced=false`) | Same full DML + `TRUNCATE, TRIGGER, REFERENCES` to **both** | **YES — `ALL` `qual=true`, `with_check=true` to `{public}`** |
| Core LMS tables (`bls_*_policy`) | 17 | `true` (`forced=false`) | Same full DML + `TRUNCATE, TRIGGER, REFERENCES` to **both** | **YES — `{anon,authenticated}` `id <> ''::text`** |
| `device_push_tokens` | 1 | `true` (`forced=false`) | `REFERENCES, TRIGGER, TRUNCATE` to `anon` & `authenticated` | **YES (when claims absent!)** — `COALESCE(claim, tenant_id)` / `COALESCE(claim, user_id)` fail open to `TRUE` |
| `campus_id_counters`, `user_sessions` | 2 | `true` (`forced=false`) | `REFERENCES, TRIGGER, TRUNCATE` to `authenticated` (`0` policies) | DML blocked (default deny); DDL grants should still be revoked |
| **Total `public` Base Tables** | **51** | 51/51 | **48/51 have full anon+auth DML + `TRUNCATE`** | **CRITICAL FAIL** |
| `storage.objects` (`profile-photos`) | 4 policies | Yes | `public=true`, `object_count=0`, `512 KB`, JPEG/PNG/WebP | **YES — ALL 4 policies `{public}` (`SELECT/INSERT/UPDATE/DELETE`)** |

### Live `SECURITY DEFINER` Functions (`11` of `20` functions)
- **ALL 11** return **`checks_jwt = false`** and grant `EXECUTE` to **`PUBLIC`**!
- **9** explicitly grant `EXECUTE` to **`anon, authenticated`**: `authenticate_campus_user`, `collect_fee_payment_atomic`, `get_financial_statements`, `get_student_fee_history`, `increment_tenant_ai_usage`, `post_journal_entry_atomic`, `reset_tenant_data_keep_users`, `reverse_journal_entry_atomic`, `seed_tenant_accounting_defaults`.
- **3** still use `search_path=public` instead of `search_path=""`: `reset_tenant_data_keep_users`, `hard_delete_zero_history_user`, `next_campus_identifier`.
- **Critical Blueprint Created (NOT Applied):** `supabase/migrations/20261231000003_security_lockdown_definer_and_grants.sql`.

---

## 3. JWT & Edge Function Architecture Verification
- **`bls-auth` (`supabase/functions/bls-auth/index.ts`):** Signs `HS256` JWTs (`12h` TTL) with `BLS_JWT_SECRET || SUPABASE_JWT_SECRET`; claims: `aud`, `role: "authenticated"`, `sub`, `tenant_id`, `bls_role`, `school_id`, `student_ids`, `iat`, `exp`. `authenticateCaller()` checks signature, `exp`, `iat`, live active/unarchived status, **`session_revoked_before`**, and **role-change mismatch**.
  - **Gap 1:** `public.app_jwt_*()` helper functions & `public.auth_rate_limits` are NOT deployed on live `public`.
  - **Gap 2:** In-isolate rate limiter resets on cold start.
  - **Gap 3:** `BLS_ALLOWED_ORIGIN` defaults to `*` if unset.
  - **Gap 4 (FIXED locally in Phase 3):** `src/lib/security/serverAuthClient.ts` `changePasswordOnServer()` now supports optional `{ currentPassword, targetUserId, targetTenantId }` matching `bls-auth`'s strict requirement.
- **`bls-push` (`supabase/functions/bls-push/index.ts`):** Fails closed with HTTP `401` without valid `x-bls-push-secret` or HS256 JWT; enforces tenant match, `STAFF_SEND_ROLES`, and relative-URL sanitization. **Deploy pending.**
- **`src/lib/supabase/client.ts`:** Verified `setSupabaseAccessToken(jwt)` attaches `Authorization: Bearer <jwt>` to PostgREST, calls `realtime.setAuth(jwt)`, and tears down old client channels on rotation/logout.

---

## 4. Storage Access Model (`profile-photos`)
- **Verified Live State:** `storage_object_count = 0`, `bucket_is_public = true`, `file_size_limit = 524288`, `allowed_mime_types = image/jpeg,image/png,image/webp`.
- **Recommended Model (Minor Student Photos):** **Private bucket (`public = false`)** + tenant/role RLS ([20261231000002_harden_profile_photos_storage_rls.sql](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/supabase/migrations/20261231000002_harden_profile_photos_storage_rls.sql)) + switch `src/lib/storage/profilePhotoStorage.ts` from `getPublicUrl()` to short-lived `createSignedUrl()`. Because `object_count = 0`, transitioning now has **zero broken existing image references**.

---

## 5. Realtime Publication Table-by-Table Verification
- **27** currently published (`23` `full` + `4` `default(pk)`) + **17** in `20261231000001` (`4` LMS + `11` ERP subscribed + `2` ERP companion `budget_lines`, `fee_structures`) = **44 expected after staging apply**.
- **4** intentionally excluded low-churn tables: `accounting_settings`, `fee_invoice_items`, `fiscal_years`, `payment_allocations`.
- **3** intentionally excluded sensitive/internal tables: `campus_id_counters`, `device_push_tokens`, `user_sessions`.
- **`REPLICA IDENTITY FULL` Review:** Retained on the 17 additions because `supabaseSync.ts` checks `payload.old.tenant_id` on `DELETE` events (all 17 already have `REPLICA IDENTITY FULL` live). Consider switching low-risk append-only audit/log tables only after measuring WAL replication volume.

---

## 6. Two-Browser Staging Test Matrix (9 Scenarios — ALL PENDING STAGING)
| Scenario | Status | Reason |
| --- | --- | --- |
| Student creation (`INSERT`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Student profile update (`UPDATE`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Fee payment (`INSERT`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Attendance update (`UPDATE`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Examination marks update (`UPDATE`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Announcement creation (`INSERT`) | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Accountant dashboard refresh | **NOT RUN (BLOCKED)** | No staging Supabase project |
| Parent / student authorized views | **NOT RUN (BLOCKED)** | No staging Supabase project |
| SuperAdmin tenant updates | **NOT RUN (BLOCKED)** | No staging Supabase project |

---

## 7. Backup Redundancy Recheck (2026-12-31)
- **Copy 1 (`C:\BLS-Secure-Backups\20261231T030455Z\...`):** Exists, SHA-256 `f79dc016f7e1a5241ff88be9ff20649030252ef029f775f16ca850fc40615605`, isolated PG `17.12` UTC restore verified (`60/60` tables, `2,161/2,161` rows, `25/25` digests).
- **Copy 2 (`OneDrive\BLS-Backup-20261231T030455Z\...`):** Matching local SHA-256 (`f79dc016...`), **`ONEDRIVE_RUNNING=False`** — remote cloud upload **UNCONFIRMED**.
- **Copy 3 (Offline USB):** **`USB_COUNT=0`** — **MISSING**.
- **Encryption Key (`C:\BLS-Secure-Keys\...`):** Exists (`KEY_EXISTS=True`, contents never read/printed); password-manager backup unconfirmed.

---

## 8. 12-Condition Production GO/NO-GO Checklist
1. Critical RLS vulnerabilities resolved & verified: **NO (FAIL)**
2. Trusted authentication & tenant claims verified end-to-end: **NO (BLOCKED — not deployed/enabled)**
3. Storage access model enforced: **NO (FAIL — `{public}` active)**
4. Realtime publication changes verified in staging: **NO (BLOCKED)**
5. Real two-browser Realtime tests pass: **NO (BLOCKED)**
6. Cross-tenant access denied at DB level: **NO (FAIL)**
7. Offline sync passes: **PARTIAL (unit tests pass; live staging E2E pending)**
8. Financial integrity tests pass: **YES (unit tests + archived TB `0.0000` variance)**
9. Verified 3-2-1 backup & redundancy completed: **NO (Copy 2 sync unconfirmed, Copy 3 missing)**
10. Full automated regression suite passes: **YES (`tsc 0`, `vitest 52/52 422/422`, `rust 1/1`, `build 0`)**
11. Rollback procedures documented: **YES**
12. Owner approvals obtained: **NO**

**VERDICT: `NO-GO`**
