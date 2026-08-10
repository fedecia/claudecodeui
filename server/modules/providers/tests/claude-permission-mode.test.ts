import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveClaudePermissionMode } from '../list/claude/claude-permission-mode.js';


test('explicit managed default overrides globally skipped permissions', () => {
  assert.equal(resolveClaudePermissionMode('default', true), undefined);
});


test('web sessions without an explicit mode preserve globally skipped permissions', () => {
  assert.equal(resolveClaudePermissionMode(undefined, true), 'bypassPermissions');
});


test('explicit non-default permission modes remain authoritative', () => {
  assert.equal(resolveClaudePermissionMode('plan', true), 'plan');
  assert.equal(resolveClaudePermissionMode('acceptEdits', true), 'acceptEdits');
});
