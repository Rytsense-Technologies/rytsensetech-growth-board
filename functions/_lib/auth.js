/**
 * Shared fail-closed auth + narrowed CORS for the Growth Board write API (Pages Functions).
 * Ported from the ref/trust-and-foundations branch; the Cloudflare Access path there is
 * replaced here by the same team session the Express API issues at /api/auth/login.
 *
 * Every POST needs ONE of:
 *   1. `Authorization: Bearer gb.<…>` — a team session signed with SESSION_SECRET (same
 *      secret as the API host). Caller = the session's username.
 *   2. `X-Board-Token: <BOARD_PUBLISH_TOKEN>` — publisher CLI / scheduled jobs.
 *      Caller = "service:publisher".
 * If neither secret is set on this deployment, writes are refused (fail closed).
 * GET stays public, as before.
 */

const ALLOWED_ORIGINS = [
  'https://rytsensetech-growth-board.pages.dev',
  'http://localhost:8788',
  'http://127.0.0.1:8788',
];

/** Cloudflare gives every preview deploy <hash>.<project>.pages.dev — allow those too. */
const PREVIEW_SUFFIX = '.rytsensetech-growth-board.pages.dev';

const ALLOWED_HEADERS = 'Content-Type, Authorization, X-Board-Token';

export const AUTH_HEADER = 'X-Board-Token';
export const SECRET_NAME = 'BOARD_PUBLISH_TOKEN';
export const SERVICE_CALLER = 'service:publisher';

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && u.hostname.endsWith(PREVIEW_SUFFIX);
  } catch {
    return false;
  }
}

/** CORS headers. An origin not on the list gets no Access-Control-Allow-Origin at all. */
export function corsHeaders(request, methods) {
  const origin = request ? request.headers.get('Origin') : null;
  const headers = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    Vary: 'Origin',
  };
  if (isAllowedOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

/** Build this route's json() helper, keeping the existing `json(data, status)` call style. */
export function responder(request, methods) {
  return function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...corsHeaders(request, methods),
      },
    });
  };
}

/** Standard OPTIONS preflight for a route. */
export function preflight(request, methods) {
  return new Response(null, { status: 204, headers: corsHeaders(request, methods) });
}

/** Constant-time compare (hash first, so length differences leak nothing). */
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const xa = new Uint8Array(ha);
  const xb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < xa.length; i += 1) diff |= xa[i] ^ xb[i];
  return diff === 0;
}

function base64UrlToBytes(input) {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const bin = atob(input.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Verify a team session token minted by server/src/team-auth.js (gb.<body>.<hmac>).
 * Returns the payload or null. Never accepts a token it could not check.
 */
async function verifyTeamToken(token, env) {
  const secret = String(env.SESSION_SECRET || '');
  if (!secret || !token || !String(token).startsWith('gb.')) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(parts[1]));
    if (!(await safeEqual(parts[2], bytesToBase64Url(new Uint8Array(sig))))) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (!payload || payload.typ !== 'gb-team') return null;
    const now = Date.now();
    const maxAge = Math.max(1, Number(env.TEAM_SESSION_MINUTES || 30)) * 60 * 1000;
    if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') return null;
    if (now > payload.exp || now - payload.iat > maxAge || payload.exp - now > maxAge) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Identity of the authenticated caller, keyed by the Request object. */
const callers = new WeakMap();

/** Who authenticated this request, or `fallback` when nobody did. */
export function callerOf(request, fallback = 'dashboard') {
  return callers.get(request) || fallback;
}

/** Returns { ok: true, caller } or { ok: false, status, body }. Fails closed. */
export async function authenticate(request, env) {
  const header = request.headers.get('Authorization') || '';
  const bearer = /^bearer\s+/i.test(header) ? header.replace(/^bearer\s+/i, '').trim() : '';
  if (bearer) {
    const team = await verifyTeamToken(bearer, env);
    if (team) return { ok: true, caller: String(team.username || team.sub || 'team') };
  }

  const required = env[SECRET_NAME];
  const got = request.headers.get(AUTH_HEADER) || '';
  if (required && got && (await safeEqual(got, required))) {
    return { ok: true, caller: SERVICE_CALLER };
  }

  return {
    ok: false,
    status: 401,
    body: {
      error: 'unauthorized',
      message: 'Sign in to the board again, or send X-Board-Token. Writes are refused without a valid session or token.',
    },
  };
}

/**
 * Gate a mutating handler. Returns null when authorised, or a ready 401 Response.
 *   const denied = await requireAuth(request, env, json);
 *   if (denied) return denied;
 */
export async function requireAuth(request, env, json) {
  const result = await authenticate(request, env);
  if (result.ok) {
    callers.set(request, result.caller);
    return null;
  }
  return json(result.body, result.status);
}
