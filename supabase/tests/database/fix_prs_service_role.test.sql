-- The app calls server.* with the service role, not as a superuser. These tests do the same, so a missing grant shows up here.
begin;
select plan(9);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1', 'svc-owner@test.local');
insert into public.orgs (id, name, slug, created_by) values ('00000000-0000-0000-0000-0000000000f2', 'Svc', 'svc-role-test', '00000000-0000-0000-0000-0000000000f1');
insert into public.org_members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f1', 'owner')
  on conflict (org_id, user_id) do nothing;
insert into public.apps (id, org_id, name, repo_full_name, default_branch)
  values ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000f2', 'Svc app', 'test/svc', 'main');
insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, fingerprint)
  values ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f3', 'rls.disabled', 'rls', 'high', 'No RLS', repeat('f', 64));

set local role service_role;

select lives_ok(
  $$ select server.start_fix('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f4', 'template', '00000000-0000-0000-0000-0000000000f1') $$,
  'the service role can start a fix for an owner');
select lives_ok(
  $$ select server.save_fix_draft('00000000-0000-0000-0000-0000000000f2', (select id from public.fix_prs where finding_id = '00000000-0000-0000-0000-0000000000f4'),
       jsonb_build_object('base_sha', repeat('a', 40), 'edits', '[{"type":"create","path":"supabase/migrations/20261207000000_shipwright_x.sql","content":"select 1;"}]'::jsonb, 'diff', 'x', 'files_changed', 1, 'lines_added', 1, 'lines_removed', 0, 'note', '{}'::jsonb, 'risk', 'low', 'checks', '{}'::jsonb)) $$,
  'the service role can save a draft');
select lives_ok(
  $$ select server.approve_fix('00000000-0000-0000-0000-0000000000f2', id, '00000000-0000-0000-0000-0000000000f1', patch_sha256) from public.fix_prs where finding_id = '00000000-0000-0000-0000-0000000000f4' $$,
  'the service role can approve a fix for an owner');
select lives_ok(
  $$ select server.discard_fix('00000000-0000-0000-0000-0000000000f2', (select id from public.fix_prs where finding_id = '00000000-0000-0000-0000-0000000000f4'), '00000000-0000-0000-0000-0000000000f1') $$,
  'the service role can discard a fix for an owner');
select throws_ok(
  $$ select server.start_fix('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f4', 'template', '00000000-0000-0000-0000-0000000000ff') $$,
  '42501', 'only owners and admins can start a fix', 'someone who is not an admin is still refused');
-- The other three: a failed run, and a fix that becomes a pull request and is merged.
select lives_ok(
  $$ select server.fail_fix('00000000-0000-0000-0000-0000000000f2', server.start_fix('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f4', 'template', '00000000-0000-0000-0000-0000000000f1'), 'nope') $$,
  'the service role can fail a fix');
create temp table second_fix as select server.start_fix('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f4', 'template', '00000000-0000-0000-0000-0000000000f1') as id;
select server.save_fix_draft('00000000-0000-0000-0000-0000000000f2', id,
  jsonb_build_object('base_sha', repeat('a', 40), 'edits', '[{"type":"create","path":"a.sql","content":"select 1;"}]'::jsonb, 'diff', 'x', 'files_changed', 1, 'lines_added', 1, 'lines_removed', 0, 'note', '{}'::jsonb, 'risk', 'low', 'checks', '{}'::jsonb)) from second_fix;
select server.approve_fix('00000000-0000-0000-0000-0000000000f2', f.id, '00000000-0000-0000-0000-0000000000f1', f.patch_sha256) from public.fix_prs f join second_fix s on s.id = f.id;
select lives_ok(
  $$ select server.mark_fix_opened('00000000-0000-0000-0000-0000000000f2', id, 'shipwright/fix-svc-test', 1, 'https://github.com/test/svc/pull/1') from second_fix $$,
  'the service role can mark a fix as opened');
select lives_ok(
  $$ select server.set_fix_pr_state('00000000-0000-0000-0000-0000000000f2', id, 'merged') from second_fix $$,
  'the service role can record that the pull request was merged');
select ok(not has_schema_privilege('anon', 'private', 'usage'), 'anon still has no access to the private schema');

reset role;
select * from finish();
rollback;
