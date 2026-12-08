/** Independent QC — re-check sample URLs after claims / open high-priority issues. */

import { runVerifySample } from './verify.js';

export const ROLE = 'qc-verify';

export async function runQcVerify(db, site) {
  const sample = await runVerifySample(db, site, { limit: 8 });

  const { data: pendingAcks } = await db
    .from('acknowledgements')
    .select('id, source_kind, source_id, status')
    .eq('site_id', site.id)
    .eq('status', 'pending')
    .limit(10);

  return {
    role: ROLE,
    ...sample,
    pendingAddressed: (pendingAcks || []).length,
    note: 'QC is independent of fixer. Addressed claims still go through verify-ack for Verified.',
    tools_used: [...(sample.tools_used || []), 'acknowledgements'],
  };
}
