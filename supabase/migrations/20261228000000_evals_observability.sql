-- supabase/migrations/<timestamp>_evals_observability.sql   (Day 22)
--
-- What this adds:
--   eval_runs / eval_cases     results of the audit eval (golden repos x models x attempts).
--                              Staff only: no grant, no policy. Founders never see these.
--   scans.plan_at_start        the app's plan when the audit started (set by a trigger)
--   fix_prs.plan_at_start      the same for fixes. Lets us say "a Guardian app costs us $X a month".
--   agent_runs.trace_id        the Langfuse trace id of the agent (server only), so a slow or
--                              expensive audit opens its trace in one click
--   server.start_eval_run / save_eval_case / finish_eval_run / set_eval_baseline
--   server.eval_summary(run)   recall, precision, false alarms, decoys, cost per audit, flaky cases
--   server.eval_gate(run)      pass / fail against the baseline (used by CI and before a model switch)
--   server.eval_scoreboard(n)  the last n runs for the ops dashboard
--   server.cost_report(from,to) real production cost: per audit (avg, p50, p95), per model, per plan
--   server.set_agent_trace     saves the trace id
--   internal_orgs              your own orgs (golden set, testing): left out of the cost report
--
-- Rules we keep from Days 13-21:
--   * RLS on every table, server.* is security invoker, search_path '', only service_role calls it
--   * every write is safe to repeat (the eval runner and Inngest both retry)
--   * change by adding: no Day 13-21 function is edited, the plan column is filled by a trigger
--
-- Error codes: SWE01 = the eval run is not running, SWE02 = only a finished run can be a baseline,
--              SWE03 = another eval run is already running

-- ───────────── service_role may use the private helpers ─────────────
-- The server (service_role) inserts scans and fixes, so the trigger below calls
-- private.app_paid_plan as service_role. Day 13 gave schema usage to authenticated only.
-- (This also makes Day 21's doors safe when they run as service_role.)
grant usage on schema private to service_role;

-- ───────────── plan at start (scans + fix_prs) ─────────────

alter table public.scans
  add column plan_at_start text check (plan_at_start in ('free', 'fix_pack', 'guardian'));
alter table public.fix_prs
  add column plan_at_start text check (plan_at_start in ('free', 'fix_pack', 'guardian'));

create function private.stamp_plan_at_start()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.plan_at_start is null then
    new.plan_at_start := private.app_paid_plan(new.app_id);
  end if;
  return new;
end;
$$;

create trigger scans_plan_at_start before insert on public.scans
  for each row execute function private.stamp_plan_at_start();
create trigger fix_prs_plan_at_start before insert on public.fix_prs
  for each row execute function private.stamp_plan_at_start();

-- Old rows: best guess = the plan the app has today.
update public.scans set plan_at_start = private.app_paid_plan(app_id) where plan_at_start is null;
update public.fix_prs set plan_at_start = private.app_paid_plan(app_id) where plan_at_start is null;

-- ───────────── agent_runs.trace_id ─────────────

alter table public.agent_runs
  add column trace_id text check (trace_id ~ '^[0-9a-f]{32}$');
-- server only, like cost (Day 16 gave members a column list, this column is not in it)

-- ───────────── internal_orgs ─────────────
-- Your own workspaces (the golden-set org, your test org). Their audits are eval or test
-- traffic, so the production cost report leaves them out. Server only.

create table public.internal_orgs (
  org_id      uuid primary key references public.orgs (id) on delete cascade,
  reason      text not null check (char_length(reason) between 3 and 200),
  created_at  timestamptz not null default now()
);
alter table public.internal_orgs enable row level security;
revoke all on public.internal_orgs from anon, authenticated;

-- ───────────── eval_runs ─────────────

create table public.eval_runs (
  id              uuid primary key default gen_random_uuid(),
  label           text not null check (char_length(label) between 1 and 100),
  mode            text not null check (mode in ('rules_only', 'full')),
  models          jsonb not null default '{}'::jsonb      -- { "security": "claude-haiku-5-5", ... }
                  check (jsonb_typeof(models) = 'object'),
  prompt_versions jsonb not null default '{}'::jsonb      -- { "security": "security@2", ... }
                  check (jsonb_typeof(prompt_versions) = 'object'),
  golden_version  text not null check (char_length(golden_version) between 1 and 50),
  git_sha         text check (git_sha ~ '^[0-9a-f]{7,40}$'),
  repeats         int not null default 1 check (repeats between 1 and 5),
  budget_usd      numeric(8, 2) not null default 5 check (budget_usd > 0 and budget_usd <= 50),
  status          text not null default 'running'
                  check (status in ('running', 'succeeded', 'failed', 'canceled')),
  is_baseline     boolean not null default false,
  cost_usd        numeric(10, 4) not null default 0,
  error           text check (char_length(error) <= 500),
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  check (not is_baseline or status = 'succeeded')
);
-- One eval at a time: two runs would fight over the API rate limit and the budget.
create unique index eval_runs_one_running on public.eval_runs ((true)) where status = 'running';
-- One baseline per mode.
create unique index eval_runs_one_baseline on public.eval_runs (mode) where is_baseline;
create index eval_runs_created_idx on public.eval_runs (created_at desc);

alter table public.eval_runs enable row level security;
revoke all on public.eval_runs from anon, authenticated;
-- no policy, no grant: staff tools use the server

-- ───────────── eval_cases ─────────────
-- One row per run x golden repo x attempt x source. "source" = who reported the findings:
-- 'rules' (deterministic) or one of the 4 agents. Per-source numbers let us pick a model per agent.

create table public.eval_cases (
  id              uuid primary key default gen_random_uuid(),
  run_id          uuid not null references public.eval_runs (id) on delete cascade,
  repo            text not null check (repo ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  attempt         int not null check (attempt between 1 and 5),
  source          text not null check (source in ('rules', 'security', 'rls', 'performance', 'ai_cost')),
  tp              int not null default 0 check (tp >= 0),        -- expected and found
  fp              int not null default 0 check (fp >= 0),        -- found but not expected (false alarm)
  fn              int not null default 0 check (fn >= 0),        -- expected but missed
  decoys_flagged  int not null default 0 check (decoys_flagged >= 0),  -- reported a "must NOT flag" item
  dropped         int not null default 0 check (dropped >= 0),   -- cite-or-drop rejected
  cost_usd        numeric(10, 4) not null default 0 check (cost_usd >= 0),
  duration_ms     int not null default 0 check (duration_ms >= 0),
  details         jsonb not null default '[]'::jsonb             -- misses + false alarms, for reading
                  check (jsonb_typeof(details) = 'array' and pg_column_size(details) <= 16384),
  created_at      timestamptz not null default now(),
  unique (run_id, repo, attempt, source)
);
create index eval_cases_run_idx on public.eval_cases (run_id);

alter table public.eval_cases enable row level security;
revoke all on public.eval_cases from anon, authenticated;

-- ───────────── server.start_eval_run ─────────────

create function server.start_eval_run(p_run jsonb)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- A runner that crashed leaves a 'running' row. After 2 hours it can't still be alive.
  update public.eval_runs
  set status = 'failed', finished_at = now(), error = 'Stopped: no result after 2 hours.'
  where status = 'running' and started_at < now() - interval '2 hours';

  begin
    insert into public.eval_runs (label, mode, models, prompt_versions, golden_version, git_sha, repeats, budget_usd)
    values (
      p_run ->> 'label',
      p_run ->> 'mode',
      coalesce(p_run -> 'models', '{}'::jsonb),
      coalesce(p_run -> 'prompt_versions', '{}'::jsonb),
      p_run ->> 'golden_version',
      p_run ->> 'git_sha',
      coalesce((p_run ->> 'repeats')::int, 1),
      coalesce((p_run ->> 'budget_usd')::numeric, 5)
    )
    returning id into v_id;
  exception when unique_violation then
    raise exception 'another eval run is already running' using errcode = 'SWE03';
  end;
  return v_id;
end;
$$;

-- ───────────── server.save_eval_case ─────────────
-- Upsert: a retried step writes the same row again. Returns the money spent by the run so far,
-- so the runner can stop when the budget is used up.

create function server.save_eval_case(p_run_id uuid, p_case jsonb)
returns numeric
language plpgsql set search_path = ''
as $$
declare
  v_spent numeric;
begin
  if not exists (select 1 from public.eval_runs where id = p_run_id and status = 'running') then
    raise exception 'eval run % is not running', p_run_id using errcode = 'SWE01';
  end if;

  insert into public.eval_cases (run_id, repo, attempt, source, tp, fp, fn, decoys_flagged,
                                 dropped, cost_usd, duration_ms, details)
  values (
    p_run_id,
    p_case ->> 'repo',
    (p_case ->> 'attempt')::int,
    p_case ->> 'source',
    coalesce((p_case ->> 'tp')::int, 0),
    coalesce((p_case ->> 'fp')::int, 0),
    coalesce((p_case ->> 'fn')::int, 0),
    coalesce((p_case ->> 'decoys_flagged')::int, 0),
    coalesce((p_case ->> 'dropped')::int, 0),
    coalesce((p_case ->> 'cost_usd')::numeric, 0),
    coalesce((p_case ->> 'duration_ms')::int, 0),
    coalesce(p_case -> 'details', '[]'::jsonb)
  )
  on conflict (run_id, repo, attempt, source) do update
  set tp = excluded.tp, fp = excluded.fp, fn = excluded.fn,
      decoys_flagged = excluded.decoys_flagged, dropped = excluded.dropped,
      cost_usd = excluded.cost_usd, duration_ms = excluded.duration_ms, details = excluded.details;

  select coalesce(sum(cost_usd), 0) into v_spent from public.eval_cases where run_id = p_run_id;
  update public.eval_runs set cost_usd = v_spent where id = p_run_id;
  return v_spent;
end;
$$;

-- ───────────── server.finish_eval_run ─────────────
-- Only a running run can finish. Safe to call twice: the second call returns false.

create function server.finish_eval_run(p_run_id uuid, p_status text, p_error text default null)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  if p_status not in ('succeeded', 'failed', 'canceled') then
    raise exception 'bad status %', p_status;
  end if;
  update public.eval_runs r
  set status = p_status,
      error = left(p_error, 500),
      finished_at = now(),
      cost_usd = (select coalesce(sum(c.cost_usd), 0) from public.eval_cases c where c.run_id = r.id)
  where r.id = p_run_id and r.status = 'running';
  return found;
end;
$$;

-- ───────────── server.set_eval_baseline ─────────────

create function server.set_eval_baseline(p_run_id uuid)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_mode text;
begin
  select mode into v_mode from public.eval_runs where id = p_run_id and status = 'succeeded';
  if v_mode is null then
    raise exception 'only a finished (succeeded) run can be the baseline' using errcode = 'SWE02';
  end if;
  update public.eval_runs set is_baseline = false where mode = v_mode and is_baseline and id <> p_run_id;
  update public.eval_runs set is_baseline = true where id = p_run_id;
end;
$$;

-- ───────────── server.eval_summary ─────────────
-- recall    = tp / (tp + fn)   "of the real problems, how many did we find?"
-- precision = tp / (tp + fp)   "of what we reported, how much was real?"
-- false_alarms_per_audit = fp / audits, decoys = "must NOT flag" items we flagged (worst kind)
-- cost_per_audit = cost / audits, where one audit = one repo x one attempt
-- flaky = (repo, source) pairs whose tp changed between attempts

create function server.eval_summary(p_run_id uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  with r as (select * from public.eval_runs where id = p_run_id),
  c as (select * from public.eval_cases where run_id = p_run_id),
  t as (
    select sum(tp) tp, sum(fp) fp, sum(fn) fn, sum(decoys_flagged) decoys, sum(dropped) dropped,
           sum(cost_usd) cost, count(distinct (repo, attempt)) audits
    from c
  ),
  by_source as (
    select source, sum(tp) tp, sum(fp) fp, sum(fn) fn, sum(decoys_flagged) decoys, sum(cost_usd) cost
    from c group by source
  ),
  by_repo as (
    select repo, sum(tp) tp, sum(fp) fp, sum(fn) fn, sum(decoys_flagged) decoys
    from c group by repo
  ),
  flaky as (
    select count(*) n from (
      select repo, source from c group by repo, source having count(distinct tp) > 1
    ) x
  )
  select case when (select id from r) is null then null else jsonb_build_object(
    'id', r.id, 'label', r.label, 'mode', r.mode, 'models', r.models,
    'promptVersions', r.prompt_versions, 'goldenVersion', r.golden_version, 'gitSha', r.git_sha,
    'status', r.status, 'isBaseline', r.is_baseline, 'repeats', r.repeats, 'createdAt', r.created_at,
    'audits', coalesce(t.audits, 0),
    'tp', coalesce(t.tp, 0), 'fp', coalesce(t.fp, 0), 'fn', coalesce(t.fn, 0),
    'recall', case when coalesce(t.tp + t.fn, 0) = 0 then null else round(t.tp::numeric / (t.tp + t.fn), 3) end,
    'precision', case when coalesce(t.tp + t.fp, 0) = 0 then null else round(t.tp::numeric / (t.tp + t.fp), 3) end,
    'falseAlarmsPerAudit', case when coalesce(t.audits, 0) = 0 then null else round(t.fp::numeric / t.audits, 2) end,
    'decoysFlagged', coalesce(t.decoys, 0),
    'dropped', coalesce(t.dropped, 0),
    'costUsd', coalesce(t.cost, 0),
    'costPerAudit', case when coalesce(t.audits, 0) = 0 then null else round(t.cost / t.audits, 4) end,
    'flaky', (select n from flaky),
    'bySource', coalesce((select jsonb_agg(jsonb_build_object(
        'source', s.source, 'tp', s.tp, 'fp', s.fp, 'fn', s.fn, 'decoys', s.decoys, 'costUsd', s.cost,
        'recall', case when s.tp + s.fn = 0 then null else round(s.tp::numeric / (s.tp + s.fn), 3) end,
        'precision', case when s.tp + s.fp = 0 then null else round(s.tp::numeric / (s.tp + s.fp), 3) end
      ) order by s.source) from by_source s), '[]'::jsonb),
    'byRepo', coalesce((select jsonb_agg(jsonb_build_object(
        'repo', b.repo, 'tp', b.tp, 'fp', b.fp, 'fn', b.fn, 'decoys', b.decoys) order by b.repo)
      from by_repo b), '[]'::jsonb)
  ) end
  from r left join t on true;
$$;

-- ───────────── server.eval_gate ─────────────
-- Compare a finished run with the baseline of the same mode. Fails when quality drops or cost
-- jumps. Thresholds are deliberately simple; write them in the ADR.

create function server.eval_gate(p_run_id uuid)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_run  jsonb := server.eval_summary(p_run_id);
  v_base jsonb;
  v_base_id uuid;
  v_reasons text[] := '{}';
begin
  if v_run is null then
    raise exception 'eval run % not found', p_run_id;
  end if;
  if v_run ->> 'status' <> 'succeeded' then
    return jsonb_build_object('pass', false, 'baselineId', null,
                              'reasons', jsonb_build_array('The run did not finish.'));
  end if;

  select id into v_base_id from public.eval_runs
  where mode = v_run ->> 'mode' and is_baseline and id <> p_run_id;
  if v_base_id is null then
    return jsonb_build_object('pass', true, 'baselineId', null,
                              'reasons', jsonb_build_array('No baseline yet: this run can become it.'));
  end if;
  v_base := server.eval_summary(v_base_id);

  if coalesce((v_run ->> 'recall')::numeric, 0) < coalesce((v_base ->> 'recall')::numeric, 0) - 0.05 then
    v_reasons := v_reasons || format('Recall fell from %s to %s.', v_base ->> 'recall', v_run ->> 'recall');
  end if;
  if coalesce((v_run ->> 'precision')::numeric, 0) < coalesce((v_base ->> 'precision')::numeric, 0) - 0.05 then
    v_reasons := v_reasons || format('Precision fell from %s to %s.', v_base ->> 'precision', v_run ->> 'precision');
  end if;
  if (v_run ->> 'decoysFlagged')::int > (v_base ->> 'decoysFlagged')::int then
    v_reasons := v_reasons || format('More decoys flagged: %s (baseline %s).',
                                     v_run ->> 'decoysFlagged', v_base ->> 'decoysFlagged');
  end if;
  if v_run ->> 'mode' = 'full'
     and coalesce((v_run ->> 'costPerAudit')::numeric, 0)
         > coalesce((v_base ->> 'costPerAudit')::numeric, 0) * 1.25 + 0.01 then
    v_reasons := v_reasons || format('Cost per audit rose from $%s to $%s.',
                                     v_base ->> 'costPerAudit', v_run ->> 'costPerAudit');
  end if;

  return jsonb_build_object('pass', cardinality(v_reasons) = 0, 'baselineId', v_base_id,
                            'reasons', to_jsonb(v_reasons));
end;
$$;

-- ───────────── server.eval_scoreboard ─────────────

create function server.eval_scoreboard(p_limit int default 20)
returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(server.eval_summary(x.id) order by x.created_at desc), '[]'::jsonb)
  from (select id, created_at from public.eval_runs
        order by created_at desc limit least(greatest(coalesce(p_limit, 20), 1), 100)) x;
$$;

-- ───────────── server.set_agent_trace ─────────────

create function server.set_agent_trace(p_org_id uuid, p_scan_id uuid, p_agent text, p_trace_id text)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  update public.agent_runs set trace_id = p_trace_id
  where org_id = p_org_id and scan_id = p_scan_id and agent = p_agent;
  return found;
end;
$$;

-- ───────────── server.cost_report ─────────────
-- Real money from production (not the eval). One audit = one scan; its cost is the sum of its
-- agent runs, every attempt included (Day 19). Revenue is a rough guide from entitlements created
-- in the window (refunded ones left out); Stripe stays the truth for money.

create function server.cost_report(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_to <= p_from or p_to - p_from > interval '366 days' then
    raise exception 'pick a window between 1 second and 366 days';
  end if;

  with audits as (
    select s.id, s.status, s.trigger, coalesce(s.plan_at_start, 'free') plan,
           coalesce(sum(a.cost_usd), 0) cost,
           extract(epoch from (s.finished_at - s.started_at)) seconds
    from public.scans s
    left join public.agent_runs a on a.scan_id = s.id
    where s.created_at >= p_from and s.created_at < p_to
      and not exists (select 1 from public.internal_orgs i where i.org_id = s.org_id)
    group by s.id
  ),
  fixes as (
    select coalesce(f.plan_at_start, 'free') plan, f.cost_usd cost
    from public.fix_prs f where f.created_at >= p_from and f.created_at < p_to
      and not exists (select 1 from public.internal_orgs i where i.org_id = f.org_id)
  ),
  models as (
    select coalesce(a.model, 'none') model, count(*) runs, sum(a.cost_usd) cost
    from public.agent_runs a join public.scans s on s.id = a.scan_id
    where s.created_at >= p_from and s.created_at < p_to
      and not exists (select 1 from public.internal_orgs i where i.org_id = s.org_id)
    group by 1
  ),
  revenue as (
    select case kind when 'guardian' then 'guardian' else 'fix_pack' end plan,
           sum(coalesce(amount_cents, 0)) / 100.0 usd
    from public.entitlements
    where created_at >= p_from and created_at < p_to and status <> 'refunded'
      and not exists (select 1 from public.internal_orgs i where i.org_id = entitlements.org_id)
    group by 1
  ),
  plans as (select unnest(array['free', 'fix_pack', 'guardian']) plan),
  top as (
    select a.id, a.cost, a.seconds,
           (select r.trace_id from public.agent_runs r
            where r.scan_id = a.id and r.trace_id is not null order by r.cost_usd desc limit 1) trace_id,
           (select s.app_id from public.scans s where s.id = a.id) app_id
    from audits a order by a.cost desc limit 5
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'audits', (select jsonb_build_object(
        'count', count(*),
        'failed', count(*) filter (where status = 'failed'),
        'canceled', count(*) filter (where status = 'canceled'),
        'push', count(*) filter (where trigger = 'push'),
        'totalUsd', round(coalesce(sum(cost), 0), 4),
        'avgUsd', round(coalesce(avg(cost), 0), 4),
        'p50Usd', round(coalesce(percentile_cont(0.5) within group (order by cost), 0)::numeric, 4),
        'p95Usd', round(coalesce(percentile_cont(0.95) within group (order by cost), 0)::numeric, 4),
        'maxUsd', round(coalesce(max(cost), 0), 4),
        'p95Seconds', round(coalesce(percentile_cont(0.95) within group (order by seconds)
                                       filter (where status = 'succeeded'), 0)::numeric, 1)
      ) from audits),
    'fixes', (select jsonb_build_object('count', count(*), 'totalUsd', round(coalesce(sum(cost), 0), 4),
                                        'avgUsd', round(coalesce(avg(cost), 0), 4)) from fixes),
    'byModel', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'agentRuns', runs,
                          'costUsd', round(cost, 4), 'avgUsd', round(cost / runs, 4)) order by cost desc)
                         from models), '[]'::jsonb),
    'byPlan', (select jsonb_agg(jsonb_build_object(
        'plan', p.plan,
        'audits', (select count(*) from audits a where a.plan = p.plan),
        'auditUsd', round((select coalesce(sum(cost), 0) from audits a where a.plan = p.plan), 4),
        'fixes', (select count(*) from fixes f where f.plan = p.plan),
        'fixUsd', round((select coalesce(sum(cost), 0) from fixes f where f.plan = p.plan), 4),
        'revenueUsd', (select coalesce(sum(usd), 0) from revenue r where r.plan = p.plan),
        'marginUsd', round((select coalesce(sum(usd), 0) from revenue r where r.plan = p.plan)
                           - (select coalesce(sum(cost), 0) from audits a where a.plan = p.plan)
                           - (select coalesce(sum(cost), 0) from fixes f where f.plan = p.plan), 2)
      ) order by array_position(array['free', 'fix_pack', 'guardian'], p.plan)) from plans p),
    'topAudits', coalesce((select jsonb_agg(jsonb_build_object('scanId', t.id, 'appId', t.app_id,
                    'costUsd', round(t.cost, 4), 'seconds', round(t.seconds::numeric, 1),
                    'traceId', t.trace_id) order by t.cost desc) from top t), '[]'::jsonb)
  ) into v;
  return v;
end;
$$;

revoke all on function private.stamp_plan_at_start() from public, anon, authenticated;
revoke all on all functions in schema server from public, anon, authenticated;
grant execute on all functions in schema server to service_role;
