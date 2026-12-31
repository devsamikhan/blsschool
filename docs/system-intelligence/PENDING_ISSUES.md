# Pending Issues, Deferred Items & Business Decisions

> Items intentionally NOT modified during this controlled repair pass because they require live production SQL migrations, Edge Function secret provisioning, explicit business policy confirmation, or large architectural refactors outside safe surgical scope.

---

## 1. Security & Database (Highest Priority Next)

| ID | Area | Why Deferred | Recommended Next Action |
|---|---|---|---|
| **C-01 (deploy)** | `supabase/functions/bls-push` live deploy | Live deploy before setting secrets would break push dispatch | Configure `BLS_PUSH_SECRET` & `BLS_JWT_SECRET`, deploy, smoke-test 401/403/200 ([DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md) Phase 0) |
| **C-02** | Permissive RLS on 49/51 live tables | Cutting over before all desktop/Android clients send server JWT locks out active users | Enable `VITE_ENABLE_SERVER_AUTH=true` in client release, then run guarded `20261224000001_strict_rls_and_remove_header_trust.sql` (Phase 5) |
| **H-24** | Unkeyed client session seal | Meaningful hardening only once `VITE_ENABLE_SERVER_AUTH=true` replaces local fallback auth | Enforce server JWT sessions across all production builds |
| **H-27** | Zero FKs on core operational tables + 2 orphan students (`eman`, `saim`) | Adding FKs before backing up/cleaning orphans fails migration; requires admin decision on those 2 students | Archive & remediate the 4 orphaned rows (Phase 3), then add `NOT VALID` → `VALIDATE` FKs (Phase 4) |
| **H-28** | Git-tracked `backend/dev.db`, `backend/prisma/dev.db` & weak seed passwords | Removing tracked legacy DB files changes repo history/tooling | Confirm `backend/` legacy status, remove DB files from tracking + rotate/remove default passwords |
| **M-18** | `bls-auth` per-isolate rate limit & full-table login scan | Edge Function refactor beyond safe local patch | Wire persistent `public.auth_rate_limits` table & indexed user lookup |
| **M-19** | `src-tauri/src/activation.rs` legacy `ROOT_ADMIN_SEED` | Client activation compatibility across v1 licenses | Retire v1 fallback once all campuses are on Ed25519 v2 activation keys |
| **M-20 / M-21 / M-22 / M-26** | `rbacEngine.ts` `permissions: []` asymmetry, helper trust, fail-open tenant guards, missing granular permission keys | Broad RBAC contract change affecting existing user rows | Audit live user permission arrays before tightening defaults |

---

## 2. Financial & ERP Integrity

| ID | Area | Why Deferred | Recommended Next Action |
|---|---|---|---|
| **M-01 (DB seed)** | Live `seed_tenant_accounting_defaults` RPC | Live DB currently has 21 COA heads/tenant (`1150`/`2140` missing in SQL) | Apply Phase 1 additive SQL backfill + update RPC definition |
| **M-02** | `payroll_items` missing leave-deduction breakdown | Requires additive DB columns + UI panel update | Apply Phase 2 migration and persist breakdown fields on `runMonthlyPayroll` |
| **H-22** | Duplicate payroll flow (`forceAllowDuplicate` ignored) | Requires business policy on supplemental vs re-run payroll | Clarify whether HR wants correction reversals only or supplemental runs |
| **H-26** | Operational fee bridge bypasses `1130` AR | Fundamental cash-basis vs accrual accounting policy choice | Confirm with school CPA whether operational challans should accrue to `1130` |
| **M-06** | Bank book vs GL `1120` drift | Requires inserting `bank_transactions` during operational fee/expense bank postings | Link bank postings to `bank_transactions` with idempotency key |
| **M-16** | Advance wallet `[applied ...]` substring parsing | Schema/data-format change across existing records | Add structured `advance_applied_amount` / `applied_to_fee_id` fields |
| **M-17** | Legacy local voucher/receipt fallback IDs | Local offline generation requires UUID/atomic counter integration | Replace `pay-${Date.now()}` & 4-digit ms `BLS-TRN-*` with collision-free IDs |
| **M-27** | `erpService.ts` over-fetching 27 ERP tables for 1 `source_id` check | Performance refactor | Replace with targeted single-table Supabase query / `get_financial_statements` RPC |

---

## 3. Sync, Multi-Platform & Hygiene

| ID | Area | Notes |
|---|---|---|
| **H-14 (full server rollback)** | `DataManager.ts` rollback still calls permission-gated `deleteUser` | Errors are now explicitly logged (no longer silent); ideal fix is a server-side atomic admission RPC |
| **H-19** | `TeacherResultsEntry.tsx` (880 lines) unrouted | Wire route in `src/App.tsx` or archive after Principal confirmation |
| **H-23** | `backend_rust/` prototype stubs | Confirm decommissioning/archiving |
| **H-25** | `src-tauri/src/daemons.rs` random UUID pairing secret | Add campus-wide shared pairing secret provisioning UI/QR |
| **M-08** | Non-atomic class promotion (`api.ts`) | Wrap in atomic RPC + integrate `launchConfig` + sync `class.studentIds` |
| **M-09** | Realtime channel leak on token rotation | Disconnect previous WebSocket before resetting `cachedClient` |
| **M-10** | Unscoped `BroadcastChannel` (`bls_lms_events`) | Filter listeners by `tenantId` |
| **M-11** | `pythonPrintClient.ts` sends no auth headers to `backend_python` | Send shared token if `BLS_PDF_TOKEN` is enabled |
| **M-12** | Unscoped `localStorage` keys (`bls_exam_term_locks`, `bls_school_name`) | Suffix with `_${tenantId}` with one-time legacy read migration |
| **M-23** | Legacy `backend/` & `backend_rust/` schema drift | Archive or remove once confirmed unused |
| **M-24 / M-25** | Divergent student creation paths & `'welcome123'` defaults | Centralize through `DataManager` admission service & CSPRNG temp passwords |
| **LOW — PDF/UI/Duplication** | `diaryPdfGenerator.ts` non-ASCII/Urdu glyph stripping, `webrtcManager.ts` peer cleanup, `firebaseConfig.ts` fallback project mismatch, `idCardPrinter.ts` inline `<script>`, `Math.round()` vs `roundMoney()` in discounts, helper deduplication (`parseSignedMoney`, `isFeePaymentPostedToGl`, `computeSessionSeal`), `InventoryDashboard.tsx` ↔ Fixed Assets link, 14+ unrouted pages | Backlog cleanup after launch |

---

## 4. Needs Business Confirmation (`NEEDS BUSINESS DECISION`)

1. **Passing / Standing Threshold (`H-08`):** Should standing use **33%** (`grading.ts`), **40%** (`PrincipalExamResults.tsx`), or **50%** (`PROMOTED` vs `PROBATION`)?
2. **Passwordless Family Login:** Keep Phone + RegNo login enabled (now protected by **H-15** father/CNIC/household verification) or require PIN/password?
3. **Teacher `reports.export`:** Keep enabled by default for `teacher` role?
4. **Admin / SuperAdmin on Teacher Attendance & Cards:** Keep excluded from `canAccessTeacherAttendance` or allow oversight access?
5. **Manual Student Creation B-Form:** Should `UserManagement` and `PrincipalStudents` enforce 13-digit B-Form like `StudentAdmissionModal`?
6. **Unrouted Pages & Legacy Backends:** Keep or prune `public/*`, `student/*`, `teacher/*`, `AdminActivityLogs.tsx`, `backend/`, and `backend_rust/`?
7. **`bulkUserImport` Passwords:** Switch from `'welcome123'` to unique CSPRNG temporary passwords?
8. **`SuperAdminTenants` `mustChangePassword`:** Allow clearing `mustChangePassword` for custom-password onboarded campus admins?
