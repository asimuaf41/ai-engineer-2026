-- Day 21 review fixes, second round. Function bodies only (grants and triggers stay).
--   1. SWB05 also covers paid Expert work that is not finished.
--   2. finish_billing_event: an event of a deleted workspace can still be recorded (org_id is a foreign key).
--   3. app_billing says 'unpaid', so "Manage billing" stays reachable.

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
                 or (e.kind = 'fix_pack' and e.status = 'active' and (e.ends_at is null or e.ends_at > now())))) then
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

create or replace function server.finish_billing_event(
  p_provider text, p_event_id text, p_status text, p_org_id uuid default null, p_error text default null
)
returns void
language plpgsql set search_path = ''
as $$
begin
  if p_status not in ('processed', 'ignored', 'failed') then
    raise exception 'finish status must be processed, ignored or failed';
  end if;
  update public.billing_events
  set status = p_status, org_id = coalesce((select o.id from public.orgs o where o.id = p_org_id), org_id), error = left(p_error, 1000),
      processed_at = case when p_status = 'failed' then null else now() end
  where provider = p_provider and event_id = p_event_id;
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
    'audit', jsonb_build_object(
      'blockedReason', private.audit_block_reason(p_app_id, 'manual'),
      'nextFreeAuditAt', (select case when private.app_paid_plan(p_app_id) = 'free' and lf.at is not null
                                      then lf.at + interval '7 days' end from last_free lf))
  ) end
$$;
