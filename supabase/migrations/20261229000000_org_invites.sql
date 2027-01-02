-- Team invites: an owner or admin invites a teammate by email. The link works once, for 7 days, and only for that email.
--
-- Who may do what:
--   * owners and admins read their workspace's invites and create them (as themselves, RLS below);
--   * nobody can read token_hash from the browser (column grant). Only its sha256 is stored, never the link's token;
--   * joining, cancelling, removing a member and listing emails happen in `server` functions, which only our server
--     (service_role) can call. Each one checks the person it is acting for again.

-- The organizations where the signed-in user has one of these roles.
create function private.user_org_ids_with_role(roles text[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.org_id from public.org_members m where m.user_id = (select auth.uid()) and m.role = any (roles);
$$;

revoke all on function private.user_org_ids_with_role(text[]) from public, anon, authenticated;
grant execute on function private.user_org_ids_with_role(text[]) to authenticated;

create table public.org_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  role text not null check (role in ('admin', 'member')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.org_invites enable row level security;
create index org_invites_org_idx on public.org_invites (org_id, created_at desc);
-- One open (not yet used) invite per workspace and email.
create unique index org_invites_open_idx on public.org_invites (org_id, email) where accepted_at is null;

create policy org_invites_select on public.org_invites for select to authenticated
  using (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
create policy org_invites_insert on public.org_invites for insert to authenticated
  with check (
    org_id in (select private.user_org_ids_with_role(array['owner', 'admin']))
    and created_by = (select auth.uid())
  );

revoke all on public.org_invites from anon, authenticated;
-- Every column EXCEPT token_hash.
grant select (id, org_id, email, role, created_by, expires_at, accepted_at, accepted_by, created_at) on public.org_invites to authenticated;
-- The browser may not choose when an invite expires or say that it was used.
grant insert (org_id, email, role, token_hash, created_by) on public.org_invites to authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Server functions
-- ---------------------------------------------------------------------------------------------------------------------

-- Look at (p_accept false) or use (p_accept true) an invite. The row is locked while it is used, so two clicks can't both
-- succeed. The workspace is only named to the invited email.
-- outcome: ok | accepted | already_member | not_found | wrong_email | used | expired
create function server.use_invite(p_token_hash text, p_user_id uuid, p_accept boolean)
returns table (outcome text, workspace_id uuid, workspace_name text, workspace_slug text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.org_invites%rowtype;
  v_email  text;
  v_name   text;
  v_slug   text;
begin
  if p_accept then
    select * into v_invite from public.org_invites i where i.token_hash = p_token_hash for update;
  else
    select * into v_invite from public.org_invites i where i.token_hash = p_token_hash;
  end if;
  if v_invite.id is null then
    return query select 'not_found'::text, null::uuid, null::text, null::text;
    return;
  end if;

  -- Only a confirmed address counts.
  select lower(u.email) into v_email from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null;
  if v_email is distinct from v_invite.email then
    return query select 'wrong_email'::text, null::uuid, null::text, null::text;
    return;
  end if;

  select o.name, o.slug into v_name, v_slug from public.orgs o where o.id = v_invite.org_id;

  if v_invite.accepted_at is not null then
    return query select 'used'::text, v_invite.org_id, v_name, v_slug;
    return;
  end if;
  if v_invite.expires_at <= now() then
    return query select 'expired'::text, v_invite.org_id, v_name, v_slug;
    return;
  end if;
  -- The person who sent it must still be allowed to invite.
  if not exists (
    select 1 from public.org_members m
    where m.org_id = v_invite.org_id and m.user_id = v_invite.created_by and m.role in ('owner', 'admin')
  ) then
    return query select 'not_found'::text, null::uuid, null::text, null::text;
    return;
  end if;

  if exists (select 1 from public.org_members m where m.org_id = v_invite.org_id and m.user_id = p_user_id) then
    -- Their role stays as it is.
    if p_accept then
      update public.org_invites set accepted_at = now(), accepted_by = p_user_id where id = v_invite.id;
    end if;
    return query select 'already_member'::text, v_invite.org_id, v_name, v_slug;
    return;
  end if;

  if not p_accept then
    return query select 'ok'::text, v_invite.org_id, v_name, v_slug;
    return;
  end if;

  insert into public.org_members (org_id, user_id, role) values (v_invite.org_id, p_user_id, v_invite.role);
  update public.org_invites set accepted_at = now(), accepted_by = p_user_id where id = v_invite.id;
  insert into public.audit_log (org_id, actor_id, action, target_type, target_id, meta)
  values (v_invite.org_id, p_user_id, 'org.invite_accepted', 'org_invite', v_invite.id::text, jsonb_build_object('role', v_invite.role));
  return query select 'accepted'::text, v_invite.org_id, v_name, v_slug;
end;
$$;

-- Before a new invite: drop the older open one for the same email, so "invite again" works. outcome: ok | member | denied
create function server.replace_invite(p_org_id uuid, p_email text, p_actor uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.org_members m where m.org_id = p_org_id and m.user_id = p_actor and m.role in ('owner', 'admin')) then
    return 'denied';
  end if;
  if exists (
    select 1 from public.org_members m join auth.users u on u.id = m.user_id
    where m.org_id = p_org_id and lower(u.email) = p_email
  ) then
    return 'member';
  end if;
  delete from public.org_invites i where i.org_id = p_org_id and i.email = p_email and i.accepted_at is null;
  return 'ok';
end;
$$;

create function server.cancel_invite(p_org_id uuid, p_invite_id uuid, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.org_members m where m.org_id = p_org_id and m.user_id = p_actor and m.role in ('owner', 'admin')) then
    return false;
  end if;
  delete from public.org_invites i where i.id = p_invite_id and i.org_id = p_org_id and i.accepted_at is null;
  if not found then
    return false;
  end if;
  insert into public.audit_log (org_id, actor_id, action, target_type, target_id)
  values (p_org_id, p_actor, 'org.invite_cancelled', 'org_invite', p_invite_id::text);
  return true;
end;
$$;

-- Members with their email, for anyone in the workspace. (The app can't read auth.users itself.)
create function server.list_members(p_org_id uuid, p_actor uuid)
returns table (user_id uuid, email text, role text, joined_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, u.email::text, m.role, m.created_at
  from public.org_members m
  join auth.users u on u.id = m.user_id
  where m.org_id = p_org_id
    and exists (select 1 from public.org_members me where me.org_id = p_org_id and me.user_id = p_actor)
  order by m.created_at;
$$;

-- Owners only. An owner can't be removed, and nobody removes themselves. outcome: removed | denied | not_found
create function server.remove_member(p_org_id uuid, p_user_id uuid, p_actor uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role  text;
  v_email text;
begin
  if not exists (select 1 from public.org_members m where m.org_id = p_org_id and m.user_id = p_actor and m.role = 'owner') then
    return 'denied';
  end if;
  select m.role into v_role from public.org_members m where m.org_id = p_org_id and m.user_id = p_user_id for update;
  if v_role is null then
    return 'not_found';
  end if;
  if v_role = 'owner' or p_user_id = p_actor then
    return 'denied';
  end if;
  delete from public.org_members m where m.org_id = p_org_id and m.user_id = p_user_id;
  -- An old link must not bring them back, and links they sent stop existing.
  select lower(u.email) into v_email from auth.users u where u.id = p_user_id;
  delete from public.org_invites i
  where i.org_id = p_org_id and i.accepted_at is null and (i.email = v_email or i.created_by = p_user_id);
  insert into public.audit_log (org_id, actor_id, action, target_type, target_id, meta)
  values (p_org_id, p_actor, 'org.member_removed', 'user', p_user_id::text, jsonb_build_object('role', v_role));
  return 'removed';
end;
$$;

-- The app's server calls these as service_role. Nobody else may.
revoke all on all functions in schema server from public, anon, authenticated;
grant execute on all functions in schema server to service_role;
