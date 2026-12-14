-- supabase/tests/database/shared_budget.test.sql
-- Proves: the cost of each model step is added to the agent's row at once, the answer is the total of the WHOLE scan
-- (all agents), a negative or huge cost is refused, another org can't touch the scan, and only the server may call it.
begin;
select plan(9);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');
insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main');
insert into public.code_indexes (id, org_id, app_id, commit_sha, status, embedding_model, dims, finished_at) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   repeat('a', 40), 'ready', 'voyage-code-4', 1024, now());

create temporary table ids (k text primary key, v text);
grant all on ids to authenticated;
create function pg_temp.id(p_k text) returns uuid language sql as $$ select v::uuid from ids where k = p_k $$;

insert into ids values ('s1', server.queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001',
  '[{"step":"claim","label":"Getting ready"}]'::jsonb, 'full', 'manual', array['security', 'rls'])::text);

-- 1: the first step of the first agent
select is(server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security', 0.10),
  0.1000::numeric, 'the answer is the total of the scan');
-- 2: a second agent adds to the SAME total
select is(server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'rls', 0.25),
  0.3500::numeric, 'another agent adds to the same total');
-- 3: more steps of the first agent
select is(server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security', 0.05),
  0.4000::numeric, 'every step is added, none replaced');
-- 4: the agent row has its own part
select is((select cost_usd from public.agent_runs where scan_id = pg_temp.id('s1') and agent = 'security'),
  0.1500::numeric, 'the agent row holds only its own cost');
-- 5: the budget check sees the same number
select is(server.scan_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1')), 0.4000::numeric,
  'scan_cost agrees');

-- 6, 7: bad costs are refused
select throws_ok($$ select server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security', -1) $$,
  'P0001', null, 'a negative cost is refused');
select throws_ok($$ select server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security', 50) $$,
  'P0001', null, 'a huge cost is refused');

-- 8: another org can't add to this scan
select throws_ok($$ select server.add_agent_cost('bbbbbbbb-0000-0000-0000-000000000002', pg_temp.id('s1'), 'security', 0.01) $$,
  'P0001', null, 'another org can not touch this scan');

-- 9: only the server calls it
set local role authenticated;
select throws_ok($$ select server.add_agent_cost('aaaaaaaa-0000-0000-0000-000000000001', pg_temp.id('s1'), 'security', 0.01) $$,
  '42501', null, 'a signed-in person can not call it');
reset role;

select * from finish();
rollback;
