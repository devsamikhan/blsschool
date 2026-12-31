# Business Logic & Formula Map

> Exact verified business rules, mathematical formulas, validations, DB/API dependencies, and failure scenarios across every active module.

---

## 1. Student Admission & Enrollment (`DataManager.ts:938-1485`, `StudentAdmissionModal.tsx`)
- **Purpose:** Register existing or fresh students with parent linking, B-Form validation, duplicate protection, and optional initial 4-head challans.
- **Inputs:** `regNo`, `name`, `fatherName`, `classId`, `phone`, `whatsappPhone`, `bFormNumber`, `fatherCnic`, `admissionDate`, `admissionEntryMode` (`'existing'` | `'new'`), `skipInitialMonthlyChallan`, `admissionFee`, `monthlyFee`, `annualCharges`, `otherCharges`, `discountType`, `initialFeeCollected`, `initialFeeMode`, `allowDuplicateIdentity`.
- **Rules & Calculations:**
  - Strict 13-digit NADRA B-Form (`XXXXX-XXXXXXX-X`) required in `StudentAdmissionModal` and `admitStudentWithInitialFees`.
  - Duplicate guard (`findDuplicateStudentMatches`, `includeArchived: true`): `hard` (exact B-Form/RegNo — never overridable) vs `strong` (name+father OR name+class+phone — override flag required).
  - **`existing` mode (default before `2027-01-01`):** `admissionFee = annualCharges = otherCharges = 0`, **`skipInitialChallans = true` by default** (0 `feeRecords`, 0 `payments`, 0 `expenses`, 0 `journalEntries`). Stores `monthlyFee` on student profile for future Bulk Challans. Opt-in checkbox creates 1 monthly challan only.
  - **`new` mode:** 4-head waterfall: `admission` → discounted `monthly` → `annual` → `other` → excess `advance`.
  - Pre-launch dates clamp forward to `launchConfig.launchStartDate` (`2027-01-01`).
- **Failure Scenarios / Bugs:** Atomic IDs allocated *before* duplicate/in-flight check (burns counter sequence); compensating rollback calls permission-gated `deleteUser` (silently leaves orphans if actor lacks `users.archive`); `initialVoucherNo` uses local timestamp/count instead of atomic RPC.

## 2. Class Promotion & Rollover (`src/lib/api.ts:4412-4562`)
- **Rules:** Moves students from `sourceClassId` to `targetClassId`, updates `monthlyFee` and pending fee records.
- **Failure Scenarios / Bugs:** Non-atomic sequential loop (mid-loop error leaves half-promoted class); ignores `launchConfig` (uses `new Date().getFullYear()`); does not update `class.studentIds`.

## 3. Discounts & Scholarships (`src/lib/financeEngine.ts:21-30, 297-317`)
- **Formula (`calculateDiscountedFee`):**
  - `Sibling 20%`: `Math.round(fee * 0.8)`
  - `Sibling 40%`: `Math.round(fee * 0.6)`
  - `Orphan 50%` / `Teacher son 50%`: `Math.round(fee * 0.5)`
  - `Poor Free` / `Owner Discount 100%`: `0`
  - `Special Discount 10%`: `Math.round(fee * 0.9)`
  - Rounding uses whole-rupee `Math.round()` (inconsistent with 2-decimal `roundMoney()` used in ledger).
- **Governance:** Concession changes route through Maker-Checker `reviewApprovalRequest` (`fee_concession_change`, `rbacEngine.ts`).

## 4. Launch Cycle, 25th+ Advance Window & Scheduled Charges (`src/lib/finance/launchConfig.ts`)
- **Default:** `launchStartDate = '2027-01-01'`, `annualCharges.enabled = false`, `otherCharges.enabled = false`.
- **`getEffectiveBillingCycle(tenant, now)`:** Clamps dates before `2027-01` forward to `January 2027`.
- **`getSuggestedChallanCycle(tenant, now)`:** When `now >= launchStartDate` AND `now.getDate() >= 25`, advances +1 calendar month (`isAdvanceWindow: true`); before launch day (e.g., Dec 30, 2026), returns `Jan 2027` with `isAdvanceWindow: true`.
- **`isChargeActiveForCycle(charge, month, year)`:** Requires `enabled === true && year === collectionYear && (collectionMonth === null || month === collectionMonth)`.

## 5. Fee Generation, Late Fines, Arrears & Advance Wallet (`src/lib/financeEngine.ts`, `bulkChallanPrinter.ts`)
- **`resolveReceivedAmount(fee)`:** `payments.length > 0 ? roundMoney(max(0, Σ signed p.amount)) : roundMoney(sanitizeMoney(fee.paid))`.
- **`reconcileFeeTotals(records)`:** Excludes `isDeleted` and `isAdvanceFeeRecord`. `variance = totalInvoiced - (totalCollected + totalPending)`. Reconciled when `|variance| < 0.01`.
- **`computeLateFineSuggestion(dueDate, dueDay=8, defaultFine=300)`:** `0` when `refDate <= dueDate` (prevents late fines on advance-printed challans!).
- **`calculateMultiMonthArrears` (Bulk):** Scans prior 12 months (`i=1..12`, never current month). `computeChallanChargeBreakdown` and `bulkChallanPrinter.ts` use **only `billedPendingBalance`** (real invoiced on/after launch, NEVER estimated unbilled pre-2027 months).
- **`getStudentPreviousDuesInvoices` (Single Challan):** Lists unpaid prior `monthly` invoices on/after launch as a **separate informational memo** (`prevArrearsAmount`, `prevUnpaidMonths`, `combinedWithArrears`) without altering the invoice's own `totalPayable` or `signedBalance` (prevents double counting).
- **`resolveSignedChallanBalance(total, paid, advanceBalance)`:** `signedBalance = roundMoney(paid - total)`; promotes advance wallet credit into `+CREDIT` display when `signedBalance === 0 && advanceBalance > 0`.
- **Daily Closing (`calculateDailyClosingState`):** Accumulates opening balances + daily cash/bank inflows/outflows; flags `tamperDetected: true` if stored closed figures diverge by `> 0.005`.

## 6. Expenses & Double-Entry Accounting (`erpService.ts`, `ledgerEngine.ts`)
- **Expense Approval Threshold:** Default `Rs 25,000` (`accounting_settings.expense_approval_threshold`). Non-admin expenses above threshold save as `'pending'` with no JE until approved by `admin`/`principal`/`superadmin` (Maker-Checker).
- **Financial Statements (`computeFinancialStatementsFromLedger`):**
  - P&L: `totalIncome = Σ(periodCr - periodDr)`, `totalExpense = Σ(periodDr - periodCr)`, `netSurplus = totalIncome - totalExpense`.
  - Balance Sheet: `totalAssets = Σ(cumDr - cumCr)`, `totalLiabilities = Σ(cumCr - cumDr)`, `totalEquityAndSurplus = totalEquity + priorNetSurplus + netSurplus`.
  - `is_balanced` checked strictly (`tbDr === tbCr`, `assets === liab + equity`).
- **Pre-Launch Visibility (`useAccountingErp.ts`):** Defaults `showPreLaunch = true` before `launchStartDate` (Dec 30–31, 2026) so newly entered expenses/income never silently vanish; defaults `false` starting `2027-01-01` with 1-click toggle when pre-launch rows exist.
- **Failure Modes:** JE-before-row order in `createVendorBill`, `payVendorBill`, `runMonthlyPayroll`, `postAssetDepreciation` can leave orphaned JEs; `syncOperationsToErpGl` passes `isAdmin: true` + case-sensitive `'Pending Approval'` check.

## 7. Teacher Payroll (`src/lib/accounting/teacherPayrollEngine.ts`)
- **Exact Rule (1 free leave/month; deduct starting at ≥ 2 leaves):**
  - `triggerThreshold = max(2, freeLeaves + 1)` (default `2`)
  - `chargeableLeaves = totalLeaves >= triggerThreshold ? max(0, totalLeaves - freeLeaves) : 0`
  - `perDayRate = grossPay > 0 ? roundMoney(grossPay / 30) : 0`
  - `leaveDeduction = leaveRuleApplied && grossPay > 0 ? roundMoney((grossPay / 30) * chargeableLeaves) : 0`
  - `totalEarnings = grossPay + bestTeacherAllowance + otherAllowance`
  - `totalDeductions = leaveDeduction + insuranceDeduction + advanceRecovery + otherDeduction`
  - `netBalance = max(0, roundMoney(totalEarnings - totalDeductions))`
- **Source:** `totalLeaves = leaveDays + absentDays` from `summarizeTeacherMonthAttendance()` (`__TEACHER_ATTENDANCE__`).
- **Default COA:** 23 system heads (`DEFAULT_COA_SPECS` / `buildDefaultCoa` in `ledgerEngine.ts`), including `1150` Staff Salary Advances and `2140` Payroll Deductions Clearing (live SQL seed backfill pending — see [DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md) Phase 1).
- **Failure Modes:** Posted `PayrollItem` still omits persisted `leaveDeduction` breakdown (Phase 2 migration); operational fee bridge bypasses `1130` AR (`H-26`). *(Insert-first + rollback JE safety fixed in `erpService.ts` for `H-18`.)*

## 8. Student & Teacher Attendance (`qrAttendanceEngine.ts`, `teacherAttendanceEngine.ts`)
- **PKT Window:** `05:00 AM` (`300m`) to `09:29 AM` (`569m`) in `Asia/Karachi`; closed at `09:30 AM` (`570m`).
- **Late Cutoff:** `08:15 AM` (`495m`) default (`minutes >= cutoff ? 'late' : 'present'`).
- **Auto-Stage:** `autoStageAttendanceAfterCutoff` locks unapproved registers to `'pending_principal'` after 09:30 AM — triggered only when Principal visits `PrincipalAttendance.tsx` (no server cron).
- **Approval & Alerts:** `approveClassAttendanceAndNotifyParents` marks remaining active students `'absent'`, locks register, sends `channel: 'push'` notifications with versioned correction tags (`-v2`).
- **Date Boundaries:** `todayPktYmd()` (`Asia/Karachi` with `UTC+5` fallback) now enforces PKT dates in `qrAttendanceEngine.ts` and `teacherAttendanceEngine.ts` (`M-13`). Teacher QR index tracks duplicate-key collisions (`duplicateKeys`, `collisionsByKey`).
- **Remaining:** `PrincipalAttendance.tsx` auto-stage runs client-side (no server cron). *(`AdminQrAttendance.tsx` `late` inclusion fixed for `H-10`; `TeacherAttendancePage.tsx` locked-register duplicate bug fixed for `H-09`.)*

## 9. Examinations, Grading & Results (`src/lib/grading.ts`, `PrincipalExamResults.tsx`, `PrincipalReports.tsx`)
- **Conflict Verified:**
  - `grading.ts:40-45` (`autoStanding`): `>= 50` `PROMOTED`, `>= 33` `PROBATION`, `< 33` `HELD` *(used by unrouted `TeacherResultsEntry.tsx`)*.
  - `PrincipalExamResults.tsx`: hardcodes `pct >= 40 ? 'PROMOTED' : 'HELD'`.
  - `PrincipalReports.tsx:256`: counts `entry.standing === 'PROMOTED' || pct >= 40` (ignores explicit `HELD` override!).

## 10. School Leaving Certificate (`SchoolLeavingCertificateModal.tsx`)
- Deterministic serial `SLC-YYYY-XXXXXX`, active-status check, pending-dues override checkbox, CNIC masked on WhatsApp share.
- **Failure Mode:** `AccountantFees.tsx` Exit Settlement lacks `submitLockRef` double-click guard.
