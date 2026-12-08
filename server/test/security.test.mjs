import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, assertPublicUrl, safeFetch } from '../src/agents/net.js';
import { assertAllowed, operationKey, ACTION } from '../src/agents/policy.js';
import { resolveApiKey } from '../src/agents/keys.js';
import { draftRevision } from '../src/agents/hash.js';
import { runPublisher } from '../src/agents/roles/publisher.js';
import { fakeDb } from './helpers/fake-db.mjs';

test('private and reserved addresses are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('assertPublicUrl refuses internal hosts and odd schemes', () => {
  for (const u of ['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'http://localhost:8787/', 'http://user:pw@example.com/', 'gopher://x', 'http://[::1]/']) {
    assert.throws(() => assertPublicUrl(u), /not allowed|invalid/, u);
  }
  assert.equal(assertPublicUrl('https://example.com/a').hostname, 'example.com');
});

test('safeFetch refuses loopback before connecting', async () => {
  await assert.rejects(safeFetch('http://127.0.0.1:1/'), /not allowed/);
});

test('approvals are bound to one exact operation and consumed once', async () => {
  const db = fakeDb();
  const base = { organizationId: 'org1', siteId: 'site1', action: ACTION.CMS_WRITE, actor: 'agent', payload: { changes: [1] } };

  const first = await assertAllowed(db, base);
  assert.equal(first.mode, 'pending_approval');
  const again = await assertAllowed(db, base);
  assert.equal(again.approvalId, first.approvalId, 'no duplicate pending rows');
  assert.equal(db.tables.agent_approvals.length, 1);

  db.tables.agent_approvals[0].status = 'approved';
  // Different payload or different site must NOT use this approval.
  assert.equal((await assertAllowed(db, { ...base, payload: { changes: [2] } })).allowed, false);
  assert.equal((await assertAllowed(db, { ...base, siteId: 'site2' })).allowed, false);

  const ok = await assertAllowed(db, base);
  assert.equal(ok.allowed, true);
  assert.equal(db.tables.agent_approvals[0].status, 'consumed');
  // Replay is refused.
  assert.equal((await assertAllowed(db, base)).allowed, false);
  assert.notEqual(operationKey('cms_write', 's', { a: 1, b: 2 }), operationKey('cms_write', 's', { a: 1, b: 3 }));
  assert.equal(operationKey('x', 's', { a: 1, b: 2 }), operationKey('x', 's', { b: 2, a: 1 }));
});

test('ship credentials never fall back to host env for tenants', async () => {
  process.env.GITHUB_TOKEN = 'host-gh';
  process.env.WORDPRESS_APP_PASSWORD = 'host-wp';
  process.env.OPENAI_API_KEY = 'host-oa';
  process.env.PLATFORM_OWNER_ORG_ID = 'owner-org';
  const db = fakeDb();
  assert.equal((await resolveApiKey(db, 'tenant', 'github')).key, null);
  assert.equal((await resolveApiKey(db, 'tenant', 'wordpress')).key, null);
  assert.equal((await resolveApiKey(db, 'tenant', 'openai')).key, 'host-oa');
  assert.equal((await resolveApiKey(db, 'owner-org', 'github')).key, 'host-gh');
  delete process.env.GITHUB_TOKEN; delete process.env.WORDPRESS_APP_PASSWORD; delete process.env.OPENAI_API_KEY; delete process.env.PLATFORM_OWNER_ORG_ID;
});

function publisherDb(draftPatch = {}) {
  const draft = { id: 'd1', site_id: 's1', kind: 'aeo_page', title: 'T', slug: 't', meta_description: 'm', body_md: '# T', schema_jsonld: null, status: 'approved', ...draftPatch };
  if (!('approved_revision' in draftPatch)) draft.approved_revision = draftRevision(draft);
  return fakeDb({
    site_agent_settings: [{ site_id: 's1', organization_id: 'o1', autonomy: 'ship', wordpress_url: null }],
    content_drafts: [draft],
  });
}

test('publisher refuses drafts edited after approval', async () => {
  process.env.PLATFORM_OWNER_ORG_ID = 'o1';
  process.env.CMS_WEBHOOK_SECRET = 'https://hooks.example.com/x';
  const db = publisherDb({ approved_revision: 'stale' });
  let calls = 0;
  const out = await runPublisher(db, { id: 's1', organization_id: 'o1', domain: 'a.com' }, { fetchImpl: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({}) }; } });
  assert.equal(calls, 0);
  assert.equal(out.results[0].reason, 'revision_changed');
  assert.equal(db.tables.content_drafts[0].status, 'draft');
});

test('overlapping publisher runs deliver a draft once', async () => {
  const db = publisherDb();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; await new Promise((r) => setTimeout(r, 5)); return { ok: true, status: 200, json: async () => ({}) }; };
  const site = { id: 's1', organization_id: 'o1', domain: 'a.com' };
  await Promise.all([runPublisher(db, site, { fetchImpl }), runPublisher(db, site, { fetchImpl })]);
  assert.equal(calls, 1);
  assert.equal(db.tables.content_drafts[0].status, 'published');
  delete process.env.PLATFORM_OWNER_ORG_ID; delete process.env.CMS_WEBHOOK_SECRET;
});
