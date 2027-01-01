# BLS ERP — Isolated Staging Runbook

**NEVER run these steps against production (`fudwnaokrqdjjuaiarjb`).**

## 1. Provision Staging
1. Create a fresh **Supabase Staging Project** (or isolated branch) with zero production data.
2. Configure staging Edge Function secrets (never commit values):
   - `BLS_JWT_SECRET` (must match staging Supabase JWT secret)
   - `BLS_PUSH_SECRET` (strong random secret)
   - `BLS_ALLOWED_ORIGIN` (comma-separated exact origins, e.g. `https://staging.example.com,http://localhost:8080`)
3. Deploy `bls-auth` and `bls-push` to staging.

## 2. Migration Execution Order
1. `supabase/migrations/20261231000003_security_lockdown_definer_and_grants.sql`
2. `supabase/migrations/20261224000001_strict_rls_and_remove_header_trust.sql`
3. `supabase/migrations/20261231000002_harden_profile_photos_storage_rls.sql` (uncomment `UPDATE storage.buckets SET public = false` and set `VITE_PROFILE_PHOTOS_PRIVATE=true` in staging client)
4. `supabase/migrations/20261231000001_complete_realtime_publication.sql` (`27 → 44` published tables)

## 3. Seed & Verify Security
1. Run `scripts/staging/seed-synthetic-staging.sql`.
2. Run `scripts/staging/verify-rls-matrix.sql` and confirm:
   - Query 1 returns `0` rows (no `TRUNCATE`/`TRIGGER`/`REFERENCES`).
   - Query 2 returns `0` rows (no `PUBLIC`/`anon` `SECURITY DEFINER` execute).
   - Query 3 returns `44`.
   - Query 4 returns `0` (fail-closed `device_push_tokens`).
   - Query 5 returns **only** `syn-pt-a`.
   - Query 6 returns `0` rows (no `{public}` storage policies).

## 4. Two-Browser Live Realtime Test (9 Scenarios)
Open **Browser A** (`test-campus-a` Admin/Accountant/Teacher) and **Browser B** (`test-campus-a` second user + `test-campus-b` isolation tab):
1. Student `INSERT`
2. Student `UPDATE`
3. Fee payment `INSERT`
4. Attendance `UPDATE`
5. Exam marks `UPDATE`
6. Announcement `INSERT`
7. Accountant dashboard live refresh (no skeleton flash)
8. Parent / student authorized view update
9. SuperAdmin tenant update (`saas:global`)

Verify for each: DB write succeeds, authorized tab updates with zero page reload, `test-campus-b` receives **nothing**, zero duplicate events, and reconnect recovers after toggling offline/online.

## 5. Rollback
- Realtime publication: `ALTER PUBLICATION supabase_realtime DROP TABLE public.<table_name>;`
- Storage policies: restore `20261225000004_profile_photos_storage_bucket.sql` only in emergency staging recovery.
- Full DB rollback: restore from encrypted backup `20261231T030455Z` into isolated recovery cluster first.
