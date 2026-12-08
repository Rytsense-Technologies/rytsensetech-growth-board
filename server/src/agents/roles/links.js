/** Internal links / broken URL specialist. */

import { upsertIssue } from '../issues-write.js';

export const ROLE = 'links';

export async function runLinks(db, site) {
  const { data: broken } = await db
    .from('issues')
    .select('id, category, url, priority')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .in('category', ['404', '410', 'crawl_error']);

  const { data: pages } = await db
    .from('search_pages')
    .select('page, clicks, impressions, position')
    .eq('site_id', site.id)
    .order('impressions', { ascending: false })
    .limit(15);

  const written = [];
  for (const p of pages || []) {
    if (!p.page) continue;
    if (Number(p.impressions) > 100 && Number(p.clicks) < 2) {
      written.push(
        await upsertIssue(db, site, {
          department: 'links',
          key: `orphan-or-weak:${p.page}`,
          category: 'internal_link_opportunity',
          category_label: 'Internal link opportunity',
          url: p.page,
          action: 'Add internal links from related high-authority pages',
          note: `impressions=${p.impressions} clicks=${p.clicks} position=${p.position}`,
          priority: 'medium',
        })
      );
    }
  }

  return {
    role: ROLE,
    brokenCount: (broken || []).length,
    opportunitiesWritten: written.filter((w) => w.ok).length,
    tools_used: ['issues', 'search_pages'],
  };
}
