# BLS ERP — Database Integrity Audit

**Date:** 2026-12-31  
**Live Engine:** Supabase PostgreSQL `17.12` (`fudwnaokrqdjjuaiarjb`, `ap-northeast-2`, `19 MB`)  
**Verified Backup Snapshot:** `20261231T030455Z` (restored in isolated PG 17.12, `25/25` SHA-256 digests matched)

## 1. Schema & Row Count Inventory

| Schema | Tables | Non-Empty Tables | Exact Rows | Notes |
| --- | ---: | ---: | ---: | --- |
| `public` | 51 | 16 | 1,309 | Active application schema (`407` `users`, `219` active `fee_records`) |
| `archive_pre_2027` | 8 | 8 | 595 | Pre-launch historical archive (`344` `fee_records`, Dr/Cr `53,300.0000` == `53,300.0000`, variance `0.0000`) |
| `archive_users_pre_phase1` | 1 | 1 | 257 | Historical user archive snapshot |
| **Total** | **60** | **25** | **2,161** | Verified on both live read-only snapshot and isolated restore |

## 2. Structural Objects (Verified on Isolated Restore)

- Primary keys: **51**
- Foreign keys: **42** (ERP tables have FKs; 19 core LMS tables have **0** FK constraints)
- Unique constraints: **23**
- Check constraints: **552**
- Indexes: **133**
- Functions: **20**
- Triggers: **28**
- RLS policies: **100**
- `auth.users`: **0** (custom `public.users` auth model)
- `supabase_migrations.schema_migrations`: **9** applied rows vs **18** repository migration files

## 3. Realtime Publication Gaps (`supabase_realtime`)

Currently published: **27** tables (23 `REPLICA IDENTITY FULL`, 4 `default(pk)`: `app_releases`, `saas_invoices`, `saas_plans`, `saas_tenants`).

Prepared additive migration: `supabase/migrations/20261231000001_complete_realtime_publication.sql` (**NOT applied to live DB**):
- **4 missing LMS tables:** `admissions`, `contact_inquiries`, `news_items`, `inventory_items`
- **13 missing ERP tables:** `income_entries`, `refunds`, `vendors`, `vendor_payments`, `bank_transactions`, `bank_reconciliations`, `assets`, `depreciation_entries`, `budgets`, `budget_lines`, `fee_structures`, `payroll_items`, `accounting_audit_logs`

## 4. Data Integrity Findings

1. **Orphan Records (Preserved):** 4 rows associated with `eman` and `saim` (`2` `fee_records`, `2` `parent_notifications`) remain untouched pending owner review.
2. **Missing Foreign Keys:** 19 core LMS tables lack database-level FK constraints, increasing risk of orphan creation during direct writes or out-of-order offline sync.
3. **Migration Drift:** Only 9 of 18 local migration files appear in `supabase_migrations.schema_migrations` — reconcile before automating CI migrations.
4. **Trial Balance Integrity:** Archived pre-2027 journal baseline reconciles at `53,300.0000` Debit = `53,300.0000` Credit (`0.0000` variance).

## 5. Phase 3 SQL Grants, RLS & `SECURITY DEFINER` Findings (Live Read-Only 2026-12-31)

- **RLS Enabled vs Forced:** `51/51` `public` base tables have `rls_enabled = true`, `rls_forced = false`.
- **Table Privileges:** **48/51** tables grant `DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE` to **both `anon` and `authenticated`**.
- **Policies:** `31` ERP/SaaS policies grant `ALL` `true` to `{public}`; `17` LMS tables (`68` policies) grant `{anon,authenticated}` `id <> ''::text`; `device_push_tokens_manage_own` **fails open** via `COALESCE(claim, tenant_id)` / `COALESCE(claim, user_id)` when claims are absent; `campus_id_counters` and `user_sessions` have `0` policies (default deny for DML).
- **`SECURITY DEFINER` Functions (`11/20`):** ALL 11 return `checks_jwt = false` and grant `EXECUTE` to `PUBLIC` (`9` also to `anon, authenticated`). `reset_tenant_data_keep_users`, `hard_delete_zero_history_user`, and `next_campus_identifier` still use `search_path=public` instead of `""`.
- **Prepared Remediation Blueprint (NOT Applied):** `supabase/migrations/20261231000003_security_lockdown_definer_and_grants.sql`.
