/** Deterministic sample crawl → technical/onpage/link issue seeds. */

import { upsertIssue } from '../issues-write.js';
import { getSiteAgentSettings } from '../settings.js';

export const ROLE = 'crawler';

function originOf(domain) {
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  return host.includes('.') ? `https://${host}` : null;
}

async function fetchHtml(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'user-agent': 'SEOBoardCrawler/1.0 (+https://github.com/ArunKanagarajak/seo_board)' },
    });
    const html = await res.text();
    return { ok: res.ok, status: res.status, finalUrl: res.url, html: html.slice(0, 400000) };
  } finally {
    clearTimeout(t);
  }
}

function extractLinks(html, base) {
  const hrefs = [];
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const u = new URL(m[1], base);
      if (u.protocol === 'http:' || u.protocol === 'https:') hrefs.push(u.href.split('#')[0]);
    } catch {
      /* ignore */
    }
  }
  return [...new Set(hrefs)];
}

function pageSignals(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim() || '';
  const canonical = (html.match(/rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) ||
    html.match(/href=["']([^"']+)["'][^>]*rel=["']canonical["']/i) || [])[1] || '';
  const metaDesc = (html.match(/name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
    html.match(/content=["']([^"']*)["'][^>]*name=["']description["']/i) || [])[1] || '';
  const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((x) => x[1].replace(/<[^>]+>/g, '').trim());
  const robotsMeta = (html.match(/name=["']robots["'][^>]*content=["']([^"']*)["']/i) || [])[1] || '';
  const jsonLd = /application\/ld\+json/i.test(html);
  const noindex = /noindex/i.test(robotsMeta);
  return { title, canonical, metaDesc, h1s, robotsMeta, jsonLd, noindex };
}

export async function runCrawler(db, site) {
  const settings = await getSiteAgentSettings(db, site);
  const origin = originOf(site.domain);
  if (!origin) return { role: ROLE, skipped: true, reason: 'invalid_domain', pages: 0, written: [] };

  const limit = settings.crawl_limit || 40;
  const queue = [origin + '/'];
  const seen = new Set();
  const pages = [];
  const written = [];

  while (queue.length && pages.length < limit) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let result;
    try {
      result = await fetchHtml(url);
    } catch (err) {
      const w = await upsertIssue(db, site, {
        department: 'crawler',
        key: `fetch-fail:${url}`,
        category: 'crawl_error',
        category_label: 'Crawl fetch failed',
        url,
        action: 'Investigate timeout/block for crawler access',
        note: String(err.message || err).slice(0, 300),
        priority: 'high',
      });
      written.push(w);
      continue;
    }
    const signals = pageSignals(result.html || '');
    pages.push({ url, status: result.status, finalUrl: result.finalUrl, ...signals });

    if (result.status >= 400) {
      written.push(
        await upsertIssue(db, site, {
          department: 'crawler',
          key: `status:${result.status}:${url}`,
          category: String(result.status),
          category_label: `HTTP ${result.status}`,
          url,
          action: 'Fix broken URL or redirect correctly',
          note: `Crawler got ${result.status}`,
          priority: result.status >= 500 ? 'critical' : 'high',
        })
      );
    }
    if (!signals.title) {
      written.push(
        await upsertIssue(db, site, {
          department: 'onpage',
          key: `title-missing:${url}`,
          category: 'missing_title',
          category_label: 'Missing title',
          url,
          action: 'Add a unique title tag',
          priority: 'high',
        })
      );
    } else if (signals.title.length < 15 || signals.title.length > 65) {
      written.push(
        await upsertIssue(db, site, {
          department: 'onpage',
          key: `title-length:${url}`,
          category: 'title_length',
          category_label: 'Title length',
          url,
          action: 'Tune title length (~15–65 chars)',
          note: `length=${signals.title.length}`,
          priority: 'medium',
        })
      );
    }
    if (!signals.metaDesc) {
      written.push(
        await upsertIssue(db, site, {
          department: 'onpage',
          key: `meta-missing:${url}`,
          category: 'missing_meta_description',
          category_label: 'Missing meta description',
          url,
          action: 'Add a unique meta description',
          priority: 'medium',
        })
      );
    }
    if (!signals.h1s.length) {
      written.push(
        await upsertIssue(db, site, {
          department: 'onpage',
          key: `h1-missing:${url}`,
          category: 'missing_h1',
          category_label: 'Missing H1',
          url,
          action: 'Add one clear H1',
          priority: 'medium',
        })
      );
    } else if (signals.h1s.length > 1) {
      written.push(
        await upsertIssue(db, site, {
          department: 'onpage',
          key: `h1-multi:${url}`,
          category: 'multiple_h1',
          category_label: 'Multiple H1s',
          url,
          action: 'Reduce to a single primary H1',
          note: `count=${signals.h1s.length}`,
          priority: 'low',
        })
      );
    }
    if (signals.noindex) {
      written.push(
        await upsertIssue(db, site, {
          department: 'technical',
          key: `noindex:${url}`,
          category: 'noindex',
          category_label: 'noindex directive',
          url,
          action: 'Confirm noindex is intentional',
          note: signals.robotsMeta,
          priority: 'high',
        })
      );
    }
    if (!signals.jsonLd && pages.length <= 5) {
      written.push(
        await upsertIssue(db, site, {
          department: 'schema',
          key: `jsonld-missing:${url}`,
          category: 'missing_jsonld',
          category_label: 'No JSON-LD detected',
          url,
          action: 'Add relevant structured data if applicable',
          priority: 'low',
        })
      );
    }

    const sameHost = extractLinks(result.html || '', result.finalUrl || url).filter((h) => {
      try {
        return new URL(h).host === new URL(origin).host;
      } catch {
        return false;
      }
    });
    for (const h of sameHost) {
      if (!seen.has(h) && queue.length + pages.length < limit * 2) queue.push(h);
    }
  }

  // robots.txt + sitemap sniff
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    try {
      const r = await fetchHtml(origin + path, 8000);
      if (r.status >= 400) {
        written.push(
          await upsertIssue(db, site, {
            department: 'technical',
            key: `missing:${path}`,
            category: path === '/robots.txt' ? 'robots' : 'sitemap',
            category_label: `${path} not OK`,
            url: origin + path,
            action: `Publish a valid ${path}`,
            note: `status=${r.status}`,
            priority: 'medium',
          })
        );
      }
    } catch {
      /* ignore */
    }
  }

  return {
    role: ROLE,
    pages: pages.length,
    written: written.filter((w) => w.ok).length,
    failedWrites: written.filter((w) => !w.ok).length,
    sample: pages.slice(0, 8),
    tools_used: ['http_crawl', 'issues'],
  };
}
