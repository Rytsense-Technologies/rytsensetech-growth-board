/** seo-recon: gather connection state + open issue counts. */

export const ROLE = 'seo-recon';

export async function runRecon(db, site) {
  const tools = [];
  const { data: connections } = await db
    .from('connections')
    .select('provider, status, last_sync_at, last_error, external_property_id')
    .eq('site_id', site.id);
  tools.push('connections');

  const { count: openIssues } = await db
    .from('issues')
    .select('id', { count: 'exact', head: true })
    .eq('site_id', site.id)
    .eq('status', 'open');
  tools.push('issues');

  const { count: openTasks } = await db
    .from('tasks')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', site.organization_id)
    .neq('status', 'done');
  tools.push('tasks');

  const providers = Object.fromEntries(
    (connections || []).map((c) => [c.provider, { status: c.status, last_sync_at: c.last_sync_at, error: c.last_error }])
  );

  return {
    role: ROLE,
    domain: site.domain,
    providers,
    openIssues: openIssues || 0,
    openTasks: openTasks || 0,
    tools_used: tools,
    ready: Boolean(providers.gsc?.status === 'connected' || providers.ga4?.status === 'connected'),
  };
}
