/**
 * AgentOrchestrator — department Sense → Plan → Act → Prove waves.
 */
import { runRecon } from './roles/recon.js';
import { runCrawler } from './roles/crawler.js';
import { runTechnical } from './roles/technical.js';
import { runOnpage } from './roles/onpage.js';
import { runSchema } from './roles/schema.js';
import { runLinks } from './roles/links.js';
import { runContent } from './roles/content.js';
import { runLocalGeo } from './roles/local_geo.js';
import { runRankWatch } from './roles/rank_watch.js';
import { runAnalyst } from './roles/analyst.js';
import { runDirector } from './roles/director.js';
import { runBriefWriter } from './roles/brief_writer.js';
import { runPsiAgent } from './roles/psi.js';
import { runVerifySample } from './roles/verify.js';
import { runQcVerify } from './roles/qc_verify.js';
import { runFixerPr } from './roles/fixer_pr.js';
import { runFixerCms } from './roles/fixer_cms.js';
import { runReporter } from './roles/reporter.js';
import { draftOutreach } from './roles/outreach.js';
import { runQuestionMiner } from './roles/question_miner.js';
import { runAiVisibility } from './roles/ai_visibility.js';
import { runContentWriter } from './roles/content_writer.js';
import { runLlmsTxt } from './roles/llms_txt.js';
import { runPublisher } from './roles/publisher.js';
import { learnFromVerified } from './playbooks.js';
import { logRun, remember, listRuns } from './memory.js';
import { policySummary } from './policy.js';
import { getSiteAgentSettings, upsertSiteAgentSettings } from './settings.js';
import { auditSiteHome, getComputerStatus, getScreenshotBase64 } from './computer/playwright.js';

export {
  listRuns,
  getComputerStatus,
  getScreenshotBase64,
  policySummary,
  getSiteAgentSettings,
};

export const DEPARTMENT_ROLES = [
  'recon',
  'crawler',
  'technical',
  'onpage',
  'schema',
  'links',
  'content',
  'local-geo',
  'rank-watch',
  'psi',
  'analyst',
  'brief-writer',
  'director',
  'fixer-pr',
  'fixer-cms',
  'qc-verify',
  'computer',
  'reporter',
  'outreach',
  'question-miner',
  'ai-visibility',
  'llms-txt',
  'content-writer',
  'publisher',
  'content-reviewer',
  'playbook-learner',
];

export const WAVES = [
  'dept-daily',
  'seo-daily',
  'audit-full',
  'fix-wave',
  'rank-weekly',
  'psi',
  'outreach-draft',
  'aeo-weekly',
  'content-engine',
];

/** Run a step without letting one agent's crash kill the whole wave. */
async function safeStep(name, fn) {
  try {
    return { name, ...(await fn()) };
  } catch (err) {
    return { name, ok: false, error: String(err.message || err).slice(0, 300) };
  }
}

async function loadSite(db, siteId) {
  const { data, error } = await db
    .from('sites')
    .select('id, organization_id, domain, name, organizations(status)')
    .eq('id', siteId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('site not found');
  if (data.organizations && data.organizations.status === 'suspended') {
    throw new Error('company suspended');
  }
  return data;
}

async function maybeSync(db, site) {
  try {
    const { runDailySync } = await import('../jobs.js');
    // Scoped to this site only: never touches or reports another tenant's connections.
    const out = await runDailySync(db, { siteId: site.id });
    return { ok: true, results: out.results || [], tools_used: ['daily-sync'] };
  } catch (err) {
    return { ok: false, error: String(err.message || err).slice(0, 300), tools_used: ['daily-sync'] };
  }
}

async function maybeReview(db, site) {
  try {
    const { runWeeklyReview } = await import('../jobs.js');
    const out = await runWeeklyReview(db, site.id);
    return { ok: true, ...out, tools_used: ['weekly-review'] };
  } catch (err) {
    return { ok: false, error: String(err.message || err).slice(0, 300), tools_used: ['weekly-review'] };
  }
}

async function runDepartmentSense(db, site, { includeCrawl = true } = {}) {
  const steps = [];
  if (includeCrawl) {
    const crawl = await runCrawler(db, site);
    steps.push({ name: 'crawler', ...crawl });
  }
  steps.push({ name: 'technical', ...(await runTechnical(db, site)) });
  steps.push({ name: 'onpage', ...(await runOnpage(db, site)) });
  steps.push({ name: 'schema', ...(await runSchema(db, site)) });
  steps.push({ name: 'links', ...(await runLinks(db, site)) });
  steps.push({ name: 'content', ...(await runContent(db, site)) });
  steps.push({ name: 'local-geo', ...(await runLocalGeo(db, site)) });
  steps.push({ name: 'rank-watch', ...(await runRankWatch(db, site)) });
  return steps;
}

/**
 * @param {'seo-daily'|'dept-daily'|'audit-full'|'psi'|'fix-wave'|'rank-weekly'|'outreach-draft'|'aeo-weekly'|'content-engine'} wave
 */
export async function runWave(db, { siteId, wave = 'dept-daily', actor = 'agent' }) {
  if (!db) throw new Error('database not configured');
  if (!siteId) throw new Error('siteId required');

  const site = await loadSite(db, siteId);
  const settings = await getSiteAgentSettings(db, site);
  if (settings.autonomy === 'off' && wave !== 'outreach-draft') {
    return {
      ok: true,
      skipped: true,
      reason: 'autonomy_off',
      siteId: site.id,
      autonomy: 'off',
      steps: [],
    };
  }

  const started = Date.now();
  const steps = [];

  const { data: job } = await db
    .from('agent_jobs')
    .insert({
      organization_id: site.organization_id,
      site_id: site.id,
      wave,
      status: 'running',
      requested_by: actor,
      started_at: new Date().toISOString(),
    })
    .select('id')
    .maybeSingle();

  try {
    if (wave === 'outreach-draft') {
      steps.push({ name: 'outreach', ...(await draftOutreach(db, site, { actor })) });
    } else if (wave === 'psi') {
      steps.push({ name: 'recon', ...(await runRecon(db, site)) });
      steps.push({ name: 'psi', ...(await runPsiAgent(db, site)) });
    } else if (wave === 'rank-weekly') {
      steps.push({ name: 'recon', ...(await runRecon(db, site)) });
      steps.push({ name: 'sync', ...(await maybeSync(db, site)) });
      steps.push({ name: 'rank-watch', ...(await runRankWatch(db, site)) });
      steps.push({ name: 'reporter', ...(await runReporter(db, site, steps)) });
    } else if (wave === 'aeo-weekly') {
      steps.push({ name: 'recon', ...(await runRecon(db, site)) });
      steps.push(await safeStep('question-miner', () => runQuestionMiner(db, site)));
      steps.push(await safeStep('ai-visibility', () => runAiVisibility(db, site)));
      steps.push(await safeStep('llms-txt', () => runLlmsTxt(db, site)));
      steps.push({ name: 'reporter', ...(await runReporter(db, site, steps)) });
    } else if (wave === 'content-engine') {
      steps.push({ name: 'recon', ...(await runRecon(db, site)) });
      steps.push(await safeStep('question-miner', () => runQuestionMiner(db, site)));
      steps.push(await safeStep('content-writer', () => runContentWriter(db, site)));
      steps.push(await safeStep('publisher', () => runPublisher(db, site, { actor })));
      steps.push({ name: 'reporter', ...(await runReporter(db, site, steps)) });
    } else if (wave === 'fix-wave') {
      steps.push({ name: 'recon', ...(await runRecon(db, site)) });
      steps.push({ name: 'fixer-pr', ...(await runFixerPr(db, site, { actor })) });
      steps.push({ name: 'fixer-cms', ...(await runFixerCms(db, site, { actor })) });
      steps.push({ name: 'qc-verify', ...(await runQcVerify(db, site)) });
    } else {
      // seo-daily | dept-daily | audit-full
      const recon = await runRecon(db, site);
      steps.push({ name: 'recon', ...recon });
      await remember(db, {
        organizationId: site.organization_id,
        siteId: site.id,
        agentRole: 'seo-recon',
        kind: 'recon',
        content: `Ready=${recon.ready}; openIssues=${recon.openIssues}; openTasks=${recon.openTasks}`,
        meta: { providers: recon.providers, autonomy: settings.autonomy },
      });

      if (wave === 'seo-daily' || wave === 'dept-daily' || wave === 'audit-full') {
        steps.push({ name: 'sync', ...(await maybeSync(db, site)) });
        steps.push({ name: 'review', ...(await maybeReview(db, site)) });
      }

      const deptSteps = await runDepartmentSense(db, site, {
        includeCrawl: wave === 'dept-daily' || wave === 'audit-full' || wave === 'seo-daily',
      });
      steps.push(...deptSteps);

      steps.push({ name: 'psi', ...(await runPsiAgent(db, site)) });

      const analyst = await runAnalyst(db, site);
      steps.push({
        name: 'analyst',
        role: analyst.role,
        count: analyst.candidates.length,
        tools_used: analyst.tools_used,
      });
      steps.push({ name: 'brief-writer', ...(await runBriefWriter(db, site)) });
      steps.push({ name: 'director', ...(await runDirector(db, site, analyst)) });

      if (wave === 'audit-full' || wave === 'fix-wave') {
        steps.push({ name: 'fixer-pr', ...(await runFixerPr(db, site, { actor })) });
        steps.push({ name: 'fixer-cms', ...(await runFixerCms(db, site, { actor })) });
      }

      const computer = await auditSiteHome(site);
      steps.push({ name: 'computer', ...computer });
      steps.push({
        name: wave === 'audit-full' ? 'qc-verify' : 'verify',
        ...(wave === 'audit-full' ? await runQcVerify(db, site) : await runVerifySample(db, site)),
      });
      steps.push(await safeStep('playbook-learner', () => learnFromVerified(db, site)));
      steps.push({ name: 'reporter', ...(await runReporter(db, site, steps)) });
    }

    const detail = {
      wave,
      siteId: site.id,
      domain: site.domain,
      autonomy: settings.autonomy,
      departments: DEPARTMENT_ROLES,
      ms: Date.now() - started,
      steps,
      policy: policySummary(),
    };

    const run = await logRun(db, {
      organizationId: site.organization_id,
      siteId: site.id,
      kind: `agent:${wave}`,
      status: 'succeeded',
      detail,
    });

    await upsertSiteAgentSettings(db, site, {
      last_wave: wave,
      last_wave_at: new Date().toISOString(),
    }).catch(() => null);

    if (job?.id) {
      await db
        .from('agent_jobs')
        .update({
          status: 'succeeded',
          result: detail,
          finished_at: new Date().toISOString(),
        })
        .eq('id', job.id);
    }

    return { ok: true, runId: run?.id, jobId: job?.id, ...detail };
  } catch (err) {
    const message = String(err.message || err).slice(0, 500);
    await logRun(db, {
      organizationId: site.organization_id,
      siteId: site.id,
      kind: `agent:${wave}`,
      status: 'failed',
      detail: { wave, error: message, steps },
    });
    if (job?.id) {
      await db
        .from('agent_jobs')
        .update({
          status: 'failed',
          error: message,
          finished_at: new Date().toISOString(),
          result: { steps },
        })
        .eq('id', job.id);
    }
    throw err;
  }
}

export async function runScheduledAgentDaily(db) {
  const { listSitesDueForAgentDaily } = await import('./settings.js');
  const due = await listSitesDueForAgentDaily(db);
  const results = [];
  for (const row of due) {
    try {
      const out = await runWave(db, {
        siteId: row.site_id,
        wave: 'dept-daily',
        actor: 'cron',
      });
      results.push({ siteId: row.site_id, ok: true, ms: out.ms, autonomy: out.autonomy });
    } catch (err) {
      results.push({ siteId: row.site_id, ok: false, error: String(err.message || err).slice(0, 300) });
    }
  }
  return { ran: results.length, results };
}
