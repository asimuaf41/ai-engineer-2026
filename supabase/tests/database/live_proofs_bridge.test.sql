-- supabase/tests/database/live_proofs_bridge.test.sql
-- Proves what our bridge migration adds around the course's Day 17 SQL: secret-looking values with a space, quotes or an sbp_
-- prefix, and JWTs whose role cannot be read, are refused as the "public key"; disconnecting Supabase or reconnecting with another
-- account forgets the key and switches live checks off, for that workspace only; disconnecting GitHub does not; adding an app still works; deleting a workspace still works.
begin;
select plan(13);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');

-- 1: the new trigger on apps must not break adding an app without a site address
select lives_ok($$insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main')$$,
  'an app can still be added');

update public.apps set supabase_publishable_key = 'sb_publishable_0123456789abcdefghij', live_checks_enabled = true;

insert into public.connections (id, org_id, provider, external_id) values
  ('c0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'supabase_oauth', 'acme-sb'),
  ('c0000000-0000-0000-0000-00000000000b', 'aaaaaaaa-0000-0000-0000-000000000001', 'github_app', '123'),
  ('c0000000-0000-0000-0000-00000000000c', 'bbbbbbbb-0000-0000-0000-000000000002', 'supabase_oauth', 'globex-sb');

-- ───────────── Ana pastes things that are not a public key ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- 2
select throws_ok($$update public.apps set supabase_publishable_key = ' sb_secret_0123456789abcdefghij'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null, 'a secret key with a leading space is refused');
-- 3
select throws_ok($$update public.apps set supabase_publishable_key = '"sb_secret_0123456789abcdefghij"'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null, 'a secret key in quotes is refused');
-- 4
select throws_ok($$update public.apps set supabase_publishable_key = 'sbp_' || '0123456789abcdef0123456789abcdef01234567'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null, 'a Supabase access token (sbp_) is refused');

-- 4b: payload {"iss":"someone"}
select throws_ok($$update public.apps set supabase_publishable_key = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJzb21lb25lIn0.c2lnbmF0dXJl'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null, 'a JWT with no role is refused');
-- 4c: a service_role payload with its closing brace cut off
select throws_ok($$update public.apps set supabase_publishable_key = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIg.c2lnbmF0dXJl'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null, 'a damaged JWT is refused');

-- ───────────── The server saves, switches and disconnects connections ─────────────
reset role;
set local role service_role;

update public.connections set external_id = 'acme-sb', updated_at = now() where id = 'c0000000-0000-0000-0000-00000000000a';
-- 4d
select ok((select supabase_publishable_key is not null and live_checks_enabled from public.apps
           where id = 'a0000000-0000-0000-0000-000000000001'),
  're-saving the SAME Supabase account keeps the key');
update public.connections set external_id = 'acme-other-sb' where id = 'c0000000-0000-0000-0000-00000000000a';
-- 4e
select ok((select supabase_publishable_key is null and not live_checks_enabled from public.apps
           where id = 'a0000000-0000-0000-0000-000000000001'),
  'reconnecting with ANOTHER Supabase account forgets the key and switches live checks off');
update public.apps set supabase_publishable_key = 'sb_publishable_0123456789abcdefghij', live_checks_enabled = true
where id = 'a0000000-0000-0000-0000-000000000001';

select server.revoke_connection('aaaaaaaa-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-00000000000b');
-- 5
select ok((select supabase_publishable_key is not null and live_checks_enabled from public.apps
           where id = 'a0000000-0000-0000-0000-000000000001'),
  'disconnecting GitHub keeps the Supabase public key');

select server.revoke_connection('aaaaaaaa-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-00000000000a');
-- 6
select ok((select supabase_publishable_key is null from public.apps where id = 'a0000000-0000-0000-0000-000000000001'),
  'disconnecting Supabase forgets the public key');
-- 7
select ok((select not live_checks_enabled from public.apps where id = 'a0000000-0000-0000-0000-000000000001'),
  'disconnecting Supabase switches live checks off');
-- 8
select ok((select supabase_publishable_key is not null and live_checks_enabled from public.apps
           where id = 'b0000000-0000-0000-0000-000000000002'),
  'another workspace keeps its key');

reset role;
-- 9
select lives_ok($$delete from public.orgs where id = 'bbbbbbbb-0000-0000-0000-000000000002'$$,
  'a workspace with a Supabase connection can still be deleted');

select * from finish();
rollback;
