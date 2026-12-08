/** verify-runner: spot-check a sample of open high-priority URLs with live HTTP. */

import { safeFetch } from '../net.js';

export const ROLE = 'verify-runner';

export async function runVerifySample(db, site, { limit = 5 } = {}) {
  const { data: issues } = await db
    .from('issues')
    .select('id, url, category, priority')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .not('url', 'is', null)
    .limit(40);

  const httpUrls = (issues || []).filter((i) => String(i.url || '').startsWith('http')).slice(0, limit);
  const probes = [];
  for (const issue of httpUrls) {
    try {
      const res = await safeFetch(issue.url, { method: 'GET', timeoutMs: 12000 });
      probes.push({
        issueId: issue.id,
        url: issue.url,
        category: issue.category,
        finalStatus: res.status,
        ok: res.status >= 200 && res.status < 400,
      });
    } catch (err) {
      probes.push({
        issueId: issue.id,
        url: issue.url,
        category: issue.category,
        error: String(err.message || err).slice(0, 200),
        ok: false,
      });
    }
  }

  return {
    role: ROLE,
    domain: site.domain,
    probed: probes.length,
    stillBroken: probes.filter((p) => !p.ok).length,
    probes,
    tools_used: ['live_http'],
  };
}
