/**
 * Resolve model/tool API keys: organization vault → process.env host defaults.
 */
import { supabaseAdmin } from '../db.js';

const ENV_MAP = {
  anthropic: 'ANTHROPIC_API_KEY',
  psi: 'GOOGLE_PAGESPEED_API_KEY',
  github: 'GITHUB_TOKEN',
  cms: 'CMS_WEBHOOK_SECRET',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  gemini: 'GEMINI_API_KEY',
  perplexity: 'PERPLEXITY_API_KEY',
  wordpress: 'WORDPRESS_APP_PASSWORD',
};

/** Providers an org may store in the vault. */
export const SECRET_PROVIDERS = Object.keys(ENV_MAP);

async function readVaultSecret(db, vaultSecretId) {
  if (!vaultSecretId || !db) return null;
  const { data, error } = await db.rpc('read_connection_secret', { p_id: vaultSecretId });
  if (error || !data) return null;
  return String(data);
}

export async function getOrgSecretRow(db, organizationId, provider) {
  if (!db || !organizationId || !provider) return null;
  const { data } = await db
    .from('organization_secrets')
    .select('id, provider, status, vault_secret_id, meta, updated_at')
    .eq('organization_id', organizationId)
    .eq('provider', provider)
    .maybeSingle();
  return data || null;
}

export async function resolveApiKey(db, organizationId, provider) {
  const row = await getOrgSecretRow(db, organizationId, provider);
  if (row?.status === 'connected' && row.vault_secret_id) {
    const secret = await readVaultSecret(db, row.vault_secret_id);
    if (secret) return { key: secret, source: 'org_vault', provider };
  }
  const envName = ENV_MAP[provider];
  const envVal = envName ? process.env[envName] : null;
  if (envVal) return { key: envVal, source: 'host_env', provider };
  return { key: null, source: 'none', provider };
}

export async function upsertOrgSecret(db, { organizationId, provider, secret, meta = {}, actorDb }) {
  const writeDb = actorDb || db || supabaseAdmin();
  if (!writeDb) throw new Error('database not configured');
  if (!organizationId || !provider) throw new Error('organizationId and provider required');
  if (!SECRET_PROVIDERS.includes(provider)) {
    throw new Error('invalid provider');
  }
  const name = `org-${provider}-${organizationId}`;
  const { data: secretId, error } = await writeDb.rpc('store_connection_secret', {
    p_name: name,
    p_secret: String(secret),
  });
  if (error) throw new Error(error.message);
  const { data, error: upErr } = await writeDb
    .from('organization_secrets')
    .upsert(
      {
        organization_id: organizationId,
        provider,
        vault_secret_id: secretId,
        status: 'connected',
        meta,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'organization_id,provider' }
    )
    .select('id, provider, status, updated_at')
    .single();
  if (upErr) throw new Error(upErr.message);
  return data;
}

export async function listOrgSecretStatus(db, organizationId) {
  const providers = SECRET_PROVIDERS;
  const out = [];
  for (const provider of providers) {
    const row = await getOrgSecretRow(db, organizationId, provider);
    const resolved = await resolveApiKey(db, organizationId, provider);
    out.push({
      provider,
      status: row?.status || 'disconnected',
      hasKey: Boolean(resolved.key),
      source: resolved.source,
      updated_at: row?.updated_at || null,
    });
  }
  return out;
}
