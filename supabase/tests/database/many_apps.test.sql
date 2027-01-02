-- A workspace holds many apps, one per repository, and only its own people see them. Run with: pnpm db:test
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

-- A owns Org One. D owns Org Two (an outsider to Org One).
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'a@example.test'),
  ('44444444-4444-4444-4444-444444444444', 'd@example.test');
insert into public.orgs (id, name, slug, created_by) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Org One', 'org-one-apps', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Org Two', 'org-two-apps', '44444444-4444-4444-4444-444444444444');

-- ----- A, the owner of Org One -----
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
set local role authenticated;

select lives_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'one', 'acme/one', 'main')$$, 'the owner adds a first app');
select lives_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'two', 'acme/two', 'main')$$, 'and a second');
select lives_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'three', 'acme/three', 'main')$$, 'and a third');
select is((select count(*)::int from public.apps where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 3, 'the workspace has 3 apps');
select throws_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'again', 'acme/one', 'main')$$, '23505', null, 'a repository cannot be added twice to one workspace');

reset role;

-- ----- D, who is in another organization -----
select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}', true);
set local role authenticated;

select is((select count(*)::int from public.apps), 0, 'another organization sees none of these apps');
select throws_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'x', 'evil/x', 'main')$$, '42501', null, 'and cannot add an app to this workspace');
-- The rule is per workspace: someone else may connect the same repository.
select lives_ok($$insert into public.apps (org_id, name, repo_full_name, default_branch) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'one', 'acme/one', 'main')$$, 'another workspace may use the same repository');

reset role;

set local role anon;
select throws_ok($$select id from public.apps$$, '42501', null, 'a visitor who is not signed in gets nothing');
reset role;

select * from finish();
rollback;
