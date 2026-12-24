-- supabase/tests/database/weekly_digest.test.sql
-- Proves: only OWNERS who did not opt out get the weekly digest, one claim per owner per week
-- (a second run never sends twice; a half-finished send is retried, not duplicated), opt-out
-- works and is safe to repeat, and browsers (anon and signed-in) can't read, write or call anything.
begin;
select plan(21);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),     -- Acme owner
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),      -- Acme member
  ('44444444-4444-4444-4444-444444444444', 'di@acme.test'),      -- Acme admin
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');    -- Globex owner

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'member'),
  ('aaaaaaaa-0000-0000-0000-000000000001', '44444444-4444-4444-4444-444444444444', 'admin');

-- ───────────── who gets it ─────────────
-- 1
select set_eq($$ select * from server.digest_orgs() $$,
  array['aaaaaaaa-0000-0000-0000-000000000001'::uuid, 'bbbbbbbb-0000-0000-0000-000000000002'::uuid],
  'every org with an owner is listed');
-- 2
select set_eq($$ select * from server.digest_recipients('aaaaaaaa-0000-0000-0000-000000000001') $$,
  array['11111111-1111-1111-1111-111111111111'::uuid],
  'owners only: the admin and the member of Acme get no digest');
-- 3
select set_eq($$ select * from server.digest_recipients('bbbbbbbb-0000-0000-0000-000000000002') $$,
  array['22222222-2222-2222-2222-222222222222'::uuid],
  'each org lists only its own owner');

-- ───────────── one email per owner per week ─────────────
-- 4
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W51'),
  'new', 'the first claim of the week is new');
-- 5
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W51'),
  'retry', 'a claim that was never marked sent is a retry (same idempotency key), not a second email');
select server.mark_digest_sent('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W51', 'em_1');
-- 6
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W51'),
  'done', 'once sent, the same week is done: a second run sends nothing');
-- 7
select lives_ok($$ select server.mark_digest_sent('aaaaaaaa-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111', '2026-W51', 'em_2') $$, 'marking sent twice is safe');
-- 8
select is((select provider_id from public.digest_sends where org_id = 'aaaaaaaa-0000-0000-0000-000000000001' and iso_week = '2026-W51'),
  'em_1', 'the first provider id is kept');
-- 9
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W52'),
  'new', 'next week is a new email');
-- 10
update public.digest_sends set created_at = now() - interval '21 hours'
where org_id = 'aaaaaaaa-0000-0000-0000-000000000001' and iso_week = '2026-W52';
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '2026-W52'),
  'stale', 'a send left half-finished for 20+ hours is never sent again (the provider forgot its idempotency key)');
-- 11
select is(server.claim_digest('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', '2026-W51'),
  'done', 'a member (not an owner) can never be claimed');
-- 12
select is(server.claim_digest('bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '2026-W51'),
  'done', 'an owner of org A is nothing in org B');
-- 13
select throws_ok($$ select server.mark_digest_sent('bbbbbbbb-0000-0000-0000-000000000002',
  '22222222-2222-2222-2222-222222222222', '2026-W51', 'em_x') $$, 'P0001', null,
  'no claim, no "sent": a send must be claimed first');
-- 14
select throws_ok($$ insert into public.digest_sends (org_id, user_id, iso_week)
  values ('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'week 51') $$, '23514', null,
  'the week must look like 2026-W51');

-- ───────────── unsubscribe ─────────────
-- 15
select ok(server.opt_out_digest('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222'),
  'an owner can opt out');
-- 16
select ok(server.opt_out_digest('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222'),
  'opting out twice is safe');
-- 17
select is(server.opt_out_digest('bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111'),
  false, 'a forged pair (not a member of that org) does nothing');
-- 18
select ok(not exists (select 1 from server.digest_orgs() o where o = 'bbbbbbbb-0000-0000-0000-000000000002')
  and server.claim_digest('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', '2026-W52') = 'done',
  'an opted-out owner gets no digest, and the org drops out when nobody wants it');

-- ───────────── browsers get nothing ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- 19
select throws_ok($$ select count(*) from public.digest_sends $$, '42501', null,
  'a signed-in owner cannot read the send log');
-- 20
select throws_ok($$ select server.opt_out_digest('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111') $$,
  '42501', null, 'a signed-in user cannot call the server functions');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
-- 21
select throws_ok($$ select count(*) from public.digest_opt_outs $$, '42501', null, 'anon gets nothing');

select * from finish();
rollback;
