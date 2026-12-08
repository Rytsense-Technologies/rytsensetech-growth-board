/** Outreach drafts — never sends without approval. */

import { ACTION, assertAllowed } from '../policy.js';
import { remember } from '../memory.js';

export const ROLE = 'outreach-drafter';

export async function draftOutreach(db, site, { channel = 'linkedin', audience = 'connectors', actor = 'agent' } = {}) {
  const gate = await assertAllowed(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    action: ACTION.OUTBOUND_MESSAGE,
    actor,
    payload: { channel, audience, domain: site.domain },
  });

  const draft = {
    channel,
    audience,
    subject: `Quick note about ${site.domain}`,
    body:
      `Hi — I noticed opportunities around ${site.domain}'s search presence. ` +
      `Happy to share a short SEO audit summary if useful. No pitch deck spam — just one concrete fix we can prove live.`,
    status: gate.allowed ? 'approved_to_send' : 'draft_pending_approval',
    approval: gate,
  };

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'outreach_draft',
    content: draft.body,
    meta: { channel, audience, approvalId: gate.approvalId || null, allowed: gate.allowed },
  });

  return {
    role: ROLE,
    draft,
    tools_used: ['agent_approvals', 'agent_memories'],
    note: gate.allowed
      ? 'Approval already granted — human still must confirm send in UI.'
      : 'Draft stored; approve in Agents control room before any send.',
  };
}
