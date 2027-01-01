# BLS ERP — Real-Time Implementation Report

**Date:** 2026-12-31 (Updated in Phase 2 Validation)

## 1. New Core Modules Created

| File | Purpose |
| --- | --- |
| `src/lib/realtime/types.ts` | Shared types (`RealtimeConnectionState`, `RealtimeStatusSnapshot`, `ChannelSubscriptionRequest`) |
| `src/lib/realtime/connectionMonitor.ts` | Authoritative connection state machine, `beginSyncOp()`, `recordSyncSuccess()`, `recordSyncError()`, `formatLastSyncedLabel()`, `resetForTest()` |
| `src/lib/realtime/channelRegistry.ts` | Reference-counted shared Supabase Realtime channel manager with `ownerClient` tracking, `connecting` guard, jittered backoff, debounce, `rebindAll()`, and `disposeAll()` |
| `src/lib/realtime/index.ts` | Barrel export |
| `supabase/migrations/20261231000001_complete_realtime_publication.sql` | Additive idempotent migration for **4 missing LMS + 13 missing ERP = 17 tables** (**prepared only — NOT applied to live DB**) |
| `supabase/migrations/20261231000002_harden_profile_photos_storage_rls.sql` | Prepared Storage RLS blueprint replacing `{public}` grants on `profile-photos` (**prepared only — NOT applied to live DB**) |
| `src/test/realtime_engine.test.ts` | 10 unit/integration tests covering connection honesty, ref-counting, owner-client rotation, logout teardown, hook stability, tenant isolation, multi-user idempotency, and targeted store subscriptions |

## 2. Exact Reconciliation of `supabase_realtime` Publication (51 Live `public` Base Tables)

Verified directly against live `pg_publication_tables` and `pg_class.relreplident` on `fudwnaokrqdjjuaiarjb` (2026-12-31):

| Category | Count | Exact Tables |
| --- | ---: | --- |
| **Already published (`supabase_realtime`)** | **27** | 23 `REPLICA IDENTITY FULL`: `accounting_periods`, `activity_logs`, `announcements`, `attendance_records`, `bank_accounts`, `chart_of_accounts`, `classes`, `daily_closings`, `exam_results`, `expense_entries`, `expenses`, `fee_invoices`, `fee_records`, `homework`, `journal_entries`, `journal_lines`, `parent_notifications`, `payments`, `payroll_runs`, `submissions`, `teacher_classes`, `users`, `vendor_bills` + 4 `default(pk)`: `app_releases`, `saas_invoices`, `saas_plans`, `saas_tenants` |
| **Missing LMS tables (in `20261231000001`)** | **4** | `admissions`, `contact_inquiries`, `news_items`, `inventory_items` (all already subscribed by `RESOURCE_TO_TABLE`, all have `tenant_id` and `REPLICA IDENTITY FULL`) |
| **Missing ERP tables subscribed by `erpService.ts` (in `20261231000001`)** | **11** | `income_entries`, `refunds`, `vendors`, `vendor_payments`, `bank_transactions`, `bank_reconciliations`, `payroll_items`, `assets`, `depreciation_entries`, `budgets`, `accounting_audit_logs` (all have `tenant_id` and `REPLICA IDENTITY FULL`) |
| **Extra ERP tables in `20261231000001` NOT yet in `erpService.ts` `REALTIME_TABLES`** | **2** | `budget_lines`, `fee_structures` (both have `tenant_id` and `REPLICA IDENTITY FULL`) |
| **Excluded low-churn ERP config/line tables** | **4** | `accounting_settings`, `fee_invoice_items`, `fiscal_years`, `payment_allocations` (not in migration and not subscribed) |
| **Excluded sensitive/internal tables (DO NOT publish)** | **3** | `campus_id_counters`, `device_push_tokens`, `user_sessions` (`default(pk)`, must remain unpublished) |
| **TOTAL `public` BASE TABLES** | **51** | `27 + 4 + 11 + 2 + 4 + 3 = 51` (ZERO duplicates, ZERO unsupported tables) |

### Why Earlier Audit Mentioned "8 ERP" vs "13 ERP"
- The **initial narrative summary** only enumerated 8 headline ERP tables by name (`income_entries`, `refunds`, `vendors`, `vendor_payments`, `bank_transactions`, `bank_reconciliations`, `assets`, `budgets` — omitting `depreciation_entries`, `payroll_items`, `accounting_audit_logs`, `budget_lines`, `fee_structures` from prose).
- The **actual SQL migration (`20261231000001`)** adds all **13** missing ERP tables (`11` subscribed by `erpService.ts` + `2` companion tables `budget_lines`, `fee_structures`) plus the **4** missing LMS tables = **17 total**.
- All **17** tables already exist in `public`, already have `tenant_id`, and already have `REPLICA IDENTITY FULL` (so the `ALTER TABLE ... REPLICA IDENTITY FULL` statement is a safe no-op).
- **Phase 3 `REPLICA IDENTITY FULL` Review:** Retained for all 17 additions because `supabaseSync.ts` checks `payload.old.tenant_id` on `DELETE` events to preserve multi-tenant isolation. No duplicate entries or unsupported tables exist. Expected post-staging count: `27 + 17 = 44` published tables (`4` low-churn + `3` sensitive/internal remain excluded).

## 3. Staging Validation & Rollback Procedure (`20261231000001`)
1. **Staging Apply:** Run `supabase/migrations/20261231000001_complete_realtime_publication.sql` on a non-production Supabase branch/project first.
2. **Verify:** Confirm `SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public';` increases from `27` to `44` with zero errors.
3. **Rollback:** `ALTER PUBLICATION supabase_realtime DROP TABLE public.<table_name>;` for each of the 17 tables (pure metadata operation, zero data loss).

## 4. Modified Application Files (Phase 1 — Preserved Intact)
- `src/lib/supabase/client.ts`, `src/lib/supabase/supabaseSync.ts`, `src/lib/events.ts`, `src/lib/reactiveStore.ts`, `src/lib/accounting/erpService.ts`, `src/lib/p2p/tauriP2P.ts`
- `src/components/accounting/useAccountingErp.ts`, `src/components/common/SyncStatus.tsx`, `src/components/layout/Header.tsx`
- `src/pages/accountant/{AccountantErpHub,AccountantDashboard}.tsx`, `src/pages/admin/AdminSettings.tsx`, `src/pages/principal/PrincipalExamResults.tsx`, `src/pages/student/{StudentFees,StudentHomeworkDetail}.tsx`, `src/pages/teacher/TeacherHomeworkDetail.tsx`, `src/pages/parent/ParentDashboard.tsx`, `src/pages/superadmin/{SuperAdminDashboard,SuperAdminTenants,SuperAdminPlans,SuperAdminReleases}.tsx`
- `src/contexts/AuthContext.tsx`

## 5. Live Two-Browser Staging Test Status
- **BLOCKER:** `supabase.list_projects()` shows only **one** project (`fudwnaokrqdjjuaiarjb`, production). There is no isolated staging project, and `.env` does not enable `VITE_ENABLE_SERVER_AUTH=true`.
- **Policy Compliance:** No test writes (`INSERT`/`UPDATE`) were executed against production data. Live two-browser WebSocket E2E tests are **PENDING** provisioning of a staging project/branch or an explicitly authorized test-tenant window.
