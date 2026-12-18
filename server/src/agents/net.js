/**
 * Restricted egress for agents (crawler, sitemap, verify, llms.txt, CMS/webhooks, browser).
 *
 * Tenant-controlled URLs must never reach private / loopback / link-local / metadata
 * services. The check runs at connect time (custom DNS lookup, so DNS rebinding cannot
 * swap the address after validation) and again on every redirect hop. Credentials are
 * never forwarded across origins: non-GET requests do not follow redirects at all.
 *
 * Local development against localhost: set AGENT_ALLOW_PRIVATE=1.
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export class EgressBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EgressBlockedError';
    this.code = 'EGRESS_BLOCKED';
  }
}

function v4ToInt(ip) {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [v4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

/** True for any address an agent must not contact. */
export function isPrivateAddress(ip) {
  const fam = net.isIP(String(ip || ''));
  if (fam === 4) {
    const n = v4ToInt(ip);
    return V4_BLOCKS.some(([base, mask]) => ((n & mask) >>> 0) === ((base & mask) >>> 0));
  }
  if (fam === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]+:[0-9a-f]+$/.test(s)) return true; // hex-form mapped v4: refuse
    const first = parseInt(s.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (s.startsWith('64:ff9b:') || s.startsWith('2001:db8:') || s.startsWith('100::')) return true;
    return false;
  }
  return true; // not an IP at all → refuse
}

function allowPrivate() {
  return process.env.AGENT_ALLOW_PRIVATE === '1';
}

/** Validate a URL string before any request. Returns a URL or throws. */
export function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new EgressBlockedError('invalid url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new EgressBlockedError(`scheme ${u.protocol} not allowed`);
  if (u.username || u.password) throw new EgressBlockedError('credentials in url not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate()) {
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host)) {
      throw new EgressBlockedError(`host ${host} not allowed`);
    }
    if (net.isIP(host) && isPrivateAddress(host)) throw new EgressBlockedError(`address ${host} not allowed`);
  }
  return u;
}

/** DNS lookup that refuses private results (used at socket connect time). */
export function safeLookup(hostname, options, callback) {
  const opts = typeof options === 'function' ? {} : { ...(options || {}) };
  const cb = typeof options === 'function' ? options : callback;
  dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: opts.family || 4 }];
    if (!allowPrivate()) {
      const bad = list.find((a) => isPrivateAddress(a.address));
      if (bad || !list.length) return cb(new EgressBlockedError(`${hostname} resolves to a private address`));
    }
    if (opts.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  });
}

function requestOnce(u, { method, headers, body, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      { method, headers, lookup: safeLookup, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size <= maxBytes) chunks.push(c);
          else res.destroy();
        });
        res.on('end', () => resolve({ res, buf: Buffer.concat(chunks) }));
        res.on('close', () => resolve({ res, buf: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body != null) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    req.end();
  });
}

/**
 * fetch-like helper with egress policy. Returns { ok, status, url, headers:{get}, text(), json() }.
 * GET/HEAD follow up to maxRedirects, each hop re-validated; other methods never follow.
 */
export async function safeFetch(rawUrl, init = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  const timeoutMs = init.timeoutMs || 15000;
  const maxBytes = init.maxBytes || 2_000_000;
  const maxRedirects = init.maxRedirects ?? 5;
  const headers = { 'user-agent': 'SEOBoardAgent/1.0', ...(init.headers || {}) };
  let u = assertPublicUrl(rawUrl);
  for (let hop = 0; ; hop += 1) {
    const { res, buf } = await requestOnce(u, { method, headers, body: init.body, timeoutMs, maxBytes });
    const status = res.statusCode || 0;
    const loc = res.headers.location;
    if (status >= 300 && status < 400 && loc && (method === 'GET' || method === 'HEAD')) {
      if (hop >= maxRedirects) throw new EgressBlockedError('too many redirects');
      const next = assertPublicUrl(new URL(loc, u).href);
      // Never carry credentials to another origin.
      if (next.origin !== u.origin) {
        delete headers.authorization;
        delete headers.Authorization;
        delete headers.cookie;
      }
      u = next;
      continue;
    }
    const text = buf.toString('utf8');
    return {
      ok: status >= 200 && status < 300,
      status,
      url: u.href,
      redirected: hop > 0,
      headers: { get: (k) => res.headers[String(k).toLowerCase()] ?? null },
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  }
}

/**
 * Egress-checked fetch for status probes (verify / live probe). Same policy as safeFetch;
 * tests swap the implementation with __setProbeFetch instead of patching global fetch.
 */
let probeImpl = null;
export function probeFetch(url, init) {
  return (probeImpl || safeFetch)(url, init);
}
export function __setProbeFetch(fn) {
  probeImpl = fn || null;
}

/** Playwright route guard: abort any browser request (incl. subresources) to private hosts. */
export async function browserRouteGuard(route) {
  try {
    const u = assertPublicUrl(route.request().url());
    if (!allowPrivate() && !net.isIP(u.hostname)) {
      const addrs = await dns.promises.lookup(u.hostname, { all: true });
      if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return route.abort('blockedbyclient');
    }
    return route.continue();
  } catch {
    return route.abort('blockedbyclient');
  }
}
