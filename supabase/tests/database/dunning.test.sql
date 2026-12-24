-- supabase/tests/database/dunning.test.sql
-- Proves: a "payment failed" email is claimed once per subscription, period, step and person; only owners and admins get one;
-- another org's subscription gives nothing; an old half-finished claim is not sent again; browsers and anon see nothing.
begin;
select plan(14);

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('44444444-4444-4444-4444-444444444444', 'dee@acme.test'),
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');
insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', 'admin'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'member');
insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main');
select server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  'stripe', 'sub_due', 'past_due', '2027-01-19T00:00:00Z', false, now());

-- 1..4 who is told, and about what
create temp table t as select server.dunning_target('aaaaaaaa-0000-0000-0000-000000000001', 'sub_due') as j;
select is((select j ->> 'status' from t), 'past_due', 'the status now');
select is((select j ->> 'orgSlug' from t), 'acme', 'the slug for the link');
select is((select array(select jsonb_array_elements_text(j -> 'userIds') order by 1) from t),
  array['11111111-1111-1111-1111-111111111111', '44444444-4444-4444-4444-444444444444'], 'owners and admins, not members');
select is(server.dunning_target('bbbbbbbb-0000-0000-0000-000000000002', 'sub_due'), null, 'another org gets nothing');

create function pg_temp.claim(p_step int, p_user text, p_org text default 'aaaaaaaa-0000-0000-0000-000000000001') returns text language sql as
  $$ select server.claim_dunning(p_org::uuid, 'sub_due', '2027-01-19T00:00:00Z', p_step, p_user::uuid) $$;
-- 5..10 one email each
select is(pg_temp.claim(1, '11111111-1111-1111-1111-111111111111'), 'new', 'the first claim');
select is(pg_temp.claim(1, '11111111-1111-1111-1111-111111111111'), 'retry', 'a half-finished send may try again');
select server.mark_dunning_sent('aaaaaaaa-0000-0000-0000-000000000001', 'sub_due', '2027-01-19T00:00:00Z', 1,
  '11111111-1111-1111-1111-111111111111', 'em_1');
select is(pg_temp.claim(1, '11111111-1111-1111-1111-111111111111'), 'done', 'sent once');
select is(pg_temp.claim(2, '11111111-1111-1111-1111-111111111111'), 'new', 'the reminder is its own email');
select is(pg_temp.claim(1, '33333333-3333-3333-3333-333333333333'), 'done', 'a member is never emailed');
select is(pg_temp.claim(1, '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-0000-0000-0000-000000000002'), 'done',
  'another org can not claim for this subscription');
-- 11 an old half-finished claim
update public.dunning_sends set created_at = now() - interval '21 hours' where step = 2;
select is(pg_temp.claim(2, '11111111-1111-1111-1111-111111111111'), 'stale', 'too old to send again');

-- 12..14 the browser
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select throws_ok($$ select count(*) from public.dunning_sends $$, '42501', null, 'the browser can not read the send log');
select throws_ok($$ select server.dunning_target('aaaaaaaa-0000-0000-0000-000000000001', 'sub_due') $$, '42501', null,
  'the browser can not call the server functions');
reset role;
set local role anon;
select throws_ok($$ select count(*) from public.dunning_sends $$, '42501', null, 'anon sees nothing');
reset role;
select * from finish();
rollback;
