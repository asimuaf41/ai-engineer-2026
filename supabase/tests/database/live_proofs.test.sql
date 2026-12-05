-- supabase/tests/database/live_proofs.test.sql
-- v2 (4 Dec 2026): + allowlist cases, project change, inconclusive vs proven, dismiss.
-- Proves: a secret key can never be saved as the "public key", only the server can mark a
-- site verified (and changing the URL removes it), live proof moves a finding to 'proven'
-- and back, the founder's "dismiss" always wins, proof is small, members can read proof of
-- their own org only, and nobody but the server writes proof.
begin;
select plan(26);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');

insert into public.apps (id, org_id, name, repo_full_name, default_branch, production_url) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main', 'https://crm.acme.test'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main', null);

insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, summary, file_path, line,
  fingerprint, status, detector, confidence, fix_hint) values
  ('f0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'rls.disabled', 'rls', 'critical', 'Anyone can read profiles', 'Summary.', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:profiles', 'open', 'rule', 'high', 'Enable RLS.'),
  ('f0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'auth.route_unprotected', 'security', 'high', 'Anyone can delete notes', 'Summary.', 'src/app/api/notes/route.ts', 4,
   'auth.route_unprotected:src/app/api/notes/route.ts:DELETE', 'dismissed', 'agent', 'medium', 'Check the user.'),
  ('f0000000-0000-0000-0000-000000000003', 'bbbbbbbb-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002',
   'rls.disabled', 'rls', 'critical', 'Anyone can read orders', 'Summary.', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:orders', 'open', 'rule', 'high', 'Enable RLS.');

-- 1
select ok(private.jwt_key_role('eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig') = 'service_role'
          and private.jwt_key_role('sb_publishable_abc') is null,
  'jwt_key_role reads the role inside a legacy JWT key, null for other keys');

-- ───────────── Ana (Acme owner) edits her app from the browser ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- 2
select throws_ok($$update public.apps set supabase_publishable_key = 'sb_secret_0123456789abcdefghij'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null,
  'a sb_secret_ key cannot be saved as the public key');
-- 3
select throws_ok($$update public.apps set supabase_publishable_key =
  'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null,
  'a legacy service_role JWT cannot be saved as the public key');
-- 3b
select throws_ok($$update public.apps set supabase_publishable_key = ' sb_secret_0123456789abcdefghij'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null,
  'a secret key with a leading space is refused (allowlist, not blocklist)');
-- 3c
select throws_ok($$update public.apps set supabase_publishable_key = '"sb_secret_0123456789abcdefghij"'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null,
  'a secret key in quotes is refused');
-- 3d
select throws_ok($$update public.apps set supabase_publishable_key = 'sbp_' || '0123456789abcdef0123456789abcdef01234567'
  where id = 'a0000000-0000-0000-0000-000000000001'$$, '23514', null,
  'a Supabase access token (sbp_) is refused');
-- 3e
select lives_ok($$update public.apps set supabase_publishable_key =
  'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.c2lnbmF0dXJlLXNpZ25hdHVyZQ'
  where id = 'a0000000-0000-0000-0000-000000000001'$$,
  'a legacy anon JWT is accepted');
-- 4
select lives_ok($$update public.apps set supabase_publishable_key = 'sb_publishable_0123456789abcdefghij',
  live_checks_enabled = true where id = 'a0000000-0000-0000-0000-000000000001'$$,
  'a publishable key and the live checks switch can be saved by an admin');
-- 5
update public.apps set site_verified_at = now(), site_verify_token = 'mine'
where id = 'a0000000-0000-0000-0000-000000000001';
select ok((select site_verified_at is null and site_verify_token <> 'mine' from public.apps
           where id = 'a0000000-0000-0000-0000-000000000001'),
  'a founder cannot mark their own site as verified or choose the token');
-- 5b
update public.apps set supabase_project_ref = 'newprojectrefabcdefg' where id = 'a0000000-0000-0000-0000-000000000001';
select ok((select supabase_publishable_key is null and not live_checks_enabled from public.apps
           where id = 'a0000000-0000-0000-0000-000000000001'),
  'changing the Supabase project clears the key and switches live checks off');
update public.apps set supabase_publishable_key = 'sb_publishable_0123456789abcdefghij', live_checks_enabled = true
where id = 'a0000000-0000-0000-0000-000000000001';
-- 6
select throws_ok($$select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'anon_read', 'http_probe', 'proven', 'x')$$, '42501', null,
  'a signed-in user cannot call server.save_proof');
-- 7
select throws_ok($$insert into public.evidence (org_id, finding_id, kind, check_id, result, summary)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
          'http_probe', 'anon_read', 'proven', 'fake proof')$$, '42501', null,
  'members cannot write evidence directly');

-- ───────────── The server verifies the site, then proves findings ─────────────
reset role;
set local role service_role;

update public.apps set site_verified_at = now() where id = 'a0000000-0000-0000-0000-000000000001';
-- 8
select isnt((select site_verified_at from public.apps where id = 'a0000000-0000-0000-0000-000000000001'), null,
  'the server can mark a site verified');
-- 9
update public.apps set production_url = 'https://someone-else.test' where id = 'a0000000-0000-0000-0000-000000000001';
select is((select site_verified_at from public.apps where id = 'a0000000-0000-0000-0000-000000000001'), null,
  'changing the URL removes the verification');

-- 10
select is(server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'anon_read', 'http_probe', 'proven', 'The public key can read 3 rows of profiles.',
  '{"table":"profiles","rowsReadable":3,"columns":["id","full_name","plan","role"]}'), 'proven',
  'a proven live check moves the finding from open to proven');
-- 11
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'anon_read', 'http_probe', 'proven', 'The public key can read 3 rows of profiles (again).', '{}');
select is((select count(*)::int from public.evidence
           where finding_id = 'f0000000-0000-0000-0000-000000000001' and check_id = 'anon_read'), 1,
  'running the same check again replaces its row (one row per check)');
-- 11b
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'anon_read', 'http_probe', 'inconclusive', 'Timeout.', '{}');
select is((select result from public.evidence
           where finding_id = 'f0000000-0000-0000-0000-000000000001' and check_id = 'anon_read'), 'proven',
  'an inconclusive re-run does not overwrite an earlier proven result');
-- 12
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'rls_catalog', 'sql_probe', 'proven', 'RLS is off on public.profiles in the live database.', '{}');
select is(server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'anon_read', 'http_probe', 'not_reproduced', 'The public key read 0 rows.', '{}'), 'proven',
  'not reproduced by one check, still proven by another: stays proven');
-- 13
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'rls_catalog', 'sql_probe', 'not_reproduced', 'RLS is on now.', '{}');
select is((select status || ':' || (proven_at is null)::text from public.findings
           where id = 'f0000000-0000-0000-0000-000000000001'), 'open:true',
  'no check proves it any more: back to open, proven_at cleared');
-- 14
select is(server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000002',
  'route_probe', 'http_probe', 'proven', 'x', '{}'), 'dismissed',
  'the founder''s dismiss wins: proof does not reopen a dismissed finding');
-- 15
select throws_ok($$select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000003', 'anon_read', 'http_probe', 'proven', 'x', '{}')$$, 'P0001', null,
  'proof cannot be saved on another org''s finding');
-- 15b
select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001', 'f0000000-0000-0000-0000-000000000001',
  'rls_catalog', 'sql_probe', 'proven', 'RLS is off again.', '{}');
update public.findings set status = 'dismissed' where id = 'f0000000-0000-0000-0000-000000000001';
select is((select proven_at from public.findings where id = 'f0000000-0000-0000-0000-000000000001'), null,
  'dismissing a proven finding clears proven_at');
-- 15c
update public.findings set status = 'open' where id = 'f0000000-0000-0000-0000-000000000001';
select is((select status || ':' || (proven_at is null)::text from public.findings
           where id = 'f0000000-0000-0000-0000-000000000001'), 'open:true',
  'reopening starts fresh: open, no proven_at, until a check proves it again');
-- 16
select throws_ok($$select server.save_proof('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'anon_read', 'http_probe', 'proven', 'x',
  jsonb_build_object('rows', (select jsonb_agg(md5(g::text)) from generate_series(1, 400) g)))$$,
  '23514', null, 'proof data over 8 KB is refused (summaries, not data dumps)');

-- ───────────── Members read proof of their own org only ─────────────
reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
-- 17
select is((select count(*)::int from public.evidence where check_id is not null), 3,
  'Ana reads the live proof of her findings');

set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 18
select is_empty('select 1 from public.evidence', 'Bo cannot read Acme proof');

select * from finish();
rollback;
