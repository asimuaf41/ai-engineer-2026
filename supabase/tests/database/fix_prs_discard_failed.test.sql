-- Proves: a fix that failed (no patch) can be discarded by an admin, and the rule "nothing reaches a human without a full patch" still holds.
begin;
select plan(5);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e1', 'discard-owner@test.local');
insert into public.orgs (id, name, slug, created_by) values ('00000000-0000-0000-0000-0000000000e2', 'Discard', 'discard-test', '00000000-0000-0000-0000-0000000000e1');
insert into public.org_members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e1', 'owner')
  on conflict (org_id, user_id) do nothing;
insert into public.apps (id, org_id, name, repo_full_name, default_branch)
  values ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e2', 'Discard app', 'test/discard', 'main');
insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, fingerprint)
  values ('00000000-0000-0000-0000-0000000000e4', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3', 'webhook.no_signature', 'security', 'high', 'No signature', repeat('e', 64));

set local role service_role;
create temp table the_fix as select server.start_fix('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e4', 'agent', '00000000-0000-0000-0000-0000000000e1') as id;
reset role;
update public.fix_prs set status = 'failed', error = 'The AI could not finish.' where id = (select id from the_fix);
select ok((select base_sha is null and edits is null and diff is null and patch_sha256 is null from public.fix_prs where id = (select id from the_fix)), 'the failed fix has no patch');

set local role service_role;
select lives_ok($$ select server.discard_fix('00000000-0000-0000-0000-0000000000e2', id, '00000000-0000-0000-0000-0000000000e1') from the_fix $$, 'an admin can discard a failed fix that has no patch');
reset role;
select is((select status from public.fix_prs where id = (select id from the_fix)), 'discarded', 'it is discarded');

-- The rule stays: a fix waiting for approval without a patch is still refused.
select throws_ok($$ update public.fix_prs set status = 'awaiting_approval' where id = (select id from the_fix) $$, '23514', null, 'a fix cannot wait for approval without a patch');
select throws_ok($$ update public.fix_prs set status = 'approved', approved_at = now() where id = (select id from the_fix) $$, '23514', null, 'nor be approved without a patch');

select * from finish();
rollback;
