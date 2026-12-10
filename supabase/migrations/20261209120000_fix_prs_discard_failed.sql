-- Day 18: a fix that FAILED has no patch (an AI run that gave up saves none), and the review page offers "Discard" for it. But the
-- table check fix_prs_patch_ready said every row past "generating"/"failed" must hold a full patch, so server.discard_fix
-- ended in a check violation (23514) and the person saw an error. A discarded row is not shown to anyone as a patch, so it may
-- have none, just like a failed one. Nothing else changes: the patch of a fix that reaches a human is still always complete.
alter table public.fix_prs
  drop constraint fix_prs_patch_ready,
  add constraint fix_prs_patch_ready check (
    status in ('generating', 'failed', 'discarded')
    or (base_sha is not null and edits is not null and diff is not null and patch_sha256 is not null));
