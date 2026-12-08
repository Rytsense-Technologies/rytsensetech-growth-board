/** Content writer — drafts one answer page per uncovered buyer question (any model, template fallback). */

import { getSiteAgentSettings, autonomyAtLeast } from '../settings.js';
import { completeFor, loadRouting } from '../../llm/router.js';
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
  const routing = await loadRouting(db, site.id);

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
    const llm = await completeFor(
      db,
      site.organization_id,
      ROLE,
      {
        system: SYSTEM,
        prompt: `Company: ${brand} (${site.domain}). Search intent: ${p.intent || 'informational'}.\nWrite the page answering: "${p.prompt}"`,
        maxTokens: 1800,
      },
      { fetchImpl, routing }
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
    // Second opinion from a different model (judge tier): flags invented claims before a human sees it.
    let review = null;
    if (llm.ok) review = await reviewDraft(db, site, { question: p.prompt, body, writer: llm.provider, routing, fetchImpl });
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
      publish_detail: review ? { review } : {},
      created_by: ROLE,
    };
    const { error } = await db.from('content_drafts').upsert(row, { onConflict: 'site_id,kind,slug' });
    if (error) errors.push(error.message);
    else drafts.push({ promptId: p.id, title: row.title, model: row.model, reviewScore: review?.score ?? null });
  }

  return { role: ROLE, drafts: drafts.length, items: drafts, errors: errors.slice(0, 5), tools_used: ['aeo_prompts', 'content_drafts', 'llm-gateway'] };
}

const REVIEW_SYSTEM = `You are a strict SEO editor reviewing an AI-written page before a human sees it.
Return ONLY JSON: {"score": 0-10, "issues": ["..."], "invented_claims": ["..."]}.
Score answer directness, factual caution (no invented stats/clients/prices), structure, and usefulness to a buyer.`;

export function parseReview(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const score = Math.max(0, Math.min(10, Number(j.score)));
    if (!Number.isFinite(score)) return null;
    return {
      score,
      issues: (Array.isArray(j.issues) ? j.issues : []).map(String).slice(0, 8),
      invented_claims: (Array.isArray(j.invented_claims) ? j.invented_claims : []).map(String).slice(0, 8),
    };
  } catch {
    return null;
  }
}

async function reviewDraft(db, site, { question, body, writer, routing, fetchImpl }) {
  // Prefer a reviewer from a different provider than the writer (model diversity catches more).
  const { resolveChain } = await import('../../llm/router.js');
  const { complete } = await import('../../llm/gateway.js');
  const chain = resolveChain('content-reviewer', routing);
  const order = [...chain.order.filter((p) => p !== writer), writer];
  const out = await complete(
    db,
    site.organization_id,
    { system: REVIEW_SYSTEM, prompt: `Question: ${question}\n\nPage:\n${body.slice(0, 12000)}`, maxTokens: 500 },
    { order, models: chain.models, fetchImpl }
  );
  if (!out.ok) return null;
  const parsed = parseReview(out.text);
  return parsed ? { ...parsed, reviewer: `${out.provider}:${out.model}` } : null;
}
