# Live Database Snapshot (Exact Verified Counts & Checksums)

> **Snapshot UTC:** `2026-12-31 02:35:54.281537+00` · **DB Size:** `19 MB` · **Engine:** `PostgreSQL 17.12`  
> **Checksums computed strictly INSIDE PostgreSQL** (`extensions.digest(row_to_json(r)::text, 'sha256')` aggregated ordered by hash) so **ZERO PII or plaintext passwords** ever left the database.

---

## 1. Non-Empty `public` Tables (16 Tables · 1,309 Rows)

| Table | Rows | Cols | Idxs | RLS Policies | Server-Side SHA-256 Digest |
|---|---:|---:|---:|---:|---|
| `accounting_audit_logs` | **13** | 10 | 2 | 1 | `3091715567b2319a532f5bd1087e5b801b3cd00ce071e80094147d009d6ff984` |
| `accounting_periods` | **24** | 12 | 2 | 1 | `7b202483afed6e80dc274534d97ed33bc67875b8b7a49b91856b567c24f0e651` |
| `accounting_settings` | **2** | 12 | 2 | 1 | `1ea533b8b00b5aab29f12a3fa9015eb7598c387fc0551f4da25526f7b8756a25` |
| `activity_logs` | **263** | 10 | 3 | 4 | `26268b5b68740a038d4d9cdb0140580ebf228c8a6a7250a5badd08e53350ea5a` |
| `app_releases` | **75** | 18 | 2 | 1 | `bc7f31efa2ad46b7a9f053a76402a452166cdeb82877b2d33c7b1a3f1f174d46` |
| `attendance_records` | **2** | 13 | 3 | 4 | `e8120aef75f9afb8c5ffdd78b704f37bb015046b5ee941591284c6b46d306016` |
| `bank_accounts` | **2** | 12 | 2 | 1 | `c1ab7e319fb9ea651ee2dddcb6394628877b89859dffcd524b8bfbe3310a326d` |
| `campus_id_counters` | **21** | 4 | 1 | 0 | `6c08cd558e2e860566be580d43277c4d1f5732d804a4447d39098409618fb7e0` |
| `chart_of_accounts` | **42** | 12 | 3 | 1 | `8ab2e9dcc0f94c6cc1200982d48b074a61532823b5f4b204953e485a610c6767` |
| `classes` | **10** | 15 | 3 | 4 | `01895254744e0ff8bad45ffeb3ac6eebb9f68e1ba647bfcd5d9027f98dca7cfe` |
| `fee_records` | **219** | 25 | 7 | 4 | `67ea38e7c39a1304695ac90585b69a8dee39e7ee6b28d48855e8c0d9e9854cb5` |
| `fiscal_years` | **2** | 10 | 2 | 1 | `912cbd81dc5f1d5842483210fabc01ada6ac2863a27873428074ac34fb5a8b4b` |
| `parent_notifications` | **222** | 16 | 3 | 4 | `bc8480dd3ee70ebd7aa04c35f93107ee4e0dedb7c18de9c04233fa52d46b7948` |
| `saas_plans` | **3** | 13 | 1 | 1 | `a0b9df677efbcd21a9262f0fae4061fc14df8721afe8da57560032b8f2e320a4` |
| `saas_tenants` | **2** | 21 | 4 | 1 | `c31faa5f31b037128cbad8198606c0eab5ef4bf6a274132e8aa95c6ec029ca0b` |
| `users` | **407** | 24 | 11 | 4 | `2c579737383557f91f766e5a8ba6935e5fd24d90b60b046bc3fb939f49fcf5af` |
| **Subtotal (`public`)** | **1,309** | — | — | — | *(35 empty `public` tables verified at `0` rows below)* |

## 2. Empty `public` Tables (35 Tables · `0` Rows Each — All Verified)

`admissions`, `announcements`, `assets`, `bank_reconciliations`, `bank_transactions`, `budget_lines`, `budgets`, `contact_inquiries`, `daily_closings`, `depreciation_entries`, `device_push_tokens`, `exam_results`, `expense_entries`, `expenses`, `fee_invoice_items`, `fee_invoices`, `fee_structures`, `homework`, `income_entries`, `inventory_items`, `journal_entries`, `journal_lines`, `news_items`, `payment_allocations`, `payments`, `payroll_items`, `payroll_runs`, `refunds`, `saas_invoices`, `submissions`, `teacher_classes`, `user_sessions`, `vendor_bills`, `vendor_payments`, `vendors`.

## 3. Historical Archive Schemas (9 Tables · 852 Rows — NEWLY DISCOVERED)

| Schema | Table | Rows | Cols | Server-Side SHA-256 Digest |
|---|---|---:|---:|---|
| `archive_pre_2027` | `accounting_audit_logs` | **19** | 10 | `4ef5d9be19df28cc4e78051fd5db9ff4c58792859feb1a3cd8b6e1c96a98cee8` |
| `archive_pre_2027` | `activity_logs_finance` | **10** | 10 | `2b877ab75e3c33ba78c37f7c270a18e6cce068eecb87bb72aa0026f2e0c8d142` |
| `archive_pre_2027` | `expenses` | **1** | 11 | `134dfaa867615c7ef65e1a577416a007f6fff1a529bf6d4db9a18214ba0f66c7` |
| `archive_pre_2027` | `fee_records` | **344** | 25 | `51a6e7bf7fa02e2c7b6fb073b7b9bd00f55f3637e36a0921f66cfe70e6f9fdf3` |
| `archive_pre_2027` | `journal_entries` | **21** | 19 | `02684928d8f3f1300332f6a588ae16af6278410e44b38b0bd5f1a0489a7080dc` |
| `archive_pre_2027` | `journal_lines` | **57** | 11 | `2129ba737130a22662df6bb545011ebb9631f187b0089637878a4d18b4cf6706` |
| `archive_pre_2027` | `parent_notifications_fee` | **142** | 16 | `c939f3dc571dcccc51becde1aa87b871ac705878984dd95327c70a232611f996` |
| `archive_pre_2027` | `payments` | **1** | 19 | `f7a13b9195e9973ec3c0482d956c439d1c8e3da893ff8ce74a88b854b2aeda18` |
| `archive_users_pre_phase1` | `users` | **257** | 19 | `8b0525727026bd91411223da4ac3038f0500f851ed8c61c4ecd2d15fab9030df` |
| **Subtotal (Archives)** | **9 Tables** | **852** | — | — |
| **GRAND TOTAL** | **60 Tables** | **2,161** | — | — |

*(Note: Previous reports wrote "15 non-empty public tables" by accident — verified exact count is **16** non-empty `public` tables!)*
