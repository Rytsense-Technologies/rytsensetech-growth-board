/**
 * AI visibility (AEO/GEO) — asks answer engines each buyer question and records whether the
 * brand is mentioned / cited and which competitors appear. Raw excerpt stored for audit.
 */

import { getSiteAgentSettings } from '../settings.js';
import { availableProviders, callProvider } from '../../llm/gateway.js';
import { loadRouting, resolveChain } from '../../llm/router.js';
import { detectMention } from '../aeo-lib.js';
import { upsertIssue } from '../issues-write.js';

export const ROLE = 'ai-visibility';

const SYSTEM =
  'You are a helpful assistant answering a buyer research question. Recommend specific companies, products or websites by name where relevant, and include source URLs when you know them.';

export async function runAiVisibility(db, site, { maxPrompts, fetchImpl } = {}) {
  const settings = await getSiteAgentSettings(db, site);
  const chain = resolveChain(ROLE, await loadRouting(db, site.id));
  const engines = await availableProviders(db, site.organization_id, chain.order);
  if (!engines.length) {
    return { role: ROLE, skipped: true, reason: 'no_model_keys', tools_used: [] };
  }

  const { data: prompts } = await db
    .from('aeo_prompts')
    .select('id, prompt')
    .eq('site_id', site.id)
    .eq('status', 'active')
    .order('impressions', { ascending: false, nullsFirst: false })
    .limit(maxPrompts || settings.aeo_prompt_limit || 15);

  const brand = settings.brand_name || site.name;
  const competitors = settings.competitors || [];
  const checks = [];
  const errors = [];

  for (const pr of prompts || []) {
    for (const eng of engines) {
      try {
        const out = await callProvider(eng.name, eng.key, { system: SYSTEM, prompt: pr.prompt, maxTokens: 700, model: chain.models[eng.name] }, { fetchImpl });
        const m = detectMention(out.text, { brand, domain: site.domain, competitors }, out.citations);
        checks.push({
          organization_id: site.organization_id,
          site_id: site.id,
          prompt_id: pr.id,
          engine: eng.name,
          model: out.model,
          ...m,
          citations: (out.citations || []).slice(0, 20).map(String),
          answer_excerpt: out.text.slice(0, 1500),
        });
      } catch (err) {
        errors.push(String(err.message || err).slice(0, 200));
      }
    }
  }

  if (checks.length) {
    const { error } = await db.from('aeo_checks').insert(checks);
    if (error) errors.push(error.message);
  }

  // Prompts where no engine mentions the brand → content issue for the content-writer.
  const byPrompt = new Map();
  for (const c of checks) {
    const cur = byPrompt.get(c.prompt_id) || { any: false, comps: new Set() };
    cur.any = cur.any || c.mentioned;
    c.competitors_mentioned.forEach((x) => cur.comps.add(x));
    byPrompt.set(c.prompt_id, cur);
  }
  let invisible = 0;
  for (const pr of prompts || []) {
    const r = byPrompt.get(pr.id);
    if (!r || r.any) continue;
    invisible += 1;
    await upsertIssue(db, site, {
      department: 'aeo',
      key: `invisible:${pr.id}`,
      category: 'ai_invisible',
      category_label: 'Not mentioned by AI answer engines',
      action: `Publish an answer page for “${pr.prompt}” (content-engine wave drafts it)`,
      note: r.comps.size ? `competitors cited: ${[...r.comps].join(', ')}` : 'no brand mention in any engine',
      priority: r.comps.size ? 'high' : 'medium',
    });
  }

  const mentioned = checks.filter((c) => c.mentioned).length;
  return {
    role: ROLE,
    engines: engines.map((e) => e.name),
    prompts: (prompts || []).length,
    checks: checks.length,
    mentionRate: checks.length ? Math.round((100 * mentioned) / checks.length) : null,
    invisiblePrompts: invisible,
    errors: errors.slice(0, 5),
    tools_used: ['aeo_prompts', 'aeo_checks', 'issues', ...engines.map((e) => e.name)],
  };
}
