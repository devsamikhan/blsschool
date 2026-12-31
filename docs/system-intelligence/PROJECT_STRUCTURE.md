# Project Structure & Codebase Map

> **Root:** `c:\Users\Latif Ullah Khan\Documents\blsschool-main - Copy`  
> **Classification Rule:** Every major directory & orphaned/legacy file is flagged explicitly as **ACTIVE**, **OPTIONAL/LEGACY**, or **UNROUTED/ORPHANED**.

---

## 1. Monorepo Layout

```text
blsschool-main/
├── src/                          [ACTIVE] Main React 18 + Vite + TS frontend (Web/PWA/Tauri/Capacitor)
│   ├── App.tsx                   [ACTIVE] Root router, role guards, module guards, lazy page imports
│   ├── main.tsx                  [ACTIVE] Entry point (imports socket.ts unconditionally)
│   ├── contexts/                 [ACTIVE] AuthContext, LanguageContext, ActivationContext
│   ├── components/               [ACTIVE] Domain modals/panels + ui/ shadcn primitives
│   │   ├── accounting/           [ACTIVE] 5 ERP panels + useAccountingErp hook
│   │   ├── admin/                [ACTIVE] Admission, Bulk Import, WhatsApp, User Drawer, Approvals
│   │   ├── attendance/           [ACTIVE] QR Scanner, Closed Dialog, Attendance History
│   │   ├── auth/                 [ACTIVE] ForcePasswordChangeModal
│   │   ├── cards/                [ACTIVE] StudentCardModal (shared w/ teachers), TeacherPaySlipModal
│   │   ├── chat/ & messenger/    [ACTIVE] SchoolMessenger (uses wsService.ts), InstitutionalMessenger
│   │   ├── common/               [ACTIVE] AppModal, DataTable, SearchBar, SyncStatus, GlobalUserProfileHost
│   │   ├── dashboard/            [ACTIVE] FinancialPulse
│   │   ├── layout/               [ACTIVE] DashboardLayout, Sidebar, Header, MobileBottomNav, NotificationCenter
│   │   ├── reports/              [ACTIVE] ReportTemplate, SchoolLeavingCertificateModal
│   │   ├── updater/              [ACTIVE] UpdateManagerModal
│   │   └── ProtectedRoute.tsx    [UNROUTED/ORPHANED] Unused duplicate of RequireAuth.tsx
│   ├── lib/                      [ACTIVE] Core business engines, services & adapters (67 files)
│   │   ├── api.ts                [ACTIVE] 5,034 lines, 124 exported APIs/consts
│   │   ├── DataManager.ts        [ACTIVE] Admissions, user relations, classes, homework
│   │   ├── financeEngine.ts      [ACTIVE] 1,783 lines — canonical operational fee & wallet math
│   │   ├── finance/launchConfig.ts [ACTIVE] Jan 2027 launch cycle, 25th+ rule, charge schedules
│   │   ├── accounting/           [ACTIVE] erpTypes, ledgerEngine, erpService (4,669 lines), teacherPayrollEngine
│   │   ├── attendance/           [ACTIVE] qrAttendanceEngine, teacherAttendanceEngine, scannerAudio
│   │   ├── pdf/                  [ACTIVE] 11 PDF/print/QR modules (bulkChallanPrinter, clientA4PdfEngine, etc.)
│   │   ├── supabase/             [ACTIVE] client.ts, supabaseSync.ts (2,572 lines)
│   │   ├── security/             [ACTIVE] rbacEngine, credentialCrypto, serverAuthClient
│   │   ├── saas/                 [ACTIVE] tenantManager.ts
│   │   ├── users/                [ACTIVE] userLifecycleEngine, bulkUserImport, rosterCsvExport, profileAccess
│   │   ├── notifications/        [ACTIVE] fcmPushService, pushNotifier
│   │   ├── p2p/                  [ACTIVE/PARTIAL] tauriP2P, webrtcManager, firebaseSignaling, syncEngine, firebaseConfig
│   │   ├── agents/               [PARTIAL] agentRegistry (32 specs), agentPolicyEngine (local rules, 0 LLM)
│   │   ├── ai/                   [ACTIVE] geminiHomeworkSummarizer (only real LLM call)
│   │   ├── maintenance/          [ACTIVE] resetDataKeepUsers.ts
│   │   ├── updater/              [ACTIVE] updateService.ts
│   │   ├── search/               [ACTIVE] smartSearch.ts
│   │   ├── storage/              [ACTIVE] profilePhotoStorage.ts, localSecureCache.ts
│   │   ├── grading.ts            [ACTIVE] Exam grading, GPA, standing, competition ranks
│   │   ├── reactiveStore.ts      [ACTIVE] 1,569 lines — tenant-namespaced local-first store
│   │   ├── events.ts             [ACTIVE] CustomEvent + BroadcastChannel event bus
│   │   ├── rustReports.ts        [ACTIVE] Tauri report invoke + JS fallback + CSV formula guard
│   │   ├── studentIdentity.ts    [ACTIVE] B-Form, RegNo, fuzzy duplicate detection
│   │   ├── whatsapp.ts & sms.ts  [ACTIVE] Multi-platform WA/SMS launchers
│   │   └── constants.ts          [ACTIVE] BLS_OFFICIAL_SUBJECTS, legacy API_BASE
│   ├── pages/                    [MIXED — see §2 below]
│   ├── services/                 [ACTIVE] cryptoService, firebaseMessaging, localChatDb, voiceRecorder, wsService
│   ├── test/                     [ACTIVE] 45 Vitest test files + setup.ts
│   └── types/                    [ACTIVE] index.ts, messenger.ts
├── supabase/
│   ├── functions/                [ACTIVE] 3 Deno Edge Functions (bls-auth, bls-activation, bls-push)
│   └── migrations/               [ACTIVE] 18 chronological SQL migrations (20261129–20261230)
├── backend_python/               [ACTIVE/OPTIONAL] Local PDF engine (server.py, a4_pdf_engine.py, test_pdf_engine.py)
├── src-tauri/src/                [ACTIVE] Windows Desktop Rust shell
│   ├── main.rs                   [ACTIVE] 20 registered Tauri commands
│   ├── activation.rs             [ACTIVE] Ed25519 v1/v2 activation check
│   ├── daemons.rs                [ACTIVE] UDP 53530 LAN mesh daemon (HMAC-SHA256)
│   ├── db.rs                     [ACTIVE] Embedded SQLite WAL + changelog
│   ├── reports.rs                [ACTIVE] Native SQLite academic/financial/card reports
│   └── discovery.rs              [ORPHANED] Not imported via `mod discovery;` in main.rs
├── android/                      [ACTIVE] Capacitor v8 Android project (com.bls.school.management)
├── public/                       [ACTIVE] PWA icons, manifest, firebase-messaging-sw.js
├── scripts/build-release.ps1     [ACTIVE] Cross-platform release builder (EXE + APK + manifests)
├── backend/                      [OPTIONAL/LEGACY] Express 5 + Prisma 5 + Socket.IO server (dev.db tracked in git!)
├── backend_rust/                 [OPTIONAL/LEGACY] Incomplete Axum + SQLx prototype (POST/PATCH stubs)
└── docs/system-intelligence/     [GENERATED] This 14-file architecture blueprint
```

---

## 2. Routed vs Unrouted / Orphaned Pages (`src/pages/`)

### Active Routed Pages (`src/App.tsx`)
| Area | Routed Files | Route Prefix |
|---|---|---|
| Auth & Shared | `auth/Login.tsx`, `shared/ProfileSettings.tsx`, `public/NotFound.tsx` | `/login`, `/settings`, `*` |
| SuperAdmin | `SuperAdminDashboard`, `SuperAdminTenants`, `SuperAdminPlans`, `SuperAdminReleases` | `/superadmin/*` |
| Admin | `AdminDashboard`, `UserManagement`, `ClassManagement`, `TeacherAssignment`, `AdminSettings`, `AdminBulkOps`, `AdminQrAttendance`, `shared/StudentCardsPage`, `accountant/AccountantFees`, `accountant/AccountantErpHub`, `accountant/AccountantStudentLedger` | `/admin/*` |
| Principal | `PrincipalDashboard`, `PrincipalAttendance`, `shared/TeacherAttendancePage`, `PrincipalClasses`, `shared/StudentCardsPage`, `shared/TeacherCardsPage`, `PrincipalTeachers`, `PrincipalStudents`, `PrincipalReports`, `PrincipalExamResults`, `PrincipalAnnouncements`, `PrincipalNewsManage`, `PrincipalDiaries` | `/principal/*` |
| Vice Principal | `VicePrincipalDashboard`, `shared/TeacherAttendancePage`, `PrincipalAttendance`, `accountant/AccountantFees`, `accountant/AccountantStudentLedger` | `/vice_principal/*` |
| Accountant | `AccountantDashboard`, `AccountantFees`, `AccountantStudentLedger`, `AccountantExpenses`, `AccountantReports`, `AccountantErpHub`, `shared/TeacherAttendancePage`, `shared/TeacherCardsPage` | `/accountant/*` |
| Teacher | `TeacherDashboard`, `TeacherAttendance`, `TeacherHomeworkCreate` | `/teacher/*` |
| Parent | `ParentDashboard`, `student/StudentFees`, `ParentDiary` | `/parent/*` |

*(Note: `admin/InventoryDashboard.tsx` is rendered as a tab inside `AccountantErpHub.tsx`, not as its own standalone route; `/admin/inventory` and `/accountant/inventory` redirect to `?tab=inventory`.)*

### Unrouted / Orphaned Pages (Present in Repo, Unreachable via `src/App.tsx`)
| File | Status | Notes |
|---|---|---|
| `src/pages/admin/AdminActivityLogs.tsx` | `ORPHANED` | `/admin/logs` redirects to `/admin/dashboard` (`App.tsx:259`). |
| `src/pages/teacher/TeacherResultsEntry.tsx` | `ORPHANED` | 880-line exam marks entry UI — teachers cannot reach it! |
| `src/pages/teacher/TeacherAnnouncements.tsx` | `ORPHANED` | Not routed in `App.tsx`. |
| `src/pages/teacher/TeacherDiary.tsx` | `ORPHANED` | Superseded by `TeacherHomeworkCreate.tsx` at `/teacher/diary`. |
| `src/pages/teacher/TeacherHomeworkDetail.tsx` | `ORPHANED` | Not routed. |
| `src/pages/teacher/TeacherHomeworkList.tsx` | `ORPHANED` | Contains dead internal links `/teacher/homework/:id` (`L236, L422`). |
| `src/pages/teacher/TeacherStudentManagement.tsx` | `ORPHANED` | Creates duplicate parents if ever re-enabled. |
| `src/pages/student/StudentDashboard.tsx` | `ORPHANED` | `/student/*` redirects to `/login` (`App.tsx:303`). Contains dead links. |
| `src/pages/student/StudentAnnouncements.tsx` | `ORPHANED` | Disabled student role. |
| `src/pages/student/StudentHomeworkList.tsx` | `ORPHANED` | Disabled student role. |
| `src/pages/student/StudentHomeworkDetail.tsx` | `ORPHANED` | Disabled student role. |
| `src/pages/public/{About,Academics,Admissions,Contact,Gallery,Home,News,Programs,PublicTracker}.tsx` | `ORPHANED` | Public marketing/portal site pages are not wired into `src/App.tsx` (root `/` renders `Login` or dashboard redirect). |
| `src/components/ProtectedRoute.tsx` | `ORPHANED` | Unused duplicate of `RequireAuth.tsx`. |
| `src-tauri/src/discovery.rs` | `ORPHANED` | Not imported in `src-tauri/src/main.rs`; replaced by `daemons.rs`. |

---

## 3. Supabase Migrations Timeline (`supabase/migrations/`)

1. `20261129000001_init_bls_school_lms.sql` — Core operational tables (users, classes, homework, submissions, attendance, fees, expenses, announcements, exam_results, admissions, contact_inquiries, news_items, inventory_items, teacher_classes, daily_closings, activity_logs, parent_notifications).
2. `20261129000002_upgrade_fee_records_and_classes.sql` — Fee columns, class default fee schedule columns.
3. `20261130000001_multi_tenant_saas_control_plane.sql` — `saas_plans`, `saas_tenants`, `saas_invoices`, `app_releases`, `tenant_id` across core tables.
4. `20261202000001_security_integrity_hardening.sql` — Triggers (immutable activity logs, locked attendance).
5. `20261203000001_accounting_erp_schema.sql` — 27 double-entry ERP tables with 40 FK constraints.
6. `20261203000002_accounting_erp_rpcs.sql` — Atomic ERP RPCs (`seed_tenant_accounting_defaults`, `post_journal_entry_atomic`, `reverse_journal_entry_atomic`, `collect_fee_payment_atomic`, `get_student_fee_history`, `get_financial_statements`).
7. `20261206000001_user_security_rbac_hardening.sql` — User security columns & RBAC.
8. `20261221000001_phase_d_strict_rls_blueprint.sql` — Phase D RLS blueprint.
9. `20261222000001_fix_collect_fee_payment_rpc.sql` — Fix `collect_fee_payment_atomic`.
10. `20261224000001_strict_rls_and_remove_header_trust.sql` — Remove header trust (note: live DB currently runs permissive `bls_select/insert/update/delete` & `bls_erp_all` policies; see `DATABASE_ER_DIAGRAM.md`).
11. `20261224000002_fee_duplicate_protection_blueprint.sql` — Fee duplicate protection blueprint.
12. `20261225000001_security_hardening_erp_rpcs_and_views.sql` — Hardened ERP RPCs.
13. `20261225000002_identity_lifecycle_and_atomic_ids.sql` — `campus_id_counters`, `user_sessions`, `authenticate_campus_user`, `hard_delete_zero_history_user`, `next_campus_identifier`, `sync_user_lifecycle_columns`.
14. `20261225000003_seed_role_counters_and_collision_safe_rpc.sql` — Role-specific counters seeded.
15. `20261225000004_profile_photos_storage_bucket.sql` — Supabase Storage bucket `profile-photos`.
16. `20261228000001_device_push_tokens.sql` — `device_push_tokens` table & RLS.
17. `20261230000001_grant_erp_table_privileges.sql` — Restored `SELECT, INSERT, UPDATE, DELETE` grants on all 27 ERP tables for `anon`/`authenticated`.
18. `20261230000002_reset_tenant_data_keep_users.sql` — `reset_tenant_data_keep_users` RPC + transaction-local posted-journal trigger bypass.
