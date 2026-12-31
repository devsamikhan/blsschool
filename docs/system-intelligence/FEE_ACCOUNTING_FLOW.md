# Fee, Challan, Payroll & Double-Entry Accounting Workflow (Diagram I)

> **Crucial Architectural Insight:** The codebase runs a **dual-track finance system**:
> 1. **Operational Fee/Expense Track** (`fee_records`, `expenses`, `daily_closings` via `reactiveStore` / `api.ts` / `financeEngine.ts`) — cash-basis counter operations bypassing `1130 Student Accounts Receivable`.
> 2. **Double-Entry Accounting ERP Track** (27 normalized PostgreSQL tables via `erpService.ts` / `ledgerEngine.ts`) — full accrual GL with 21 default accounts, atomic RPCs, periods, banks, vendors, payroll, fixed assets, and budgets.

---

## Diagram I — End-to-End Fee, Challan, Expense, Payroll & Accounting Flow

```mermaid
flowchart TD
  CFG["launchConfig.ts\n(2027-01-01 Start, Optional Annual/Other,\n25th+ Advance Window)"] --> GEN["Bulk / Single Challan Generation\n(AccountantFees / Admin /admin/fees)"]
  CLS["classes\n(default fees, dueDay=8, lateFine=300)"] --> GEN
  ADM["New Admission\n(4-Head Waterfall)"] --> FEE[("fee_records\n(Operational Sub-Ledger)")]
  GEN --> FEE

  FEE --> PRINT["Challan & Receipt Rendering\n(FeeVoucherModal + bulkChallanPrinter)"]
  PRINT --> OUT_A5["2xA5 School+Parent Copy\nA4 Receipt / 80mm POS"]
  PRINT --> OUT_PDF["Python :8787 PDF Engine\n-> clientA4PdfEngine.ts fallback"]
  PRINT --> OUT_WA["WhatsApp / SMS Official Notice\n(+CREDIT Advance + Unpaid Month Memo)"]

  FEE -- "Cash Box / Bank Deposit\n(Partial, Full, Advance)" --> PAY["addPaymentToFeeRecord()\n(payments[] immutable array)"]
  PAY --> BRIDGE["recordFeeCollectionToErp()\n(idempotency keys: op-fee-*, op-fam-*)"]
  PAY --> DC["Daily Closing\n(calculateDailyClosingState + tamper check)"]

  EXP_OP["Operational Expenses\n(AccountantExpenses.tsx)"] --> EXP_BRIDGE["recordExpenseToErp()\n(Threshold Rs 25,000 approval)"]
  EXP_ERP["ERP Direct Income / Expense\n(CashBankVendorsPanel.tsx)"] --> JE_RPC
  VEND["Vendors & Bills (AP 2130)"] --> JE_RPC
  CONTRA["Cash <-> Bank Contra Transfers"] --> JE_RPC
  TA["Teacher Attendance\n(__TEACHER_ATTENDANCE__)"] -- "totalLeaves" --> PAYROLL["teacherPayrollEngine.ts\n(1 free leave; >=2 => gross/30 * (L-1))"]
  PAYROLL --> JE_RPC
  ASSET["Fixed Assets\n(Straight-Line Depreciation)"] --> JE_RPC

  BRIDGE --> JE_RPC["post_journal_entry_atomic RPC\n(Balanced Dr = Cr, Closed Period Guard)"]
  EXP_BRIDGE --> JE_RPC
  JE_RPC --> GL[("journal_entries & journal_lines\n(Immutable Posted Triggers)")]
  GL --> STMT["Financial Statements\n(Trial Balance, P&L, Balance Sheet,\nCash Flow, Aging)"]
  FEE --> RECON["GL Reconciliation & Defaulters\n(reconcileFeeTotals + Batch Push)"]
  GL --> RECON
```

---

## 1. Default 21-Account Chart of Accounts (`src/lib/accounting/ledgerEngine.ts:103-125`)

| Code | Account Name | Type | Normal |
|---|---|---|---|
| `1110` | Cash in Hand | asset | debit |
| `1120` | Bank Account (Main) | asset | debit |
| `1130` | Student Accounts Receivable | asset | debit |
| `1210` | Fixed Assets & Equipment | asset | debit |
| `1219` | Accumulated Depreciation | asset | credit |
| `2110` | Salaries Payable | liability | credit |
| `2120` | Student Advances | liability | credit |
| `2130` | Accounts Payable (Vendors) | liability | credit |
| `3100` | School Capital & Accumulated Surplus | equity | credit |
| `4100` | Tuition Fee Income | income | credit |
| `4200` | Admission Fee Income | income | credit |
| `4300` | Exam & Late Fine Income | income | credit |
| `4400` | Other Income & Donations | income | credit |
| `5100` | Staff & Teachers Salary Expense | expense | debit |
| `5200` | Building Rent | expense | debit |
| `5300` | Utility Bills | expense | debit |
| `5400` | Repairing & Maintenance | expense | debit |
| `5500` | Entertainment Expenses | expense | debit |
| `5600` | Stationery & Exam Papers | expense | debit |
| `5700` | Transport & Fuel | expense | debit |
| `5800` | Depreciation Expense | expense | debit |

---

## 2. Verified Double-Entry Posting Matrix

| Transaction | Debit | Credit | Atomicity / Risk |
|---|---|---|---|
| Operational Fee Payment (`api.ts:3867`) | `1110`/`1120` (or `2120` apply adv) | `4100`/`4200`/`4300`/`4400`/`2120` | Bypasses `1130` AR |
| ERP Fee Invoice (`erpService.ts:1220`) | `1130` AR | `4100`/`4200`/`4300` | Insert→JE→update (no rollback on JE fail) |
| ERP Fee Payment (`erpService.ts:1460`) | `1110`/`1120` | `1130` + `2120` unalloc | Atomic RPC (`collect_fee_payment_atomic`) |
| Fee Refund (`erpService.ts:1758`) | `2120` (adv) / `4100` (fee) | `1110`/`1120` | Reopens applied invoices in operational sync |
| Other Income (`erpService.ts:2205`) | `1110`/`1120` | Selected `4xxx` | **Fixed:** inserts row first, deletes on JE fail |
| Direct Expense (`erpService.ts:2350`) | Selected `5xxx` | `1110`/`1120`/`2130` | **Fixed:** inserts row first, deletes on JE fail |
| Vendor Bill (`erpService.ts:2860`) | Selected `5xxx` | `2130` AP | **Risk:** JE posted before bill insert |
| Vendor Payment (`erpService.ts:2985`) | `2130` AP | `1110`/`1120` | **Risk:** JE posted before payment insert |
| Contra Transfer (`erpService.ts:3250`) | Bank COA / `1110` | `1110` / Bank COA | Does not duplicate expense totals |
| Payroll Run (`erpService.ts:3540`) | `5100` Salary | `2110` (net) + **fallback mis-post** | **Risk:** `advanceRecovery`→`2110`, `deductions`→`2130` AP! |
| Payroll Payment (`erpService.ts:3760`) | `2110` | `1110`/`1120` | Clears `total_net` only |
| Depreciation (`erpService.ts:3910`) | `5800` | `1219` | **Risk:** JE posted before entry insert |
| Reversal (`erpService.ts:1140`) | Mirror swap | Mirror swap | Atomic RPC (`reverse_journal_entry_atomic`) |

---

## 3. Challan Arrears & Balance Safety Rules
- **Bulk Challan (`!useSingle`):** Filters prior records via `isFeeRecordOnOrAfterLaunch` (`2027-01-01+`); uses **`billedPendingBalance` only** (zero phantom unbilled months); shows explicit month labels (`Prev. Arrears (Jan 2027)`) + unpaid notice strip; uses `resolveReceivedAmount(matchedCycle)`; honors custom `dueDateOverride` with zero UTC shift; **no late fine when `today < dueDate`**.
- **Single Challan (`useSingle`):** Keeps invoice `totalPayable` and `signedBalance` untouched (zero double counting); shows separate amber memo strip via `getStudentPreviousDuesInvoices` (`Previous Unpaid Fee: Jan 2027 (Rs 2,500) • Total w/ Arrears: Rs 5,000`).
- **Signed Balance & Advance Credit:** `resolveSignedChallanBalance(totalDue, paid, advanceBalance)` ensures `+CREDIT Rs X (Advance Credit)` is identical across 2×A5, A4, 80mm, PDF, and WhatsApp/SMS.
