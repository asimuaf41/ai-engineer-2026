-- supabase/tests/database/durable_runs.test.sql
-- Proves: a scan starts queued with its step list, only ONE workflow run can own it, a retry
-- never moves a finished step back, a retried agent's cost is added (not replaced), a member can
-- stop an audit and late steps can't write to it, failing is safe to repeat, the sweeper frees
-- dead scans and fixes, members watch progress of their own org only, and only the server writes.
begin;
select plan(34);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),     -- Acme owner
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),      -- Acme member (not admin)
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');    -- Globex owner

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'member');

insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('a0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme Blog', 'acme/blog', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main');

insert into public.code_indexes (id, org_id, app_id, commit_sha, status, embedding_model, dims, finished_at) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   repeat('a', 40), 'ready', 'voyage-code-4', 1024, now()),
  ('c1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
   repeat('c', 40), 'ready', 'voyage-code-4', 1024, now()),
  ('c2000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002',
   repeat('b', 40), 'ready', 'voyage-code-4', 1024, now());

insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, file_path, line,
  fingerprint, status, detector) values
  ('f0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'rls.disabled', 'rls', 'critical', 'Anyone can read profiles', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:profiles', 'open', 'rule'),
  ('f0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'perf.missing_fk_index', 'performance', 'medium', 'Slow lookups on notes', 'supabase/migrations/0001_init.sql', 9,
   'perf.missing_fk_index:supabase/migrations/0001_init.sql:notes.author_id', 'open', 'rule');

create temporary table ids (k text primary key, v text);
grant all on ids to authenticated;    -- so the tests can still read ids after "set role"

create function pg_temp.steps() returns jsonb language sql as $$
  select '[{"step":"claim","label":"Getting ready"},
           {"step":"rules","label":"Running quick checks"},
           {"step":"agent:security","label":"Security review"},
           {"step":"agent:rls","label":"Database access review"},
           {"step":"save","label":"Saving findings"},
           {"step":"live","label":"Proving findings live"},
           {"step":"finish","label":"Scoring your app"}]'::jsonb $$;

create function pg_temp.id(p_k text) returns uuid language sql as $$ select v::uuid from ids where k = p_k $$;

-- ───────────── queue_scan ─────────────
insert into ids values ('s1', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps())::text);
-- 1
select is((select status || ':' || (heartbeat_at is not null)::text from public.scans where id = pg_temp.id('s1')),
  'queued:true', 'a new scan starts queued, with a heartbeat');
-- 2
select is((select string_agg(step, ',' order by position) from public.run_steps where scan_id = pg_temp.id('s1')),
  'claim,rules,agent:security,agent:rls,save,live,finish', 'the step list is saved in order');
-- 3
select is((select count(*)::int from public.agent_runs where scan_id = pg_temp.id('s1')), 4, 'one agent run per agent');
-- 4
select throws_ok($$ select server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps()) $$,
  'SWA01', null, 'a second active audit for the same app is refused (SWA01)');
-- 5
select throws_ok($$ select server.queue_scan('bbbbbbbb-0000-0000-0000-000000000002',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps()) $$,
  null, null, 'another org cannot queue an audit of Acme''s app');

-- ───────────── claim_scan ─────────────
-- 6
select is(server.claim_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'run_01'), 'running',
  'the workflow claims the scan: queued -> running');
-- 7
select is(server.claim_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'run_01'), 'running',
  'the same run can claim again after a retry');
-- 8
select throws_ok($$ select server.claim_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'run_02') $$,
  'SWD01', null, 'a second run (duplicate event) cannot take the scan (SWD01)');

-- ───────────── set_run_step ─────────────
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'rules', 'running') as r) as _quiet;
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'rules', 'retrying',
  'GitHub was slow. Trying again.') as r) as _quiet;
-- 9
select is((select status || ':' || attempt || ':' || detail from public.run_steps
           where scan_id = pg_temp.id('s1') and step = 'rules'),
  'retrying:1:GitHub was slow. Trying again.', 'retrying keeps the attempt number and a plain-English reason');
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'rules', 'running') as r) as _quiet;
-- 10
select is((select attempt from public.run_steps where scan_id = pg_temp.id('s1') and step = 'rules'), 2,
  'running again counts a second attempt');
-- 11
select is(server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'claim', 'done'), 'ok',
  'a step can finish');
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'rules', 'done') as r) as _quiet;
-- 12
select is((select progress from public.scans where id = pg_temp.id('s1')), 28,
  'progress = finished steps / all steps (2 of 7 = 28%)');
-- 13
select is(server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'rules', 'running'),
  'ignored', 'a late "running" never moves a finished step back');
-- 14
select is((select status from public.run_steps where scan_id = pg_temp.id('s1') and step = 'rules'), 'done',
  'the finished step is still done');
-- 15
select throws_ok($$ select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'),
  'agent:hacker', 'running') $$, null, null, 'an unknown step is refused');
-- 16
select throws_ok($$ select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'),
  'live', 'canceled') $$, null, null, 'the workflow cannot set canceled (only a person cancels)');

-- ───────────── agent cost across retries ─────────────
select server.record_agent_attempt('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security',
  '{"steps": 9, "input_tokens": 1000, "output_tokens": 200, "cost_usd": 0.10, "model": "claude-haiku-5-5"}');
select server.record_agent_attempt('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security',
  '{"steps": 7, "input_tokens": 800, "output_tokens": 150, "cost_usd": 0.15}');
-- 17
select is((select attempts || ':' || cost_usd || ':' || input_tokens from public.agent_runs
           where scan_id = pg_temp.id('s1') and agent = 'security'),
  '2:0.2500:1800', 'a retried agent: 2 attempts, both costs ADDED');
-- 18
select is(server.scan_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1')), 0.2500::numeric,
  'scan_cost counts every attempt (for the $2.50 budget)');

-- ───────────── cancel_scan ─────────────
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'agent:security', 'running') as r) as _quiet;
-- 19
select throws_ok($$ select server.cancel_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'),
  '22222222-2222-2222-2222-222222222222') $$, '42501', null, 'someone from another org cannot stop Acme''s audit');
-- 20
select is(server.cancel_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'),
  '33333333-3333-3333-3333-333333333333'), true, 'a member (not only admins) can stop an audit');
-- 21
select is((select status || ':' || canceled_by::text from public.scans where id = pg_temp.id('s1')),
  'canceled:33333333-3333-3333-3333-333333333333', 'the scan is canceled at once, and we know who did it');
-- 22
select is((select string_agg(step || '=' || status, ',' order by position) from public.run_steps
           where scan_id = pg_temp.id('s1') and step in ('rules', 'agent:security', 'save')),
  'rules=done,agent:security=canceled,save=canceled', 'finished steps stay done, the rest are canceled');
-- 23
select is(server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s1'), 'agent:rls', 'running'),
  'stop', 'after a cancel, the next step is told to stop');
-- 24
select throws_ok($$ select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', pg_temp.id('s1'), '[]'::jsonb) $$, null, null,
  'a late step cannot save findings into a canceled scan');
-- 25
select is(server.cancel_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'),
  '11111111-1111-1111-1111-111111111111'), false, 'canceling twice is safe (false, no error)');

-- ───────────── fail_scan ─────────────
insert into ids values ('s2', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps())::text);
select server.claim_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s2'), 'run_03');
select count(*) from (select server.set_run_step('aaaaaaaa-0000-0000-0000-000000000001', 'scan', pg_temp.id('s2'), 'rules', 'running') as r) as _quiet;
-- 26
select is(server.fail_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s2'), 'GitHub is down. Please try again later.'),
  true, 'after a cancel the app is free: a new audit can start, and fail');
-- 27
select is((select string_agg(step || '=' || status, ',' order by position) from public.run_steps
           where scan_id = pg_temp.id('s2') and step in ('rules', 'save')),
  'rules=failed,save=skipped', 'fail: the running step failed, steps that never ran are skipped');
-- 28
select is(server.fail_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s2'), 'again'), false,
  'failing twice is safe (onFailure can run more than once)');

-- ───────────── stuck runs ─────────────
-- A dead scan (no heartbeat for 25 min) does not block the next audit.
insert into ids values ('s3', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps())::text);
select server.claim_scan('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s3'), 'run_04');
update public.scans set heartbeat_at = now() - interval '25 minutes' where id = pg_temp.id('s3');
insert into ids values ('s4', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', pg_temp.steps())::text);
-- 29
select is((select status from public.scans where id = pg_temp.id('s3')) || ',' ||
          (select status from public.scans where id = pg_temp.id('s4')),
  'failed,queued', 'a scan with no heartbeat for 20+ min is failed, and the new one starts');

-- The sweeper: a scan whose event was lost + a fix stuck in generating + an approved fix with no PR.
insert into ids values ('s5', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000003', pg_temp.steps())::text);
update public.scans set created_at = now() - interval '11 minutes', heartbeat_at = now() - interval '11 minutes'
  where id = pg_temp.id('s5');
insert into ids values ('fx1', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111')::text);
update public.fix_prs set created_at = now() - interval '11 minutes' where id = pg_temp.id('fx1');
insert into ids values ('fx2', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000002', 'template', '11111111-1111-1111-1111-111111111111')::text);
insert into ids values ('h2', server.save_fix_draft('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('fx2'),
  jsonb_build_object('base_sha', repeat('a', 40),
    'edits', '[{"path":"supabase/migrations/20261210000000_shipwright_fix.sql","kind":"create","replace":"create index ...;"}]'::jsonb,
    'diff', '+create index ...;', 'files_changed', 1, 'lines_added', 1, 'lines_removed', 0,
    'note', '{}'::jsonb, 'risk', 'low', 'checks', '{}'::jsonb)));
select server.approve_fix('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('fx2'),
  '11111111-1111-1111-1111-111111111111', (select v from ids where k = 'h2'));
select server.add_run_steps('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('fx2'),
  '[{"step":"stale_check","label":"Checking your code did not change"},{"step":"open_pr","label":"Opening the pull request"}]');
-- 30
select is(server.add_run_steps('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('fx2'),
  '[{"step":"stale_check","label":"Checking your code did not change"},{"step":"open_pr","label":"Opening the pull request"}]'),
  0, 'adding the same fix steps twice adds nothing');
update public.fix_prs set approved_at = now() - interval '61 minutes' where id = pg_temp.id('fx2');
-- 31
select is(server.sweep_stuck_runs(), '{"scans": 1, "fixes": 2}'::jsonb,
  'the sweeper fails 1 lost scan and 2 stuck fixes (s4 is fresh, so it stays)');
-- 32
select is((select (select error from public.scans where id = pg_temp.id('s5')) || ' | ' ||
                  (select string_agg(status, ',' order by position) from public.run_steps where fix_id = pg_temp.id('fx2'))),
  'This audit never started. Please run it again. | skipped,skipped',
  'plain-English reason for the lost scan; the dead fix''s steps are closed');

-- ───────────── who can see and write ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
-- 33
select ok((select count(*) from public.run_steps) > 0
          and (select count(*) from public.run_steps where org_id <> 'aaaaaaaa-0000-0000-0000-000000000001') = 0,
  'a member watches the steps of their own org only');
-- 34
select throws_ok($$ insert into public.run_steps (org_id, scan_id, step, label, position)
  values ('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s4'), 'fake', 'Fake', 9) $$, '42501', null,
  'nobody writes progress from the browser');

select * from finish();
rollback;
