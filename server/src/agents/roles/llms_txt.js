/** llms.txt agent — checks for /llms.txt and drafts one from sitemap/homepage pages. */

import { buildLlmsTxt, parseSitemapUrls } from '../aeo-lib.js';
import { upsertIssue } from '../issues-write.js';
import { safeFetch } from '../net.js';

export const ROLE = 'llms-txt';

async function get(url, fetchImpl, timeoutMs = 10000) {
  try {
    const res = await fetchImpl(url, { method: 'GET', timeoutMs, headers: { 'user-agent': 'SEOBoardAgent/1.0' } });
    return { status: res.status, text: (await res.text()).slice(0, 500000) };
  } catch {
    return { status: 0, text: '' };
  }
}

function sameHostUrl(u, host) {
  try {
    return new URL(u).hostname.replace(/^www\./, '') === host.replace(/^www\./, '');
  } catch {
    return false;
  }
}

function meta(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim() || '';
  const description =
    (html.match(/name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
      html.match(/content=["']([^"']*)["'][^>]*name=["']description["']/i) || [])[1] || '';
  return { title, description };
}

export async function runLlmsTxt(db, site, { fetchImpl = safeFetch, pageLimit = 25 } = {}) {
  const host = String(site.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!host.includes('.')) return { role: ROLE, skipped: true, reason: 'invalid_domain', tools_used: [] };
  const origin = `https://${host}`;

  const existing = await get(`${origin}/llms.txt`, fetchImpl);
  const hasLlms = existing.status === 200 && /^#\s/m.test(existing.text) && !/<html/i.test(existing.text);

  const home = await get(`${origin}/`, fetchImpl);
  const homeMeta = meta(home.text);
  const sm = await get(`${origin}/sitemap.xml`, fetchImpl);
  let urls = parseSitemapUrls(sm.text, pageLimit * 3);
  // sitemap index → first child sitemap
  if (urls.length && urls.every((u) => /\.xml(\?|$)/i.test(u)) && sameHostUrl(urls[0], host)) {
    const child = await get(urls[0], fetchImpl);
    urls = parseSitemapUrls(child.text, pageLimit * 3);
  }
  // Only fetch sitemap entries on the site's own host (sitemaps are remote-controlled input).
  const sameHost = (u) => {
    try {
      const h = new URL(u).hostname.replace(/^www\./, '');
      return h === host.replace(/^www\./, '');
    } catch {
      return false;
    }
  };
  urls = urls.filter(sameHost).slice(0, pageLimit);

  const pages = [];
  for (const u of urls) {
    const r = await get(u, fetchImpl, 8000);
    if (r.status !== 200) continue;
    const m = meta(r.text);
    pages.push({ url: u, title: m.title, description: m.description.slice(0, 160) });
  }
  if (!pages.length) pages.push({ url: `${origin}/`, title: homeMeta.title || host, description: homeMeta.description });

  const body = buildLlmsTxt({ name: site.name || host, description: homeMeta.description, pages });
  const { error } = await db.from('content_drafts').upsert(
    {
      organization_id: site.organization_id,
      site_id: site.id,
      kind: 'llms_txt',
      title: 'llms.txt',
      slug: 'llms-txt',
      meta_description: 'Machine-readable site guide for AI crawlers (llmstxt.org)',
      body_md: body,
      status: 'draft',
      model: 'deterministic',
      created_by: ROLE,
    },
    { onConflict: 'site_id,kind,slug' }
  );

  if (!hasLlms) {
    await upsertIssue(db, site, {
      department: 'aeo',
      key: 'llms-txt-missing',
      category: 'llms_txt',
      category_label: 'No llms.txt for AI crawlers',
      url: `${origin}/llms.txt`,
      action: 'Publish the drafted llms.txt (AI Visibility → Drafts) at the site root',
      note: `status=${existing.status}`,
      priority: 'medium',
    });
  }

  return { role: ROLE, hasLlmsTxt: hasLlms, pages: pages.length, error: error?.message, tools_used: ['http', 'content_drafts', 'issues'] };
}
