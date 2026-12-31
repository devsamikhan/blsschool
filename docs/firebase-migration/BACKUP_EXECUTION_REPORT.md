# Backup Execution Report (Phase 4B — Toolchain & Pipeline Complete; Live URI Pending)

> **LIVE BACKUP COMPLETED (2026-12-31T03:04:55Z):** Copy 1 (`572,349` bytes AES-256-GCM, SHA-256 `f79dc016f7e1a5241ff88be9ff20649030252ef029f775f16ca850fc40615605`, zero plaintext temp files) & Copy 2 (`OneDrive`, `COPY2_SHA_MATCH=True`, cloud upload pending OneDrive app launch) created and verified. Real isolated PG 17.12 restore passed **`25/25`** SHA-256 digest matches! See [PHASE_4C_LIVE_BACKUP_COMPLETION.md](./PHASE_4C_LIVE_BACKUP_COMPLETION.md).

> **Date:** 2026-12-31 · **Source:** Supabase `PostgreSQL 17.12` (`fudwnaokrqdjjuaiarjb`, `19 MB`)  
> **HONEST STATUS:** **Toolchain & Streaming AES-256-GCM Pipeline `VERIFIED` · Real Live Supabase 3-Copy Backup `PENDING OWNER DB URI + USB`.**

---

## 1. PostgreSQL 17.12 Toolchain Installed (User-Space — Zero Admin/Services)

Extracted official EnterpriseDB **PostgreSQL 17.12-4** portable Windows x64 binaries (`368.4 MB`) into `C:\Users\Latif Ullah Khan\tools\pg17\pgsql\bin` (no UAC, no Windows service, no registry changes, no existing install overwritten):
- `pg_dump (PostgreSQL) 17.12` — **exact major+minor match to live Supabase**
- `pg_restore (PostgreSQL) 17.12`
- `psql (PostgreSQL) 17.12`
- `initdb (PostgreSQL) 17.12`
- `pg_ctl (PostgreSQL) 17.12`

---

## 2. Phase 4 Script Audit Fixes & Hardened Streaming Pipeline (`scripts/backup/`)

| Earlier Phase 4 Script Flaw | Phase 4B Fix Applied |
|---|---|
| Wrote unencrypted temp `.dump` to disk before encrypting | **Eliminated.** [stream-encrypt-backup.mjs](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/scripts/backup/stream-encrypt-backup.mjs) streams `pg_dump` stdout directly into AES-256-GCM (`BLSE1` + 12B IV + ciphertext + 16B GCM tag) |
| Omitted `supabase_migrations` schema | Added `supabase_migrations` alongside `public`, `archive_pre_2027`, `archive_users_pre_phase1` |
| Printed Base64 key to terminal scrollback | Writes 256-bit key to a **separate ACL-restricted file** (`C:\BLS-Secure-Keys\*.key`, `icacls` locked to current user), zeroed in memory after use |
| No streaming decrypt or live-host abort guardrail | [stream-decrypt-restore.mjs](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/scripts/backup/stream-decrypt-restore.mjs) checks SHA-256 **first**, verifies GCM tag, streams directly into `pg_restore` stdin, and **hard-aborts** on `supabase.co`/`supabase.com`/`fudwnaokrqdjjuaiarjb` |
| `pg_ctl` pipe hang & `CREATE SCHEMA public` restore error | Caught during live PG 17.12 self-test; fixed in [run-phase4b-backup.ps1](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/scripts/backup/run-phase4b-backup.ps1) (`postgres.exe` + `pg_isready.exe` polling, `DROP SCHEMA IF EXISTS public CASCADE`, `extensions.pgcrypto`) |

---

## 3. Three-Copy Live Backup Status Matrix

| Copy | Destination | Status | Blocker |
|---|---|---|---|
| **Copy 1 (Primary)** | `C:\BLS-Secure-Backups\<ts>\bls-full-<ts>.dump.enc` | **NOT YET CREATED** | Requires owner's hidden Supabase PG 17 URI (never pasted in chat!) |
| **Copy 2 (Private Cloud)** | `C:\Users\Latif Ullah Khan\OneDrive` (candidate detected) | **NOT YET CREATED** | Requires Copy 1 + owner destination confirmation |
| **Copy 3 (Offline USB)** | Removable USB drive (`Get-Volume` shows only `C:` fixed, `41.89 GB` free) | **NOT YET CREATED** | No USB drive currently attached |
| **Local Key Store** | `C:\BLS-Secure-Keys\bls-backup-<ts>.key` (separate folder, ACL-restricted) | Ready | Created automatically on run |

---

## 4. Exact One-Line Owner Command (Zero Credentials in Chat/Logs)

Plug in your USB drive (e.g. `E:\`), then run in **PowerShell** (paste Supabase Direct/Session Pooler PG URI at the **hidden** prompt):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup\run-phase4b-backup.ps1 -Copy2Dir "$env:USERPROFILE\OneDrive" -Copy3Dir "E:\"
```
*(Automatically creates encrypted Copy 1 + verifies SHA-256 on Copies 2 & 3 + spins up disposable `127.0.0.1:54399` PG 17.12 cluster + restores + runs [verify-recovery-checksums.sql](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/scripts/backup/verify-recovery-checksums.sql) + deletes temp cluster!)*
