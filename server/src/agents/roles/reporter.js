/** Executive weekly synthesis into agent memory (Report-shaped). */

import { remember } from '../memory.js';

export const ROLE = 'reporter';

export async function runReporter(db, site, steps = []) {
  const { count: openIssues } = await db
    .from('issues')
    .select('id', { count: 'exact', head: true })
    .eq('site_id', site.id)
    .eq('status', 'open');

  const { count: openTasks } = await db
    .from('tasks')
    .select('id', { count: 'exact', head: true })
    .eq('site_id', site.id)
    .neq('status', 'done');

  const deptCounts = {};
  for (const s of steps) {
    if (s?.role || s?.name) deptCounts[s.role || s.name] = s.count ?? s.written ?? s.pages ?? 1;
  }

  const content = [
    `# SEO Board agent report — ${site.domain}`,
    ``,
    `- Open issues: ${openIssues || 0}`,
    `- Open tasks: ${openTasks || 0}`,
    `- Departments touched: ${Object.keys(deptCounts).join(', ') || 'n/a'}`,
    ``,
    `Ranking gains are measured later in GSC (rank-watch). Do not claim attribution without 28+ days of data.`,
  ].join('\n');

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'executive_report',
    content,
    meta: { openIssues, openTasks, deptCounts },
  });

  return {
    role: ROLE,
    openIssues: openIssues || 0,
    openTasks: openTasks || 0,
    tools_used: ['issues', 'tasks', 'agent_memories'],
  };
}
