/** Idempotent issue upserts for department agents. */

export function issueId(siteId, department, key) {
  const raw = `${siteId}:${department}:${key}`.toLowerCase().replace(/[^a-z0-9:_./-]+/g, '-');
  return `ag-${raw}`.slice(0, 180);
}

export async function upsertIssue(db, site, {
  department,
  key,
  category,
  category_label,
  url,
  action,
  note,
  priority = 'medium',
}) {
  const id = issueId(site.id, department, key);
  const row = {
    id,
    organization_id: site.organization_id,
    site_id: site.id,
    category: category || department,
    category_label: category_label || department,
    url: url || null,
    action: action || null,
    note: note || null,
    priority,
    status: 'open',
    source: `agent:${department}`,
  };
  const { error } = await db.from('issues').upsert(row, { onConflict: 'id' });
  if (error) return { ok: false, id, error: error.message };
  return { ok: true, id, ...row };
}
