/** psi / CWV agent: PageSpeed sync + task creation when key present (org vault or host). */

import { resolveApiKey } from '../keys.js';
import { assertAutonomy } from '../policy.js';

export const ROLE = 'psi-agent';

export async function runPsiAgent(db, site) {
  const keyInfo = await resolveApiKey(db, site.organization_id, 'psi');
  if (!keyInfo.key) {
    return {
      role: ROLE,
      skipped: true,
      reason: 'PSI API key not in org vault or GOOGLE_PAGESPEED_API_KEY',
      tools_used: [],
    };
  }

  const prev = process.env.GOOGLE_PAGESPEED_API_KEY;
  process.env.GOOGLE_PAGESPEED_API_KEY = keyInfo.key;
  try {
    const { runPSISync } = await import('../../jobs/sync-psi.js');
    const { createPSITasks } = await import('../../jobs/create-psi-tasks.js');
    const sync = await runPSISync(db, { siteId: site.id, limit: 8 });
    let tasks = { skipped: true, reason: 'autonomy_below_task' };
    const auto = await assertAutonomy(db, site, 'task');
    if (auto.ok) {
      tasks = await createPSITasks(db, { siteId: site.id });
    }
    return {
      role: ROLE,
      skipped: false,
      keySource: keyInfo.source,
      sync,
      tasks,
      tools_used: ['psi_sync', auto.ok ? 'psi_tasks' : null].filter(Boolean),
    };
  } finally {
    if (prev === undefined) delete process.env.GOOGLE_PAGESPEED_API_KEY;
    else process.env.GOOGLE_PAGESPEED_API_KEY = prev;
  }
}
