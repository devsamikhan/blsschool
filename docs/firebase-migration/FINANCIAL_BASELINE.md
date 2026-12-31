# Pre-Migration Financial Baseline (Verified Live Snapshot)

> **Snapshot UTC:** `2026-12-31 02:35:54.281537+00` · **Source:** Supabase `fudwnaokrqdjjuaiarjb`  
> **Rule:** Zero financial rows modified, zero orphan rows removed, zero balances recalculated.

---

## 1. Active `public` Schema Financial Baseline

| Metric | Live Verified Value (`PKR`) | Status |
|---|---:|---|
| `fee_records` count (`bls-esakhel-main`, Jan 2027) | **219** (`215` pending + `4` zero-fee paid) | VERIFIED |
| `fee_records` soft-deleted (`is_deleted = true`) | **0** | VERIFIED |
| **Total Invoiced (`sum(total_fee)`)** | **`534,675.00`** | VERIFIED |
| **Total Concessions (`sum(concession_amount)`)** | **`11,375.00`** | VERIFIED |
| **Total Late Fines (`sum(late_fine)`)** | **`0.00`** | VERIFIED |
| **Total Paid / Collected (`sum(paid)`)** | **`0.00`** | VERIFIED |
| **Total Outstanding (`sum(balance)`)** | **`534,675.00`** | `invoiced - paid == balance` |
| `journal_entries` / `journal_lines` | **`0 / 0`** | Ready for Jan 2027 |
| **Total Debits / Total Credits / Variance** | **`0.00 / 0.00 / 0.0000`** | **BALANCED** |
| `refunds` count / total | `0 / 0.00` | VERIFIED |
| `expenses` (legacy) / `expense_entries` (ERP) | `0 / 0` | VERIFIED |
| `income_entries` (ERP) | `0` | VERIFIED |
| `payroll_runs` / `payroll_items` | `0 / 0` | VERIFIED |
| `bank_accounts` count / opening sum | `2 / 0.0000` | VERIFIED |
| `bank_transactions` / `daily_closings` | `0 / 0` | VERIFIED |
| `accounting_audit_logs` | **`13`** | Append-only SHA-256 recorded |

> **Orphaned Fee Records Preserved Untouched:** `2` rows (`eman`, `saim`, Jan 2027 pending Rs 2,500 each = **Rs 5,000**) remain in `public.fee_records` so total stays **`534,675.00`**. Do NOT remove until admin explicitly approves post-migration cleanup.

---

## 2. Historical `archive_pre_2027` Financial Baseline (NEWLY CAPTURED)

| Metric | Archived Verified Value (`PKR`) | Status |
|---|---:|---|
| `archive_pre_2027.fee_records` | **344** rows · Invoiced **`1,079,650.00`** · Paid **`21,600.00`** · Balance **`1,058,050.00`** | `invoiced - paid == balance` |
| `archive_pre_2027.journal_entries` / `journal_lines` | **21 / 57** rows | VERIFIED |
| **Archived Total Debits** | **`53,300.0000`** | VERIFIED |
| **Archived Total Credits** | **`53,300.0000`** | VERIFIED |
| **Archived Trial Balance Variance** | **`0.0000`** | **EXACTLY BALANCED** |
| `archive_pre_2027.expenses` | `1` row · **`500.00`** | VERIFIED |
| `archive_pre_2027.payments` | `1` row · **`3,000.0000`** | VERIFIED |
| `archive_pre_2027.accounting_audit_logs` | `19` rows | SHA-256 recorded |
| `archive_pre_2027.activity_logs_finance` | `10` rows | SHA-256 recorded |
| `archive_pre_2027.parent_notifications_fee` | `142` rows | SHA-256 recorded |
