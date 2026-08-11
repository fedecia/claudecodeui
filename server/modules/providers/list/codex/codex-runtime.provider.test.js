import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getCodexClientOptions,
  mapPermissionModeToCodexOptions,
} from './codex-runtime.provider.js';


test('Codex exec requests reasoning summaries for streamed chat turns', () => {
  assert.deepEqual(getCodexClientOptions(), {
    config: {
      model_reasoning_summary: 'detailed',
    },
  });
});


test('Codex permission modes select sandbox and approval policy independently per turn', () => {
  assert.deepEqual(mapPermissionModeToCodexOptions('default'), {
    sandboxMode: 'workspace-write',
    approvalPolicy: 'untrusted',
  });
  assert.deepEqual(mapPermissionModeToCodexOptions('acceptEdits'), {
    sandboxMode: 'workspace-write',
    approvalPolicy: 'never',
  });
  assert.deepEqual(mapPermissionModeToCodexOptions('bypassPermissions'), {
    sandboxMode: 'danger-full-access',
    approvalPolicy: 'never',
  });
});
