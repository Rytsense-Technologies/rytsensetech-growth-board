/**
 * Publisher — pushes APPROVED drafts to the CMS. WordPress REST creates posts as status=draft
 * (a human clicks Publish in WP); otherwise posts JSON to the org CMS webhook.
 * Needs autonomy=ship + a per-draft human approval of the exact revision. Applied ≠ Verified.
 */

import { getSiteAgentSettings, autonomyAtLeast } from '../settings.js';
import { resolveApiKey } from '../keys.js';
import { safeFetch } from '../net.js';
import { draftRevision } from '../hash.js';

export const ROLE = 'publisher';

export function markdownToHtml(md) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

async function markDraft(db, id, patch) {
  await db.from('content_drafts').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
}

/**
 * Publish human-approved drafts. Safety rules:
 * - autonomy must be `ship`;
 * - the human approval is per draft and bound to the exact revision approved (approved_revision);
 *   any edit after approval sends it back to review;
 * - each draft is claimed atomically (approved → publishing) so overlapping runs cannot double-post;
 * - WordPress is checked for an existing post with the same slug first (idempotent);
 * - an ambiguous failure marks the draft `failed` for a human to check — never auto-retried.
 */
export async function runPublisher(db, site, { fetchImpl = safeFetch, limit = 5 } = {}) {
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

  const wp = await resolveApiKey(db, site.organization_id, 'wordpress');
  const hook = await resolveApiKey(db, site.organization_id, 'cms');
  const wpBase = settings.wordpress_url && /^https:\/\//.test(settings.wordpress_url) ? settings.wordpress_url.replace(/\/$/, '') : null;
  const useWp = Boolean(wp.key && wpBase && settings.wordpress_user);
  const useHook = !useWp && Boolean(hook.key && /^https:\/\//.test(hook.key));
  if (!useWp && !useHook) {
    return { role: ROLE, published: 0, reason: 'no_cms_connected', hint: 'Set WordPress (https URL + user + app password) or a CMS webhook (https) for this organization.', tools_used: ['content_drafts'] };
  }

  const results = [];
  for (const d of drafts) {
    const revision = draftRevision(d);
    if (!d.approved_revision || d.approved_revision !== revision) {
      await markDraft(db, d.id, { status: 'draft', publish_detail: { note: 'content changed after approval — review again' } });
      results.push({ id: d.id, ok: false, reason: 'revision_changed' });
      continue;
    }
    // Atomic claim.
    const { data: claimed } = await db
      .from('content_drafts')
      .update({ status: 'publishing', updated_at: new Date().toISOString() })
      .eq('id', d.id)
      .eq('status', 'approved')
      .select('id');
    if (!claimed || !claimed.length) {
      results.push({ id: d.id, ok: false, reason: 'claimed_by_another_run' });
      continue;
    }

    const html = markdownToHtml(d.body_md) +
      // Escape '<' so JSON-LD text cannot close the script tag.
      (d.schema_jsonld ? `\n<script type="application/ld+json">${JSON.stringify(d.schema_jsonld).replace(/</g, '\\u003c')}</script>` : '');
    let detail = { revision };
    try {
      if (useWp) {
        const auth = 'Basic ' + Buffer.from(`${settings.wordpress_user}:${wp.key}`).toString('base64');
        detail.target = 'wordpress';
        const existing = await fetchImpl(`${wpBase}/wp-json/wp/v2/posts?slug=${encodeURIComponent(d.slug || '')}&status=draft,publish,pending,private&context=edit`, {
          method: 'GET',
          maxRedirects: 0,
          headers: { authorization: auth },
        });
        const found = existing.ok ? await existing.json().catch(() => []) : [];
        if (Array.isArray(found) && found.length) {
          detail = { ...detail, status: 200, id: found[0].id, link: found[0].link, idempotent: true };
        } else {
          const res = await fetchImpl(`${wpBase}/wp-json/wp/v2/posts`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: auth },
            body: JSON.stringify({ title: d.title, slug: d.slug, content: html, excerpt: d.meta_description || '', status: 'draft' }),
          });
          const body = await res.json().catch(() => ({}));
          detail = { ...detail, status: res.status, id: body.id, link: body.link };
          if (!res.ok) throw new Error(`wordpress ${res.status}`);
        }
      } else {
        detail.target = 'webhook';
        const res = await fetchImpl(hook.key, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': `${d.id}:${revision}` },
          body: JSON.stringify({ event: 'content.publish', site: site.domain, idempotencyKey: `${d.id}:${revision}`, draft: { ...d, html } }),
        });
        detail.status = res.status;
        if (!res.ok) throw new Error(`webhook ${res.status}`);
      }
      await markDraft(db, d.id, { status: 'published', published_url: detail.link || null, publish_detail: detail });
      results.push({ id: d.id, ok: true, ...detail });
    } catch (err) {
      await markDraft(db, d.id, {
        status: 'failed',
        publish_detail: { ...detail, error: String(err.message || err).slice(0, 300), note: 'Check the CMS before re-approving — delivery may have partly succeeded.' },
      });
      results.push({ id: d.id, ok: false, error: String(err.message || err).slice(0, 200) });
    }
  }
  return { role: ROLE, published: results.filter((r) => r.ok).length, results, tools_used: ['content_drafts', useWp ? 'wordpress' : 'cms_webhook'] };
}
