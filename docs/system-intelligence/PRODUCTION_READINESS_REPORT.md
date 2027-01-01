# BLS ERP — Production Readiness & Final CTO Decision

**Date:** 2026-12-31  
**Version:** `2.2.14` (`20214`) — aligned across all 7 manifests + live `public.app_releases`  
**Primary Backend:** Supabase PostgreSQL `17.12` (`fudwnaokrqdjjuaiarjb`, `ap-northeast-2`)  
**Live Cloud Hardening Applied Safely (Zero User Data Loss):**
- `users=407`, `classes=10`, `fee_records=219`, `parent_notifications=222`, `archive_pre_2027.fee_records=344`, `archive_users_pre_phase1.users=257` — **100% preserved**.
- `supabase_realtime`: **`27` → `44` tables LIVE** (WebSocket `SUBSCRIBED` verified on `users, fee_records, admissions, income_entries, budget_lines, fee_structures, saas_tenants`).
- `TRUNCATE`/`TRIGGER`/`REFERENCES` revoked across all `public` tables (**`0` remaining**).
- `app_jwt_*()` helpers (`3/3`), `public.auth_rate_limits`, and `service_role` DML grants (`grant_service_role_dml_on_public_tables`) deployed live.
- `bls-auth` v8 deployed live (**`"configured": true`**, `401 Invalid credentials.` on bad login, `BLS_ALLOWED_ORIGIN=http://localhost:8080`, `Vary: Accept-Encoding, Origin`, untrusted `https://evil.example` NOT reflected).
- `bls-push` v4 deployed live (**HTTP `401` verified** on unauthenticated `POST`, `Access-Control-Allow-Origin: http://localhost:8080`).
- **ALL plaintext credentials eliminated LIVE (zero plaintext ever left PG):** `plain_col_pwd=0`, `plain_json_pwd=0`, `plain_col_pin=0`, `plain_json_pin=0`, `plain_col_pap=0`, `plain_json_pap=0`, **`hashed_pwd_total=407/407`**, `hashed_pin_total=165`, `hashed_pap_total=385` (`pgcrypto` PBKDF2-HMAC-SHA256 verified bit-for-bit against Node.js `webcrypto`; auto-upgrades `10k` → `100k` on login).
- `VITE_ENABLE_SERVER_AUTH=true` enabled in local `.env` (server JWT auth active for next build).

**FINAL DECISION:** **`PRODUCTION NO-GO — ONLY STRICT RLS ROLLOUT & PHYSICAL BACKUP COPIES LEFT`**
- **Everything doable remotely & locally is NOW DONE & VERIFIED LIVE!**
- Only remaining steps before final `GO`:
  1. Test login on the rebuilt client (`VITE_ENABLE_SERVER_AUTH=true`), update all 4–5 tester devices, then apply strict RLS (`20261231000003` part 2, `20261224000001`, `20261231000002`).
  2. Complete 3-2-1 physical backup: upload `C:\BLS-Secure-Backups\20261231T030455Z\bls-full-20261231T030455Z.dump.enc` to **Google Drive / OneDrive Web** (Copy 2) + **USB drive** (Copy 3), and save `.key` in password manager.
  3. Confirm `H-08` grading policy (`33%`/`40%`/`50%`) and approve final commit/release bump (`2.2.15`).

See full details: [ULTIMATE_BLS_ERP_COMPLETION_REPORT.md](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/docs/system-intelligence/ULTIMATE_BLS_ERP_COMPLETION_REPORT.md).
