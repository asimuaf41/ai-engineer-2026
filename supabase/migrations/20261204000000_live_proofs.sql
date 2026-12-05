-- Shipwright Day 17: proof, not guesses.
--
-- What this migration adds:
--   apps       + the PUBLIC Supabase key (publishable or legacy anon), live checks on/off,
--                a site verification token and the time the site was verified
--   evidence   + check_id (which live check) and result (proven | not_reproduced | inconclusive),
--                max 8 KB of data per row (proof is a summary, never a data dump)
--   findings   + detector 'live' (found only by a live check, e.g. a table made in the dashboard),
--                + proven_at
--   scans      + live_status (skipped | ran | failed)
--   server.save_proof / set_live_status    the only way the backend writes live proof
--   server.finish_scan                     replaced: live findings are treated like agent findings
--
-- v2 (4 Dec 2026), after a review found gaps in v1:
--   * the public key is an ALLOWLIST now (sb_publishable_... or a legacy anon JWT, nothing else),
--     so " sb_secret_...", a quoted key or an sbp_ access token are refused too
--   * changing the Supabase project clears the key and switches live checks off
--   * an 'inconclusive' re-run never overwrites an earlier 'proven' result
--   * dismissing or reopening a finding clears proven_at (old proof is history, not current)
--
-- Rules we keep from Days 13-16:
--   * org_id on every row, RLS on every table, server.* is security invoker, search_path '',
--     only service_role may call it, every function checks the org id
--   * only deterministic RULE findings auto-close

-- ───────────── helper: which role is inside a legacy Supabase JWT key? ─────────────
-- Returns 'anon', 'service_role', ... or null if the text is not a JWT.
-- Pure function, used by a CHECK so a service key can never be saved as "the public key".
create function private.jwt_key_role(p_key text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare
  v_part text := split_part(p_key, '.', 2);
begin
  if v_part = '' then
    return null;
  end if;
  v_part := translate(v_part, '-_', '+/');
  v_part := v_part || repeat('=', (4 - length(v_part) % 4) % 4);
  return convert_from(decode(v_part, 'base64'), 'utf8')::jsonb ->> 'role';
exception when others then
  return null;
end;
$$;
grant execute on function private.jwt_key_role(text) to authenticated, service_role;

-- ───────────── apps: live check settings ─────────────

alter table public.apps
  add column supabase_publishable_key text
    -- Allowlist, not a blocklist: only the two kinds of PUBLIC key Supabase has.
    constraint apps_public_key_only check (
      supabase_publishable_key is null
      or supabase_publishable_key ~ '^sb_publishable_[A-Za-z0-9_-]{10,200}$'
      or (supabase_publishable_key ~ '^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
          and char_length(supabase_publishable_key) <= 600
          and private.jwt_key_role(supabase_publishable_key) = 'anon')),
  add column live_checks_enabled boolean not null default false,
  add column site_verify_token   text not null default replace(gen_random_uuid()::text, '-', ''),
  add column site_verified_at    timestamptz;

-- A founder may edit the URL, but only the server can say "this site is verified".
-- Changing the URL always removes the verification (so nobody can verify their own
-- site, then point Shipwright at someone else's).
create function private.guard_site_verification()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.site_verified_at := null;
      new.site_verify_token := replace(gen_random_uuid()::text, '-', '');
    else
      new.site_verified_at := old.site_verified_at;
      new.site_verify_token := old.site_verify_token;
    end if;
  end if;
  if tg_op = 'UPDATE' and new.production_url is distinct from old.production_url then
    new.site_verified_at := null;
  end if;
  -- A key belongs to ONE Supabase project. New (or no) project = old key gone, checks off.
  if tg_op = 'UPDATE' and new.supabase_project_ref is distinct from old.supabase_project_ref then
    new.supabase_publishable_key := null;
    new.live_checks_enabled := false;
  end if;
  return new;
end;
$$;

create trigger apps_guard_site_verification
  before insert or update on public.apps
  for each row execute function private.guard_site_verification();

-- ───────────── evidence: one row per live check, with a result ─────────────

alter table public.evidence
  add column check_id text check (check_id ~ '^[a-z][a-z_]{2,39}$'),
  add column result   text check (result in ('proven', 'not_reproduced', 'inconclusive')),
  add constraint evidence_live_has_result
    check (kind = 'static' or (check_id is not null and result is not null)),
  add constraint evidence_data_small check (pg_column_size(data) <= 8192);

create unique index evidence_one_row_per_check on public.evidence (finding_id, check_id)
  where check_id is not null;

-- ───────────── findings: live detector + proven_at ─────────────

alter table public.findings drop constraint findings_detector_check;
alter table public.findings
  add constraint findings_detector_check check (detector in ('rule', 'agent', 'live')),
  add column proven_at timestamptz;

-- Dismiss or reopen = start fresh: the old proof stays as history, but proven_at is cleared.
-- (The badge reads findings.status; status 'proven' only comes back through save_proof.)
create function private.clear_proof_on_dismiss()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status is distinct from old.status
     and (new.status = 'dismissed' or old.status = 'dismissed') then
    new.proven_at := null;
  end if;
  return new;
end;
$$;

create trigger findings_clear_proof_on_dismiss
  before update of status on public.findings
  for each row execute function private.clear_proof_on_dismiss();

-- ───────────── scans: did live checks run? ─────────────

alter table public.scans
  add column live_status text not null default 'skipped'
    check (live_status in ('skipped', 'ran', 'failed'));

-- ───────────── server.save_proof ─────────────
-- Saves (or replaces) the result of ONE live check for ONE finding, then moves the status:
--   proven          open   -> proven
--   not_reproduced  proven -> open, only if no other check still proves it
--   inconclusive    no change, and it never overwrites an earlier 'proven' row of the same check
--                   (a timeout today doesn't erase yesterday's proof)
-- dismissed / fixing / fixed never change here (the founder's choice wins).
-- Returns the finding's status after the change.
create function server.save_proof(
  p_org_id     uuid,
  p_finding_id uuid,
  p_check_id   text,
  p_kind       text,
  p_result     text,
  p_summary    text,
  p_data       jsonb default '{}'::jsonb
)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status text;
begin
  if p_kind = 'static' then
    raise exception 'save_proof is for live checks; static evidence comes from save_findings';
  end if;

  select status into v_status from public.findings
  where id = p_finding_id and org_id = p_org_id
  for update;
  if v_status is null then
    raise exception 'finding % is not a finding of this org', p_finding_id;
  end if;

  insert into public.evidence (org_id, finding_id, kind, check_id, result, summary, data, captured_at)
  values (p_org_id, p_finding_id, p_kind, p_check_id, p_result, left(p_summary, 500),
          coalesce(p_data, '{}'::jsonb), now())
  on conflict (finding_id, check_id) where check_id is not null do update
    set kind = excluded.kind, result = excluded.result, summary = excluded.summary,
        data = excluded.data, captured_at = excluded.captured_at
    where not (public.evidence.result = 'proven' and excluded.result = 'inconclusive');

  if p_result = 'proven' and v_status = 'open' then
    update public.findings set status = 'proven', proven_at = now(), updated_at = now()
    where id = p_finding_id;
    v_status := 'proven';
  elsif p_result = 'not_reproduced' and v_status = 'proven'
        and not exists (select 1 from public.evidence
                        where finding_id = p_finding_id and result = 'proven') then
    update public.findings set status = 'open', proven_at = null, updated_at = now()
    where id = p_finding_id;
    v_status := 'open';
  end if;

  return v_status;
end;
$$;

create function server.set_live_status(p_org_id uuid, p_scan_id uuid, p_status text)
returns void
language sql set search_path = ''
as $$
  update public.scans set live_status = p_status
  where id = p_scan_id and org_id = p_org_id;
$$;

-- ───────────── server.finish_scan (replaced) ─────────────
-- Same as Day 16, one change: findings from AGENTS and LIVE checks that were not seen
-- get missed_scans + 1. Only RULE findings auto-close.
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
      and status in ('open', 'proven')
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
