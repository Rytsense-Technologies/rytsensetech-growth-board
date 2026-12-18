import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { RYTSENSE_ORG } from './scope.js';

// The shared team login is configured only through the environment. There are no
// built-in defaults: if TEAM_USERNAME, TEAM_PASSWORD or SESSION_SECRET is missing,
// team login is refused (fail closed) and no team session token verifies.

export function teamUsername() {
  return String(process.env.TEAM_USERNAME || '').trim();
}

export function teamPassword() {
  return String(process.env.TEAM_PASSWORD || '');
}

export function teamUserId() {
  return 'team-' + teamUsername();
}

export function teamSessionMs() {
  const minutes = Number(process.env.TEAM_SESSION_MINUTES || 30);
  return Math.max(1, minutes) * 60 * 1000;
}

/** Secret used to sign team sessions and OAuth state. Its own variable; never CRON_SECRET. */
export function sessionSecret() {
  const secret = String(process.env.SESSION_SECRET || '');
  return secret || null;
}

/** True only when every piece the team login needs is set in the environment. */
export function teamLoginConfigured() {
  return Boolean(teamUsername() && teamPassword() && sessionSecret());
}

/** Constant-time compare. Hashing first means a length mismatch leaks nothing through timing. */
export function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

export function checkTeamLogin(username, password) {
  if (!teamLoginConfigured()) return false;
  const userOk = safeEqual(String(username || '').trim().toLowerCase(), teamUsername().toLowerCase());
  const passOk = safeEqual(String(password || ''), teamPassword());
  return userOk && passOk;
}

function hmac(body) {
  const secret = sessionSecret();
  if (!secret) return null;
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function signTeamToken(extra = {}) {
  if (!sessionSecret()) throw new Error('SESSION_SECRET is not set');
  const now = Date.now();
  const payload = {
    typ: 'gb-team',
    sub: teamUserId(),
    username: teamUsername(),
    iat: now,
    exp: now + teamSessionMs(),
    ...extra,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return 'gb.' + body + '.' + hmac(body);
}

export function verifyTeamToken(token) {
  if (!token || !String(token).startsWith('gb.')) return null;
  if (!teamLoginConfigured()) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const expected = hmac(parts[1]);
  if (!expected || !safeEqual(parts[2], expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (payload.typ !== 'gb-team') return null;
    const now = Date.now();
    const maxAge = teamSessionMs();
    // Every session must carry a numeric issue time and expiry, within the session length.
    if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') return null;
    if (now > payload.exp) return null;
    if (now - payload.iat > maxAge) return null;
    if (payload.exp - now > maxAge) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

/**
 * Sign a short-lived value (e.g. OAuth state) with the session secret.
 * Returns null when no secret is configured, so callers can refuse.
 */
export function signState(data, ttlMs = 10 * 60 * 1000) {
  if (!sessionSecret()) return null;
  const body = Buffer.from(JSON.stringify({ ...data, typ: 'gb-state', exp: Date.now() + ttlMs })).toString('base64url');
  return body + '.' + hmac('state.' + body);
}

/** Verify a value from signState. Returns its data, or null (bad signature, expired, no secret). */
export function verifyState(value) {
  const parts = String(value || '').split('.');
  if (parts.length !== 2 || !sessionSecret()) return null;
  const expected = hmac('state.' + parts[0]);
  if (!expected || !safeEqual(parts[1], expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (payload.typ !== 'gb-state' || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

export function teamActor(req, payload) {
  // The shared team password is not a verified platform-admin identity, so it is
  // always scoped to the Rytsense org; the x-support-org header is not honoured here.
  return {
    userId: (payload && payload.sub) || teamUserId(),
    email: teamUsername() + '@rytsensetech.com',
    isPlatformAdmin: true,
    supportOrgId: RYTSENSE_ORG,
    memberships: [{
      organization_id: RYTSENSE_ORG,
      role: 'admin',
      organizations: { status: 'active' },
    }],
  };
}
