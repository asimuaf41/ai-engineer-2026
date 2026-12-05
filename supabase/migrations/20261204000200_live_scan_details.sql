-- Day 17, Prompt 4: live checks now run inside every audit, so a scan also remembers WHY they went the way they did and how long they
-- took. live_status (skipped | ran | failed) came with 20261204000000; these two sit next to it.
--
--  live_message  one plain sentence from our own code, shown on the audit page (never a raw error, a key or an address)
--  live_ms       how long the live step took, in milliseconds (the audit eval reports it)
--
-- Members already read scans (grant + RLS from Day 13), so nothing new is needed to show them. Only the server writes them.

alter table public.scans
  add column live_message text check (char_length(live_message) <= 500),
  add column live_ms      integer check (live_ms >= 0);

create function server.set_live_details(
  p_org_id  uuid,
  p_scan_id uuid,
  p_status  text,
  p_message text,
  p_ms      integer
)
returns void
language sql set search_path = ''
as $$
  update public.scans
  set live_status = p_status, live_message = nullif(left(p_message, 500), ''), live_ms = greatest(p_ms, 0)
  where id = p_scan_id and org_id = p_org_id;
$$;

revoke all on function server.set_live_details(uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function server.set_live_details(uuid, uuid, text, text, integer) to service_role;
