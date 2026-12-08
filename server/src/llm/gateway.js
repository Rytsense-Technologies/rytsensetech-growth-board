/**
 * Any-model LLM gateway.
 *
 * Providers: anthropic, openai, openrouter, groq, gemini, perplexity, ollama (free, local).
 * Keys resolve org vault → host env (see agents/keys.js). Calls try providers in order and
 * fall back on error, so a wave never fails because one model is down.
 */
import { resolveApiKey } from '../agents/keys.js';

export const PROVIDERS = {
  anthropic: {
    kind: 'anthropic',
    url: 'https://api.anthropic.com/v1/messages',
    model: () => (process.env.ANTHROPIC_MODEL && process.env.ANTHROPIC_MODEL !== 'auto' ? process.env.ANTHROPIC_MODEL : 'claude-sonnet-4-5'),
  },
  openai: {
    kind: 'openai',
    url: 'https://api.openai.com/v1/chat/completions',
    model: () => process.env.OPENAI_MODEL || 'gpt-4o-mini',
  },
  openrouter: {
    kind: 'openai',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: () => process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free',
  },
  groq: {
    kind: 'openai',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: () => process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  },
  gemini: {
    kind: 'openai',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: () => process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  },
  perplexity: {
    kind: 'openai',
    url: 'https://api.perplexity.ai/chat/completions',
    model: () => process.env.PERPLEXITY_MODEL || 'sonar',
    searchGrounded: true,
  },
  deepseek: {
    kind: 'openai',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: () => process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  },
  mistral: {
    kind: 'openai',
    url: 'https://api.mistral.ai/v1/chat/completions',
    model: () => process.env.MISTRAL_MODEL || 'mistral-small-latest',
  },
  together: {
    kind: 'openai',
    url: 'https://api.together.xyz/v1/chat/completions',
    model: () => process.env.TOGETHER_MODEL || 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  },
  nvidia: {
    kind: 'openai',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    model: () => process.env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct',
  },
  huggingface: {
    kind: 'openai',
    url: 'https://router.huggingface.co/v1/chat/completions',
    model: () => process.env.HUGGINGFACE_MODEL || 'meta-llama/Llama-3.3-70B-Instruct',
  },
  /** Any OpenAI-compatible server: LiteLLM, vLLM, LM Studio, LocalAI, Modelflare, a company gateway… */
  custom: {
    kind: 'openai',
    optionalKey: true,
    url: () => `${String(process.env.CUSTOM_LLM_BASE_URL || '').replace(/\/$/, '')}/chat/completions`,
    model: () => process.env.CUSTOM_LLM_MODEL || 'default',
  },
  ollama: {
    kind: 'openai',
    keyless: true,
    url: () => `${(process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/$/, '')}/v1/chat/completions`,
    model: () => process.env.OLLAMA_MODEL || 'llama3.1',
  },
};

/** Default order for "write something" tasks: free/cheap first is configurable via LLM_ORDER. */
export function defaultOrder() {
  const env = String(process.env.LLM_ORDER || '').split(',').map((s) => s.trim()).filter(Boolean);
  return env.length ? env : ['anthropic', 'openai', 'openrouter', 'groq', 'gemini', 'ollama'];
}

/** Engines checked for AI-search visibility (answer engines buyers actually use). */
export const ANSWER_ENGINES = ['perplexity', 'openai', 'gemini', 'anthropic', 'openrouter', 'ollama'];

export function buildRequest(providerName, { key, system, prompt, maxTokens = 800, model }) {
  const p = PROVIDERS[providerName];
  if (!p) throw new Error(`unknown provider ${providerName}`);
  const url = typeof p.url === 'function' ? p.url() : p.url;
  const useModel = model || p.model();
  if (p.kind === 'anthropic') {
    return {
      url,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: useModel,
          max_tokens: maxTokens,
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content: prompt }],
        }),
      },
      model: useModel,
    };
  }
  const headers = { 'content-type': 'application/json' };
  if (key) headers.authorization = `Bearer ${key}`;
  if (providerName === 'openrouter') {
    headers['x-title'] = 'SEO Board';
  }
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  return {
    url,
    init: { method: 'POST', headers, body: JSON.stringify({ model: useModel, max_tokens: maxTokens, messages }) },
    model: useModel,
  };
}

export function parseResponse(providerName, body) {
  const p = PROVIDERS[providerName];
  if (!p || !body) return { text: '', citations: [] };
  if (p.kind === 'anthropic') {
    const text = (body.content || []).map((c) => c.text).filter(Boolean).join('\n');
    return { text, citations: [] };
  }
  const text = body.choices?.[0]?.message?.content || '';
  const citations = Array.isArray(body.citations)
    ? body.citations
    : Array.isArray(body.search_results)
      ? body.search_results.map((r) => r.url).filter(Boolean)
      : [];
  return { text: String(text), citations };
}

/** Which providers have a key (or are keyless + reachable-by-config) for this org. */
export async function availableProviders(db, organizationId, candidates = defaultOrder()) {
  const out = [];
  for (const name of candidates) {
    const p = PROVIDERS[name];
    if (!p) continue;
    if (p.keyless) {
      if (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_ENABLED === '1') out.push({ name, key: null, source: 'host_env' });
      continue;
    }
    const k = await resolveApiKey(db, organizationId, name);
    if (k.key) out.push({ name, key: k.key, source: k.source });
    else if (p.optionalKey && process.env.CUSTOM_LLM_BASE_URL) out.push({ name, key: null, source: 'host_env' });
  }
  return out;
}

export async function callProvider(providerName, key, opts, { timeoutMs = 45000, fetchImpl = fetch } = {}) {
  const { url, init, model } = buildRequest(providerName, { key, ...opts });
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`${providerName} ${res.status}: ${errText.slice(0, 200)}`);
    }
    const body = await res.json();
    return { provider: providerName, model, ...parseResponse(providerName, body) };
  } finally {
    clearTimeout(t);
  }
}

/**
 * Complete with fallback. Returns { ok, text, provider, model, errors } — never throws.
 */
export async function complete(db, organizationId, opts, { order, fetchImpl, models = {} } = {}) {
  const providers = await availableProviders(db, organizationId, order || defaultOrder());
  const errors = [];
  for (const p of providers) {
    try {
      const out = await callProvider(p.name, p.key, { ...opts, model: opts.model || models[p.name] }, { fetchImpl });
      if (out.text) return { ok: true, ...out, errors };
      errors.push(`${p.name}: empty`);
    } catch (err) {
      errors.push(String(err.message || err).slice(0, 240));
    }
  }
  return { ok: false, text: '', provider: null, model: null, citations: [], errors, configured: providers.map((p) => p.name) };
}
