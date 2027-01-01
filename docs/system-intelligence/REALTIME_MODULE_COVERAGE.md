# BLS ERP — Real-Time Module Coverage Matrix (Verified Table Names)

**Date:** 2026-12-31 (Phase 2 — verified verbatim against live `information_schema.tables` & `pg_publication_tables`)

| # | Module | Exists | Live Table Name(s) | Channel / Event Mechanism | Live `supabase_realtime` Status | UI Refresh Mode |
| --- | --- | --- | --- | --- | --- | --- |
| A | Student Management | Yes | `users` | `bls-lms-sync-*` + `useResourceDelta('users')` | Published (`full`) | Row-level patch |
| B | Admissions | Yes | `admissions` | `bls-lms-sync-*` + `EVENTS.ADMISSION_CHANGE` | **Missing — in `20261231000001`** | Collection sync |
| C | Parents & Guardians | Yes | `users` | `bls-lms-sync-*` + `EVENTS.USER_CHANGE` | Published (`full`) | Row-level / silent refresh |
| D | Teachers & Staff | Yes | `users` | `bls-lms-sync-*` + `EVENTS.USER_CHANGE` | Published (`full`) | Row-level / silent refresh |
| E | Classes & Sections | Yes | `classes`, `teacher_classes` | `bls-lms-sync-*` + `EVENTS.CLASS_CHANGE` | Published (`full`) | Row-level patch |
| F | Academic Sessions | Partial | `saas_tenants` (metadata) | `saas:global` + `EVENTS.SAAS_CHANGE` | Published (`default`) | Targeted query invalidation |
| G | Student Attendance | Yes | `attendance_records` | `bls-lms-sync-*` + `EVENTS.ATTENDANCE_CHANGE` | Published (`full`) | Row-level patch |
| H | Staff Attendance | Yes | `activity_logs` / local + `users` | `BroadcastChannel` + `EVENTS.USER_CHANGE` | Published (`full`) | Silent refresh |
| I | Fee Management | Yes | `fee_records`, `fee_invoices`, `fee_structures` | `bls-lms-sync-*` + `erp:<tenant>` | `fee_records`, `fee_invoices` Published; `fee_structures` **in `20261231000001` (not yet in `REALTIME_TABLES`)** | Row-level patch + silent ERP refresh |
| J | Fee Collection | Yes | `fee_records`, `payments`, `payment_allocations` | `bls-lms-sync-*` + `erp:<tenant>` | `fee_records`, `payments` Published; `payment_allocations` excluded | Row-level patch + silent ERP refresh |
| K | Fee Receipts | Yes | `fee_records`, `payments` | `EVENTS.FEE_CHANGE` | Published (`full`) | Immediate update |
| L | Discounts & Scholarships | Yes (embedded) | `fee_records`, `users` | `EVENTS.FEE_CHANGE`, `EVENTS.USER_CHANGE` | Published (`full`) | Immediate update |
| M | Expenses | Yes | `expenses`, `expense_entries` | `bls-lms-sync-*` + `erp:<tenant>` | Published (`full`) | Row-level patch + silent ERP refresh |
| N | Payroll | Yes | `payroll_runs`, `payroll_items` | `erp:<tenant>` | `payroll_runs` Published; `payroll_items` **in `20261231000001`** | Silent ERP refresh |
| O | Accounting | Yes | `chart_of_accounts`, `income_entries`, `refunds`, `vendors`, `vendor_bills`, `vendor_payments`, `bank_accounts`, `bank_transactions`, `bank_reconciliations`, `assets`, `depreciation_entries`, `budgets`, `budget_lines`, `accounting_periods`, `accounting_audit_logs` | `erp:<tenant>` (`channelRegistry`) | `chart_of_accounts`, `vendor_bills`, `bank_accounts`, `accounting_periods` Published; **11 in `REALTIME_TABLES` + `budget_lines` in `20261231000001`** | Silent ERP refresh |
| P | Journal Entries | Yes | `journal_entries`, `journal_lines` | `erp:<tenant>` | Published (`full`) | Silent ERP refresh |
| Q | General Ledger | Yes | `journal_lines`, `chart_of_accounts` | `erp:<tenant>` | Published (`full`) | Silent ERP refresh |
| R | Examinations | Yes | `exam_results` | `bls-lms-sync-*` + `EVENTS.EXAM_RESULT_CHANGE` | Published (`full`) | Targeted refresh |
| S | Marks Management | Yes | `exam_results`, `submissions`, `homework` | `EVENTS.EXAM_RESULT_CHANGE`, `EVENTS.SUBMISSION_CHANGE`, `EVENTS.HOMEWORK_CHANGE` | Published (`full`) | Targeted refresh |
| T | Results & Grades | Yes | `exam_results` | `EVENTS.EXAM_RESULT_CHANGE` (incl. `ParentDashboard`) | Published (`full`) | Targeted refresh |
| U | Report Cards | Yes | `exam_results`, `users` | `EVENTS.EXAM_RESULT_CHANGE`, `EVENTS.USER_CHANGE` | Published (`full`) | Targeted refresh |
| V | Notifications | Yes | `parent_notifications` | `bls-lms-sync-*` + `EVENTS.PARENT_NOTIFICATION_CHANGE` | Published (`full`) | Immediate update |
| W | Announcements | Yes | `announcements`, `news_items`, `contact_inquiries`, `inventory_items` | `bls-lms-sync-*` + `EVENTS.ANNOUNCEMENT_CHANGE` | `announcements` Published; **3 others in `20261231000001`** | Immediate update |
| X | Dashboards & Reports | Yes | Multi-table | `useResourceDelta` + `erp:<tenant>` + `saas:global` | Depends on `20261231000001` | Incremental, no skeleton flash |
| Y | Users, Permissions & SaaS | Yes | `users`, `saas_tenants`, `saas_plans`, `saas_invoices`, `app_releases` | `bls-lms-sync-*` + `saas:global` | Published | Targeted `invalidateQueries` |

> **Validation Status (Phase 3):** Automated tests validate client-side engine logic using a mocked Supabase JS channel. **Live two-browser staging tests remain `BLOCKED`** because only production project `fudwnaokrqdjjuaiarjb` exists. See `PHASE_3_STAGING_VALIDATION_REPORT.md` for full staging prerequisites and RLS/publication verification matrix.
