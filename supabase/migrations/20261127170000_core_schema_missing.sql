-- Day 13 parts that were missing from 20261113101946_core_schema.sql.
-- Copied from docs/course-files/day-13-core_schema.sql, nothing designed new. The earlier migration is not changed.
-- Added here: orgs.plan, tables scans / findings / evidence / fix_prs / expert_requests (with indexes), the findings
-- updated_at trigger, RLS, grants and policies for those tables.
-- Not added on purpose: the audit_log "append only" trigger (it would also block the cascade delete of an org and the
-- "set null" when a user is deleted), and everything the repo already has in another shape (connections, audit_log,
-- usage_events, apps, helpers: see the Day 13 / 14 migrations).

-- ───────────── orgs.plan ─────────────

alter table public.orgs
  add column plan text not null default 'free' check (plan in ('free', 'fix_pack', 'guardian'));
-- No grant changes needed: browsers can only insert (name, slug, created_by) and update (name), so never plan.

-- ───────────── Tables ─────────────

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

-- ───────────── Trigger: findings.updated_at ─────────────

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
-- Run by the trigger itself; nobody needs permission to call it.
revoke all on function private.touch_updated_at() from public, anon, authenticated;

-- ───────────── Grants ─────────────

grant select on public.scans, public.evidence, public.fix_prs to authenticated;
grant select on public.findings to authenticated;
grant update (status) on public.findings to authenticated;         -- dismiss / reopen only
grant select, insert on public.expert_requests to authenticated;

-- ───────────── Row Level Security ─────────────

alter table public.scans           enable row level security;
alter table public.findings        enable row level security;
alter table public.evidence        enable row level security;
alter table public.fix_prs         enable row level security;
alter table public.expert_requests enable row level security;

-- read-only for members (the server writes)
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
