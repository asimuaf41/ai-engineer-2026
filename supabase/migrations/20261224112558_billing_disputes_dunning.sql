-- Day 21 challenges. Older migrations are not edited.
--   1. Disputes: a Fix Pack is paused ('disputed') while the bank decides, then restored or refunded.
--   2. "Payment failed" emails: a claim per subscription, period, step and person, so each goes out once.

-- ───────────── disputed ─────────────
-- Access needs no change: private.app_paid_plan asks for status 'active', and the sweeper only expires 'active' packs.
alter table public.entitlements drop constraint entitlements_status_check;
alter table public.entitlements add constraint entitlements_status_check
  check (status in ('active', 'past_due', 'canceled', 'expired', 'refunded', 'disputed'));

-- p_state: what Stripe says about the dispute NOW ('open', 'won' or 'lost'), so the order of the events does not matter.
-- Returns 'disputed' | 'restored' | 'expired' | 'refunded' | 'unchanged' | 'missing' (no Fix Pack for this payment).
create function server.set_dispute_state(p_org_id uuid, p_provider text, p_source_ref text, p_state text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_row public.entitlements%rowtype;
  v_new text;
begin
  if p_state not in ('open', 'won', 'lost') then
    raise exception 'dispute state must be open, won or lost';
  end if;
  select * into v_row from public.entitlements
  where org_id = p_org_id and provider = p_provider and source_ref = p_source_ref and kind = 'fix_pack'
  for update;
  if v_row.id is null then
    return 'missing';
  end if;

  v_new := case
    when v_row.status = 'refunded' then null                 -- final
    when p_state = 'lost' then 'refunded'
    when p_state = 'open' and v_row.status = 'active' then 'disputed'
    when p_state = 'won' and v_row.status = 'disputed' then
      case when v_row.ends_at is not null and v_row.ends_at <= now() then 'expired' else 'active' end
  end;
  if v_new is null then
    return 'unchanged';
  end if;

  update public.entitlements set status = v_new, updated_at = now() where id = v_row.id;
  insert into public.audit_log (org_id, action, target_type, target_id, meta)
  values (p_org_id, 'billing.dispute_' || p_state, 'app', v_row.app_id::text,
          jsonb_build_object('from', v_row.status, 'to', v_new));
  return case v_new when 'active' then 'restored' else v_new end;
end;
$$;

-- ───────────── dunning emails ─────────────
create table public.dunning_sends (
  org_id           uuid not null references public.orgs (id) on delete cascade,
  subscription_ref text not null check (char_length(subscription_ref) between 3 and 255),
  period_end       timestamptz not null,
  step             int not null check (step in (1, 2)),
  user_id          uuid not null references auth.users (id) on delete cascade,
  status           text not null default 'sending' check (status in ('sending', 'sent')),
  provider_id      text check (char_length(provider_id) <= 255),
  created_at       timestamptz not null default now(),
  sent_at          timestamptz,
  primary key (subscription_ref, period_end, step, user_id)
);
create index dunning_sends_org_idx on public.dunning_sends (org_id);
-- Server only: RLS with no policy, and no grants for the browser.
alter table public.dunning_sends enable row level security;
revoke all on public.dunning_sends from anon, authenticated;
grant select, insert, update on public.dunning_sends to service_role;

-- What the email is about, read at SEND time. null = no such subscription in this org.
create function server.dunning_target(p_org_id uuid, p_subscription_ref text)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'appId', a.id, 'appName', a.name, 'orgName', o.name, 'orgSlug', o.slug,
    'status', e.status, 'endsAt', e.ends_at,
    'userIds', coalesce((select jsonb_agg(m.user_id order by m.user_id) from public.org_members m
                         where m.org_id = e.org_id and m.role in ('owner', 'admin')), '[]'::jsonb))
  from public.entitlements e
  join public.apps a on a.id = e.app_id
  join public.orgs o on o.id = e.org_id
  where e.org_id = p_org_id and e.source_ref = p_subscription_ref and e.kind = 'guardian'
$$;

-- 'new' | 'retry' | 'done' | 'stale' (half-finished 20+ hours ago: the provider has forgotten the key, so never send again).
create function server.claim_dunning(p_org_id uuid, p_subscription_ref text, p_period_end timestamptz, p_step int, p_user_id uuid)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status  text;
  v_created timestamptz;
begin
  if not exists (select 1 from public.org_members m
                 where m.org_id = p_org_id and m.user_id = p_user_id and m.role in ('owner', 'admin'))
     or not exists (select 1 from public.entitlements e
                    where e.org_id = p_org_id and e.source_ref = p_subscription_ref and e.kind = 'guardian') then
    return 'done';
  end if;

  insert into public.dunning_sends (org_id, subscription_ref, period_end, step, user_id)
  values (p_org_id, p_subscription_ref, p_period_end, p_step, p_user_id)
  on conflict do nothing;
  if found then
    return 'new';
  end if;

  select status, created_at into v_status, v_created from public.dunning_sends
  where subscription_ref = p_subscription_ref and period_end = p_period_end and step = p_step and user_id = p_user_id
  for update;
  if v_status = 'sent' then
    return 'done';
  end if;
  return case when v_created > now() - interval '20 hours' then 'retry' else 'stale' end;
end;
$$;

create function server.mark_dunning_sent(
  p_org_id uuid, p_subscription_ref text, p_period_end timestamptz, p_step int, p_user_id uuid, p_provider_id text
)
returns void
language sql set search_path = ''
as $$
  update public.dunning_sends set status = 'sent', provider_id = p_provider_id, sent_at = now()
  where org_id = p_org_id and subscription_ref = p_subscription_ref and period_end = p_period_end
    and step = p_step and user_id = p_user_id
$$;

revoke all on function server.set_dispute_state(uuid, text, text, text) from public, anon, authenticated;
revoke all on function server.dunning_target(uuid, text) from public, anon, authenticated;
revoke all on function server.claim_dunning(uuid, text, timestamptz, int, uuid) from public, anon, authenticated;
revoke all on function server.mark_dunning_sent(uuid, text, timestamptz, int, uuid, text) from public, anon, authenticated;
grant execute on function server.set_dispute_state(uuid, text, text, text) to service_role;
grant execute on function server.dunning_target(uuid, text) to service_role;
grant execute on function server.claim_dunning(uuid, text, timestamptz, int, uuid) to service_role;
grant execute on function server.mark_dunning_sent(uuid, text, timestamptz, int, uuid, text) to service_role;

-- ───────────── replaced functions ─────────────
create or replace function private.block_paid_app_delete()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- The whole workspace is being deleted (the org row is already gone): let the cascade through.
  if not exists (select 1 from public.orgs where id = old.org_id) then
    return old;
  end if;
  if exists (select 1 from public.entitlements e
             where e.app_id = old.id
               and ((e.kind = 'guardian' and e.status in ('active', 'past_due'))
                 or (e.kind = 'fix_pack' and e.status in ('active', 'disputed') and (e.ends_at is null or e.ends_at > now())))) then
    raise exception 'this app has a paid plan' using errcode = 'SWB05';
  end if;
  -- Paid Expert work that is not finished: deleting the app would delete the request and its payment reference.
  if exists (select 1 from public.expert_requests r
             where r.app_id = old.id and r.paid_at is not null and r.status = 'accepted') then
    raise exception 'this app has paid Expert work' using errcode = 'SWB05';
  end if;
  return old;
end;
$$;

create or replace function public.app_billing(p_app_id uuid)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with app as (select a.id from public.apps a where a.id = p_app_id),
  g as (
    select e.status, e.ends_at, e.cancel_at_period_end from public.entitlements e, app
    where e.app_id = app.id and e.kind = 'guardian' and e.status in ('active', 'past_due')
    limit 1
  ),
  fp as (
    select max(e.ends_at) as ends_at from public.entitlements e, app
    where e.app_id = app.id and e.kind = 'fix_pack' and e.status = 'active' and e.ends_at > now()
  ),
  last_free as (
    select max(s.created_at) as at from public.scans s, app
    where s.app_id = app.id and s.trigger = 'manual'
      and s.status in ('queued', 'running', 'succeeded')
      and s.created_at > now() - interval '7 days'
  )
  select case when not exists (select 1 from app) then null else jsonb_build_object(
    'plan', private.app_paid_plan(p_app_id),
    'fixesAllowed', private.app_paid_plan(p_app_id) <> 'free',
    'guardian', (select jsonb_build_object('status', g.status, 'periodEnd', g.ends_at,
                                           'cancelAtPeriodEnd', g.cancel_at_period_end) from g),
    'fixPack', (select case when fp.ends_at is null then null
                       else jsonb_build_object('endsAt', fp.ends_at) end from fp),
    -- An unpaid subscription gives no access, but the customer must still reach Stripe's portal to pay or cancel it.
    'unpaid', exists (select 1 from public.entitlements e
                      where e.app_id = p_app_id and e.kind = 'guardian' and e.status = 'expired'),
    -- A Fix Pack the bank is reviewing: paused, and not for sale again until it is settled.
    'fixPackDisputed', exists (select 1 from public.entitlements e
                               where e.app_id = p_app_id and e.kind = 'fix_pack' and e.status = 'disputed'),
    'audit', jsonb_build_object(
      'blockedReason', private.audit_block_reason(p_app_id, 'manual'),
      'nextFreeAuditAt', (select case when private.app_paid_plan(p_app_id) = 'free' and lf.at is not null
                                      then lf.at + interval '7 days' end from last_free lf))
  ) end
$$;
