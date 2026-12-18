import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkTeamLogin,
  signTeamToken,
  verifyTeamToken,
  teamActor,
  teamUsername,
  signState,
  verifyState,
} from '../src/team-auth.js';
import { RYTSENSE_ORG } from '../src/scope.js';

// Tests set their own credentials; nothing is built in.
const TEST_USER = 'team-test-user';
const TEST_PASS = 'test-only-password';

function setEnv() {
  process.env.TEAM_USERNAME = TEST_USER;
  process.env.TEAM_PASSWORD = TEST_PASS;
  process.env.SESSION_SECRET = 'test-only-session-secret';
  delete process.env.TEAM_SESSION_MINUTES;
}

test('shared team login accepts the configured username and password', () => {
  setEnv();
  assert.equal(checkTeamLogin(TEST_USER, TEST_PASS), true);
  assert.equal(checkTeamLogin(TEST_USER.toUpperCase(), TEST_PASS), true);
  assert.equal(checkTeamLogin(TEST_USER, 'wrong'), false);
  assert.equal(checkTeamLogin('other', TEST_PASS), false);
});

test('team login is refused when credentials or session secret are not set', () => {
  setEnv();
  delete process.env.TEAM_PASSWORD;
  assert.equal(checkTeamLogin(TEST_USER, ''), false);
  setEnv();
  delete process.env.TEAM_USERNAME;
  assert.equal(checkTeamLogin('', TEST_PASS), false);
  setEnv();
  const token = signTeamToken();
  delete process.env.SESSION_SECRET;
  assert.equal(checkTeamLogin(TEST_USER, TEST_PASS), false);
  assert.equal(verifyTeamToken(token), null);
  assert.throws(() => signTeamToken());
  setEnv();
});

test('team token round-trips and becomes a Rytsense admin actor', () => {
  setEnv();
  const token = signTeamToken();
  const payload = verifyTeamToken(token);
  assert.ok(payload);
  assert.equal(payload.username, teamUsername());
  const actor = teamActor({ get: () => null }, payload);
  assert.equal(actor.isPlatformAdmin, true);
  assert.equal(actor.memberships[0].role, 'admin');
});

test('team actor ignores the x-support-org header', () => {
  setEnv();
  const actor = teamActor({ get: () => 'another-org-id' }, verifyTeamToken(signTeamToken()));
  assert.equal(actor.supportOrgId, RYTSENSE_ORG);
});

test('tampered team token is rejected', () => {
  setEnv();
  const token = signTeamToken();
  assert.equal(verifyTeamToken(token.slice(0, -2) + 'xx'), null);
  assert.equal(verifyTeamToken('not-a-token'), null);
});

test('team session expires after 30 minutes and must carry an expiry', () => {
  setEnv();
  const fresh = verifyTeamToken(signTeamToken());
  assert.ok(fresh);
  assert.ok(fresh.exp - Date.now() <= 30 * 60 * 1000 + 1000);
  assert.equal(verifyTeamToken(signTeamToken({ exp: Date.now() - 1000, iat: Date.now() - 31 * 60 * 1000 })), null);
  assert.equal(verifyTeamToken(signTeamToken({ exp: undefined })), null);
});

test('signed state round-trips and rejects tampering and expiry', () => {
  setEnv();
  const state = signState({ siteId: 's1', userId: 'u1' });
  assert.equal(verifyState(state).siteId, 's1');
  assert.equal(verifyState(state.slice(0, -2) + 'xx'), null);
  assert.equal(verifyState(JSON.stringify({ siteId: 's1' })), null);
  assert.equal(verifyState(signState({ siteId: 's1' }, -1000)), null);
});
