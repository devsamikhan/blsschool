# Database Entity Relationship Diagram & Integrity Audit (Diagram E)

> **Source of Truth:** Live read-only introspection of Supabase PostgreSQL project `fudwnaokrqdjjuaiarjb` (`public` schema) on `2026-12-31`.  
> **Counts:** **51** base tables · **54** Primary Key constraint columns · **42** Foreign Keys · **101** Unique constraint columns · **20** PostgreSQL functions · **34** Triggers · **100** RLS policies · **51/51** tables have `rowsecurity = true`.

> **CRITICAL ARCHITECTURAL FINDING:** **ALL 42 Foreign Key constraints exist ONLY inside the SaaS (`2`) and Accounting ERP (`40`) tables.** Zero operational tables (`users`, `classes`, `fee_records`, `expenses`, `attendance_records`, `homework`, `submissions`, `exam_results`, `parent_notifications`, `teacher_classes`, `admissions`, `announcements`, `news_items`, `inventory_items`, `daily_closings`, `activity_logs`, `user_sessions`, `device_push_tokens`, `campus_id_counters`) have enforced database FKs — all operational links are **soft/logical references** (dashed lines below).

---

## Diagram E1 — SaaS Control Plane & Core Operational Tables (Logical + Real FKs)

```mermaid
erDiagram
  SAAS_PLANS ||--o{ SAAS_TENANTS : "plan_id (FK)"
  SAAS_PLANS ||--o{ SAAS_INVOICES : "plan_id (FK)"
  SAAS_TENANTS ||--o{ SAAS_INVOICES : "tenant_id (FK CASCADE)"

  SAAS_TENANTS ||..o{ USERS : "tenant_id (soft)"
  SAAS_TENANTS ||..o{ CLASSES : "tenant_id (soft)"
  SAAS_TENANTS ||..o{ CAMPUS_ID_COUNTERS : "tenant_id (soft)"
  CLASSES ||..o{ USERS : "class_id (soft)"
  CLASSES ||..o{ TEACHER_CLASSES : "class_id (soft)"
  USERS ||..o{ TEACHER_CLASSES : "teacher_id (soft)"
  CLASSES ||..o{ HOMEWORK : "class_id (soft)"
  USERS ||..o{ HOMEWORK : "created_by (soft)"
  HOMEWORK ||..o{ SUBMISSIONS : "homework_id (soft)"
  USERS ||..o{ SUBMISSIONS : "student_id (soft)"
  USERS ||..o{ ATTENDANCE_RECORDS : "records JSONB / marked_by (soft)"
  CLASSES ||..o{ ATTENDANCE_RECORDS : "class_id / __TEACHER_ATTENDANCE__"
  USERS ||..o{ EXAM_RESULTS : "student_id (soft)"
  CLASSES ||..o{ EXAM_RESULTS : "class_id (soft)"
  USERS ||..o{ FEE_RECORDS : "student_id (soft)"
  CLASSES ||..o{ FEE_RECORDS : "class_id (soft)"
  USERS ||..o{ PARENT_NOTIFICATIONS : "student_id (soft)"
  USERS ||..o{ DEVICE_PUSH_TOKENS : "user_id (soft)"
  USERS ||..o{ USER_SESSIONS : "user_id (soft)"

  SAAS_PLANS {
    text id PK
    text name
    numeric monthly_price_pkr
    numeric annual_price_pkr
    int max_students
    int max_teachers
    int ai_monthly_call_quota
    jsonb default_modules
  }
  SAAS_TENANTS {
    text id PK
    text school_code UK
    text school_name
    text academic_year
    text plan_id FK
    text status
    jsonb enabled_modules
    jsonb quota_overrides
    jsonb metadata
  }
  SAAS_INVOICES {
    text id PK
    text tenant_id FK
    text plan_id FK
    text billing_period
    numeric amount_pkr
    text status
  }
  USERS {
    text id PK
    text tenant_id
    text school_id
    text reg_no
    text name
    text role
    text phone
    text whatsapp_phone
    text password
    text pin
    text parent_access_password
    text class_id
    jsonb student_ids
    text status
    text student_lifecycle_status
    boolean is_archived
    bigint session_revoked_before
    bigint lifecycle_version
    jsonb data
  }
  CLASSES {
    text id PK
    text tenant_id
    text name
    text section
    text teacher_id
    jsonb student_ids
    numeric default_monthly_fee
    numeric default_admission_fee
    numeric default_annual_charges
    numeric default_other_charges
    int due_day_of_month
    numeric default_late_fine
  }
  TEACHER_CLASSES {
    text id PK
    text tenant_id
    text teacher_id
    text class_id
    text subject
  }
  FEE_RECORDS {
    text id PK
    text tenant_id
    text student_id
    text class_id
    text fee_type
    text month
    text year
    text voucher_no
    numeric base_fee
    numeric concession_amount
    numeric late_fine
    numeric total_fee
    numeric paid
    numeric balance
    text status
    text due_date
    boolean is_deleted
    jsonb payments
    jsonb data
  }
  ATTENDANCE_RECORDS {
    text id PK
    text tenant_id
    text class_id
    text date
    text marked_by
    boolean is_locked
    jsonb records
    jsonb data
  }
  HOMEWORK {
    text id PK
    text tenant_id
    text class_id
    text title
    text subject
    text due_date
    text created_by
    text status
    jsonb data
  }
  SUBMISSIONS {
    text id PK
    text tenant_id
    text homework_id
    text student_id
    text status
    numeric marks
    text submitted_at
  }
  EXAM_RESULTS {
    text id PK
    text tenant_id
    text student_id
    text class_id
    text session
    text standing
    text rank
    jsonb data
  }
  PARENT_NOTIFICATIONS {
    text id PK
    text tenant_id
    text student_id
    text class_id
    text title
    text type
    text channel
    boolean is_read
  }
  DEVICE_PUSH_TOKENS {
    text id PK
    text tenant_id
    text user_id
    text user_role
    text platform
    text token
    boolean is_active
  }
  USER_SESSIONS {
    text id PK
    text tenant_id
    text user_id
    text device_label
    text platform
    timestamptz revoked_at
  }
  CAMPUS_ID_COUNTERS {
    text tenant_id PK
    text kind PK
    int last_seq
  }
```

Standalone operational tables (no FKs): `expenses` (11 cols, soft-delete `is_deleted`), `daily_closings` (13 cols), `admissions` (11 cols), `announcements` (10 cols), `news_items` (9 cols), `contact_inquiries` (9 cols), `inventory_items` (9 cols), `activity_logs` (10 cols, **immutable trigger**), `app_releases` (18 cols, OTA catalog).

---

## Diagram E2 — Double-Entry Accounting ERP (27 Tables, 40 Real FK Constraints)

```mermaid
erDiagram
  FISCAL_YEARS ||--o{ ACCOUNTING_PERIODS : "fiscal_year_id (CASCADE)"
  FISCAL_YEARS ||--o{ BUDGETS : "fiscal_year_id (CASCADE)"
  BUDGETS ||--o{ BUDGET_LINES : "budget_id (CASCADE)"
  CHART_OF_ACCOUNTS ||--o{ CHART_OF_ACCOUNTS : "parent_id (SET NULL)"
  CHART_OF_ACCOUNTS ||--o{ BUDGET_LINES : "account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ JOURNAL_LINES : "account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ BANK_ACCOUNTS : "coa_account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ ASSETS : "asset_account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ FEE_STRUCTURES : "income_account_id (SET NULL)"
  CHART_OF_ACCOUNTS ||--o{ FEE_INVOICE_ITEMS : "account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ INCOME_ENTRIES : "income_account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ EXPENSE_ENTRIES : "expense_account_id (RESTRICT)"
  CHART_OF_ACCOUNTS ||--o{ VENDOR_BILLS : "expense_account_id (RESTRICT)"

  ACCOUNTING_PERIODS ||--o{ JOURNAL_ENTRIES : "period_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ JOURNAL_ENTRIES : "reversal_of_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ JOURNAL_LINES : "journal_entry_id (CASCADE)"
  JOURNAL_ENTRIES ||--o{ FEE_INVOICES : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ PAYMENTS : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ REFUNDS : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ INCOME_ENTRIES : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ EXPENSE_ENTRIES : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ VENDOR_BILLS : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ VENDOR_PAYMENTS : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ BANK_TRANSACTIONS : "journal_entry_id (SET NULL)"
  JOURNAL_ENTRIES ||--o{ PAYROLL_RUNS : "journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ PAYROLL_RUNS : "payment_journal_entry_id (RESTRICT)"
  JOURNAL_ENTRIES ||--o{ DEPRECIATION_ENTRIES : "journal_entry_id (RESTRICT)"

  FEE_INVOICES ||--o{ FEE_INVOICE_ITEMS : "invoice_id (CASCADE)"
  FEE_INVOICES ||--o{ PAYMENT_ALLOCATIONS : "invoice_id (RESTRICT)"
  PAYMENTS ||--o{ PAYMENT_ALLOCATIONS : "payment_id (CASCADE)"
  PAYMENTS ||--o{ REFUNDS : "payment_id (SET NULL)"

  VENDORS ||--o{ EXPENSE_ENTRIES : "vendor_id (SET NULL)"
  VENDORS ||--o{ VENDOR_BILLS : "vendor_id (RESTRICT)"
  VENDORS ||--o{ VENDOR_PAYMENTS : "vendor_id (RESTRICT)"
  VENDOR_BILLS ||--o{ VENDOR_PAYMENTS : "bill_id (SET NULL)"

  BANK_ACCOUNTS ||--o{ BANK_TRANSACTIONS : "bank_account_id (CASCADE)"
  BANK_ACCOUNTS ||--o{ BANK_RECONCILIATIONS : "bank_account_id (CASCADE)"

  PAYROLL_RUNS ||--o{ PAYROLL_ITEMS : "payroll_run_id (CASCADE)"
  ASSETS ||--o{ DEPRECIATION_ENTRIES : "asset_id (CASCADE)"
```

*(Standalone ERP config/audit tables: `accounting_settings` (12 cols), `accounting_audit_logs` (10 cols, **append-only trigger**).)*

---

## Key Database Integrity, Constraints, Triggers & Security Matrix

### 1. Unique Constraints (ERP & SaaS Only — Live Verified)
- `saas_tenants (school_code)`
- `chart_of_accounts (tenant_id, code)`
- `fiscal_years (tenant_id, name)`
- `budgets (tenant_id, fiscal_year_id, name)`
- `depreciation_entries (tenant_id, asset_id, period_month)`
- `fee_invoices (tenant_id, invoice_no)`
- `journal_entries (tenant_id, entry_no)` AND `(tenant_id, idempotency_key)`
- `payments (tenant_id, receipt_no)` AND `(tenant_id, idempotency_key)`
- `refunds (tenant_id, refund_no)`
- `income_entries (tenant_id, income_no)`
- `expense_entries (tenant_id, expense_no)`
- `vendors (tenant_id, vendor_code)`
- `vendor_bills (tenant_id, bill_no)`
- `vendor_payments (tenant_id, payment_no)`
- `payroll_runs (tenant_id, run_no)` AND `(tenant_id, payroll_month)`
- **Gap:** Check core tables (`users`, `fee_records`) — composite unique constraints are NOT listed in `table_constraints` (enforced via application checks and partial indexes if any).

### 2. Live PostgreSQL Triggers (34 Total)
| Trigger Function | Tables | Behavior |
|---|---|---|
| `prevent_activity_log_tamper` | `activity_logs` (UPDATE, DELETE) | Append-only immutability |
| `prevent_accounting_audit_tamper` | `accounting_audit_logs` (UPDATE, DELETE) | Append-only immutability |
| `prevent_posted_journal_mutation` | `journal_entries` (UPDATE, DELETE) | Blocks mutating/deleting `posted`/`reversed` JEs (except transaction-local reset RPC bypass for non-`anon`/`authenticated` roles) |
| `prevent_posted_journal_line_mutation` | `journal_lines` (UPDATE, DELETE) | Blocks mutating/deleting lines of `posted`/`reversed` JEs (same reset RPC bypass) |
| `enforce_closed_period_guard` | `journal_entries` (INSERT, UPDATE) | Blocks posting into closed periods |
| `prevent_locked_attendance_update/delete` | `attendance_records` (UPDATE, DELETE) | Protects locked attendance registers |
| `sync_user_lifecycle_columns` | `users` (INSERT, UPDATE) | Keeps lifecycle metadata in sync |
| `set_updated_at_timestamp` | 21 operational/SaaS tables (UPDATE) | Maintains `updated_at` for delta sync |

### 3. Row-Level Security (RLS) Audit — **CRITICAL RISK**
- **51 / 51 tables** have `rowsecurity = true`.
- **2 tables (`campus_id_counters`, `user_sessions`)** have **0 policies** → **deny-all from PostgREST** (accessed solely via `SECURITY DEFINER` RPCs — good!).
- **1 table (`device_push_tokens`)** uses `COALESCE(jwt->>'tenant_id', tenant_id)` AND `COALESCE(jwt->>'sub', user_id)` — **fails open when JWT claims are absent!**
- **27 ERP tables** (`bls_erp_all`) & **3 SaaS tables + `app_releases`** (`bls_saas_all`): `cmd=ALL, roles={public}, qual=true`!
- **18 core operational tables**: `bls_select/insert/update/delete_policy` with `roles={anon,authenticated}, qual=(id <> ''::text)`!
- **Meaning:** Real multi-tenant isolation and RBAC are currently enforced in **client JS + Edge Functions + `SECURITY DEFINER` RPCs**, **NOT by strict PostgreSQL JWT RLS**!

### 4. Soft Deletes vs Hard Deletes & Orphan Risks
- **Soft deletes:** `users.is_archived` / `archived_at` / `deleted_at`, `fee_records.is_deleted`, `expenses.is_deleted`.
- **Hard delete RPC:** `hard_delete_zero_history_user` (refuses users with history).
- **Orphan / duplicate risks:**
  - Deleting a class or user has no DB FK cascade on `fee_records`, `attendance_records`, `homework`, `submissions`, `exam_results`, `teacher_classes`, or `parent_notifications`.
  - Operational `fee_records` duplicate prevention relies on JS checks in `api.ts:3526+` (no DB `UNIQUE` constraint shown in `table_constraints`).
  - Dual financial stores: `expenses` (operational) vs `expense_entries` (ERP); `fee_records` (operational) vs `fee_invoices` (accrual ERP).
