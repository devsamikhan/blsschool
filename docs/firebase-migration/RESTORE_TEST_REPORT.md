# Restore Test Verification Report (Phase 4B)

> **REAL LIVE SUPABASE RESTORE `PASS` (2026-12-31T03:04:55Z):** Restored encrypted Copy 1 (`bls-full-20261231T030455Z.dump.enc`) into isolated PG 17.12 (`127.0.0.1:54399`, `timezone='UTC'`): `RESTORE_OK=True`, `GCM_VERIFIED=True`, `TEMP_PLAIN=False`, **`60/60` tables**, **`2,161/2,161` rows**, **`25/25` SHA-256 digests MATCH**, `pk=51`, `fk=42`, `uq=23`, `chk=552`, `idxs=133`, `fns=20`, `trgs=28`, `rls=100`, `arch_tb_variance=0.0000`, `4` orphans preserved. See [PHASE_4C_LIVE_BACKUP_COMPLETION.md](./PHASE_4C_LIVE_BACKUP_COMPLETION.md).

> **Self-Test Status:** **`PASS` (Real isolated `PostgreSQL 17.12` cluster on `127.0.0.1:54398`)**  
> **Live Supabase Archive Restore Status:** **`PENDING` (Awaiting owner's hidden Supabase PG 17 URI to generate live `.dump.enc`)**

---

## 1. Executed Isolated PG 17.12 Self-Test Results (2026-12-31)

| Step | Verified Output |
|---|---|
| `initdb` + `postgres.exe` isolated cluster (`127.0.0.1:54398`) | `PG17_READY=True` (`PostgreSQL 17.12 on x86_64-windows`) |
| Multi-schema source seed (`public`, `archive_pre_2027`, `archive_users_pre_phase1`, `supabase_migrations`, `numeric(19,4)`, `extensions.pgcrypto`) | `53300.0000` exact decimal + SHA-256 computed |
| Streaming `pg_dump` → AES-256-GCM `.dump.enc` | `BACKUP_OK=True`, `TEMP_PLAIN=False`, `PLAIN_BYTES=3476`, `ENC_BYTES=3509` |
| Live Supabase guardrail abort test | `GUARDRAIL_EXIT=1` (`SAFETY ABORT: Refusing to restore onto a live Supabase host!`) |
| SHA-256 tamper-rejection test | `TAMPER_EXIT=1` (`SHA-256 mismatch!`) |
| Streaming decrypt → `pg_restore --exit-on-error` into empty `dst_db` | `RESTORE_OK=True`, `GCM_VERIFIED=True`, `TEMP_PLAIN=False` |
| Post-restore SHA-256 digest & archive schema check | `DIGEST_MATCH=True`, `ARCH_CNT=1`, `AMT=53300.0000` |
| Cleanup | Temp PG 17 cluster & temp key/archive wiped cleanly |

## 2. Three Real Pipeline Defects Caught & Fixed by This Self-Test

1. **`pg_ctl start` pipe hang on Windows:** PowerShell waited on inherited child handles. Fixed in `run-phase4b-backup.ps1` by starting `postgres.exe` directly with `-WindowStyle Hidden` and polling `pg_isready.exe`.
2. **`ERROR: schema "public" already exists`:** Fresh PG 17 DBs already have `public`, aborting `--exit-on-error`. Fixed with `DROP SCHEMA IF EXISTS public CASCADE;` on the brand-new isolated `bls_recovery_test` DB.
3. **`extensions.digest` schema qualification:** Supabase installs `pgcrypto` under schema `extensions`. Updated `verify-recovery-checksums.sql` & `run-phase4b-backup.ps1` to create `extensions` schema and call `extensions.digest(...)` identically to live Supabase.

## 3. Live Supabase Restore Checklist (Executes Automatically in `run-phase4b-backup.ps1`)

When the owner supplies the hidden Supabase PG URI, verify the saved `recovery-verification-<ts>.txt` confirms:
- `public_tables = 51`, `public_rows = 1309`, `arch_pre2027_tables = 8`, `arch_pre2027_rows = 595`, `arch_users_tables = 1`, `arch_users_rows = 257`
- `pk=51`, `fk=42`, `uq=23`, `chk=552`, `idxs=133`, `fns=20`, `trgs=28`, `rls=100`
- `fee_invoiced = 534675`, `fee_concessions = 11375`, `arch_gl_debit = 53300.0000`, `arch_gl_credit = 53300.0000`, `arch_tb_variance = 0.0000`
- `orphan_fee = 2`, `orphan_notif = 2`, `orphan_class = 0`
- All **25** `table_sha256` values match [LIVE_DATABASE_SNAPSHOT.md](./LIVE_DATABASE_SNAPSHOT.md) verbatim.
