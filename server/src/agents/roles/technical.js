/** Technical SEO specialist — triage crawl/GSC indexability-style issues. */

export const ROLE = 'technical';

export async function runTechnical(db, site) {
  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, priority, status, source')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('category', ['noindex', 'robots', 'sitemap', '403', '404', '500', 'soft404', 'crawl_error']);

  const list = issues || [];
  return {
    role: ROLE,
    count: list.length,
    focus: list.slice(0, 20).map((i) => ({ id: i.id, category: i.category, url: i.url, priority: i.priority })),
    tools_used: ['issues'],
    note: 'Prioritize indexability and server errors before on-page polish.',
  };
}
