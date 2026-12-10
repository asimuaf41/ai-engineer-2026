-- Proves: a failed AI fix keeps what it cost; values that are not given are not wiped; only the server can call fail_fix.
begin;
select plan(5);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000c1', 'cost-owner@test.local');
insert into public.orgs (id, name, slug, created_by) values ('00000000-0000-0000-0000-0000000000c2', 'Cost', 'cost-test', '00000000-0000-0000-0000-0000000000c1');
insert into public.org_members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c1', 'owner')
  on conflict (org_id, user_id) do nothing;
insert into public.apps (id, org_id, name, repo_full_name, default_branch)
  values ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000c2', 'Cost app', 'test/cost', 'main');
insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, fingerprint)
  values ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c3', 'webhook.no_signature', 'security', 'high', 'No signature', repeat('c', 64));

set local role service_role;
create temp table the_fix as select server.start_fix('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c4', 'agent', '00000000-0000-0000-0000-0000000000c1') as id;

select lives_ok(
  $$ select server.fail_fix('00000000-0000-0000-0000-0000000000c2', id, 'The AI could not finish.', p_model => 'model-x', p_prompt_version => 'fix@1',
       p_input_tokens => 1200, p_output_tokens => 300, p_cost_usd => 0.0123) from the_fix $$,
  'the server can fail a fix and record what it cost');
select is(
  (select status || ':' || model || ':' || prompt_version || ':' || input_tokens || ':' || output_tokens || ':' || cost_usd from public.fix_prs where id = (select id from the_fix)),
  'failed:model-x:fix@1:1200:300:0.0123', 'the model, prompt version, tokens and cost are saved');

create temp table next_fix as select server.start_fix('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000c4', 'agent', '00000000-0000-0000-0000-0000000000c1') as id;
select server.fail_fix('00000000-0000-0000-0000-0000000000c2', id, 'Stopped.') from next_fix;
select is(
  (select input_tokens || ':' || output_tokens || ':' || cost_usd::numeric(10,4) || ':' || coalesce(model, '-') from public.fix_prs where id = (select id from next_fix)),
  '0:0:0.0000:-', 'without those values nothing is invented');

reset role;
select ok(not has_function_privilege('authenticated', 'server.fail_fix(uuid, uuid, text, text, text, text, int, int, numeric)', 'execute'), 'a signed-in user cannot call fail_fix');
select ok(not has_function_privilege('anon', 'server.fail_fix(uuid, uuid, text, text, text, text, int, int, numeric)', 'execute'), 'a stranger cannot call fail_fix');

select * from finish();
rollback;
