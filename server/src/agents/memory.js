/** Persist short agent memories + wrap agent_runs logging. */

export async function remember(db, { organizationId, siteId, agentRole, kind = 'note', content, meta = {} }) {
  if (!db || !organizationId || !content) return null;
  const { data, error } = await db
    .from('agent_memories')
    .insert({
      organization_id: organizationId,
      site_id: siteId || null,
      agent_role: agentRole || 'orchestrator',
      kind,
      content: String(content).slice(0, 8000),
      meta,
    })
    .select('id')
    .single();
  if (error) {
    console.warn('[agents/memory]', error.message);
    return null;
  }
  return data;
}

export async function recall(db, { organizationId, siteId, agentRole, limit = 20 }) {
  if (!db || !organizationId) return [];
  let q = db
    .from('agent_memories')
    .select('id, agent_role, kind, content, meta, created_at')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (siteId) q = q.eq('site_id', siteId);
  if (agentRole) q = q.eq('agent_role', agentRole);
  const { data, error } = await q;
  if (error) return [];
  return data || [];
}

export async function logRun(db, { organizationId, siteId, kind, status, detail }) {
  if (!db || !organizationId) return null;
  const { data, error } = await db
    .from('agent_runs')
    .insert({
      organization_id: organizationId,
      site_id: siteId || null,
      kind: kind || 'agent-wave',
      status: status || 'succeeded',
      detail: detail || {},
    })
    .select('id, created_at')
    .single();
  if (error) {
    console.warn('[agents/logRun]', error.message);
    return null;
  }
  return data;
}

export async function listRuns(db, { organizationId, siteId, limit = 30 }) {
  if (!db) return [];
  let q = db
    .from('agent_runs')
    .select('id, organization_id, site_id, kind, status, detail, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (organizationId) q = q.eq('organization_id', organizationId);
  if (siteId) q = q.eq('site_id', siteId);
  const { data, error } = await q;
  if (error) return [];
  return data || [];
}
