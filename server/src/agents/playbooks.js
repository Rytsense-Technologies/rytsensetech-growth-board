/**
 * Playbooks — Hermes-style learning loop for the SEO department.
 *
 * When a human ticks Addressed and live verify CONFIRMS the fix, the agent turns that
 * evidence into a reusable playbook ("for <category>, this fix worked, proven by <check>").
 * Brief-writer and content agents recall matching playbooks first, so the department gets
 * better with every verified fix. Playbooks can be exported in the open agentskills.io
 * SKILL.md format so OpenClaw / Hermes / Claude agents can reuse them too.
 */

export const ROLE = 'playbook-learner';

function categoryOf(ack, issue) {
  return (
    (issue && issue.category) ||
    ack.claim_snapshot?.category ||
    ack.claim_snapshot?.kind ||
    ack.source_kind ||
    'general'
  );
}

/** Pure: build the playbook text from a confirmed acknowledgement + issue + latest fix brief. */
export function buildPlaybook({ ack, issue, review }) {
  const category = categoryOf(ack, issue);
  const fix = (review && review.fix) || issue?.action || ack.claim_snapshot?.action || 'Fix applied';
  const proof = ack.verify_detail?.summary || ack.verify_detail?.reason || (ack.verify_detail?.status ? `live status ${ack.verify_detail.status}` : 'live verify confirmed');
  const url = issue?.url || ack.claim_snapshot?.url || null;
  const content = [
    `When: ${category}${url ? ` (e.g. ${url})` : ''}`,
    `Do: ${String(fix).replace(/\s+/g, ' ').slice(0, 600)}`,
    `Proven by: ${String(proof).slice(0, 200)}`,
  ].join('\n');
  return { category, content, url };
}

/** Learn playbooks from newly confirmed fixes for a site. Idempotent per acknowledgement. */
export async function learnFromVerified(db, site, { limit = 25 } = {}) {
  const { data: acks, error } = await db
    .from('acknowledgements')
    .select('id, source_kind, source_id, claim_snapshot, verify_status, verify_detail, verified_at')
    .eq('site_id', site.id)
    .eq('verify_status', 'confirmed')
    .order('verified_at', { ascending: false })
    .limit(limit);
  if (error) return { role: ROLE, learned: 0, error: error.message, tools_used: ['acknowledgements'] };

  const { data: existing } = await db
    .from('agent_memories')
    .select('meta')
    .eq('organization_id', site.organization_id)
    .eq('kind', 'playbook')
    .limit(1000);
  const seen = new Set((existing || []).map((m) => m.meta && m.meta.ackId).filter(Boolean));

  let learned = 0;
  for (const ack of acks || []) {
    if (seen.has(ack.id)) continue;
    let issue = null;
    let review = null;
    if (ack.source_kind === 'gsc_issue' || ack.source_kind === 'audit_finding') {
      const { data } = await db.from('issues').select('id, category, url, action').eq('id', ack.source_id).maybeSingle();
      issue = data || null;
      if (issue) {
        const { data: rv } = await db
          .from('issue_reviews')
          .select('fix, created_at')
          .eq('issue_id', issue.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        review = rv || null;
      }
    }
    const pb = buildPlaybook({ ack, issue, review });
    const { error: wErr } = await db.from('agent_memories').insert({
      organization_id: site.organization_id,
      site_id: site.id,
      agent_role: ROLE,
      kind: 'playbook',
      content: pb.content,
      meta: { ackId: ack.id, category: pb.category, url: pb.url, verifiedAt: ack.verified_at },
    });
    if (!wErr) learned += 1;
  }
  return { role: ROLE, learned, confirmedSeen: (acks || []).length, tools_used: ['acknowledgements', 'issues', 'issue_reviews', 'agent_memories'] };
}

/** Recall playbooks for a category, org-wide (fixes transfer across a company's sites). */
export async function recallPlaybooks(db, site, category, { limit = 3 } = {}) {
  if (!db || !site) return [];
  const { data, error } = await db
    .from('agent_memories')
    .select('content, meta, created_at')
    .eq('organization_id', site.organization_id)
    .eq('kind', 'playbook')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error || !data) return [];
  const cat = String(category || '').toLowerCase();
  return data.filter((m) => String(m.meta?.category || '').toLowerCase() === cat).slice(0, limit);
}

export function playbookPrompt(playbooks) {
  if (!playbooks || !playbooks.length) return '';
  return `\n\nFixes that were live-verified for this issue type before (prefer these steps):\n${playbooks.map((p) => `- ${p.content.replace(/\n/g, ' | ')}`).join('\n')}`;
}

/** Export playbooks as an agentskills.io-style SKILL.md (usable by OpenClaw, Hermes, Claude). */
export function playbooksToSkillMd({ orgName = 'SEO Board', playbooks = [] }) {
  const byCat = {};
  for (const p of playbooks) (byCat[p.meta?.category || 'general'] ||= []).push(p);
  const lines = [
    '---',
    'name: seo-verified-playbooks',
    `description: Live-verified SEO fixes learned by ${orgName}'s SEO Board agents. Use when fixing an SEO issue of a listed type.`,
    '---',
    '',
    `# Verified SEO playbooks (${orgName})`,
    '',
    'Each entry was applied on a real site and confirmed by a live re-check. Prefer these steps; always re-verify after shipping.',
    '',
  ];
  for (const [cat, list] of Object.entries(byCat)) {
    lines.push(`## ${cat}`, '');
    for (const p of list.slice(0, 20)) lines.push(`- ${p.content.replace(/\n/g, '; ')}`);
    lines.push('');
  }
  return lines.join('\n');
}
