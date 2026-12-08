-- Multi-model routing per site + more key providers (any OpenAI-compatible endpoint).

alter table public.organization_secrets drop constraint if exists organization_secrets_provider_check;
alter table public.organization_secrets
  add constraint organization_secrets_provider_check
  check (provider in (
    'anthropic', 'psi', 'github', 'cms',
    'openai', 'openrouter', 'groq', 'gemini', 'perplexity', 'wordpress',
    'deepseek', 'mistral', 'together', 'nvidia', 'huggingface', 'custom'
  ));

-- { "tiers": { "fast": "ollama,groq", "writer": "anthropic,openrouter:deepseek/deepseek-chat" },
--   "agents": { "content-writer": "openai:gpt-4o" } }
alter table public.site_agent_settings
  add column if not exists model_routing jsonb not null default '{}'::jsonb;

-- Machine clients (OpenClaw / Hermes / Claude via MCP) authenticate with a hashed org token.
create table if not exists public.agent_api_tokens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  site_id uuid references public.sites (id) on delete cascade,
  name text not null,
  token_hash text not null unique,
  scopes text[] not null default '{read}',
  created_by text,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists agent_api_tokens_org_idx on public.agent_api_tokens (organization_id);

alter table public.agent_api_tokens enable row level security;
create policy agent_api_tokens_read on public.agent_api_tokens for select using (
  public.is_platform_admin()
  or organization_id in (select organization_id from public.members where user_id = auth.uid() and role = 'admin')
);
