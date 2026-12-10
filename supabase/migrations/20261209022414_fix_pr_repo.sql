-- Before Shipwright opens a pull request it checks that the app still points at the repo the fix was made from. Nothing recorded that
-- repo, so every new fix now keeps it. The database fills it from the app itself, so no caller can claim another repo.
-- Fixes made before this have no repo name: the server asks the founder to make a new one.
alter table public.fix_prs
  add column repo_full_name text check (repo_full_name ~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$');
-- No column grant for authenticated: only the server reads it.

create function private.set_fix_repo()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  select a.repo_full_name into new.repo_full_name from public.apps a where a.id = new.app_id;
  return new;
end;
$$;

create trigger fix_prs_set_repo before insert on public.fix_prs
  for each row execute function private.set_fix_repo();

create function private.freeze_fix_repo()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.repo_full_name is distinct from old.repo_full_name then
    raise exception 'the repo of a fix never changes' using errcode = 'SWF03';
  end if;
  return new;
end;
$$;

create trigger fix_prs_freeze_repo before update on public.fix_prs
  for each row execute function private.freeze_fix_repo();

-- ───────────── no discard while the pull request is being opened ─────────────
-- Before the server writes to GitHub it claims the fix. A discard in the next minute is refused: otherwise a pull request could appear
-- for a fix the founder was just told is gone. Opening is limited to 30 seconds, so a minute is enough, and a crashed run frees itself.
alter table public.fix_prs add column opening_at timestamptz;

create function server.claim_fix_for_pr(p_org_id uuid, p_fix_id uuid)
returns void
language plpgsql set search_path = ''
as $$
begin
  update public.fix_prs set opening_at = now()
  where id = p_fix_id and org_id = p_org_id and status = 'approved';
  if not found then
    raise exception 'fix % is not an approved fix of this org', p_fix_id;
  end if;
end;
$$;
revoke all on function server.claim_fix_for_pr(uuid, uuid) from public, anon, authenticated;
grant execute on function server.claim_fix_for_pr(uuid, uuid) to service_role;

create or replace function server.discard_fix(p_org_id uuid, p_fix_id uuid, p_user_id uuid)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_fix public.fix_prs%rowtype;
begin
  if not private.is_org_admin(p_org_id, p_user_id) then
    raise exception 'only owners and admins can discard a fix' using errcode = '42501';
  end if;
  -- The row lock makes a discard and a claim happen one after the other.
  select * into v_fix from public.fix_prs where id = p_fix_id and org_id = p_org_id for update;
  if v_fix.status = 'approved' and v_fix.opening_at > now() - interval '60 seconds' then
    raise exception 'the pull request is being opened' using errcode = 'SWF04';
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
