/** Question miner — buyer questions from GSC queries + seeds → aeo_prompts. */

import { getSiteAgentSettings } from '../settings.js';
import { classifyIntent, isQuestionLike, seedQuestions, toQuestion } from '../aeo-lib.js';

export const ROLE = 'question-miner';

export async function runQuestionMiner(db, site, { limit } = {}) {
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

  if (!rows.length) return { role: ROLE, prompts: 0, tools_used: ['search_queries'] };
  const { error } = await db.from('aeo_prompts').upsert(rows, { onConflict: 'site_id,prompt', ignoreDuplicates: true });
  return {
    role: ROLE,
    prompts: rows.length,
    fromGsc: rows.filter((r) => r.source === 'gsc').length,
    error: error ? error.message : undefined,
    tools_used: ['search_queries', 'aeo_prompts'],
  };
}
