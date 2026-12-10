-- Shipwright Day 18: fix pull requests, with a human approval step.
--
-- What this migration adds:
--   fix_prs   (Day 13 table) + everything a fix needs: the app, the method (template | agent),
--             the commit it was made from (base_sha), the edits, the diff the founder reviews,
--             a SHA-256 of that diff, a plain-English note, risk, fix checks, cost (server only),
--             PR times. New statuses: generating -> awaiting_approval -> approved -> opened ->
--             merged | closed, plus failed, stale, discarded.
--   One ACTIVE fix per finding (the database refuses a second one).
--   The patch is FROZEN once it is shown to a human: nobody (not even the server) can change the
--   edits, diff or hash after 'generating'. Approval is for exactly the diff the founder saw.
--   server.start_fix / save_fix_draft / fail_fix / approve_fix / mark_fix_opened /
--          set_fix_pr_state / discard_fix     the only way the backend moves a fix
--   server.finish_scan                        replaced: rule findings in 'fixing' auto-close too
--
-- Rules we keep from Days 13-17:
--   * org_id on every row, RLS on every table, server.* is security invoker, search_path '',
--     only service_role may call it, every function checks the org id
--   * "fixed" is set only by a re-scan that no longer sees the problem, never by a click or a merge
--   * approve / discard check the user's role INSIDE the database too (defence in depth)

-- ───────────── fix_prs: the new columns ─────────────

alter table public.fix_prs
  add column app_id         uuid references public.apps (id) on delete cascade,
  add column method         text not null default 'template' check (method in ('template', 'agent')),
  add column base_sha       text check (base_sha ~ '^[0-9a-f]{40}$'),
  add column edits          jsonb check (edits is null or (jsonb_typeof(edits) = 'array'
                                         and jsonb_array_length(edits) between 1 and 4)),
  add column diff           text check (char_length(diff) <= 200000),
  add column patch_sha256   text check (patch_sha256 ~ '^[0-9a-f]{64}$'),
  add column files_changed  int check (files_changed between 1 and 4),
  add column lines_added    int check (lines_added >= 0),
  add column lines_removed  int check (lines_removed >= 0),
  add column note           jsonb not null default '{}'::jsonb
                            check (pg_column_size(note) <= 16384),   -- plain-English parts
  add column risk           text check (risk in ('low', 'medium', 'high')),
  add column checks         jsonb not null default '{}'::jsonb
                            check (pg_column_size(checks) <= 8192),  -- applies / parses / rule_rerun / flags
  add column error          text check (char_length(error) <= 500), -- plain English, safe to show
  add column created_by     uuid references auth.users (id) on delete set null,
  -- server-only columns (no grant to authenticated):
  add column model          text,
  add column prompt_version text,                                    -- e.g. 'fix@1' (Day 22 evals)
  add column input_tokens   int not null default 0,
  add column output_tokens  int not null default 0,
  add column cost_usd       numeric(10, 4) not null default 0,
  -- times
  add column opened_at      timestamptz,
  add column merged_at      timestamptz,
  add column closed_at      timestamptz,
  add column pr_checked_at  timestamptz,
  add column updated_at     timestamptz not null default now();

update public.fix_prs f set app_id = fi.app_id
from public.findings fi where fi.id = f.finding_id and f.app_id is null;
alter table public.fix_prs alter column app_id set not null;
create index fix_prs_app_id_idx on public.fix_prs (app_id);

-- New status list. Day 13's 'draft' becomes 'generating'.
alter table public.fix_prs drop constraint fix_prs_status_check;
update public.fix_prs set status = 'failed' where status in ('draft', 'awaiting_approval') and diff is null;
alter table public.fix_prs alter column status set default 'generating';
alter table public.fix_prs
  add constraint fix_prs_status_check check (status in (
    'generating', 'awaiting_approval', 'approved', 'opened', 'merged', 'closed',
    'failed', 'stale', 'discarded')),
  -- Nothing reaches a human without a full patch.
  add constraint fix_prs_patch_ready check (
    status in ('generating', 'failed')
    or (base_sha is not null and edits is not null and diff is not null and patch_sha256 is not null)),
  -- Nothing reaches GitHub without an approval.
  add constraint fix_prs_approved_first check (
    status not in ('approved', 'opened', 'merged', 'closed') or approved_at is not null),
  -- Shipwright only ever pushes to its own branches.
  add constraint fix_prs_branch_ours check (branch is null or branch ~ '^shipwright/fix-[a-z0-9-]{4,60}$'),
  add constraint fix_prs_pr_number_positive check (pr_number is null or pr_number > 0);

-- One active fix per finding: double clicks, two tabs and retries can't make two PRs.
create unique index fix_prs_one_active_per_finding on public.fix_prs (finding_id)
  where status in ('generating', 'awaiting_approval', 'approved', 'opened');

-- ───────────── the frozen patch ─────────────
-- Once a fix leaves 'generating', its patch can never change. Not from the browser, not from
-- the server, not from a bug. If the fix must change, discard it and make a new one.
create function private.freeze_fix_patch()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status <> 'generating'
     and (new.edits is distinct from old.edits or new.diff is distinct from old.diff
          or new.patch_sha256 is distinct from old.patch_sha256
          or new.base_sha is distinct from old.base_sha
          or new.finding_id is distinct from old.finding_id
          or new.app_id is distinct from old.app_id) then
    raise exception 'this fix was already shown for review; make a new fix instead'
      using errcode = 'SWF03';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger fix_prs_freeze_patch before update on public.fix_prs
  for each row execute function private.freeze_fix_patch();

-- ───────────── grants: members read the fix, the server keeps the money ─────────────

revoke all on public.fix_prs from anon, authenticated;
grant select (id, org_id, app_id, finding_id, status, method, base_sha, edits, diff, patch_sha256,
              files_changed, lines_added, lines_removed, note, risk, checks, error, branch,
              pr_number, pr_url, approved_by, approved_at, created_by, created_at, opened_at,
              merged_at, closed_at, pr_checked_at, updated_at)
  on public.fix_prs to authenticated;
-- (RLS policy "members read fix prs" from Day 13 still decides WHICH rows.)

-- ───────────── helper: is this user an owner/admin of the org? ─────────────
create function private.is_org_admin(p_org_id uuid, p_user_id uuid)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from public.org_members m
                 where m.org_id = p_org_id and m.user_id = p_user_id and m.role in ('owner', 'admin'))
$$;
revoke all on function private.is_org_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function private.is_org_admin(uuid, uuid) to service_role;

-- ───────────── server.start_fix ─────────────
-- Starts a fix for one open or proven finding. Admins only (a fix can cost AI money).
-- SQLSTATE 'SWF01' = a fix for this finding is already active (the UI shows the existing one).
-- Fixes stuck in 'generating' for 10+ minutes are failed first.
create function server.start_fix(
  p_org_id     uuid,
  p_finding_id uuid,
  p_method     text,
  p_user_id    uuid
)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_app    uuid;
  v_status text;
  v_fix    uuid;
begin
  if not private.is_org_admin(p_org_id, p_user_id) then
    raise exception 'only owners and admins can start a fix' using errcode = '42501';
  end if;

  select app_id, status into v_app, v_status from public.findings
  where id = p_finding_id and org_id = p_org_id;
  if v_app is null then
    raise exception 'finding % is not a finding of this org', p_finding_id;
  end if;
  if v_status not in ('open', 'proven') then
    raise exception 'only open or proven findings can be fixed (this one is %)', v_status;
  end if;

  update public.fix_prs
  set status = 'failed', error = 'This fix stopped unexpectedly. Please try again.'
  where finding_id = p_finding_id and org_id = p_org_id
    and status = 'generating' and created_at < now() - interval '10 minutes';

  begin
    insert into public.fix_prs (org_id, app_id, finding_id, method, status, created_by)
    values (p_org_id, v_app, p_finding_id, p_method, 'generating', p_user_id)
    returning id into v_fix;
  exception when unique_violation then
    raise exception 'a fix for this finding is already in progress' using errcode = 'SWF01';
  end;

  return v_fix;
end;
$$;

-- ───────────── server.save_fix_draft ─────────────
-- Saves the finished patch and shows it for review. The DATABASE computes the hash from the
-- diff, so the hash always matches what the founder sees. Returns that hash.
-- p_draft keys: base_sha, edits, diff, files_changed, lines_added, lines_removed, note, risk,
--               checks, model, prompt_version, input_tokens, output_tokens, cost_usd
create function server.save_fix_draft(p_org_id uuid, p_fix_id uuid, p_draft jsonb)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_hash text;
begin
  v_hash := encode(pg_catalog.sha256(convert_to(p_draft ->> 'diff', 'utf8')), 'hex');

  update public.fix_prs
  set status         = 'awaiting_approval',
      base_sha       = p_draft ->> 'base_sha',
      edits          = p_draft -> 'edits',
      diff           = p_draft ->> 'diff',
      patch_sha256   = v_hash,
      files_changed  = (p_draft ->> 'files_changed')::int,
      lines_added    = (p_draft ->> 'lines_added')::int,
      lines_removed  = (p_draft ->> 'lines_removed')::int,
      note           = coalesce(p_draft -> 'note', '{}'::jsonb),
      risk           = p_draft ->> 'risk',
      checks         = coalesce(p_draft -> 'checks', '{}'::jsonb),
      model          = p_draft ->> 'model',
      prompt_version = p_draft ->> 'prompt_version',
      input_tokens   = coalesce((p_draft ->> 'input_tokens')::int, 0),
      output_tokens  = coalesce((p_draft ->> 'output_tokens')::int, 0),
      cost_usd       = coalesce((p_draft ->> 'cost_usd')::numeric, 0),
      error          = null
  where id = p_fix_id and org_id = p_org_id and status = 'generating';
  if not found then
    raise exception 'fix % is not a generating fix of this org', p_fix_id;
  end if;

  return v_hash;
end;
$$;

-- ───────────── server.fail_fix ─────────────
-- 'failed' (something broke) or 'stale' (the code changed on GitHub since the fix was made).
create function server.fail_fix(p_org_id uuid, p_fix_id uuid, p_error text, p_status text default 'failed')
returns void
language plpgsql set search_path = ''
as $$
begin
  if p_status not in ('failed', 'stale') then
    raise exception 'fail status must be failed or stale';
  end if;
  update public.fix_prs set status = p_status, error = left(p_error, 500)
  where id = p_fix_id and org_id = p_org_id
    and status in ('generating', 'awaiting_approval', 'approved');
  if not found then
    raise exception 'fix % cannot fail from its current status', p_fix_id;
  end if;
end;
$$;

-- ───────────── server.approve_fix ─────────────
-- The human approval step. The founder approves EXACTLY the diff they saw: the hash from the
-- page must match the stored hash. SQLSTATE 'SWF02' = the fix changed, review it again.
create function server.approve_fix(p_org_id uuid, p_fix_id uuid, p_user_id uuid, p_patch_sha256 text)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_fix public.fix_prs%rowtype;
begin
  if not private.is_org_admin(p_org_id, p_user_id) then
    raise exception 'only owners and admins can approve a fix' using errcode = '42501';
  end if;

  select * into v_fix from public.fix_prs
  where id = p_fix_id and org_id = p_org_id for update;
  if v_fix.id is null or v_fix.status <> 'awaiting_approval' then
    raise exception 'fix % is not waiting for approval', p_fix_id;
  end if;
  if v_fix.patch_sha256 is distinct from p_patch_sha256 then
    raise exception 'this fix changed since you opened it; please review it again'
      using errcode = 'SWF02';
  end if;

  update public.fix_prs set status = 'approved', approved_by = p_user_id, approved_at = now()
  where id = p_fix_id;

  insert into public.audit_log (org_id, actor_id, action, target_type, target_id, meta)
  values (p_org_id, p_user_id, 'fix_pr.approved', 'fix_pr', p_fix_id::text,
          jsonb_build_object('finding_id', v_fix.finding_id, 'patch_sha256', v_fix.patch_sha256,
                             'base_sha', v_fix.base_sha));
end;
$$;

-- ───────────── server.mark_fix_opened ─────────────
-- Records the PR after GitHub created it. The finding moves to 'fixing'.
-- Calling it again with the same PR is fine (a retry after a timeout).
create function server.mark_fix_opened(
  p_org_id uuid, p_fix_id uuid, p_branch text, p_pr_number int, p_pr_url text)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_fix public.fix_prs%rowtype;
begin
  select * into v_fix from public.fix_prs where id = p_fix_id and org_id = p_org_id for update;
  if v_fix.id is null then
    raise exception 'fix % is not a fix of this org', p_fix_id;
  end if;
  if v_fix.status = 'opened' and v_fix.pr_number = p_pr_number then
    return;                                        -- same PR again: nothing to do
  end if;
  if v_fix.status <> 'approved' then
    raise exception 'only an approved fix can become a pull request (this one is %)', v_fix.status;
  end if;

  update public.fix_prs
  set status = 'opened', branch = p_branch, pr_number = p_pr_number, pr_url = p_pr_url,
      opened_at = now(), pr_checked_at = now()
  where id = p_fix_id;

  update public.findings set status = 'fixing'
  where id = v_fix.finding_id and org_id = p_org_id and status in ('open', 'proven');

  insert into public.usage_events (org_id, kind, quantity, cost_usd, meta)
  values (p_org_id, 'fix_pr', 1, v_fix.cost_usd,
          jsonb_build_object('fix_id', p_fix_id, 'method', v_fix.method));

  insert into public.audit_log (org_id, actor_id, action, target_type, target_id, meta)
  values (p_org_id, v_fix.approved_by, 'fix_pr.opened', 'fix_pr', p_fix_id::text,
          jsonb_build_object('pr_number', p_pr_number, 'branch', p_branch));
end;
$$;

-- ───────────── server.set_fix_pr_state ─────────────
-- What GitHub says about the PR now: 'opened' (still open), 'merged' or 'closed' (not merged).
--   merged  -> the finding STAYS 'fixing' until the next audit no longer sees it
--   closed  -> the finding goes back to 'proven' (if it had live proof) or 'open'
create function server.set_fix_pr_state(p_org_id uuid, p_fix_id uuid, p_state text)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_fix public.fix_prs%rowtype;
begin
  if p_state not in ('opened', 'merged', 'closed') then
    raise exception 'state must be opened, merged or closed';
  end if;
  select * into v_fix from public.fix_prs where id = p_fix_id and org_id = p_org_id for update;
  if v_fix.id is null or v_fix.status not in ('opened', 'merged', 'closed') then
    raise exception 'fix % has no pull request', p_fix_id;
  end if;

  if p_state = 'opened' or v_fix.status = p_state then
    update public.fix_prs set pr_checked_at = now() where id = p_fix_id;
    return;
  end if;
  if v_fix.status <> 'opened' then
    raise exception 'a % pull request cannot become %', v_fix.status, p_state;
  end if;

  update public.fix_prs
  set status = p_state, pr_checked_at = now(),
      merged_at = case when p_state = 'merged' then now() else merged_at end,
      closed_at = case when p_state = 'closed' then now() else closed_at end
  where id = p_fix_id;

  if p_state = 'closed' then
    update public.findings
    set status = case when proven_at is not null then 'proven' else 'open' end
    where id = v_fix.finding_id and org_id = p_org_id and status = 'fixing';
  end if;
end;
$$;

-- ───────────── server.discard_fix ─────────────
-- The founder says "no thanks" to a fix that is not on GitHub yet.
create function server.discard_fix(p_org_id uuid, p_fix_id uuid, p_user_id uuid)
returns void
language plpgsql set search_path = ''
as $$
begin
  if not private.is_org_admin(p_org_id, p_user_id) then
    raise exception 'only owners and admins can discard a fix' using errcode = '42501';
  end if;
  update public.fix_prs set status = 'discarded'
  where id = p_fix_id and org_id = p_org_id
    and status in ('awaiting_approval', 'approved', 'failed', 'stale');
  if not found then
    raise exception 'fix % cannot be discarded now (only before it is on GitHub)', p_fix_id;
  end if;
  insert into public.audit_log (org_id, actor_id, action, target_type, target_id)
  values (p_org_id, p_user_id, 'fix_pr.discarded', 'fix_pr', p_fix_id::text);
end;
$$;

-- ───────────── server.finish_scan (replaced) ─────────────
-- Same as Day 17, one change: RULE findings in 'fixing' (a fix PR is open or merged) also
-- auto-close when the scan no longer sees them. That is how a merged fix becomes 'fixed'.
create or replace function server.finish_scan(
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
      and status in ('open', 'proven', 'fixing')
      and last_seen_scan_id is distinct from p_scan_id;

    update public.findings
    set missed_scans = missed_scans + 1
    where app_id = v_app and org_id = p_org_id and detector in ('agent', 'live')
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
