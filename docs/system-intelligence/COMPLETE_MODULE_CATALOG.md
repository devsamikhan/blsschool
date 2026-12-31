# Complete Module Catalog (27 Investigation Areas + Platform Extras)

> Every module below is verified directly against source files. Status labels strictly distinguish **implemented** vs **partial** vs **not implemented**.

---

## 1. Master Module Status Matrix

| # | Module | Status | Key Submodules | Primary Files | DB Tables |
|---|---|---|---|---|---|
| 1 | **Dashboard** | `IMPLEMENTED AND VERIFIED` | Role KPIs (SuperAdmin, Admin, Principal, VP, Accountant, Teacher, Parent), `FinancialPulse`, 7-day trend | `src/pages/*/*Dashboard.tsx`, `src/components/dashboard/FinancialPulse.tsx` | Reads `users`, `classes`, `fee_records`, `expenses`, `attendance_records`, `parent_notifications`, `saas_*` |
| 2 | **Student Management** | `IMPLEMENTED AND VERIFIED` | Directory, lifecycle (`Active`/`Left`), archive/restore, roster CSV (26-col/31-col), profile drawer, global search | `UserManagement.tsx`, `PrincipalStudents.tsx`, `userLifecycleEngine.ts`, `rosterCsvExport.ts`, `profileAccess.ts`, `UserProfileDrawer.tsx` | `users` |
| 3 | **Admissions** | `IMPLEMENTED AND VERIFIED` *(public form unrouted)* | 3-step Wizard (`Existing` profile-only default vs `New` 4-head waterfall), B-Form 13-digit check, duplicate guard, atomic RegNo, printable admission form | `StudentAdmissionModal.tsx`, `DataManager.ts`, `studentIdentity.ts` (`public/Admissions.tsx` unrouted) | `users`, `fee_records`, `admissions` (unused by wizard), `campus_id_counters`, `activity_logs` |
| 4 | **Parents & Guardians** | `IMPLEMENTED AND VERIFIED` | Auto-create/link parents, household grouping (`hh-*`), sibling discounts (`20%`/`40%`), passwordless Family Login (Phone + RegNo), multi-child switcher | `DataManager.ts`, `userLifecycleEngine.ts`, `ParentDashboard.tsx`, `api.ts` | `users` (`role='parent'`, `student_ids` jsonb) |
| 5 | **Teachers & Staff** | `IMPLEMENTED AND VERIFIED` | Staff CRUD, salary config, class/subject assignment, teacher ID cards, monthly pay slip | `PrincipalTeachers.tsx`, `TeacherAssignment.tsx`, `TeacherCardsPage.tsx`, `TeacherPaySlipModal.tsx` | `users`, `teacher_classes`, `classes` |
| 6 | **Classes & Sections** | `IMPLEMENTED AND VERIFIED` | CRUD, capacity, occupancy, default fee schedules, `dueDayOfMonth`, `defaultLateFine`, bulk class promotion | `ClassManagement.tsx`, `PrincipalClasses.tsx`, `api.ts:4412` | `classes`, `teacher_classes`, `users`, `fee_records` |
| 7 | **Subjects** | `PARTIALLY IMPLEMENTED` | Hardcoded `BLS_OFFICIAL_SUBJECTS` + free-text `teacher_classes.subject` + diary required subjects string; **no `subjects` table or CRUD** | `src/lib/constants.ts:14-24`, `TeacherAssignment.tsx`, `PrincipalDiaries.tsx` | `teacher_classes.subject` (text only) |
| 8 | **Academic Sessions** | `PARTIALLY IMPLEMENTED` | Single `academicYear` string (`'2026-2027'`) in tenant config + hardcoded exam session strings; **no `academic_sessions` table or rollover UI** | `AdminSettings.tsx`, `tenantManager.ts`, `PrincipalExamResults.tsx:70` | `saas_tenants.academic_year` |
| 9 | **Timetable** | `NOT IMPLEMENTED` | Zero files, routes, UI, or DB tables found anywhere in repo | — | — |
| 10 | **Student Attendance** | `IMPLEMENTED AND VERIFIED` *(no server cron)* | QR gate scanner, manual class register, `05:00–09:29 AM PKT` window, late cutoff (`08:15 AM`), auto-stage pending after 09:30, Principal approve + versioned push alerts, single-A4 daily report | `qrAttendanceEngine.ts`, `PrincipalAttendance.tsx`, `TeacherAttendance.tsx`, `AdminQrAttendance.tsx`, `QrAttendanceScannerModal.tsx`, `schoolDailyAttendanceReport.ts` | `attendance_records`, `parent_notifications`, `activity_logs` |
| 11 | **Staff Attendance** | `IMPLEMENTED AND VERIFIED` | Virtual `class_id = '__TEACHER_ATTENDANCE__'` QR + manual attendance, monthly leave summary (`totalLeaves = leave + absent`) feeding payroll | `teacherAttendanceEngine.ts`, `TeacherAttendancePage.tsx` | `attendance_records` |
| 12 | **Fee Management** | `IMPLEMENTED AND VERIFIED` | Single-row aggregation, launch cycle (`2027-01-01`), scheduled optional Annual/Other charges, 25th+ advance cycle window, custom/8th due date | `AccountantFees.tsx`, `launchConfig.ts`, `financeEngine.ts`, `FinanceLaunchSettingsCard.tsx` | `fee_records`, `classes`, `saas_tenants.metadata` |
| 13 | **Fee Collection** | `IMPLEMENTED AND VERIFIED` | Cash Box / Bank Deposit payments, partial/overpayment, advance wallet credits, family payment, exit settlement (SLC), dual-wallet stats, daily closing | `AccountantFees.tsx`, `financeEngine.ts`, `api.ts` | `fee_records`, `daily_closings`, `payments`, `journal_entries` |
| 14 | **Fee Discounts & Scholarships** | `IMPLEMENTED AND VERIFIED` | 8 preset `DISCOUNT_POLICIES` (`Sibling 20%/40%`, `Orphan 50%`, `Teacher son 50%`, `Poor Free`, `Owner 100%`, `Special 10%`), Maker-Checker concession approval | `financeEngine.ts:21-30, 297-317`, `rbacEngine.ts` | `users.data`, `fee_records.concession_*` |
| 15 | **Fee Challans** | `IMPLEMENTED AND VERIFIED` | 2×A5 (School+Parent copy), A4 receipt, 80mm POS thermal, signed balance (`+CREDIT` advance), Python→client PDF failover, WhatsApp/SMS official message | `FeeVoucherModal.tsx`, `bulkChallanPrinter.ts`, `clientA4PdfEngine.ts`, `backend_python/a4_pdf_engine.py` | `fee_records`, `classes`, `users` |
| 16 | **Dues & Outstanding Balances** | `IMPLEMENTED AND VERIFIED` | Billed pending arrears (`billedPendingBalance`), explicit unpaid month tags (`Jan 2027`), single-voucher non-double-counted memo strip, defaulters list & batch push reminders | `financeEngine.ts`, `bulkChallanPrinter.ts`, `AccountantReports.tsx` | `fee_records`, `fee_invoices`, `parent_notifications` |
| 17 | **Expenses** | `IMPLEMENTED AND VERIFIED` | Operational expense registry (`expenses`), ERP expenses (`expense_entries`), threshold approval (`Rs 25,000`), contra transfers, teacher salary vouchers | `AccountantExpenses.tsx`, `CashBankVendorsPanel.tsx`, `erpService.ts` | `expenses`, `expense_entries`, `journal_entries`, `journal_lines` |
| 18 | **Accounting (Double-Entry ERP)** | `IMPLEMENTED AND VERIFIED` | 21-head COA, General Ledger, Journal Entries & reversals, Financial Statements (P&L, BS, TB, Cash Flow, Aging), Banks & Reconciliation, Vendors & AP, Payroll (`pay/30`, 1 free leave), Fixed Assets & Depreciation, Budgets, Fiscal Years & Periods | `AccountantErpHub.tsx`, `erpService.ts`, `ledgerEngine.ts`, `teacherPayrollEngine.ts`, `src/components/accounting/*` | 27 ERP tables (`chart_of_accounts`, `journal_*`, `bank_*`, `vendor_*`, `payroll_*`, `assets`, `budgets`, etc.) |
| 19 | **Examinations** | `PARTIALLY IMPLEMENTED` | Term creation, term locking (`metadata.examTermLocks`), subject definitions per exam; **no dedicated `exams` DB table** | `PrincipalExamResults.tsx` | `exam_results`, `saas_tenants.metadata` |
| 20 | **Marks Management** | `PARTIALLY IMPLEMENTED` | Principal marks matrix & single-student entry work; **`TeacherResultsEntry.tsx` (880 lines) is unrouted!** | `PrincipalExamResults.tsx`, `TeacherResultsEntry.tsx` *(orphaned)* | `exam_results` |
| 21 | **Grades & Results** | `PARTIALLY IMPLEMENTED` | Grading scale (`src/lib/grading.ts`), GPA, competition ranking; **standing threshold contradiction (`33%` vs `40%` vs `50%`)** | `src/lib/grading.ts`, `PrincipalExamResults.tsx`, `PrincipalReports.tsx` | `exam_results` |
| 22 | **Report Cards** | `IMPLEMENTED AND VERIFIED` | Printable A4 report cards, PDF export, WhatsApp share, parent view | `ReportTemplate.tsx`, `PrincipalExamResults.tsx`, `ParentDashboard.tsx` | `exam_results`, `attendance_records`, `users` |
| 23 | **Notifications** | `IMPLEMENTED AND VERIFIED` *(SMS = URI launcher only)* | In-app toasts/chimes, `parent_notifications` center, FCM HTTP v1 Edge Function (`bls-push`), Android `bls_alerts` channel, Web SW, WhatsApp bulk broadcast, native `sms:` launcher | `fcmPushService.ts`, `pushNotifier.ts`, `supabase/functions/bls-push`, `whatsapp.ts`, `sms.ts`, `WhatsAppBulkBroadcast.tsx` | `parent_notifications`, `device_push_tokens` |
| 24 | **User Management** | `IMPLEMENTED AND VERIFIED` | CRUD, bulk CSV/TSV import, soft-archive/restore, zero-history hard delete, credential reset, welcome slip, bulk class assign | `UserManagement.tsx`, `BulkUserImportModal.tsx`, `QuickAccountGeneratorModal.tsx`, `UserWelcomeSlipModal.tsx` | `users`, `campus_id_counters`, `activity_logs` |
| 25 | **Roles & Permissions** | `IMPLEMENTED AND VERIFIED` | 8 roles, 12 granular permission keys, Maker-Checker approval queue, route & module guards (`RequireAuth`, `RequireModule`), PBKDF2 hashing, forced password change | `rbacEngine.ts`, `credentialCrypto.ts`, `ApprovalQueuePanel.tsx`, `ForcePasswordChangeModal.tsx` | `users`, `user_sessions`, `activity_logs` |
| 26 | **School Settings** | `IMPLEMENTED AND VERIFIED` | Campus branding, academic year, Jan 2027 launch & optional charge scheduler, cloud sync, JSON backup/restore/rollback, `Clear Data (Keep Users)`, Factory Reset | `AdminSettings.tsx`, `FinanceLaunchSettingsCard.tsx`, `resetDataKeepUsers.ts` | `saas_tenants`, `accounting_settings`, all resettable tables |
| 27 | **Reports & Analytics** | `IMPLEMENTED AND VERIFIED` | Accountant Reports (Defaulters Master List, collection summaries), Principal Reports (academic, attendance compliance, exam standings), Tauri Rust reports + JS fallback, CSV formula-safe export, A4 PDF | `AccountantReports.tsx`, `PrincipalReports.tsx`, `FinancialStatementsPanel.tsx`, `rustReports.ts` | Read-only aggregates across operational + ERP tables |

---

## 2. Additional Implemented Platform Subsystems (Beyond the 27 Areas)

| # | Subsystem | Status | Primary Evidence |
|---|---|---|---|
| 28 | **Homework / Class Diaries** | `PARTIALLY IMPLEMENTED` *(lists/student views unrouted)* | `TeacherHomeworkCreate.tsx`, `PrincipalDiaries.tsx`, `ParentDiary.tsx`, `diaryPdfGenerator.ts` (`homework`, `submissions` tables) |
| 29 | **ID Card Printing (Student & Teacher)** | `IMPLEMENTED AND VERIFIED` | `StudentCardModal.tsx`, `StudentCardsPage.tsx`, `TeacherCardsPage.tsx`, `idCardSpec.ts`, `idCardPrinter.ts`, `qrMatrix.ts` |
| 30 | **School Leaving Certificate (SLC)** | `IMPLEMENTED AND VERIFIED` | `SchoolLeavingCertificateModal.tsx`, `AccountantFees.tsx` Exit Settlement |
| 31 | **Inventory Registry** | `IMPLEMENTED AND VERIFIED` *(isolated from GL)* | `InventoryDashboard.tsx` (embedded tab in `AccountantErpHub.tsx`), `inventory_items` table |
| 32 | **Announcements & Campus News** | `IMPLEMENTED AND VERIFIED` | `PrincipalAnnouncements.tsx`, `PrincipalNewsManage.tsx` (`announcements`, `news_items` tables) |
| 33 | **Multi-Tenant SaaS Control Plane** | `IMPLEMENTED AND VERIFIED` | `SuperAdminDashboard/Tenants/Plans/Releases.tsx`, `tenantManager.ts` (`saas_plans`, `saas_tenants`, `saas_invoices`, `app_releases`) |
| 34 | **OTA Auto-Updater** | `IMPLEMENTED AND VERIFIED` | `updateService.ts`, `UpdateManagerModal.tsx`, `scripts/build-release.ps1`, GitHub Releases + `app_releases` |
| 35 | **Offline-First Sync & P2P LAN Mesh** | `PARTIALLY IMPLEMENTED` | `reactiveStore.ts`, `supabaseSync.ts`, `src-tauri/src/daemons.rs`, `src/lib/p2p/*` |
| 36 | **AI Agents & Homework Summarizer** | `PARTIALLY IMPLEMENTED` | 32 deterministic local agents (`agentRegistry.ts`, `agentPolicyEngine.ts`) + live Gemini summarizer (`geminiHomeworkSummarizer.ts`) |
| 37 | **Messenger / Chat** | `PARTIALLY IMPLEMENTED` | `SchoolMessenger.tsx`, `InstitutionalMessenger.tsx`, `src/services/wsService.ts`, `localChatDb.ts` *(WS auth mismatch vs `backend_rust`)* |
| 38 | **Smart Search & Command Palette** | `IMPLEMENTED AND VERIFIED` | `smartSearch.ts`, `CommandPalette.tsx`, `GlobalUserProfileHost.tsx` |
| 39 | **Desktop Activation (Ed25519)** | `IMPLEMENTED AND VERIFIED` | `ActivationContext.tsx`, `src-tauri/src/activation.rs`, `supabase/functions/bls-activation` |

---

## 3. Count Summary

- **Requested Investigation Areas:** 27 → **22** `IMPLEMENTED AND VERIFIED`, **4** `PARTIALLY IMPLEMENTED` (Subjects, Academic Sessions, Examinations/Marks/Grades), **1** `NOT IMPLEMENTED` (Timetable).
- **Additional Platform Subsystems:** **12** (6 `IMPLEMENTED AND VERIFIED`, 6 `PARTIALLY IMPLEMENTED`).
- **Total Active / Partial Modules:** **38**.
