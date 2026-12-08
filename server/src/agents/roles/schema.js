/** Schema / structured data specialist. */

export const ROLE = 'schema';

export async function runSchema(db, site) {
  const { data: issues } = await db
    .from('issues')
    .select('id, category, url, priority')
    .eq('site_id', site.id)
    .eq('status', 'open')
    .eq('category', 'missing_jsonld');

  return {
    role: ROLE,
    count: (issues || []).length,
    sample: (issues || []).slice(0, 10),
    tools_used: ['issues'],
    note: 'JSON-LD absence is a hint, not always a defect — confirm page type before adding schema.',
  };
}
