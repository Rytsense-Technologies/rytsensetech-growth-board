/** On-page specialist — titles, meta, headings clusters. */

export const ROLE = 'onpage';

export async function runOnpage(db, site) {
  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, priority, note')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('category', ['missing_title', 'title_length', 'missing_meta_description', 'missing_h1', 'multiple_h1']);

  const byCat = {};
  for (const i of issues || []) {
    byCat[i.category] = (byCat[i.category] || 0) + 1;
  }
  return {
    role: ROLE,
    count: (issues || []).length,
    byCategory: byCat,
    sample: (issues || []).slice(0, 15),
    tools_used: ['issues'],
  };
}
