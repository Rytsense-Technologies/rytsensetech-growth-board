-- Autonomous agent runtime for SEO Board (memories, job queue, outreach drafts).

create table if not exists public.agent_memories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid references public.sites (id) on delete cascade,
  agent_role text not null,
  kind text not null default 'note',
  content text not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists agent_memories_site_idx on public.agent_memories (site_id, created_at desc);
create index if not exists agent_memories_org_idx on public.agent_memories (organization_id, created_at desc);

create table if not exists public.agent_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid references public.sites (id) on delete set null,
  wave text not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  requested_by text,
  detail jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists agent_jobs_status_idx on public.agent_jobs (status, created_at desc);

create table if not exists public.agent_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid references public.sites (id) on delete set null,
  kind text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  payload jsonb not null default '{}'::jsonb,
  created_by text,
  decided_by text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create index if not exists agent_approvals_pending_idx on public.agent_approvals (organization_id, status, created_at desc);

alter table public.agent_memories enable row level security;
alter table public.agent_jobs enable row level security;
alter table public.agent_approvals enable row level security;

create policy agent_memories_read on public.agent_memories for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
create policy agent_jobs_read on public.agent_jobs for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
create policy agent_approvals_read on public.agent_approvals for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
