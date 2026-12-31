# Verified Bugs & Findings Register (Post-Audit Verification)

> Every finding from [LOGIC_PROBLEMS_AND_RISKS.md](./LOGIC_PROBLEMS_AND_RISKS.md) was independently verified against live source code and live Supabase `fudwnaokrqdjjuaiarjb` before editing. Zero false positives were found among Critical/High items investigated.

---

## Classification Summary

| Status | Count | Meaning |
|---|---:|---|
| **CONFIRMED — FIXED** | **27** | Verified in source code and repaired locally with regression tests (see [FIXED_ISSUES.md](./FIXED_ISSUES.md)) |
| **CONFIRMED — CODE FIXED (DEPLOY GATED)** | **1** | `C-01` (`bls-push` auth) fixed locally; requires Supabase secrets before live deploy |
| **CONFIRMED — PARTIALLY MITIGATED** | **1** | `H-08` (respects explicit `entry.standing` override; pass threshold policy awaits business decision) |
| **CONFIRMED — DB MIGRATION / ARCHITECTURE** | **30+** | Tracked in [PENDING_ISSUES.md](./PENDING_ISSUES.md) & [DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md) |
| **FALSE POSITIVE** | **0** | All inspected Critical/High findings were reproduced or directly confirmed in code |
| **NEEDS BUSINESS DECISION** | **8** | Policy decisions intentionally NOT guessed (incl. `33%` vs `40%` vs `50%` passing criteria) |

---

## Critical & High Findings Verification Matrix

| ID | Severity | Classification | Source Evidence | Root Cause | Repair Status |
|---|---|---|---|---|---|
| **C-01** | CRITICAL | CONFIRMED | `supabase/functions/bls-push/index.ts` | Zero auth check on `register`/`unregister`/`send` | **Code Fixed** (deploy gated on secrets) |
| **C-02** | CRITICAL | CONFIRMED | Live `pg_policies` (49/51 permissive) | Multi-tenant isolation relies on client JS; `device_push_tokens` fails open without JWT | **Migration Planned** (Phase 5) |
| **H-01** | HIGH | CONFIRMED | `src/lib/api.ts:591-614` | `assertWriteRoleAllowed()` blocked parent `PATCH` to `parentNotifications` | **Fixed** |
| **H-02** | HIGH | CONFIRMED | `src/lib/api.ts:5074-5112` | `deleteFeeRecord()` checked only `fees.collect`, skipping `fees.waive` on paid/partial vouchers | **Fixed** |
| **H-03** | HIGH | CONFIRMED | `src/lib/reactiveStore.ts:1069-1074` | Pre-launch purge deleted `storageKey` instead of `cacheKey` (`<tenant>:<res>`) | **Fixed** |
| **H-04** | HIGH | CONFIRMED | `src/pages/accountant/AccountantFees.tsx:69, 3549-3615` | Hardcoded `-1` idempotency suffix skipped GL re-posting on 2nd restore cycle | **Fixed** |
| **H-05** | HIGH | CONFIRMED | `src/lib/api.ts:4147-4151, 4215-4220, 4361-4373` | Case-sensitive `'Pending Approval'`/`'Rejected'` check + blind `isAdmin: true` in GL sync | **Fixed** |
| **H-06** | HIGH | CONFIRMED | `src/lib/financeEngine.ts:248`; `AccountantDashboard.tsx:367` | `sanitizeMoney(p.amount)` clamped negative refund entries to `0` in 7-day trend | **Fixed** |
| **H-07** | HIGH | CONFIRMED | `AccountantDashboard.tsx:322-340, 453`; `AccountantReports.tsx:204, 244, 283, 355` | Read raw `f.paid`/`f.balance` instead of `resolveReceivedAmount(f)` | **Fixed** |
| **H-08** | HIGH | CONFIRMED (NEEDS DECISION) | `PrincipalReports.tsx:256-261`; `grading.ts:40-45`; `PrincipalExamResults.tsx` | Conflicting `33%`/`40%`/`50%` thresholds; `PrincipalReports` ignored explicit `entry.standing` | **Partially Fixed** (respects override; policy pending) |
| **H-09** | HIGH | CONFIRMED | `src/pages/shared/TeacherAttendancePage.tsx:540-664, 732-738, 784-787` | Locked register fell through to `createAttendance()`, inserting unlocked duplicate | **Fixed** |
| **H-10** | HIGH | CONFIRMED | `src/pages/admin/AdminQrAttendance.tsx:184-192, 233-237` | Excluded `late` from `qrCount`, per-class `%`, and omitted 100% clamp | **Fixed** |
| **H-11** | HIGH | CONFIRMED | `src/lib/security/serverAuthClient.ts:32-89` | `inMemoryServerJwt` lost on page reload, breaking `VITE_ENABLE_SERVER_AUTH=true` | **Fixed** |
| **H-12** | HIGH | CONFIRMED | `src/components/auth/ForcePasswordChangeModal.tsx:6-7, 73-84` | `changePasswordOnServer()` had zero callers | **Fixed** |
| **H-13** | HIGH | CONFIRMED | `src/lib/DataManager.ts:1009-1068, 1149-1178` | Atomic campus IDs allocated before duplicate check / in-flight lock | **Fixed** |
| **H-14** | HIGH | CONFIRMED | `src/lib/DataManager.ts:1471-1506` | Compensating rollback swallowed errors via `.catch(() => {})` | **Fixed** (explicit error logging; full server rollback still pending) |
| **H-15** | HIGH | CONFIRMED | `src/lib/api.ts:2875-2936` | Passwordless Family Login merged all students sharing a phone without father/CNIC/household match | **Fixed** |
| **H-16** | HIGH | CONFIRMED | `src/lib/notifications/fcmPushService.ts:84-93, 108, 135-143, 164, 215-219, 253-257` | Stale Android account-switch closure, duplicate web listeners, unsafe `//evil.com` redirect | **Fixed** |
| **H-17** | HIGH | CONFIRMED | `src-tauri/src/main.rs:133-159` | `start_lan_discovery` dropped `tenantId` passed by JS | **Fixed** |
| **H-18** | HIGH | CONFIRMED | `src/lib/accounting/erpService.ts` | JE created before sub-ledger insert; `issueFeeInvoice` lacked rollback on JE failure | **Fixed** (insert-first + rollback) |
| **H-19** | HIGH | CONFIRMED | `src/App.tsx:293-300` | `TeacherResultsEntry.tsx` (880 lines) has no route | **Pending** (route/archive decision) |
| **H-20** | HIGH | CONFIRMED | `src/contexts/AuthContext.tsx:639, 647, 720, 725` | Used stale `parsed.role` instead of verified `effectiveParsed.role` | **Fixed** |
| **H-21** | HIGH | CONFIRMED | `src/lib/api.ts:4465-4496` | `saveDailyClosing()` lacked `assertWriteRoleAllowed` + closed-day overwrite guard | **Fixed** |
| **H-22** | HIGH | CONFIRMED | `PayrollAssetsPeriodsPanel.tsx:715` vs `erpService.ts` | `forceAllowDuplicate` flag ignored | **Pending** |
| **H-23** | HIGH | CONFIRMED | `backend_rust/src/routes/mod.rs` | Legacy Rust prototype stubs echo 200/201 without DB persistence | **Pending** (prune/archive) |
| **H-24** | HIGH | CONFIRMED | `AuthContext.tsx:158-183`; `rbacEngine.ts:225-246` | Public constant client session seal forgeable when server auth is disabled | **Pending** (requires `VITE_ENABLE_SERVER_AUTH=true`) |
| **H-25** | HIGH | CONFIRMED | `src-tauri/src/daemons.rs:78-115` | Random UUID pairing secret per PC breaks strict HMAC LAN deltas | **Pending** |
| **H-26** | HIGH | CONFIRMED | `api.ts` vs `erpService.ts` | Operational fee bridge bypasses `1130` AR | **Pending** (accounting design decision) |
| **H-27** | HIGH | CONFIRMED | Live `information_schema.table_constraints` | 0 FKs on core operational tables; 2 orphan `eman`/`saim` students' rows found | **Migration Planned** (Phases 3–4) |
| **H-28** | HIGH | CONFIRMED | `backend/dev.db`, `backend/prisma/dev.db`, `backend/src/seed*.ts` | Legacy SQLite DBs tracked in git; weak seed passwords | **Pending** |

---

## Medium & Low Findings Repaired in This Pass

| ID | Severity | Classification | Repair Status |
|---|---|---|---|
| **M-01** | MEDIUM | CONFIRMED | **Frontend Fixed** (`1150` & `2140` added to `DEFAULT_COA_SPECS`, 21→23); DB seed migration planned (Phase 1) |
| **M-03** | MEDIUM | CONFIRMED | **Fixed** (`agentPolicyEngine.ts` reads tenant-scoped outbox key first) |
| **M-04** | MEDIUM | CONFIRMED | **Fixed** (`reactiveStore.mutateBatch` propagates ops to `tauriP2PEngine.recordLocalMutation`) |
| **M-05** | MEDIUM | CONFIRMED | **Fixed** (`src-tauri/src/reports.rs` `ACTIVE_FEE_RECORD_PREDICATE` + Rust unit test PASS) |
| **M-07** | MEDIUM | CONFIRMED | **Fixed** (`erpService.ts` fallback recon status `'draft'` instead of `'discrepancy'`) |
| **M-13** | MEDIUM | CONFIRMED | **Fixed** (`todayPktYmd()` in `qrAttendanceEngine.ts` & `teacherAttendanceEngine.ts`) |
| **M-14** | MEDIUM | CONFIRMED | **Fixed** (`PrincipalExamResults.tsx` filters `approvalStatus === 'approved'` & dedupes by date) |
| **M-15** | MEDIUM | CONFIRMED | **Fixed** (`exitSettlementLockRef` + `hasActiveExitSlc` in `AccountantFees.tsx`) |
| **M-28** | MEDIUM | CONFIRMED | **Fixed** (`generateAtomicVoucherNo` prefix union extended) |
| **LOW — Teacher QR collision** | LOW | CONFIRMED | **Fixed** (`duplicateKeys` & `collisionsByKey` tracked in `teacherAttendanceEngine.ts`) |
| **LOW — `grading.ts` note** | LOW | OBSERVED | `calculateExamSummary` sums finite `obtainedMarks` even when `totalMarks <= 0` — covered/documented in `src/test/grading_engine.test.ts` |
