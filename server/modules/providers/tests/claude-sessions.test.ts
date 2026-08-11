import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

const SESSION_ID = 'session-1';

const SKILL_BODY = [
  'Base directory for this skill: /tmp/claude/bundled-skills/2.1.220/abc123/claude-api',
  '',
  '# Building LLM-Powered Applications with Claude',
  '',
  'This skill helps you build LLM-powered applications with Claude.',
].join('\n');

test('claude: injected skill bodies are hidden even without the isMeta flag', () => {
  const provider = new ClaudeSessionsProvider();

  // The live SDK stream omits `isMeta`, so the payload has to be recognised by
  // its content or it renders as a giant user bubble mid-run.
  const live = provider.normalizeMessage(
    {
      uuid: 'u1',
      timestamp: '2026-07-28T10:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: SKILL_BODY }] },
    },
    SESSION_ID,
  );
  assert.deepEqual(live, []);

  const persisted = provider.normalizeMessage(
    {
      uuid: 'u2',
      timestamp: '2026-07-28T10:00:00.000Z',
      isMeta: true,
      message: { role: 'user', content: [{ type: 'text', text: SKILL_BODY }] },
    },
    SESSION_ID,
  );
  assert.deepEqual(persisted, []);
});

test('claude: the Skill tool result itself still reaches the UI', () => {
  const provider = new ClaudeSessionsProvider();

  const messages = provider.normalizeMessage(
    {
      uuid: 'u3',
      timestamp: '2026-07-28T10:00:00.000Z',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Launching skill: claude-api' }],
      },
    },
    SESSION_ID,
  );

  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, 'tool_result');
  assert.equal(messages[0].toolId, 'toolu_1');
});

test('claude: assistant narration before a tool is thinking, while the terminal response is text', () => {
  const provider = new ClaudeSessionsProvider();

  const narration = provider.normalizeMessage(
    {
      uuid: 'assistant-tool-narration',
      timestamp: '2026-08-11T14:01:25.558Z',
      message: {
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [{ type: 'text', text: 'Let me inspect the deployment.' }],
      },
    },
    SESSION_ID,
  );
  const terminal = provider.normalizeMessage(
    {
      uuid: 'assistant-terminal',
      timestamp: '2026-08-11T14:01:30.415Z',
      message: {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'The deployment is healthy.' }],
      },
    },
    SESSION_ID,
  );

  assert.deepEqual(
    narration.map(({ kind, content }) => ({ kind, content })),
    [{ kind: 'thinking', content: 'Let me inspect the deployment.' }],
  );
  assert.deepEqual(
    terminal.map(({ kind, content }) => ({ kind, content })),
    [{ kind: 'text', content: 'The deployment is healthy.' }],
  );
});

test('claude: live SDK narration is held until the following tool identifies it as thinking', () => {
  const provider = new ClaudeSessionsProvider();

  const narration = provider.normalizeMessage(
    {
      uuid: 'live-assistant-narration',
      timestamp: '2026-08-11T14:23:33.269Z',
      type: 'assistant',
      message: {
        role: 'assistant',
        stop_reason: null,
        content: [{ type: 'text', text: 'I will inspect AGENTS.md.' }],
      },
    },
    SESSION_ID,
  );
  const tool = provider.normalizeMessage(
    {
      uuid: 'live-assistant-tool',
      timestamp: '2026-08-11T14:23:33.305Z',
      type: 'assistant',
      message: {
        role: 'assistant',
        stop_reason: null,
        content: [{ type: 'tool_use', id: 'toolu-live-1', name: 'Read', input: { file_path: 'AGENTS.md' } }],
      },
    },
    SESSION_ID,
  );

  assert.deepEqual(narration, []);
  assert.deepEqual(
    tool.map(({ kind, content, toolName }) => ({ kind, content, toolName })),
    [
      { kind: 'thinking', content: 'I will inspect AGENTS.md.', toolName: undefined },
      { kind: 'tool_use', content: undefined, toolName: 'Read' },
    ],
  );
});

test('claude: live SDK terminal text flushes as text when the result event arrives', () => {
  const provider = new ClaudeSessionsProvider();

  const terminal = provider.normalizeMessage(
    {
      uuid: 'live-assistant-terminal',
      timestamp: '2026-08-11T14:23:39.039Z',
      type: 'assistant',
      message: {
        role: 'assistant',
        stop_reason: null,
        content: [{ type: 'text', text: 'The first line is # Nacho.' }],
      },
    },
    SESSION_ID,
  );
  const result = provider.normalizeMessage(
    {
      type: 'result',
      subtype: 'success',
      timestamp: '2026-08-11T14:23:39.100Z',
    },
    SESSION_ID,
  );

  assert.deepEqual(terminal, []);
  assert.deepEqual(
    result.map(({ kind, content, role }) => ({ kind, content, role })),
    [{ kind: 'text', content: 'The first line is # Nacho.', role: 'assistant' }],
  );
});

test('claude: current subagent directory tools are attached to the parent Agent call', { concurrency: false }, async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-subagent-history-'));
  const databasePath = path.join(tempDirectory, 'auth.db');
  const sessionId = 'claude-parent-1';
  const agentId = 'child-1';
  const transcriptPath = path.join(tempDirectory, `${sessionId}.jsonl`);
  const childDirectory = path.join(tempDirectory, sessionId, 'subagents');

  await mkdir(childDirectory, { recursive: true });
  await writeFile(transcriptPath, [
    JSON.stringify({
      uuid: 'assistant-1',
      sessionId,
      timestamp: '2026-08-10T18:00:00.000Z',
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'toolu-agent-1',
          name: 'Agent',
          input: { description: 'Inspect sync', subagent_type: 'Explore' },
        }],
      },
    }),
    JSON.stringify({
      uuid: 'result-1',
      sessionId,
      timestamp: '2026-08-10T18:00:02.000Z',
      toolUseResult: { agentId, status: 'completed', totalToolUseCount: 1 },
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'toolu-agent-1',
          content: 'Inspection complete',
        }],
      },
    }),
  ].join('\n') + '\n');
  await writeFile(path.join(childDirectory, `agent-${agentId}.jsonl`), [
    JSON.stringify({
      timestamp: '2026-08-10T18:00:01.000Z',
      message: {
        role: 'assistant',
        content: [{
          type: 'tool_use',
          id: 'child-read-1',
          name: 'Read',
          input: { file_path: 'src/daemon.js' },
        }],
      },
    }),
    JSON.stringify({
      timestamp: '2026-08-10T18:00:01.500Z',
      message: {
        role: 'user',
        content: [{
          type: 'tool_result',
          tool_use_id: 'child-read-1',
          content: 'file contents',
        }],
      },
    }),
  ].join('\n') + '\n');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();
  try {
    sessionsDb.createSession(sessionId, 'claude', tempDirectory, undefined, undefined, undefined, transcriptPath);

    const history = await new ClaudeSessionsProvider().fetchHistory(sessionId);
    const agentCall = history.messages.find(
      (message) => message.kind === 'tool_use' && message.toolName === 'Agent',
    );

    assert.ok(agentCall);
    assert.deepEqual(agentCall.toolResult?.toolUseResult, {
      agentId,
      status: 'completed',
      totalToolUseCount: 1,
    });
    assert.deepEqual(agentCall.subagentTools, [{
      toolId: 'child-read-1',
      toolName: 'Read',
      toolInput: { file_path: 'src/daemon.js' },
      timestamp: '2026-08-10T18:00:01.000Z',
      toolResult: { content: 'file contents', isError: false },
    }]);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
