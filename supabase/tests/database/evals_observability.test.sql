-- supabase/tests/database/evals_observability.test.sql
-- Proves: every audit and fix remembers the plan it started on, the eval runner can only run one
-- eval at a time and can save the same case twice without counting it twice, recall / precision /
-- false alarms / cost per audit are computed right, a finished run can become the baseline and the
-- gate catches worse quality, more decoys and higher cost, the cost report shows real cost per
-- audit and per plan (refunds left out), and the browser can't read or call any of it.
begin;
select plan(41);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');
insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('a0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme Blog', 'acme/blog', 'main');

-- Acme Blog has Guardian ($39), Acme CRM had a Fix Pack that was refunded ($149, must not count).
insert into public.entitlements (org_id, app_id, kind, status, source_ref, amount_cents, currency) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 'guardian', 'active',
   'sub_test_blog', 3900, 'usd'),
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'fix_pack', 'refunded',
   'pi_test_refunded', 14900, 'usd');

insert into public.scans (id, org_id, app_id, status, started_at, finished_at) values
  ('5c000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'succeeded', now() - interval '10 minutes', now() - interval '8 minutes'),
  ('5c000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
   'succeeded', now() - interval '6 minutes', now() - interval '2 minutes');
insert into public.scans (id, org_id, app_id, status, plan_at_start) values
  ('5c000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'failed', 'fix_pack');

insert into public.agent_runs (org_id, scan_id, agent, status, model, cost_usd) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', 'security', 'succeeded', 'claude-haiku-5-5', 0.0100),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', 'rls', 'succeeded', 'claude-haiku-5-5', 0.0200),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000002', 'security', 'succeeded', 'claude-sonnet-5-6', 0.3000),
  ('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000003', 'security', 'failed', 'claude-haiku-5-5', 0.0050);

insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, file_path, line, fingerprint, status, detector) values
  ('f0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
   'rls.disabled', 'rls', 'critical', 'Anyone can read posts', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:posts', 'open', 'rule');
insert into public.fix_prs (org_id, finding_id, app_id, cost_usd) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000003', 0.0400);

-- ───────────── plan at start ─────────────
-- 1..4
select is((select plan_at_start from public.scans where id = '5c000000-0000-0000-0000-000000000001'), 'free',
  'an audit on a free app remembers "free"');
select is((select plan_at_start from public.scans where id = '5c000000-0000-0000-0000-000000000002'), 'guardian',
  'an audit on a Guardian app remembers "guardian"');
select is((select plan_at_start from public.scans where id = '5c000000-0000-0000-0000-000000000003'), 'fix_pack',
  'a plan given by the server is kept, not overwritten');
select is((select plan_at_start from public.fix_prs where finding_id = 'f0000000-0000-0000-0000-000000000003'), 'guardian',
  'a fix remembers its plan too');

-- 5 the server role can use the plan helper (the trigger needs it)
set local role service_role;
select lives_ok($$ select private.app_paid_plan('a0000000-0000-0000-0000-000000000003') $$,
  'service_role can read an app''s plan (Day 21 doors and today''s trigger)');
reset role;

-- 6..7 trace ids
select ok(server.set_agent_trace('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000002',
  'security', '0123456789abcdef0123456789abcdef'), 'the server saves an agent''s trace id');
select throws_ok($$ select server.set_agent_trace('aaaaaaaa-0000-0000-0000-000000000001',
  '5c000000-0000-0000-0000-000000000002', 'security', 'not a trace id') $$, '23514', null,
  'a trace id must look like one (32 hex characters)');

-- ───────────── eval runs ─────────────
create temp table ids (name text primary key, id uuid);
grant all on ids to public;

-- 8
insert into ids select 'run1', server.start_eval_run(
  '{"label":"haiku baseline","mode":"full","models":{"security":"claude-haiku-5-5"},"golden_version":"g2","repeats":2,"budget_usd":3}');
select isnt((select id from ids where name = 'run1'), null, 'an eval run starts');
-- 9
select throws_ok($$ select server.start_eval_run('{"label":"second","mode":"full","golden_version":"g2"}') $$,
  'SWE03', null, 'only one eval can run at a time');

-- 10..12 save cases (vibe-notes: 2 attempts; clean-crm: 1 attempt)
select is(server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"vibe-notes","attempt":1,"source":"security","tp":8,"fp":1,"fn":2,"cost_usd":0.02}'), 0.02::numeric,
  'saving a case returns the money spent so far');
select is(server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"vibe-notes","attempt":1,"source":"security","tp":8,"fp":1,"fn":2,"cost_usd":0.02}'), 0.02::numeric,
  'saving the same case again (a retry) does not count its cost twice');
select is((select count(*)::int from public.eval_cases where run_id = (select id from ids where name = 'run1')), 1,
  'still one row after the retry');

select server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"vibe-notes","attempt":2,"source":"security","tp":7,"fp":1,"fn":3,"cost_usd":0.02}');
select server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"clean-crm","attempt":1,"source":"security","tp":0,"fp":2,"fn":0,"decoys_flagged":1,"cost_usd":0.01}');

-- 13
select throws_ok($$ select server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"vibe-notes","attempt":1,"source":"magic","tp":1}') $$, '23514', null,
  'an unknown source is refused');

-- 14..18 the maths: tp 15, fp 4, fn 5, audits 3, cost 0.05
select is((server.eval_summary((select id from ids where name = 'run1')) ->> 'recall')::numeric, 0.75,
  'recall = 15 / (15 + 5)');
select is((server.eval_summary((select id from ids where name = 'run1')) ->> 'precision')::numeric, 0.789,
  'precision = 15 / (15 + 4)');
select is((server.eval_summary((select id from ids where name = 'run1')) ->> 'falseAlarmsPerAudit')::numeric, 1.33,
  'false alarms per audit = 4 / 3 audits');
select is((server.eval_summary((select id from ids where name = 'run1')) ->> 'costPerAudit')::numeric, 0.0167,
  'cost per audit = $0.05 / 3');
select is((server.eval_summary((select id from ids where name = 'run1')) ->> 'flaky')::int, 1,
  'vibe-notes security found 8 then 7: one flaky case');

-- 19..22 finish + baseline
select throws_ok($$ select server.set_eval_baseline((select id from ids where name = 'run1')) $$, 'SWE02', null,
  'a running eval can''t be the baseline');
select ok(server.finish_eval_run((select id from ids where name = 'run1'), 'succeeded'), 'the run finishes');
select ok(not server.finish_eval_run((select id from ids where name = 'run1'), 'failed'),
  'finishing twice changes nothing (returns false)');
select throws_ok($$ select server.save_eval_case((select id from ids where name = 'run1'),
  '{"repo":"late","attempt":1,"source":"rules"}') $$, 'SWE01', null,
  'a late write to a finished run is refused');

-- 23..24
select is((server.eval_gate((select id from ids where name = 'run1')) ->> 'pass')::boolean, true,
  'with no baseline yet the gate passes');
select server.set_eval_baseline((select id from ids where name = 'run1'));
select ok((select is_baseline from public.eval_runs where id = (select id from ids where name = 'run1')),
  'a finished run becomes the baseline');

-- 25..28 a worse run: lower recall, a decoy more, cost 3x
insert into ids select 'run2', server.start_eval_run('{"label":"cheap prompt","mode":"full","golden_version":"g2"}');
select server.save_eval_case((select id from ids where name = 'run2'),
  '{"repo":"vibe-notes","attempt":1,"source":"security","tp":5,"fp":1,"fn":5,"cost_usd":0.03}');
select server.save_eval_case((select id from ids where name = 'run2'),
  '{"repo":"clean-crm","attempt":1,"source":"security","tp":0,"fp":3,"fn":0,"decoys_flagged":2,"cost_usd":0.07}');
select server.finish_eval_run((select id from ids where name = 'run2'), 'succeeded');
select is((server.eval_gate((select id from ids where name = 'run2')) ->> 'pass')::boolean, false,
  'a worse run fails the gate');
select ok((server.eval_gate((select id from ids where name = 'run2')) ->> 'reasons') like '%Recall fell%',
  'the gate says recall fell');
select ok((server.eval_gate((select id from ids where name = 'run2')) ->> 'reasons') like '%decoys%',
  'the gate says more decoys were flagged');
select ok((server.eval_gate((select id from ids where name = 'run2')) ->> 'reasons') like '%Cost per audit rose%',
  'the gate says cost per audit rose');

-- 29..30 a better run passes and can become the new baseline (only one per mode)
insert into ids select 'run3', server.start_eval_run('{"label":"security@2","mode":"full","golden_version":"g2"}');
select server.save_eval_case((select id from ids where name = 'run3'),
  '{"repo":"vibe-notes","attempt":1,"source":"security","tp":10,"fp":0,"fn":0,"cost_usd":0.02}');
select server.save_eval_case((select id from ids where name = 'run3'),
  '{"repo":"clean-crm","attempt":1,"source":"security","tp":0,"fp":0,"fn":0,"cost_usd":0.01}');
select server.finish_eval_run((select id from ids where name = 'run3'), 'succeeded');
select is((server.eval_gate((select id from ids where name = 'run3')) ->> 'pass')::boolean, true,
  'a better run passes the gate');
select server.set_eval_baseline((select id from ids where name = 'run3'));
select is((select count(*)::int from public.eval_runs where mode = 'full' and is_baseline), 1,
  'still exactly one baseline per mode');

-- 31 a rules-only run is not compared with the full baseline
insert into ids select 'run4', server.start_eval_run('{"label":"ci rules","mode":"rules_only","golden_version":"g2"}');
select server.save_eval_case((select id from ids where name = 'run4'),
  '{"repo":"vibe-notes","attempt":1,"source":"rules","tp":9,"fp":0,"fn":1}');
select server.finish_eval_run((select id from ids where name = 'run4'), 'succeeded');
select ok((server.eval_gate((select id from ids where name = 'run4')) ->> 'reasons') like '%No baseline yet%',
  'rules-only runs have their own baseline');

-- 32 a crashed runner does not block evals forever
insert into public.eval_runs (label, mode, golden_version, started_at)
  values ('crashed', 'full', 'g2', now() - interval '3 hours');
insert into ids select 'run5', server.start_eval_run('{"label":"after crash","mode":"full","golden_version":"g2"}');
select is((select status from public.eval_runs where label = 'crashed'), 'failed',
  'a run stuck for 2+ hours is failed so a new one can start');
select server.finish_eval_run((select id from ids where name = 'run5'), 'canceled');

-- 33
select is(jsonb_array_length(server.eval_scoreboard(3)), 3, 'the scoreboard returns the newest n runs');

-- ───────────── cost report ─────────────
create temp table rep as select server.cost_report(now() - interval '1 day', now() + interval '1 minute') r;
-- 34 audits: 0.03, 0.30, 0.005 -> count 3, total 0.335
select is(array[(select (r -> 'audits' ->> 'count') from rep), (select (r -> 'audits' ->> 'totalUsd') from rep),
                (select (r -> 'audits' ->> 'failed') from rep)],
  array['3', '0.3350', '1'], 'cost report: 3 audits, $0.335, 1 failed');
-- 35 guardian plan: revenue 39, audit 0.30 + fix 0.04 -> margin 38.66
select is((select p from rep, jsonb_array_elements(r -> 'byPlan') p where p ->> 'plan' = 'guardian'),
  '{"plan":"guardian","audits":1,"auditUsd":0.3000,"fixes":1,"fixUsd":0.0400,"revenueUsd":39.0000000000000000,"marginUsd":38.66}'::jsonb,
  'cost report per plan: Guardian revenue, cost and margin');
-- 36 the refunded Fix Pack is not revenue
select is((select p ->> 'revenueUsd' from rep, jsonb_array_elements(r -> 'byPlan') p where p ->> 'plan' = 'fix_pack')::numeric,
  0::numeric, 'a refunded Fix Pack is not counted as revenue');

-- 37 the most expensive audit comes first, with its trace id
select is(array[(select r -> 'topAudits' -> 0 ->> 'scanId' from rep), (select r -> 'topAudits' -> 0 ->> 'traceId' from rep)],
  array['5c000000-0000-0000-0000-000000000002', '0123456789abcdef0123456789abcdef'],
  'top audits: most expensive first, with a trace link');
-- 38 your own orgs are left out
insert into public.internal_orgs (org_id, reason) values ('aaaaaaaa-0000-0000-0000-000000000001', 'golden set');
select is((server.cost_report(now() - interval '1 day', now() + interval '1 minute') -> 'audits' ->> 'count')::int, 0,
  'audits of internal orgs (golden set, testing) are not production cost');

-- ───────────── the browser sees nothing ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- 39
select throws_ok($$ select count(*) from public.eval_runs $$, '42501', null,
  'even an org owner can''t read eval results');
-- 40
select throws_ok($$ select server.eval_summary(gen_random_uuid()) $$, '42501', null,
  'the browser can''t call the eval functions');
-- 41
select throws_ok($$ select trace_id from public.agent_runs $$, '42501', null,
  'trace ids stay on the server');
reset role;
select * from finish();
rollback;
