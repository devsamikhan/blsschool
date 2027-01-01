# BLS ERP — Complete Business Logic Audit

**Date:** 2026-12-31  
**Scope:** Core business rules verified against actual source code and PostgreSQL 17.12 live snapshot.

## 1. Module Business Rules Summary

| Domain | Authoritative File(s) | Core Rules | Status |
| --- | --- | --- | --- |
| Identity & Auth | `src/contexts/AuthContext.tsx`, `src/lib/security/serverAuthClient.ts`, `supabase/functions/bls-auth` | Role/tenant verified via server JWT when online; `setSupabaseAccessToken(jwt)` rotates client and triggers `channelRegistry.rebindAll()`; logout clears JWT and calls `channelRegistry.disposeAll()`. | Verified (note: `91` legacy plaintext passwords & `1` plaintext PIN still exist in live `public.users`). |
| Student Admission | `src/lib/api.ts`, `src/lib/finance/launchConfig.ts` | Mandatory B-Form enforcement; existing-student vs new-admission split (existing records skip admission/annual charges); launch window starts **January 2027**. | Verified |
| Fee & Challans | `src/lib/financeEngine.ts`, `src/lib/finance/launchConfig.ts` | Dual-wallet (Cash/Bank) computation, advance-cycle challan printing with arrears carryover, annual charges decoupled from January monthly cycle. | Verified (note: `launchConfig.ts` outbox purge reads `e.payload` instead of `e.item` — tracked in `REMAINING_RISKS.md`). |
| Double-Entry ERP | `src/lib/accounting/erpService.ts`, `src/components/accounting/useAccountingErp.ts` | `Total Debits === Total Credits` verified on archived pre-2027 baseline (`53,300.0000` Dr == `53,300.0000` Cr, `0.0000` variance). Realtime updates trigger `silentRefresh()` with no skeleton flicker. | Verified |
| Attendance | `src/lib/attendance/*`, `src/pages/admin/QrAttendancePage.tsx`, `src/pages/accountant/TeacherAttendancePage.tsx` | Locked to `Asia/Karachi` (PKT) timezone; gate scanner notify-parent default ON; teacher attendance feeds payroll context. | Verified |
| Exams & Results | `src/pages/principal/PrincipalExamResults.tsx`, `src/pages/parent/ParentDashboard.tsx` | Centralized exam result updates via `EVENTS.EXAM_RESULT_CHANGE` (fixed raw `'exam-results-change'` string in `ParentDashboard.tsx`). | Partially confirmed — `H-08` passing threshold policy (`33%` / `40%` / `50%`) still requires formal school policy confirmation. |
| SaaS Control Plane | `src/pages/superadmin/*`, `src/lib/saas/tenantManager.ts` | Platform-wide `saas_tenants`, `saas_plans`, `saas_invoices`, `app_releases` managed via TanStack Query with shared `saas:global` realtime channel and `EVENTS.SAAS_CHANGE`. | Verified |
| Backup & Recovery | `scripts/backup/*` | Streaming zero-temp-file AES-256-GCM backup (`20261231T030455Z`, `572,349` bytes) verified via isolated PostgreSQL 17.12 restore (`60/60` tables, `2,161/2,161` rows, `25/25` SHA-256 table digests). | Verified |

## 2. Prioritized Pending Logic Decisions

1. **Passing Threshold Policy (`H-08`):** Confirm whether BLS uses `33%`, `40%`, or `50%` across all classes or per wing.
2. **Legacy Orphan Records:** 4 orphan rows (`eman` / `saim`: 2 `fee_records` + 2 `parent_notifications`) preserved intact pending administrative reconciliation.
3. **Outbox Purge Field Bug:** `src/lib/finance/launchConfig.ts` reads `e.payload` instead of `e.item` when scanning queued outbox entries — queued for next minor patch.
4. **Password Change Payload:** `src/lib/security/serverAuthClient.ts` `changePasswordOnServer()` omits `currentPassword` field.
