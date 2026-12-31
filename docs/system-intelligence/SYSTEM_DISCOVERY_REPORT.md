# Final System Intelligence Report (Phase 9 Summary)

> **Project:** BLS School Management System (`v2.2.14` / Build `20214`)  
> **Audit Date:** 2026-12-31 · **Mode:** Strictly Read-Only Discovery (0 application files modified)  
> **Live Database Audited:** Supabase PostgreSQL `fudwnaokrqdjjuaiarjb` (`ap-northeast-2`)

---

## 1. System Discovery Quantitative Summary

| Dimension | Verified Count | Evidence |
|---|---:|---|
| Requested Investigation Modules | **27** | **22** Verified, **4** Partial, **1** Not Implemented (`Timetable`) |
| Additional Platform Subsystems | **12** | Diaries, ID Cards, SLC, Inventory, SaaS, OTA, P2P, AI Agents, Messenger, Search, Activation, News |
| Total Active / Partial Modules | **38** | [COMPLETE_MODULE_CATALOG.md](./COMPLETE_MODULE_CATALOG.md) |
| Live Supabase `public` Base Tables | **51** | All 51 have `rowsecurity = true` (`42` FKs in ERP/SaaS; `0` FKs in core ops) |
| Live Constraints | **197** | `54` PK entries · `42` FK · `101` UNIQUE entries |
| Live PostgreSQL Functions / RPCs | **20** | `11` `SECURITY DEFINER` RPCs + `9` trigger functions |
| Live Triggers | **34** | Audit immutability, closed-period guard, locked attendance, lifecycle sync |
| Live RLS Policies | **100** | `49/51` tables permissive; `2` tables deny-all (`campus_id_counters`, `user_sessions`) |
| `src/lib/api.ts` Exported Functions/Consts | **124** (+1 interface) | Across 18 domains (5,034 lines) |
| Supabase Edge Functions | **3** | `bls-auth`, `bls-activation`, `bls-push` |
| Python PDF Server Endpoints | **5** route groups | `/health`, `challan(s)`, `receipt`, `report`, `id-cards` |
| Tauri v2 Desktop Rust Commands | **20** | `src-tauri/src/main.rs:1089-1110` |
| Optional Legacy Backends | **2** | `backend/` (Express/Prisma, 15 models), `backend_rust/` (Axum/SQLx, stubs) |
| Automated Test Files (`src/test/`) | **45** | Vitest suites |
| AI Agent Specifications | **32** (+1 Gemini) | 32 local deterministic specs (0 LLM); 1 live `gemini-2.5-flash` summarizer |
| Unrouted / Orphaned Pages in `src/pages/` | **20+** | Incl. `TeacherResultsEntry.tsx`, `student/*`, `public/*`, `AdminActivityLogs.tsx` |
| Findings Logged | **52+ discrete items** | **2** CRITICAL · **28** HIGH · **28** MEDIUM · **10+** LOW/Hygiene/Tests |

---

## 2. Critical Dependencies & Single Points of Failure

1. **`src/lib/reactiveStore.ts` + `src/lib/supabase/supabaseSync.ts`** — Entire operational app reads/writes through this hub. Any cache-key, merge, or outbox bug ripples everywhere.
2. **`src/lib/financeEngine.ts` + `src/lib/finance/launchConfig.ts`** — Shared source of truth for discounts, fines, arrears, launch filtering (`2027-01-01`), 25th+ window, and challan totals.
3. **`src/lib/accounting/erpService.ts` + `ledgerEngine.ts`** — All 27 double-entry ERP tables, financial statements, and payroll posting.
4. **`src/lib/attendance/teacherAttendanceEngine.ts`** — Feeds monthly `totalLeaves` directly into teacher salary deductions.
5. **`src/lib/security/rbacEngine.ts` + `AuthContext.tsx`** — Central authorization, session sealing, and Maker-Checker governance.
6. **`src/lib/pdf/bulkChallanPrinter.ts`** — Shared renderer powering 2×A5, A4, 80mm, PDF payloads, and WhatsApp/SMS fee messages.

---

## 3. Most Risky Workflows (Ranked)

1. **Multi-Tenant Security & Push Dispatch (`bls-push` + Permissive RLS + Unkeyed Session Seal)** — Client-side guards carry the security burden until JWT-enforced RLS and `bls-push` authentication are implemented.
2. **Fee Collection → GL Bridge & Voucher Restore (`AccountantFees.tsx` + `api.ts`)** — 2nd restore cycle skips GL posting (`-1` suffix), lowercase pending expenses bypass approval on sync, `deleteFeeRecord` bypasses `fees.waive`, and operational AR bypasses `1130`.
3. **Payroll Run & Historical Pay Slips (`erpService.ts` + `PayrollAssetsPeriodsPanel.tsx`)** — Default COA lacks clearing accounts (mis-posts to `2110` / `2130` AP) and posted items lack stored leave-deduction breakdown.
4. **Student Admission Counter & Rollback (`DataManager.ts`)** — Atomic IDs burn before duplicate rejection; rollback silently fails without `users.archive`.
5. **Exam Grading & Attendance % Consistency** — 3 conflicting pass/standing formulas (`33%` vs `40%` vs `50%`) and `AdminQrAttendance` excluding `late`.

---

## 4. Database Integrity Concerns

- **Zero foreign keys on all 19 core operational tables** (orphan records possible on hard deletes).
- **No DB-level composite unique constraints visible** on `fee_records` or `users` in `information_schema.table_constraints` (duplicate protection lives primarily in JS).
- **Dual financial sub-ledgers** (`expenses` vs `expense_entries`; `fee_records` vs `fee_invoices`) create reconciliation complexity.
- **Unmodeled legacy drift**: `backend/` and `backend_rust/` omit 37 live tables and keep orphan `Diary` table; `backend/dev.db` is tracked in git.

---

## 5. Missing Tests (Top Priorities)

1. `src/lib/grading.ts` (zero unit tests!) + `PrincipalExamResults.tsx` standing/lock tests.
2. `bls-push` auth enforcement, `markParentNotificationRead` as parent, `deleteFeeRecord` without `fees.waive`.
3. `reactiveStore.ts` pre-launch purge key fix & `agentPolicyEngine.ts` tenant outbox key.
4. `TeacherAttendancePage.tsx` locked-register regression test & `PrincipalAttendance.tsx` auto-stage / `-v2` corrections.
5. `VITE_ENABLE_SERVER_AUTH=true` reload persistence & `ForcePasswordChangeModal` server sync.
6. `DataManager.ts` duplicate-rejection counter non-burn & rollback without `users.archive`.
7. `AdminSettings.tsx` backup export/restore allowlist & `rustReports.ts` fallback.

---

## 6. Recommended Repair Priority Roadmap (For Future Phase — Do NOT Execute Yet)

| Priority | Scope | Target Findings |
|---|---|---|
| **P0 — Immediate Security** | Authenticate `bls-push`, fix `markParentNotificationRead` & `deleteFeeRecord`, stop tracking `backend/dev.db` & remove weak seed passwords, harden `fcmPushService` redirect & closure | C-01, H-01, H-02, H-16, H-28 |
| **P1 — Financial & Data Integrity** | Fix `-r${seq}` fee restore key, case-insensitive approval check in `syncOperationsToErpGl`, add payroll clearing COA accounts + persist `leaveDeduction` on `PayrollItem`, move JE creation *after* row insert (or RPC), fix dashboard refund clamping & `resolveReceivedAmount` usage | H-04, H-05, H-06, H-07, H-18, M-01, M-02, M-07 |
| **P2 — Core Bugs & Consistency** | Fix `reactiveStore` purge `cacheKey`, `TeacherAttendancePage` locked-register duplicate bug, align `grading.ts` standing threshold across Principal pages, include `late` in `AdminQrAttendance` %, fix `DataManager` ID burn order & rollback, fix `loginUser` phone-only sibling leak, route or prune `TeacherResultsEntry.tsx` | H-03, H-08, H-09, H-10, H-13, H-14, H-15, H-19 |
| **P3 — Auth, Sync & Architecture** | Enable persistent server JWT refresh, wire `changePasswordOnServer`, fix `AuthContext` `effectiveParsed.role`, add `tenantId` to `start_lan_discovery` & LAN pairing flow, scope `BroadcastChannel`/`localStorage` keys by tenant, enforce PKT dates in attendance checks, add FK constraints & strict JWT RLS blueprint | C-02, H-11, H-12, H-17, H-20, H-24, H-25, H-27, M-03..M-14 |
| **P4 — Cleanup & Testing** | Deduplicate shared helpers (`parseSignedMoney`, `isFeePaymentPostedToGl`, `computeSessionSeal`), prune or clearly archive dead legacy code (`backend_rust/`, `discovery.rs`, `ProtectedRoute.tsx`, unrouted pages), add missing test suites, confirm open business rules | M-23..M-28, LOW items |

---

*End of Read-Only Architecture Discovery Blueprint. No source files, schemas, or migrations were modified.*
