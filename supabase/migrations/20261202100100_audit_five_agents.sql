-- Day 16 level-up: a 5th audit agent, "supabase_config" (reads supabase/config.toml and the auth code).
-- findings.area and agent_runs.agent only allowed the first four names, so the two check constraints are widened.
-- server.start_scan is not changed: its default list of four is only a default, and the app always passes the agents it wants.
-- The earlier migrations are not edited.

alter table public.findings drop constraint findings_area_check;
alter table public.findings add constraint findings_area_check
  check (area in ('security', 'rls', 'performance', 'ai_cost', 'supabase_config'));

alter table public.agent_runs drop constraint agent_runs_agent_check;
alter table public.agent_runs add constraint agent_runs_agent_check
  check (agent in ('security', 'rls', 'performance', 'ai_cost', 'supabase_config'));
