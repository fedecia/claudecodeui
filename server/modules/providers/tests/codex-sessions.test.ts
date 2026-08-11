import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { CodexSessionSynchronizer } from '@/modules/providers/list/codex/codex-session-synchronizer.provider.js';
import { CodexSessionsProvider } from '@/modules/providers/list/codex/codex-sessions.provider.js';
import { findFilesRecursivelyCreatedAfter } from '@/shared/utils.js';

const patchHomeDir = (nextHomeDir: string) => {
  const original = os.homedir;
  (os as any).homedir = () => nextHomeDir;
  return () => {
    (os as any).homedir = original;
  };
};

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'codex-provider-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/**
 * Writes one Codex rollout transcript. `firstUserMessage` mirrors the
 * `event_msg`/`user_message` payload the runtime records for the prompt the
 * user typed; omitting it produces a transcript with no user turn.
 */
const writeCodexTranscript = async (
  homeDir: string,
  codexSessionId: string,
  workspacePath: string,
  firstUserMessage?: string,
): Promise<string> => {
  const sessionsDir = path.join(homeDir, '.codex', 'sessions', '2026', '07', '07');
  await mkdir(sessionsDir, { recursive: true });

  const lines: string[] = [
    JSON.stringify({ type: 'session_meta', payload: { id: codexSessionId, cwd: workspacePath } }),
  ];
  if (firstUserMessage !== undefined) {
    lines.push(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: firstUserMessage } }));
  }

  const filePath = path.join(sessionsDir, `rollout-${codexSessionId}.jsonl`);
  await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8');
  return filePath;
};

test('Codex synchronizer preserves the title assigned when CloudCLI creates a session', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-app-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    await writeCodexTranscript(tempRoot, 'codex-app-1', workspacePath, 'Provider transcript title must not win');
    await withIsolatedDatabase(async () => {
      // The app allocates its own id and later maps the provider id onto it,
      // exactly as a message sent from cloudcli does.
      sessionsDb.createAppSession('app-1', 'codex', workspacePath, 'Fix the login redirect');
      sessionsDb.assignProviderSessionId('app-1', 'codex-app-1');

      const synchronizer = new CodexSessionSynchronizer();
      await synchronizer.synchronize();

      assert.equal(sessionsDb.getSessionById('app-1')?.custom_name, 'Fix the login redirect');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex synchronizer skips sub-agent rollout files', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-subagent-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    // Codex >=0.144 spawn_agent threads write their own rollout files into the
    // same sessions tree, marked via thread_source/source in session_meta.
    const sessionsDir = path.join(tempRoot, '.codex', 'sessions', '2026', '07', '07');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(
      path.join(sessionsDir, 'rollout-codex-subagent-1.jsonl'),
      `${JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'codex-subagent-1',
          cwd: workspacePath,
          thread_source: 'subagent',
          parent_thread_id: 'codex-parent-1',
          source: { subagent: { thread_spawn: { parent_thread_id: 'codex-parent-1', depth: 1 } } },
        },
      })}\n`,
      'utf8'
    );
    await writeCodexTranscript(tempRoot, 'codex-parent-1', workspacePath);

    await withIsolatedDatabase(async () => {
      const synchronizer = new CodexSessionSynchronizer();
      const processed = await synchronizer.synchronize();

      assert.equal(processed, 1);
      assert.ok(sessionsDb.getSessionById('codex-parent-1'));
      assert.equal(sessionsDb.getSessionById('codex-subagent-1'), null);
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history attaches hidden child rollout tools to the parent Task', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-subagent-tools-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const parentId = 'codex-parent-tools-1';
    const childId = 'codex-child-tools-1';
    const taskCallId = 'spawn-call-1';
    const parentPath = await writeCodexTranscript(tempRoot, parentId, workspacePath);
    const sessionsDir = path.dirname(parentPath);
    await writeFile(parentPath, [
      JSON.stringify({ type: 'session_meta', payload: { id: parentId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:00.000Z',
        payload: {
          type: 'function_call',
          name: 'spawn_agent',
          call_id: taskCallId,
          arguments: JSON.stringify({ task_name: 'research', message: 'Inspect the parser' }),
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-08-10T18:00:00.500Z',
        payload: {
          type: 'sub_agent_activity',
          event_id: taskCallId,
          agent_thread_id: childId,
          agent_path: '/root/research',
          kind: 'started',
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:02.000Z',
        payload: {
          type: 'agent_message',
          author: '/root/research',
          content: [{
            type: 'output_text',
            text: 'Message Type: FINAL_ANSWER\nSender: /root/research\nPayload:\nParser inspected',
          }],
        },
      }),
    ].join('\n') + '\n');
    await writeFile(path.join(sessionsDir, `rollout-${childId}.jsonl`), [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: childId,
          cwd: workspacePath,
          parent_thread_id: parentId,
          thread_source: 'subagent',
          source: { subagent: { thread_spawn: { parent_thread_id: parentId, depth: 1, agent_path: '/root/research' } } },
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:01.000Z',
        payload: {
          type: 'custom_tool_call',
          name: 'exec',
          call_id: 'child-exec-1',
          input: 'await tools.exec_command({"cmd":"rg parser src"});',
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:01.500Z',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'child-exec-1',
          output: 'src/parser.ts:1',
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:01.600Z',
        payload: {
          type: 'custom_tool_call',
          name: 'apply_patch',
          call_id: 'child-patch-1',
          input: '*** Begin Patch\n*** Update File: src/parser.ts\n-old\n+new\n*** End Patch',
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-10T18:00:01.700Z',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'child-patch-1',
          output: 'Done!',
        },
      }),
    ].join('\n') + '\n');

    await withIsolatedDatabase(async () => {
      await new CodexSessionSynchronizer().synchronize();

      let sessionTreeScans = 0;
      let now = 0;
      const provider = new CodexSessionsProvider({
        findSessionFiles: async (...args) => {
          sessionTreeScans += 1;
          return findFilesRecursivelyCreatedAfter(...args);
        },
        now: () => now,
      });
      const history = await provider.fetchHistory(parentId);
      await provider.fetchHistory(parentId);
      assert.equal(sessionTreeScans, 1, 'repeated history reads must reuse the child rollout index');
      now = 30_001;
      await provider.fetchHistory(parentId);
      assert.equal(sessionTreeScans, 2, 'an expired child rollout index must be refreshed');
      const task = history.messages.find(
        (message) => message.kind === 'tool_use' && message.toolName === 'Task',
      );
      const taskResult = history.messages.find(
        (message) => message.kind === 'tool_result' && message.toolId === taskCallId,
      );

      assert.ok(task);
      assert.ok(taskResult);
      assert.deepEqual(task.toolUseResult, {
        agentId: childId,
        agentPath: '/root/research',
        isAsync: true,
        status: 'completed',
      });
      assert.deepEqual(task.subagentTools, [
        {
          toolId: 'child-exec-1',
          toolName: 'Bash',
          toolInput: JSON.stringify({ command: 'rg parser src' }),
          timestamp: '2026-08-10T18:00:01.000Z',
          toolResult: { content: 'src/parser.ts:1', isError: false },
        },
        {
          toolId: 'child-patch-1',
          toolName: 'FileChanges',
          toolInput: '*** Begin Patch\n*** Update File: src/parser.ts\n-old\n+new\n*** End Patch',
          timestamp: '2026-08-10T18:00:01.600Z',
          toolResult: { content: 'Done!', isError: false },
        },
      ]);
      assert.deepEqual(taskResult.toolUseResult, task.toolUseResult);
      assert.deepEqual(taskResult.subagentTools, task.subagentTools);
      assert.equal(sessionsDb.getSessionById(childId), null);
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex synchronizer leaves indexed sessions untitled when no name is available', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-indexed-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    // A CLI-created session has no app row; its first user message must NOT be
    // used as the title, preserving the existing indexing behavior.
    await writeCodexTranscript(tempRoot, 'codex-indexed-1', workspacePath, 'This prompt should be ignored');
    await withIsolatedDatabase(async () => {
      const synchronizer = new CodexSessionSynchronizer();
      await synchronizer.synchronize();

      assert.equal(sessionsDb.getSessionById('codex-indexed-1')?.custom_name, 'Untitled Codex Session');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex live turn completion is emitted only by the runtime terminal message', () => {
  const provider = new CodexSessionsProvider();

  const normalized = provider.normalizeMessage(
    { type: 'turn_complete', timestamp: '2026-08-11T02:50:33.960Z' },
    'codex-session-1',
  );

  assert.deepEqual(normalized, []);
});

test('Codex history preserves commentary as thinking and final messages as text', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-message-phase-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-phases-1';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);
    await writeFile(transcriptPath, [
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-11T12:20:49.357Z',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'commentary',
          content: [{ type: 'output_text', text: 'Checking the parser now.' }],
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-08-11T12:21:49.357Z',
        payload: {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          content: [{ type: 'output_text', text: 'Parser fixed.' }],
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-08-11T12:21:49.400Z',
        payload: {
          type: 'task_complete',
          turn_id: 'turn-1',
          last_agent_message: 'Parser fixed.',
        },
      }),
    ].join('\n') + '\n', 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-phases-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-phases-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-phases-1');
      const messages = history.messages.filter(
        (message) => message.kind === 'thinking' || message.kind === 'text',
      );

      assert.deepEqual(messages.map(({ kind, content }) => ({ kind, content })), [
        { kind: 'thinking', content: 'Checking the parser now.' },
        { kind: 'text', content: 'Parser fixed.' },
      ]);
      assert.equal(history.messages.filter((message) => message.kind === 'complete').length, 1);
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history preserves wrapped exec tool calls and results', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-exec-history-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-exec-1';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);
    const wrappedCalls = [
      {
        callId: 'shell-command-1',
        input: 'const cmds = ["echo one", "echo two"]; await Promise.all(cmds.map(command => tools.shell_command({ command })));',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'echo one\necho two' }),
      },
      {
        callId: 'json-shell-command-1',
        input: 'const r = await tools.shell_command({"command":"Get-Content -Raw README.md","workdir":"C:\\\\workspace","timeout_ms":10000}); text(r)',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'Get-Content -Raw README.md' }),
      },
      {
        callId: 'exec-command-1',
        input: 'await tools.exec_command({"command":"echo current"});',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'echo current' }),
      },
      {
        callId: 'exec-command-cmd-1',
        input: 'await tools.exec_command({"cmd":"git diff --check","workdir":"/workspace"});',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'git diff --check' }),
      },
      { callId: 'apply-patch-1', input: 'await tools.apply_patch("*** Begin Patch\\n*** End Patch");' },
      { callId: 'web-run-1', input: 'await tools.web__run({ search_query: [{ q: "Codex" }] });' },
      { callId: 'update-plan-1', input: 'await tools.update_plan({ plan: [] });' },
      { callId: 'unknown-1', input: 'await tools.unknown_wrapper({ value: true });' },
    ];
    const transcriptLines = [
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
    ];
    for (const call of wrappedCalls) {
      transcriptLines.push(
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call', name: 'exec', call_id: call.callId, input: call.input },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: call.callId, output: `result:${call.callId}` },
        }),
      );
    }
    await writeFile(transcriptPath, `${transcriptLines.join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-exec-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-exec-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-exec-1');
      const toolUses = history.messages.filter((message) => message.kind === 'tool_use');
      const toolResults = history.messages.filter((message) => message.kind === 'tool_result');
      const toolUsesById = new Map(toolUses.map((message) => [message.toolId, message]));
      const toolResultsById = new Map(toolResults.map((message) => [message.toolId, message]));

      assert.equal(toolUses.length, wrappedCalls.length);
      assert.equal(toolResults.length, wrappedCalls.length);
      for (const call of wrappedCalls) {
        const toolUse = toolUsesById.get(call.callId);
        assert.ok(toolUse);
        assert.equal(toolUse.toolName, call.expectedToolName || 'exec');
        assert.equal(toolUse.toolInput, call.expectedToolInput || call.input);
        assert.equal(toolUse.toolResult?.content, `result:${call.callId}`);
        assert.equal(toolResultsById.get(call.callId)?.content, `result:${call.callId}`);
      }
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
