/**
 * MCP server (Streamable HTTP, JSON responses) — lets OpenClaw, Hermes Agent, Claude, Cursor or
 * any MCP client drive the SEO department: read the board, run waves, review drafts, approve.
 *
 * Auth: `Authorization: Bearer sbk_…` org agent token (hashed in agent_api_tokens, migration 0010).
 * Scopes: read (default) · run (start waves, add questions) · approve (decide drafts / approvals).
 * A token is bound to one organization and optionally one site; it can never reach another tenant.
 */
import { createHash, randomBytes } from 'node:crypto';

export const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'seo-board', version: '1.1.0' };

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function newToken() {
  return `sbk_${randomBytes(24).toString('base64url')}`;
}

const WAVES = ['dept-daily', 'audit-full', 'rank-weekly', 'psi', 'aeo-weekly', 'content-engine'];

export const TOOLS = [
  {
    name: 'seo_overview',
    scope: 'read',
    description: 'Snapshot of the SEO department for the site: open issues by priority, open tasks, drafts awaiting review, AI mention rate, last agent wave.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_issues',
    scope: 'read',
    description: 'List open SEO issues found by the agents (crawl, Search Console, PageSpeed, AI visibility).',
    inputSchema: {
      type: 'object',
      properties: {
        priority: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
        category: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ai_visibility',
    scope: 'read',
    description: 'Whether ChatGPT / Perplexity / Gemini / Claude mention or cite the brand for tracked buyer questions, with competitors they recommend instead.',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50, default: 15 } }, additionalProperties: false },
  },
  {
    name: 'list_drafts',
    scope: 'read',
    description: 'Content drafts written by the agents (answer pages, llms.txt) and their review status.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['draft', 'approved', 'rejected', 'publishing', 'published', 'failed'] }, include_body: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
  },
  {
    name: 'list_approvals',
    scope: 'read',
    description: 'Risky agent operations (PRs, CMS writes, outreach) waiting for a human decision.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_playbooks',
    scope: 'read',
    description: 'Live-verified SEO fixes this company has learned, as an agentskills.io SKILL.md document.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'run_wave',
    scope: 'run',
    description: `Start an agent wave. Waves: ${WAVES.join(', ')}. Agents respect the site's autonomy level; risky actions still need human approval.`,
    inputSchema: { type: 'object', properties: { wave: { type: 'string', enum: WAVES } }, required: ['wave'], additionalProperties: false },
  },
  {
    name: 'add_question',
    scope: 'run',
    description: 'Track a buyer question for AI visibility (e.g. "best SEO agency for SaaS in Chennai").',
    inputSchema: { type: 'object', properties: { question: { type: 'string', minLength: 5, maxLength: 300 } }, required: ['question'], additionalProperties: false },
  },
  {
    name: 'decide_draft',
    scope: 'approve',
    description: 'Approve or reject a content draft on behalf of the human you are chatting with. Approval binds to the current revision.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, decision: { type: 'string', enum: ['approved', 'rejected'] } },
      required: ['id', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'decide_approval',
    scope: 'approve',
    description: 'Approve or reject a pending risky agent operation (one exact operation; consumed on use).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, decision: { type: 'string', enum: ['approved', 'rejected'] } },
      required: ['id', 'decision'],
      additionalProperties: false,
    },
  },
];

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}
function textResult(obj, isError = false) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }], isError };
}

/** Resolve a bearer token to { organizationId, siteId, scopes, tokenId } or null. */
export async function authenticate(db, authHeader) {
  const m = /^Bearer\s+(sbk_[A-Za-z0-9_-]{20,})$/.exec(String(authHeader || ''));
  if (!m || !db) return null;
  const { data } = await db
    .from('agent_api_tokens')
    .select('id, organization_id, site_id, scopes, revoked_at')
    .eq('token_hash', hashToken(m[1]))
    .maybeSingle();
  if (!data || data.revoked_at) return null;
  db.from('agent_api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', data.id).then(() => null, () => null);
  return { tokenId: data.id, organizationId: data.organization_id, siteId: data.site_id, scopes: data.scopes || ['read'] };
}

async function resolveTokenSite(db, auth) {
  let q = db.from('sites').select('id, organization_id, domain, name').eq('organization_id', auth.organizationId);
  if (auth.siteId) q = q.eq('id', auth.siteId);
  const { data } = await q.limit(1).maybeSingle();
  return data || null;
}

/** Tool implementations. `deps` injects runWave and draftRevision so this stays testable. */
export async function callTool(db, auth, site, name, args = {}, deps = {}) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return textResult(`unknown tool ${name}`, true);
  if (!auth.scopes.includes(tool.scope) && !(tool.scope === 'read')) {
    return textResult(`token lacks the "${tool.scope}" scope for ${name}`, true);
  }
  const sid = site.id;

  if (name === 'seo_overview') {
    const [{ data: issues }, { data: tasks }, { data: drafts }, { data: checks }, { data: settings }] = await Promise.all([
      db.from('issues').select('priority').eq('site_id', sid).eq('status', 'open').limit(5000),
      db.from('tasks').select('status').eq('site_id', sid).neq('status', 'done').limit(5000),
      db.from('content_drafts').select('status').eq('site_id', sid).eq('status', 'draft').limit(500),
      db.from('aeo_checks').select('mentioned, cited').eq('site_id', sid).order('created_at', { ascending: false }).limit(300),
      db.from('site_agent_settings').select('autonomy, last_wave, last_wave_at').eq('site_id', sid).maybeSingle(),
    ]);
    const byPriority = {};
    (issues || []).forEach((i) => { byPriority[i.priority || 'unknown'] = (byPriority[i.priority || 'unknown'] || 0) + 1; });
    const c = checks || [];
    return textResult({
      site: site.domain,
      openIssues: (issues || []).length,
      issuesByPriority: byPriority,
      openTasks: (tasks || []).length,
      draftsAwaitingReview: (drafts || []).length,
      aiMentionRate: c.length ? `${Math.round((100 * c.filter((x) => x.mentioned).length) / c.length)}%` : 'no checks yet',
      aiCitationRate: c.length ? `${Math.round((100 * c.filter((x) => x.cited).length) / c.length)}%` : 'no checks yet',
      autonomy: settings?.autonomy || 'suggest',
      lastWave: settings?.last_wave ? `${settings.last_wave} @ ${settings.last_wave_at}` : 'never',
    });
  }

  if (name === 'list_issues') {
    let q = db.from('issues').select('id, category_label, category, priority, url, action, note').eq('site_id', sid).eq('status', 'open');
    if (args.priority) q = q.eq('priority', args.priority);
    if (args.category) q = q.eq('category', args.category);
    const { data, error } = await q.limit(Math.min(100, Number(args.limit) || 20));
    if (error) return textResult(error.message, true);
    return textResult(data || []);
  }

  if (name === 'ai_visibility') {
    const { data: prompts } = await db.from('aeo_prompts').select('id, prompt').eq('site_id', sid).eq('status', 'active').limit(Math.min(50, Number(args.limit) || 15));
    const { data: checks } = await db.from('aeo_checks').select('prompt_id, engine, mentioned, cited, competitors_mentioned, created_at').eq('site_id', sid).order('created_at', { ascending: false }).limit(1000);
    const latest = new Map();
    for (const ch of checks || []) {
      const k = `${ch.prompt_id}|${ch.engine}`;
      if (!latest.has(k)) latest.set(k, ch);
    }
    const rows = (prompts || []).map((p) => {
      const r = [...latest.values()].filter((x) => x.prompt_id === p.id);
      return {
        question: p.prompt,
        mentionedBy: r.filter((x) => x.mentioned).map((x) => x.engine),
        notMentionedBy: r.filter((x) => !x.mentioned).map((x) => x.engine),
        competitors: [...new Set(r.flatMap((x) => x.competitors_mentioned || []))],
      };
    });
    return textResult(rows);
  }

  if (name === 'list_drafts') {
    let q = db.from('content_drafts').select(`id, kind, title, status, model, published_url, publish_detail, updated_at${args.include_body ? ', body_md' : ''}`).eq('site_id', sid);
    if (args.status) q = q.eq('status', args.status);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(50);
    if (error) return textResult(error.message, true);
    return textResult((data || []).map((d) => ({ ...d, review: d.publish_detail?.review || null, publish_detail: undefined })));
  }

  if (name === 'list_approvals') {
    const { data } = await db.from('agent_approvals').select('id, kind, payload, created_at, created_by').eq('organization_id', auth.organizationId).eq('site_id', sid).eq('status', 'pending').limit(50);
    return textResult(data || []);
  }

  if (name === 'get_playbooks') {
    const { playbooksToSkillMd } = await import('../agents/playbooks.js');
    const { data } = await db.from('agent_memories').select('content, meta').eq('organization_id', auth.organizationId).eq('kind', 'playbook').limit(300);
    return textResult(playbooksToSkillMd({ orgName: site.name || site.domain, playbooks: data || [] }));
  }

  if (name === 'run_wave') {
    if (!WAVES.includes(args.wave)) return textResult('invalid wave', true);
    if (!deps.runWave) return textResult('runner unavailable', true);
    const out = await deps.runWave(db, { siteId: sid, wave: args.wave, actor: `mcp:${auth.tokenId}` });
    return textResult({
      wave: args.wave,
      ok: out.ok,
      skipped: out.skipped || false,
      seconds: Math.round((out.ms || 0) / 1000),
      steps: (out.steps || []).map((s) => ({ agent: s.name, ok: !s.error, skipped: Boolean(s.skipped), note: s.error || s.reason || undefined })),
    });
  }

  if (name === 'add_question') {
    const { classifyIntent } = await import('../agents/aeo-lib.js');
    const prompt = String(args.question || '').trim().slice(0, 300);
    if (prompt.length < 5) return textResult('question too short', true);
    const { error } = await db.from('aeo_prompts').upsert(
      { organization_id: auth.organizationId, site_id: sid, prompt, source: 'manual', intent: classifyIntent(prompt) },
      { onConflict: 'site_id,prompt', ignoreDuplicates: true }
    );
    return error ? textResult(error.message, true) : textResult({ ok: true, tracking: prompt });
  }

  if (name === 'decide_draft') {
    const { data: d } = await db.from('content_drafts').select('id, status, title, slug, meta_description, body_md, schema_jsonld').eq('id', args.id).eq('site_id', sid).maybeSingle();
    if (!d) return textResult('draft not found', true);
    if (['publishing', 'published'].includes(d.status)) return textResult(`draft is ${d.status}`, true);
    const { draftRevision } = await import('../agents/hash.js');
    const { data, error } = await db
      .from('content_drafts')
      .update({
        status: args.decision,
        approved_revision: args.decision === 'approved' ? draftRevision(d) : null,
        decided_by: `mcp:${auth.tokenId}`,
        updated_at: new Date().toISOString(),
      })
      .eq('id', d.id)
      .eq('status', d.status)
      .select('id, status');
    if (error) return textResult(error.message, true);
    if (!data || !data.length) return textResult('draft changed concurrently; list again', true);
    return textResult({ ok: true, id: d.id, status: args.decision });
  }

  if (name === 'decide_approval') {
    const { data, error } = await db
      .from('agent_approvals')
      .update({ status: args.decision, decided_by: `mcp:${auth.tokenId}`, decided_at: new Date().toISOString() })
      .eq('id', args.id)
      .eq('organization_id', auth.organizationId)
      .eq('site_id', sid)
      .eq('status', 'pending')
      .select('id, kind, status');
    if (error) return textResult(error.message, true);
    if (!data || !data.length) return textResult('approval not found or no longer pending', true);
    return textResult({ ok: true, ...data[0] });
  }

  return textResult(`unhandled tool ${name}`, true);
}

/** Handle one JSON-RPC message. Returns a response object, or null for notifications. */
export async function handleRpc(db, auth, site, msg, deps = {}) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'invalid request');
  const isNotification = msg.id === undefined || msg.id === null;
  switch (msg.method) {
    case 'initialize':
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: `SEO department for ${site.domain}. Start with seo_overview. Agents never publish or open PRs without a human approval; when the user approves something in chat, call decide_draft / decide_approval.`,
      });
    case 'ping':
      return rpcResult(msg.id, {});
    case 'tools/list':
      return rpcResult(msg.id, {
        tools: TOOLS.filter((t) => t.scope === 'read' || auth.scopes.includes(t.scope)).map(({ scope, ...t }) => t),
      });
    case 'tools/call': {
      const name = msg.params?.name;
      const out = await callTool(db, auth, site, name, msg.params?.arguments || {}, deps);
      return rpcResult(msg.id, out);
    }
    default:
      if (isNotification) return null;
      return rpcError(msg.id, -32601, `method not found: ${msg.method}`);
  }
}

/** Express handler for POST /mcp (and GET → 405, as the spec allows when SSE is not offered). */
export function createMcpHandler({ getDb, runWave }) {
  return async (req, res) => {
    if (req.method === 'GET') return res.status(405).set('allow', 'POST').end();
    const db = getDb();
    if (!db) return res.status(503).json(rpcError(null, -32000, 'database not configured'));
    const auth = await authenticate(db, req.get('authorization'));
    if (!auth) return res.status(401).set('www-authenticate', 'Bearer').json(rpcError(null, -32001, 'invalid or missing agent token'));
    const site = await resolveTokenSite(db, auth);
    if (!site) return res.status(403).json(rpcError(null, -32002, 'no site for this token'));
    const body = req.body;
    const batch = Array.isArray(body) ? body : [body];
    const out = [];
    for (const msg of batch) {
      try {
        const r = await handleRpc(db, auth, site, msg, { runWave });
        if (r) out.push(r);
      } catch (err) {
        out.push(rpcError(msg?.id, -32603, String(err.message || err).slice(0, 300)));
      }
    }
    if (!out.length) return res.status(202).end();
    res.set('mcp-protocol-version', PROTOCOL_VERSION);
    return res.json(Array.isArray(body) ? out : out[0]);
  };
}
