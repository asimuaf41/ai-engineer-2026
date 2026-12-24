-- supabase/tests/database/billing.test.sql
-- Proves: a webhook event is handled once (retry after a crash is allowed), one customer per org,
-- a Fix Pack unlocks fixes for ONE app for 30 days and never twice for one payment, the free plan
-- gets 1 audit per 7 days (failed audits don't count), push audits need Guardian, Guardian follows
-- the provider's state (late events are ignored, canceled is final, one live Guardian per app),
-- refunds take access back, expired packs are written down, expert payments must match the quote,
-- members read their plan but never write money columns, and strangers and anon see nothing.
begin;
select plan(59);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),     -- Acme owner
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),      -- Acme member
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
  ('c1000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
   repeat('c', 40), 'ready', 'voyage-code-4', 1024, now());

insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, file_path, line,
  fingerprint, status, detector) values
  ('f0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'rls.disabled', 'rls', 'critical', 'Anyone can read profiles', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:profiles', 'open', 'rule'),
  ('f0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
   'rls.disabled', 'rls', 'critical', 'Anyone can read posts', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:posts', 'open', 'rule');

-- ───────────── Webhook inbox ─────────────
-- 1..3
select is(server.begin_billing_event('stripe', 'evt_1', 'checkout.session.completed'), 'new',
  'first delivery of an event is new');
select is(server.begin_billing_event('stripe', 'evt_1', 'checkout.session.completed'), 'retry',
  'an event we never finished (crash) may be processed again');
select server.finish_billing_event('stripe', 'evt_1', 'processed', 'aaaaaaaa-0000-0000-0000-000000000001');
select is(server.begin_billing_event('stripe', 'evt_1', 'checkout.session.completed'), 'duplicate',
  'a processed event is a duplicate: do nothing');

-- 4..5 one customer per org
select is(server.save_billing_customer('aaaaaaaa-0000-0000-0000-000000000001', 'stripe', 'cus_first'), 'cus_first',
  'the first customer is saved');
select is(server.save_billing_customer('aaaaaaaa-0000-0000-0000-000000000001', 'stripe', 'cus_second'), 'cus_first',
  'a parallel checkout gets the SAME customer back');

-- ───────────── Fix Pack ─────────────
-- 6
select throws_ok($$ select server.gated_start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111') $$,
  'SWB01', null, 'free plan: no fix PRs');

-- 7..9
select isnt(server.grant_fix_pack('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  'stripe', 'cs_test_pack1', 14900, 'USD'), null, 'a paid checkout grants a Fix Pack');
select is(server.grant_fix_pack('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  'stripe', 'cs_test_pack1', 14900, 'USD'),
  (select id from public.entitlements where source_ref = 'cs_test_pack1'),
  'the same payment twice returns the same pack');
select is((select count(*)::int from public.entitlements where source_ref = 'cs_test_pack1'), 1,
  'still exactly one pack for one payment');

-- 10..11
select is((select plan from public.orgs where id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'fix_pack',
  'orgs.plan follows the entitlements');
select is((select ends_at::date from public.entitlements where source_ref = 'cs_test_pack1'),
  (now() + interval '30 days')::date, 'a Fix Pack lasts 30 days');

-- 12
select isnt(server.gated_start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111'), null,
  'with a Fix Pack the fix starts');

-- 13 the pack is for ONE app
select throws_ok($$ select server.gated_start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000003', 'template', '11111111-1111-1111-1111-111111111111') $$,
  'SWB01', null, 'a Fix Pack does not unlock another app');

-- 14
select throws_ok($$ select server.grant_fix_pack('bbbbbbbb-0000-0000-0000-000000000002',
  'a0000000-0000-0000-0000-000000000001', 'stripe', 'cs_test_wrong', 14900, 'usd') $$,
  null, null, 'a pack can not be granted to another org''s app');

-- ───────────── Free audits ─────────────
-- 15
select isnt(server.gated_queue_scan('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'c1000000-0000-0000-0000-000000000003', '[{"step":"rules","label":"Rules"}]'::jsonb), null,
  'free plan: the first audit starts');
update public.scans set status = 'succeeded', finished_at = now() where app_id = 'a0000000-0000-0000-0000-000000000003';
-- 16
select throws_ok($$ select server.gated_queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000003',
  '[{"step":"rules","label":"Rules"}]'::jsonb) $$, 'SWB02', null, 'free plan: 1 audit per 7 days');
-- 17 a failed audit gives the free audit back
update public.scans set status = 'failed' where app_id = 'a0000000-0000-0000-0000-000000000003';
select isnt(server.gated_queue_scan('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'c1000000-0000-0000-0000-000000000003', '[{"step":"rules","label":"Rules"}]'::jsonb), null,
  'failed audits do not use up the free audit');
update public.scans set status = 'succeeded', finished_at = now()
  where app_id = 'a0000000-0000-0000-0000-000000000003' and status = 'queued';
-- 18
select throws_ok($$ select server.gated_queue_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000003',
  '[{"step":"rules","label":"Rules"}]'::jsonb, 'full', 'push') $$, 'SWB01', null,
  'push audits need Guardian');

-- ───────────── Guardian ─────────────
-- 19..21
select is(server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'stripe', 'sub_1', 'active', now() + interval '1 month', false, now() - interval '1 minute'), 'created',
  'a new subscription creates Guardian');
select is((select plan from public.orgs where id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'guardian',
  'orgs.plan shows the best plan');
select isnt(server.gated_queue_scan('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'c1000000-0000-0000-0000-000000000003', '[{"step":"rules","label":"Rules"}]'::jsonb, 'full', 'push'), null,
  'Guardian: push audits start, the free limit is gone');

-- 22 an OLDER event that arrives late changes nothing
select is(server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'stripe', 'sub_1', 'past_due', now(), false, now() - interval '1 hour'), 'stale',
  'out-of-order events are ignored');
-- 23..24 past_due keeps access (Stripe is retrying the card)
select is(server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'stripe', 'sub_1', 'past_due', now() + interval '1 month', false, now()), 'updated',
  'a newer event updates the status');
select is(private.app_paid_plan('a0000000-0000-0000-0000-000000000003'), 'guardian',
  'past_due keeps Guardian while the card is retried');

-- 25 a second live subscription for the same app is refused
select throws_ok($$ select server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000003', 'stripe', 'sub_2', 'active', now() + interval '1 month', false, now()) $$,
  'SWB03', null, 'one live Guardian per app');

-- 26..27 canceled is final
select is(server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'stripe', 'sub_1', 'canceled', now(), false, now() + interval '1 second'), 'updated',
  'cancel ends Guardian');
select is(server.sync_guardian('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003',
  'stripe', 'sub_1', 'active', now() + interval '1 month', false, now() + interval '2 seconds'), 'ignored',
  'a canceled subscription never comes back to life');

-- 28 refund takes the Fix Pack back
select ok(server.revoke_entitlement('aaaaaaaa-0000-0000-0000-000000000001', 'stripe', 'cs_test_pack1', 'refund'),
  'a refund revokes the pack');
-- 29
select is((select plan from public.orgs where id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'free',
  'no live plans left: org is free again');

-- 30 time ends a Fix Pack; the sweeper writes it down
select server.grant_fix_pack('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  'stripe', 'cs_test_old', 14900, 'usd');
update public.entitlements set ends_at = now() - interval '1 minute' where source_ref = 'cs_test_old';
create temp table t30 as select private.app_paid_plan('a0000000-0000-0000-0000-000000000001') as plan_now,
  server.expire_entitlements() as expired_count;
select is(array[(select plan_now from t30), (select expired_count::text from t30),
                (select status from public.entitlements where source_ref = 'cs_test_old')],
  array['free', '1', 'expired'], 'an old pack gives no access and the sweeper marks it expired');

-- ───────────── Expert ─────────────
insert into public.expert_requests (id, org_id, app_id, message, created_by) values
  ('e0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'Please move our auth to Supabase SSR', '11111111-1111-1111-1111-111111111111');
-- 31
select is(server.mark_expert_paid('aaaaaaaa-0000-0000-0000-000000000001',
  'e0000000-0000-0000-0000-000000000001', 'cs_test_exp', 49900), 'not_open', 'no payment before a quote');
select server.quote_expert('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 49900,
  '2 days: SSR auth + tests');
-- 32
select throws_ok($$ select server.mark_expert_paid('aaaaaaaa-0000-0000-0000-000000000001',
  'e0000000-0000-0000-0000-000000000001', 'cs_test_exp', 100) $$, 'SWB04', null, 'the amount must match the quote');
-- 33
select is(array[server.mark_expert_paid('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001',
                 'cs_test_exp', 49900),
                server.mark_expert_paid('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001',
                 'cs_test_exp', 49900)],
  array['paid', 'already_paid'], 'paying is recorded once');

-- 34 a second, different payment for the same quote is not swallowed
select is(server.mark_expert_paid('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001',
  'cs_test_exp_again', 49900), 'paid_twice', 'a second payment is reported');

-- ───────────── No delete while paid ─────────────
select server.grant_fix_pack('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  'stripe', 'cs_test_live_pack', 14900, 'usd');
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- 35 what "Disconnect GitHub" does: one refusal removes nothing
select throws_ok($$ delete from public.apps where org_id = 'aaaaaaaa-0000-0000-0000-000000000001' $$, 'SWB05', null,
  'an owner can not delete apps while one has a paid plan');
reset role;
-- 36
select is((select count(*)::int from public.apps where org_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 2,
  'no app was deleted');
-- 37 the whole workspace can still be removed
savepoint whole_org;
select lives_ok($$ delete from public.orgs where id = 'aaaaaaaa-0000-0000-0000-000000000001' $$,
  'deleting the workspace is not blocked');
rollback to savepoint whole_org;

-- ───────────── Disputes: a Fix Pack is paused, then settled ─────────────
-- the pack 'cs_test_live_pack' (app 1) is running
create temp table d as select 'aaaaaaaa-0000-0000-0000-000000000001'::uuid as org, 'cs_test_live_pack'::text as ref;
create function pg_temp.dispute(p_state text) returns text language sql as
  $$ select server.set_dispute_state(org, 'stripe', ref, p_state) from d $$;
select is(pg_temp.dispute('open'), 'disputed', 'a new dispute pauses the pack');
select is(private.app_paid_plan('a0000000-0000-0000-0000-000000000001'), 'free', 'a disputed pack unlocks nothing');
select is(public.app_billing('a0000000-0000-0000-0000-000000000001') ->> 'fixPackDisputed', 'true', 'the page can say it is paused');
select is(pg_temp.dispute('open'), 'unchanged', 'the same dispute twice');
select throws_ok($$ delete from public.apps where id = 'a0000000-0000-0000-0000-000000000001' $$, 'SWB05', null,
  'an app with a disputed, still running pack is not deleted');
select is(pg_temp.dispute('won'), 'restored', 'won: the pack is back');
select is(private.app_paid_plan('a0000000-0000-0000-0000-000000000001'), 'fix_pack', 'and unlocks again');
select is(pg_temp.dispute('won'), 'unchanged', 'won twice');
select pg_temp.dispute('open');
update public.entitlements set ends_at = now() - interval '1 minute' where source_ref = 'cs_test_live_pack';
select is(pg_temp.dispute('won'), 'expired', 'won after the 30 days: back, but over');
select is(pg_temp.dispute('lost'), 'refunded', 'lost: the money is gone');
select is(pg_temp.dispute('open'), 'unchanged', 'a late "created" never pauses a refunded pack');
select is(pg_temp.dispute('won'), 'unchanged', 'refunded never comes back');
select is((select status from public.entitlements where source_ref = 'cs_test_live_pack'), 'refunded', 'still refunded');
select is(server.set_dispute_state('aaaaaaaa-0000-0000-0000-000000000001', 'stripe', 'pi_unknown', 'open'), 'missing',
  'a dispute before the pack is recorded');
select is(server.set_dispute_state('bbbbbbbb-0000-0000-0000-000000000002', 'stripe', 'cs_test_live_pack', 'open'), 'missing',
  'another org can not touch it');

-- ───────────── The browser ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
-- 53 a member reads the plan, and asks an expert, but cannot set a price
select is(public.app_billing('a0000000-0000-0000-0000-000000000003') ->> 'plan', 'free',
  'a member reads the app plan');
-- 54
select throws_ok($$ insert into public.expert_requests (org_id, app_id, message, quote_cents)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
          'Fix it all for 1 dollar please', 100) $$, '42501', null,
  'the browser can not write a quote');
-- 55
select lives_ok($$ insert into public.expert_requests (org_id, app_id, message)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
          'Can you help with our Stripe webhook?') $$, 'a member can still ask an expert');
-- 56
select throws_ok($$ insert into public.entitlements (org_id, app_id, kind, source_ref)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 'guardian', 'free_lunch') $$,
  '42501', null, 'the browser can not give itself a plan');
-- 57
select throws_ok($$ select count(*) from public.billing_events $$, '42501', null,
  'the browser can not read the webhook inbox');

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 58
select is(public.app_billing('a0000000-0000-0000-0000-000000000003'), null, 'another org gets null');

reset role;
set local role anon;
-- 59
select throws_ok($$ select public.app_billing('a0000000-0000-0000-0000-000000000003') $$, '42501', null,
  'anon can not call app_billing');
reset role;
select * from finish();
rollback;
