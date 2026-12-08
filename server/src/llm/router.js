/**
 * Multi-model router: every agent gets a tier, every tier gets an ordered fallback chain.
 *
 *   fast   — high-volume, cheap: question mining, classification, reporting  (free/local first)
 *   writer — long-form content drafts                                         (best writers first)
 *   judge  — briefs, reviews, verification narration                           (strongest reasoning first)
 *   answer — AI-visibility: the engines buyers actually ask                   (all configured engines)
 *
 * Chains are lists of "provider" or "provider:model" entries, e.g. "openrouter:deepseek/deepseek-chat".
 * Overrides, most specific wins:  site settings model_routing.agents[agent] → model_routing.tiers[tier]
 *                                 → env LLM_TIER_<TIER> → built-in default.
 */
import { complete } from './gateway.js';

export const TIERS = ['fast', 'writer', 'judge', 'answer'];

export const DEFAULT_CHAINS = {
  fast: ['ollama', 'groq', 'openrouter', 'gemini', 'deepseek', 'custom', 'openai', 'anthropic'],
  writer: ['anthropic', 'openai', 'gemini', 'deepseek', 'mistral', 'openrouter', 'together', 'custom', 'ollama'],
  judge: ['anthropic', 'openai', 'gemini', 'deepseek', 'openrouter', 'custom', 'ollama'],
  answer: ['perplexity', 'openai', 'gemini', 'anthropic', 'openrouter', 'ollama'],
};

export const AGENT_TIERS = {
  'question-miner': 'fast',
  reporter: 'fast',
  analyst: 'fast',
  'content-writer': 'writer',
  'brief-writer': 'judge',
  'content-reviewer': 'judge',
  'qc-verify': 'judge',
  'ai-visibility': 'answer',
  outreach: 'writer',
  ask: 'judge',
};

function parseList(v) {
  if (Array.isArray(v)) return v.map(String).map((x) => x.trim()).filter(Boolean);
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
}

export function tierFor(agent, routing = {}) {
  return routing?.agentTiers?.[agent] || AGENT_TIERS[agent] || 'judge';
}

/** Resolve the chain for an agent → { tier, order: [provider], models: {provider: model} }. */
export function resolveChain(agent, routing = {}, env = process.env) {
  const tier = tierFor(agent, routing);
  const raw =
    (routing?.agents && routing.agents[agent] && parseList(routing.agents[agent])) ||
    (routing?.tiers && routing.tiers[tier] && parseList(routing.tiers[tier])) ||
    (env[`LLM_TIER_${tier.toUpperCase()}`] && parseList(env[`LLM_TIER_${tier.toUpperCase()}`])) ||
    DEFAULT_CHAINS[tier];
  const order = [];
  const models = {};
  for (const entry of raw) {
    const i = entry.indexOf(':');
    const provider = i === -1 ? entry : entry.slice(0, i);
    const model = i === -1 ? null : entry.slice(i + 1);
    if (!order.includes(provider)) order.push(provider);
    if (model && !models[provider]) models[provider] = model;
  }
  return { tier, order, models };
}

/** Complete a prompt for a named agent using its routed chain. Never throws. */
export async function completeFor(db, organizationId, agent, opts, { routing, fetchImpl } = {}) {
  const chain = resolveChain(agent, routing);
  const out = await complete(db, organizationId, opts, { order: chain.order, models: chain.models, fetchImpl });
  return { ...out, tier: chain.tier, agent };
}

/** Load a site's routing overrides (site_agent_settings.model_routing, migration 0010). */
export async function loadRouting(db, siteId) {
  if (!db || !siteId) return {};
  try {
    const { data } = await db.from('site_agent_settings').select('model_routing').eq('site_id', siteId).maybeSingle();
    return (data && data.model_routing) || {};
  } catch {
    return {};
  }
}
