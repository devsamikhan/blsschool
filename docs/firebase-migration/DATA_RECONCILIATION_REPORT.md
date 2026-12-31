# Data Reconciliation Report (Phase 4B Update)

> Exact live snapshot (`2026-12-31 02:35:54 UTC`, `PostgreSQL 17.12`) verified directly via SQL `sum()` — **zero live mutations performed.**

---

## 1. Verified Source Totals Across All 3 App/Archive Schemas

| Schema | Tables | Non-Empty | Exact Rows (`sum()`) | Financial Check |
|---|---:|---:|---:|---|
| **`public`** | **51** | **16** | **1,309** | `fee_records` (`219`): `534,675.00` invoiced, `11,375.00` concessions, `0.00` paid, `534,675.00` balance · GL: `0.00 / 0.00` (`0.0000` var) |
| **`archive_pre_2027`** | **8** | **8** | **595** | `fee_records` (`344`): `1,079,650.00` invoiced, `21,600.00` paid, `1,058,050.00` balance · GL (`57` lines): **`53,300.0000` Dr == `53,300.0000` Cr (`0.0000` var)** |
| **`archive_users_pre_phase1`** | **1** | **1** | **257** | Historical user archive (do NOT import into Firebase Auth) |
| **TOTAL** | **60** | **25** | **2,161** | **All 4 `eman`/`saim` orphans untouched (`2` fees + `2` notifs)** |

## 2. Live Source ↔ Restored Recovery Comparison Status

- **Pipeline self-test (synthetic PG 17.12 DB):** **`PASS`** (`DIGEST_MATCH=True`, `ARCH_CNT=1`, `AMT=53300.0000`).
- **Real Supabase full restore comparison (`25` digests):** **`PASS` (`25/25` EXACT BYTE-FOR-BYTE MATCH in UTC, `20261231T030455Z`)** — `60/60` tables, `2,161/2,161` rows, `534,675.00` active fees, `53,300.0000` archived GL Dr == Cr (`0.0000` variance), `4` `eman`/`saim` orphans untouched. See [PHASE_4C_LIVE_BACKUP_COMPLETION.md](./PHASE_4C_LIVE_BACKUP_COMPLETION.md).

## 3. Pre-Existing Differences Preserved for Phase 5–7 Handling

1. `user_approval_requests` and `auth_rate_limits` exist in repo migrations but are absent from live `public` (`51` vs `53`).
2. `supabase_migrations.schema_migrations` tracks `9` applied migrations (vs `18` repo files).
3. All `4` `storage.objects` policies on `profile-photos` (`0` files) are granted to `{public}` on live Supabase; target `storage.rules` restricts writes to same-tenant staff.
4. `91` legacy plaintext passwords + `1` plaintext `superadmin` PIN remain untouched in live Supabase (must be hashed strictly in-memory during Phase 6 TLS migration!).
