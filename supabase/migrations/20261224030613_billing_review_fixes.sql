-- Day 21 review fixes. Applied migrations are not edited, so the two functions are replaced here (grants stay).
--   1. An app with a running paid plan can't be deleted: "Disconnect GitHub" deletes apps, and Stripe would keep charging (SWB05).
--   2. sync_guardian: a cancel always applies; "unpaid" gives no access but can come back.
--   3. mark_expert_paid: a second payment, or a payment for a closed request, says so instead of 'already_paid' or an error.

-- ───────────── no delete while paid ─────────────
create function private.block_paid_app_delete()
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
  return old;
end;
$$;
revoke all on function private.block_paid_app_delete() from public, anon, authenticated;
create trigger apps_block_paid_delete
  before delete on public.apps
  for each row execute function private.block_paid_app_delete();

-- ───────────── Guardian ─────────────
-- SQLSTATE 'SWB03' = this app already has a live Guardian (the caller cancels this one).
create or replace function server.sync_guardian(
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
    when p_provider_status = 'past_due' then 'past_due'
    when p_provider_status = 'unpaid' then 'expired'   -- Stripe stopped trying: no access, but NOT final, it comes back if they pay
    when p_provider_status in ('canceled', 'incomplete_expired') then 'canceled'
    else null   -- 'incomplete', 'paused', anything new: no access change
  end;

  select * into v_row from public.entitlements
  where provider = p_provider and source_ref = p_subscription_ref for update;

  if v_row.id is null then
    if v_status is null or v_status = 'expired' then
      return 'ignored';
    end if;
    begin
      insert into public.entitlements (org_id, app_id, kind, status, provider, source_ref,
                                       ends_at, cancel_at_period_end, provider_updated_at)
      values (p_org_id, p_app_id, 'guardian', v_status, p_provider, p_subscription_ref,
              p_period_end, coalesce(p_cancel_at_period_end, false), p_event_at);
    exception when unique_violation then
      -- Another delivery of THIS subscription may have inserted first. Then it is not a second Guardian: run again, which updates that row.
      if exists (select 1 from public.entitlements where provider = p_provider and source_ref = p_subscription_ref) then
        return server.sync_guardian(p_org_id, p_app_id, p_provider, p_subscription_ref, p_provider_status,
                                    p_period_end, p_cancel_at_period_end, p_event_at);
      end if;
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
  -- Events can arrive out of order. A cancel is the exception: it is final, and the success page stamps OUR clock, which may be ahead of Stripe's.
  if v_status <> 'canceled' and v_row.provider_updated_at is not null and p_event_at < v_row.provider_updated_at then
    return 'stale';
  end if;

  begin
    update public.entitlements
    set status = v_status, ends_at = p_period_end,
        cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
        provider_updated_at = greatest(p_event_at, v_row.provider_updated_at), updated_at = now()
    where id = v_row.id;
  exception when unique_violation then
    -- It was unpaid, the app bought a new Guardian meanwhile, and now the old one is paid again: that makes two.
    raise exception 'this app already has Guardian' using errcode = 'SWB03';
  end;

  if v_status <> v_row.status then
    insert into public.audit_log (org_id, action, target_type, target_id, meta)
    values (p_org_id, 'billing.guardian_' || v_status, 'app', p_app_id::text,
            jsonb_build_object('from', v_row.status));
  end if;
  return 'updated';
end;
$$;

-- ───────────── Expert ─────────────
-- Returns 'paid' | 'already_paid' | 'paid_twice' | 'not_open'. SQLSTATE 'SWB04' = the amount paid is not the quote.
create or replace function server.mark_expert_paid(p_org_id uuid, p_request_id uuid, p_payment_ref text, p_amount_cents int)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_req public.expert_requests%rowtype;
begin
  select * into v_req from public.expert_requests
  where id = p_request_id and org_id = p_org_id for update;
  if v_req.id is null then
    return 'not_open';
  end if;
  if v_req.paid_at is not null then
    -- The same payment again is fine. A DIFFERENT payment means the customer paid twice.
    return case when v_req.payment_ref is distinct from p_payment_ref then 'paid_twice' else 'already_paid' end;
  end if;
  if v_req.status <> 'quoted' then
    return 'not_open';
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
