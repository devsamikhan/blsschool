# Phase 4 — Complete Backup Inventory

> **Snapshot UTC:** `2026-12-31 02:35:54.281537+00` · **Source:** Supabase PostgreSQL `fudwnaokrqdjjuaiarjb` (`postgres`, **`19 MB`**)  
> **Engine:** `PostgreSQL 17.12 on aarch64-unknown-linux-gnu` *(NOT PG 15/16 — target Cloud SQL must be PG 17!)*  
> **Security:** Zero plaintext passwords, hashes, salts, emails, phones, or PII are included in this document.

---

## 1. Complete Multi-Schema Inventory (60 Base Tables · 2,161 Rows)

> **CRITICAL NEW DISCOVERY:** Earlier audits inventoried only `51` `public` tables (`1,307` reported; verified exact count is **`1,309`**). Live introspection uncovered **2 hidden historical archive schemas** holding **`852` additional rows**:
> - **`archive_pre_2027`** (`8` tables, **`595`** archived pre-2027 financial rows)
> - **`archive_users_pre_phase1`** (`1` table, **`257`** archived pre-Phase-1 user rows)

| Schema | Base Tables | Non-Empty Tables | Total Rows | Preserve in Backup? |
|---|---:|---:|---:|---|
| **`public`** | **51** | **16** | **1,309** | **YES — mandatory** |
| **`archive_pre_2027`** | **8** | **8** | **595** | **YES — historical financial evidence** |
| **`archive_users_pre_phase1`** | **1** | **1** | **257** | **YES — historical user archive** |
| **`supabase_migrations`** | `schema_migrations` | 1 (`9` applied rows) | `9` | Reference only |
| **`auth`** | Managed GoTrue | `0` (`auth.users = 0`) | `0` | Unused |
| **`storage`** | `buckets` (1), `objects` (0) | 1 bucket (`profile-photos`) | `0` files | Policies inventoried |
| **`vault`** | Supabase-only | — | — | **Exclude** from PG restore (move to Secret Manager) |
| **TOTAL (App + Archive)** | **60** | **25** | **2,161** | — |

---

## 2. Database Object Inventory (`public` Schema)

| Object Type | Live Verified Count | Notes |
|---|---:|---|
| Tables (`BASE TABLE`) | **51** | All 51 have `rowsecurity = true` |
| Missing Migration Tables (not in live DB) | **2** | `user_approval_requests`, `auth_rate_limits` |
| Views | **0** | None |
| Materialized Views | **0** | None |
| Sequences | **0** | All IDs are `text` (UUID / `campus_id_counters`) |
| Indexes | **133** | Across all 51 tables |
| Primary Keys | **51** | 1 per table (`campus_id_counters` composite `(tenant_id, kind)`) |
| Foreign Keys | **42** | All inside ERP/SaaS; **0** on core 19 LMS tables |
| Unique Constraints | **23** | Exact unique keys |
| Check Constraints | **552** | Preserved natively in PG |
| Functions / RPCs | **20** | **`11` `SECURITY DEFINER`** + `9` trigger functions |
| Triggers | **28** | Audit/JE immutability, closed period, locked attendance, lifecycle sync |
| RLS Policies (`public`) | **100** | `49/51` tables permissive; `2` deny-all |
| Extensions | **5** | `plpgsql 1.0`, `pgcrypto 1.3`, `uuid-ossp 1.1`, `pg_stat_statements 1.11`, `supabase_vault 0.3.2` |

---

## 3. Applied Migration Tracker vs. Repository Files

Only **9** entries exist in `supabase_migrations.schema_migrations` (vs **18** files in `supabase/migrations/`):
`20261130144802`, `20261203013420`, `20261203180655`, `20261203180900`, `20261225132815`, `20261225133747`, `20261228015737`, `20261230035148`, `20261230042418`.
*(Security migrations `20261206000001`, `20261221000001`, `20261224000001`, and `20261225000001` are **NOT** recorded as applied via migration tracker.)*
