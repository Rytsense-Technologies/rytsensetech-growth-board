/** Pure helpers for the AEO / content engine (unit-tested, no I/O). */

const QUESTION_RE = /^(who|what|which|when|where|why|how|is|are|can|does|do|should|best|top|vs|compare|cost|price)\b|\b(vs\.?|versus|near me|best|top \d+|cost|pricing|price|alternatives?|review|how to)\b/i;

export function isQuestionLike(q) {
  return QUESTION_RE.test(String(q || '').trim());
}

export function classifyIntent(q) {
  const s = String(q || '').toLowerCase();
  if (/\b(vs\.?|versus|compare|alternative)/.test(s)) return 'comparison';
  if (/\b(near me|in [a-z]+$|local)\b/.test(s)) return 'local';
  if (/\b(best|top|cost|price|pricing|hire|agency|company|services?|buy)\b/.test(s)) return 'commercial';
  return 'informational';
}

/** Turn a GSC query into a natural question an AI user would ask. */
export function toQuestion(q) {
  const s = String(q || '').trim().replace(/\s+/g, ' ');
  if (!s) return '';
  if (/\?$/.test(s)) return s;
  if (/^(who|what|which|when|where|why|how|is|are|can|does|do|should)\b/i.test(s)) return s.charAt(0).toUpperCase() + s.slice(1) + '?';
  if (/\b(vs\.?|versus)\b/i.test(s)) return `${s.charAt(0).toUpperCase() + s.slice(1)}: which is better?`;
  if (/^(best|top)\b/i.test(s)) return `What are the ${s}?`;
  return `What is the best option for ${s}?`;
}

export function brandFromDomain(domain) {
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  return host.split('.')[0] || host;
}

/** Seed prompts when GSC has no data yet. */
export function seedQuestions({ brand, domain, topics = [] }) {
  const b = brand || brandFromDomain(domain);
  const out = [`What is ${b} and what do they offer?`, `Is ${b} a good choice? Reviews and alternatives`];
  for (const t of topics.slice(0, 6)) {
    out.push(`What are the best companies for ${t}?`, `How much does ${t} cost?`);
  }
  return out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Detect whether an AI answer mentions the brand / cites the domain, and which competitors appear.
 * position = 1-based order of first brand mention among brand+competitors (null if absent).
 */
export function detectMention(text, { brand, domain, competitors = [] }, citations = []) {
  const body = String(text || '');
  const lower = body.toLowerCase();
  const host = String(domain || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].toLowerCase();
  const names = [brand, host, brandFromDomain(host)].filter((n) => n && n.length >= 3);
  let brandIdx = -1;
  for (const n of names) {
    const m = new RegExp(`\\b${escapeRe(n.toLowerCase())}\\b`).exec(lower);
    if (m && (brandIdx === -1 || m.index < brandIdx)) brandIdx = m.index;
  }
  const cited = Boolean(host) && (lower.includes(host) || citations.some((c) => String(c).toLowerCase().includes(host)));
  const compHits = [];
  for (const c of competitors) {
    const key = String(c).toLowerCase().replace(/^www\./, '');
    const label = key.split('.')[0];
    const re = new RegExp(`\\b(${escapeRe(key)}|${escapeRe(label)})\\b`);
    const m = re.exec(lower);
    if (m) compHits.push({ name: key, idx: m.index });
  }
  const mentioned = brandIdx >= 0 || cited;
  let position = null;
  if (brandIdx >= 0) position = 1 + compHits.filter((c) => c.idx < brandIdx).length;
  else if (cited) position = compHits.length + 1;
  return { mentioned, cited, position, competitors_mentioned: compHits.map((c) => c.name) };
}

export function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[?'"’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** No-model fallback draft: a structured outline humans can finish. */
export function templateDraft({ question, brand, domain }) {
  const b = brand || brandFromDomain(domain);
  const title = question.replace(/\?$/, '');
  const body = [
    `# ${title}`,
    '',
    `> Short answer (40–60 words): answer "${question}" directly, name ${b} where it genuinely fits, and state who it is for.`,
    '',
    '## Key points',
    '- Point 1 — a fact you can back with evidence (case study, number, certification).',
    '- Point 2 — how to choose / criteria a buyer should use.',
    '- Point 3 — cost, timeline or process, with real ranges.',
    '',
    `## How ${b} approaches this`,
    'Describe your actual process, proof and differentiators. No invented metrics.',
    '',
    '## FAQ',
    `### ${question}`,
    'One-paragraph direct answer.',
    '',
    '_Template draft — no model key configured. Add a model key in Agents → Org API keys to auto-write._',
  ].join('\n');
  return { title, body_md: body, meta_description: `${title} — answered by ${b}.`.slice(0, 155) };
}

export function faqJsonLd(question, answerText) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: String(answerText || '').slice(0, 1000) },
      },
    ],
  };
}

/** First paragraph that isn't a heading — used as the FAQ answer + meta. */
export function leadParagraph(md) {
  const parts = String(md || '').split(/\n\s*\n/).map((p) => p.trim());
  const p = parts.find((x) => x && !x.startsWith('#') && !x.startsWith('```')) || '';
  return p.replace(/^>\s*/, '').replace(/[*_`]/g, '').slice(0, 600);
}

/** Build llms.txt (https://llmstxt.org) from site pages. */
export function buildLlmsTxt({ name, description, pages = [] }) {
  const lines = [`# ${name}`, '', `> ${description || `Official site of ${name}.`}`, ''];
  const groups = {};
  for (const p of pages) {
    let section = 'Pages';
    try {
      const seg = new URL(p.url).pathname.split('/').filter(Boolean)[0];
      if (seg) section = seg.charAt(0).toUpperCase() + seg.slice(1).replace(/[-_]/g, ' ');
    } catch {
      /* keep */
    }
    (groups[section] ||= []).push(p);
  }
  for (const [section, list] of Object.entries(groups)) {
    lines.push(`## ${section}`, '');
    for (const p of list.slice(0, 40)) {
      const t = (p.title || p.url).replace(/[\[\]]/g, '');
      lines.push(`- [${t}](${p.url})${p.description ? `: ${p.description}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}

export function parseSitemapUrls(xml, limit = 60) {
  const out = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) && out.length < limit) out.push(m[1]);
  return out;
}
