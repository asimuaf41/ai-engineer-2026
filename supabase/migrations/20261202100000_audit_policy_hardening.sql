-- Day 16 review fix: a member can only dismiss or reopen, never touch a finding the server marked fixed.
--
-- The policy from 20261127170000_core_schema_missing.sql checked only the NEW status (WITH CHECK: open or dismissed).
-- Its USING part let a member call the API directly and turn a "fixed" finding back into "open" or "dismissed".
-- Now the OLD status is limited too: only open, proven, fixing or dismissed rows can be changed, and only to open or dismissed.
-- ("fixed" is set by the server after a re-scan proves it, never by a click.) The earlier migration is not edited.

drop policy "members dismiss or reopen" on public.findings;

create policy "members dismiss or reopen" on public.findings for update to authenticated
  using (org_id in (select private.user_org_ids()) and status in ('open', 'proven', 'fixing', 'dismissed'))
  with check (org_id in (select private.user_org_ids()) and status in ('open', 'dismissed'));
