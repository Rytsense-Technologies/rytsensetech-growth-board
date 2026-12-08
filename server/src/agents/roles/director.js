/** seo-director: turn analyst candidates into idempotent Team Tasks (autonomy >= task). */

import { assertAutonomy } from '../policy.js';

export const ROLE = 'seo-director';

function newTaskId() {
  return `T-ag-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export async function runDirector(db, site, analyst, { maxTasks = 15 } = {}) {
  const auto = await assertAutonomy(db, site, 'task');
  if (!auto.ok) {
    return {
      role: ROLE,
      skipped: true,
      reason: auto.reason,
      autonomy: auto.autonomy,
      created: [],
      linked: [],
      skippedRows: [],
      tools_used: ['site_agent_settings'],
    };
  }

  const created = [];
  const linked = [];
  const skippedRows = [];
  const candidates = (analyst && analyst.candidates) || [];

  for (const c of candidates.slice(0, maxTasks)) {
    const title = c.title;
    const { data: existing } = await db
      .from('tasks')
      .select('id, status')
      .eq('organization_id', site.organization_id)
      .eq('site_id', site.id)
      .eq('title', title)
      .neq('status', 'done')
      .limit(1)
      .maybeSingle();

    if (existing) {
      linked.push({ id: existing.id, title, issueId: c.id });
      continue;
    }

    const taskId = newTaskId();
    const details = [
      `Department agent created this task from open issue ${c.id}.`,
      c.url ? `URL: ${c.url}` : null,
      c.action ? `Suggested action: ${c.action}` : null,
      '',
      'After fixing on the live site, tick Addressed so live verify can run.',
    ]
      .filter(Boolean)
      .join('\n');

    const team =
      c.category && /psi|performance|lcp|cls|cwv/i.test(String(c.category))
        ? 'Development'
        : 'SEO';

    const { error } = await db.from('tasks').insert({
      id: taskId,
      organization_id: site.organization_id,
      site_id: site.id,
      issue_id: c.id || null,
      title,
      details,
      status: 'todo',
      priority: c.priority || 'high',
      team,
      source: 'agent-dept-daily',
    });
    if (error) {
      skippedRows.push({ title, error: error.message });
      continue;
    }
    await db.from('task_events').insert({
      task_id: taskId,
      organization_id: site.organization_id,
      actor: 'seo-director',
      from_status: null,
      to_status: 'todo',
      note: 'created by department agent wave',
    });
    created.push({ id: taskId, title, issueId: c.id, priority: c.priority, team });
  }

  return {
    role: ROLE,
    autonomy: auto.autonomy,
    created,
    linked,
    skipped: skippedRows,
    tools_used: ['tasks', 'task_events', 'issues', 'site_agent_settings'],
  };
}
