-- Day 18 prerequisites: two of this repo's Day 13 tables differ a little from the ones the course's fix_prs migration was tested on.
-- We add what is missing here, instead of editing the course file, so fix_prs.sql stays byte-for-byte the tested one.
--
-- 1. audit_log. The course writes rows as (action, target_type, target_id, meta); ours had `metadata` and no target columns, so
--    approve_fix, discard_fix and set_fix_pr_state failed.
--
--  target_type  what the row is about, for example 'fix_pr'
--  target_id    the id of that thing, as text
--  meta         small facts about the event (ids, hashes, never code). Older rows keep using `metadata`.
--
-- Same access as before: only owners and admins read the table (RLS from Day 13), and only the server writes it.

alter table public.audit_log
  add column target_type text check (char_length(target_type) <= 64),
  add column target_id   text check (char_length(target_id) <= 200),
  add column meta        jsonb not null default '{}'::jsonb check (pg_column_size(meta) <= 8192);

-- Same reason, second gap: mark_fix_opened records one usage_events row of kind 'fix_pr' (a fix pull request was opened), and Day 13
-- allowed only 'ai_tokens'. A check constraint (not an enum) lets us add the new word.
alter table public.usage_events drop constraint usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check check (kind in ('ai_tokens', 'fix_pr'));
