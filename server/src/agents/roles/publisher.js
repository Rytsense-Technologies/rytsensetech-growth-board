/**
 * Publisher — pushes APPROVED drafts to the CMS. WordPress REST creates posts as status=draft
 * (a human clicks Publish in WP); otherwise posts JSON to the org CMS webhook.
 * Needs autonomy=ship + an approved cms_write approval. Applied ≠ Verified.
 */

import { getSiteAgentSettings, autonomyAtLeast } from '../settings.js';
import { resolveApiKey } from '../keys.js';
import { assertAllowed, ACTION } from '../policy.js';

export const ROLE = 'publisher';

export function markdownToHtml(md) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[(.+?)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
  const out = [];
  let list = false;
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (!li && list) { out.push('</ul>'); list = false; }
    if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    else if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); }
    else if (line.startsWith('>')) out.push(`<blockquote>${inline(line.replace(/^>\s*/, ''))}</blockquote>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

export async function runPublisher(db, site, { actor = 'agent', fetchImpl = fetch, limit = 5 } = {}) {
  const settings = await getSiteAgentSettings(db, site);
  if (!autonomyAtLeast(settings.autonomy, 'ship')) {
    return { role: ROLE, skipped: true, reason: `autonomy=${settings.autonomy} (needs ship)`, tools_used: [] };
  }
  const { data: drafts } = await db
    .from('content_drafts')
    .select('*')
    .eq('site_id', site.id)
    .eq('status', 'approved')
    .neq('kind', 'llms_txt')
    .limit(limit);
  if (!(drafts || []).length) return { role: ROLE, published: 0, tools_used: ['content_drafts'] };

  const gate = await assertAllowed(db, {
    organizationId: site.organization_id,
    siteId: site.id,
    action: ACTION.CMS_WRITE,
    actor,
    payload: { drafts: drafts.map((d) => d.id), via: 'publisher' },
  });
  if (!gate.allowed) return { role: ROLE, published: 0, gate, tools_used: ['agent_approvals'] };

  const wp = await resolveApiKey(db, site.organization_id, 'wordpress');
  const hook = await resolveApiKey(db, site.organization_id, 'cms');
  const results = [];
  for (const d of drafts) {
    const html = markdownToHtml(d.body_md) +
      (d.schema_jsonld ? `\n<script type="application/ld+json">${JSON.stringify(d.schema_jsonld)}</script>` : '');
    let detail;
    try {
      if (wp.key && settings.wordpress_url && settings.wordpress_user) {
        const base = settings.wordpress_url.replace(/\/$/, '');
        const res = await fetchImpl(`${base}/wp-json/wp/v2/posts`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Basic ' + Buffer.from(`${settings.wordpress_user}:${wp.key}`).toString('base64'),
          },
          body: JSON.stringify({ title: d.title, slug: d.slug, content: html, excerpt: d.meta_description || '', status: 'draft' }),
        });
        const body = await res.json().catch(() => ({}));
        detail = { target: 'wordpress', status: res.status, id: body.id, link: body.link };
        if (!res.ok) throw new Error(`wordpress ${res.status}`);
      } else if (hook.key && /^https?:\/\//.test(hook.key)) {
        const res = await fetchImpl(hook.key, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event: 'content.publish', site: site.domain, draft: { ...d, html } }),
        });
        detail = { target: 'webhook', status: res.status };
        if (!res.ok) throw new Error(`webhook ${res.status}`);
      } else {
        results.push({ id: d.id, ok: false, reason: 'no_cms_connected' });
        continue;
      }
      await db.from('content_drafts').update({
        status: 'published',
        published_url: detail.link || null,
        publish_detail: detail,
        updated_at: new Date().toISOString(),
      }).eq('id', d.id);
      results.push({ id: d.id, ok: true, ...detail });
    } catch (err) {
      await db.from('content_drafts').update({
        status: 'failed',
        publish_detail: { ...(detail || {}), error: String(err.message || err).slice(0, 300) },
        updated_at: new Date().toISOString(),
      }).eq('id', d.id);
      results.push({ id: d.id, ok: false, error: String(err.message || err).slice(0, 200) });
    }
  }
  return { role: ROLE, published: results.filter((r) => r.ok).length, results, tools_used: ['content_drafts', wp.key ? 'wordpress' : 'cms_webhook'] };
}
