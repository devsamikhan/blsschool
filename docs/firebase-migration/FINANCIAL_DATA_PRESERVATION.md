# Financial Data Preservation & Reconciliation Specification

> **Immutability Principle:** Every financial record is historical business evidence. No receipt, voucher, fee record, audit log, or posted journal entry is ever regenerated, recalculated, or silently dropped during migration.

---

## 1. Live Pre-Migration Financial Baseline (Verified 2026-12-31)

| Entity | Live Row Count | Verified Live Totals (`PKR`) | Reconciliation Invariant |
|---|---:|---:|---|
| `fee_records` (`bls-esakhel-main`, Jan 2027 `pending`) | **215** | Invoiced `534,675.00` · Paid `0.00` · Balance `534,675.00` | Exact sum match down to `0.0001` |
| `fee_records` (`bls-esakhel-main`, Jan 2027 `paid` zero-fee/free) | **4** | Invoiced `0.00` · Paid `0.00` · Balance `0.00` | Preserve `status='paid'` rows verbatim |
| **`fee_records` Total** | **219** | **Invoiced `534,675.00` · Paid `0.00` · Balance `534,675.00`** | `invoiced - paid == balance` |
| `chart_of_accounts` | **42** | 21 system heads × 2 tenants | Exact head codes preserved *(add `1150`/`2140` post-cutover)* |
| `fiscal_years` | **2** | 1 per tenant (`FY 2026-2027`) | Exact dates preserved |
| `accounting_periods` | **24** | 12 per tenant | Exact `status` (`open`/`closed`) preserved |
| `accounting_settings` | **2** | 1 per tenant | Exact prefixes & `expense_approval_threshold` preserved |
| `bank_accounts` | **2** | 1 default bank per tenant | Exact `opening_balance` preserved |
| `accounting_audit_logs` | **13** | Append-only | Exact SHA-256 row checksum match |
| `journal_entries` / `journal_lines` | **0 / 0** | Total Dr `0.00` · Total Cr `0.00` | `SUM(debit) == SUM(credit)` (and verify again on final cutover snapshot!) |
| `fee_invoices`, `payments`, `payment_allocations`, `refunds`, `expenses`, `expense_entries`, `income_entries`, `vendor_bills`, `vendor_payments`, `payroll_runs`, `payroll_items`, `bank_transactions`, `bank_reconciliations`, `assets`, `depreciation_entries`, `budgets`, `budget_lines`, `daily_closings` | **0** each | `0.00` | Re-snapshot immediately before cutover freeze! |

> **Pre-Existing Anomaly Flagged (DO NOT Silently Drop!):** 2 `fee_records` (`eman`, `saim`, Jan 2027 pending Rs 2,500 each = **Rs 5,000**) reference non-existent `users.id` values. Copy them **verbatim** during migration so pre/post totals stay `534,675.00 == 534,675.00`. Remediate separately only after explicit admin sign-off.

---

## 2. Automated Pre- vs. Post-Migration Reconciliation SQL

Run the **identical** query against BOTH source Supabase AND target Cloud SQL immediately before cutover and immediately after restore — **any non-zero delta is an automatic NO-GO / ROLLBACK trigger**:

```sql
SELECT
  (SELECT count(*) FROM public.fee_records) AS fee_cnt,
  (SELECT coalesce(sum(total_fee), 0) FROM public.fee_records) AS fee_invoiced,
  (SELECT coalesce(sum(paid), 0) FROM public.fee_records) AS fee_paid,
  (SELECT coalesce(sum(balance), 0) FROM public.fee_records) AS fee_balance,
  (SELECT count(*) FROM public.journal_entries) AS je_cnt,
  (SELECT count(*) FROM public.journal_lines) AS jl_cnt,
  (SELECT coalesce(sum(debit), 0) FROM public.journal_lines) AS gl_debit,
  (SELECT coalesce(sum(credit), 0) FROM public.journal_lines) AS gl_credit,
  (SELECT coalesce(sum(debit) - sum(credit), 0) FROM public.journal_lines) AS tb_variance,
  (SELECT count(*) FROM public.accounting_audit_logs) AS audit_cnt,
  (SELECT coalesce(sum(amount), 0) FROM public.expenses) AS legacy_exp_total,
  (SELECT coalesce(sum(amount), 0) FROM public.expense_entries) AS erp_exp_total,
  (SELECT coalesce(sum(amount), 0) FROM public.income_entries) AS erp_inc_total,
  (SELECT coalesce(sum(total_net), 0) FROM public.payroll_runs) AS payroll_net_total,
  (SELECT coalesce(sum(opening_balance), 0) FROM public.bank_accounts) AS bank_opening_total;
```

**Mandatory Acceptance Thresholds:**
- `tb_variance === 0.0000` (exact double-entry Trial Balance)
- `source.row_count === target.row_count` for ALL **51** tables
- `source.numeric_sum === target.numeric_sum` for ALL monetary columns (`0.0000` tolerance)
- Row-level canonical SHA-256 digest match on `accounting_audit_logs`, `activity_logs`, `journal_entries`, `journal_lines`, `fee_records`, and `campus_id_counters`

---

## 3. Preserving Immutability Triggers & Stored Procedures

1. Restore table schema **including** `numeric(19,4)` precision (never `float` / `double precision`!).
2. Load data in topological FK order (using `pg_restore` `--disable-triggers` ONLY during the isolated one-time empty-DB restore transaction, then re-enable immediately and assert `tgenabled = 'O'` on all 28 triggers!).
3. Verify immutability post-restore in staging:
   - Attempt `UPDATE`/`DELETE` on `accounting_audit_logs` → must raise trigger exception.
   - Attempt `UPDATE`/`DELETE` on a posted `journal_entries` / `journal_lines` row → must raise trigger exception.
   - Attempt `INSERT` into a closed `accounting_periods` period → must raise `enforce_closed_period_guard`.
   - Call `get_financial_statements()` on both source & target → compare Trial Balance, P&L, and Balance Sheet line-by-line!

---

## 4. Dual-Ledger Launch Cycle Preservation (`2027-01-01`)

- Preserve `saas_tenants.metadata.financeLaunch` verbatim (`launchStartDate: '2027-01-01'`, `annualCharges.enabled: false`, `otherCharges.enabled: false`).
- Do **NOT** re-run `seed_tenant_accounting_defaults` destructively during restore; only apply the additive `1150` / `2140` COA backfill in a separate post-cutover change after reconciliation passes.
- Also fix the existing `launchConfig.ts` outbox purge bug (`e.payload` → `e.item`) during app adapter integration (Phase 9) so pre-2027 cached outbox entries cannot resurrect post-cutover.
