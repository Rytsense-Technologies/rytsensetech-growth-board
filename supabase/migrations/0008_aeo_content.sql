-- AEO / AI-search visibility + content production engine.

alter table public.organization_secrets drop constraint if exists organization_secrets_provider_check;
alter table public.organization_secrets
  add constraint organization_secrets_provider_check
  check (provider in (
    'anthropic', 'psi', 'github', 'cms',
    'openai', 'openrouter', 'groq', 'gemini', 'perplexity', 'wordpress'
  ));

alter table public.site_agent_settings add column if not exists brand_name text;
alter table public.site_agent_settings add column if not exists competitors text[] not null default '{}';
alter table public.site_agent_settings add column if not exists wordpress_url text;
alter table public.site_agent_settings add column if not exists wordpress_user text;
alter table public.site_agent_settings add column if not exists aeo_prompt_limit integer not null default 15
  check (aeo_prompt_limit >= 1 and aeo_prompt_limit <= 200);

-- Buyer questions we want the brand to be the answer to.
create table if not exists public.aeo_prompts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  prompt text not null,
  source text not null default 'agent',          -- gsc | seed | manual | agent
  intent text,                                     -- informational | commercial | comparison | local
  impressions integer,
  status text not null default 'active' check (status in ('active', 'paused')),
  created_at timestamptz not null default now(),
  unique (site_id, prompt)
);
create index if not exists aeo_prompts_site_idx on public.aeo_prompts (site_id, status);

-- One row per (prompt, engine, run). Raw answer kept for audit — no invented claims.
create table if not exists public.aeo_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  prompt_id uuid references public.aeo_prompts (id) on delete cascade,
  engine text not null,
  model text,
  mentioned boolean not null default false,
  cited boolean not null default false,
  position integer,
  competitors_mentioned text[] not null default '{}',
  citations text[] not null default '{}',
  answer_excerpt text,
  created_at timestamptz not null default now()
);
create index if not exists aeo_checks_site_idx on public.aeo_checks (site_id, created_at desc);

-- Drafted pages (AEO answers, llms.txt, refreshes) awaiting approval / publish.
create table if not exists public.content_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  prompt_id uuid references public.aeo_prompts (id) on delete set null,
  kind text not null default 'aeo_page' check (kind in ('aeo_page', 'refresh', 'llms_txt', 'faq')),
  title text not null,
  slug text,
  meta_description text,
  body_md text not null,
  schema_jsonld jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'approved', 'rejected', 'published', 'failed')),
  model text,
  published_url text,
  publish_detail jsonb not null default '{}'::jsonb,
  created_by text,
  decided_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (site_id, kind, slug)
);
create index if not exists content_drafts_site_idx on public.content_drafts (site_id, status, created_at desc);

alter table public.aeo_prompts enable row level security;
alter table public.aeo_checks enable row level security;
alter table public.content_drafts enable row level security;

create policy aeo_prompts_read on public.aeo_prompts for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
create policy aeo_checks_read on public.aeo_checks for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
create policy content_drafts_read on public.content_drafts for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid())
);
