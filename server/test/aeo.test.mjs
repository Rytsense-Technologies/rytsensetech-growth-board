import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isQuestionLike, classifyIntent, toQuestion, detectMention, slugify,
  buildLlmsTxt, parseSitemapUrls, templateDraft, leadParagraph, faqJsonLd,
} from '../src/agents/aeo-lib.js';
import { buildRequest, parseResponse, callProvider, PROVIDERS } from '../src/llm/gateway.js';
import { markdownToHtml } from '../src/agents/roles/publisher.js';
import { WAVES, DEPARTMENT_ROLES } from '../src/agents/orchestrator.js';

test('question detection + intent', () => {
  assert.equal(isQuestionLike('how to fix cls'), true);
  assert.equal(isQuestionLike('best seo agency chennai'), true);
  assert.equal(isQuestionLike('rytsense'), false);
  assert.equal(classifyIntent('ahrefs vs semrush'), 'comparison');
  assert.equal(classifyIntent('seo agency near me'), 'local');
  assert.equal(classifyIntent('best ai development company'), 'commercial');
  assert.equal(classifyIntent('what is schema markup'), 'informational');
});

test('toQuestion turns queries into natural prompts', () => {
  assert.equal(toQuestion('how to fix cls'), 'How to fix cls?');
  assert.equal(toQuestion('best seo tools'), 'What are the best seo tools?');
  assert.match(toQuestion('ahrefs vs semrush'), /which is better\?$/);
  assert.equal(toQuestion('Already a question?'), 'Already a question?');
});

test('detectMention finds brand, citation, competitor order', () => {
  const text = 'Top picks: 1. Acme Corp (acme.com) 2. Rytsense Technologies — strong AI dev shop. 3. Globex.';
  const r = detectMention(text, { brand: 'Rytsense', domain: 'www.rytsensetech.com', competitors: ['acme.com', 'globex.com', 'initech.com'] });
  assert.equal(r.mentioned, true);
  assert.equal(r.cited, false);
  assert.equal(r.position, 2);
  assert.deepEqual(r.competitors_mentioned.sort(), ['acme.com', 'globex.com']);

  const c = detectMention('See sources.', { brand: 'Zzz', domain: 'rytsensetech.com' }, ['https://rytsensetech.com/blog/x']);
  assert.equal(c.cited, true);
  assert.equal(c.mentioned, true);

  const none = detectMention('Use Acme.', { brand: 'Rytsense', domain: 'rytsensetech.com', competitors: ['acme.com'] });
  assert.equal(none.mentioned, false);
  assert.equal(none.position, null);
});

test('brand match is word-bounded', () => {
  const r = detectMention('The arcade was fun', { brand: 'arc', domain: 'arc.dev' });
  assert.equal(r.mentioned, false);
});

test('slugify + template + lead paragraph + faq schema', () => {
  assert.equal(slugify("What's the best SEO tool?"), 'whats-the-best-seo-tool');
  const t = templateDraft({ question: 'How much does SEO cost?', domain: 'acme.com' });
  assert.match(t.body_md, /^# How much does SEO cost/);
  assert.ok(t.meta_description.length <= 155);
  assert.equal(leadParagraph('# H\n\n> Direct **answer** here.\n\n## More'), 'Direct answer here.');
  const s = faqJsonLd('Q?', 'A');
  assert.equal(s['@type'], 'FAQPage');
  assert.equal(s.mainEntity[0].name, 'Q?');
});

test('llms.txt builder + sitemap parsing', () => {
  const urls = parseSitemapUrls('<urlset><url><loc>https://a.com/</loc></url><url><loc> https://a.com/blog/x </loc></url></urlset>');
  assert.deepEqual(urls, ['https://a.com/', 'https://a.com/blog/x']);
  const txt = buildLlmsTxt({ name: 'Acme', description: 'Widgets', pages: [
    { url: 'https://a.com/', title: 'Home' },
    { url: 'https://a.com/blog/x', title: 'Post X', description: 'about x' },
  ] });
  assert.match(txt, /^# Acme\n\n> Widgets/);
  assert.match(txt, /## Blog\n\n- \[Post X\]\(https:\/\/a.com\/blog\/x\): about x/);
});

test('gateway builds anthropic + openai-compatible requests', () => {
  const a = buildRequest('anthropic', { key: 'k', system: 'sys', prompt: 'hi' });
  assert.equal(a.init.headers['x-api-key'], 'k');
  assert.equal(JSON.parse(a.init.body).system, 'sys');
  const o = buildRequest('openrouter', { key: 'k2', system: 'sys', prompt: 'hi', model: 'm' });
  assert.equal(o.init.headers.authorization, 'Bearer k2');
  const body = JSON.parse(o.init.body);
  assert.equal(body.model, 'm');
  assert.equal(body.messages[0].role, 'system');
  const l = buildRequest('ollama', { key: null, prompt: 'hi' });
  assert.equal(l.init.headers.authorization, undefined);
  assert.match(l.url, /\/v1\/chat\/completions$/);
  assert.ok(PROVIDERS.perplexity.searchGrounded);
});

test('gateway parses responses incl. perplexity citations', () => {
  assert.equal(parseResponse('anthropic', { content: [{ text: 'a' }, { text: 'b' }] }).text, 'a\nb');
  const p = parseResponse('perplexity', { choices: [{ message: { content: 'x' } }], citations: ['https://u'] });
  assert.equal(p.text, 'x');
  assert.deepEqual(p.citations, ['https://u']);
});

test('callProvider uses injected fetch and surfaces HTTP errors', async () => {
  const ok = await callProvider('openai', 'k', { prompt: 'q' }, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'answer' } }] }) }),
  });
  assert.equal(ok.text, 'answer');
  await assert.rejects(
    callProvider('openai', 'k', { prompt: 'q' }, { fetchImpl: async () => ({ ok: false, status: 429, text: async () => 'rate' }) }),
    /openai 429/
  );
});

test('publisher markdown → html escapes and lists', () => {
  const h = markdownToHtml('# T\n\n- a <b>\n- **b**\n\npara [l](https://x.y)');
  assert.match(h, /<h1>T<\/h1>/);
  assert.match(h, /<li>a &lt;b&gt;<\/li>/);
  assert.match(h, /<strong>b<\/strong>/);
  assert.match(h, /<a href="https:\/\/x.y">l<\/a>/);
});

test('new waves + agents registered', () => {
  assert.ok(WAVES.includes('aeo-weekly'));
  assert.ok(WAVES.includes('content-engine'));
  for (const r of ['question-miner', 'ai-visibility', 'llms-txt', 'content-writer', 'publisher']) assert.ok(DEPARTMENT_ROLES.includes(r));
  assert.equal(DEPARTMENT_ROLES.length, 26);
});
