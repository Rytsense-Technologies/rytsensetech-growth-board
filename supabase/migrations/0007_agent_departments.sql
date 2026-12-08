-- Department agents: site settings, org API-key vault providers, expanded connections.

alter table public.connections drop constraint if exists connections_provider_check;
alter table public.connections
  add constraint connections_provider_check
  check (provider in ('gsc', 'ga4', 'clarity', 'anthropic', 'psi', 'github', 'cms'));

create table if not exists public.organization_secrets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  provider text not null
    check (provider in ('anthropic', 'psi', 'github', 'cms')),
  vault_secret_id uuid,
  status text not null default 'disconnected'
    check (status in ('disconnected', 'connected', 'error')),
  meta jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (organization_id, provider)
);

create index if not exists organization_secrets_org_idx
  on public.organization_secrets (organization_id);

create table if not exists public.site_agent_settings (
  site_id uuid primary key references public.sites (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  autonomy text not null default 'suggest'
    check (autonomy in ('off', 'suggest', 'task', 'pr', 'ship')),
  crawl_limit integer not null default 40 check (crawl_limit >= 5 and crawl_limit <= 500),
  repo_url text,
  schedule_cron text,
  schedule_enabled boolean not null default false,
  last_wave text,
  last_wave_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists site_agent_settings_schedule_idx
  on public.site_agent_settings (schedule_enabled, organization_id);

alter table public.organization_secrets enable row level security;
alter table public.site_agent_settings enable row level security;

create policy organization_secrets_read on public.organization_secrets for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);

create policy site_agent_settings_read on public.site_agent_settings for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
