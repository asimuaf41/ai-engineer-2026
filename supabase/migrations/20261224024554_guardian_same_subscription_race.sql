-- Day 21 fix: two deliveries of one NEW subscription arriving together (checkout.session.completed + subscription.created + the success page)
-- could both find no row. The loser then got SWB03, and the app cancels and refunds on SWB03. Only the function body changes; grants stay.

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
