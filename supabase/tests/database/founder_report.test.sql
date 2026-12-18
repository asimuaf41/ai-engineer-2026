-- supabase/tests/database/founder_report.test.sql
-- Proves: a re-scan stamps WHEN and BY WHICH audit a problem was fixed, the first live proof
-- survives a later re-check (before/after stays true), each successful audit gets a summary,
-- app_report gives members one correct report (score now/previous/first, trend, open problems
-- sorted by severity with points and proof, fixes with before/after and the PR), strangers get
-- null, anon gets nothing, and the browser can't write any of the new columns.
begin;
select plan(32);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),     -- Acme owner
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),      -- Acme member
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');    -- Globex owner

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'member');

insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main');

-- Audit 1 (running) finds 3 problems.
insert into public.scans (id, org_id, app_id, kind, status, started_at) values
  ('5c000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'full', 'running', now() - interval '2 hours');

insert into public.findings (id, org_id, app_id, first_seen_scan_id, last_seen_scan_id, rule_id, area,
  severity, title, file_path, line, fingerprint, status, detector) values
  ('f0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   '5c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001',
   'rls.disabled', 'rls', 'critical', 'Anyone can read profiles', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:profiles', 'open', 'rule'),
  ('f0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   '5c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001',
   'perf.missing_fk_index', 'performance', 'medium', 'Slow lookups on notes', 'supabase/migrations/0001_init.sql', 9,
   'perf.missing_fk_index:supabase/migrations/0001_init.sql:notes.author_id', 'open', 'rule'),
  ('f0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   '5c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001',
   'security.unsigned_webhook', 'security', 'high', 'Stripe webhook is not signed', 'src/app/api/stripe/webhook/route.ts', 4,
   'security.unsigned_webhook:src/app/api/stripe/webhook/route.ts:POST', 'open', 'agent');

-- Live proof for the critical one: a stranger could count 1,240 rows.
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'rls_disabled', 'sql_probe', 'proven', 'A stranger can count 1,240 rows in profiles',
  '{"table":"profiles","stranger_rows":1240}');
-- Perf finding: first check can't tell.
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002',
  'missing_fk_index', 'sql_probe', 'inconclusive', 'Could not read the catalog', '{}');

select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001');
-- (one test = one transaction = one now(): give the audits real finish times)
update public.scans set finished_at = now() - interval '90 minutes' where id = '5c000000-0000-0000-0000-000000000001';

-- The fix PR for the critical one was merged.
insert into public.fix_prs (id, org_id, app_id, finding_id, status, method, base_sha, edits, diff, patch_sha256,
  branch, pr_number, pr_url, approved_at, opened_at, merged_at) values
  ('d0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'f0000000-0000-0000-0000-000000000001', 'merged', 'template', repeat('a', 40), '[{"path":"x"}]', 'diff',
   repeat('b', 64), 'shipwright/fix-rls-profiles', 7, 'https://github.com/acme/crm/pull/7', now(), now(), now());

-- Audit 2: profiles is fixed (rule no longer sees it), perf seen again, a new low finding.
insert into public.scans (id, org_id, app_id, kind, status, started_at) values
  ('5c000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'full', 'running', now() - interval '1 hour');
update public.findings set last_seen_scan_id = '5c000000-0000-0000-0000-000000000002'
where id in ('f0000000-0000-0000-0000-000000000002', 'f0000000-0000-0000-0000-000000000003');
insert into public.findings (id, org_id, app_id, first_seen_scan_id, last_seen_scan_id, rule_id, area,
  severity, title, file_path, line, fingerprint, status, detector) values
  ('f0000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   '5c000000-0000-0000-0000-000000000002', '5c000000-0000-0000-0000-000000000002',
   'ai.no_max_tokens', 'ai_cost', 'low', 'AI call has no token limit', 'src/app/api/summarize/route.ts', 8,
   'ai.no_max_tokens:src/app/api/summarize/route.ts:POST', 'open', 'rule');
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'rls_disabled', 'sql_probe', 'not_reproduced', 'A stranger can count 0 rows in profiles',
  '{"table":"profiles","stranger_rows":0}');
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002',
  'missing_fk_index', 'sql_probe', 'proven', 'notes.author_id has no index', '{"table":"notes"}');
select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000002');
update public.scans set finished_at = now() - interval '40 minutes' where id = '5c000000-0000-0000-0000-000000000002';

-- Audit 3 fails: it must not count in the trend.
insert into public.scans (id, org_id, app_id, kind, status, started_at) values
  ('5c000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'full', 'running', now() - interval '30 minutes');
select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000003', 'failed', 'boom');

-- Audit 4 is queued right now.
insert into public.scans (id, org_id, app_id, kind, status) values
  ('5c000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'full', 'queued');

-- ───────────── fixed_at / fixed_scan_id ─────────────
-- 1
select is((select status from public.findings where id = 'f0000000-0000-0000-0000-000000000001'), 'fixed',
  'the re-scan closed the fixed rule finding');
-- 2
select is((select fixed_scan_id from public.findings where id = 'f0000000-0000-0000-0000-000000000001'),
  '5c000000-0000-0000-0000-000000000002'::uuid, 'fixed_scan_id = the audit that no longer saw it');
-- 3
select isnt((select fixed_at from public.findings where id = 'f0000000-0000-0000-0000-000000000001'), null,
  'fixed_at is stamped');
-- 4
select is((select fixed_at from public.findings where id = 'f0000000-0000-0000-0000-000000000003'), null,
  'an agent finding that was not seen is not fixed');

-- ───────────── first proof is kept ─────────────
-- 5
select is((select result from public.evidence where finding_id = 'f0000000-0000-0000-0000-000000000001'
           and check_id = 'rls_disabled'), 'not_reproduced', 'the row now says: not reproduced (the after)');
-- 6
select is((select before_data->>'stranger_rows' from public.evidence
           where finding_id = 'f0000000-0000-0000-0000-000000000001' and check_id = 'rls_disabled'), '1240',
  'the first proof (1,240 rows) survives the re-check (the before)');
-- 7
select is((select before_summary from public.evidence where finding_id = 'f0000000-0000-0000-0000-000000000001'
           and check_id = 'rls_disabled'), 'A stranger can count 1,240 rows in profiles', 'before summary kept');
-- 8
select isnt((select before_at from public.evidence where finding_id = 'f0000000-0000-0000-0000-000000000002'
             and check_id = 'missing_fk_index'), null,
  'inconclusive first, proven later: the first PROOF becomes the before');

-- ───────────── scan summaries ─────────────
-- 9
select is((select (summary->'open'->>'critical')::int from public.scans where id = '5c000000-0000-0000-0000-000000000001'),
  1, 'audit 1 summary: 1 critical open');
-- 10
select is((select (summary->>'new')::int from public.scans where id = '5c000000-0000-0000-0000-000000000001'),
  3, 'audit 1 summary: 3 new');
-- 11
select is((select (summary->>'fixed')::int from public.scans where id = '5c000000-0000-0000-0000-000000000002'),
  1, 'audit 2 summary: 1 fixed');
-- 12
select is((select (summary->>'new')::int from public.scans where id = '5c000000-0000-0000-0000-000000000002'),
  1, 'audit 2 summary: 1 new');
-- 13
select is((select summary from public.scans where id = '5c000000-0000-0000-0000-000000000003'), null,
  'a failed audit gets no summary');

-- ───────────── app_report as Ana (owner) ─────────────
create temporary table r (who text primary key, v jsonb);
grant all on r to authenticated;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
insert into r values ('ana', public.app_report('a0000000-0000-0000-0000-000000000001'));

-- 14
select isnt((select v from r where who = 'ana'), null, 'owner gets a report');
-- 15
select is((select (v->'score'->>'now')::int from r where who = 'ana'), 80, 'score now = audit 2 (100 - 12 - 6 - 2)');
-- 16
select is((select (v->'score'->>'previous')::int from r where who = 'ana'), 57, 'previous = audit 1');
-- 17
select is((select (v->'score'->>'first')::int from r where who = 'ana'), 57, 'first = audit 1');
-- 18
select is((select jsonb_array_length(v->'trend') from r where who = 'ana'), 2, 'trend skips the failed audit');
-- 19
select is((select (v->>'open_total')::int from r where who = 'ana'), 3, '3 open problems');
-- 20
select is((select v->'open'->0->>'severity' from r where who = 'ana'), 'high', 'worst problem first');
-- 21
select is((select 100 - sum((o->>'points')::int) from r, jsonb_array_elements(v->'open') o where who = 'ana')::int,
  80, 'points explain the score exactly');
-- 22
select is((select o->>'is_new' from r, jsonb_array_elements(v->'open') o
           where who = 'ana' and o->>'id' = 'f0000000-0000-0000-0000-000000000004'), 'true',
  'the low finding is marked new since the last audit');
-- 23
select is((select string_agg(o->>'proof', ',' order by o->>'id') from r, jsonb_array_elements(v->'open') o
           where who = 'ana'), 'proven,code_only,code_only', 'proof badges: proven perf, code-only agent + new rule');
-- 24
select is((select v->'fixed'->0->'before'->'data'->>'stranger_rows' || '→' ||
                  (v->'fixed'->0->'after'->'data'->>'stranger_rows') from r where who = 'ana'), '1240→0',
  'before/after for the fixed problem');
-- 25
select is((select (v->'fixed'->0->'pr'->>'number')::int from r where who = 'ana'), 7, 'the fix links its PR');
-- 26
select is((select v->'active_audit'->>'status' from r where who = 'ana'), 'queued', 'the queued audit shows');

-- 27 Ana can't write the server's columns
select throws_ok($$ update public.scans set summary = '{"v":1}' where id = '5c000000-0000-0000-0000-000000000001' $$,
  '42501', null, 'the browser cannot write a scan summary');
-- 28
select throws_ok($$ update public.evidence set before_data = '{}' $$, '42501', null,
  'the browser cannot rewrite the before proof');

-- ───────────── other people ─────────────
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
-- 29
select is((public.app_report('a0000000-0000-0000-0000-000000000001')->>'open_total')::int, 3,
  'a member sees the same report');

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 30
select is(public.app_report('a0000000-0000-0000-0000-000000000001'), null, 'another org gets null, not an error');

reset role;
set local role anon;
-- 31
select throws_ok($$ select public.app_report('a0000000-0000-0000-0000-000000000001') $$, '42501', null,
  'anon cannot call app_report');
reset role;

-- 32 a regression clears the fixed stamp
update public.findings set status = 'open' where id = 'f0000000-0000-0000-0000-000000000001';
select is((select fixed_scan_id from public.findings where id = 'f0000000-0000-0000-0000-000000000001'), null,
  'fixed -> open clears fixed_scan_id');

select * from finish();
rollback;
