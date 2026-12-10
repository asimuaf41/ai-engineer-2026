-- Shipwright fix (rls.policy_always_true · notes): replace the "anyone" policy.
-- Each signed-in user can read, add, edit and delete only their own notes.
drop policy "anyone can do anything with notes" on public.notes;

create policy "shipwright: authors read own notes" on public.notes
  for select to authenticated using ((select auth.uid()) = author_id);
create policy "shipwright: authors add own notes" on public.notes
  for insert to authenticated with check ((select auth.uid()) = author_id);
create policy "shipwright: authors edit own notes" on public.notes
  for update to authenticated
  using ((select auth.uid()) = author_id) with check ((select auth.uid()) = author_id);
create policy "shipwright: authors delete own notes" on public.notes
  for delete to authenticated using ((select auth.uid()) = author_id);
