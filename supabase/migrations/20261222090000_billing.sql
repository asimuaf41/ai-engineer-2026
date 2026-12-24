-- Shipwright Day 21: billing (Free scan, Fix Pack, Guardian, Expert).
--
-- What this migration adds:
--   billing_customers   one payment-provider customer per org (server only)
--   billing_events      every webhook event we have seen, so a repeated event does nothing twice
--   entitlements        what each APP has paid for: a Fix Pack (30 days) or Guardian (subscription)
--   expert_requests     + quote_cents, quote_note, quoted_at, paid_at, payment_ref
--   private.app_paid_plan(app)       'guardian' | 'fix_pack' | 'free'  (checks the time too)
--   private.audit_block_reason(app)  null = allowed, else 'free_limit' | 'daily_limit' | 'needs_guardian'
--   server.gated_start_fix / gated_queue_scan   THE doors for fixes and audits. They check the
--                                    plan, then call the Day 18 / Day 19 functions.
--   server.begin_billing_event / finish_billing_event / save_billing_customer / grant_fix_pack /
--          sync_guardian / revoke_entitlement / expire_entitlements / quote_expert / mark_expert_paid
--   public.app_billing(app)          one read for the plan card and the paywall (security invoker)
--   orgs.plan                        kept in sync by a trigger (a summary for display only)
--
-- Provider-neutral on purpose: columns say provider + ref, never "stripe_*". Only the TypeScript
-- adapter (lib/billing/stripe.ts) knows Stripe. If you move to a merchant of record later,
-- the database does not change.
--
-- Rules we keep from Days 13-20:
--   * org_id on every row, RLS on every table, server.* is security invoker, search_path '',
--     only service_role may call it, every function checks the org id
--   * money columns are never writable from the browser (column grants)
--   * every function is safe to call twice (webhooks arrive more than once)

-- ───────────── billing_customers ─────────────

create table public.billing_customers (
  org_id        uuid primary key references public.orgs (id) on delete cascade,
  provider      text not null default 'stripe' check (provider in ('stripe', 'manual')),
  customer_ref  text not null check (char_length(customer_ref) between 3 and 100),
  created_at    timestamptz not null default now(),
  unique (provider, customer_ref)
);
alter table public.billing_customers enable row level security;
revoke all on public.billing_customers from anon, authenticated;
-- no policy and no grant: server only

-- ───────────── billing_events (webhook inbox) ─────────────

create table public.billing_events (
  provider      text not null check (provider in ('stripe', 'manual')),
  event_id      text not null check (char_length(event_id) between 3 and 255),
  type          text not null check (char_length(type) <= 100),
  org_id        uuid references public.orgs (id) on delete set null,
  status        text not null default 'processing'
                check (status in ('processing', 'processed', 'ignored', 'failed')),
  attempts      int not null default 1 check (attempts between 1 and 100),
  error         text check (char_length(error) <= 1000),
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  primary key (provider, event_id)
);
create index billing_events_org_idx on public.billing_events (org_id);
alter table public.billing_events enable row level security;
revoke all on public.billing_events from anon, authenticated;

-- ───────────── entitlements ─────────────

create table public.entitlements (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  app_id                uuid not null references public.apps (id) on delete cascade,
  kind                  text not null check (kind in ('fix_pack', 'guardian')),
  status                text not null default 'active'
                        check (status in ('active', 'past_due', 'canceled', 'expired', 'refunded')),
  provider              text not null default 'stripe' check (provider in ('stripe', 'manual')),
  source_ref            text not null check (char_length(source_ref) between 3 and 255),
  amount_cents          int check (amount_cents >= 0),
  currency              text check (currency ~ '^[a-z]{3}$'),
  starts_at             timestamptz not null default now(),
  ends_at               timestamptz,              -- fix pack: +30 days; guardian: current period end
  cancel_at_period_end  boolean not null default false,
  provider_updated_at   timestamptz,              -- time of the newest provider event we applied
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (provider, source_ref)
);
create index entitlements_org_idx on public.entitlements (org_id);
create index entitlements_app_idx on public.entitlements (app_id, kind, status);
-- One LIVE Guardian per app. Two checkouts in two tabs can't give one app two subscriptions.
create unique index entitlements_one_guardian_per_app on public.entitlements (app_id)
  where kind = 'guardian' and status in ('active', 'past_due');

alter table public.entitlements enable row level security;
revoke all on public.entitlements from anon, authenticated;
-- members may see WHAT the app has, not the provider references or amounts
grant select (id, org_id, app_id, kind, status, starts_at, ends_at, cancel_at_period_end, created_at)
  on public.entitlements to authenticated;
create policy "members read entitlements" on public.entitlements for select to authenticated
  using (org_id in (select private.user_org_ids()));

-- ───────────── expert_requests: quotes and payment ─────────────

alter table public.expert_requests
  add column quote_cents  int check (quote_cents between 5000 and 2000000),  -- $50 .. $20,000
  add column quote_note   text check (char_length(quote_note) <= 2000),
  add column quoted_at    timestamptz,
  add column paid_at      timestamptz,
  add column payment_ref  text unique check (char_length(payment_ref) <= 255);

-- Day 13 allowed INSERT on every column. Now there are money columns, so only these 4.
revoke insert on public.expert_requests from authenticated;
grant insert (org_id, app_id, finding_id, message) on public.expert_requests to authenticated;

-- ───────────── private helpers ─────────────

-- Which plan does this app have RIGHT NOW? Time is part of the answer (a Fix Pack ends).
-- Runs as the caller: in app_billing RLS applies, in server.* the service role sees all.
create function private.app_paid_plan(p_app_id uuid)
returns text
language sql stable set search_path = ''
as $$
  select case
    when exists (select 1 from public.entitlements e
                 where e.app_id = p_app_id and e.kind = 'guardian'
                   and e.status in ('active', 'past_due')) then 'guardian'
    when exists (select 1 from public.entitlements e
                 where e.app_id = p_app_id and e.kind = 'fix_pack' and e.status = 'active'
                   and (e.ends_at is null or e.ends_at > now())) then 'fix_pack'
    else 'free'
  end
$$;

-- null = this audit may start. Otherwise a short reason the UI turns into words.
--   free:  1 manual audit per app per 7 days (failed and canceled audits don't count)
--   paid:  20 audits per app per 24 hours (fair use: each audit costs us AI money)
--   push / schedule audits are a Guardian feature
create function private.audit_block_reason(p_app_id uuid, p_trigger text default 'manual')
returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_plan text := private.app_paid_plan(p_app_id);
begin
  if p_trigger in ('push', 'schedule') and v_plan <> 'guardian' then
    return 'needs_guardian';
  end if;
  if v_plan = 'free' then
    if exists (select 1 from public.scans s
               where s.app_id = p_app_id and s.trigger = 'manual'
                 and s.status in ('queued', 'running', 'succeeded')
                 and s.created_at > now() - interval '7 days') then
      return 'free_limit';
    end if;
  elsif (select count(*) from public.scans s
         where s.app_id = p_app_id and s.status in ('queued', 'running', 'succeeded')
           and s.created_at > now() - interval '24 hours') >= 20 then
    return 'daily_limit';
  end if;
  return null;
end;
$$;

-- orgs.plan = the best live plan of any app in the org. For display only:
-- access is ALWAYS decided per app by private.app_paid_plan.
create function private.refresh_org_plan()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.orgs o set plan = case
    when exists (select 1 from public.entitlements e where e.org_id = o.id and e.kind = 'guardian'
                 and e.status in ('active', 'past_due')) then 'guardian'
    when exists (select 1 from public.entitlements e where e.org_id = o.id and e.kind = 'fix_pack'
                 and e.status = 'active' and (e.ends_at is null or e.ends_at > now())) then 'fix_pack'
    else 'free' end
  where o.id = new.org_id;
  return null;
end;
$$;
create trigger entitlements_refresh_org_plan
  after insert or update on public.entitlements
  for each row execute function private.refresh_org_plan();

revoke all on function private.app_paid_plan(uuid) from public, anon;
revoke all on function private.audit_block_reason(uuid, text) from public, anon;
revoke all on function private.refresh_org_plan() from public, anon, authenticated;
grant execute on function private.app_paid_plan(uuid) to authenticated, service_role;
grant execute on function private.audit_block_reason(uuid, text) to authenticated, service_role;

-- ───────────── the two doors ─────────────

-- SQLSTATE 'SWB01' = this app's plan does not include this (fixes, push audits).
create function server.gated_start_fix(
  p_org_id     uuid,
  p_finding_id uuid,
  p_method     text,
  p_user_id    uuid
)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_app uuid;
begin
  select app_id into v_app from public.findings where id = p_finding_id and org_id = p_org_id;
  if v_app is null then
    raise exception 'finding % is not a finding of this org', p_finding_id;
  end if;
  if private.app_paid_plan(v_app) = 'free' then
    raise exception 'Fix PRs need a Fix Pack or Guardian for this app.' using errcode = 'SWB01';
  end if;
  return server.start_fix(p_org_id, p_finding_id, p_method, p_user_id);
end;
$$;

-- SQLSTATE 'SWB02' = audit limit reached (free: 1 per 7 days; paid: 20 per day).
-- SQLSTATE 'SWB01' = push / schedule audits need Guardian.
create function server.gated_queue_scan(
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
  v_reason text;
begin
  if not exists (select 1 from public.apps where id = p_app_id and org_id = p_org_id) then
    raise exception 'app % does not belong to this org', p_app_id;
  end if;
  v_reason := private.audit_block_reason(p_app_id, p_trigger);
  if v_reason = 'needs_guardian' then
    raise exception 'Audits on every push need Guardian for this app.' using errcode = 'SWB01';
  elsif v_reason is not null then
    raise exception 'audit limit reached: %', v_reason using errcode = 'SWB02';
  end if;
  return server.queue_scan(p_org_id, p_app_id, p_index_id, p_steps, p_kind, p_trigger, p_agents);
end;
$$;

-- ───────────── webhook inbox ─────────────

-- Returns 'new' (first time: do the work), 'retry' (we saw it but did not finish: do the work
-- again, every write below is idempotent) or 'duplicate' (already done: answer 200, do nothing).
create function server.begin_billing_event(p_provider text, p_event_id text, p_type text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status text;
begin
  insert into public.billing_events (provider, event_id, type)
  values (p_provider, p_event_id, p_type)
  on conflict (provider, event_id) do nothing;
  if found then
    return 'new';
  end if;

  select status into v_status from public.billing_events
  where provider = p_provider and event_id = p_event_id for update;
  if v_status in ('processed', 'ignored') then
    return 'duplicate';
  end if;

  update public.billing_events
  set status = 'processing', attempts = attempts + 1, error = null
  where provider = p_provider and event_id = p_event_id;
  return 'retry';
end;
$$;

create function server.finish_billing_event(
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
  set status = p_status, org_id = coalesce(p_org_id, org_id), error = left(p_error, 1000),
      processed_at = case when p_status = 'failed' then null else now() end
  where provider = p_provider and event_id = p_event_id;
end;
$$;

-- One customer per org. Two parallel checkouts may both create a provider customer: the
-- first one saved wins, and the function returns THAT ref so both use the same customer.
create function server.save_billing_customer(p_org_id uuid, p_provider text, p_customer_ref text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_ref text;
begin
  insert into public.billing_customers (org_id, provider, customer_ref)
  values (p_org_id, p_provider, p_customer_ref)
  on conflict (org_id) do nothing;
  select customer_ref into v_ref from public.billing_customers where org_id = p_org_id;
  return v_ref;
end;
$$;

-- ───────────── Fix Pack ─────────────

-- Called by the webhook after a PAID checkout. Same source_ref twice = same row, no second pack.
create function server.grant_fix_pack(
  p_org_id uuid, p_app_id uuid, p_provider text, p_source_ref text,
  p_amount_cents int, p_currency text
)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.apps where id = p_app_id and org_id = p_org_id) then
    raise exception 'app % does not belong to this org', p_app_id;
  end if;

  insert into public.entitlements (org_id, app_id, kind, status, provider, source_ref,
                                   amount_cents, currency, ends_at)
  values (p_org_id, p_app_id, 'fix_pack', 'active', p_provider, p_source_ref,
          p_amount_cents, lower(p_currency), now() + interval '30 days')
  on conflict (provider, source_ref) do nothing
  returning id into v_id;

  if v_id is null then  -- already granted by an earlier delivery of the same event
    select id into v_id from public.entitlements
    where provider = p_provider and source_ref = p_source_ref and org_id = p_org_id;
    return v_id;
  end if;

  insert into public.audit_log (org_id, action, target_type, target_id, meta)
  values (p_org_id, 'billing.fix_pack_granted', 'app', p_app_id::text,
          jsonb_build_object('amount_cents', p_amount_cents, 'currency', lower(p_currency)));
  return v_id;
end;
$$;

-- ───────────── Guardian ─────────────

-- Applies the provider's subscription state. Returns:
--   'created' | 'updated' | 'stale' (an older event arrived late: ignored) |
--   'ignored' (incomplete payment, or the subscription is already canceled for good)
-- SQLSTATE 'SWB03' = this app already has a live Guardian (the caller cancels the new one).
create function server.sync_guardian(
  p_org_id               uuid,
  p_app_id               uuid,
  p_provider             text,
  p_subscription_ref     text,
  p_provider_status      text,
  p_period_end           timestamptz,
  p_cancel_at_period_end boolean,
  p_event_at             timestamptz
)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status text;
  v_row    public.entitlements%rowtype;
begin
  if not exists (select 1 from public.apps where id = p_app_id and org_id = p_org_id) then
    raise exception 'app % does not belong to this org', p_app_id;
  end if;

  v_status := case
    when p_provider_status in ('active', 'trialing') then 'active'
    when p_provider_status in ('past_due', 'unpaid') then 'past_due'
    when p_provider_status in ('canceled', 'incomplete_expired') then 'canceled'
    else null   -- 'incomplete', 'paused', anything new: no access change
  end;

  select * into v_row from public.entitlements
  where provider = p_provider and source_ref = p_subscription_ref for update;

  if v_row.id is null then
    if v_status is null then
      return 'ignored';
    end if;
    begin
      insert into public.entitlements (org_id, app_id, kind, status, provider, source_ref,
                                       ends_at, cancel_at_period_end, provider_updated_at)
      values (p_org_id, p_app_id, 'guardian', v_status, p_provider, p_subscription_ref,
              p_period_end, coalesce(p_cancel_at_period_end, false), p_event_at);
    exception when unique_violation then
      raise exception 'this app already has Guardian' using errcode = 'SWB03';
    end;
    insert into public.audit_log (org_id, action, target_type, target_id, meta)
    values (p_org_id, 'billing.guardian_started', 'app', p_app_id::text,
            jsonb_build_object('status', v_status));
    return 'created';
  end if;

  if v_row.org_id <> p_org_id then
    raise exception 'subscription % belongs to another org', p_subscription_ref;
  end if;
  if v_row.status = 'canceled' or v_status is null then
    return 'ignored';                       -- canceled is final; a new subscription = a new row
  end if;
  if v_row.provider_updated_at is not null and p_event_at < v_row.provider_updated_at then
    return 'stale';                         -- events can arrive out of order
  end if;

  update public.entitlements
  set status = v_status, ends_at = p_period_end,
      cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
      provider_updated_at = p_event_at, updated_at = now()
  where id = v_row.id;

  if v_status <> v_row.status then
    insert into public.audit_log (org_id, action, target_type, target_id, meta)
    values (p_org_id, 'billing.guardian_' || v_status, 'app', p_app_id::text,
            jsonb_build_object('from', v_row.status));
  end if;
  return 'updated';
end;
$$;

-- Refunds (and disputes you lose) take the access back. Returns false if nothing matched.
create function server.revoke_entitlement(p_org_id uuid, p_provider text, p_source_ref text, p_reason text)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_app uuid;
begin
  update public.entitlements set status = 'refunded', updated_at = now()
  where org_id = p_org_id and provider = p_provider and source_ref = p_source_ref
    and status <> 'refunded'
  returning app_id into v_app;
  if v_app is null then
    return false;
  end if;
  insert into public.audit_log (org_id, action, target_type, target_id, meta)
  values (p_org_id, 'billing.revoked', 'app', v_app::text, jsonb_build_object('reason', p_reason));
  return true;
end;
$$;

-- The Day 19 sweeper calls this. Fix Packs end by TIME, not by an event, so somebody must
-- write it down (access was already correct: app_paid_plan checks ends_at).
create function server.expire_entitlements()
returns int
language plpgsql set search_path = ''
as $$
declare
  v_count int;
begin
  update public.entitlements set status = 'expired', updated_at = now()
  where kind = 'fix_pack' and status = 'active' and ends_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ───────────── Expert ─────────────

-- You (the senior dev) quote a price after reading the request. Admin script only.
create function server.quote_expert(p_org_id uuid, p_request_id uuid, p_cents int, p_note text)
returns void
language plpgsql set search_path = ''
as $$
begin
  update public.expert_requests
  set quote_cents = p_cents, quote_note = p_note, quoted_at = now(), status = 'quoted'
  where id = p_request_id and org_id = p_org_id and status in ('new', 'quoted');
  if not found then
    raise exception 'request % can not be quoted now', p_request_id;
  end if;
end;
$$;

-- Returns 'paid' or 'already_paid'. SQLSTATE 'SWB04' = the amount paid is not the quote.
create function server.mark_expert_paid(p_org_id uuid, p_request_id uuid, p_payment_ref text, p_amount_cents int)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_req public.expert_requests%rowtype;
begin
  select * into v_req from public.expert_requests
  where id = p_request_id and org_id = p_org_id for update;
  if v_req.id is null then
    raise exception 'request % is not a request of this org', p_request_id;
  end if;
  if v_req.paid_at is not null then
    return 'already_paid';
  end if;
  if v_req.status <> 'quoted' then
    raise exception 'request % has no open quote', p_request_id;
  end if;
  if p_amount_cents is distinct from v_req.quote_cents then
    raise exception 'paid % but the quote is %', p_amount_cents, v_req.quote_cents using errcode = 'SWB04';
  end if;

  update public.expert_requests
  set status = 'accepted', paid_at = now(), payment_ref = p_payment_ref
  where id = p_request_id;
  insert into public.audit_log (org_id, action, target_type, target_id, meta)
  values (p_org_id, 'billing.expert_paid', 'expert_request', p_request_id::text,
          jsonb_build_object('amount_cents', p_amount_cents));
  return 'paid';
end;
$$;

-- ───────────── public.app_billing ─────────────
-- One read for the plan card and the paywall. SECURITY INVOKER: RLS decides.
-- Not a member = null. Anon = no access.
create function public.app_billing(p_app_id uuid)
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
    'audit', jsonb_build_object(
      'blockedReason', private.audit_block_reason(p_app_id, 'manual'),
      'nextFreeAuditAt', (select case when private.app_paid_plan(p_app_id) = 'free' and lf.at is not null
                                      then lf.at + interval '7 days' end from last_free lf))
  ) end
$$;
revoke all on function public.app_billing(uuid) from public, anon;
grant execute on function public.app_billing(uuid) to authenticated;

revoke all on all functions in schema server from public, anon, authenticated;
grant execute on all functions in schema server to service_role;
