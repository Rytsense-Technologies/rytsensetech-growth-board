/** CMS ship adapter — autonomy=ship + approval; reversible webhook payload only. */

import { ACTION, assertAllowed, assertAutonomy } from '../policy.js';
import { resolveApiKey } from '../keys.js';
import { remember } from '../memory.js';
import { safeFetch } from '../net.js';

export const ROLE = 'fixer-cms';

export async function runFixerCms(db, site, { actor = 'agent' } = {}) {
  const auto = await assertAutonomy(db, site, 'ship');
  if (!auto.ok) {
    return { role: ROLE, skipped: true, reason: auto.reason, autonomy: auto.autonomy, tools_used: [] };
  }

  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, action')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('category', ['missing_title', 'missing_meta_description', 'title_length'])
    .order('id', { ascending: true })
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
  if (!payload.changes.length) {
    return { role: ROLE, skipped: true, reason: 'no_cms_changes', tools_used: ['issues'] };
  }

  // Approval covers exactly these changes on this site; any difference needs a new approval.
  const gate = await assertAllowed(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    action: ACTION.CMS_WRITE,
    actor,
    payload: { via: ROLE, domain: site.domain, changes: payload.changes },
  });

  const secret = await resolveApiKey(db, site.organization_id, 'cms');
  let delivered = false;
  let deliveryError = null;
  if (gate.allowed && secret.key && /^https:\/\//.test(secret.key)) {
    try {
      const res = await safeFetch(secret.key, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': gate.opKey || '' },
        body: JSON.stringify(payload),
      });
      delivered = res.ok;
      if (!res.ok) deliveryError = `webhook ${res.status}`;
    } catch (err) {
      // Ambiguous failure: the approval is consumed, so nothing re-sends automatically.
      deliveryError = String(err.message || err).slice(0, 200);
    }
  }

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'cms_proposal',
    content: JSON.stringify(payload).slice(0, 4000),
    meta: { gate, delivered, deliveryError, hasWebhook: Boolean(secret.key) },
  });

  return {
    role: ROLE,
    skipped: false,
    approval: gate,
    delivered,
    deliveryError,
    changeCount: payload.changes.length,
    note: 'Applied ≠ Verified. Live prove must still pass after CMS accepts a write.',
    tools_used: ['issues', 'agent_approvals', 'agent_memories'],
  };
}
