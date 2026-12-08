/** Site agent settings (autonomy, crawl, repo, schedule). */

export const AUTONOMY = ['off', 'suggest', 'task', 'pr', 'ship'];

export const AUTONOMY_RANK = { off: 0, suggest: 1, task: 2, pr: 3, ship: 4 };

export function autonomyAtLeast(current, needed) {
  return (AUTONOMY_RANK[current] ?? 0) >= (AUTONOMY_RANK[needed] ?? 99);
}

const DEFAULTS = {
  autonomy: 'suggest',
  crawl_limit: 40,
  repo_url: null,
  schedule_cron: null,
  schedule_enabled: false,
  last_wave: null,
  last_wave_at: null,
};

export async function getSiteAgentSettings(db, site) {
  if (!db || !site?.id) return { ...DEFAULTS, site_id: site?.id, organization_id: site?.organization_id };
  const { data } = await db
    .from('site_agent_settings')
    .select('*')
    .eq('site_id', site.id)
    .maybeSingle();
  if (!data) {
    return {
      ...DEFAULTS,
      site_id: site.id,
      organization_id: site.organization_id,
    };
  }
  return data;
}

export async function upsertSiteAgentSettings(db, site, patch = {}) {
  const current = await getSiteAgentSettings(db, site);
  const autonomy = patch.autonomy != null ? String(patch.autonomy) : current.autonomy;
  if (!AUTONOMY.includes(autonomy)) throw new Error('invalid autonomy');
  const crawl_limit = Math.min(
    500,
    Math.max(5, Number(patch.crawl_limit != null ? patch.crawl_limit : current.crawl_limit) || 40)
  );
  const row = {
    site_id: site.id,
    organization_id: site.organization_id,
    autonomy,
    crawl_limit,
    repo_url: patch.repo_url !== undefined ? patch.repo_url || null : current.repo_url,
    schedule_cron:
      patch.schedule_cron !== undefined ? patch.schedule_cron || null : current.schedule_cron,
    schedule_enabled:
      patch.schedule_enabled !== undefined
        ? Boolean(patch.schedule_enabled)
        : Boolean(current.schedule_enabled),
    last_wave: patch.last_wave !== undefined ? patch.last_wave : current.last_wave,
    last_wave_at: patch.last_wave_at !== undefined ? patch.last_wave_at : current.last_wave_at,
    updated_at: new Date().toISOString(),
  };
  // AEO / publishing fields (migration 0008) — written only when the column exists or a value is
  // supplied, so saving autonomy on a DB without 0008 keeps working.
  const has = (k) => patch[k] !== undefined && (k in current || (patch[k] !== '' && patch[k] !== null));
  if (has('brand_name')) row.brand_name = patch.brand_name ? String(patch.brand_name).slice(0, 120) : null;
  if (has('competitors')) {
    const list = Array.isArray(patch.competitors) ? patch.competitors : String(patch.competitors || '').split(',');
    row.competitors = list.map((c) => String(c).trim().toLowerCase()).filter(Boolean).slice(0, 20);
  }
  if (has('wordpress_url')) row.wordpress_url = patch.wordpress_url || null;
  if (has('wordpress_user')) row.wordpress_user = patch.wordpress_user || null;
  if (has('model_routing')) {
    const r = typeof patch.model_routing === 'string' ? JSON.parse(patch.model_routing || '{}') : patch.model_routing || {};
    const clean = { tiers: {}, agents: {} };
    for (const k of ['tiers', 'agents']) {
      for (const [name, chain] of Object.entries(r[k] || {})) {
        const list = (Array.isArray(chain) ? chain : String(chain).split(','))
          .map((x) => String(x).trim())
          .filter((x) => /^[a-z]+(:[\w./:@-]+)?$/i.test(x))
          .slice(0, 10);
        if (list.length && /^[a-z-]{2,40}$/.test(name)) clean[k][name] = list.join(',');
      }
    }
    row.model_routing = clean;
  }
  if (has('aeo_prompt_limit')) {
    row.aeo_prompt_limit = Math.min(200, Math.max(1, Number(patch.aeo_prompt_limit) || 15));
  }
  const { data, error } = await db
    .from('site_agent_settings')
    .upsert(row, { onConflict: 'site_id' })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data;
}

export async function listSitesDueForAgentDaily(db) {
  const { data, error } = await db
    .from('site_agent_settings')
    .select('site_id, organization_id, autonomy, schedule_enabled')
    .eq('schedule_enabled', true);
  if (error) throw new Error(error.message);
  return data || [];
}
