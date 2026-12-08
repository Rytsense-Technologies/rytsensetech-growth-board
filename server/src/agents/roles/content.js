/** Content ideas / refresh briefs from GSC query + page data. */

import { upsertIssue } from '../issues-write.js';

export const ROLE = 'content';

export async function runContent(db, site) {
  const { data: queries } = await db
    .from('search_queries')
    .select('query, clicks, impressions, ctr, position')
    .eq('site_id', site.id)
    .order('impressions', { ascending: false })
    .limit(40);

  const written = [];
  for (const q of queries || []) {
    const pos = Number(q.position);
    const impr = Number(q.impressions);
    if (!q.query || !(impr > 50) || !(pos >= 4 && pos <= 20)) continue;
    written.push(
      await upsertIssue(db, site, {
        department: 'content',
        key: `refresh:${q.query}`,
        category: 'content_refresh',
        category_label: 'Content refresh opportunity',
        url: null,
        action: `Refresh or expand content targeting “${q.query}”`,
        note: `position=${pos} impressions=${impr} ctr=${q.ctr} clicks=${q.clicks}`,
        priority: pos <= 10 ? 'high' : 'medium',
      })
    );
    if (written.length >= 12) break;
  }

  return {
    role: ROLE,
    candidates: written.length,
    written: written.filter((w) => w.ok).length,
    tools_used: ['search_queries', 'issues'],
  };
}
