-- Shipwright Day 16: audit agents write real findings.
--
-- What this migration adds:
--   scans        + index_id (which code index the audit read), + one ACTIVE scan per app
--   findings     + detector (rule | agent), confidence, fix_hint, end_line, symbol, missed_scans
--   agent_runs   one row per specialist agent per scan: live status for members,
--                tokens + cost for the server only (column grants)
--   server.start_scan / save_findings / finish_scan   the only way the backend writes audits
--
-- Rules we keep from Days 13-15:
--   * org_id on every row, RLS on every table, policies via private.user_org_ids()
--   * server.* functions are security INVOKER with search_path '' and only service_role may call them
--   * every server function takes the org id and checks that the app/scan belongs to it
--
-- Scoring uses the SAME weights as productionScore() in @repo/ai/shared (Day 5):
-- critical 25, high 12, medium 6, low 2, for findings that are open, proven or fixing.

-- ───────────── scans: which index, one active scan per app ─────────────

alter table public.scans
  add column index_id uuid references public.code_indexes (id) on delete set null;

-- The database itself refuses a second queued/running scan for the same app.
-- A double click, two tabs or a retry storm can never start two paid audits.
create unique index scans_one_active_per_app on public.scans (app_id)
  where status in ('queued', 'running');

-- ───────────── findings: how it was found and how sure we are ─────────────

alter table public.findings
  add column detector     text not null default 'rule' check (detector in ('rule', 'agent')),
  add column confidence   text not null default 'high' check (confidence in ('high', 'medium', 'low')),
  add column symbol       text check (char_length(symbol) <= 200),
  add column end_line     int check (end_line > 0),
  add column fix_hint     text not null default '' check (char_length(fix_hint) <= 1000),
  add column missed_scans int not null default 0 check (missed_scans >= 0);

-- ───────────── agent_runs: one row per specialist per scan ─────────────

create table public.agent_runs (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  scan_id         uuid not null references public.scans (id) on delete cascade,
  agent           text not null check (agent in ('security', 'rls', 'performance', 'ai_cost')),
  status          text not null default 'queued'
                  check (status in ('queued', 'running', 'succeeded', 'failed', 'skipped')),
  findings_count  int not null default 0 check (findings_count >= 0),
  error           text check (char_length(error) <= 500),      -- plain English, safe to show
  -- server-only columns (no grant to authenticated):
  model           text,
  prompt_version  text,                                        -- e.g. 'security@1' (Day 22 evals)
  steps           int not null default 0,
  input_tokens    int not null default 0,
  output_tokens   int not null default 0,
  cached_tokens   int not null default 0,
  cost_usd        numeric(10, 4) not null default 0,
  dropped_count   int not null default 0,                      -- findings rejected: bad schema or citation
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  unique (scan_id, agent)
);
create index agent_runs_org_id_idx on public.agent_runs (org_id);

revoke all on public.agent_runs from anon, authenticated;
-- Members watch the progress; tokens, cost, model and prompt version stay on the server.
-- (Owners and admins see money through usage_events, Day 13 policy.)
grant select (id, org_id, scan_id, agent, status, findings_count, error, started_at, finished_at, created_at)
  on public.agent_runs to authenticated;

alter table public.agent_runs enable row level security;
create policy "members watch agent runs" on public.agent_runs for select to authenticated
  using (org_id in (select private.user_org_ids()));

-- ───────────── Server-only functions ─────────────

-- Start an audit of one app from one READY code index. Returns the scan id.
-- Fails with SQLSTATE 'SWA01' when a scan is already active (the API turns that into
-- "An audit is already running"). Scans stuck for 30+ minutes are failed first, so a
-- crashed process never blocks the app forever.
create function server.start_scan(
  p_org_id   uuid,
  p_app_id   uuid,
  p_index_id uuid,
  p_kind     text default 'full',
  p_trigger  text default 'manual',
  p_agents   text[] default array['security', 'rls', 'performance', 'ai_cost']
)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_commit text;
  v_scan   uuid;
begin
  if not exists (select 1 from public.apps where id = p_app_id and org_id = p_org_id) then
    raise exception 'app % does not belong to this org', p_app_id;
  end if;

  select i.commit_sha into v_commit from public.code_indexes i
  where i.id = p_index_id and i.org_id = p_org_id and i.app_id = p_app_id and i.status = 'ready';
  if v_commit is null then
    raise exception 'index % is not a ready index of this app', p_index_id;
  end if;

  -- Fail scans that have been "active" for too long (the process died).
  with stale as (
    update public.scans
    set status = 'failed', finished_at = now(),
        error = 'This audit stopped unexpectedly. Please run it again.'
    where app_id = p_app_id and org_id = p_org_id
      and status in ('queued', 'running') and created_at < now() - interval '30 minutes'
    returning id
  )
  update public.agent_runs
  set status = 'failed', finished_at = now(), error = 'Stopped unexpectedly.'
  where scan_id in (select id from stale) and status in ('queued', 'running');

  begin
    insert into public.scans (org_id, app_id, index_id, kind, trigger, status, commit_sha, started_at)
    values (p_org_id, p_app_id, p_index_id, p_kind, p_trigger, 'running', v_commit, now())
    returning id into v_scan;
  exception when unique_violation then
    raise exception 'an audit is already running for this app' using errcode = 'SWA01';
  end;

  insert into public.agent_runs (org_id, scan_id, agent)
  select p_org_id, v_scan, a from unnest(p_agents) a;

  return v_scan;
end;
$$;

-- Save findings for a running scan. One JSON array of objects:
--   { rule_id, area, severity, title, summary, file_path, line, end_line, symbol,
--     fingerprint, detector, confidence, fix_hint, evidence: { summary, data } }
-- Same fingerprint as before = same finding: it is updated, never duplicated.
--   * dismissed stays dismissed (the founder said no; we respect it)
--   * fixed comes back as open (a regression: it was fixed and came back)
-- Each finding keeps ONE static evidence row: the newest code quote.
-- Returns how many findings were saved.
create function server.save_findings(
  p_org_id   uuid,
  p_app_id   uuid,
  p_scan_id  uuid,
  p_findings jsonb
)
returns int
language plpgsql set search_path = ''
as $$
declare
  f     jsonb;
  v_id  uuid;
  v_n   int := 0;
begin
  if not exists (select 1 from public.scans
                 where id = p_scan_id and org_id = p_org_id and app_id = p_app_id and status = 'running') then
    raise exception 'scan % is not a running scan of this org/app', p_scan_id;
  end if;
  if jsonb_typeof(p_findings) <> 'array' or jsonb_array_length(p_findings) > 200 then
    raise exception 'findings must be a JSON array of at most 200 items';
  end if;

  for f in select * from jsonb_array_elements(p_findings) loop
    insert into public.findings as t (
      org_id, app_id, first_seen_scan_id, last_seen_scan_id, rule_id, area, severity, title,
      summary, file_path, line, end_line, symbol, fingerprint, status, detector, confidence,
      fix_hint, missed_scans)
    values (
      p_org_id, p_app_id, p_scan_id, p_scan_id, f->>'rule_id', f->>'area', f->>'severity', f->>'title',
      coalesce(f->>'summary', ''), f->>'file_path', (f->>'line')::int, (f->>'end_line')::int,
      f->>'symbol', f->>'fingerprint', 'open', coalesce(f->>'detector', 'agent'),
      coalesce(f->>'confidence', 'medium'), coalesce(f->>'fix_hint', ''), 0)
    on conflict (app_id, fingerprint) do update set
      last_seen_scan_id = excluded.last_seen_scan_id,
      severity     = excluded.severity,
      title        = excluded.title,
      summary      = excluded.summary,
      file_path    = excluded.file_path,
      line         = excluded.line,
      end_line     = excluded.end_line,
      symbol       = excluded.symbol,
      detector     = excluded.detector,
      confidence   = excluded.confidence,
      fix_hint     = excluded.fix_hint,
      missed_scans = 0,
      status       = case when t.status = 'fixed' then 'open' else t.status end
    where t.org_id = p_org_id
    returning t.id into v_id;

    if v_id is null then
      raise exception 'fingerprint % belongs to another org', f->>'fingerprint';
    end if;

    if f ? 'evidence' then
      delete from public.evidence where finding_id = v_id and org_id = p_org_id and kind = 'static';
      insert into public.evidence (org_id, finding_id, kind, summary, data)
      values (p_org_id, v_id, 'static', coalesce(f->'evidence'->>'summary', 'Code quote'),
              coalesce(f->'evidence'->'data', '{}'::jsonb));
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- Finish a scan: close what deterministic rules no longer see, compute the score.
--   * RULE findings not seen in a SUCCEEDED scan become 'fixed' (rules are deterministic:
--     not found again = really gone).
--   * AGENT findings not seen just get missed_scans + 1. An AI that didn't mention a
--     problem this time is NOT proof that it's fixed (Day 17 adds real proof).
-- Returns the score (0-100).
create function server.finish_scan(
  p_org_id  uuid,
  p_scan_id uuid,
  p_status  text default 'succeeded',
  p_error   text default null
)
returns int
language plpgsql set search_path = ''
as $$
declare
  v_app   uuid;
  v_score int;
begin
  if p_status not in ('succeeded', 'failed') then
    raise exception 'finish status must be succeeded or failed';
  end if;

  select app_id into v_app from public.scans
  where id = p_scan_id and org_id = p_org_id and status = 'running';
  if v_app is null then
    raise exception 'scan % is not a running scan of this org', p_scan_id;
  end if;

  if p_status = 'succeeded' then
    update public.findings
    set status = 'fixed'
    where app_id = v_app and org_id = p_org_id and detector = 'rule'
      and status in ('open', 'proven')
      and last_seen_scan_id is distinct from p_scan_id;

    update public.findings
    set missed_scans = missed_scans + 1
    where app_id = v_app and org_id = p_org_id and detector = 'agent'
      and status in ('open', 'proven', 'fixing')
      and last_seen_scan_id is distinct from p_scan_id;
  end if;

  select greatest(0, 100 - coalesce(sum(case severity
           when 'critical' then 25 when 'high' then 12 when 'medium' then 6 else 2 end), 0))::int
  into v_score
  from public.findings
  where app_id = v_app and org_id = p_org_id and status in ('open', 'proven', 'fixing');

  update public.scans
  set status = p_status, finished_at = now(), error = left(p_error, 500),
      score = case when p_status = 'succeeded' then v_score else null end
  where id = p_scan_id;

  update public.agent_runs
  set status = 'failed', finished_at = now(), error = coalesce(error, 'Did not finish.')
  where scan_id = p_scan_id and status in ('queued', 'running');

  return v_score;
end;
$$;

revoke all on all functions in schema server from public, anon, authenticated;
grant execute on all functions in schema server to service_role;
