/** Rank watch — GSC position movement only (measured, not attributed). */

import { remember } from '../memory.js';

export const ROLE = 'rank-watch';

export async function runRankWatch(db, site) {
  const { data: pages } = await db
    .from('search_pages')
    .select('page, clicks, impressions, position')
    .eq('site_id', site.id)
    .order('impressions', { ascending: false })
    .limit(30);

  const { data: queries } = await db
    .from('search_queries')
    .select('query, clicks, impressions, position')
    .eq('site_id', site.id)
    .order('impressions', { ascending: false })
    .limit(30);

  const summary = {
    topPages: (pages || []).slice(0, 10),
    topQueries: (queries || []).slice(0, 10),
    note: 'Measured from Search Console store — not a guarantee of ranking gains.',
  };

  await remember(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    agentRole: ROLE,
    kind: 'rank_watch',
    content: `Tracked ${(pages || []).length} pages and ${(queries || []).length} queries from GSC store.`,
    meta: summary,
  });

  return { role: ROLE, ...summary, tools_used: ['search_pages', 'search_queries', 'agent_memories'] };
}
