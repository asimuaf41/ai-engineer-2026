-- Weekly digest: a claim that has been 'sending' for 20 hours or more is 'stale', not 'retry'.
-- Why: a retry re-sends with the same provider idempotency key, but the provider forgets keys after 24 hours. A send that went
-- out while "mark sent" failed, replayed a day later, would be a SECOND email. So an old half-finished claim is never sent again:
-- the workflow logs a count and a person decides.
create or replace function server.claim_digest(p_org_id uuid, p_user_id uuid, p_week text)
returns text
language plpgsql set search_path = ''
as $$
declare
  v_status  text;
  v_created timestamptz;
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

  select status, created_at into v_status, v_created from public.digest_sends
  where org_id = p_org_id and user_id = p_user_id and iso_week = p_week
  for update;
  if v_status = 'sent' then
    return 'done';
  end if;
  return case when v_created > now() - interval '20 hours' then 'retry' else 'stale' end;
end;
$$;

revoke all on function server.claim_digest(uuid, uuid, text) from public, anon, authenticated;
grant execute on function server.claim_digest(uuid, uuid, text) to service_role;
