# Regression Test & Build Verification Report

> **Date:** 2026-12-31 · **Branch:** `master` (based on `3bb0b98`, `v2.2.14`)  
> **Command:** `npx tsc --noEmit; npx vitest run; npm run build`

---

## 1. Before vs. After Baseline Comparison

| Check | Baseline (`3bb0b98`) | Post-Repair (Working Tree) | Delta |
|---|---|---|---|
| **TypeScript (`npx tsc --noEmit`)** | `TSC_EXIT=0` (0 errors) | **`TSC_EXIT=0`** (0 errors) | Preserved clean |
| **Vitest Test Files** | `42 passed / 45 total` (`3` failed) | **`50 passed / 50 total`** (`0` failed) | **+5 new files, 3 pre-existing failures fixed** |
| **Vitest Test Cases** | `372 passed / 375 total` (`3` failed) | **`406 passed / 406 total`** (`0` failed) | **+31 new tests, +3 fixed = 0 failures** |
| **Vitest Duration** | Baseline run | **`60.84s`** (`VITEST_EXIT=0`) | Green |
| **Production Build (`npm run build`)** | `BUILD_EXIT=0` (`47.92s`, 198 PWA entries) | **`BUILD_EXIT=0`** (`18.75s`, 198 PWA entries, `37444.79 KiB`) | Green |
| **Rust Unit Test (`cargo test --manifest-path src-tauri/Cargo.toml reports::tests`)** | Not present | **`1 passed; 0 failed`** (`excludes_soft_deleted_fee_records_from_reports`) | **+1 native Rust regression test** |

---

## 2. New Regression Test Suites Added (31 New Vitest Tests + 1 Rust Test)

| Test File | Tests | Findings Covered |
|---|---:|---|
| [p0_security_and_auth_repairs.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/p0_security_and_auth_repairs.test.ts) | **7** | `H-01`, `H-02`, `H-05`, `H-11`, `H-12`, `H-15`, `H-16`, `H-21` |
| [p1_financial_integrity_repairs.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/p1_financial_integrity_repairs.test.ts) | **6** | `H-04`, `H-06`, `H-07`, `H-18`, `M-07` |
| [grading_engine.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/grading_engine.test.ts) | **9** | `src/lib/grading.ts` (previously 0 tests) + `H-08` note |
| [p2_p3_identity_attendance_repairs.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/p2_p3_identity_attendance_repairs.test.ts) | **6** | `H-13`, `H-14`, `H-09`, `H-10`, `M-13`, `M-14`, teacher QR collision check |
| [p4_sync_and_cache_repairs.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/p4_sync_and_cache_repairs.test.ts) | **3** | `H-03`, `M-03`, `M-04` |
| [reports.rs](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src-tauri/src/reports.rs) (`reports::tests`) | **1** | `M-05` (`excludes_soft_deleted_fee_records_from_reports`) |

---

## 3. Existing Test Files Updated (5 Files)

1. [accountant_fees_single_row.test.tsx](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/accountant_fees_single_row.test.tsx) — Updated stale heading expectation (`Student Fee Collection & Ledger` → `Student Fee Collection`).
2. [accounting_erp.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/accounting_erp.test.ts#L29-L44) — Updated default COA count `21` → `23` and asserted presence of `1150` & `2140` (**M-01**).
3. [student_cards_and_qr_attendance.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/student_cards_and_qr_attendance.test.ts#L589-L645) — Gave true sibling fixtures matching `fatherName`/`fatherCnic` and added an explicit negative assertion proving an unrelated child sharing only the phone number is NOT linked (**H-15**).
4. [native_pdf_share.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/native_pdf_share.test.ts#L1-L160) — Mocked `@tauri-apps/plugin-shell` (`open`) matching the real `desktop-tauri` `openWhatsApp()` transport path.
5. [smart_search_and_command_palette.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/smart_search_and_command_palette.test.ts#L427-L680) — Moved stale `May 2026` test fixtures to `January 2027` (`VCH-2027-009`) to match the active `2027-01-01` financial launch cycle.

---

## 4. Non-Blocking Warnings Observed During Verification

- React Router v6 future flag notices (`v7_startTransition`, `v7_relativeSplatPath`) in test output.
- Pre-existing `act(...)` warning in `ceo_backend_roles_security.test.ts` AuthProvider test.
- Vite chunk-size advisory (`index-*.js` `1,577.95 kB` gzip `472.87 kB` > 500 kB warning) — pre-existing.
- **Not tested live in this pass:** `bls-push` deployed Edge Function auth (`401/403/200`), strict JWT RLS cutover (`20261224000001`), and live Supabase FK/seed SQL migrations — all gated on explicit user approval in [DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md).
