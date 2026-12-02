-- supabase/tests/database/audit_agents.test.sql
-- Proves: one active audit per app, findings never duplicate across scans, a founder's
-- "dismiss" survives re-scans, only deterministic rules auto-close findings, members see
-- agent progress but never tokens or cost, and nobody but the server writes audits.
--
-- Every NOT NULL column is filled in explicitly (no reliance on defaults), so this file
-- works even if your Day 13-15 tables have slightly different defaults.
begin;
select plan(20);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
-- (the Day 13 trigger adds each creator as owner)

insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main');

insert into public.code_indexes (id, org_id, app_id, commit_sha, status, embedding_model, dims,
  files_count, chunks_count, reused_chunks, embed_tokens, cost_usd, skipped, stack, finished_at) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   repeat('a', 40), 'ready', 'voyage-code-4', 1024, 0, 0, 0, 0, 0, '{}', '{}', now()),
  ('c1000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   repeat('b', 40), 'running', 'voyage-code-4', 1024, 0, 0, 0, 0, 0, '{}', '{}', null);

-- Helper: one finding as JSON, all fields explicit.
create function pg_temp.finding(p_rule text, p_area text, p_sev text, p_path text, p_symbol text,
                                p_detector text, p_conf text)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'rule_id', p_rule, 'area', p_area, 'severity', p_sev,
    'title', 'Test finding ' || p_rule, 'summary', 'A plain-English summary for the founder.',
    'file_path', p_path, 'line', 3, 'end_line', 5, 'symbol', p_symbol,
    'fingerprint', p_rule || ':' || p_path || ':' || coalesce(p_symbol, ''),
    'detector', p_detector, 'confidence', p_conf, 'fix_hint', 'Do the safe thing.',
    'evidence', jsonb_build_object('summary', 'Code quote',
      'data', jsonb_build_object('path', p_path, 'startLine', 3, 'endLine', 5, 'quote', 'using (true)')))
$$;

-- The helper is created by the superuser but called below as service_role. Our core migration takes default execute away
-- from `public` on new functions, so it must be opened on purpose (same idea as `grant all on t_ids` further down).
grant execute on function pg_temp.finding(text, text, text, text, text, text, text) to public;

-- 1
select is((select relrowsecurity from pg_class where oid = 'public.agent_runs'::regclass), true,
  'RLS is enabled on agent_runs');

-- ───────────── The server starts an audit ─────────────
set local role service_role;

create temp table t_ids (name text primary key, id uuid) on commit drop;
grant all on t_ids to public;

insert into t_ids values ('scan1', server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security', 'rls', 'performance', 'ai_cost']));

-- 2
select is((select count(*)::int from public.agent_runs
           where scan_id = (select id from t_ids where name = 'scan1') and status = 'queued'), 4,
  'start_scan creates one queued run per specialist agent');

-- 3
select throws_ok($$select server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security'])$$, 'SWA01', null,
  'a second audit for the same app is refused while one is running');

-- 4
select throws_ok($$select server.start_scan('bbbbbbbb-0000-0000-0000-000000000002',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security'])$$, 'P0001', null,
  'another org cannot start an audit of this app');

-- 5
select throws_ok($$select server.start_scan('bbbbbbbb-0000-0000-0000-000000000002',
  'b0000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000002', 'full', 'manual',
  array['security'])$$, 'P0001', null,
  'an index that is not ready (or not this app''s) cannot be audited');

-- 6
select is(server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'scan1'), jsonb_build_array(
    pg_temp.finding('rls.disabled', 'rls', 'critical', 'supabase/migrations/0001_init.sql', 'profiles', 'rule', 'high'),
    pg_temp.finding('auth.route_unprotected', 'security', 'high', 'src/app/api/notes/route.ts', 'POST', 'agent', 'medium'),
    pg_temp.finding('perf.n_plus_one', 'performance', 'medium', 'src/app/notes/page.tsx', 'NotesPage', 'agent', 'medium'))),
  3, 'save_findings saves rule and agent findings');

-- 7
select is((select count(*)::int from public.evidence e join public.findings f on f.id = e.finding_id
           where f.app_id = 'a0000000-0000-0000-0000-000000000001' and e.kind = 'static'), 3,
  'each finding gets a static evidence row (the code quote)');

-- ───────────── Ana (Acme owner) watches from the browser ─────────────
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- 8
select is((select count(*)::int from public.agent_runs), 4,
  'Ana sees the progress of the 4 agents of her audit');
-- 9
select throws_ok('select cost_usd from public.agent_runs', '42501', null,
  'members cannot read agent cost');
-- 10
select throws_ok('select input_tokens, model, prompt_version from public.agent_runs', '42501', null,
  'members cannot read tokens, model or prompt version');
-- 11
select throws_ok($$insert into public.agent_runs (org_id, scan_id, agent, status)
  values ('aaaaaaaa-0000-0000-0000-000000000001', (select id from t_ids where name = 'scan1'), 'security', 'succeeded')$$,
  '42501', null, 'members cannot write agent runs');
-- 12
select throws_ok($$select server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security'])$$, '42501', null, 'a signed-in user cannot call server.start_scan');

-- Ana dismisses the agent finding about the notes route (Day 13 policy allows open|dismissed)
update public.findings set status = 'dismissed'
where fingerprint = 'auth.route_unprotected:src/app/api/notes/route.ts:POST';

-- ───────────── Bo (Globex) ─────────────
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 13
select is_empty('select 1 from public.agent_runs', 'Bo cannot see Acme agent runs');

-- ───────────── The server finishes scan 1 ─────────────
reset role;
set local role service_role;

-- open: rls.disabled critical (25) + perf medium (6); dismissed one does not count → 69
-- 14
select is(server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', (select id from t_ids where name = 'scan1'),
  'succeeded', null), 69, 'score = 100 - 25 (critical) - 6 (medium); dismissed findings do not count');

-- ───────────── Scan 2: same repo, the founder fixed the RLS problem ─────────────
insert into t_ids values ('scan2', server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security', 'rls', 'performance', 'ai_cost']));

-- Scan 2 reports only the dismissed route finding again (no rls.disabled, no n+1).
select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'scan2'), jsonb_build_array(
    pg_temp.finding('auth.route_unprotected', 'security', 'high', 'src/app/api/notes/route.ts', 'POST', 'agent', 'medium')));

-- 15
select results_eq($$select status, last_seen_scan_id = (select id from t_ids where name = 'scan2')
  from public.findings where fingerprint = 'auth.route_unprotected:src/app/api/notes/route.ts:POST'$$,
  $$values ('dismissed'::text, true)$$,
  'same fingerprint = same row: no duplicate, and dismissed stays dismissed');

select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', (select id from t_ids where name = 'scan2'), 'succeeded', null);

-- 16
select is((select status from public.findings where rule_id = 'rls.disabled'), 'fixed',
  'a RULE finding not seen in a succeeded scan becomes fixed');
-- 17
select results_eq($$select status, missed_scans from public.findings where rule_id = 'perf.n_plus_one'$$,
  $$values ('open'::text, 1)$$,
  'an AGENT finding not seen stays open (missed_scans + 1): silence is not proof');

-- ───────────── Scan 3: the RLS problem comes back (regression) ─────────────
insert into t_ids values ('scan3', server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security', 'rls', 'performance', 'ai_cost']));
select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'scan3'), jsonb_build_array(
    pg_temp.finding('rls.disabled', 'rls', 'critical', 'supabase/migrations/0001_init.sql', 'profiles', 'rule', 'high')));

-- 18
select is((select status from public.findings where rule_id = 'rls.disabled'), 'open',
  'a fixed finding that comes back is open again (regression)');
-- 19
select is((select count(*)::int from public.evidence e join public.findings f on f.id = e.finding_id
           where f.rule_id = 'rls.disabled' and e.kind = 'static'), 1,
  'a finding keeps one static evidence row, the newest quote');

-- ───────────── A crashed audit does not block the app forever ─────────────
-- Make scan 3 look like it started 2 hours ago and its process died.
reset role;
update public.scans set created_at = now() - interval '2 hours' where id = (select id from t_ids where name = 'scan3');
set local role service_role;

insert into t_ids values ('scan4', server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security']));

-- 20
select results_eq($$select status from public.scans
  where id in (select id from t_ids where name in ('scan3', 'scan4')) order by created_at$$,
  $$values ('failed'::text), ('running'::text)$$,
  'a scan stuck for 30+ minutes is failed, and a new audit can start');

select * from finish();
rollback;
