-- supabase/tests/database/fix_prs.test.sql
-- Proves: only admins start, approve and discard fixes (checked inside the database), one active
-- fix per finding, the patch is frozen once a human sees it, approval is for the exact diff
-- (hash), nothing reaches GitHub without approval, Shipwright only uses its own branches, the
-- finding moves open -> fixing -> back or fixed (only by a re-scan), members read fixes of
-- their own org but never the cost, and only the server writes fixes.
begin;
select plan(30);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),     -- Acme owner
  ('33333333-3333-3333-3333-333333333333', 'cy@acme.test'),      -- Acme member (not admin)
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');    -- Globex owner

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', '33333333-3333-3333-3333-333333333333', 'member');

insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main');

insert into public.findings (id, org_id, app_id, rule_id, area, severity, title, file_path, line,
  fingerprint, status, detector, proven_at) values
  ('f0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'rls.disabled', 'rls', 'critical', 'Anyone can read profiles', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:profiles', 'proven', 'rule', now()),
  ('f0000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'webhook.no_signature', 'security', 'critical', 'Fake payments accepted', 'src/app/api/stripe/webhook/route.ts', 5,
   'webhook.no_signature:src/app/api/stripe/webhook/route.ts:POST', 'open', 'agent', null),
  ('f0000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   'perf.missing_fk_index', 'performance', 'medium', 'Slow lookups on notes', 'supabase/migrations/0001_init.sql', 9,
   'perf.missing_fk_index:supabase/migrations/0001_init.sql:notes.author_id', 'dismissed', 'rule', null),
  ('f0000000-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002',
   'rls.disabled', 'rls', 'critical', 'Anyone can read orders', 'supabase/migrations/0001_init.sql', 1,
   'rls.disabled:supabase/migrations/0001_init.sql:orders', 'open', 'rule', null);

create temporary table ids (k text primary key, v text);
grant all on ids to authenticated;    -- so the tests can still read ids after "set role"

create function pg_temp.draft(p_diff text) returns jsonb language sql as $$
  select jsonb_build_object(
    'base_sha', repeat('a', 40),
    'edits', jsonb_build_array(jsonb_build_object('path', 'supabase/migrations/20261205000000_shipwright_fix.sql',
                                                  'kind', 'create', 'replace', 'alter table ...;')),
    'diff', p_diff, 'files_changed', 1, 'lines_added', 2, 'lines_removed', 0,
    'note', jsonb_build_object('whatWasWrong', 'Anyone could read profiles.'),
    'risk', 'medium', 'checks', jsonb_build_object('applies', true),
    'model', null, 'prompt_version', null, 'cost_usd', 0) $$;

-- ───────────── start_fix ─────────────
-- 1
select throws_ok($$ select server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '33333333-3333-3333-3333-333333333333') $$,
  '42501', null, 'a member (not admin) cannot start a fix');
-- 2
select throws_ok($$ select server.start_fix('bbbbbbbb-0000-0000-0000-000000000002',
  'f0000000-0000-0000-0000-000000000001', 'template', '22222222-2222-2222-2222-222222222222') $$,
  null, null, 'an admin of another org cannot fix Acme''s finding');
-- 3
select throws_ok($$ select server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000003', 'template', '11111111-1111-1111-1111-111111111111') $$,
  null, null, 'a dismissed finding cannot be fixed');

insert into ids values ('fix1', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111')::text);
-- 4
select is((select status || ':' || app_id::text from public.fix_prs where id = (select v from ids where k = 'fix1')::uuid),
  'generating:a0000000-0000-0000-0000-000000000001', 'an admin starts a fix: generating, app filled in');
-- 5
select throws_ok($$ select server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111') $$,
  'SWF01', null, 'a second active fix for the same finding is refused (SWF01)');

-- ───────────── save_fix_draft + the frozen patch ─────────────
insert into ids values ('hash1', server.save_fix_draft('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, pg_temp.draft('--- a\n+++ b\n+alter table public.profiles enable row level security;')));
-- 6
select is((select patch_sha256 from public.fix_prs where id = (select v from ids where k = 'fix1')::uuid),
  encode(sha256(convert_to('--- a\n+++ b\n+alter table public.profiles enable row level security;', 'utf8')), 'hex'),
  'the database computes the hash from the diff itself');
-- 7
select is((select status from public.fix_prs where id = (select v from ids where k = 'fix1')::uuid),
  'awaiting_approval', 'a saved draft waits for approval');
-- 8
select throws_ok($$ select server.save_fix_draft('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, pg_temp.draft('something else')) $$,
  null, null, 'a draft cannot be saved twice');
-- 9
select throws_ok($$ update public.fix_prs set diff = '+ evil', patch_sha256 = repeat('0', 64)
  where id = (select v from ids where k = 'fix1')::uuid $$,
  'SWF03', null, 'the patch is frozen after review starts, even for the server (SWF03)');
-- 10
select throws_ok($$ update public.fix_prs set edits = '{"path":"x"}'::jsonb
  where id = (select v from ids where k = 'fix1')::uuid $$,
  null, null, 'edits must be a list of 1-4 edits');

-- ───────────── approve_fix ─────────────
-- 11
select throws_ok($$ select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, 'shipwright/fix-profiles-1a2b', 7, 'https://github.com/acme/crm/pull/7') $$,
  null, null, 'no pull request before approval');
-- 12
select throws_ok($$ select server.approve_fix('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, '33333333-3333-3333-3333-333333333333',
  (select v from ids where k = 'hash1')) $$,
  '42501', null, 'a member cannot approve (role checked inside the database)');
-- 13
select throws_ok($$ select server.approve_fix('bbbbbbbb-0000-0000-0000-000000000002',
  (select v from ids where k = 'fix1')::uuid, '22222222-2222-2222-2222-222222222222',
  (select v from ids where k = 'hash1')) $$,
  null, null, 'another org''s admin cannot approve Acme''s fix');
-- 14
select throws_ok($$ select server.approve_fix('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, '11111111-1111-1111-1111-111111111111', repeat('0', 64)) $$,
  'SWF02', null, 'approving with a different hash is refused (SWF02): approve what you saw');

select server.approve_fix('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix1')::uuid,
  '11111111-1111-1111-1111-111111111111', (select v from ids where k = 'hash1'));
-- 15
select ok((select status = 'approved' and approved_by = '11111111-1111-1111-1111-111111111111' and approved_at is not null
           from public.fix_prs where id = (select v from ids where k = 'fix1')::uuid),
  'the owner approves with the right hash');
-- 16
select is((select meta ->> 'patch_sha256' from public.audit_log where action = 'fix_pr.approved'),
  (select v from ids where k = 'hash1'), 'the audit log records who approved which exact patch');

-- ───────────── mark_fix_opened ─────────────
-- 17
select throws_ok($$ select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, 'main', 7, 'https://github.com/acme/crm/pull/7') $$,
  '23514', null, 'Shipwright never records a PR from a branch that is not shipwright/fix-...');
-- 18
select throws_ok($$ select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, 'shipwright/fix-profiles-1a2b', 7, 'https://evil.test/pull/7') $$,
  '23514', null, 'the PR link must be a github.com link');

select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix1')::uuid,
  'shipwright/fix-profiles-1a2b', 7, 'https://github.com/acme/crm/pull/7');
-- retry with the same PR: no error, no second usage row
select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix1')::uuid,
  'shipwright/fix-profiles-1a2b', 7, 'https://github.com/acme/crm/pull/7');
-- 19
select is((select status from public.findings where id = 'f0000000-0000-0000-0000-000000000001'),
  'fixing', 'an opened PR moves the finding to fixing');
-- 20
select is((select count(*)::int from public.usage_events where kind = 'fix_pr'), 1,
  'one usage row per PR, even when the call is retried');

-- ───────────── PR closed / merged ─────────────
select server.set_fix_pr_state('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix1')::uuid, 'closed');
-- 21
select is((select status from public.findings where id = 'f0000000-0000-0000-0000-000000000001'),
  'proven', 'PR closed without merge: the finding goes back to proven (it had live proof)');
-- 22
select throws_ok($$ select server.set_fix_pr_state('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix1')::uuid, 'merged') $$,
  null, null, 'a closed PR cannot become merged');

-- a new fix for the same finding is allowed again, and this time it gets merged
insert into ids values ('fix2', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000001', 'template', '11111111-1111-1111-1111-111111111111')::text);
insert into ids values ('hash2', server.save_fix_draft('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix2')::uuid, pg_temp.draft('+alter table public.profiles enable row level security; -- v2')));
select server.approve_fix('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix2')::uuid,
  '11111111-1111-1111-1111-111111111111', (select v from ids where k = 'hash2'));
select server.mark_fix_opened('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix2')::uuid,
  'shipwright/fix-profiles-3c4d', 8, 'https://github.com/acme/crm/pull/8');
select server.set_fix_pr_state('aaaaaaaa-0000-0000-0000-000000000001', (select v from ids where k = 'fix2')::uuid, 'merged');
-- 23
select is((select status from public.findings where id = 'f0000000-0000-0000-0000-000000000001'),
  'fixing', 'merged is not fixed: the finding waits for the next audit');

-- the next audit no longer sees it -> fixed
insert into public.scans (id, org_id, app_id, status, started_at) values
  ('5c000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001',
   'a0000000-0000-0000-0000-000000000001', 'running', now());
select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001');
-- 24
select is((select status from public.findings where id = 'f0000000-0000-0000-0000-000000000001'),
  'fixed', 'a re-scan that no longer sees a fixing rule finding marks it fixed');

-- ───────────── stale + discard ─────────────
insert into ids values ('fix3', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000002', 'agent', '11111111-1111-1111-1111-111111111111')::text);
update public.fix_prs set created_at = now() - interval '11 minutes' where id = (select v from ids where k = 'fix3')::uuid;
insert into ids values ('fix4', server.start_fix('aaaaaaaa-0000-0000-0000-000000000001',
  'f0000000-0000-0000-0000-000000000002', 'agent', '11111111-1111-1111-1111-111111111111')::text);
-- 25
select is((select status from public.fix_prs where id = (select v from ids where k = 'fix3')::uuid),
  'failed', 'a fix stuck in generating for 10+ minutes is failed, and a new one can start');
-- 26
select throws_ok($$ select server.discard_fix('aaaaaaaa-0000-0000-0000-000000000001',
  (select v from ids where k = 'fix2')::uuid, '11111111-1111-1111-1111-111111111111') $$,
  null, null, 'a fix that is already on GitHub cannot be discarded');

-- ───────────── the browser ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}';
-- 27
select is((select count(*)::int from public.fix_prs where diff is not null), 2,
  'a member of Acme can read Acme''s fixes and their diffs');
-- 28
select throws_ok($$ select cost_usd from public.fix_prs $$, '42501', null,
  'members cannot read the AI cost of a fix (server-only column)');
-- 29
select throws_ok($$ update public.fix_prs set status = 'approved' $$, '42501', null,
  'nobody approves from the browser: no update grant on fix_prs');
-- 30
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is((select count(*)::int from public.fix_prs), 0, 'Globex sees none of Acme''s fixes');

select * from finish();
rollback;
