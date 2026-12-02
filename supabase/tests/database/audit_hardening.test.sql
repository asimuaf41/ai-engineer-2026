-- supabase/tests/database/audit_hardening.test.sql
-- Proves the Day 16 review fixes and the 5th agent: a member can dismiss and reopen but never touch a "fixed" finding or set one
-- to "fixed"; browsers can't call the server functions; the server refuses another org's scan; the supabase_config agent can run
-- and save findings; "Ask an expert" requests are per org and per person.
begin;
select plan(13);

-- ───────────── Arrange (as postgres) ─────────────
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'ana@acme.test'),
  ('22222222-2222-2222-2222-222222222222', 'bo@globex.test');

insert into public.orgs (id, name, slug, plan, created_by) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Acme', 'acme', 'free', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Globex', 'globex', 'free', '22222222-2222-2222-2222-222222222222');

insert into public.apps (id, org_id, name, repo_full_name, default_branch) values
  ('a0000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Acme CRM', 'acme/crm', 'main'),
  ('b0000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Globex Shop', 'globex/shop', 'main');

insert into public.code_indexes (id, org_id, app_id, commit_sha, status, embedding_model, dims,
  files_count, chunks_count, reused_chunks, embed_tokens, cost_usd, skipped, stack, finished_at) values
  ('c1000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
   repeat('a', 40), 'ready', 'voyage-code-4', 1024, 0, 0, 0, 0, 0, '{}', '{}', now()),
  ('c1000000-0000-0000-0000-000000000009', 'bbbbbbbb-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002',
   repeat('c', 40), 'ready', 'voyage-code-4', 1024, 0, 0, 0, 0, 0, '{}', '{}', now());

create function pg_temp.finding(p_rule text, p_area text, p_sev text, p_path text, p_detector text)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'rule_id', p_rule, 'area', p_area, 'severity', p_sev,
    'title', 'Test finding ' || p_rule, 'summary', 'A plain-English summary for the founder.',
    'file_path', p_path, 'line', 3, 'end_line', 3, 'symbol', null,
    'fingerprint', p_rule || ':' || p_path,
    'detector', p_detector, 'confidence', 'high', 'fix_hint', 'Do the safe thing.',
    'evidence', jsonb_build_object('summary', 'Code quote', 'data', jsonb_build_object('path', p_path, 'quote', 'x')))
$$;
grant execute on function pg_temp.finding(text, text, text, text, text) to public;

-- ───────────── The server runs an audit with FIVE agents ─────────────
set local role service_role;

create temp table t_ids (name text primary key, id uuid) on commit drop;
grant all on t_ids to public;

insert into t_ids values ('acme', server.start_scan('aaaaaaaa-0000-0000-0000-000000000001',
  'a0000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'full', 'manual',
  array['security', 'rls', 'performance', 'ai_cost', 'supabase_config']));
insert into t_ids values ('globex', server.start_scan('bbbbbbbb-0000-0000-0000-000000000002',
  'b0000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000009', 'full', 'manual',
  array['security']));

-- 1
select is((select count(*)::int from public.agent_runs where scan_id = (select id from t_ids where name = 'acme')), 5,
  'start_scan creates a run for the 5th agent (supabase_config) too');

select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'acme'), jsonb_build_array(
    pg_temp.finding('supabase.email_confirmation_off', 'supabase_config', 'high', 'supabase/config.toml', 'agent'),
    pg_temp.finding('rls.disabled', 'rls', 'critical', 'supabase/migrations/0001_init.sql', 'rule'),
    pg_temp.finding('perf.missing_fk_index', 'performance', 'medium', 'supabase/migrations/0001_init.sql', 'rule')));

-- 2
select is((select count(*)::int from public.findings where area = 'supabase_config'), 1,
  'a supabase_config finding can be saved');

-- 3: only the server writes audits, and only for the right org
select throws_ok($$select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'globex'), '[]'::jsonb)$$, 'P0001', null,
  'the server refuses to save into ANOTHER org''s scan');

-- The server marks one finding fixed (as a re-scan would)
reset role;
update public.findings set status = 'fixed' where rule_id = 'rls.disabled';

-- ───────────── Ana (Acme member) ─────────────
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';

-- 4
select lives_ok($$update public.findings set status = 'dismissed' where rule_id = 'perf.missing_fk_index'$$,
  'Ana can dismiss an open finding');
-- 5
select is((select status from public.findings where rule_id = 'perf.missing_fk_index'), 'dismissed', 'it is dismissed');

update public.findings set status = 'open' where rule_id = 'perf.missing_fk_index';
-- 6
select is((select status from public.findings where rule_id = 'perf.missing_fk_index'), 'open', 'Ana can reopen a dismissed finding');

update public.findings set status = 'open' where rule_id = 'rls.disabled';
-- 7
select is((select status from public.findings where rule_id = 'rls.disabled'), 'fixed',
  'Ana cannot change a finding the server marked fixed (the policy hides it from her UPDATE)');

-- 8
select throws_ok($$update public.findings set status = 'fixed' where rule_id = 'perf.missing_fk_index'$$, '42501', null,
  'Ana cannot mark a finding fixed by herself');

-- 9
select throws_ok($$select server.save_findings('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'acme'), '[]'::jsonb)$$, '42501', null, 'a signed-in user cannot call server.save_findings');
-- 10
select throws_ok($$select server.finish_scan('aaaaaaaa-0000-0000-0000-000000000001',
  (select id from t_ids where name = 'acme'), 'succeeded', null)$$, '42501', null, 'a signed-in user cannot call server.finish_scan');

-- ───────────── "Ask an expert" ─────────────
-- 11
select lives_ok($$insert into public.expert_requests (org_id, app_id, finding_id, message)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001',
          (select id from public.findings where rule_id = 'rls.disabled'), 'Can you help me fix this one please?')$$,
  'Ana can ask an expert about a finding of her org');

-- 12
select throws_ok($$insert into public.expert_requests (org_id, message)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'too short')$$, '23514', null,
  'a message shorter than 10 characters is refused');

-- ───────────── Bo (Globex) ─────────────
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
-- 13
select throws_ok($$insert into public.expert_requests (org_id, message)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'Pretending to be from Acme here')$$, '42501', null,
  'Bo cannot ask an expert on behalf of Acme');

select * from finish();
rollback;
