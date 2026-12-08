/** CMS ship adapter — autonomy=ship + approval; reversible webhook payload only. */

import { ACTION, assertAllowed, assertAutonomy } from '../policy.js';
import { resolveApiKey } from '../keys.js';
import { remember } from '../memory.js';

export const ROLE = 'fixer-cms';

export async function runFixerCms(db, site, { actor = 'agent' } = {}) {
  const auto = await assertAutonomy(db, site, 'ship');
  if (!auto.ok) {
    return { role: ROLE, skipped: true, reason: auto.reason, autonomy: auto.autonomy, tools_used: [] };
  }

  const gate = await assertAllowed(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    action: ACTION.CMS_WRITE,
    actor,
    payload: { domain: site.domain },
  });

  const secret = await resolveApiKey(db, site.organization_id, 'cms');
  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, action')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('category', ['missing_title', 'missing_meta_description', 'title_length'])
    .limit(3);

  const payload = {
    reversible: true,
    site: site.domain,
    changes: (issues || []).map((i) => ({
      issueId: i.id,
      url: i.url,
      action: i.action,
      previous: null,
    })),
  };

  let delivered = false;
  if (gate.allowed && secret.key && secret.key.startsWith('http')) {
    try {
      const res = await fetch(secret.key, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      delivered = res.ok;
    } catch {
      delivered = false;
    }
  }

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'cms_proposal',
    content: JSON.stringify(payload).slice(0, 4000),
    meta: { gate, delivered, hasWebhook: Boolean(secret.key) },
  });

  return {
    role: ROLE,
    skipped: false,
    approval: gate,
    delivered,
    changeCount: payload.changes.length,
    note: 'Applied ≠ Verified. Live prove must still pass after CMS accepts a write.',
    tools_used: ['issues', 'agent_approvals', 'agent_memories'],
  };
}
