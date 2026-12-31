# API Architecture & Dependency Graph (Diagram F)

> Covers **all active APIs** (`src/lib/api.ts` 124 exports, 3 Edge Functions, 11 `SECURITY DEFINER` RPCs, Python PDF server `:8787`, 20 Tauri Rust commands) plus **legacy/optional APIs** (`backend/`, `backend_rust/`).

---

## Diagram F — API Dependency Graph

```mermaid
flowchart LR
  UI["React Pages & Components"] --> API["src/lib/api.ts\n(124 exports)"]
  UI --> DM["src/lib/DataManager.ts"]
  UI --> ERPS["src/lib/accounting/erpService.ts"]
  UI --> SAAS["src/lib/saas/tenantManager.ts"]
  UI --> PDFC["src/lib/pdf/pythonPrintClient.ts"]
  UI --> FCM["src/lib/notifications/fcmPushService.ts"]
  UI --> UPD["src/lib/updater/updateService.ts"]
  UI --> RST["src/lib/rustReports.ts"]
  UI --> AI["src/lib/ai/geminiHomeworkSummarizer.ts"]
  DM --> API
  API --> STORE["reactiveStore.ts"]
  STORE --> SBS["src/lib/supabase/supabaseSync.ts"]
  ERPS --> SB["Supabase PostgREST +\n6 ERP RPCs"]
  SBS --> SB2["Supabase PostgREST (17 tables)\n+ Realtime + Storage"]
  API --> AUTH_EF["Edge Fn: bls-auth"]
  ACT["ActivationContext"] --> ACT_EF["Edge Fn: bls-activation"]
  FCM --> PUSH_EF["Edge Fn: bls-push (NO AUTH!)"]
  API --> PUSH_EF
  PDFC --> PY["Python :8787\n(server.py)"]
  PDFC -. "800ms offline fallback" .-> CSPDF["clientA4PdfEngine.ts"]
  RST --> TAURI["Tauri Rust (20 cmds)"]
  UPD --> GH["GitHub Releases + app_releases"]
  AI --> GEM["Google Gemini 2.5 Flash"]
```

---

## 1. Active `src/lib/api.ts` Surface (124 Exports, 5,034 Lines)

| Domain | Count | Representative Exports | Write Target |
|---|---:|---|---|
| Transport, Sanitize & Sync | 9 | `sanitizeText`, `sanitizeUrl`, `sanitizeRecordFields`, `executeLocalWrite`, `fetchAPI`, `applyRemoteDeltaToStorage`, `sanitizeUser`, `hydrateSupabaseDatabase`, `syncResourceFromSupabase` | Local store + Supabase outbox |
| Users, Auth & Profile | 15 (+1 type) | `getAllUsers`, `createUser`, `updateOwnProfile`, `updateUser`, `changeOwnPassword`, `deleteUser`, `resolveStudentToParentSession`, `loginUser`, `bulkPromoteClassWithRollover` | `users` (+ atomic ID RPC) |
| Classes & Teacher Allocations | 12 | `getAllClasses`, `createClass`, `updateClass`, `deleteClass`, `getTeacherClasses`, `assignClassToTeacher`, `removeClassFromTeacher` | `classes`, `teacher_classes` |
| Homework & Submissions | 13 | `createHomework`, `updateHomework`, `deleteHomework`, `createSubmission`, `updateSubmission` | `homework`, `submissions` |
| Fees & Finance | 11 | `createFeeRecord`, `updateFeeRecord`, `addPaymentToFeeRecord`, `softDeleteFeeRecord`, `restoreFeeRecord`, `deleteFeeRecord`, `getRevenueLeakage`, `getOverdueRecords` | `fee_records` |
| ERP Bridges | 5 | `resolveOperationalFeeIncomeCode`, `resolveOperationalExpenseCode`, `recordFeeCollectionToErp`, `recordExpenseToErp`, `syncOperationsToErpGl` | `journal_entries`, `expense_entries` |
| Expenses & Contra Transfers | 8 | `createExpense`, `updateExpense`, `deleteExpense`, `softDeleteExpense`, `restoreExpense`, `recordContraTransfer` | `expenses` |
| Daily Closings | 3 | `getAllDailyClosings`, `saveDailyClosing`, `reopenDailyClosing` | `daily_closings` |
| Activity Logs | 2 | `getAllActivityLogs`, `recordActivityLog` | `activity_logs` |
| Announcements | 4 | `getAllAnnouncements`, `createAnnouncement`, `updateAnnouncement`, `deleteAnnouncement` | `announcements` |
| Attendance | 5 | `getAllAttendance`, `getAttendanceByDate`, `getAttendanceByClass`, `createAttendance`, `updateAttendance` | `attendance_records` |
| Exam Results | 8 | `getAllExamResults`, `createExamResult`, `updateExamResult`, `deleteExamResult`, `getAverageResultByClass` | `exam_results` |
| Admissions & Inquiries | 14 | `createAdmission`, `updateAdmission`, `createContactInquiry`, `updateContactInquiry` (+ aliases) | `admissions`, `contact_inquiries` |
| News & Inventory | 11 | `createNews`, `updateNews`, `createInventoryItem`, `updateInventoryItem`, `deleteInventoryItem` | `news_items`, `inventory_items` |
| Parent Notifications | 4 | `getAllParentNotifications`, `createParentNotification` (triggers FCM), `markParentNotificationRead` | `parent_notifications` |

*(Exact count verified: **124** exported functions/consts + `SelfServiceProfileUpdate` interface.)*

---

## 2. Supabase PostgreSQL RPCs (`SECURITY DEFINER`, 11 RPCs + 9 Trigger Functions)

| RPC Name | Arguments | Caller | Purpose |
|---|---|---|---|
| `authenticate_campus_user` | `p_tenant_id, p_identifier, p_secret` | Server/Edge | Secure campus credential check |
| `next_campus_identifier` | `p_tenant_id, p_kind, p_prefix, p_pad` | `supabaseSync.ts` | Collision-safe atomic IDs (`campus_id_counters`) |
| `hard_delete_zero_history_user` | `p_tenant_id, p_user_id` | Lifecycle | Safe delete only when 0 history exists |
| `increment_tenant_ai_usage` | `p_tenant_id` | `tenantManager.ts` | Monthly AI quota increment |
| `seed_tenant_accounting_defaults` | `p_tenant_id` | `erpService.ts:719` | Seeds 21 COA + FY + 12 periods + settings |
| `post_journal_entry_atomic` | `p_tenant_id, p_entry_date, ... p_lines, p_idempotency_key` | `erpService.ts:1041` | Balanced atomic double-entry posting |
| `reverse_journal_entry_atomic` | `p_tenant_id, p_journal_id, p_reversed_by, p_reason` | `erpService.ts:1154` | Atomic contra-reversal |
| `collect_fee_payment_atomic` | `p_tenant_id, p_student_id, ... p_allocations, p_idempotency_key` | `erpService.ts:1491` | Atomic ERP payment + allocation + JE |
| `get_student_fee_history` | `p_tenant_id, p_student_id, p_from_date, p_to_date` | `erpService.ts:1682` | Student ERP ledger history |
| `get_financial_statements` | `p_tenant_id, p_from_date, p_to_date` | `erpService.ts:4350` *(unused by UI hook)* | Trial Balance, P&L, Balance Sheet |
| `reset_tenant_data_keep_users` | `p_tenant_id, p_include_accounting, p_include_operations, p_include_fee_records, p_actor_id` | `resetDataKeepUsers.ts:162` | Safe tenant reset keeping users/classes/config |

---

## 3. Supabase Edge Functions (3 Endpoints)

| Function | Methods / Actions | Auth | Status & Risk |
|---|---|---|---|
| `bls-auth` | `GET` health; `POST` `login`, `verify`, `refresh`, `change_password` | HS256 JWT (12h) + PBKDF2-SHA256 | `IMPLEMENTED AND VERIFIED` *(per-isolate rate limit; full-tenant scan on login)* |
| `bls-activation` | `GET` public key; `POST` sign Ed25519 v2 token | HS256 JWT + live DB check (`admin`/`principal`/`superadmin`) | `IMPLEMENTED AND VERIFIED` |
| `bls-push` | `POST` `register`, `unregister`, `send` | **NONE (CRITICAL!)** | `IMPLEMENTED AND VERIFIED` *(unauthenticated — `x-bls-push-secret` CORS header never checked)* |

---

## 4. Python Local PDF Server (`backend_python/server.py`, `127.0.0.1:8787`)

| Method | Paths | Engine Function | Limits / Auth |
|---|---|---|---|
| `GET` | `/health` | Health JSON | Public |
| `POST` | `/api/pdf/challan`, `/pdf/challan`, `/challan`, `*/challans` | `generate_a4_3part_challan_pdf` | Max 60 items, 16MB body |
| `POST` | `/api/pdf/receipt`, `/pdf/receipt`, `/receipt` | `generate_a4_receipt_pdf` | 16MB body |
| `POST` | `/api/pdf/report`, `/pdf/report`, `/report` | `generate_a4_report_pdf` | 16MB body |
| `POST` | `/api/pdf/id-cards`, `/pdf/id-cards`, `/id-cards` | `generate_a4_id_cards_pdf` | Max 250 items |

*(Note: `pythonPrintClient.ts` sends zero auth headers; enabling `BLS_PDF_TOKEN` on server causes silent HTTP 401 failover to `clientA4PdfEngine.ts`.)*

---

## 5. Tauri v2 Desktop Rust Commands (`src-tauri/src/main.rs:1089-1110`, 20 Commands)

`get_system_info`, `check_activation_status`, `activate_user_session`, `admin_create_user`, `admin_purge_all_mock_data`, `get_network_topology`, `start_lan_discovery` *(drops `tenantId` arg!)*, `get_discovered_peers`, `query_native_sqlite`, `record_mutation`, `get_pending_sync_mutations`, `apply_remote_delta`, `compact_sync_changelog`, `broadcast_lan_mutation`, `request_lan_sync`, `get_academic_report`, `get_financial_report` *(includes soft-deleted fees!)*, `get_student_card_report`, `download_and_launch_installer`, `save_and_open_pdf`.

---

## 6. Legacy / Optional Backends (Disabled by Default)

- **`backend/` (Express 5 + Prisma 5 + Socket.IO, `:3001`):** `GET /health`, `POST /auth/login`, public `POST /admissions` & `/contactInquiries`, CRUD `GET/POST/PATCH/DELETE /:resource(/:id)` across 15 Prisma models. *(Unmodeled `isArchived`/`sessionRevokedBefore`/`tenantId` fields; `backend/dev.db` tracked in git.)*
- **`backend_rust/` (Axum + SQLx SQLite + `socketioxide`):** `GET /health`, `GET /ws?token=...`, `POST /api/auth/login`, `/api/auth/register`, `GET /api/auth/me`, CRUD `/:resource(/:id)`. **`POST` and `PATCH` are stubs that do NOT persist to SQLite!**
