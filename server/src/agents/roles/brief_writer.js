/** Attach long-form fix briefs onto open high-priority issues (Anthropic when keyed). */

import { completeFor, loadRouting } from '../../llm/router.js';
import { recallPlaybooks, playbookPrompt } from '../playbooks.js';
import { autonomyAtLeast, getSiteAgentSettings } from '../settings.js';

export const ROLE = 'brief-writer';

export async function runBriefWriter(db, site, { limit = 5 } = {}) {
  const settings = await getSiteAgentSettings(db, site);
  if (!autonomyAtLeast(settings.autonomy, 'suggest')) {
    return { role: ROLE, skipped: true, reason: 'autonomy_off', tools_used: [] };
  }

  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, action, note, priority')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('priority', ['critical', 'high'])
    .limit(limit);

  if (!(issues || []).length) {
    return { role: ROLE, briefs: 0, tools_used: ['issues'] };
  }

  const routing = await loadRouting(db, site.id);
  const briefs = [];

  for (const issue of issues) {
    let usedModel = null;
    // Hermes-style learning: reuse what already worked (Verified fixes) for this kind of issue.
    const playbooks = await recallPlaybooks(db, site, issue.category);
    const playbookText = playbookPrompt(playbooks);
    let brief =
      `Fix brief for ${issue.category || 'issue'} on ${issue.url || 'n/a'}.\n` +
      `Suggested action: ${issue.action || 'Triage and fix'}.\n` +
      `Evidence note: ${issue.note || 'n/a'}.\n` +
      `After shipping live, tick Addressed so verify can prove the fix.` +
      (playbooks.length ? `\n\nWhat worked before (verified):\n${playbooks.map((p) => `- ${p.content.slice(0, 300)}`).join('\n')}` : '');

    const llm = await completeFor(db, site.organization_id, ROLE, {
      prompt: `Write a short SEO fix brief (steps + acceptance checks) for: ${JSON.stringify(issue)}. No invented metrics.${playbookText}`,
      maxTokens: 500,
    }, { routing });
    if (llm.ok && llm.text) brief = llm.text.slice(0, 4000);
    usedModel = llm.ok ? `${llm.provider}:${llm.model}` : usedModel;

    await db.from('issue_reviews').insert({
      issue_id: issue.id,
      organization_id: site.organization_id,
      why: `Department agent brief (${issue.priority})`,
      fix: brief,
      owner_team: 'SEO',
      effort: 'm',
      observed_status: 'open',
      agents: [ROLE],
    });

    briefs.push({ issueId: issue.id, chars: brief.length, model: usedModel, playbooks: playbooks.length });
  }

  return {
    role: ROLE,
    briefs: briefs.length,
    tools_used: ['issues', 'issue_reviews', 'llm-router', 'playbooks'],
  };
}
