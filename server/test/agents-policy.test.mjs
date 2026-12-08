import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTION, requiresApproval, policySummary } from '../src/agents/policy.js';

test('create_task and run_wave auto-allow', () => {
  assert.equal(requiresApproval(ACTION.CREATE_TASK), false);
  assert.equal(requiresApproval(ACTION.RUN_WAVE), false);
});

test('outbound and browser login require approval', () => {
  assert.equal(requiresApproval(ACTION.OUTBOUND_MESSAGE), true);
  assert.equal(requiresApproval(ACTION.BROWSER_LOGIN), true);
  assert.equal(requiresApproval(ACTION.DESTRUCTIVE), true);
});

test('policySummary lists gates', () => {
  const s = policySummary();
  assert.ok(s.autoAllow.includes(ACTION.CREATE_TASK));
  assert.ok(s.alwaysApproval.includes(ACTION.OUTBOUND_MESSAGE));
});
