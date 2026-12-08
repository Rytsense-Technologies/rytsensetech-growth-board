/** Approval / autonomy gates for agent actions. */

import { autonomyAtLeast, getSiteAgentSettings } from './settings.js';

export const ACTION = {
  BROWSER_LOGIN: 'browser_login',
  OUTBOUND_MESSAGE: 'outbound_message',
  DESTRUCTIVE: 'destructive',
  CREATE_TASK: 'create_task',
  RUN_WAVE: 'run_wave',
  OPEN_PR: 'open_pr',
  CMS_WRITE: 'cms_write',
  SITEWIDE_INDEXING: 'sitewide_indexing',
};

const AUTO_ALLOW = new Set([ACTION.CREATE_TASK, ACTION.RUN_WAVE]);

const ALWAYS_APPROVE = new Set([
  ACTION.OUTBOUND_MESSAGE,
  ACTION.DESTRUCTIVE,
  ACTION.SITEWIDE_INDEXING,
  ACTION.BROWSER_LOGIN,
]);

export function requiresApproval(action) {
  if (ALWAYS_APPROVE.has(action)) return true;
  if (action === ACTION.OPEN_PR || action === ACTION.CMS_WRITE) return true;
  return !AUTO_ALLOW.has(action);
}

export async function assertAutonomy(db, site, neededLevel) {
  const settings = await getSiteAgentSettings(db, site);
  const ok = autonomyAtLeast(settings.autonomy, neededLevel);
  return {
    ok,
    autonomy: settings.autonomy,
    needed: neededLevel,
    settings,
    reason: ok
      ? null
      : `autonomy=${settings.autonomy} is below required ${neededLevel}`,
  };
}

export async function assertAllowed(db, { organizationId, siteId, action, actor, payload }) {
  if (action === ACTION.CREATE_TASK || action === ACTION.RUN_WAVE) {
    return { allowed: true, mode: 'auto' };
  }
  if (!requiresApproval(action)) {
    return { allowed: true, mode: 'auto' };
  }
  if (!db) {
    return { allowed: false, mode: 'denied', reason: 'database_required_for_approval' };
  }
  const { data, error } = await db
    .from('agent_approvals')
    .select('id, status')
    .eq('organization_id', organizationId)
    .eq('kind', action)
    .eq('status', 'approved')
    .order('decided_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { allowed: false, mode: 'denied', reason: error.message };
  if (data) return { allowed: true, mode: 'approved', approvalId: data.id };

  const { data: pending, error: pErr } = await db
    .from('agent_approvals')
    .insert({
      organization_id: organizationId,
      site_id: siteId || null,
      kind: action,
      status: 'pending',
      payload: payload || {},
      created_by: actor || 'agent',
    })
    .select('id')
    .single();
  if (pErr) return { allowed: false, mode: 'denied', reason: pErr.message };
  return {
    allowed: false,
    mode: 'pending_approval',
    approvalId: pending.id,
    reason: `${action} requires human approval before the agent may proceed`,
  };
}

export function policySummary() {
  return {
    autoAllow: [...AUTO_ALLOW],
    alwaysApproval: [...ALWAYS_APPROVE],
    autonomyLevels: ['off', 'suggest', 'task', 'pr', 'ship'],
    note: 'Default autonomy=suggest (issues/briefs). task creates Team Tasks. pr/ship need higher autonomy + approvals for risky acts.',
  };
}
