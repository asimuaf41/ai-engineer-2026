-- Day 17: what the course's apps table had and ours did not, needed by 20261204000000_live_proofs.sql (copied unchanged).
--
--  1. apps.production_url (the course's Day 13 definition). The trigger apps_guard_site_verification reads new.production_url:
--     without the column, EVERY insert or update on apps would fail.
--  2. Column grants. Our browsers may update only listed columns (the course granted the whole table), so the Day 17 settings
--     columns are added to that list. Who may update at all is unchanged: the apps_update policy (owners and admins).
--     site_verified_at and site_verify_token are listed on purpose: the trigger puts the old values back for signed-in users,
--     so only the server can really set them (live_proofs.test.sql, test 5).

alter table public.apps
  add column production_url text check (production_url ~ '^https://');

grant update (production_url, supabase_publishable_key, live_checks_enabled, site_verified_at, site_verify_token)
  on public.apps to authenticated;

-- Disconnecting Supabase also forgets the public key and switches live checks off.
-- (v2 already does this when an app's project changes. This covers the connection itself being removed: server.revoke_connection
-- deletes the row, whatever the app then does with supabase_project_ref.) One Supabase connection per workspace, so every app of
-- that workspace is cleared. The GitHub connection is not touched.
create function private.forget_public_key_on_disconnect()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.apps
  set supabase_publishable_key = null, live_checks_enabled = false
  where org_id = old.org_id and (supabase_publishable_key is not null or live_checks_enabled);
  return old;
end;
$$;

create trigger connections_forget_public_key
  after delete on public.connections
  for each row when (old.provider = 'supabase_oauth')
  execute function private.forget_public_key_on_disconnect();

-- Reconnecting with ANOTHER Supabase account updates the connection row instead of deleting it: same rule, the old key goes.
create trigger connections_forget_public_key_on_switch
  after update of external_id on public.connections
  for each row when (old.provider = 'supabase_oauth' and old.external_id is distinct from new.external_id)
  execute function private.forget_public_key_on_disconnect();

-- The key allowlist from 20261204000000, with one hole closed: for a JWT whose role cannot be read (no "role", or a damaged payload)
-- jwt_key_role returns NULL, "NULL = 'anon'" is unknown, and a CHECK lets unknown pass. coalesce(..., false) makes it refuse.
alter table public.apps drop constraint apps_public_key_only;
alter table public.apps add constraint apps_public_key_only check (
  supabase_publishable_key is null
  or supabase_publishable_key ~ '^sb_publishable_[A-Za-z0-9_-]{10,200}$'
  or (supabase_publishable_key ~ '^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
      and char_length(supabase_publishable_key) <= 600
      and coalesce(private.jwt_key_role(supabase_publishable_key) = 'anon', false)));
