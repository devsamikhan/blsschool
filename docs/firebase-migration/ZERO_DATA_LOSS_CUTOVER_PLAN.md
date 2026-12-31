# Zero-Data-Loss Staged Cutover Plan (13 Phases)

> **STRICT RULE:** Do **NOT** execute until the user explicitly approves a **GO** decision. Do **NOT** deactivate Supabase (`fudwnaokrqdjjuaiarjb`) until Firebase + Cloud SQL passes **every** acceptance check and receives explicit sign-off (minimum 14-day read-only standby window recommended!).

---

## Staged Cutover Timeline Overview

```mermaid
flowchart LR
    P1["P1-P4: Audit, ADR,<br/>Schema & Mapping<br/>(DONE — Read-Only)"] --> P5["P5: Full Backup<br/>& Checksums"]
    P5 --> P6["P6: Cloud SQL &<br/>Auth Staging Load"]
    P6 --> P7["P7: 51-Table Dump<br/>& Restore"]
    P7 --> P8["P8: Financial &<br/>Academic Reconcile"]
    P8 --> P9["P9-P10: App Adapter<br/>& Offline Outbox QA"]
    P9 --> P11["P11: Full Staging<br/>Regression"]
    P11 --> P12["P12: Write-Freeze<br/>& Production Cutover"]
    P12 --> P13["P13: 14-Day Verify<br/>& Supabase Sunset"]
```

---

## Phase-by-Phase Execution Checklist

| Phase | Name | Exact Actions & Gate Criteria |
|---:|---|---|
| **1** | **Repository & Infra Audit** | **COMPLETE** (this planning pack). All 51 tables, 407 users, 9 RPCs, 3 Edge Functions, 1 bucket audited. |
| **2** | **Architecture Selection** | **COMPLETE** ([ADR-001](./FIREBASE_ARCHITECTURE_DECISION.md): Option C — Firebase Auth + Cloud SQL PG + Cloud Run). |
| **3** | **Target DB & Auth Design** | Provision new unified Firebase project (Blaze plan + budget alerts) under `bls.esakhel@gmail.com`, Cloud SQL PG Enterprise instance (`asia-south1`/`asia-northeast2`, PITR + daily backups), Cloud Run service, Secret Manager entries, RTDB rules, Storage rules, App Check. *(Gate: staging infra healthy, 0 public DB IP.)* |
| **4** | **Complete Mapping** | **COMPLETE** ([DATABASE_SCHEMA_MAPPING.md](./DATABASE_SCHEMA_MAPPING.md)). Also unify 3 Firebase project IDs in repo and add `VITE_FIREBASE_VAPID_KEY`. |
| **5** | **Full Backup & Recovery** | Take **3 independent backups** of live Supabase before touching anything: (a) `pg_dump -Fc` schema+data, (b) plain SQL table-by-table export, (c) JSON checksum snapshot of row counts + monetary sums + `campus_id_counters`. Store encrypted offline copy + test restore locally! |
| **6** | **User & Auth Migration (Staging Dry-Run)** | Run isolated TLS script: read `407` `public.users`, hash `91` legacy plaintext rows in-memory to `PBKDF2-SHA256` (`100k` rounds) in Cloud SQL, import `160` (`100k` batch) + `156` (`10k` batch) + `91` (hashed `100k`) into Firebase Auth preserving exact `uid` (`student` = `disabled: true`), set `< 1 KB` custom claims (`tenant_id`, `bls_role`, `school_id`). *(Gate: 407/407 UIDs accounted for, 0 plaintext left in Cloud SQL.)* |
| **7** | **Database Migration (Staging Dry-Run)** | Restore full `pg_dump` (excluding `supabase_vault` & `auth` schemas) into Cloud SQL PG. Apply 2 missing tables (`user_approval_requests`, `auth_rate_limits`). Re-enable all 28 triggers (`tgenabled = 'O'`). Verify `campus_id_counters.last_seq` exact match. |
| **8** | **Financial & Academic Reconciliation** | Run identical reconciliation SQL on Supabase & Cloud SQL ([FINANCIAL_DATA_PRESERVATION.md](./FINANCIAL_DATA_PRESERVATION.md)): `fee_records` count (`219`), sums (`534,675.00`), `tb_variance = 0.0000`, SHA-256 digests on audit/activity logs. *(Gate: **0.0000** variance across every table!)* |
| **9** | **API & App Integration** | Implement Cloud Run TypeScript gateway, swap `client.ts`/`supabaseSync.ts`/`erpService.ts` behind transport adapter, fix `launchConfig.ts` (`e.payload` → `e.item`) & `serverAuthClient.ts` (`currentPassword`), update `tauri.conf.json` CSP & `google-services.json`, add `VITE_FIREBASE_VAPID_KEY`. |
| **10** | **Offline Sync Validation** | Test offline mutations → outbox flush → RTDB `sync_ticks` → LAN mesh (`53530`) → account switch isolation → locked attendance rejection → duplicate `23505` handling. |
| **11** | **Staging & Full Regression** | Run `tsc --noEmit`, full `vitest run`, Rust `cargo test`, `npm run build`, EXE + APK builds, and end-to-end 7-role RBAC/security/financial acceptance suite ([MIGRATION_TEST_STRATEGY.md](./MIGRATION_TEST_STRATEGY.md)). |
| **12** | **Controlled Production Cutover** | **Single-Writer Freeze Protocol (ZERO split-brain!):**<br/>1. Announce brief maintenance window (pre-launch only ~4 active testers; **ideal window: BEFORE Jan 1, 2027!**).<br/>2. Flush all testers' offline outboxes to Supabase (`outbox === 0`).<br/>3. Put Supabase into **read-only maintenance mode** (revoke `INSERT`/`UPDATE`/`DELETE` temporarily or pause writes via banner).<br/>4. Take final delta `pg_dump`, run final restore + reconciliation (`0.0000` delta) + Auth delta import.<br/>5. Run smoke test (login as SuperAdmin/Admin/Accountant/Parent, read Jan 2027 fees, verify push, verify OTA manifest).<br/>6. Release updated Web/Desktop EXE/Android APK pointing to Cloud Run + new Firebase project.<br/>7. Monitor Cloud Run errors, Cloud SQL CPU/connections, and RTDB ticks for 24–48 hours. |
| **13** | **Post-Migration Verification & Sunset** | Keep Supabase project **read-only standby for 14 days** (zero deletions!). Verify daily automated Cloud SQL backups, Trial Balance, attendance alerts, and zero fallback errors. Decommission Supabase **only after explicit owner sign-off**. |

---

## Preventing Simultaneous Dual-Database Writes (Split-Brain Prevention)

- **Rule:** NEVER allow production clients to write to both Supabase and Cloud SQL simultaneously.
- During Phase 12 Step 3, temporarily block client writes to Supabase (`REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;` — **reversible in 1 second!**) **before** taking the final snapshot.
- Any offline device waking up post-cutover hits the updated app version (forced via `app_releases.min_supported_version`!) which routes queued outbox entries to Cloud Run idempotently using original UUID `id` and `idempotency_key`.
