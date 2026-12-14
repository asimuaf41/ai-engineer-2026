-- Shipwright Day 19: durable runs. Audits and fixes run in a workflow (Inngest), not in one
-- web request. The DATABASE stays the source of truth for progress; realtime is only a nudge.
--
-- What this migration adds:
--   scans        + run_id (workflow run), heartbeat_at, progress 0-100, canceled_by
--   agent_runs   + attempts (a retried agent is counted, and its cost is ADDED, never replaced)
--   run_steps    one row per step of a scan or a fix: queued -> running -> retrying -> done |
--                failed | skipped | canceled. Members can read it (that is the live progress).
--   server.queue_scan        like start_scan, but the scan starts 'queued' with its steps
--   server.claim_scan        the workflow takes the scan: queued -> running (safe to repeat)
--   server.add_run_steps     adds the step list for a fix (safe to repeat)
--   server.set_run_step      moves one step; final steps never move back; tells the workflow
--                            to stop when the scan or fix was canceled / failed meanwhile
--   server.record_agent_attempt   adds one attempt's tokens + cost to agent_runs
--   server.scan_cost         money spent on this scan so far, retries included (budget check)
--   server.cancel_scan       a member stops an audit: canceled at once, late writes refused
--   server.fail_scan         the workflow's last word when every retry failed (safe to repeat)
--   server.sweep_stuck_runs  a cron job fails scans and fixes that lost their workflow
--
-- Rules we keep from Days 13-18:
--   * org_id on every row, RLS on every table, server.* is security invoker, search_path '',
--     only service_role may call it, every function checks the org id
--   * plain-English text in error/detail columns: they are shown to founders
--   * save_findings and finish_scan already refuse a scan that is not 'running', so a
--     canceled scan can never be finished or written by a late step

-- ───────────── scans: who runs it, is it alive, how far is it ─────────────

alter table public.scans
  add column run_id       text check (char_length(run_id) <= 100),  -- the workflow run id (support)
  add column heartbeat_at timestamptz,                               -- last sign of life
  add column progress     int not null default 0 check (progress between 0 and 100),
  add column canceled_by  uuid references auth.users (id) on delete set null;
-- (members already read scans: Day 13 grant. Nothing secret in these columns.)

-- ───────────── agent_runs: count attempts ─────────────

alter table public.agent_runs
  add column attempts int not null default 0 check (attempts between 0 and 20);
-- attempts is server-only, like cost (no column grant to authenticated).

-- ───────────── run_steps: the live progress list ─────────────

create table public.run_steps (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  scan_id      uuid references public.scans (id) on delete cascade,
  fix_id       uuid references public.fix_prs (id) on delete cascade,
  step         text not null check (step ~ '^[a-z][a-z0-9_:.-]{1,40}$'),   -- e.g. 'agent:rls'
  label        text not null check (char_length(label) between 1 and 80), -- "Checking your RLS"
  position     int not null check (position between 0 and 50),
  status       text not null default 'queued'
               check (status in ('queued', 'running', 'retrying', 'done', 'failed', 'skipped', 'canceled')),
  attempt      int not null default 0 check (attempt between 0 and 20),
  detail       text check (char_length(detail) <= 300),                   -- plain English
  started_at   timestamptz,
  finished_at  timestamptz,
  updated_at   timestamptz not null default now(),
  check (num_nonnulls(scan_id, fix_id) = 1)                               -- a step belongs to ONE run
);
create unique index run_steps_scan_step on public.run_steps (scan_id, step) where scan_id is not null;
create unique index run_steps_fix_step  on public.run_steps (fix_id, step)  where fix_id is not null;
create index run_steps_org_id_idx on public.run_steps (org_id);
create index run_steps_fix_id_idx on public.run_steps (fix_id) where fix_id is not null;

revoke all on public.run_steps from anon, authenticated;
grant select on public.run_steps to authenticated;
alter table public.run_steps enable row level security;
create policy "members watch run steps" on public.run_steps for select to authenticated
  using (org_id in (select private.user_org_ids()));

-- ───────────── private: recompute a scan's progress ─────────────
create function private.refresh_scan_progress(p_scan_id uuid)
returns void
language sql set search_path = ''
as $$
  update public.scans s
  set heartbeat_at = now(),
      progress = coalesce((
        select (100 * count(*) filter (where r.status in ('done', 'skipped')) / nullif(count(*), 0))::int
        from public.run_steps r where r.scan_id = p_scan_id), 0)
  where s.id = p_scan_id;
$$;
revoke all on function private.refresh_scan_progress(uuid) from public, anon, authenticated;
grant execute on function private.refresh_scan_progress(uuid) to service_role;

-- ───────────── server.queue_scan ─────────────
-- Like Day 16's start_scan, with 3 changes:
--   1. the scan starts 'queued' (the workflow claims it), with heartbeat_at = now()
--   2. it writes the step list (p_steps: [{ "step": "rules", "label": "Running 9 quick checks" }, ...])
--   3. "stuck" now means NO HEARTBEAT for 20 minutes, not "started 30 minutes ago". A long
--      audit that is still alive is never killed; a dead one frees the app quickly.
-- SQLSTATE 'SWA01' = an audit is already active for this app (same as Day 16).
create function server.queue_scan(
  p_org_id   uuid,
  p_app_id   uuid,
  p_index_id uuid,
  p_steps    jsonb,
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

  if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 50 then
    raise exception 'steps must be a JSON array of 1 to 50 items';
  end if;

  -- Free the app from scans whose workflow died (no heartbeat for 20 minutes).
  perform server.fail_scan(p_org_id, s.id, 'This audit stopped unexpectedly. Please run it again.')
  from public.scans s
  where s.app_id = p_app_id and s.org_id = p_org_id and s.status in ('queued', 'running')
    and coalesce(s.heartbeat_at, s.started_at, s.created_at) < now() - interval '20 minutes';

  begin
    insert into public.scans (org_id, app_id, index_id, kind, trigger, status, commit_sha, heartbeat_at)
    values (p_org_id, p_app_id, p_index_id, p_kind, p_trigger, 'queued', v_commit, now())
    returning id into v_scan;
  exception when unique_violation then
    raise exception 'an audit is already running for this app' using errcode = 'SWA01';
  end;

  insert into public.agent_runs (org_id, scan_id, agent)
  select p_org_id, v_scan, a from unnest(p_agents) a;

  insert into public.run_steps (org_id, scan_id, step, label, position)
  select p_org_id, v_scan, s ->> 'step', s ->> 'label', (o - 1)::int
  from jsonb_array_elements(p_steps) with ordinality as t(s, o);

  return v_scan;
end;
$$;

-- ───────────── server.claim_scan ─────────────
-- The workflow's first step. queued -> running and remembers the run id.
-- Returns the scan's status after the call:
--   'running'  -> go on (also when THIS run claims again after a retry)
--   'canceled' | 'failed' | 'succeeded' -> stop quietly, there is nothing to do
-- SQLSTATE 'SWD01' = ANOTHER run already owns this scan (a duplicate event): stop, no retry.
create function server.claim_scan(p_org_id uuid, p_scan_id uuid, p_run_id text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status text;
  v_owner  text;
begin
  select status, run_id into v_status, v_owner from public.scans
  where id = p_scan_id and org_id = p_org_id
  for update;
  if v_status is null then
    raise exception 'scan % is not a scan of this org', p_scan_id;
  end if;

  if v_status = 'queued' then
    update public.scans
    set status = 'running', run_id = p_run_id, started_at = coalesce(started_at, now()), heartbeat_at = now()
    where id = p_scan_id;
    return 'running';
  end if;

  if v_status = 'running' then
    if v_owner is not null and v_owner <> p_run_id then
      raise exception 'another workflow run already owns this scan' using errcode = 'SWD01';
    end if;
    update public.scans set run_id = p_run_id, heartbeat_at = now() where id = p_scan_id;
    return 'running';
  end if;

  return v_status;
end;
$$;

-- ───────────── server.add_run_steps ─────────────
-- The step list for a fix (scans get theirs in queue_scan). Safe to call twice.
create function server.add_run_steps(p_org_id uuid, p_fix_id uuid, p_steps jsonb)
returns int
language plpgsql set search_path = ''
as $$
declare
  v_n int;
begin
  if not exists (select 1 from public.fix_prs where id = p_fix_id and org_id = p_org_id) then
    raise exception 'fix % is not a fix of this org', p_fix_id;
  end if;
  if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) not between 1 and 50 then
    raise exception 'steps must be a JSON array of 1 to 50 items';
  end if;

  insert into public.run_steps (org_id, fix_id, step, label, position)
  select p_org_id, p_fix_id, s ->> 'step', s ->> 'label',
         coalesce((select max(position) + 1 from public.run_steps where fix_id = p_fix_id), 0) + (o - 1)::int
  from jsonb_array_elements(p_steps) with ordinality as t(s, o)
  on conflict (fix_id, step) where fix_id is not null do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ───────────── server.set_run_step ─────────────
-- Moves one step of a scan (p_kind 'scan') or a fix (p_kind 'fix').
--   running   -> attempt + 1, started_at set once
--   retrying  -> "trying again" (detail says why, in plain English)
--   done | failed | skipped -> finished_at
-- Returns:
--   'ok'       the step moved
--   'ignored'  the step was already final (a late or repeated message): nothing changes
--   'stop'     the scan/fix is no longer active (canceled, failed, discarded...): the workflow
--              must stop now. Nothing is written.
create function server.set_run_step(
  p_org_id  uuid,
  p_kind    text,
  p_run_id  uuid,
  p_step    text,
  p_status  text,
  p_detail  text default null
)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_active boolean;
  v_row    public.run_steps;
begin
  if p_kind not in ('scan', 'fix') then
    raise exception 'kind must be scan or fix';
  end if;
  if p_status not in ('running', 'retrying', 'done', 'failed', 'skipped') then
    raise exception 'a workflow can set running, retrying, done, failed or skipped (not %)', p_status;
  end if;

  if p_kind = 'scan' then
    select status in ('queued', 'running') into v_active from public.scans
    where id = p_run_id and org_id = p_org_id;
  else
    select status in ('generating', 'awaiting_approval', 'approved', 'opened') into v_active from public.fix_prs
    where id = p_run_id and org_id = p_org_id;
  end if;
  if v_active is null then
    raise exception '% % is not a % of this org', p_kind, p_run_id, p_kind;
  end if;
  if not v_active then
    return 'stop';
  end if;

  select * into v_row from public.run_steps
  where org_id = p_org_id and step = p_step
    and (case when p_kind = 'scan' then scan_id else fix_id end) = p_run_id
  for update;
  if v_row.id is null then
    raise exception 'step % does not exist for this %', p_step, p_kind;
  end if;
  if v_row.status in ('done', 'failed', 'skipped', 'canceled') then
    return 'ignored';
  end if;

  update public.run_steps
  set status      = p_status,
      attempt     = case when p_status = 'running' then attempt + 1 else attempt end,
      detail      = left(coalesce(p_detail, case when p_status = 'running' then null else detail end), 300),
      started_at  = case when p_status in ('running', 'retrying') then coalesce(started_at, now()) else started_at end,
      finished_at = case when p_status in ('done', 'failed', 'skipped') then now() else null end,
      updated_at  = now()
  where id = v_row.id;

  if p_kind = 'scan' then
    perform private.refresh_scan_progress(p_run_id);
  end if;
  return 'ok';
end;
$$;

-- ───────────── server.record_agent_attempt ─────────────
-- One call per agent ATTEMPT. Tokens and cost are ADDED: a retried agent costs money twice,
-- and the founder's budget must see both. (Day 16 set them; a retry would have hidden the
-- first attempt's cost.)
create function server.record_agent_attempt(
  p_org_id  uuid,
  p_scan_id uuid,
  p_agent   text,
  p_usage   jsonb   -- { steps, input_tokens, output_tokens, cached_tokens, cost_usd, model, prompt_version }
)
returns numeric
language plpgsql set search_path = ''
as $$
declare
  v_total numeric;
begin
  update public.agent_runs
  set attempts       = attempts + 1,
      steps          = steps + coalesce((p_usage ->> 'steps')::int, 0),
      input_tokens   = input_tokens + coalesce((p_usage ->> 'input_tokens')::int, 0),
      output_tokens  = output_tokens + coalesce((p_usage ->> 'output_tokens')::int, 0),
      cached_tokens  = cached_tokens + coalesce((p_usage ->> 'cached_tokens')::int, 0),
      cost_usd       = cost_usd + coalesce((p_usage ->> 'cost_usd')::numeric, 0),
      model          = coalesce(p_usage ->> 'model', model),
      prompt_version = coalesce(p_usage ->> 'prompt_version', prompt_version)
  where scan_id = p_scan_id and org_id = p_org_id and agent = p_agent
  returning cost_usd into v_total;
  if v_total is null then
    raise exception 'agent % has no run in scan %', p_agent, p_scan_id;
  end if;
  return v_total;
end;
$$;

-- ───────────── server.scan_cost ─────────────
-- All AI money spent on one scan so far, every attempt included. The workflow checks it
-- before each agent: over the audit budget ($2.50) -> skip the rest.
create function server.scan_cost(p_org_id uuid, p_scan_id uuid)
returns numeric
language sql stable set search_path = ''
as $$
  select coalesce(sum(cost_usd), 0) from public.agent_runs
  where scan_id = p_scan_id and org_id = p_org_id;
$$;

-- ───────────── server.cancel_scan ─────────────
-- Any member of the org can stop an audit (it only saves money). The scan is canceled AT ONCE
-- in the database, so late steps can't write (save_findings / finish_scan need 'running').
-- Returns true if it stopped an active scan, false if it was already over (safe to repeat).
-- Findings saved before the cancel stay: they are real. The score is not updated.
create function server.cancel_scan(p_org_id uuid, p_scan_id uuid, p_user_id uuid)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  if not exists (select 1 from public.org_members where org_id = p_org_id and user_id = p_user_id) then
    raise exception 'only members of this org can stop its audits' using errcode = '42501';
  end if;

  update public.scans
  set status = 'canceled', finished_at = now(), canceled_by = p_user_id,
      error = 'Stopped by a team member.'
  where id = p_scan_id and org_id = p_org_id and status in ('queued', 'running');
  if not found then
    return false;
  end if;

  update public.agent_runs set status = 'skipped', finished_at = now(), error = 'Stopped.'
  where scan_id = p_scan_id and status in ('queued', 'running');
  update public.run_steps set status = 'canceled', finished_at = now(), updated_at = now()
  where scan_id = p_scan_id and status in ('queued', 'running', 'retrying');

  insert into public.audit_log (org_id, actor_id, action, target_type, target_id)
  values (p_org_id, p_user_id, 'scan.canceled', 'scan', p_scan_id::text);
  return true;
end;
$$;

-- ───────────── server.fail_scan ─────────────
-- The workflow's onFailure handler and the sweeper call this. Works from 'queued' or
-- 'running'. Running steps -> failed, steps that never ran -> skipped.
-- Returns false if the scan was already over (safe to repeat).
create function server.fail_scan(p_org_id uuid, p_scan_id uuid, p_error text)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  update public.scans
  set status = 'failed', finished_at = now(), score = null,
      error = left(coalesce(p_error, 'This audit failed. Please run it again.'), 500)
  where id = p_scan_id and org_id = p_org_id and status in ('queued', 'running');
  if not found then
    return false;
  end if;

  update public.agent_runs
  set status = 'failed', finished_at = now(), error = coalesce(error, 'Did not finish.')
  where scan_id = p_scan_id and status in ('queued', 'running');
  update public.run_steps
  set status = case when status = 'queued' then 'skipped' else 'failed' end,
      finished_at = now(), updated_at = now()
  where scan_id = p_scan_id and status in ('queued', 'running', 'retrying');
  return true;
end;
$$;

-- ───────────── server.sweep_stuck_runs ─────────────
-- A cron workflow calls this every 10 minutes. It catches what retries can't:
--   * a scan 'queued' for 10+ minutes with no run id: the event never reached the workflow
--   * a scan 'running' with no heartbeat for 20+ minutes: the run died
--   * a fix 'generating' for 10+ minutes (Day 18 only checked this on the next click)
--   * a fix 'approved' for 60+ minutes that never became a PR
-- Returns { "scans": n, "fixes": n }.
create function server.sweep_stuck_runs()
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_scans int := 0;
  v_fixes int := 0;
  r record;
begin
  for r in
    select id, org_id, status from public.scans
    where (status = 'queued' and run_id is null and created_at < now() - interval '10 minutes')
       or (status in ('queued', 'running')
           and coalesce(heartbeat_at, started_at, created_at) < now() - interval '20 minutes')
  loop
    if server.fail_scan(r.org_id, r.id, case when r.status = 'queued'
         then 'This audit never started. Please run it again.'
         else 'This audit stopped unexpectedly. Please run it again.' end) then
      v_scans := v_scans + 1;
    end if;
  end loop;

  with stuck as (
    update public.fix_prs
    set status = 'failed',
        error = case when status = 'generating'
                then 'This fix stopped unexpectedly. Please try again.'
                else 'We could not open the pull request. Please make the fix again.' end
    where (status = 'generating' and created_at < now() - interval '10 minutes')
       or (status = 'approved' and approved_at < now() - interval '60 minutes')
    returning id
  ), steps as (
    update public.run_steps
    set status = case when status = 'queued' then 'skipped' else 'failed' end,
        finished_at = now(), updated_at = now()
    where fix_id in (select id from stuck) and status in ('queued', 'running', 'retrying')
  )
  select count(*) into v_fixes from stuck;

  return jsonb_build_object('scans', v_scans, 'fixes', v_fixes);
end;
$$;

revoke all on all functions in schema server from public, anon, authenticated;
grant execute on all functions in schema server to service_role;
