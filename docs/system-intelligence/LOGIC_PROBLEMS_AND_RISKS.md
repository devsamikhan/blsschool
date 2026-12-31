# Logic Problems, Security Issues, Risks & Gaps Register

> **POST-REPAIR CROSS-LINK (2026-12-31):** This file preserves the original read-only discovery baseline. For verified classifications, applied repairs, deferred items, and migration plans, see [VERIFIED_BUGS.md](./VERIFIED_BUGS.md), [FIXED_ISSUES.md](./FIXED_ISSUES.md), [PENDING_ISSUES.md](./PENDING_ISSUES.md), and [DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md).

> **STRICT READ-ONLY REPORT:** Zero fixes applied in this phase. Every finding below cites verified source file paths, line numbers, symbols, classification, and severity.

---

## 1. CRITICAL Severity

| ID | Classification | Area | Evidence (`file:line`) | Issue & Impact |
|---|---|---|---|---|
| **C-01** | `ARCHITECTURAL RISK` | Edge Push Security | `supabase/functions/bls-push/index.ts:6, 133-367` | **`bls-push` is completely unauthenticated.** Neither JWT, `Authorization`, nor `x-bls-push-secret` (listed in CORS, never read) is checked on `register`, `unregister`, or `send`. Any caller with a `tenantId` can hijack push tokens or spam urgent parent notifications. |
| **C-02** | `ARCHITECTURAL RISK` | Database RLS | Live `pg_policies` (49/51 tables) | **Permissive RLS across 49 of 51 tables:** 27 ERP tables + 4 SaaS tables use `qual=true` for `{public}`; 18 core operational tables use `qual=(id <> '')` for `{anon,authenticated}`; `device_push_tokens` uses `COALESCE(jwt->>'tenant_id', tenant_id)` (fails open without JWT). Multi-tenant isolation relies on client JS, not DB RLS. |

---

## 2. HIGH Severity — Verified Bugs & Major Risks

| ID | Classification | Area | Evidence (`file:line`) | Issue & Impact |
|---|---|---|---|---|
| **H-01** | `VERIFIED BUG` | Parent Notifications | `src/lib/api.ts:5017-5030` | `markParentNotificationRead` always fails for parents: `assertWriteRoleAllowed()` (`api.ts:579-610`) unconditionally rejects parent mutations to `parentNotifications`. |
| **H-02** | `VERIFIED BUG` | Fee Security | `src/lib/api.ts:4961-4980` | `deleteFeeRecord` checks only `fees.collect`, bypassing `fees.waive` and paid-voucher protection enforced by `updateFeeRecord()` (`api.ts:3678`). |
| **H-03** | `VERIFIED BUG` | Pre-Launch Purge | `src/lib/reactiveStore.ts:1138-1142` | Purge deletes `storageKey` (`bls_device_<tenant>_<res>`) from maps keyed by `cacheKey` (`<tenant>:<res>`). Stale in-memory financial records survive purge. |
| **H-04** | `VERIFIED BUG` | GL Restore Idempotency | `src/pages/accountant/AccountantFees.tsx:3433, 3447` | Hardcodes `-1` suffix on `op-fee-restore-*` idempotency keys. On a 2nd delete→restore cycle, GL re-posting is silently skipped. |
| **H-05** | `VERIFIED BUG` | ERP Expense Approval Bypass | `src/lib/api.ts:4075, 4140, 4287-4293` | `syncOperationsToErpGl` passes `isAdmin: true` and checks case-sensitive `'Pending Approval'` / `'Rejected'`. Lowercase `'pending approval'` rows post straight to GL as approved. |
| **H-06** | `VERIFIED BUG` | Dashboard Refunds | `src/pages/accountant/AccountantDashboard.tsx:369-377` | 7-day cashflow chart applies `sanitizeMoney(p.amount)`, clamping negative refund entries to `0` and overstating inflows. |
| **H-07** | `VERIFIED BUG` | Stale Fee Totals | `AccountantDashboard.tsx:349`; `AccountantReports.tsx:191-205, 224` | Reads raw `f.paid`/`f.balance` instead of `resolveReceivedAmount(f)`, drifting from `reconcileFeeTotals` and `AccountantStudentLedger`. |
| **H-08** | `VERIFIED BUG` | Grading Standing Drift | `grading.ts:40-45` vs `PrincipalExamResults.tsx:378, 422, 790, 1065, 1733` vs `PrincipalReports.tsx:256` | `grading.ts` uses `50/33` (`PROMOTED`/`PROBATION`/`HELD`); `PrincipalExamResults` hardcodes `40` (`PROMOTED`/`HELD`); `PrincipalReports` counts `standing === 'PROMOTED' \|\| pct >= 40` (ignoring explicit `HELD` override!). |
| **H-09** | `VERIFIED BUG` | Teacher Attendance Lock Bypass | `src/pages/shared/TeacherAttendancePage.tsx:565-577, 611-623` | When an existing register has `isLocked === true`, UI falls through to `createAttendance(...)`, silently inserting a duplicate unlocked record for the same date. |
| **H-10** | `VERIFIED BUG` | Attendance % Formula Drift | `AdminQrAttendance.tsx:186-189, 232` | Excludes `late` from `qrCount` and attendance `%` (and omits 100% clamp), contradicting every other module (`present + late`). |
| **H-11** | `VERIFIED BUG` | Server Auth Reload Bug | `src/lib/security/serverAuthClient.ts:32`; `AuthContext.tsx:529-539` | `inMemoryServerJwt` resets to `null` on every reload, forcing logout when `VITE_ENABLE_SERVER_AUTH=true`. |
| **H-12** | `VERIFIED BUG` | Server Password Sync | `src/components/auth/ForcePasswordChangeModal.tsx:5, 71` | `changePasswordOnServer` has **zero callers** across `src/`, desyncing server password changes when `bls-auth` is enabled. |
| **H-13** | `VERIFIED BUG` | Atomic ID Counter Burn | `src/lib/DataManager.ts:1013-1035` | Allocates server `student_reg`/`school_id_student` *before* in-flight lock (`:1059`) and duplicate rejection (`:1065`), permanently burning sequence numbers. |
| **H-14** | `VERIFIED BUG` | Silent Orphan Rollback | `src/lib/DataManager.ts:1466-1477` | Compensating rollback calls permission-gated `deleteUser` with `.catch(() => {})`; fails silently for actors lacking `users.archive`. |
| **H-15** | `VERIFIED BUG` | Family Login Phone Leakage | `src/lib/api.ts:2843-2915` | Passwordless Family Login merges *all* active students sharing a phone number into `studentIds` without verifying `fatherName`/`fatherCnic`/`householdId`. |
| **H-16** | `VERIFIED BUG` | Android FCM Closure & Redirect | `src/lib/notifications/fcmPushService.ts:122-154` | Account switch on Android binds device push token to the *first* logged-in user (stale closure); `url.startsWith('/')` allows protocol-relative `//evil.com`. |
| **H-17** | `VERIFIED BUG` | Tauri `tenantId` Drop | `src/lib/p2p/tauriP2P.ts:223-228` vs `src-tauri/src/main.rs:133-139` | JS passes `tenantId` to `start_lan_discovery`, Rust command ignores it (no tenant isolation at UDP daemon layer). |
| **H-18** | `VERIFIED BUG` | Non-Atomic ERP JE Writes | `erpService.ts:1315-1335, 2868-2898, 3002-3047, 3635-3677, 3945-3981` | `createVendorBill`, `payVendorBill`, `runMonthlyPayroll`, `postAssetDepreciation` post JEs *before* inserting sub-ledger rows (can leave orphaned irreversible JEs). `issueFeeInvoice` has no rollback on JE fail. |
| **H-19** | `VERIFIED BUG` | Unrouted Marks Entry | `src/App.tsx:293-300` | `TeacherResultsEntry.tsx` (880 lines) has no route — teachers cannot enter exam marks. |
| **H-20** | `VERIFIED BUG` | AuthContext Stale Role | `src/contexts/AuthContext.tsx:639, 647, 720` | Uses `parsed.role` instead of server-verified `effectiveParsed.role` after JWT check. |
| **H-21** | `VERIFIED BUG` | Missing Auth Guard | `src/lib/api.ts:4381` | `saveDailyClosing` lacks `assertWriteRoleAllowed` and overwrite guard on closed days. |
| **H-22** | `VERIFIED BUG` | Dead Duplicate Payroll Flow | `PayrollAssetsPeriodsPanel.tsx:715` vs `erpService.ts:3580-3601` | `forceAllowDuplicate` flag is ignored; `runMonthlyPayroll` unconditionally throws. |
| **H-23** | `VERIFIED BUG` | Legacy Rust Prototype Stubs | `backend_rust/src/routes/mod.rs:483-552, 629-684` | `POST`/`PATCH` echo `201`/`200` without writing to SQLite; Socket.IO layer has zero auth. |
| **H-24** | `ARCHITECTURAL RISK` | Unkeyed Session Seal | `AuthContext.tsx:158-183`; `rbacEngine.ts:225-246` | Public constant `'bls-school-auth-seal-v1'` FNV-like hash is trivially forgeable via DevTools when server auth is off. |
| **H-25** | `ARCHITECTURAL RISK` | LAN Pairing Secret Random UUID | `src-tauri/src/daemons.rs:78-115` | Without `BLS_LAN_PAIRING_SECRET`, each PC creates a different UUID secret while strict HMAC is default ON → cross-PC deltas silently fail. |
| **H-26** | `ARCHITECTURAL RISK` | Operational vs Accrual AR Split | `api.ts:3939` vs `erpService.ts:1220` | Operational fee bridge bypasses `1130` AR; `AccountantErpHub.tsx:450-462` masks zero GL `1130` with operational pending dues. |
| **H-27** | `ARCHITECTURAL RISK` | Zero DB FKs on Core Tables | Live `information_schema.table_constraints` | All 42 FKs are inside ERP/SaaS tables. `users`, `classes`, `fee_records`, `attendance_records`, `exam_results`, `homework`, `submissions` have zero DB-level FK integrity. |
| **H-28** | `ARCHITECTURAL RISK` | Git-Tracked SQLite DB + Weak Seeds | `backend/dev.db`, `backend/prisma/dev.db`, `backend/src/seed*.ts` | Legacy SQLite DB files are tracked in git; seed/test scripts contain hardcoded weak default passwords. |

---

## 3. MEDIUM Severity

| ID | Classification | Area | Evidence (`file:line`) | Issue |
|---|---|---|---|---|
| **M-01** | `VERIFIED BUG` | Default COA Payroll Mis-Post | `erpService.ts:3605-3612` | Missing `1150`/`1200`/`2140`/`2150` accounts cause `advanceRecovery` to stick in `2110` and `deductions` to pollute `2130` Vendor AP! |
| **M-02** | `VERIFIED BUG` | Retroactive Pay Slip Mutation | `erpTypes.ts:372-385`; `PayrollAssetsPeriodsPanel.tsx:525-560` | Posted `PayrollItem` omits `leaveDeduction` breakdown; editing attendance retroactively alters displayed posted pay slips. |
| **M-03** | `VERIFIED BUG` | `NET-01..05` Outbox Key Bug | `agentPolicyEngine.ts:1106` | Reads legacy `bls_supabase_outbox_v1` instead of `bls_supabase_outbox_v1_${tenantId}` (always reports 0 queued). |
| **M-04** | `VERIFIED BUG` | `mutateBatch` Skips LAN P2P | `reactiveStore.ts:900-1000` | Bulk mutations never invoke `tauriP2PEngine.recordLocalMutation(...)`. |
| **M-05** | `VERIFIED BUG` | Rust SQLite Financial Drift | `src-tauri/src/reports.rs:154, 268` | Native SQLite reports include soft-deleted `fee_records` (`is_deleted = true`). |
| **M-06** | `POTENTIAL BUG` | Bank Book vs GL `1120` Drift | `CashBankVendorsPanel.tsx:755-772` | Bank book balance sums only `opening_balance + bank_transactions`; operational fee/expense postings to `1120` don't insert `bank_transactions`. |
| **M-07** | `VERIFIED BUG` | Bank Recon Status Mismatch | `erpService.ts:3427` | Stores `'draft'` in Supabase vs `'discrepancy'` in local cache (violates TS union `'draft' \| 'completed'`). |
| **M-08** | `POTENTIAL BUG` | Non-Atomic Class Promotion | `src/lib/api.ts:4412-4562` | Sequential updates with no rollback; ignores `launchConfig`; doesn't sync `class.studentIds`. |
| **M-09** | `POTENTIAL BUG` | Realtime Channel Leak | `client.ts:51-53`; `supabaseSync.ts:2317` | `setSupabaseAccessToken()` nulls `cachedClient` without disconnecting old WebSocket. |
| **M-10** | `POTENTIAL BUG` | Unscoped BroadcastChannel | `src/lib/events.ts:30, 130` | `bls_lms_events` and `useResourceDelta` do not filter by `tenantId`; `hasItemChanged()` watches only a subset of fields. |
| **M-11** | `POTENTIAL BUG` | Python PDF Auth Mismatch | `pythonPrintClient.ts:422-427` vs `backend_python/server.py:72-86` | Client sends zero auth headers; enabling `BLS_PDF_TOKEN` causes silent 401 fallback. |
| **M-12** | `POTENTIAL BUG` | Unscoped `localStorage` Keys | `PrincipalExamResults.tsx:71, 179, 202`; `rustReports.ts:117` | `'bls_exam_term_locks'` & `'bls_school_name'` lack tenant suffix in several files. |
| **M-13** | `POTENTIAL BUG` | Attendance Date Timezone Drift | `qrAttendanceEngine.ts:216`; `teacherAttendanceEngine.ts:43` | Uses device local `todayLocalYmd()` instead of `Asia/Karachi` PKT (drift between 00:00–05:00 PKT on UTC devices). |
| **M-14** | `POTENTIAL BUG` | Exam Attendance % Unfiltered | `PrincipalExamResults.tsx:296-310` | Includes unapproved/draft attendance registers and does not dedupe by `date`. |
| **M-15** | `POTENTIAL BUG` | Double-Click Exit Settlement | `AccountantFees.tsx:3293` | Missing `submitLockRef` guard and duplicate SLC fee check. |
| **M-16** | `POTENTIAL BUG` | String-Based Advance State | `financeEngine.ts:1142`; `StudentFeeHistoryPanel.tsx:230` | Relies on `[applied ...]` substring parsing inside `fee.description`. |
| **M-17** | `POTENTIAL BUG` | Legacy Voucher Collision Risk | `DataManager.ts:1285`; `api.ts:3751, 4361` | Local `generateAtomicVoucherNo`, `pay-${Date.now()}`, and 4-digit ms `BLS-TRN-*` can collide. |
| **M-18** | `ARCHITECTURAL RISK` | `bls-auth` Scale & Rate Limit | `supabase/functions/bls-auth/index.ts:18, 397-411` | Per-isolate `loginAttempts` Map resets on cold start; `login` scans full tenant users table into JS memory. |
| **M-19** | `ARCHITECTURAL RISK` | Hardcoded Legacy Activation Seed | `src-tauri/src/activation.rs:22` | `ROOT_ADMIN_SEED` compiled into client binary as v1 fallback. |
| **M-20** | `ARCHITECTURAL RISK` | Asymmetric `permissions: []` | `src/lib/security/rbacEngine.ts:551-562` | Empty `permissions: []` grants all defaults to `admin`, zero to non-admin roles. |
| **M-21** | `ARCHITECTURAL RISK` | RBAC Exported Helpers Unchecked | `src/lib/security/rbacEngine.ts:797, 958` | `submitApprovalRequest` & `executeApprovedRequestAction` trust caller-supplied actor fields. |
| **M-22** | `ARCHITECTURAL RISK` | Fail-Open Tenant Guards | `tenantManager.ts:271, 435, 589-616` | `hasModuleEnabled` defaults unknown modules to `true`; `getEffectiveTenantStatus` trusts client clock; `assertSuperAdminSessionOrHeadless` fails open without `bls_user`. |
| **M-23** | `ARCHITECTURAL RISK` | Unrouted Legacy Backends Drift | `backend/` & `backend_rust/` | Missing 37 Supabase tables, orphan `Diary` table, WS auth protocol mismatch (`wsService.ts:100` vs `ws_relay.rs:150`). |
| **M-24** | `MISSING VALIDATION` | Divergent Student Creation | `UserManagement.tsx:1189`, `PrincipalStudents.tsx:473`, `bulkUserImport.ts:950` | B-Form, archived duplicate check, atomic IDs, and CSPRNG passwords bypassed outside `StudentAdmissionModal`. |
| **M-25** | `MISSING VALIDATION` | Weak Default Passwords | `UserManagement.tsx:1180`, `bulkUserImport.ts:1076`, `PrincipalStudents.tsx:464` | Hardcodes `'welcome123'` instead of CSPRNG temp password. |
| **M-26** | `MISSING VALIDATION` | Missing Granular Permissions | `rbacEngine.ts:74-184` | No keys for classes, exams, diaries, inventory, settings, admissions, tenants. |
| **M-27** | `ARCHITECTURAL RISK` | Performance / Over-Fetching | `erpService.ts:4387, 4401`; `useAccountingErp.ts:205` | Fetches all 27 ERP tables just to check one `source_id`; bypasses `get_financial_statements` RPC. |
| **M-28** | `VERIFIED BUG` | `generateAtomicVoucherNo` Type Drift | `financeEngine.ts:1701` vs `AccountantFees.tsx:1433, 2256` | Callers pass `'BLS-ANN'`, `'BLS-ADM'`, `'BLS-OTH'`, `'BLS-ARR'` outside union type. |

---

## 4. LOW Severity, Duplication, Missing Tests & Business Confirmations

- **LOW / Bugs & Hygiene:**
  - `diaryPdfGenerator.ts:14-27`: strips non-ASCII characters (Urdu/Arabic diary text becomes spaces!).
  - `teacherAttendanceEngine.ts:98-118`: teacher QR index drops duplicate-ID collisions (first-wins).
  - `fcmPushService.ts:187`: duplicate web `onMessage` listeners on repeated registrations.
  - `webrtcManager.ts:127-155`: overwrites `RTCPeerConnection` without closing previous connection.
  - `firebaseConfig.ts:12-20` vs `public/firebase-messaging-sw.js:5-13`: fallback project mismatch (`bls-school-p2p` vs `bls-school-system`).
  - `idCardPrinter.ts:858-885`: inline `<script>` for auto-print (unlike CSP-safe `schoolDailyAttendanceReport.ts`).
  - `calculateDiscountedFee` uses `Math.round()` vs 2-decimal `roundMoney()`.
  - `src-tauri/src/discovery.rs`, `src/components/ProtectedRoute.tsx`, and 14+ unrouted pages (`public/*`, `student/*`, `teacher/*`, `AdminActivityLogs`).
  - `InventoryDashboard.tsx` completely isolated from ERP Fixed Assets (`1210`/`1219`/`5800`).
  - `accountant_fees_single_row.test.tsx:421`: pre-existing heading text mismatch (`Student Fee Collection & Ledger` vs `Student Fee Collection`).
  - Extensive helper duplication: `parseSignedMoney` (5 files), `isFeePaymentPostedToGl` (2 pages vs unused `financeEngine.ts:137`), `computeSessionSeal` (2 files), `resolveOperationalExpenseCode` (2 files), `isAdvanceFeeRecord` vs `isAdvanceRecordLike`.
- **CRITICAL `MISSING TEST` Areas:**
  - `src/lib/grading.ts` (0 tests), `PrincipalExamResults.tsx`, `TeacherResultsEntry.tsx`, `PrincipalDiaries.tsx`, `SchoolLeavingCertificateModal.tsx`, `diaryPdfGenerator.ts`, `ClassManagement.tsx`, `TeacherAssignment.tsx`, `PrincipalAttendance.tsx` (auto-stage & `-v2` corrections), `TeacherAttendancePage.tsx` (locked register), `AdminSettings.tsx` backup/restore, `rustReports.ts`, `fcmPushService.ts`, `bls-push` auth, `markParentNotificationRead` as parent, `deleteFeeRecord` without `fees.waive`, server JWT reload persistence.
- **`NEEDS BUSINESS CONFIRMATION`:**
  1. Keep passwordless Family Login (Phone + RegNo) enabled?
  2. Should `teacher` keep `reports.export` by default?
  3. Should `admin` / `superadmin` access Teacher Attendance & Teacher ID Cards (`canAccessTeacherAttendance` currently excludes them)?
  4. Should manual `UserManagement` / `PrincipalStudents` creation enforce 13-digit B-Form like `StudentAdmissionModal`?
  5. Should `standing` pass threshold be **33%** (`grading.ts`), **40%** (`PrincipalExamResults`), or **50%** (`PROMOTED`)?
  6. Keep or prune unrouted `public/*`, `student/*`, `teacher/*` pages, `backend/`, and `backend_rust/`?
  7. Should `bulkUserImport` use unique CSPRNG passwords instead of `'welcome123'`?
  8. Should `SuperAdminTenants` allow clearing `mustChangePassword` on custom-password onboarded admins?
