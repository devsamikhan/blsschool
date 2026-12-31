# Rollback & Disaster Recovery Plan

> **Golden Guarantee:** Supabase (`fudwnaokrqdjjuaiarjb`) remains intact as a **14-day read-only standby** after cutover. **Zero tables, users, or records are deleted from Supabase during migration.**

---

## 1. Pre-Cutover Backups (Mandatory Before Phase 12)

1. **Logical Full Archive:** `pg_dump -Fc --no-owner --no-acl` of `public` schema + data (stored encrypted locally + offline USB/Drive backup).
2. **Table-Level Plain SQL Snapshot:** Individual table dumps for surgical recovery.
3. **JSON Checksum Manifest:** Exact row counts, monetary totals, `campus_id_counters.last_seq`, and SHA-256 digests of `accounting_audit_logs`, `activity_logs`, `fee_records`, `journal_entries`, `journal_lines`.
4. **Restore Drill:** Verify restoring the backup into a local/staging PostgreSQL instance *before* cutover day (untested backups do not count!).

---

## 2. Rollback Decision Matrix

| Trigger Event | Severity | Immediate Action | RTO |
|---|---|---|---|
| Staging reconciliation variance (`!= 0.0000`) | **Pre-cutover NO-GO** | Do **NOT** cut over. Fix dump/restore script, re-run Phases 7–8. | 0 downtime |
| Cloud Run auth outage / 5xx spike right after cutover (**before** new production writes occur) | **P0 Rollback** | 1. Re-grant `INSERT, UPDATE, DELETE` on Supabase `public` tables.<br/>2. Flip Web DNS / release hotfix pointing `VITE_API_BASE_URL` back to Supabase.<br/>3. Keep Cloud SQL untouched for root-cause forensics. | **< 10 min** |
| Critical financial bug discovered **after** new writes occurred on Cloud SQL | **P0 Forward-Fix / Reverse-Sync** | 1. Immediately freeze Cloud Run writes (Cloud Run `min=0` / maintenance flag).<br/>2. Export delta rows written to Cloud SQL since cutover timestamp (`updated_at >= cutover_ts`) using original UUIDs.<br/>3. Reconcile delta rows cleanly into Supabase (verify `tb_variance === 0.0000`).<br/>4. Re-open Supabase writes. | **30–60 min** |
| Single bad user/password migration batch | **P1 Surgical Fix** | Re-run idempotent user import (`importUsers()` overwrites matching `uid` safely) or restore specific `users` row from pre-cutover dump. | **< 15 min** |
| Cloud SQL corruption / accidental admin action post-launch | **P0 DR** | Use **Cloud SQL Point-in-Time Recovery (PITR)** to clone instance to 1 minute before incident; verify Trial Balance; swap Cloud Run socket. | **15–30 min** |

---

## 3. Supabase Write-Reversal SQL (Emergency Re-Open Only)

```sql
-- ONLY run during an approved P0 rollback back to Supabase!
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated;
-- Confirm zero split-brain: ensure Cloud Run API gateway is paused FIRST!
```
