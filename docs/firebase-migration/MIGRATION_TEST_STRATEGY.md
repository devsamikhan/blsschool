# Migration Test & Acceptance Strategy

> Zero cutover may proceed unless **100%** of mandatory gates below pass in Staging.

---

## 1. Test Categories & Mandatory Acceptance Gates

| Category | Test Cases | Pass Criteria |
|---|---|---|
| **Data Completeness (51 Tables)** | Compare live row counts + SHA-256 digests (`users`, `classes`, `fee_records`, `parent_notifications`, `attendance_records`, `activity_logs`, `accounting_audit_logs`, `campus_id_counters`, `app_releases`, `saas_tenants`, `chart_of_accounts`, etc.) | **100% exact row match** (`0` missing, `0` dropped orphans) |
| **Financial Reconciliation** | Run identical reconciliation SQL + `get_financial_statements()` on Supabase vs Cloud SQL | `fee_invoiced = 534,675.00`, `tb_variance = 0.0000`, `0.0000` delta across all monetary sums |
| **Immutability Triggers** | Attempt `UPDATE`/`DELETE` on `accounting_audit_logs`, `activity_logs`, posted `journal_entries`/`journal_lines`, locked `attendance_records`; `INSERT` into closed period | **All 6 blocked** with expected PG trigger exception |
| **Auth & Credential Preservation** | Test login for: (1) `superadmin` (hashed legacy pw), (2) `admin` (100k PBKDF2), (3) `accountant` (pw + PIN), (4) `parent` (`100k` PBKDF2), (5) `parent` (`10k` PBKDF2 → verifies silent rehash to `100k`!), (6) `parent` (legacy plaintext hashed at export), (7) verified Family Login (Phone+RegNo, siblings linked, unrelated same-phone excluded!), (8) `student` login blocked, (9) invalid pw rate-limited at attempt 9 across cold restarts | **9/9 PASS** · `0` plaintext creds left in Cloud SQL `users` |
| **Password Change & Revocation** | Self `change-password` (requires `currentPassword`!), admin reset (`mustChangePassword: true`), old ID token rejected after `revokeRefreshTokens(uid)` | **3/3 PASS** |
| **Multi-Tenant & 7-Role RBAC** | Automated matrix calling Cloud Run endpoints as `superadmin`, `admin`, `principal`, `vice_principal`, `accountant`, `teacher`, `parent`, `student`, `anon` across own-tenant and cross-tenant IDs | **Zero unauthorized 2xx responses** · `parent` never sees classmates or credential hashes |
| **API / RPC Parity (9 RPCs)** | Smoke-test `post_journal_entry_atomic`, `reverse_journal_entry_atomic`, `collect_fee_payment_atomic`, `get_student_fee_history`, `get_financial_statements`, `seed_tenant_accounting_defaults`, `next_campus_identifier`, `increment_tenant_ai_usage`, `reset_tenant_data_keep_users` (staging tenant only!) | Identical JSON output, atomic rollback on bad line, sequential counter never collides |
| **Realtime & Offline Sync** | Create/edit offline → queue in outbox → reconnect → verify idempotent flush + RTDB `sync_tick` fires second browser pull within ~2s; verify `launchConfig.ts` outbox purge reads `e.item`; verify account switch clears RTDB listener & ID token | **Zero duplicate records**, **zero lost offline writes**, **zero cross-tenant leaks** |
| **Storage (`profile-photos`)** | Upload valid 100 KB JPEG, reject >512 KB, reject `.svg`/`.exe`, reject cross-tenant upload, verify public URL renders | **5/5 PASS** |
| **Push Notifications (FCM)** | `POST /api/push/{register,unregister,send}` with unauth (401), wrong tenant (403), parent sending (403), staff sending (200); verify live Android APK receives sleep-mode alert + Web Push works once `VITE_FIREBASE_VAPID_KEY` is set | **All auth codes exact + live device receipt verified** |
| **Ed25519 Offline Activation** | Mint v2 bundle via Cloud Run `/api/activation/mint`, verify signature inside Tauri Rust `activation.rs` | Valid signature + role ceiling enforced |
| **Regression Suites & Builds** | `npx tsc --noEmit`, `npx vitest run` (all 50+ suites), `cargo test`, `npm run build`, Windows EXE & Android APK smoke test | **All exit `0` · 0 failures** |
