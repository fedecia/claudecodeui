import assert from 'node:assert/strict';
import test from 'node:test';

import {
  restorePermissionModeBeforePlanApproval,
  resolveClaudePermissionMode,
} from '../list/claude/claude-permission-mode.js';


test('explicit managed default overrides globally skipped permissions', () => {
  assert.equal(resolveClaudePermissionMode('default', true), 'default');
});


test('web sessions without an explicit mode preserve globally skipped permissions', () => {
  assert.equal(resolveClaudePermissionMode(undefined, true), 'bypassPermissions');
});


test('explicit non-default permission modes remain authoritative', () => {
  assert.equal(resolveClaudePermissionMode('plan', true), 'plan');
  assert.equal(resolveClaudePermissionMode('acceptEdits', true), 'acceptEdits');
});


test('UAT f70b63f1 restores the active query mode before approving ExitPlanMode', async () => {
  const calls: string[] = [];

  await restorePermissionModeBeforePlanApproval({
    toolName: 'ExitPlanMode',
    decision: { allow: true, permissionMode: 'acceptEdits' },
    query: {
      async setPermissionMode(mode) {
        calls.push(mode);
      },
    },
  });

  assert.deepEqual(calls, ['acceptEdits']);
});


test('plan exit restoration rejects plan as a target mode', async () => {
  await assert.rejects(
    restorePermissionModeBeforePlanApproval({
      toolName: 'ExitPlanMode',
      decision: { allow: true, permissionMode: 'plan' },
      query: { async setPermissionMode() {} },
    }),
    /invalid plan-exit permission mode/,
  );
});


test('ordinary approvals cannot change the active query mode', async () => {
  const calls: string[] = [];

  await restorePermissionModeBeforePlanApproval({
    toolName: 'Edit',
    decision: { allow: true, permissionMode: 'bypassPermissions' },
    query: {
      async setPermissionMode(mode) {
        calls.push(mode);
      },
    },
  });

  assert.deepEqual(calls, []);
});
