-- Shipwright core schema (Day 13): every row belongs to one org (the tenant).
-- RLS decides WHICH ROWS a user sees; GRANTs decide WHICH ACTIONS and COLUMNS.
-- Scans, findings, evidence, fix PRs, usage and audit rows are written only by
-- the server (secret key bypasses RLS). Browsers and the phone mostly read.

create schema if not exists private;          -- not exposed by the Data API
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ───────────── Tables ─────────────

create table public.orgs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 80),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  plan        text not null default 'free' check (plan in ('free', 'fix_pack', 'guardian')),
  created_by  uuid references auth.users (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create table public.org_members (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role        text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at  timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index org_members_user_id_idx on public.org_members (user_id);

-- A founder's app: one GitHub repo (+ optional Supabase project) we audit.
create table public.apps (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  name                  text not null check (char_length(name) between 1 and 80),
  repo_full_name        text check (repo_full_name ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  default_branch        text not null default 'main',
  supabase_project_ref  text,
  production_url        text check (production_url ~ '^https://'),
  created_at            timestamptz not null default now(),
  unique (org_id, repo_full_name)
);
create index apps_org_id_idx on public.apps (org_id);

-- GitHub App installs and Supabase OAuth grants. The token itself lives in
-- Supabase Vault (Day 14); this row only points to it.
create table public.connections (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  app_id           uuid references public.apps (id) on delete cascade,
  kind             text not null check (kind in ('github_app', 'supabase_oauth')),
  external_id      text not null,               -- installation id / project ref
  vault_secret_id  uuid,                        -- never readable by clients
  status           text not null default 'active' check (status in ('active', 'revoked', 'error')),
  created_at       timestamptz not null default now(),
  unique (kind, external_id, org_id)
);
create index connections_org_id_idx on public.connections (org_id);

create table public.scans (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  app_id       uuid not null references public.apps (id) on delete cascade,
  kind         text not null default 'free' check (kind in ('free', 'full', 'guardian')),
  trigger      text not null default 'manual' check (trigger in ('manual', 'push', 'schedule')),
  status       text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  commit_sha   text,
  score        int check (score between 0 and 100),
  error        text,
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index scans_org_id_idx on public.scans (org_id);
create index scans_app_created_idx on public.scans (app_id, created_at desc);

-- One row per problem per app. A new scan that finds the same problem
-- updates last_seen_scan_id (same fingerprint) instead of adding a duplicate.
create table public.findings (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  app_id              uuid not null references public.apps (id) on delete cascade,
  first_seen_scan_id  uuid references public.scans (id) on delete set null,
  last_seen_scan_id   uuid references public.scans (id) on delete set null,
  rule_id             text not null,                        -- e.g. 'rls.disabled'
  area                text not null check (area in ('security', 'rls', 'performance', 'ai_cost')),
  severity            text not null check (severity in ('critical', 'high', 'medium', 'low')),
  title               text not null,
  summary             text not null default '',
  file_path           text,
  line                int check (line > 0),
  fingerprint         text not null,
  status              text not null default 'open'
                      check (status in ('open', 'proven', 'fixing', 'fixed', 'dismissed')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (app_id, fingerprint)
);
create index findings_org_id_idx on public.findings (org_id);
create index findings_app_status_idx on public.findings (app_id, status);

-- Proof for a finding (Day 17). Store redacted data only: never a real key.
create table public.evidence (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  finding_id   uuid not null references public.findings (id) on delete cascade,
  kind         text not null check (kind in ('static', 'http_probe', 'sql_probe', 'playwright')),
  summary      text not null,
  data         jsonb not null default '{}'::jsonb,
  captured_at  timestamptz not null default now()
);
create index evidence_org_id_idx on public.evidence (org_id);
create index evidence_finding_id_idx on public.evidence (finding_id);

create table public.fix_prs (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  finding_id   uuid not null references public.findings (id) on delete cascade,
  status       text not null default 'draft'
               check (status in ('draft', 'awaiting_approval', 'opened', 'merged', 'closed')),
  branch       text,
  pr_number    int,
  pr_url       text check (pr_url ~ '^https://github\.com/'),
  approved_by  uuid references auth.users (id) on delete set null,
  approved_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index fix_prs_org_id_idx on public.fix_prs (org_id);
create index fix_prs_finding_id_idx on public.fix_prs (finding_id);

-- "Hire a senior dev": complex work that escalates to a human.
create table public.expert_requests (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  app_id      uuid references public.apps (id) on delete cascade,
  finding_id  uuid references public.findings (id) on delete set null,
  message     text not null check (char_length(message) between 10 and 2000),
  status      text not null default 'new' check (status in ('new', 'quoted', 'accepted', 'done', 'declined')),
  created_by  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index expert_requests_org_id_idx on public.expert_requests (org_id);

-- What each org used: the base for limits (Day 21) and cost per audit (Day 22).
create table public.usage_events (
  id          bigint generated always as identity primary key,
  org_id      uuid not null references public.orgs (id) on delete cascade,
  kind        text not null check (kind in ('scan', 'ai_tokens', 'fix_pr', 'ask')),
  quantity    int not null default 1 check (quantity >= 0),
  cost_usd    numeric(10, 4) not null default 0,
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index usage_events_org_created_idx on public.usage_events (org_id, created_at desc);

-- Who did what. Append-only, even for the server.
create table public.audit_log (
  id           bigint generated always as identity primary key,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  actor_id     uuid references auth.users (id) on delete set null,
  action       text not null,                 -- e.g. 'fix_pr.approved'
  target_type  text,
  target_id    text,
  meta         jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index audit_log_org_created_idx on public.audit_log (org_id, created_at desc);

-- ───────────── Helper functions (private schema, fixed search_path) ─────────────

-- Org ids the signed-in user belongs to. SECURITY DEFINER so the policy on
-- org_members can use it without recursion. Called as (select ...) so Postgres
-- runs it once per query, not once per row.
create function private.user_org_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.org_id from public.org_members m where m.user_id = (select auth.uid())
$$;

create function private.user_org_ids_with_role(roles text[])
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.org_id from public.org_members m
  where m.user_id = (select auth.uid()) and m.role = any (roles)
$$;

-- The creator of a new org becomes its owner.
create function private.add_org_owner()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.created_by is not null then
    insert into public.org_members (org_id, user_id, role) values (new.id, new.created_by, 'owner');
  end if;
  return new;
end;
$$;
create trigger orgs_add_owner after insert on public.orgs
  for each row execute function private.add_org_owner();

create function private.touch_updated_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
create trigger findings_touch before update on public.findings
  for each row execute function private.touch_updated_at();

create function private.forbid_change()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function private.forbid_change();

revoke all on all functions in schema private from public, anon;
grant execute on function private.user_org_ids() to authenticated;
grant execute on function private.user_org_ids_with_role(text[]) to authenticated;

-- ───────────── Grants: start from zero, then allow on purpose ─────────────

revoke all on public.orgs, public.org_members, public.apps, public.connections,
  public.scans, public.findings, public.evidence, public.fix_prs,
  public.expert_requests, public.usage_events, public.audit_log
  from anon, authenticated;

grant select, insert, delete on public.orgs to authenticated;
grant update (name) on public.orgs to authenticated;              -- never plan
grant select on public.org_members to authenticated;               -- invites: Day 14
grant select, insert, update, delete on public.apps to authenticated;
grant select (id, org_id, app_id, kind, external_id, status, created_at)
  on public.connections to authenticated;                          -- no vault_secret_id
grant select on public.scans, public.evidence, public.fix_prs to authenticated;
grant select on public.findings to authenticated;
grant update (status) on public.findings to authenticated;         -- dismiss / reopen only
grant select, insert on public.expert_requests to authenticated;
grant select on public.usage_events, public.audit_log to authenticated;

-- ───────────── Row Level Security: on for every table ─────────────

alter table public.orgs            enable row level security;
alter table public.org_members     enable row level security;
alter table public.apps            enable row level security;
alter table public.connections     enable row level security;
alter table public.scans           enable row level security;
alter table public.findings        enable row level security;
alter table public.evidence        enable row level security;
alter table public.fix_prs         enable row level security;
alter table public.expert_requests enable row level security;
alter table public.usage_events    enable row level security;
alter table public.audit_log       enable row level security;

-- orgs
create policy "members read their orgs" on public.orgs for select to authenticated
  using (id in (select private.user_org_ids()) or created_by = (select auth.uid()));
create policy "users create orgs they own" on public.orgs for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy "owners and admins rename" on public.orgs for update to authenticated
  using (id in (select private.user_org_ids_with_role(array['owner', 'admin'])))
  with check (id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
create policy "owners delete" on public.orgs for delete to authenticated
  using (id in (select private.user_org_ids_with_role(array['owner'])));

-- org_members
create policy "members see their team" on public.org_members for select to authenticated
  using (org_id in (select private.user_org_ids()));

-- apps
create policy "members read apps" on public.apps for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "admins add apps" on public.apps for insert to authenticated
  with check (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
create policy "admins edit apps" on public.apps for update to authenticated
  using (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])))
  with check (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
create policy "admins remove apps" on public.apps for delete to authenticated
  using (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));

-- read-only for members (the server writes)
create policy "members read connections" on public.connections for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "members read scans" on public.scans for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "members read evidence" on public.evidence for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "members read fix prs" on public.fix_prs for select to authenticated
  using (org_id in (select private.user_org_ids()));

-- findings: members read; they may only dismiss or reopen. "Fixed" is set by
-- the server after a re-scan proves it, never by a click.
create policy "members read findings" on public.findings for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "members dismiss or reopen" on public.findings for update to authenticated
  using (org_id in (select private.user_org_ids()))
  with check (org_id in (select private.user_org_ids()) and status in ('open', 'dismissed'));

-- expert requests
create policy "members read expert requests" on public.expert_requests for select to authenticated
  using (org_id in (select private.user_org_ids()));
create policy "members ask an expert" on public.expert_requests for insert to authenticated
  with check (org_id in (select private.user_org_ids()) and created_by = (select auth.uid()));

-- money and history: owners and admins only
create policy "admins read usage" on public.usage_events for select to authenticated
  using (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
create policy "admins read audit log" on public.audit_log for select to authenticated
  using (org_id in (select private.user_org_ids_with_role(array['owner', 'admin'])));
