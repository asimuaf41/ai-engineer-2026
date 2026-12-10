-- Shipwright fix (perf.missing_fk_index · notes.author_id, team_settings.owner_id).
-- On a table with millions of rows, run this at a quiet time: it blocks writes while it builds.
create index if not exists notes_author_id_idx on public.notes (author_id);
create index if not exists team_settings_owner_id_idx on public.team_settings (owner_id);
