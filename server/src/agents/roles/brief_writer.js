/** Attach long-form fix briefs onto open high-priority issues (Anthropic when keyed). */

import { resolveApiKey } from '../keys.js';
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

  const keyInfo = await resolveApiKey(db, site.organization_id, 'anthropic');
  const briefs = [];

  for (const issue of issues) {
    let brief =
      `Fix brief for ${issue.category || 'issue'} on ${issue.url || 'n/a'}.\n` +
      `Suggested action: ${issue.action || 'Triage and fix'}.\n` +
      `Evidence note: ${issue.note || 'n/a'}.\n` +
      `After shipping live, tick Addressed so verify can prove the fix.`;

    if (keyInfo.key) {
      try {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': keyInfo.key,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model:
              process.env.ANTHROPIC_MODEL && process.env.ANTHROPIC_MODEL !== 'auto'
                ? process.env.ANTHROPIC_MODEL
                : 'claude-sonnet-4-20250514',
            max_tokens: 400,
            messages: [
              {
                role: 'user',
                content: `Write a short SEO fix brief (steps + acceptance checks) for: ${JSON.stringify(issue)}. No invented metrics.`,
              },
            ],
          }),
        });
        if (res.ok) {
          const body = await res.json();
          const text = (body.content || []).map((c) => c.text).filter(Boolean).join('\n');
          if (text) brief = text.slice(0, 4000);
        }
      } catch {
        /* keep template brief */
      }
    }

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

    briefs.push({ issueId: issue.id, chars: brief.length, llm: Boolean(keyInfo.key) });
  }

  return {
    role: ROLE,
    briefs: briefs.length,
    keySource: keyInfo.source,
    tools_used: ['issues', 'issue_reviews', keyInfo.key ? 'anthropic' : null].filter(Boolean),
  };
}
