/** Website fixer — open a PR brief / gh pr when github connected. Never merges. */

import { ACTION, assertAllowed, assertAutonomy } from '../policy.js';
import { resolveApiKey } from '../keys.js';
import { getSiteAgentSettings } from '../settings.js';
import { remember } from '../memory.js';

export const ROLE = 'fixer-pr';

export async function runFixerPr(db, site, { actor = 'agent' } = {}) {
  const auto = await assertAutonomy(db, site, 'pr');
  if (!auto.ok) {
    return { role: ROLE, skipped: true, reason: auto.reason, autonomy: auto.autonomy, tools_used: [] };
  }

  const settings = auto.settings || (await getSiteAgentSettings(db, site));
  if (!settings.repo_url) {
    return { role: ROLE, skipped: true, reason: 'repo_url_not_configured', tools_used: ['site_agent_settings'] };
  }

  const { data: tasks } = await db
    .from('tasks')
    .select('id, title, details, priority')
    .eq('site_id', site.id)
    .neq('status', 'done')
    .eq('team', 'SEO')
    .order('id', { ascending: true })
    .limit(5);

  // Approval covers this repo + exactly these tasks on this site.
  const gate = await assertAllowed(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    action: ACTION.OPEN_PR,
    actor,
    payload: { repo_url: settings.repo_url, domain: site.domain, taskIds: (tasks || []).map((t) => t.id) },
  });

  const branch = `seo-board/agent-fix-${Date.now().toString(36)}`;
  const body = [
    `## SEO Board agent PR proposal`,
    ``,
    `Site: ${site.domain}`,
    `Autonomy: ${settings.autonomy}`,
    ``,
    `### Proposed tasks`,
    ...(tasks || []).map((t) => `- [${t.id}] ${t.title}`),
    ``,
    `This agent **does not merge**. Human review required.`,
  ].join('\n');

  let gh = null;
  const token = await resolveApiKey(db, site.organization_id, 'github');
  if (gate.allowed && token.key && settings.repo_url.includes('github.com')) {
    // Record intent only unless GH API create is wired with owner/repo parse — keep safe stub payload.
    gh = {
      mode: 'proposal_recorded',
      repo_url: settings.repo_url,
      branch,
      note: 'Token present — open PR manually or extend with GitHub API createPullRequest in a follow-up deploy.',
    };
  }

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'pr_proposal',
    content: body,
    meta: { branch, gate, gh, repo_url: settings.repo_url },
  });

  return {
    role: ROLE,
    skipped: false,
    approval: gate,
    branch,
    taskCount: (tasks || []).length,
    github: gh,
    tools_used: ['site_agent_settings', 'tasks', 'agent_approvals', 'agent_memories'],
  };
}
