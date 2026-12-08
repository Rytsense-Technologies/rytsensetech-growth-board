import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRpc, authenticate, hashToken, newToken, TOOLS } from '../src/mcp/server.js';
import { resolveChain, tierFor, DEFAULT_CHAINS } from '../src/llm/router.js';
import { complete, buildRequest } from '../src/llm/gateway.js';
import { buildPlaybook, playbooksToSkillMd, learnFromVerified, recallPlaybooks } from '../src/agents/playbooks.js';
import { parseQuestionList } from '../src/agents/roles/question_miner.js';
import { parseReview } from '../src/agents/roles/content_writer.js';
import { draftRevision } from '../src/agents/hash.js';
import { fakeDb } from './helpers/fake-db.mjs';

const site = { id: 's1', organization_id: 'o1', domain: 'acme.com', name: 'Acme' };

test('MCP initialize + tools/list respects scopes', async () => {
  const db = fakeDb();
  const init = await handleRpc(db, { scopes: ['read'] }, site, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'seo-board');
  assert.ok(init.result.capabilities.tools);
  const readOnly = await handleRpc(db, { scopes: ['read'] }, site, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = readOnly.result.tools.map((t) => t.name);
  assert.ok(names.includes('seo_overview'));
  assert.ok(!names.includes('run_wave'));
  assert.ok(!names.includes('decide_draft'));
  assert.ok(readOnly.result.tools.every((t) => t.inputSchema && !('scope' in t)));
  const full = await handleRpc(db, { scopes: ['read', 'run', 'approve'] }, site, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(full.result.tools.length, TOOLS.length);
  assert.equal(await handleRpc(db, { scopes: ['read'] }, site, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handleRpc(db, { scopes: ['read'] }, site, { jsonrpc: '2.0', id: 4, method: 'nope' })).error.code, -32601);
});

test('MCP refuses tools outside token scope', async () => {
  const db = fakeDb();
  const r = await handleRpc(db, { scopes: ['read'], tokenId: 't' }, site, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_wave', arguments: { wave: 'psi' } } });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /lacks the "run" scope/);
});

test('MCP run_wave calls the runner for the token site only', async () => {
  const db = fakeDb();
  let called = null;
  const runWave = async (_db, args) => { called = args; return { ok: true, ms: 1200, steps: [{ name: 'recon' }, { name: 'psi', error: 'no key' }] }; };
  const r = await handleRpc(db, { scopes: ['read', 'run'], tokenId: 't1' }, site, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_wave', arguments: { wave: 'aeo-weekly', siteId: 'other' } } }, { runWave });
  assert.equal(called.siteId, 's1');
  assert.equal(called.wave, 'aeo-weekly');
  assert.match(r.result.content[0].text, /"agent": "psi"/);
});

test('MCP decide_draft binds approval to current revision', async () => {
  const draft = { id: 'd1', site_id: 's1', status: 'draft', title: 'T', slug: 't', meta_description: '', body_md: '# T', schema_jsonld: null };
  const db = fakeDb({ content_drafts: [draft] });
  const r = await handleRpc(db, { scopes: ['read', 'approve'], tokenId: 't' }, site, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'decide_draft', arguments: { id: 'd1', decision: 'approved' } } });
  assert.equal(r.result.isError, false);
  assert.equal(db.tables.content_drafts[0].approved_revision, draftRevision(draft));
  const other = await handleRpc(fakeDb({ content_drafts: [{ ...draft, site_id: 'x' }] }), { scopes: ['read', 'approve'], tokenId: 't' }, site, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'decide_draft', arguments: { id: 'd1', decision: 'approved' } } });
  assert.equal(other.result.isError, true, 'cannot touch another site');
});

test('MCP tokens: hashed lookup, revoked refused', async () => {
  const tok = newToken();
  assert.match(tok, /^sbk_/);
  const db = fakeDb({ agent_api_tokens: [{ id: 'k1', organization_id: 'o1', site_id: 's1', scopes: ['read'], token_hash: hashToken(tok), revoked_at: null }] });
  assert.equal((await authenticate(db, `Bearer ${tok}`)).organizationId, 'o1');
  assert.equal(await authenticate(db, 'Bearer sbk_wrongwrongwrongwrongwrong'), null);
  assert.equal(await authenticate(db, 'Basic abc'), null);
  db.tables.agent_api_tokens[0].revoked_at = 'now';
  assert.equal(await authenticate(db, `Bearer ${tok}`), null);
});

test('router: tiers, overrides, provider:model entries', () => {
  assert.equal(tierFor('content-writer'), 'writer');
  assert.equal(tierFor('question-miner'), 'fast');
  assert.deepEqual(resolveChain('content-writer', {}, {}).order, DEFAULT_CHAINS.writer);
  const env = { LLM_TIER_FAST: 'groq,ollama' };
  assert.deepEqual(resolveChain('question-miner', {}, env).order, ['groq', 'ollama']);
  const r = resolveChain('content-writer', { tiers: { writer: 'openrouter:deepseek/deepseek-chat,anthropic' } }, env);
  assert.deepEqual(r.order, ['openrouter', 'anthropic']);
  assert.equal(r.models.openrouter, 'deepseek/deepseek-chat');
  const a = resolveChain('content-writer', { tiers: { writer: 'anthropic' }, agents: { 'content-writer': 'openai:gpt-4o' } }, env);
  assert.deepEqual(a.order, ['openai']);
  assert.equal(a.models.openai, 'gpt-4o');
});

test('gateway falls back across providers and honours per-provider model', async () => {
  process.env.OPENAI_API_KEY = 'k1';
  process.env.GROQ_API_KEY = 'k2';
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push([url, body.model]);
    if (url.includes('openai.com')) return { ok: false, status: 500, text: async () => 'down' };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) };
  };
  const out = await complete(fakeDb(), 'o1', { prompt: 'x' }, { order: ['openai', 'groq'], models: { groq: 'qwen' }, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.provider, 'groq');
  assert.equal(seen[1][1], 'qwen');
  assert.match(out.errors[0], /openai 500/);
  delete process.env.OPENAI_API_KEY; delete process.env.GROQ_API_KEY;
});

test('custom OpenAI-compatible endpoint (LiteLLM / vLLM / LM Studio)', () => {
  process.env.CUSTOM_LLM_BASE_URL = 'http://gateway.local:4000/v1/';
  const r = buildRequest('custom', { key: null, prompt: 'x', model: 'my-model' });
  assert.equal(r.url, 'http://gateway.local:4000/v1/chat/completions');
  assert.equal(JSON.parse(r.init.body).model, 'my-model');
  delete process.env.CUSTOM_LLM_BASE_URL;
});

test('playbooks learn from confirmed fixes once and are recalled by category', async () => {
  const db = fakeDb({
    acknowledgements: [
      { id: 'a1', site_id: 's1', source_kind: 'gsc_issue', source_id: 'i1', claim_snapshot: {}, verify_status: 'confirmed', verify_detail: { summary: 'HTTP 200, title present' }, verified_at: '2026-12-01' },
      { id: 'a2', site_id: 's1', source_kind: 'gsc_issue', source_id: 'i2', claim_snapshot: {}, verify_status: 'failed', verify_detail: {} },
    ],
    issues: [{ id: 'i1', category: 'missing_title', url: 'https://acme.com/x', action: 'Add title' }],
    issue_reviews: [{ issue_id: 'i1', fix: 'Add a 50-60 char title with the primary keyword', created_at: '2026-11-30' }],
  });
  const first = await learnFromVerified(db, site);
  assert.equal(first.learned, 1);
  assert.equal((await learnFromVerified(db, site)).learned, 0, 'idempotent');
  const pbs = await recallPlaybooks(db, site, 'missing_title');
  assert.equal(pbs.length, 1);
  assert.match(pbs[0].content, /50-60 char title/);
  assert.match(pbs[0].content, /Proven by: HTTP 200/);
  assert.equal((await recallPlaybooks(db, site, 'noindex')).length, 0);
  const md = playbooksToSkillMd({ orgName: 'Acme', playbooks: pbs });
  assert.match(md, /^---\nname: seo-verified-playbooks\n/);
  assert.match(md, /## missing_title/);
  assert.equal(buildPlaybook({ ack: { source_kind: 'task', claim_snapshot: {}, verify_detail: {} } }).category, 'task');
});

test('model output parsers are tolerant', () => {
  assert.deepEqual(parseQuestionList('Sure! ["What is the best CRM for SMBs", "How much does SEO cost in India?"]'), ['What is the best CRM for SMBs?', 'How much does SEO cost in India?']);
  assert.deepEqual(parseQuestionList('1. Which agency is best for SaaS SEO?\n- How long does SEO take to work?\nnot a question'), ['Which agency is best for SaaS SEO?', 'How long does SEO take to work?']);
  assert.deepEqual(parseReview('Here: {"score": 7, "issues": ["thin intro"], "invented_claims": []}'), { score: 7, issues: ['thin intro'], invented_claims: [] });
  assert.equal(parseReview('no json'), null);
});
