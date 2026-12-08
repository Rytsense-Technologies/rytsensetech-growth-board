/** Content writer — drafts one answer page per uncovered buyer question (any model, template fallback). */

import { getSiteAgentSettings, autonomyAtLeast } from '../settings.js';
import { complete } from '../../llm/gateway.js';
import { faqJsonLd, leadParagraph, slugify, templateDraft } from '../aeo-lib.js';

export const ROLE = 'content-writer';

const SYSTEM = `You are a senior SEO + AEO content writer. Write pages that AI answer engines (ChatGPT, Perplexity, Gemini, Google AI Overviews) can quote.
Rules: open with a direct 40-60 word answer; use H2 sections; include a short comparison/criteria list; end with a 3-question FAQ (### question + answer).
Never invent statistics, clients, prices or awards — where proof is needed write [ADD PROOF: ...]. Output Markdown only, starting with an H1.`;

export async function runContentWriter(db, site, { limit = 3, fetchImpl } = {}) {
  const settings = await getSiteAgentSettings(db, site);
  if (!autonomyAtLeast(settings.autonomy, 'suggest')) {
    return { role: ROLE, skipped: true, reason: 'autonomy_off', tools_used: [] };
  }
  const brand = settings.brand_name || site.name;

  const { data: prompts } = await db
    .from('aeo_prompts')
    .select('id, prompt, intent')
    .eq('site_id', site.id)
    .eq('status', 'active')
    .order('impressions', { ascending: false, nullsFirst: false })
    .limit(50);
  const { data: existing } = await db.from('content_drafts').select('prompt_id').eq('site_id', site.id);
  const done = new Set((existing || []).map((d) => d.prompt_id).filter(Boolean));

  // Prefer prompts flagged invisible by ai-visibility.
  const { data: invisible } = await db
    .from('issues')
    .select('id')
    .eq('site_id', site.id)
    .eq('category', 'ai_invisible')
    .eq('status', 'open');
  const invisibleIds = new Set((invisible || []).map((i) => String(i.id).split('invisible:')[1]).filter(Boolean));
  const todo = (prompts || [])
    .filter((p) => !done.has(p.id))
    .sort((a, b) => Number(invisibleIds.has(b.id)) - Number(invisibleIds.has(a.id)))
    .slice(0, limit);

  const drafts = [];
  const errors = [];
  for (const p of todo) {
    const llm = await complete(
      db,
      site.organization_id,
      {
        system: SYSTEM,
        prompt: `Company: ${brand} (${site.domain}). Search intent: ${p.intent || 'informational'}.\nWrite the page answering: "${p.prompt}"`,
        maxTokens: 1800,
      },
      { fetchImpl }
    );
    let title;
    let body;
    let meta;
    if (llm.ok) {
      body = llm.text.trim();
      title = ((body.match(/^#\s+(.+)$/m) || [])[1] || p.prompt).trim();
      meta = leadParagraph(body).slice(0, 155);
    } else {
      const t = templateDraft({ question: p.prompt, brand, domain: site.domain });
      ({ title, body_md: body, meta_description: meta } = t);
      if (llm.errors?.length) errors.push(...llm.errors.slice(0, 2));
    }
    const row = {
      organization_id: site.organization_id,
      site_id: site.id,
      prompt_id: p.id,
      kind: 'aeo_page',
      title: title.slice(0, 200),
      slug: slugify(title),
      meta_description: meta,
      body_md: body.slice(0, 60000),
      schema_jsonld: faqJsonLd(p.prompt, leadParagraph(body)),
      status: 'draft',
      model: llm.ok ? `${llm.provider}:${llm.model}` : 'template',
      created_by: ROLE,
    };
    const { error } = await db.from('content_drafts').upsert(row, { onConflict: 'site_id,kind,slug' });
    if (error) errors.push(error.message);
    else drafts.push({ promptId: p.id, title: row.title, model: row.model });
  }

  return { role: ROLE, drafts: drafts.length, items: drafts, errors: errors.slice(0, 5), tools_used: ['aeo_prompts', 'content_drafts', 'llm-gateway'] };
}
