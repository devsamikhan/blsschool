-- Phase 4B Isolated PostgreSQL 17 Recovery Verification SQL
-- Run against the ISOLATED recovery DB ONLY (never over live Supabase!).
-- Verifies exact counts, financial totals, and all 25 SHA-256 table digests.

\echo '=== 1. SCHEMA & ROW COUNTS (EXPECT: public=51/1309, archive_pre_2027=8/595, archive_users_pre_phase1=1/257) ==='
SELECT
  (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') AS public_tables,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema='archive_pre_2027' AND table_type='BASE TABLE') AS arch_pre2027_tables,
  (SELECT count(*) FROM information_schema.tables WHERE table_schema='archive_users_pre_phase1' AND table_type='BASE TABLE') AS arch_users_tables,
  (SELECT sum((xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', table_name), false, true, '')))[1]::text::int) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE') AS public_rows,
  (SELECT sum((xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM archive_pre_2027.%I', table_name), false, true, '')))[1]::text::int) FROM information_schema.tables WHERE table_schema='archive_pre_2027' AND table_type='BASE TABLE') AS arch_pre2027_rows,
  (SELECT sum((xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM archive_users_pre_phase1.%I', table_name), false, true, '')))[1]::text::int) FROM information_schema.tables WHERE table_schema='archive_users_pre_phase1' AND table_type='BASE TABLE') AS arch_users_rows;

\echo '=== 2. OBJECT COUNTS (EXPECT: pk=51, fk=42, uq=23, chk=552, idxs=133, fns=20, trgs=28, rls=100) ==='
SELECT
  (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='public' AND constraint_type='PRIMARY KEY') AS pk_cnt,
  (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='public' AND constraint_type='FOREIGN KEY') AS fk_cnt,
  (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='public' AND constraint_type='UNIQUE') AS uq_cnt,
  (SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='public' AND constraint_type='CHECK') AS chk_cnt,
  (SELECT count(*) FROM pg_indexes WHERE schemaname='public') AS idx_cnt,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS fn_cnt,
  (SELECT count(DISTINCT trigger_name || ':' || event_object_table) FROM information_schema.triggers WHERE trigger_schema='public') AS trg_cnt,
  (SELECT count(*) FROM pg_policies WHERE schemaname='public') AS rls_cnt;

\echo '=== 3. FINANCIAL BASELINE (EXPECT: fee_invoiced=534675, conc=11375, arch_gl_debit=53300.0000, arch_gl_credit=53300.0000, variance=0.0000) ==='
SELECT
  (SELECT count(*) FROM public.fee_records) AS fee_cnt,
  (SELECT coalesce(sum(total_fee),0) FROM public.fee_records) AS fee_invoiced,
  (SELECT coalesce(sum(concession_amount),0) FROM public.fee_records) AS fee_concessions,
  (SELECT coalesce(sum(paid),0) FROM public.fee_records) AS fee_paid,
  (SELECT coalesce(sum(balance),0) FROM public.fee_records) AS fee_balance,
  (SELECT coalesce(sum(debit),0) FROM public.journal_lines) AS pub_gl_debit,
  (SELECT coalesce(sum(credit),0) FROM public.journal_lines) AS pub_gl_credit,
  (SELECT count(*) FROM archive_pre_2027.fee_records) AS arch_fee_cnt,
  (SELECT coalesce(sum(total_fee),0) FROM archive_pre_2027.fee_records) AS arch_fee_invoiced,
  (SELECT coalesce(sum(paid),0) FROM archive_pre_2027.fee_records) AS arch_fee_paid,
  (SELECT coalesce(sum(debit),0) FROM archive_pre_2027.journal_lines) AS arch_gl_debit,
  (SELECT coalesce(sum(credit),0) FROM archive_pre_2027.journal_lines) AS arch_gl_credit,
  (SELECT coalesce(sum(debit)-sum(credit),0) FROM archive_pre_2027.journal_lines) AS arch_tb_variance;

\echo '=== 4. ORPHANS PRESERVED (EXPECT: fee=2, notif=2, class=0) ==='
SELECT
  (SELECT count(*) FROM public.fee_records f WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=f.student_id)) AS orphan_fee,
  (SELECT count(*) FROM public.parent_notifications n WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=n.student_id)) AS orphan_notif,
  (SELECT count(*) FROM public.users u WHERE u.role='student' AND coalesce(u.class_id,'')<>'' AND NOT EXISTS (SELECT 1 FROM public.classes c WHERE c.id=u.class_id)) AS orphan_class;

\echo '=== 5. SHA-256 TABLE DIGESTS (UTC — COMPARE AGAINST LIVE_DATABASE_SNAPSHOT.md) ==='
SET TimeZone = 'UTC';
SELECT
  t.table_schema,
  t.table_name,
  (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::int AS row_count,
  (xpath('/row/h/text()', query_to_xml(
    format('SELECT encode(extensions.digest(coalesce(string_agg(row_h, ''|'' ORDER BY row_h), ''''), ''sha256''), ''hex'') AS h FROM (SELECT encode(extensions.digest(row_to_json(r)::text, ''sha256''), ''hex'') AS row_h FROM %I.%I r) s', t.table_schema, t.table_name),
    false, true, ''
  )))[1]::text AS table_sha256
FROM information_schema.tables t
WHERE t.table_schema IN ('public','archive_pre_2027','archive_users_pre_phase1')
  AND t.table_type='BASE TABLE'
  AND (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::int > 0
ORDER BY t.table_schema, t.table_name;
