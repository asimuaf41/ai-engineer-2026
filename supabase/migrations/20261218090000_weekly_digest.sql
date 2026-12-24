-- Shipwright: the weekly email digest (Day 20 level-up). Every Monday each org OWNER gets one email:
-- score now vs last week, what was fixed, the worst open problem, one link to the dashboard.
--
-- What this migration adds:
--   digest_sends     one row per (org, owner, ISO week). The primary key IS the "never two emails" guard:
--                    a second run of the same week finds the row and skips (status 'sent') or re-sends with
--                    the SAME provider idempotency key (status 'sending': the first try died half way).
--   digest_opt_outs  one row per (org, user) who clicked "unsubscribe". Owners in here get no digest.
--   server.digest_orgs         orgs that have at least one owner who still wants the digest
--   server.digest_recipients   the owners of one org who still want it (user ids only; the email
--                              address comes from the auth admin API in server code)
--   server.claim_digest        takes this week's send: 'new' | 'retry' | 'done'
--   server.mark_digest_sent    the send went out (safe to repeat)
--   server.opt_out_digest      the one-click unsubscribe (safe to repeat)
--
-- Rules we keep from Days 13-19:
--   * RLS on every table. These two are server-only: browsers get no grant at all (no policy needed).
--   * server.* is security invoker, search_path '', only service_role may call it, org id checked.

-- ───────────── digest_sends ─────────────

create table public.digest_sends (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  iso_week    text not null check (iso_week ~ '^[0-9]{4}-W[0-9]{2}$'),
  status      text not null default 'sending' check (status in ('sending', 'sent')),
  provider_id text check (char_length(provider_id) <= 200),
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,
  primary key (org_id, user_id, iso_week)
);
create index digest_sends_user_id_idx on public.digest_sends (user_id);

alter table public.digest_sends enable row level security;
revoke all on public.digest_sends from anon, authenticated;

-- ───────────── digest_opt_outs ─────────────

create table public.digest_opt_outs (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index digest_opt_outs_user_id_idx on public.digest_opt_outs (user_id);

alter table public.digest_opt_outs enable row level security;
revoke all on public.digest_opt_outs from anon, authenticated;

-- ───────────── server.digest_orgs ─────────────
-- Orgs with at least one owner who did not opt out. An org with no apps is still listed: the
-- workflow decides "nothing to report" (no email) in code, where the state table lives.
create function server.digest_orgs()
returns setof uuid
language sql stable set search_path = ''
as $$
  select distinct m.org_id
  from public.org_members m
  where m.role = 'owner'
    and not exists (
      select 1 from public.digest_opt_outs o where o.org_id = m.org_id and o.user_id = m.user_id
    )
  order by m.org_id;
$$;

-- ───────────── server.digest_recipients ─────────────
-- The owners of ONE org who still want the digest. Owners only (not admins or members): that is the product decision.
create function server.digest_recipients(p_org_id uuid)
returns setof uuid
language sql stable set search_path = ''
as $$
  select m.user_id
  from public.org_members m
  where m.org_id = p_org_id
    and m.role = 'owner'
    and not exists (
      select 1 from public.digest_opt_outs o where o.org_id = m.org_id and o.user_id = m.user_id
    )
  order by m.user_id;
$$;

-- ───────────── server.claim_digest ─────────────
-- Takes this week's send for one owner. Returns:
--   'new'   -> first time: build and send
--   'retry' -> a row exists but was never marked sent: send again WITH THE SAME idempotency key
--   'done'  -> already sent this week, or the person is no longer an owner / opted out: do nothing
create function server.claim_digest(p_org_id uuid, p_user_id uuid, p_week text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status text;
begin
  if not exists (
    select 1 from public.org_members m
    where m.org_id = p_org_id and m.user_id = p_user_id and m.role = 'owner'
  ) or exists (
    select 1 from public.digest_opt_outs o where o.org_id = p_org_id and o.user_id = p_user_id
  ) then
    return 'done';
  end if;

  insert into public.digest_sends (org_id, user_id, iso_week)
  values (p_org_id, p_user_id, p_week)
  on conflict (org_id, user_id, iso_week) do nothing;
  if found then
    return 'new';
  end if;

  select status into v_status from public.digest_sends
  where org_id = p_org_id and user_id = p_user_id and iso_week = p_week
  for update;
  return case when v_status = 'sent' then 'done' else 'retry' end;
end;
$$;

-- ───────────── server.mark_digest_sent ─────────────
-- Safe to repeat: a second call keeps the first send time.
create function server.mark_digest_sent(p_org_id uuid, p_user_id uuid, p_week text, p_provider_id text)
returns void
language plpgsql set search_path = ''
as $$
begin
  update public.digest_sends
  set status = 'sent',
      sent_at = coalesce(sent_at, now()),
      provider_id = coalesce(provider_id, left(p_provider_id, 200))
  where org_id = p_org_id and user_id = p_user_id and iso_week = p_week;
  if not found then
    raise exception 'no digest claim for this org, user and week';
  end if;
end;
$$;

-- ───────────── server.opt_out_digest ─────────────
-- The one-click unsubscribe. Only a member of the org can be opted out (a forged pair does nothing).
-- Returns true when the person is (now) opted out, false when they are not a member of that org.
create function server.opt_out_digest(p_org_id uuid, p_user_id uuid)
returns boolean
language plpgsql set search_path = ''
as $$
begin
  if not exists (select 1 from public.org_members m where m.org_id = p_org_id and m.user_id = p_user_id) then
    return false;
  end if;
  insert into public.digest_opt_outs (org_id, user_id) values (p_org_id, p_user_id)
  on conflict (org_id, user_id) do nothing;
  return true;
end;
$$;

-- ───────────── grants ─────────────
revoke all on function server.digest_orgs() from public, anon, authenticated;
revoke all on function server.digest_recipients(uuid) from public, anon, authenticated;
revoke all on function server.claim_digest(uuid, uuid, text) from public, anon, authenticated;
revoke all on function server.mark_digest_sent(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function server.opt_out_digest(uuid, uuid) from public, anon, authenticated;
grant execute on function server.digest_orgs() to service_role;
grant execute on function server.digest_recipients(uuid) to service_role;
grant execute on function server.claim_digest(uuid, uuid, text) to service_role;
grant execute on function server.mark_digest_sent(uuid, uuid, text, text) to service_role;
grant execute on function server.opt_out_digest(uuid, uuid) to service_role;
grant select, insert, update on public.digest_sends to service_role;
grant select, insert on public.digest_opt_outs to service_role;
