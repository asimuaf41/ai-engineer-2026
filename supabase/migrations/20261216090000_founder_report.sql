-- Shipwright Day 20: the founder report.
--
-- What this migration adds:
--   findings  + fixed_at, fixed_scan_id   (WHEN and BY WHICH AUDIT a problem was fixed)
--   evidence  + before_result, before_summary, before_data, before_at
--               (the FIRST live proof is kept forever, so "before / after" stays true
--                after a re-check overwrites the row)
--   scans     + summary jsonb             (a small snapshot when an audit succeeds:
--                open counts by severity and area, new, fixed. The score trend reads this)
--   public.app_report(app_id)             ONE read for the dashboard. Web and mobile both use
--                                         it through /api/v1. It is SECURITY INVOKER, so RLS
--                                         decides what the caller sees. Not a member = null.
--
-- Rules we keep from Days 13-19:
--   * org_id on every row, RLS on every table, search_path '' on every function
--   * "fixed" is set only by a re-scan (finish_scan), never by a click or a merge
--   * the browser can't write any of the new columns (no new grants for authenticated)
--   * score weights are the same everywhere: critical 25, high 12, medium 6, low 2

-- ───────────── findings: when was it fixed, by which audit? ─────────────

alter table public.findings
  add column fixed_at      timestamptz,
  add column fixed_scan_id uuid references public.scans (id) on delete set null;

create index findings_app_fixed_idx on public.findings (app_id, fixed_at desc) where status = 'fixed';

-- finish_scan moves findings to 'fixed' while its scan is still 'running' (one per app),
-- so the running scan IS the audit that fixed it. A regression (fixed -> open) clears both.
create function private.stamp_fixed()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'fixed' and old.status is distinct from 'fixed' then
    new.fixed_at := now();
    new.fixed_scan_id := (select s.id from public.scans s
                          where s.app_id = new.app_id and s.status = 'running'
                          order by s.started_at desc nulls last limit 1);
  elsif new.status <> 'fixed' and old.status = 'fixed' then
    new.fixed_at := null;
    new.fixed_scan_id := null;
  end if;
  return new;
end;
$$;

create trigger findings_stamp_fixed
  before update of status on public.findings
  for each row execute function private.stamp_fixed();

-- Old fixed findings: we know roughly when, not which audit.
update public.findings set fixed_at = updated_at where status = 'fixed' and fixed_at is null;

-- ───────────── evidence: keep the first proof ─────────────

alter table public.evidence
  add column before_result  text check (before_result in ('proven')),
  add column before_summary text check (char_length(before_summary) <= 500),
  add column before_data    jsonb check (pg_column_size(before_data) <= 8192),
  add column before_at      timestamptz;

-- The first time a check PROVES a problem, copy it into before_*. After that, before_* never
-- changes, whatever the row says later (not_reproduced after a fix = the "after").
create function private.keep_first_proof()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.before_result is not null then
    new.before_result  := old.before_result;
    new.before_summary := old.before_summary;
    new.before_data    := old.before_data;
    new.before_at      := old.before_at;
  elsif new.check_id is not null and new.result = 'proven' then
    new.before_result  := 'proven';
    new.before_summary := new.summary;
    new.before_data    := new.data;
    new.before_at      := new.captured_at;
  else
    new.before_result  := null;
    new.before_summary := null;
    new.before_data    := null;
    new.before_at      := null;
  end if;
  return new;
end;
$$;

create trigger evidence_keep_first_proof
  before insert or update on public.evidence
  for each row execute function private.keep_first_proof();

update public.evidence
set before_result = 'proven', before_summary = summary, before_data = data, before_at = captured_at
where check_id is not null and result = 'proven' and before_result is null;

-- ───────────── scans: a summary when an audit succeeds ─────────────

alter table public.scans
  add column summary jsonb check (summary is null or pg_column_size(summary) <= 2048);

create function private.snapshot_scan_summary()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'succeeded' and old.status is distinct from 'succeeded' then
    select jsonb_build_object(
      'v', 1,
      'open', jsonb_build_object(
        'critical', count(*) filter (where f.severity = 'critical' and f.status in ('open', 'proven', 'fixing')),
        'high',     count(*) filter (where f.severity = 'high'     and f.status in ('open', 'proven', 'fixing')),
        'medium',   count(*) filter (where f.severity = 'medium'   and f.status in ('open', 'proven', 'fixing')),
        'low',      count(*) filter (where f.severity = 'low'      and f.status in ('open', 'proven', 'fixing'))),
      'areas', jsonb_build_object(
        'security',    count(*) filter (where f.area = 'security'    and f.status in ('open', 'proven', 'fixing')),
        'rls',         count(*) filter (where f.area = 'rls'         and f.status in ('open', 'proven', 'fixing')),
        'performance', count(*) filter (where f.area = 'performance' and f.status in ('open', 'proven', 'fixing')),
        'ai_cost',     count(*) filter (where f.area = 'ai_cost'     and f.status in ('open', 'proven', 'fixing'))),
      'proven', count(*) filter (where f.status = 'proven'),
      'new',    count(*) filter (where f.first_seen_scan_id = new.id),
      'fixed',  count(*) filter (where f.fixed_scan_id = new.id))
    into new.summary
    from public.findings f
    where f.app_id = new.app_id;
  end if;
  return new;
end;
$$;

create trigger scans_snapshot_summary
  before update of status on public.scans
  for each row execute function private.snapshot_scan_summary();

-- ───────────── public.app_report: one read for web and mobile ─────────────
-- SECURITY INVOKER: it runs as the caller, so the RLS policies from Day 13 decide which rows
-- it can see. Not a member of the app's org -> the app row is invisible -> returns null.
-- Shapes are small on purpose: the latest 12 audits, the top 50 open problems, the last 20 fixes.
create function public.app_report(p_app_id uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with app as (
    select a.id, a.org_id, a.name, a.repo_full_name, a.production_url
    from public.apps a where a.id = p_app_id
  ),
  done as (
    select s.id, s.score, s.summary, s.trigger, s.commit_sha, s.finished_at
    from public.scans s, app
    where s.app_id = app.id and s.status = 'succeeded' and s.score is not null
    order by s.finished_at desc
    limit 12
  ),
  active as (
    select s.id, s.status, s.progress, s.started_at, s.created_at
    from public.scans s, app
    where s.app_id = app.id and s.status in ('queued', 'running')
    limit 1
  ),
  open_f as (
    select f.*,
      case f.severity when 'critical' then 25 when 'high' then 12 when 'medium' then 6 else 2 end as points,
      case f.severity when 'critical' then 1 when 'high' then 2 when 'medium' then 3 else 4 end as rank
    from public.findings f, app
    where f.app_id = app.id and f.status in ('open', 'proven', 'fixing')
  ),
  fixed_f as (
    select f.*
    from public.findings f, app
    where f.app_id = app.id and f.status = 'fixed'
    order by f.fixed_at desc nulls last
    limit 20
  )
  select case when not exists (select 1 from app) then null else jsonb_build_object(
    'v', 1,
    'app', (select jsonb_build_object('id', id, 'name', name, 'repo', repo_full_name,
                                      'site', production_url) from app),
    'score', (select jsonb_build_object(
        'now',      (select d.score from done d order by d.finished_at desc limit 1),
        'previous', (select d.score from done d order by d.finished_at desc offset 1 limit 1),
        'first',    (select s.score from public.scans s, app
                     where s.app_id = app.id and s.status = 'succeeded' and s.score is not null
                     order by s.finished_at asc limit 1))),
    'last_audit', (select jsonb_build_object('id', d.id, 'finished_at', d.finished_at,
                                            'trigger', d.trigger, 'commit_sha', d.commit_sha,
                                            'summary', d.summary)
                   from done d order by d.finished_at desc limit 1),
    'active_audit', (select jsonb_build_object('id', id, 'status', status, 'progress', progress,
                                              'started_at', coalesce(started_at, created_at))
                     from active),
    'trend', coalesce((select jsonb_agg(jsonb_build_object('scan_id', d.id, 'score', d.score,
                                                           'at', d.finished_at)
                                        order by d.finished_at asc) from done d), '[]'::jsonb),
    'open_total', (select count(*) from open_f),
    'open', coalesce((select jsonb_agg(x.item order by x.rank, x.proven desc, x.created_at)
      from (select o.rank, (o.status = 'proven') as proven, o.created_at,
              jsonb_build_object(
                'id', o.id, 'rule_id', o.rule_id, 'area', o.area, 'severity', o.severity,
                'title', o.title, 'summary', o.summary, 'file_path', o.file_path, 'line', o.line,
                'status', o.status, 'detector', o.detector, 'points', o.points,
                'is_new', (o.first_seen_scan_id is not null
                           and o.first_seen_scan_id = (select d.id from done d order by d.finished_at desc limit 1)),
                'proof', case
                  when o.status = 'proven' or o.proven_at is not null then 'proven'
                  else coalesce((select e.result from public.evidence e
                                 where e.finding_id = o.id and e.check_id is not null
                                 order by e.captured_at desc limit 1), 'code_only') end,
                'fix', (select jsonb_build_object('id', p.id, 'status', p.status,
                                                  'pr_url', p.pr_url, 'pr_number', p.pr_number)
                        from public.fix_prs p where p.finding_id = o.id
                        order by p.created_at desc limit 1)) as item
            from open_f o
            order by o.rank, (o.status = 'proven') desc, o.created_at
            limit 50) x), '[]'::jsonb),
    'fixed', coalesce((select jsonb_agg(jsonb_build_object(
        'id', fx.id, 'area', fx.area, 'severity', fx.severity, 'title', fx.title,
        'fixed_at', fx.fixed_at, 'fixed_scan_id', fx.fixed_scan_id,
        'points', case fx.severity when 'critical' then 25 when 'high' then 12 when 'medium' then 6 else 2 end,
        'before', (select jsonb_build_object('check_id', e.check_id, 'summary', e.before_summary,
                                             'data', e.before_data, 'at', e.before_at)
                   from public.evidence e
                   where e.finding_id = fx.id and e.before_result = 'proven'
                   order by e.before_at asc limit 1),
        'after', (select jsonb_build_object('check_id', e.check_id, 'result', e.result,
                                            'summary', e.summary, 'data', e.data, 'at', e.captured_at)
                  from public.evidence e
                  where e.finding_id = fx.id and e.before_result = 'proven'
                    and e.result <> 'proven'
                  order by e.captured_at desc limit 1),
        'pr', (select jsonb_build_object('number', p.pr_number, 'url', p.pr_url,
                                         'merged_at', p.merged_at)
               from public.fix_prs p where p.finding_id = fx.id and p.pr_url is not null
               order by p.created_at desc limit 1))
      order by fx.fixed_at desc nulls last) from fixed_f fx), '[]'::jsonb)
  ) end;
$$;

revoke all on function public.app_report(uuid) from public, anon;
grant execute on function public.app_report(uuid) to authenticated, service_role;

revoke all on function private.stamp_fixed() from public, anon, authenticated;
revoke all on function private.keep_first_proof() from public, anon, authenticated;
revoke all on function private.snapshot_scan_summary() from public, anon, authenticated;
