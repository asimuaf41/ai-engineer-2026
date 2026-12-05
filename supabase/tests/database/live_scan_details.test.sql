-- supabase/tests/database/live_scan_details.test.sql
-- The reason and the duration of the live step: only the backend writes them, only for a scan of the given workspace, members can read them.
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

insert into public.scans (id, org_id, app_id, status) values
  ('5ca00000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'running');

-- 1: another workspace's id changes nothing
select server.set_live_details('bbbbbbbb-0000-0000-0000-000000000002', '5ca00000-0000-0000-0000-000000000001', 'failed', 'not yours', 5);
select is((select live_status || '/' || coalesce(live_message, '-') || '/' || coalesce(live_ms::text, '-') from public.scans where id = '5ca00000-0000-0000-0000-000000000001'),
  'skipped/-/-', 'another workspace cannot write the details');

-- 2: the right workspace
select server.set_live_details('aaaaaaaa-0000-0000-0000-000000000001', '5ca00000-0000-0000-0000-000000000001', 'failed', 'Reconnect Supabase to run live checks', 1234);
select is((select live_status || '/' || live_message || '/' || live_ms from public.scans where id = '5ca00000-0000-0000-0000-000000000001'),
  'failed/Reconnect Supabase to run live checks/1234', 'status, reason and time are saved together');

-- 3: an empty reason is stored as nothing, a long one is cut, a negative time becomes 0
select server.set_live_details('aaaaaaaa-0000-0000-0000-000000000001', '5ca00000-0000-0000-0000-000000000001', 'ran', '', -1);
select is((select live_status || '/' || coalesce(live_message, '-') || '/' || live_ms from public.scans where id = '5ca00000-0000-0000-0000-000000000001'),
  'ran/-/0', 'empty reason and negative time are tidied');

-- 4
select server.set_live_details('aaaaaaaa-0000-0000-0000-000000000001', '5ca00000-0000-0000-0000-000000000001', 'ran', repeat('x', 900), 1);
select is((select char_length(live_message) from public.scans where id = '5ca00000-0000-0000-0000-000000000001'), 500, 'a long reason is cut to 500 characters');

-- 5: a made-up status is refused by the column's check
select throws_ok($$select server.set_live_details('aaaaaaaa-0000-0000-0000-000000000001', '5ca00000-0000-0000-0000-000000000001', 'done', null, 1)$$,
  '23514', null, 'only skipped, ran or failed');

-- ───────────── as a signed-in member ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- 6
select is((select live_ms from public.scans where id = '5ca00000-0000-0000-0000-000000000001'), 1, 'a member can read the time');
-- 7
select throws_ok($$select server.set_live_details('aaaaaaaa-0000-0000-0000-000000000001', '5ca00000-0000-0000-0000-000000000001', 'ran', 'mine', 1)$$,
  '42501', null, 'a member cannot call the function');
-- 8
select throws_ok($$update public.scans set live_message = 'mine' where id = '5ca00000-0000-0000-0000-000000000001'$$,
  '42501', null, 'a member cannot write the column');

-- ───────────── as a stranger from another workspace ─────────────
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 9
select is_empty($$select live_message from public.scans where id = '5ca00000-0000-0000-0000-000000000001'$$, 'another workspace cannot read it');

select * from finish();
rollback;
