/**
 * Per-site Playwright computer (Phase 2).
 * Soft-fails if playwright is not installed — orchestrator continues without browser.
 */
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data', 'computers');

function profileDir(siteId) {
  const dir = join(ROOT, String(siteId || 'default'), 'chrome-profile');
  mkdirSync(dir, { recursive: true });
  return dir;
}

function shotPath(siteId) {
  const dir = join(ROOT, String(siteId || 'default'));
  mkdirSync(dir, { recursive: true });
  return join(dir, 'last-screenshot.png');
}

function metaPath(siteId) {
  return join(ROOT, String(siteId || 'default'), 'status.json');
}

function writeStatus(siteId, status) {
  try {
    writeFileSync(metaPath(siteId), JSON.stringify({ ...status, updatedAt: new Date().toISOString() }, null, 2));
  } catch {
    /* ignore */
  }
}

export function getComputerStatus(siteId) {
  const p = metaPath(siteId);
  if (!existsSync(p)) {
    return { siteId, ready: false, reason: 'no_session_yet', takeover: false };
  }
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return { siteId, ready: false, reason: 'corrupt_status' };
  }
}

export function getScreenshotBase64(siteId) {
  const p = shotPath(siteId);
  if (!existsSync(p)) return null;
  try {
    return readFileSync(p).toString('base64');
  } catch {
    return null;
  }
}

export async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    return null;
  }
}

/**
 * Navigate + screenshot a URL for audit evidence.
 * Sets takeover=true when a login wall is suspected.
 */
export async function browseUrl(siteId, url, { timeoutMs = 25000 } = {}) {
  const pw = await loadPlaywright();
  if (!pw) {
    const status = {
      siteId,
      ready: false,
      reason: 'playwright_not_installed',
      hint: 'npm i playwright && npx playwright install chromium',
      takeover: false,
    };
    writeStatus(siteId, status);
    return { ok: false, ...status };
  }

  const userDataDir = profileDir(siteId);
  let context;
  try {
    context = await pw.chromium.launchPersistentContext(userDataDir, {
      headless: true,
      viewport: { width: 1280, height: 720 },
    });
    // Restricted egress: abort the navigation and every subresource aimed at private hosts.
    const { assertPublicUrl, browserRouteGuard } = await import('../net.js');
    assertPublicUrl(url);
    await context.route('**/*', browserRouteGuard);
    const page = context.pages()[0] || (await context.newPage());
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const title = await page.title();
    const finalUrl = page.url();
    const statusCode = res ? res.status() : null;
    const bodyText = await page.locator('body').innerText().catch(() => '');
    const loginWall = /sign in|log in|login|password|linkedin\.com\/login|authwall/i.test(
      `${title}\n${finalUrl}\n${bodyText.slice(0, 2000)}`
    );
    const buf = await page.screenshot({ fullPage: false, type: 'png' });
    writeFileSync(shotPath(siteId), buf);
    const out = {
      ok: true,
      siteId,
      ready: true,
      url,
      finalUrl,
      title,
      statusCode,
      takeover: loginWall,
      reason: loginWall ? 'login_wall_detected' : 'ok',
      screenshot: true,
    };
    writeStatus(siteId, out);
    return out;
  } catch (err) {
    const out = {
      ok: false,
      siteId,
      ready: false,
      url,
      error: String(err.message || err).slice(0, 400),
      takeover: /login|auth|password/i.test(String(err.message || '')),
    };
    writeStatus(siteId, out);
    return out;
  } finally {
    try {
      if (context) await context.close();
    } catch {
      /* ignore */
    }
  }
}

export async function auditSiteHome(site) {
  const host = String(site.domain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!host) return { ok: false, reason: 'no_domain' };
  const url = host.includes('.') ? `https://${host}/` : null;
  if (!url) return { ok: false, reason: 'invalid_domain' };
  return browseUrl(site.id, url);
}
