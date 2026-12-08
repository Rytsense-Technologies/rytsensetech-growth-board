/** Question miner — buyer questions from GSC queries + seeds → aeo_prompts. */

import { getSiteAgentSettings } from '../settings.js';
import { classifyIntent, isQuestionLike, seedQuestions, toQuestion } from '../aeo-lib.js';
import { completeFor, loadRouting } from '../../llm/router.js';

export const ROLE = 'question-miner';

export async function runQuestionMiner(db, site, { limit, fetchImpl } = {}) {
  const settings = await getSiteAgentSettings(db, site);
  const cap = limit || settings.aeo_prompt_limit || 15;

  const { data: queries } = await db
    .from('search_queries')
    .select('query, impressions, position')
    .eq('site_id', site.id)
    .order('impressions', { ascending: false })
    .limit(300);

  const rows = [];
  const seen = new Set();
  const push = (prompt, source, impressions = null) => {
    const key = prompt.toLowerCase();
    if (!prompt || seen.has(key) || rows.length >= cap) return;
    seen.add(key);
    rows.push({
      organization_id: site.organization_id,
      site_id: site.id,
      prompt,
      source,
      intent: classifyIntent(prompt),
      impressions,
    });
  };

  // Questions / commercial-intent queries first, then the biggest remaining queries.
  const qs = queries || [];
  for (const q of qs.filter((x) => isQuestionLike(x.query))) push(toQuestion(q.query), 'gsc', q.impressions);
  for (const q of qs) push(toQuestion(q.query), 'gsc', q.impressions);
  if (rows.length < 3) {
    for (const s of seedQuestions({ brand: settings.brand_name || site.name, domain: site.domain })) push(s, 'seed');
  }

  // Fast/cheap model (free local first) proposes extra buyer questions people ask AI assistants.
  let expanded = 0;
  let expansionModel = null;
  if (rows.length < cap) {
    const topics = qs.slice(0, 25).map((q) => q.query).filter(Boolean);
    const llm = await completeFor(db, site.organization_id, ROLE, {
      system: 'You generate buyer research questions. Output ONLY a JSON array of strings.',
      prompt: `Company: ${settings.brand_name || site.name} (${site.domain}). Search queries they already get: ${JSON.stringify(topics)}.
List ${Math.min(8, cap - rows.length)} distinct questions a potential customer would ask ChatGPT or Perplexity when choosing a provider in this space. Do not mention the company name.`,
      maxTokens: 400,
    }, { routing: await loadRouting(db, site.id), fetchImpl });
    const found = llm.ok ? parseQuestionList(llm.text) : [];
    for (const q of found) {
      const before = rows.length;
      push(q, 'agent');
      if (rows.length > before) expanded += 1;
    }
    if (llm.ok) expansionModel = `${llm.provider}:${llm.model}`;
  }

  if (!rows.length) return { role: ROLE, prompts: 0, tools_used: ['search_queries'] };
  const { error } = await db.from('aeo_prompts').upsert(rows, { onConflict: 'site_id,prompt', ignoreDuplicates: true });
  return {
    role: ROLE,
    prompts: rows.length,
    fromGsc: rows.filter((r) => r.source === 'gsc').length,
    expanded,
    expansionModel,
    error: error ? error.message : undefined,
    tools_used: ['search_queries', 'aeo_prompts'],
  };
}

/** Pure: pull a list of questions out of a model reply (JSON array or bullet list). */
export function parseQuestionList(text) {
  const t = String(text || '');
  const m = t.match(/\[[\s\S]*\]/);
  let list = [];
  if (m) {
    try {
      list = JSON.parse(m[0]);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list) || !list.length) {
    list = t.split('\n').map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim()).filter((l) => l.endsWith('?'));
  }
  return list
    .map((q) => String(q).replace(/\s+/g, ' ').trim())
    .filter((q) => q.length >= 10 && q.length <= 200)
    .map((q) => (q.endsWith('?') ? q : `${q}?`))
    .slice(0, 10);
}
