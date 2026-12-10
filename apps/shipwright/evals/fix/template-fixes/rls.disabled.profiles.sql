-- Shipwright fix (rls.disabled · profiles): turn on Row Level Security.
-- Signed-in users can read only their own profile. No update policy on purpose:
-- profiles has plan and role columns, and a user must never edit those.
alter table public.profiles enable row level security;

create policy "shipwright: users read own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);
