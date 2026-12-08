import test from 'node:test';
import assert from 'node:assert/strict';
import { autonomyAtLeast, AUTONOMY } from '../src/agents/settings.js';
import { policySummary, requiresApproval, ACTION } from '../src/agents/policy.js';
import { issueId } from '../src/agents/issues-write.js';

test('autonomy ladder', () => {
  assert.equal(autonomyAtLeast('suggest', 'suggest'), true);
  assert.equal(autonomyAtLeast('suggest', 'task'), false);
  assert.equal(autonomyAtLeast('pr', 'task'), true);
  assert.equal(autonomyAtLeast('ship', 'pr'), true);
  assert.ok(AUTONOMY.includes('task'));
});

test('risky actions always need approval', () => {
  assert.equal(requiresApproval(ACTION.OUTBOUND_MESSAGE), true);
  assert.equal(requiresApproval(ACTION.OPEN_PR), true);
  assert.equal(requiresApproval(ACTION.CMS_WRITE), true);
  assert.equal(requiresApproval(ACTION.CREATE_TASK), false);
});

test('policySummary exposes autonomy levels', () => {
  const s = policySummary();
  assert.ok(s.autonomyLevels.includes('ship'));
  assert.ok(s.alwaysApproval.includes(ACTION.OUTBOUND_MESSAGE));
});

test('issueId is stable and capped', () => {
  const a = issueId('site-1', 'crawler', 'status:404:https://example.com/x');
  const b = issueId('site-1', 'crawler', 'status:404:https://example.com/x');
  assert.equal(a, b);
  assert.ok(a.startsWith('ag-'));
  assert.ok(a.length <= 180);
});
