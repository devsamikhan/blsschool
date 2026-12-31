# Database Migration Plan (Controlled & Reversible — NOT Auto-Applied)

> **Target Project:** Supabase PostgreSQL `fudwnaokrqdjjuaiarjb` (`bls`, `ap-northeast-2`)  
> **Safety Status:** **PLAN ONLY** — Zero schema or data mutations were applied to live production during the controlled repair pass.  
> **Baseline Audited (Read-Only, 2026-12-31):** 51 public base tables (all `rowsecurity = true`), 197 constraints (`54` PK, `42` FK inside ERP/SaaS only, `101` UNIQUE), 20 functions (`11` `SECURITY DEFINER`), 34 triggers, 100 RLS policies (`49/51` permissive; `campus_id_counters` and `user_sessions` deny-all).

---

## Live Data Integrity Baseline (Read-Only, 2026-12-31)

| Check | Live Count | Details |
|---|---:|---|
| `orphan_fee_student` | **2** | `feeRecords-03741a1a-699a-45b1-880e-03e157f3b2f5` (`users-851f8c3f-2002-46a1-ba22-0cd3a9ea3871`, `"eman"`, Jan 2027 pending Rs 2,500) and `feeRecords-1fce2dfe-1c99-4771-acbe-30a701f23771` (`users-3a04dc09-243d-4c0b-bec0-f9addd54cdd5`, `"saim"`, Jan 2027 pending Rs 2,500) |
| `orphan_notif_student` | **2** | `parentNotifications-1b0276cf-1147-4117-a72d-7f3550bd0e59` (`"eman"`) and `parentNotifications-bb5476b0-ae48-4dc1-81da-b80330cf0a10` (`"saim"`), both created `2026-12-30 21:04:27+00` |
| `orphan_student_class` | **0** | Clean |
| `dup_fee_month_type` | **0** | Clean |
| `dup_user_reg_no` | **0** | Clean |
| `dup_user_school_id` | **0** | Clean |

> Live row counts at audit time: `users: 407`, `classes: 10`, `fee_records: 219`, `parent_notifications: 222`, `attendance_records: 2`, `activity_logs: 263`, `accounting_audit_logs: 13`, `chart_of_accounts: 42` (21 per campus × 2 tenants), `accounting_periods: 24`, `fiscal_years: 2`, `bank_accounts: 2`, `app_releases: 75`, ERP transactional tables: `0`.

---

## Phased Rollout Order

Execute migrations **one phase at a time** on a staging branch or with Point-in-Time Recovery (PITR) verified first.

### Phase 0 — `bls-push` Edge Function Secrets & Deploy (`C-01`)
The Edge Function code in [index.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/supabase/functions/bls-push/index.ts) is now **fail-closed** and has **NOT** been deployed yet so live push dispatch does not break before secrets are configured.

1. Set secrets in Supabase Dashboard → Edge Functions → Secrets:
   - `BLS_PUSH_SECRET`: random 32+ byte secret (shared only with trusted backend callers sending `x-bls-push-secret`)
   - `BLS_JWT_SECRET`: exact Supabase JWT signing secret (matching `bls-auth` so HS256 Bearer tokens verify natively; falls back to `SUPABASE_JWT_SECRET` if set)
2. Deploy `supabase/functions/bls-push`.
3. Smoke-test:
   - Unauthenticated `POST /bls-push` → must return **401**.
   - Valid staff Bearer JWT for own `tenant_id` → **200**.
   - Staff Bearer JWT targeting another `tenant_id` → **403**.
   - Trusted caller with `x-bls-push-secret` → **200**.
   - **Rollback:** Redeploy previous Edge Function bundle (only temporarily if an emergency outage occurs).

---

### Phase 1 — Default COA Payroll Clearing Accounts (`M-01`)
Frontend default COA in [ledgerEngine.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/accounting/ledgerEngine.ts) now seeds **23** accounts (adding `1150` and `2140`). Live `chart_of_accounts` still has 21 heads per tenant (42 rows total).

**Additive Forward Migration (`seed_tenant_accounting_defaults` + existing tenants):**
```sql
-- 1. Backfill 1150 & 2140 for all existing tenants (idempotent)
INSERT INTO public.chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, is_system, description)
SELECT 'coa-' || t.tenant_id || '-1150', t.tenant_id, '1150', 'Staff Salary Advances', 'asset', 'debit', true, 'Recoverable salary advances issued to staff'
FROM (SELECT DISTINCT tenant_id FROM public.chart_of_accounts) t
ON CONFLICT (tenant_id, code) DO NOTHING;

INSERT INTO public.chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, is_system, description)
SELECT 'coa-' || t.tenant_id || '-2140', t.tenant_id, '2140', 'Payroll Deductions Clearing', 'liability', 'credit', true, 'Insurance, tax & other payroll deductions clearing'
FROM (SELECT DISTINCT tenant_id FROM public.chart_of_accounts) t
ON CONFLICT (tenant_id, code) DO NOTHING;

-- 2. Update public.seed_tenant_accounting_defaults(p_tenant_id) in
--    supabase/migrations/20261203000002_accounting_erp_rpcs.sql to include 1150 & 2140
--    inside the INSERT INTO public.chart_of_accounts VALUES list.
```

**Verification:** `SELECT tenant_id, count(*) FROM public.chart_of_accounts GROUP BY tenant_id;` → `23` per tenant.  
**Rollback:** Only safe while zero `journal_lines` reference `1150`/`2140`: `DELETE FROM public.chart_of_accounts WHERE code IN ('1150', '2140') AND NOT EXISTS (SELECT 1 FROM public.journal_lines jl WHERE jl.account_id = chart_of_accounts.id);`

---

### Phase 2 — Historical Payroll Breakdown Snapshot (`M-02`)
`public.payroll_items` ([20261203000001_accounting_erp_schema.sql](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/supabase/migrations/20261203000001_accounting_erp_schema.sql#L376-L389)) currently stores only aggregate `allowances` and `deductions`, so re-editing attendance retroactively changes rendered pay slips.

**Additive Forward Migration:**
```sql
ALTER TABLE public.payroll_items
  ADD COLUMN IF NOT EXISTS best_teacher_allowance numeric(19,4) NOT NULL DEFAULT 0 CHECK (best_teacher_allowance >= 0),
  ADD COLUMN IF NOT EXISTS other_allowance numeric(19,4) NOT NULL DEFAULT 0 CHECK (other_allowance >= 0),
  ADD COLUMN IF NOT EXISTS total_leaves integer NOT NULL DEFAULT 0 CHECK (total_leaves >= 0),
  ADD COLUMN IF NOT EXISTS free_leaves integer NOT NULL DEFAULT 1 CHECK (free_leaves >= 0),
  ADD COLUMN IF NOT EXISTS chargeable_leaves integer NOT NULL DEFAULT 0 CHECK (chargeable_leaves >= 0),
  ADD COLUMN IF NOT EXISTS leave_deduction numeric(19,4) NOT NULL DEFAULT 0 CHECK (leave_deduction >= 0),
  ADD COLUMN IF NOT EXISTS insurance_deduction numeric(19,4) NOT NULL DEFAULT 0 CHECK (insurance_deduction >= 0),
  ADD COLUMN IF NOT EXISTS other_deduction numeric(19,4) NOT NULL DEFAULT 0 CHECK (other_deduction >= 0);
```
**Rollback:** `ALTER TABLE public.payroll_items DROP COLUMN IF EXISTS ...;` (purely additive columns; existing reads remain safe).

---

### Phase 3 — Orphan Record Remediation (`eman` & `saim`) — Pre-FK Prerequisite
Before adding foreign keys on core operational tables (`H-27`), the 4 orphaned rows (2 students × 1 fee + 1 notification) must be reviewed and either quarantined/archived or re-linked to restored student rows by school administration.

**Read-Only Inspection Query:**
```sql
SELECT id, student_id, student_name, month, year, status, total_fee, paid, balance
FROM public.fee_records
WHERE id IN (
  'feeRecords-03741a1a-699a-45b1-880e-03e157f3b2f5',
  'feeRecords-1fce2dfe-1c99-4771-acbe-30a701f23771'
);

SELECT id, student_id, title, created_at
FROM public.parent_notifications
WHERE id IN (
  'parentNotifications-1b0276cf-1147-4117-a72d-7f3550bd0e59',
  'parentNotifications-bb5476b0-ae48-4dc1-81da-b80330cf0a10'
);
```
**Recommended Action (Requires Explicit Admin Approval):**
1. Export those 4 rows to a dated JSON/CSV archive backup.
2. Confirm with school staff whether `"eman"` and `"saim"` were deleted test admissions (soft-mark `fee_records` as deleted or delete both orphaned records only after backup).
3. Re-run orphan check — require `0` rows across `orphan_fee_student`, `orphan_notif_student`, and `orphan_student_class`.

---

### Phase 4 — Core Operational Foreign Keys (`H-27`)
Once Phase 3 confirms zero orphans, add **`NOT VALID`** foreign keys first (zero table-lock downtime), then validate separately:

```sql
-- Example pattern (apply only after Phase 3 = 0 orphans and offline sync ordering verified!)
ALTER TABLE public.fee_records
  ADD CONSTRAINT fk_fee_records_student_id
  FOREIGN KEY (student_id) REFERENCES public.users(id) ON DELETE RESTRICT NOT VALID;

ALTER TABLE public.parent_notifications
  ADD CONSTRAINT fk_parent_notifications_student_id
  FOREIGN KEY (student_id) REFERENCES public.users(id) ON DELETE CASCADE NOT VALID;

ALTER TABLE public.attendance_records
  ADD CONSTRAINT fk_attendance_records_class_id
  FOREIGN KEY (class_id) REFERENCES public.classes(id) ON DELETE RESTRICT NOT VALID;

-- Validate during low-traffic window
ALTER TABLE public.fee_records VALIDATE CONSTRAINT fk_fee_records_student_id;
ALTER TABLE public.parent_notifications VALIDATE CONSTRAINT fk_parent_notifications_student_id;
ALTER TABLE public.attendance_records VALIDATE CONSTRAINT fk_attendance_records_class_id;
```
> **Sync Caution:** Offline-first clients sync tables sequentially (`supabaseSync.ts`). Ensure `users` and `classes` always flush before `fee_records`, `attendance_records`, and `parent_notifications`, otherwise strict FKs can reject out-of-order upserts.  
> **Rollback:** `ALTER TABLE public.<table> DROP CONSTRAINT IF EXISTS <fk_name>;`

---

### Phase 5 — Strict JWT-Backed RLS Cutover (`C-02`)
An existing guarded migration already exists in the repository: [20261224000001_strict_rls_and_remove_header_trust.sql](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/supabase/migrations/20261224000001_strict_rls_and_remove_header_trust.sql).

**Mandatory Pre-Flight Order (Zero Lockout):**
1. Confirm `bls-auth` and `bls-activation` Edge Functions are deployed with `BLS_JWT_SECRET` matching Supabase JWT signing secret.
2. Ship client release with `VITE_ENABLE_SERVER_AUTH=true` (now safe across page reloads thanks to **H-11** `sessionStorage` JWT persistence and **H-12** `changePasswordOnServer` wiring).
3. Verify in Supabase logs that **100%** of active desktop and Android devices send `Authorization: Bearer <verified JWT>` (zero anon reads/writes except intentionally public forms/version checks).
4. Execute in staging branch first, then production with PITR ready:
   ```sql
   BEGIN;
   SET LOCAL app.confirm_strict_rls_cutover = 'YES_ALL_CLIENTS_ON_JWT';
   -- Run 20261224000001_strict_rls_and_remove_header_trust.sql
   COMMIT;
   ```
5. Smoke-test all 7 roles (`superadmin`, `admin`, `principal`, `vice_principal`, `accountant`, `teacher`, `parent`/`student`) plus `anon`.
6. Also tighten `device_push_tokens` RLS (`COALESCE(jwt->>'tenant_id', tenant_id)` fails open when JWT is absent) to require `auth.jwt()->>'tenant_id' = tenant_id`.
7. **Rollback:** Restore previous policies from `20261206000001_user_security_rbac_hardening.sql` / `20261203000001_accounting_erp_schema.sql` only temporarily while completing client upgrades.
