-- Proves: a new fix keeps the app's repo name, nobody can change it afterwards, and members can't read it.
begin;
select plan(9);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000d1', 'repo-owner@test.local');
insert into public.orgs (id, name, slug, created_by) values ('00000000-0000-0000-0000-0000000000d2', 'Repo', 'repo-test', '00000000-0000-0000-0000-0000000000d1');
insert into public.org_members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000d1', 'owner')
  on conflict (org_id, user_id) do nothing;
insert into public.apps (id, org_id, name, repo_full_name, default_branch)
  values ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000d2', 'Repo app', 'test/first', 'main');
insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, fingerprint)
  values ('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000d3', 'webhook.no_signature', 'security', 'high', 'No signature', repeat('d', 64));

set local role service_role;
create temp table the_fix as select server.start_fix('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000d4', 'agent', '00000000-0000-0000-0000-0000000000d1') as id;
select is((select repo_full_name from public.fix_prs where id = (select id from the_fix)), 'test/first', 'a new fix keeps the repo of its app');

reset role;
update public.apps set repo_full_name = 'test/second' where id = '00000000-0000-0000-0000-0000000000d3';
select is((select repo_full_name from public.fix_prs where id = (select id from the_fix)), 'test/first', 'renaming the app repo does not change the fix');
select throws_ok($$ update public.fix_prs set repo_full_name = 'test/second' where id = (select id from the_fix) $$, 'SWF03', null, 'the repo of a fix cannot be changed');
select throws_ok($$ update public.fix_prs set repo_full_name = null where id = (select id from the_fix) $$, 'SWF03', null, 'nor removed');
select ok(not has_column_privilege('authenticated', 'public.fix_prs', 'repo_full_name', 'select'), 'members cannot read the column');

-- A fix that is being opened cannot be thrown away.
update public.fix_prs set status = 'approved', approved_at = now(), base_sha = repeat('a', 40), edits = '[{"path":"a.ts","kind":"create","replace":"x"}]', diff = 'd', patch_sha256 = repeat('b', 64)
  where id = (select id from the_fix);
set local role service_role;
select lives_ok($$ select server.claim_fix_for_pr('00000000-0000-0000-0000-0000000000d2', id) from the_fix $$, 'the server can claim an approved fix');
select throws_ok($$ select server.discard_fix('00000000-0000-0000-0000-0000000000d2', id, '00000000-0000-0000-0000-0000000000d1') from the_fix $$, 'SWF04', null, 'no discard while it is being opened');
reset role;
update public.fix_prs set opening_at = now() - interval '2 minutes' where id = (select id from the_fix);
set local role service_role;
select lives_ok($$ select server.discard_fix('00000000-0000-0000-0000-0000000000d2', id, '00000000-0000-0000-0000-0000000000d1') from the_fix $$, 'an old claim does not block');
reset role;
select ok(not has_function_privilege('authenticated', 'server.claim_fix_for_pr(uuid, uuid)', 'execute'), 'a signed-in user cannot claim a fix');

select * from finish();
rollback;
