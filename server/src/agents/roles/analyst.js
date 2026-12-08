/** seo-analyst: rank open GSC-style issues for tasking. */

export const ROLE = 'seo-analyst';

const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

export async function runAnalyst(db, site, { limit = 40 } = {}) {
  const { data: issues, error } = await db
    .from('issues')
    .select('id, category, url, action, note, priority, status')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .limit(200);
  if (error) throw new Error(error.message);

  const highFirst = (issues || []).filter((i) => {
    const p = String(i.priority || '').toLowerCase();
    return p === 'critical' || p === 'high' || ['404', '403', 'error', 'soft404'].includes(String(i.category || '').toLowerCase());
  });
  const pool = highFirst.length ? highFirst : issues || [];
  const ranked = pool
    .slice()
    .sort((a, b) => {
      const pa = PRIORITY_RANK[String(a.priority || '').toLowerCase()] ?? 9;
      const pb = PRIORITY_RANK[String(b.priority || '').toLowerCase()] ?? 9;
      if (pa !== pb) return pa - pb;
      return String(a.category).localeCompare(String(b.category));
    })
    .slice(0, limit);

  return {
    role: ROLE,
    candidates: ranked.map((i) => ({
      id: i.id,
      category: i.category,
      url: i.url,
      action: i.action,
      priority: i.priority || (['404', '403', 'error'].includes(i.category) ? 'high' : 'medium'),
      title: `[GSC ${i.category}] ${i.url || i.action || i.id}`.slice(0, 200),
    })),
    tools_used: ['issues'],
  };
}
