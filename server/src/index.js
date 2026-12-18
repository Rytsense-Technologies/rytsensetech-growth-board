import { readFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { google } from 'googleapis';
import { supabaseAdmin, RYTSENSE_ORG, RYTSENSE_SITE } from './db.js';
import {
  canAdminOrg,
  canAsk,
  canReadOrg,
  canWriteTask,
  hostOrgId,
} from './scope.js';
import { answerAsk, runDailySync, runWeeklyReview } from './jobs.js';
import { runPSISync } from './jobs/sync-psi.js';
import { createPSITasks } from './jobs/create-psi-tasks.js';
import { createPsiRouter } from './routes/psi.js';
import {
  ackTodaySummary,
  claimAck,
  listAcks,
  shapeAck,
  unclaimAck,
  verifyAck,
} from './jobs/verify-ack.js';
import {
  checkTeamLogin,
  safeEqual,
  signState,
  signTeamToken,
  teamActor,
  teamLoginConfigured,
  teamSessionMs,
  teamUserId,
  verifyState,
  verifyTeamToken,
} from './team-auth.js';
import {
  runWave,
  runScheduledAgentDaily,
  listRuns,
  getComputerStatus,
  getScreenshotBase64,
  policySummary,
  DEPARTMENT_ROLES,
  WAVES,
} from './agents/orchestrator.js';
import {
  getSiteAgentSettings,
  upsertSiteAgentSettings,
  AUTONOMY,
} from './agents/settings.js';
import { upsertOrgSecret, listOrgSecretStatus } from './agents/keys.js';
import { createMcpHandler, newToken, hashToken } from './mcp/server.js';

const envFile = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

// Origins allowed to call the API from a browser: local dev, the Pages project (and its
// previews), plus PUBLIC_APP_URL and any comma-separated CORS_ORIGINS. Never '*'.
function allowedOrigins() {
  return [process.env.PUBLIC_APP_URL, ...String(process.env.CORS_ORIGINS || '').split(',')]
    .map((o) => String(o || '').trim().replace(/\/$/, ''))
    .filter((o) => o && o !== '*');
}

function corsOrigin(req) {
  const origin = (req && req.get && req.get('origin')) || '';
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return origin;
  if (/^https:\/\/([a-z0-9-]+\.)?rytsensetech-growth-board\.pages\.dev$/i.test(origin)) return origin;
  const allowed = allowedOrigins();
  if (origin && allowed.includes(origin)) return origin;
  return allowed[0] || 'https://rytsensetech-growth-board.pages.dev';
}

// Small in-memory limiter for /api/auth/login: LOGIN_MAX_TRIES per IP per LOGIN_WINDOW_MS.
const LOGIN_MAX_TRIES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginTries = new Map();

function loginLimited(ip) {
  const now = Date.now();
  if (loginTries.size > 10000) {
    for (const [key, entry] of loginTries) if (entry.resetAt <= now) loginTries.delete(key);
  }
  let entry = loginTries.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginTries.set(ip, entry);
  }
  entry.count += 1;
  return entry.count > LOGIN_MAX_TRIES ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}

function json(res, data, status = 200) {
  res.set('access-control-allow-origin', corsOrigin(res.req));
  res.set('vary', 'Origin');
  res.set('access-control-allow-headers', 'authorization, content-type, x-cron-secret, x-support-org');
  res.set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  return res.status(status).json(data);
}

async function actorFrom(req, db) {
  const header = req.get('authorization') || '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const team = verifyTeamToken(token);
  if (team) return teamActor(req, team);
  if (!db) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return null;
  const userId = data.user.id;
  const { data: admin } = await db.from('platform_admins').select('user_id').eq('user_id', userId).maybeSingle();
  const { data: memberships } = await db.from('members').select('organization_id, role, organizations(status)').eq('user_id', userId);
  return {
    userId,
    email: data.user.email,
    isPlatformAdmin: Boolean(admin),
    // Only a verified platform admin may switch into another company's data.
    supportOrgId: admin ? req.get('x-support-org') || null : null,
    memberships: memberships || [],
  };
}

function orgStatus(membership) {
  return membership && membership.organizations && membership.organizations.status;
}

function requireActor(actor, res) {
  if (!actor) {
    json(res, { error: 'login required' }, 401);
    return false;
  }
  return true;
}

function siteAccess(actor, site) {
  if (!site) return { error: 'not found', status: 404 };
  if (site.organizations && site.organizations.status === 'suspended' && !(actor.isPlatformAdmin && actor.supportOrgId === site.organization_id)) {
    return { error: 'company suspended', status: 403 };
  }
  if (!canReadOrg(actor, site.organization_id)) return { error: 'forbidden', status: 403 };
  const membership = (actor.memberships || []).find((m) => m.organization_id === site.organization_id);
  return { membership, role: membership ? membership.role : actor.isPlatformAdmin ? 'admin' : null };
}

export function createApp() {
  const app = express();
  // Behind Render's proxy: trust its hop so req.ip (used by the login limiter) is the client.
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') return json(res, {});
    next();
  });

  app.get('/api/health', (_req, res) => {
    json(res, { ok: true, database: Boolean(supabaseAdmin()) });
  });

  async function supabaseToken(grantType, body) {
    const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
    const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!url || !key) return { ok: false, status: 503, data: { error: 'auth not configured' } };
    const res = await fetch(url + '/auth/v1/token?grant_type=' + grantType, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    let data = {};
    try { data = await res.json(); } catch (e) { data = { error: 'invalid auth response' }; }
    return { ok: res.ok, status: res.status, data };
  }

  function sessionBody(data) {
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_in: data.expires_in,
      user: data.user ? { id: data.user.id, email: data.user.email } : null,
    };
  }

  app.post('/api/auth/login', async (req, res) => {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const retryAfter = loginLimited(ip);
    if (retryAfter) {
      res.set('retry-after', String(retryAfter));
      return json(res, { error: 'Too many sign-in attempts. Try again later.' }, 429);
    }
    const username = String((req.body && (req.body.username || req.body.email)) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (!username || !password) return json(res, { error: 'username and password required' }, 400);
    if (checkTeamLogin(username, password)) {
      loginTries.delete(ip);
      const token = signTeamToken();
      return json(res, {
        access_token: token,
        refresh_token: token,
        expires_in: Math.round(teamSessionMs() / 1000),
        user: { id: teamUserId(), email: username },
      });
    }
    if (!username.includes('@')) return json(res, { error: 'Invalid username or password' }, 401);
    const result = await supabaseToken('password', { email: username, password });
    if (!result.ok || !result.data.access_token) {
      return json(res, { error: result.data.error_description || result.data.error || result.data.msg || 'Sign-in failed' }, result.status === 503 ? 503 : 401);
    }
    json(res, sessionBody(result.data));
  });

  app.post('/api/auth/refresh', async (req, res) => {
    const refresh = String((req.body && req.body.refresh_token) || '');
    if (!refresh) return json(res, { error: 'refresh token required' }, 400);
    const team = verifyTeamToken(refresh);
    if (team) {
      const remaining = Math.max(0, Math.round((team.exp - Date.now()) / 1000));
      return json(res, {
        access_token: refresh,
        refresh_token: refresh,
        expires_in: remaining,
        user: { id: team.sub || teamUserId(), email: team.username },
      });
    }
    const result = await supabaseToken('refresh_token', { refresh_token: refresh });
    if (!result.ok || !result.data.access_token) {
      return json(res, { error: result.data.error_description || result.data.error || result.data.msg || 'Session expired' }, 401);
    }
    json(res, sessionBody(result.data));
  });

  // MCP endpoint for OpenClaw / Hermes / Claude / Cursor (org agent token auth, not user sessions).
  app.all('/mcp', createMcpHandler({ getDb: () => supabaseAdmin(), runWave }));

  app.use('/api', (req, res, next) => {
    const path = req.path || '';
    if (path.includes('/jobs/') || path.includes('/oauth/google/callback') || path.endsWith('/health') || path.startsWith('/auth/')) return next();
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    req.db = db;
    next();
  });

  app.get('/api/me', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    json(res, { user: { id: actor.userId, email: actor.email }, isPlatformAdmin: actor.isPlatformAdmin, memberships: actor.memberships });
  });

  app.get('/api/admin/companies', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    if (!actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const { data, error } = await req.db.from('organizations').select('id, name, slug, status, created_at').order('created_at');
    if (error) return json(res, { error: error.message }, 500);
    await req.db.from('audit_log').insert({ actor_id: actor.userId, action: 'list_companies', detail: {} });
    json(res, { companies: data });
  });

  app.post('/api/admin/companies', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    if (!actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const name = String(req.body.name || '').trim();
    const domain = String(req.body.domain || '').trim().toLowerCase();
    const email = String(req.body.adminEmail || '').trim();
    if (!name || !domain || !email) return json(res, { error: 'name, domain, adminEmail required' }, 400);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company';
    const { data: org, error } = await req.db.from('organizations').insert({ name, slug, status: 'active' }).select('id').single();
    if (error) return json(res, { error: error.message }, 400);
    const { data: site, error: siteError } = await req.db.from('sites').insert({ organization_id: org.id, domain, name }).select('id').single();
    if (siteError) return json(res, { error: siteError.message }, 400);
    const invited = await req.db.auth.admin.inviteUserByEmail(email);
    if (invited.error) return json(res, { error: invited.error.message, organizationId: org.id, siteId: site.id }, 400);
    await req.db.from('members').insert({ organization_id: org.id, user_id: invited.data.user.id, role: 'admin' });
    await req.db.from('audit_log').insert({ actor_id: actor.userId, organization_id: org.id, action: 'create_company', detail: { domain, email } });
    json(res, { organizationId: org.id, siteId: site.id });
  });

  app.post('/api/admin/companies/:id/suspend', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    if (!actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const status = req.body.status === 'active' ? 'active' : 'suspended';
    const { error } = await req.db.from('organizations').update({ status }).eq('id', req.params.id);
    if (error) return json(res, { error: error.message }, 400);
    await req.db.from('audit_log').insert({ actor_id: actor.userId, organization_id: req.params.id, action: 'set_status', detail: { status } });
    json(res, { ok: true, status });
  });

  app.get('/api/sites', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    let query = req.db
      .from('sites')
      .select('id, organization_id, domain, name, organizations(id, name, status)')
      .order('created_at', { ascending: true });
    const orgIds = (actor.memberships || []).map((m) => m.organization_id);
    if (actor.isPlatformAdmin && !orgIds.length) {
      /* platform admin: list all sites */
    } else if (actor.isPlatformAdmin && actor.supportOrgId) {
      query = query.eq('organization_id', actor.supportOrgId);
    } else if (orgIds.length) {
      query = query.in('organization_id', orgIds);
    } else {
      return json(res, { error: 'no company' }, 403);
    }
    const { data, error } = await query.limit(200);
    if (error) return json(res, { error: error.message }, 500);
    json(res, {
      sites: (data || []).map((s) => ({
        id: s.id,
        domain: s.domain,
        name: s.name,
        organizationId: s.organization_id,
        organizationName: s.organizations && s.organizations.name,
        organizationStatus: s.organizations && s.organizations.status,
      })),
    });
  });

  app.get('/api/sites/current/overview', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data: snap } = await req.db.from('site_snapshots').select('document, updated_at').eq('site_id', site.row.id).eq('kind', 'overview').maybeSingle();
    if (snap && snap.document) return json(res, { ...snap.document, organizationId: site.row.organization_id, siteId: site.row.id });
    const { data: days } = await req.db.from('metric_daily').select('day, source, payload').eq('site_id', site.row.id).order('day', { ascending: false }).limit(40);
    json(res, assembleOverview(site.row, days || []));
  });

  app.get('/api/sites/current/issues', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data: issues } = await req.db.from('issues').select('*').eq('site_id', site.row.id).limit(1000);
    const ids = (issues || []).map((i) => i.id);
    const { data: reviews } = ids.length
      ? await req.db.from('issue_reviews').select('*').in('issue_id', ids)
      : { data: [] };
    const byIssue = new Map();
    for (const review of reviews || []) byIssue.set(review.issue_id, review);
    const shaped = (issues || []).map((i) => ({
      id: i.id,
      category: i.category,
      categoryLabel: i.category_label,
      url: i.url,
      action: i.action,
      note: i.note,
      market: i.market,
      priority: i.priority,
      status: i.status,
      agentReview: byIssue.get(i.id)
        ? {
            why: byIssue.get(i.id).why,
            fix: byIssue.get(i.id).fix,
            ownerTeam: byIssue.get(i.id).owner_team,
            effort: byIssue.get(i.id).effort,
            observedStatus: byIssue.get(i.id).observed_status,
          }
        : null,
    }));
    json(res, {
      issues: shaped,
      totals: { all: shaped.length, open: shaped.filter((i) => i.status !== 'fixed').length },
    });
  });

  app.get('/api/sites/current/tasks', async (req, res) => taskList(req, res));
  app.get('/api/tasks', async (req, res) => taskList(req, res));

  app.post('/api/tasks', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canWriteTask(site.role)) return json(res, { error: 'forbidden' }, 403);
    const id = req.body.id || `T-${Date.now().toString(36)}`;
    const task = {
      id,
      organization_id: site.row.organization_id,
      site_id: site.row.id,
      issue_id: req.body.issueId || null,
      title: String(req.body.title || '').slice(0, 200),
      details: req.body.details || '',
      status: 'todo',
      priority: req.body.priority || 'medium',
      assignee: null,
      team: req.body.team || 'SEO',
      source: 'human',
    };
    if (!task.title) return json(res, { error: 'title required' }, 400);
    const { error } = await req.db.from('tasks').insert(task);
    if (error) return json(res, { error: error.message }, 400);
    await req.db.from('task_events').insert({
      task_id: id,
      organization_id: site.row.organization_id,
      actor: actor.email,
      from_status: null,
      to_status: 'todo',
      note: 'created',
    });
    json(res, { ok: true, task });
  });

  app.post('/api/tasks/:id', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const { data: task } = await req.db.from('tasks').select('*').eq('id', req.params.id).maybeSingle();
    if (!task) return json(res, { error: 'not found' }, 404);
    if (!canReadOrg(actor, task.organization_id)) return json(res, { error: 'forbidden' }, 403);
    const membership = (actor.memberships || []).find((m) => m.organization_id === task.organization_id);
    if (!canWriteTask(membership && membership.role)) return json(res, { error: 'forbidden' }, 403);
    const next = req.body.status || task.status;
    await req.db.from('tasks').update({
      status: next,
      assignee: req.body.assignee === undefined ? task.assignee : req.body.assignee,
      completed_at: next === 'done' ? new Date().toISOString() : null,
    }).eq('id', task.id);
    await req.db.from('task_events').insert({
      task_id: task.id,
      organization_id: task.organization_id,
      actor: actor.email,
      from_status: task.status,
      to_status: next,
      note: req.body.note || null,
    });
    json(res, { ok: true });
  });

  app.get('/api/sites/current/sync', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data } = await req.db
      .from('connections')
      .select('provider, status, last_sync_at, last_error, external_property_id')
      .eq('site_id', site.row.id);
    json(res, {
      connections: (data || []).map((row) => ({
        provider: row.provider,
        status: row.status,
        last_sync_at: row.last_sync_at,
        last_error: row.last_error,
        has_property: !!row.external_property_id,
        external_property_id: row.external_property_id || null,
      })),
    });
  });

  app.get('/api/sites/current/export/issues.csv', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data } = await req.db.from('issues').select('id, url, category, priority, status, action').eq('site_id', site.row.id);
    const lines = ['id,url,category,priority,status,action'].concat(
      (data || []).map((i) => [i.id, i.url, i.category, i.priority, i.status, i.action].map(csv).join(','))
    );
    res.set('content-type', 'text/csv');
    res.send(lines.join('\n'));
  });

  app.post('/api/ask', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAsk(site.role)) return json(res, { error: 'forbidden' }, 403);
    const message = String(req.body.message || '').trim();
    if (!message) return json(res, { error: 'message required' }, 400);
    try {
      const out = await answerAsk(req.db, {
        organizationId: site.row.organization_id,
        siteId: site.row.id,
        userId: actor.userId,
        message,
        threadId: req.body.threadId || null,
      });
      json(res, out);
    } catch (err) {
      json(res, { error: err.message }, err.status || 500);
    }
  });

  // Addressed / live checkbox: human claims, LLM verifies against stored evidence.
  app.get('/api/ack', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    try {
      const today = req.query.today === '1' || req.query.today === 'true';
      if (today) {
        json(res, { ok: true, summary: await ackTodaySummary(req.db, site.row.id) });
        return;
      }
      const items = await listAcks(req.db, { siteId: site.row.id });
      json(res, { ok: true, items });
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  app.post('/api/ack', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canWriteTask(site.role)) return json(res, { error: 'forbidden' }, 403);
    const sourceKind = String(req.body.sourceKind || req.body.source_kind || '').trim();
    const sourceId = String(req.body.sourceId || req.body.source_id || '').trim();
    if (!sourceKind || !sourceId) return json(res, { error: 'sourceKind and sourceId required' }, 400);
    try {
      const claimed = await claimAck(req.db, {
        organizationId: site.row.organization_id,
        siteId: site.row.id,
        sourceKind,
        sourceId,
        snapshot: {
          title: req.body.title || null,
          url: req.body.url || null,
          note: req.body.note || null,
          query: req.body.query || null,
          page: req.body.page || null,
          category: req.body.category || null,
          metricKey: req.body.metricKey || req.body.metric_key || null,
          metricValue: req.body.metricValue != null ? req.body.metricValue : (req.body.metric_value != null ? req.body.metric_value : null),
          warn: !!(req.body.warn),
          sourceUrl: req.body.sourceUrl || req.body.source_url || null,
          targetUrl: req.body.targetUrl || req.body.target_url || null,
          expected: req.body.expected || null,
        },
        claimedBy: actor.email || actor.userId,
      });
      const verified = await verifyAck(req.db, claimed.id, { actorLabel: actor.email || 'ack-verify' });
      json(res, { ok: true, ack: shapeAck(verified) });
    } catch (err) {
      json(res, { error: err.message }, err.status || 500);
    }
  });

  app.delete('/api/ack', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canWriteTask(site.role)) return json(res, { error: 'forbidden' }, 403);
    const sourceKind = String((req.body && (req.body.sourceKind || req.body.source_kind)) || req.query.sourceKind || '').trim();
    const sourceId = String((req.body && (req.body.sourceId || req.body.source_id)) || req.query.sourceId || '').trim();
    if (!sourceKind || !sourceId) return json(res, { error: 'sourceKind and sourceId required' }, 400);
    try {
      await unclaimAck(req.db, {
        organizationId: site.row.organization_id,
        siteId: site.row.id,
        sourceKind,
        sourceId,
        actorLabel: actor.email || 'human-uncheck',
      });
      json(res, { ok: true });
    } catch (err) {
      json(res, { error: err.message }, err.status || 500);
    }
  });

  app.get('/api/oauth/google/start', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role)) return json(res, { error: 'forbidden' }, 403);
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.GOOGLE_REDIRECT_URI) {
      return json(res, {
        error: 'google_oauth_not_configured',
        detail: 'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI on Render (callback must be https://…onrender.com/api/oauth/google/callback).',
      }, 503);
    }
    const state = signState({ siteId: site.row.id, userId: actor.userId });
    if (!state) return json(res, { error: 'oauth_state_unavailable', detail: 'Set SESSION_SECRET on the API host.' }, 503);
    const client = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, process.env.GOOGLE_REDIRECT_URI);
    const url = client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/webmasters.readonly',
        'https://www.googleapis.com/auth/analytics.readonly',
      ],
      state,
    });
    // Browser nav links cannot send Bearer; UI requests ?format=json then redirects.
    if (String(req.query.format || '') === 'json' || /application\/json/i.test(String(req.headers.accept || ''))) {
      return json(res, { url });
    }
    res.redirect(url);
  });

  app.get('/api/oauth/google/callback', async (req, res) => {
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    // State is HMAC-signed with an expiry at /start; refuse anything else before using the code.
    const state = verifyState(req.query.state);
    if (!state || !state.siteId) return json(res, { error: 'invalid or expired oauth state' }, 400);
    const client = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, process.env.GOOGLE_REDIRECT_URI);
    const { tokens } = await client.getToken(req.query.code);
    if (!tokens.refresh_token) return json(res, { error: 'no refresh token' }, 400);
    const secretName = 'gsc-' + state.siteId;
    const { data: site } = await db.from('sites').select('id, organization_id, domain').eq('id', state.siteId).single();
    if (!site) return json(res, { error: 'site not found' }, 404);

    // Prefer updating the vault row already pointed at by connections (avoids secrets_name_idx
    // when 0005 upsert migration is not yet applied on Supabase).
    let secretId = null;
    let error = null;
    const { data: existingConn } = await db
      .from('connections')
      .select('vault_secret_id')
      .eq('site_id', site.id)
      .eq('provider', 'gsc')
      .maybeSingle();
    if (existingConn?.vault_secret_id) {
      const upd = await db.rpc('update_connection_secret', {
        p_id: existingConn.vault_secret_id,
        p_secret: tokens.refresh_token,
      });
      if (!upd.error) secretId = existingConn.vault_secret_id;
    }
    if (!secretId) {
      ({ data: secretId, error } = await db.rpc('store_connection_secret', {
        p_name: secretName,
        p_secret: tokens.refresh_token,
      }));
    }
    // Until 0005 upsert migration is applied on Supabase, create under a unique name
    // and point connections.vault_secret_id at the new row so reconnect still works.
    if (error && /duplicate key|secrets_name_idx/i.test(error.message || '')) {
      ({ data: secretId, error } = await db.rpc('store_connection_secret', {
        p_name: `${secretName}-${Date.now()}`,
        p_secret: tokens.refresh_token,
      }));
    }
    if (error) return json(res, { error: error.message }, 500);
    client.setCredentials({ refresh_token: tokens.refresh_token });
    // Host env properties describe the host's own site only; other companies never get them.
    const isHost = site.organization_id === hostOrgId();
    let gscProperty = (isHost && process.env.GSC_SITE_URL) || null;
    try {
      const sc = google.searchconsole({ version: 'v1', auth: client });
      const listed = await sc.sites.list();
      const host = String(site.domain || '').replace(/^www\./, '').toLowerCase();
      const entries = (listed.data.siteEntry || []).map((e) => e.siteUrl).filter(Boolean);
      gscProperty = entries.find((u) => String(u).toLowerCase().includes(host))
        || entries.find((u) => /sc-domain:/i.test(u) && String(u).toLowerCase().includes(host))
        || gscProperty
        || (host ? `https://${host}/` : null);
    } catch { /* keep env / fallback */ }
    let ga4Property = (isHost && process.env.GA4_PROPERTY_ID) || null;
    if (ga4Property && !String(ga4Property).startsWith('properties/')) {
      ga4Property = 'properties/' + ga4Property;
    }
    if (!ga4Property) {
      try {
        const admin = google.analyticsadmin({ version: 'v1beta', auth: client });
        const summaries = await admin.accountSummaries.list({ pageSize: 200 });
        const host = String(site.domain || '').replace(/^www\./, '').toLowerCase();
        const props = [];
        for (const acct of summaries.data.accountSummaries || []) {
          for (const p of acct.propertySummaries || []) {
            if (p.property) props.push(p);
          }
        }
        const match = props.find((p) => String(p.displayName || '').toLowerCase().includes(host))
          || props.find((p) => /rytsense/i.test(String(p.displayName || '')))
          || props[0];
        if (match?.property) ga4Property = match.property;
      } catch { /* keep null → error status below */ }
    }
    await db.from('connections').upsert({
      organization_id: site.organization_id,
      site_id: site.id,
      provider: 'gsc',
      status: 'connected',
      vault_secret_id: secretId,
      external_property_id: gscProperty,
      last_error: null,
    }, { onConflict: 'site_id,provider' });
    await db.from('connections').upsert({
      organization_id: site.organization_id,
      site_id: site.id,
      provider: 'ga4',
      status: ga4Property ? 'connected' : 'error',
      vault_secret_id: secretId,
      external_property_id: ga4Property,
      last_error: ga4Property ? null : 'Set GA4_PROPERTY_ID on Render (e.g. properties/423166919)',
    }, { onConflict: 'site_id,provider' });
    if (isHost && process.env.CLARITY_URL) {
      await db.from('connections').upsert({
        organization_id: site.organization_id,
        site_id: site.id,
        provider: 'clarity',
        status: 'connected',
        external_property_id: process.env.CLARITY_URL,
        last_error: null,
      }, { onConflict: 'site_id,provider' });
    }
    res.redirect((process.env.PUBLIC_APP_URL || '/') + '?connected=1');
  });

  // Page Speed Insights: read endpoints (/api/psi/scores, /api/psi/issues)
  app.use('/api', createPsiRouter({
    send: json,
    authorize: async (req, res) => {
      const actor = await actorFrom(req, req.db);
      if (!requireActor(actor, res)) return null;
      const siteId = req.query.site_id || req.query.siteId || null;
      const site = await resolveSite({ db: req.db, query: { siteId }, body: {} }, actor);
      if (site.error) {
        json(res, { error: site.error }, site.status);
        return null;
      }
      return site.row;
    },
  }));

  // PSI cron jobs. Monday weekly: POST /api/jobs/psi-weekly (scan then create Dev tasks).
  // Autonomous agents control plane (dept-daily / audit-full / fix-wave / …)
  app.get('/api/agents/policy', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    json(res, { ...policySummary(), departments: DEPARTMENT_ROLES, waves: WAVES, autonomyLevels: AUTONOMY });
  });

  app.get('/api/sites/current/agent-settings', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const settings = await getSiteAgentSettings(req.db, site.row);
    json(res, { settings, departments: DEPARTMENT_ROLES });
  });

  app.put('/api/sites/current/agent-settings', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) {
      return json(res, { error: 'forbidden' }, 403);
    }
    try {
      const settings = await upsertSiteAgentSettings(req.db, site.row, req.body || {});
      json(res, { ok: true, settings });
    } catch (err) {
      json(res, { error: err.message }, 400);
    }
  });

  app.get('/api/org/secrets', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) {
      return json(res, { error: 'forbidden' }, 403);
    }
    const secrets = await listOrgSecretStatus(req.db, site.row.organization_id);
    json(res, { secrets });
  });

  app.put('/api/org/secrets', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) {
      return json(res, { error: 'forbidden' }, 403);
    }
    const provider = String((req.body && req.body.provider) || '');
    const secret = req.body && req.body.secret;
    if (!secret) return json(res, { error: 'secret required' }, 400);
    try {
      // Service role needed for vault RPC write
      const admin = supabaseAdmin();
      const row = await upsertOrgSecret(admin || req.db, {
        organizationId: site.row.organization_id,
        provider,
        secret: String(secret),
        meta: { set_by: actor.email || actor.userId },
      });
      json(res, { ok: true, secret: row });
    } catch (err) {
      json(res, { error: err.message }, 400);
    }
  });

  app.get('/api/agents/runs', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const runs = await listRuns(req.db, {
      organizationId: site.row.organization_id,
      siteId: site.row.id,
      limit: Number(req.query.limit) || 30,
    });
    json(res, { runs });
  });

  app.get('/api/agents/computer/:siteId/status', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(
      { db: req.db, query: { siteId: req.params.siteId }, body: {} },
      actor
    );
    if (site.error) return json(res, { error: site.error }, site.status);
    const status = getComputerStatus(site.row.id);
    json(res, { status, domain: site.row.domain });
  });

  app.get('/api/agents/computer/:siteId/screenshot', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(
      { db: req.db, query: { siteId: req.params.siteId }, body: {} },
      actor
    );
    if (site.error) return json(res, { error: site.error }, site.status);
    const b64 = getScreenshotBase64(site.row.id);
    if (!b64) return json(res, { error: 'no screenshot yet' }, 404);
    json(res, { siteId: site.row.id, mime: 'image/png', base64: b64 });
  });

  app.get('/api/agents/approvals', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) {
      return json(res, { error: 'forbidden' }, 403);
    }
    const { data, error } = await req.db
      .from('agent_approvals')
      .select('id, kind, status, payload, created_by, created_at, decided_at')
      .eq('organization_id', site.row.organization_id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) return json(res, { error: error.message }, 500);
    json(res, { approvals: data || [] });
  });

  app.post('/api/agents/approvals/:id/decide', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) {
      return json(res, { error: 'forbidden' }, 403);
    }
    const status = req.body && req.body.status === 'approved' ? 'approved' : 'rejected';
    const { data, error } = await req.db
      .from('agent_approvals')
      .update({
        status,
        decided_by: actor.email || actor.userId,
        decided_at: new Date().toISOString(),
      })
      .eq('id', req.params.id)
      .eq('organization_id', site.row.organization_id)
      .eq('site_id', site.row.id)
      .eq('status', 'pending')
      .select('id, kind, status')
      .maybeSingle();
    if (error) return json(res, { error: error.message }, 500);
    if (!data) return json(res, { error: 'not found' }, 404);
    json(res, { ok: true, approval: data });
  });

  app.post('/api/agents/run', async (req, res) => {
    const cron = cronOk(req);
    let actor = null;
    if (!cron) {
      actor = await actorFrom(req, req.db);
      if (!requireActor(actor, res)) return;
    }
    const db = cron ? supabaseAdmin() : req.db;
    if (!db) return json(res, { error: 'database not configured' }, 503);
    const wave = String((req.body && req.body.wave) || 'dept-daily');
    const allowed = new Set(WAVES);
    if (!allowed.has(wave)) return json(res, { error: 'invalid wave' }, 400);

    let siteId = (req.body && (req.body.siteId || req.body.site_id)) || null;
    if (!cron) {
      const site = await resolveSite(req, actor);
      if (site.error) return json(res, { error: site.error }, site.status);
      if (!canWriteTask(site.role) && !actor.isPlatformAdmin) {
        return json(res, { error: 'forbidden' }, 403);
      }
      // Only the site the caller is authorized for may run; a conflicting body id is refused.
      if (siteId && siteId !== site.row.id) {
        return json(res, { error: 'siteId does not match the authorized site' }, 403);
      }
      siteId = site.row.id;
    }
    if (!siteId) return json(res, { error: 'siteId required' }, 400);

    req.setTimeout(0);
    res.setTimeout(0);
    try {
      const out = await runWave(db, {
        siteId,
        wave,
        actor: cron ? 'cron' : (actor.email || actor.userId || 'user'),
      });
      json(res, out);
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  // ── AEO / AI-search visibility + content engine ─────────────────────────
  app.get('/api/sites/current/aeo', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const db = req.db;
    const since = new Date(Date.now() - 90 * 86400000).toISOString();
    const [{ data: prompts, error: pErr }, { data: checks }] = await Promise.all([
      db.from('aeo_prompts').select('id, prompt, intent, source, impressions, status')
        .eq('site_id', site.row.id).order('impressions', { ascending: false, nullsFirst: false }).limit(200),
      db.from('aeo_checks').select('prompt_id, engine, model, mentioned, cited, position, competitors_mentioned, citations, answer_excerpt, created_at')
        .eq('site_id', site.row.id).gte('created_at', since).order('created_at', { ascending: false }).limit(2000),
    ]);
    if (pErr) return json(res, { error: pErr.message, hint: 'apply supabase/migrations/0008_aeo_content.sql' }, 500);
    // Latest check per (prompt, engine)
    const latest = new Map();
    for (const c of checks || []) {
      const k = `${c.prompt_id}|${c.engine}`;
      if (!latest.has(k)) latest.set(k, c);
    }
    const rows = [...latest.values()];
    const engines = [...new Set(rows.map((r) => r.engine))];
    const comp = {};
    rows.forEach((r) => (r.competitors_mentioned || []).forEach((n) => { comp[n] = (comp[n] || 0) + 1; }));
    const byEngine = engines.map((e) => {
      const list = rows.filter((r) => r.engine === e);
      return { engine: e, checks: list.length, mentioned: list.filter((r) => r.mentioned).length, cited: list.filter((r) => r.cited).length };
    });
    // Weekly trend of mention rate
    const weeks = {};
    for (const c of checks || []) {
      const d = new Date(c.created_at);
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      const w = d.toISOString().slice(0, 10);
      weeks[w] ||= { week: w, checks: 0, mentioned: 0 };
      weeks[w].checks += 1;
      if (c.mentioned) weeks[w].mentioned += 1;
    }
    json(res, {
      summary: {
        prompts: (prompts || []).length,
        checks: rows.length,
        mentionRate: rows.length ? Math.round((100 * rows.filter((r) => r.mentioned).length) / rows.length) : null,
        citationRate: rows.length ? Math.round((100 * rows.filter((r) => r.cited).length) / rows.length) : null,
      },
      engines: byEngine,
      competitors: Object.entries(comp).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name, hits]) => ({ name, hits })),
      trend: Object.values(weeks).sort((a, b) => a.week.localeCompare(b.week)),
      prompts: (prompts || []).map((p) => ({ ...p, results: rows.filter((r) => r.prompt_id === p.id) })),
    });
  });

  app.post('/api/sites/current/aeo/prompts', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canWriteTask(site.role) && !actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const list = [].concat((req.body && req.body.prompts) || (req.body && req.body.prompt) || [])
      .map((p) => String(p).trim()).filter((p) => p.length >= 5).slice(0, 50);
    if (!list.length) return json(res, { error: 'prompt(s) required' }, 400);
    const { classifyIntent } = await import('./agents/aeo-lib.js');
    const { error } = await req.db.from('aeo_prompts').upsert(
      list.map((prompt) => ({ organization_id: site.row.organization_id, site_id: site.row.id, prompt, source: 'manual', intent: classifyIntent(prompt) })),
      { onConflict: 'site_id,prompt', ignoreDuplicates: true }
    );
    if (error) return json(res, { error: error.message }, 400);
    json(res, { ok: true, added: list.length });
  });

  app.get('/api/sites/current/content-drafts', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data, error } = await req.db.from('content_drafts')
      .select('id, kind, title, slug, meta_description, body_md, schema_jsonld, status, model, published_url, publish_detail, created_at, updated_at')
      .eq('site_id', site.row.id).order('created_at', { ascending: false }).limit(100);
    if (error) return json(res, { error: error.message }, 500);
    json(res, { drafts: data || [] });
  });

  app.post('/api/content-drafts/:id/decide', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canWriteTask(site.role) && !actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const status = String((req.body && req.body.status) || '');
    if (!['approved', 'rejected', 'draft'].includes(status)) return json(res, { error: 'status must be approved|rejected|draft' }, 400);
    const { data: current, error: cErr } = await req.db.from('content_drafts')
      .select('id, status, title, slug, meta_description, body_md, schema_jsonld')
      .eq('id', req.params.id).eq('site_id', site.row.id).maybeSingle();
    if (cErr) return json(res, { error: cErr.message }, 400);
    if (!current) return json(res, { error: 'not found' }, 404);
    if (['publishing', 'published'].includes(current.status)) {
      return json(res, { error: `draft is ${current.status}; it can no longer change` }, 409);
    }
    const next = { ...current };
    if (req.body && typeof req.body.body_md === 'string') next.body_md = req.body.body_md.slice(0, 60000);
    if (req.body && typeof req.body.title === 'string') next.title = req.body.title.slice(0, 200);
    const { draftRevision } = await import('./agents/hash.js');
    const patch = {
      status,
      title: next.title,
      body_md: next.body_md,
      decided_by: actor.email || actor.userId,
      // Approval is bound to this exact revision; the publisher refuses anything else.
      approved_revision: status === 'approved' ? draftRevision(next) : null,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await req.db.from('content_drafts').update(patch)
      .eq('id', req.params.id).eq('site_id', site.row.id).eq('status', current.status)
      .select('id, status').maybeSingle();
    if (error) return json(res, { error: error.message }, 400);
    if (!data) return json(res, { error: 'draft changed concurrently; reload and retry' }, 409);
    json(res, { ok: true, draft: data });
  });

  // Agent tokens for MCP clients. Plain token is shown once; only its hash is stored.
  app.get('/api/org/agent-tokens', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const { data, error } = await req.db.from('agent_api_tokens')
      .select('id, name, site_id, scopes, created_by, created_at, last_used_at, revoked_at')
      .eq('organization_id', site.row.organization_id).order('created_at', { ascending: false }).limit(100);
    if (error) return json(res, { error: error.message, hint: 'apply supabase/migrations/0010_model_routing.sql' }, 500);
    json(res, { tokens: data || [] });
  });

  app.post('/api/org/agent-tokens', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const name = String((req.body && req.body.name) || 'MCP client').slice(0, 80);
    const scopes = ['read'].concat(((req.body && req.body.scopes) || []).filter((x) => ['run', 'approve'].includes(x)));
    const token = newToken();
    const { data, error } = await req.db.from('agent_api_tokens').insert({
      organization_id: site.row.organization_id,
      site_id: site.row.id,
      name,
      token_hash: hashToken(token),
      scopes: [...new Set(scopes)],
      created_by: actor.email || actor.userId,
    }).select('id, name, scopes, site_id').single();
    if (error) return json(res, { error: error.message }, 400);
    json(res, { ok: true, token, tokenInfo: data, note: 'Copy this token now; it is not shown again.' });
  });

  app.post('/api/org/agent-tokens/:id/revoke', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    if (!canAdminOrg(site.role) && !actor.isPlatformAdmin) return json(res, { error: 'forbidden' }, 403);
    const { data, error } = await req.db.from('agent_api_tokens').update({ revoked_at: new Date().toISOString() })
      .eq('id', req.params.id).eq('organization_id', site.row.organization_id).select('id').maybeSingle();
    if (error) return json(res, { error: error.message }, 400);
    if (!data) return json(res, { error: 'not found' }, 404);
    json(res, { ok: true });
  });

  app.get('/api/llm/providers', async (req, res) => {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { availableProviders, PROVIDERS, defaultOrder } = await import('./llm/gateway.js');
    const ready = await availableProviders(req.db, site.row.organization_id, Object.keys(PROVIDERS));
    const { resolveChain, TIERS, loadRouting } = await import('./llm/router.js');
    const routing = await loadRouting(req.db, site.row.id);
    json(res, {
      tiers: Object.fromEntries(TIERS.map((t) => [t, resolveChain(`__tier_${t}`, { ...routing, agentTiers: { [`__tier_${t}`]: t } }).order])),
      routing,
      order: defaultOrder(),
      providers: Object.keys(PROVIDERS).map((name) => ({ name, ready: ready.some((r) => r.name === name), source: ready.find((r) => r.name === name)?.source || 'none' })),
    });
  });

  // Body (optional): { "siteId": "<uuid>" } to limit to one site; default is every active site.
  function psiOpts(req) {
    const body = req.body || {};
    const offset = Number(body.offset);
    const limit = Number(body.limit);
    return {
      siteId: body.siteId || null,
      offset: Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0,
      limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : null,
    };
  }
  function psiJob(run) {
    return async (req, res) => {
      if (!cronOk(req)) return json(res, { error: 'forbidden' }, 403);
      const db = supabaseAdmin();
      if (!db) return json(res, { error: 'database not configured' }, 503);
      req.setTimeout(0);
      res.setTimeout(0);
      try {
        json(res, { ok: true, result: await run(db, psiOpts(req)) });
      } catch (err) {
        console.error('PSI job error:', err);
        json(res, { error: err.message }, 500);
      }
    };
  }
  app.post('/api/jobs/psi-sync', psiJob((db, opts) => runPSISync(db, opts)));
  app.post('/api/jobs/psi-tasks', psiJob((db, opts) => createPSITasks(db, opts)));
  app.post('/api/jobs/psi-weekly', psiJob(async (db, opts) => {
    const sync = await runPSISync(db, opts);
    const tasks = await createPSITasks(db, opts);
    return { sync, tasks };
  }));

  app.post('/api/jobs/agent-daily', async (req, res) => {
    if (!cronOk(req)) return json(res, { error: 'forbidden' }, 403);
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    req.setTimeout(0);
    res.setTimeout(0);
    try {
      const siteId = (req.body && (req.body.siteId || req.body.site_id)) || null;
      if (siteId) {
        const out = await runWave(db, { siteId, wave: 'dept-daily', actor: 'cron' });
        return json(res, { ran: 1, results: [{ siteId, ok: true, ms: out.ms }] });
      }
      json(res, await runScheduledAgentDaily(db));
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  app.post('/api/jobs/sync', async (req, res) => {
    if (!cronOk(req)) return json(res, { error: 'forbidden' }, 403);
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    try {
      json(res, await runDailySync(db));
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  // Claude Desktop / scheduler bridge: push the same latest.json body into Supabase overview.
  // Auth: x-cron-secret: <CRON_SECRET>  (same as other /api/jobs/*)
  app.post('/api/jobs/import-overview', async (req, res) => {
    if (!cronOk(req)) return json(res, { error: 'forbidden' }, 403);
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    const doc = req.body && (req.body.document || req.body.latest || req.body);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      return json(res, { error: 'latest.json object required in body' }, 400);
    }
    try {
      const siteId = (req.body && req.body.siteId) || RYTSENSE_SITE;
      const orgId = (req.body && req.body.organizationId) || RYTSENSE_ORG;
      const updatedAt = doc.updatedAt || new Date().toISOString();
      const { error } = await db.from('site_snapshots').upsert({
        site_id: siteId,
        kind: 'overview',
        document: doc,
        updated_at: updatedAt,
      });
      if (error) throw error;
      if (process.env.CLARITY_URL && orgId === hostOrgId()) {
        await db.from('connections').upsert({
          organization_id: orgId,
          site_id: siteId,
          provider: 'clarity',
          status: 'connected',
          external_property_id: process.env.CLARITY_URL,
          last_sync_at: new Date().toISOString(),
          last_error: null,
        }, { onConflict: 'site_id,provider' });
      }
      json(res, { ok: true, siteId, updatedAt, gscClicks: doc.gsc && doc.gsc.current && doc.gsc.current.clicks, ga4Sessions: doc.ga4 && doc.ga4.totals && doc.ga4.totals.sessions });
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  app.post('/api/jobs/review', async (req, res) => {
    if (!cronOk(req)) return json(res, { error: 'forbidden' }, 403);
    const db = supabaseAdmin();
    if (!db) return json(res, { error: 'database not configured' }, 503);
    try {
      json(res, await runWeeklyReview(db, (req.body && req.body.siteId) || null));
    } catch (err) {
      json(res, { error: err.message }, 500);
    }
  });

  async function taskList(req, res) {
    const actor = await actorFrom(req, req.db);
    if (!requireActor(actor, res)) return;
    const site = await resolveSite(req, actor);
    if (site.error) return json(res, { error: site.error }, site.status);
    const { data } = await req.db.from('tasks').select('*').eq('organization_id', site.row.organization_id);
    const tasks = (data || []).map(toTask);
    const open = tasks.filter((t) => t.status !== 'done');
    json(res, {
      tasks,
      summary: {
        open: open.length,
        openCritical: open.filter((t) => t.priority === 'critical').length,
        overdue: open.filter((t) => t.dueDate && new Date(t.dueDate) < new Date()).length,
      },
    });
  }

  async function resolveSite(req, actor) {
    const requested = req.query.siteId || req.query.site_id
      || (req.body && (req.body.siteId || req.body.site_id))
      || null;
    let query = req.db.from('sites').select('id, organization_id, domain, name, organizations(status)');
    if (requested) query = query.eq('id', requested);
    else if (actor.supportOrgId && actor.isPlatformAdmin) query = query.eq('organization_id', actor.supportOrgId);
    else if (actor.memberships[0]) query = query.eq('organization_id', actor.memberships[0].organization_id);
    else if (!actor.isPlatformAdmin) return { error: 'no company', status: 403 };
    else query = query.eq('id', RYTSENSE_SITE);
    const { data, error } = await query.limit(1).maybeSingle();
    if (error) return { error: error.message, status: 500 };
    if (!data) return { error: 'not found', status: 404 };
    const access = siteAccess(actor, data);
    if (access.error) return access;
    if (orgStatus(actor.memberships.find((m) => m.organization_id === data.organization_id)) === 'suspended' && actor.supportOrgId !== data.organization_id) {
      return { error: 'company suspended', status: 403 };
    }
    return { row: data, role: access.role };
  }

  return app;
}

function cronOk(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return safeEqual(req.get('x-cron-secret') || '', secret);
}

function csv(value) {
  let text = String(value == null ? '' : value);
  // Stop spreadsheet apps from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function toTask(row) {
  return {
    id: row.id,
    title: row.title,
    details: row.details,
    status: row.status,
    priority: row.priority,
    assignee: row.assignee,
    team: row.team,
    dueDate: row.due_date,
    source: row.source,
  };
}

function assembleOverview(site, days) {
  const gsc = days.find((d) => d.source === 'gsc');
  const ga4 = days.filter((d) => d.source === 'ga4');
  return {
    site: site.domain,
    organizationId: site.organization_id || RYTSENSE_ORG,
    siteId: site.id,
    updatedAt: (gsc && gsc.day) || new Date().toISOString(),
    gsc: gsc ? { current: gsc.payload, period: gsc.payload.period || null } : null,
    ga4: {
      totals: ga4[0] ? ga4[0].payload : null,
      daily: ga4.map((d) => ({ date: d.day, sessions: d.payload.sessions })),
    },
  };
}

const port = Number(process.env.PORT || 8787);
const startedDirectly = /index\.js$/i.test(process.argv[1] || '');
if (startedDirectly) {
  createApp()
    .listen(port, '0.0.0.0', () => {
      console.log('Growth Board API on ' + port);
      if (!teamLoginConfigured()) {
        console.warn('Team login disabled: set TEAM_USERNAME, TEAM_PASSWORD and SESSION_SECRET to enable it.');
      }
    })
    .on('error', (err) => {
      console.error('API listen failed:', err.message);
      process.exit(1);
    });
}
