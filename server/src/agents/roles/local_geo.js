/** Local / geo opportunities from stored ops-style snapshots when present. */

import { upsertIssue } from '../issues-write.js';

export const ROLE = 'local-geo';

export async function runLocalGeo(db, site) {
  const { data: snap } = await db
    .from('site_snapshots')
    .select('document, updated_at')
    .eq('site_id', site.id)
    .eq('kind', 'ops')
    .maybeSingle();

  const written = [];
  const doc = snap?.document || null;
  if (!doc) {
    return {
      role: ROLE,
      skipped: true,
      reason: 'no_ops_snapshot',
      tools_used: ['site_snapshots'],
    };
  }

  // Soft signal: if ops snapshot mentions geo/markets with weak pages, open a review task issue.
  const markets = doc.markets || doc.geo || doc.cities || [];
  const list = Array.isArray(markets) ? markets.slice(0, 8) : [];
  for (const m of list) {
    const name = typeof m === 'string' ? m : m.name || m.market || null;
    if (!name) continue;
    written.push(
      await upsertIssue(db, site, {
        department: 'local_geo',
        key: `geo-review:${name}`,
        category: 'geo_opportunity',
        category_label: 'Geo / local review',
        action: `Review local/geo landing coverage for ${name}`,
        note: 'Generated from ops snapshot — validate with live GSC geo cuts.',
        priority: 'medium',
      })
    );
  }

  return {
    role: ROLE,
    skipped: false,
    written: written.filter((w) => w.ok).length,
    tools_used: ['site_snapshots', 'issues'],
  };
}
