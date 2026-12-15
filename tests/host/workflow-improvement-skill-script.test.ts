import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const script = path.join(root, 'presets/skills/kanban-workflow-improvement/scripts/session-digest.py');
const python = 'python3';
const base = 1_700_000_000_000;
const iso = (offset: number) => new Date(base + offset).toISOString();

const temporaryRoots: string[] = [];
afterEach(async () => {
  for (const directory of temporaryRoots.splice(0)) {
    expect(path.basename(directory)).toMatch(/^dsh-kanban-digest-/);
    await rm(directory, { recursive: true, force: true });
  }
});

async function tempRoot(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-kanban-digest-'));
  temporaryRoots.push(directory);
  return directory;
}

interface Run { code: number | null; stdout: string; stderr: string }

function runDigest(args: string[], cwd?: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [script, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function header(id: string, options: { origin?: string; parentSession?: string; createdAt?: number } = {}) {
  return {
    type: 'session',
    version: 4,
    id,
    createdAt: options.createdAt ?? base,
    cwd: '/workspace/demo',
    isSeeded: false,
    delegationDepth: options.origin === 'subagent' ? 1 : 0,
    agentPreset: 'kanban-workflow-architect',
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
  };
}

function parentEvents() {
  const at = (offset: number) => base + offset;
  return [
    { type: 'request/context', seq: 1, time: at(1000), data: { provider: 'provider-one', model: 'model-one', contextWindow: 1000000 } },
    { type: 'agent/inbox/spliced', seq: 2, time: at(1100), data: { target: 'next-turn', inserted: [{ id: 'user-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'SECRET HUMAN ONE' }] }] } },
    { type: 'turn/start', seq: 3, time: at(1200), data: { turn: 1 } },
    { type: 'agent/inbox/spliced', seq: 4, time: at(1300), data: { target: 'next-turn', inserted: [{ id: 'user-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'SECRET HUMAN TWO' }] }] } },
    { type: 'agent/inbox/spliced', seq: 5, time: at(1350), data: { target: 'next-turn', inserted: [{ id: 'user-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'SECRET HUMAN TWO' }] }] } },
    { type: 'request/context', seq: 6, time: at(1400), data: { provider: 'provider-two', model: 'model-two', contextWindow: 1000000 } },
    { type: 'assistant/message', seq: 7, time: at(1500), data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET ASSISTANT TEXT' }] } } },
    { type: 'tool/call', seq: 8, time: at(1600), data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'runner full' }) } },
    { type: 'tool/call', seq: 9, time: at(1650), data: { turn: 1, step: 1, callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'runner other' }) } },
    { type: 'tool/ptc-dispatch-start', seq: 10, time: at(1700), data: { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:1', name: 'bash', arguments: { command: 'runner full' } } },
    { type: 'tool/ptc-dispatch', seq: 11, time: at(1710), data: { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:1', name: 'bash', arguments: { command: 'runner filtered' }, isError: false } },
    { type: 'tool/call', seq: 12, time: at(1800), data: { turn: 1, step: 1, callId: 'c3', name: 'send_task_message', arguments: JSON.stringify({ task_id: 'other', message: 'SECRET TASK MESSAGE' }) } },
    { type: 'tool/ptc-dispatch', seq: 13, time: at(1850), data: { rootCallId: 'r2', parentCallId: 'r2', subCallId: 'r2:1', name: 'send_task_message', arguments: { agent: 'other', message: 'SECRET TASK MESSAGE' }, isError: false } },
    { type: 'tool/call', seq: 14, time: at(1900), data: { turn: 1, step: 1, callId: 'c4', name: 'set_next_transition', arguments: JSON.stringify({ column_id: 'review', reason: 'SECRET ROUTE REASON review' }) } },
    { type: 'tool/ptc-dispatch', seq: 15, time: at(1950), data: { rootCallId: 'r3', parentCallId: 'r3', subCallId: 'r3:1', name: 'set_next_transition', arguments: { column_id: 'done', reason: 'finished' }, isError: false } },
    { type: 'tool/ptc-dispatch', seq: 16, time: at(1970), data: { rootCallId: 'r4', parentCallId: 'r4', subCallId: 'r4:1', name: 'set_next_transition', arguments: {}, isError: false } },
    { type: 'compaction/start', seq: 17, time: at(2000), data: { compactionId: 'comp-1', turn: 1 } },
    { type: 'compaction/end', seq: 18, time: at(2100), data: { compactionId: 'comp-1', turn: 1 } },
    { type: 'turn/end', seq: 19, time: at(2300), data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 20, time: at(2400), data: { turn: 2 } },
    { type: 'tool/call', seq: 21, time: at(2500), data: { turn: 2, step: 1, callId: 'c5', name: 'bash', arguments: JSON.stringify({ command: 'runner quality' }) } },
    { type: 'turn/end', seq: 22, time: at(2600), data: { turn: 2, reason: { kind: 'error', error: { message: 'SECRET ERROR DETAIL' } } } },
    { type: 'turn/start', seq: 23, time: at(2700), data: { turn: 3 } },
    { type: 'turn/end', seq: 24, time: at(2800), data: { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
    { type: 'turn/start', seq: 25, time: at(2900), data: { turn: 4 } },
    { type: 'turn/end', seq: 26, time: at(3000), data: { turn: 4, reason: { kind: 'interrupted' } } },
    { type: 'turn/start', seq: 27, time: at(5000), data: { turn: 5 } },
    { type: 'tool/call', seq: 28, time: at(5100), data: { turn: 5, step: 1, callId: 'c6', name: 'bash', arguments: JSON.stringify({ command: 'runner after' }) } },
    { type: 'turn/end', seq: 29, time: at(5200), data: { turn: 5, reason: { kind: 'completed' } } },
  ];
}

function subagentEvents() {
  const at = (offset: number) => base + offset;
  const firstLong = 'FIRST_LONG_' + 'x'.repeat(600);
  const secondLong = 'SECOND_LONG_' + 'y'.repeat(600);
  return [
    { type: 'subagent/descriptor', seq: 1, time: at(1600), data: { version: 1, mode: 'agent', provider: 'sub-provider', label: 'worker', agentProvider: 'sub-provider', agentModel: 'sub-model', agentReasoningEffort: 'high' } },
    { type: 'turn/start', seq: 2, time: at(1700), data: { turn: 1 } },
    { type: 'assistant/message', seq: 3, time: at(1800), data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'short message' }] } } },
    { type: 'assistant/message', seq: 4, time: at(1900), data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: firstLong }] } } },
    { type: 'assistant/message', seq: 5, time: at(2000), data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: secondLong }] } } },
    { type: 'turn/end', seq: 6, time: at(3500), data: { turn: 1, reason: { kind: 'completed' } } },
  ];
}

function sessionText(headerValue: unknown, events: unknown[]): string {
  return [headerValue, ...events].map(value => JSON.stringify(value)).join('\n') + '\n';
}

const zstdCompressSync = (zlib as unknown as { zstdCompressSync?: (data: Buffer) => Buffer }).zstdCompressSync;

async function writeWorkspace(compressed: boolean): Promise<string> {
  const workspace = await tempRoot();
  const parentDirectory = path.join(workspace, 'session-parent');
  const childDirectory = path.join(workspace, 'sub-1');
  await mkdir(parentDirectory, { recursive: true });
  await mkdir(childDirectory, { recursive: true });
  const parentText = sessionText(header('session-parent'), parentEvents());
  const childText = sessionText(header('sub-1', { origin: 'subagent', parentSession: 'session-parent', createdAt: base + 1550 }), subagentEvents());
  if (compressed) {
    if (zstdCompressSync === undefined) throw new Error('node:zlib zstdCompressSync unavailable');
    await writeFile(path.join(parentDirectory, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(parentText)));
    await writeFile(path.join(childDirectory, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(childText)));
  } else {
    await writeFile(path.join(parentDirectory, 'session.v4.jsonl'), parentText);
    await writeFile(path.join(childDirectory, 'session.v4.jsonl'), childText);
  }
  return workspace;
}

const counts = [
  '--count', 'full=runner full',
  '--count', 'filtered=runner filtered',
  '--count', 'quality=runner quality',
  '--count', 'any=runner',
  '--count', 'missing=never-matches',
];

describe('session-digest.py', () => {
  it('prints the timeline, routes, subagents, and counts for plain sessions', async () => {
    const workspace = await writeWorkspace(false);
    const result = await runDigest([...counts, workspace]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('Conversation session-parent (main)');
    expect(result.stdout).toContain('models: provider-one/model-one, provider-two/model-two');
    expect(result.stdout).toContain('turns: 5 started, 5 ended (completed: 2, error: 1, aborted: 1, interrupted: 1)');
    expect(result.stdout).toContain('timeline: first ' + iso(1000) + ', last ' + iso(5200));
    expect(result.stdout).toContain('turn 1: ' + iso(1200) + ' -> ' + iso(2300) + ' (completed)');
    expect(result.stdout).toContain('turn 2: ' + iso(2400) + ' -> ' + iso(2600) + ' (error)');
    expect(result.stdout).toContain('turn 3: ' + iso(2700) + ' -> ' + iso(2800) + ' (aborted)');
    expect(result.stdout).toContain('turn 4: ' + iso(2900) + ' -> ' + iso(3000) + ' (interrupted)');
    expect(result.stdout).toContain('turn 5: ' + iso(5000) + ' -> ' + iso(5200) + ' (completed)');
    expect(result.stdout).toContain('person messages: 2');
    expect(result.stdout).toContain('routes: 2 declared, 1 cleared');
    expect(result.stdout).toContain('- ' + iso(1900) + ' -> review: SECRET ROUTE REASON review');
    expect(result.stdout).toContain('- ' + iso(1950) + ' -> done: finished');
    expect(result.stdout).toContain('- ' + iso(1970) + ' cleared');
    expect(result.stdout).toContain('task messages sent: 2');
    expect(result.stdout).toContain('compactions: 1 started, 1 ended');
    expect(result.stdout).toContain('shell calls without a command: 0');
    expect(result.stdout).toContain('full: 1');
    expect(result.stdout).toContain('filtered: 1');
    expect(result.stdout).toContain('quality: 1');
    expect(result.stdout).toContain('any: 5');
    expect(result.stdout).toContain('missing: 0');
    expect(result.stdout).toContain('subagents: 1');
    expect(result.stdout).toContain('- sub-1 (sub-provider/sub-model)');
    expect(result.stdout).toContain('Conversation sub-1 (subagent)');
    expect(result.stdout).toContain('parent: session-parent');
    expect(result.stdout).toContain('models: sub-provider/sub-model');
    expect(result.stdout).toContain('timeline: first ' + iso(1600) + ', last ' + iso(3500));
    expect(result.stdout).toContain('turn 1: ' + iso(1700) + ' -> ' + iso(3500) + ' (completed)');
    expect(result.stdout).toContain('last long message: SECOND_LONG_');
    expect(result.stdout).not.toContain('FIRST_LONG_');
  });

  it('has no built-in command types', async () => {
    const workspace = await writeWorkspace(false);
    const result = await runDigest([workspace]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('commands:');
    expect(result.stdout).not.toContain('runner full');
  });

  it('cuts at exact instants with --since and --until', async () => {
    const workspace = await writeWorkspace(false);
    const untilAtBoundary = await runDigest(['--no-text', '--until', String(base + 3000), ...counts, workspace]);
    expect(untilAtBoundary.code, untilAtBoundary.stderr).toBe(0);
    expect(untilAtBoundary.stdout).toContain('turns: 4 started, 4 ended (completed: 1, error: 1, aborted: 1, interrupted: 1)');
    expect(untilAtBoundary.stdout).toContain('timeline: first ' + iso(1000) + ', last ' + iso(3000));
    expect(untilAtBoundary.stdout).toContain('turn 4: ' + iso(2900) + ' -> ' + iso(3000) + ' (interrupted)');
    expect(untilAtBoundary.stdout).toContain('quality: 1');
    expect(untilAtBoundary.stdout).toContain('any: 4');

    const beforeBoundary = await runDigest(['--no-text', '--until', String(base + 2999), ...counts, workspace]);
    expect(beforeBoundary.code, beforeBoundary.stderr).toBe(0);
    expect(beforeBoundary.stdout).toContain('turns: 4 started, 3 ended (completed: 1, error: 1, aborted: 1, interrupted: 0)');
    expect(beforeBoundary.stdout).toContain('timeline: first ' + iso(1000) + ', last ' + iso(2900));
    expect(beforeBoundary.stdout).toContain('turn 4: ' + iso(2900) + ' -> end not in window (open)');

    const window = await runDigest(['--no-text', '--since', String(base + 2500), '--until', String(base + 3000), ...counts, workspace]);
    expect(window.code, window.stderr).toBe(0);
    expect(window.stdout).toContain('turns: 2 started, 3 ended (completed: 0, error: 1, aborted: 1, interrupted: 1)');
    expect(window.stdout).toContain('timeline: first ' + iso(2500) + ', last ' + iso(3000));
    expect(window.stdout).toContain('turn 2: start not in window -> ' + iso(2600) + ' (error)');
    expect(window.stdout).toContain('turn 3: ' + iso(2700) + ' -> ' + iso(2800) + ' (aborted)');
    expect(window.stdout).toContain('turn 4: ' + iso(2900) + ' -> ' + iso(3000) + ' (interrupted)');
    expect(window.stdout).toContain('quality: 1');
    expect(window.stdout).toContain('full: 0');

    const afterSince = await runDigest(['--no-text', '--since', String(base + 2501), '--until', String(base + 3000), ...counts, workspace]);
    expect(afterSince.code, afterSince.stderr).toBe(0);
    expect(afterSince.stdout).toContain('timeline: first ' + iso(2600) + ', last ' + iso(3000));
    expect(afterSince.stdout).toContain('quality: 0');
  });

  it('finds conversations active at an instant', async () => {
    const workspace = await writeWorkspace(false);
    const both = await runDigest(['--find-at', String(base + 2000), workspace]);
    expect(both.code, both.stderr).toBe(0);
    expect(both.stdout).toContain('session-parent');
    expect(both.stdout).toContain('sub-1');

    const parentOnly = await runDigest(['--find-at', String(base + 1500), workspace]);
    expect(parentOnly.code, parentOnly.stderr).toBe(0);
    expect(parentOnly.stdout).toContain('session-parent');
    expect(parentOnly.stdout).not.toContain('sub-1');

    const neither = await runDigest(['--find-at', String(base + 4000), workspace]);
    expect(neither.code, neither.stderr).toBe(0);
    expect(neither.stdout).toContain('active at');
    expect(neither.stdout).not.toContain('session-parent');
    expect(neither.stdout).not.toContain('sub-1');
  });

  it('prints counts only with --no-text and truncates with --max-chars', async () => {
    const workspace = await writeWorkspace(false);
    const countsOnly = await runDigest(['--no-text', ...counts, workspace]);
    expect(countsOnly.code, countsOnly.stderr).toBe(0);
    expect(countsOnly.stdout).toContain('person messages: 2');
    expect(countsOnly.stdout).toContain('routes: 2 declared, 1 cleared');
    expect(countsOnly.stdout).toContain('timeline: first ' + iso(1000) + ', last ' + iso(5200));
    expect(countsOnly.stdout).toContain('turn 1: ' + iso(1200) + ' -> ' + iso(2300) + ' (completed)');
    expect(countsOnly.stdout).toContain('- ' + iso(1900) + ' -> review (reason omitted)');
    expect(countsOnly.stdout).toContain('- ' + iso(1950) + ' -> done (reason omitted)');
    expect(countsOnly.stdout).toContain('- ' + iso(1970) + ' cleared');
    expect(countsOnly.stdout).toContain('subagents: 1');
    expect(countsOnly.stdout).not.toContain('SECRET HUMAN');
    expect(countsOnly.stdout).not.toContain('SECRET ASSISTANT');
    expect(countsOnly.stdout).not.toContain('SECRET ROUTE REASON');
    expect(countsOnly.stdout).not.toContain('SECRET TASK MESSAGE');
    expect(countsOnly.stdout).not.toContain('SECRET ERROR DETAIL');
    expect(countsOnly.stdout).not.toContain('SECOND_LONG_');
    expect(countsOnly.stdout).not.toContain('FIRST_LONG_');
    expect(countsOnly.stdout).not.toContain('short message');

    const truncated = await runDigest(['--max-chars', '24', workspace]);
    expect(truncated.code, truncated.stderr).toBe(0);
    expect(truncated.stdout).toContain('SECOND_LONG_' + 'y'.repeat(12) + '...');
    expect(truncated.stdout).not.toContain('y'.repeat(20));
  });

  it('collects a model from model/selection and deduplicates sources', async () => {
    const directory = await tempRoot();
    const file = path.join(directory, 'models.jsonl');
    const events = [
      { type: 'model/selection', seq: 1, time: base + 1000, data: { provider: 'selection-provider', model: 'selection-model' } },
      { type: 'request/context', seq: 2, time: base + 1100, data: { provider: 'selection-provider', model: 'selection-model', contextWindow: 1000000 } },
      { type: 'request/context', seq: 3, time: base + 1200, data: { provider: 'context-provider', model: 'context-model', contextWindow: 1000000 } },
    ];
    await writeFile(file, sessionText(header('models-session'), events));
    const result = await runDigest([file]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('models: selection-provider/selection-model, context-provider/context-model');
  });

  it('counts shell calls without a command and keeps strict stops', async () => {
    const directory = await tempRoot();
    const file = path.join(directory, 'shell.jsonl');
    const events = [
      { type: 'tool/call', seq: 1, time: base + 1000, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: JSON.stringify({ description: 'only a description' }) } },
      { type: 'tool/ptc-dispatch-start', seq: 2, time: base + 1100, data: { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:1', name: 'bash', arguments: { description: 'only a description' } } },
      { type: 'tool/ptc-dispatch', seq: 3, time: base + 1200, data: { rootCallId: 'r1', parentCallId: 'r1', subCallId: 'r1:1', name: 'bash', arguments: { description: 'only a description' }, isError: false } },
      { type: 'tool/call', seq: 4, time: base + 1300, data: { turn: 1, step: 1, callId: 'c2', name: 'bash', arguments: JSON.stringify({ namespace: 'custom-user-tools', toolName: 'bash', arguments: 'x' }) } },
      { type: 'tool/call', seq: 5, time: base + 1400, data: { turn: 1, step: 1, callId: 'c3', name: 'bash', arguments: JSON.stringify({ command: 'runner works' }) } },
    ];
    await writeFile(file, sessionText(header('shell-session'), events));
    const result = await runDigest(['--count', 'any=runner', file]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('shell calls without a command: 3');
    expect(result.stdout).toContain('any: 1');

    const invalidFile = path.join(directory, 'shell-invalid.jsonl');
    await writeFile(invalidFile, sessionText(header('shell-bad'), [
      { type: 'tool/call', seq: 1, time: base + 1000, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{not json' } },
    ]));
    const invalid = await runDigest([invalidFile]);
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain('line 2');
  });

  it('stops with the line number on an unknown shape', async () => {
    const directory = await tempRoot();
    const file = path.join(directory, 'bad.jsonl');
    const lines = [
      header('bad-session'),
      { type: 'turn/start', seq: 1, time: base + 1000, data: { turn: 1 } },
      { type: 'turn/end', seq: 2, time: base + 2000, data: { turn: 1 } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n';
    await writeFile(file, lines);
    const result = await runDigest([file]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('line 3');
    expect(result.stderr).toContain('reason');

    const unknownType = path.join(directory, 'unknown.jsonl');
    await writeFile(unknownType, [
      header('unknown-session'),
      { type: 'unexpected/event', seq: 1, time: base + 1000, data: {} },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    const unknown = await runDigest([unknownType]);
    expect(unknown.code).not.toBe(0);
    expect(unknown.stderr).toContain('line 2');
    expect(unknown.stderr).toContain('unexpected/event');

    const invalidJson = path.join(directory, 'invalid.jsonl');
    await writeFile(invalidJson, [JSON.stringify(header('invalid-session')), '{not json'].join('\n') + '\n');
    const invalid = await runDigest([invalidJson]);
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain('line 2');
  });

  it('writes nothing to disk', async () => {
    const workspace = await writeWorkspace(false);
    const cwd = await tempRoot();
    const snapshot = async (directory: string) => (await readdir(directory, { recursive: true })).sort();
    const before = await snapshot(workspace);
    const beforeCwd = await snapshot(cwd);
    const result = await runDigest(['--no-text', ...counts, workspace], cwd);
    expect(result.code, result.stderr).toBe(0);
    expect(await snapshot(workspace)).toEqual(before);
    expect(await snapshot(cwd)).toEqual(beforeCwd);
  });

  it('reads compressed sessions the same as plain ones', async (ctx) => {
    if (zstdCompressSync === undefined) {
      ctx.skip();
      return;
    }
    const workspace = await writeWorkspace(true);
    const result = await runDigest(['--no-text', ...counts, workspace]);
    if (result.code !== 0 && result.stderr.includes('no zstd decoder')) {
      ctx.skip();
      return;
    }
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain('Conversation session-parent (main)');
    expect(result.stdout).toContain('person messages: 2');
    expect(result.stdout).toContain('routes: 2 declared, 1 cleared');
    expect(result.stdout).toContain('models: sub-provider/sub-model');
    expect(result.stdout).toContain('any: 5');
  });
});
