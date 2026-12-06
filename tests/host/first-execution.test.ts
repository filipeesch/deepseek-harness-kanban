import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { KanbanError } from '../../src/shared/errors.js';
import type { ModelSelection } from '../../src/shared/types.js';
import type { SessionModelPort } from '../../src/host/session-model.js';
import type { SessionPresetPort } from '../../src/host/session-preset.js';
import { KanbanApp } from '../../src/host/app.js';
import { fixture, taskWithConversation } from './helpers.js';
import { oriented } from '../support/stage-delivery.js';

let active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const value of active.splice(0)) await value.close(); });
async function setup() { const value = await fixture(); active.push(value); return value; }
async function setupWith(models?: SessionModelPort) { const value = await fixture({ ...(models === undefined ? {} : { models }) }); active.push(value); return value; }
/** The port records what the preparation asked the host to install on the conversation it made. */
function recordingPort() {
  const applied: Array<{ sessionId: string; selection: ModelSelection }> = [];
  const port: SessionModelPort = {
    catalog: async () => ({ default: { provider: 'deepseek', model: 'chat' }, providers: [], failures: [] }),
    apply: async (sessionId, selection) => { applied.push({ sessionId, selection: { ...selection } }); return { applied: true }; },
  };
  return { port, applied };
}
const BOARD_MODEL = { provider: 'anthropic', model: 'claude' };

const INSTRUCTED_WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    on_enter_prompt: |', '      Start the task.', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));

async function instructed(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
  return f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
}
async function created(f: Awaited<ReturnType<typeof fixture>>, title = 'Start me') {
  return f.app.createTask({ projectId: f.project.id, title, description: '' });
}

describe('prepareFirstExecution', () => {
  it('creates the sibling worktree and the first conversation without sending', async () => {
    const f = await setup(); const instruction = await instructed(f);
    const task = await created(f);
    const opened = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' });
    const current = f.store.requireTask(task.id);
    expect(opened.sent).toBe(false);
    expect(f.git.created).toBe(1);
    expect(current.worktree).toMatchObject({ status: 'ready', branch: 'start-me' });
    expect(current.worktree!.path).toBe(path.join(f.root, 'repo-start-me'));
    expect(current.sessionIds).toHaveLength(1);
    expect(f.sessions.dirs.get(opened.sessionId)).toBe(path.join(current.worktree!.path, 'apps', 'web'));
    expect(f.sessions.sent).toEqual([]);
    expect(current.instructionPending).toEqual({ columnId: 'backlog', enteredAt: expect.any(Number) });
    expect(instruction).toContain('Start the task.');
  });

  it('dispatches the instructed entry when asked to send', async () => {
    const f = await setup(); const instruction = await instructed(f);
    const task = await created(f);
    const opened = await f.app.startFirstExecution(task.id, { send: true, columnId: 'backlog' });
    const current = f.store.requireTask(task.id);
    expect(opened.sent).toBe(true);
    expect(f.sessions.sent).toEqual([{
      id: opened.sessionId, text: oriented(instruction), kind: 'stage-instruction', requestId: expect.any(String), summary: 'Stage: Backlog - next: Done',
    }]);
    expect(current.instructionPending).toBeUndefined();
  });

  it('is idempotent when the conversation already exists', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const first = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' });
    const second = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' });
    expect(second.sessionId).toBe(first.sessionId);
    expect(f.git.created).toBe(1);
    expect(f.sessions.dirs.size).toBe(1);
  });

  it('uses the project directory for a folder project', async () => {
    const f = await setup(); await instructed(f);
    const folderPath = path.join(f.root, 'docs'); await mkdir(folderPath, { recursive: true });
    const folder = await f.store.saveProject({ name: 'Docs', projectPath: folderPath });
    const task = await f.app.createTask({ projectId: folder.id, title: 'Write docs', description: '' });
    const opened = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' });
    expect(f.git.created).toBe(0);
    expect(f.store.requireTask(task.id).worktree).toBeNull();
    expect(f.sessions.dirs.get(opened.sessionId)).toBe(folderPath);
  });

  it('skips the worktree after a recorded base-project choice', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    await f.app.command({ type: 'worktree.dismiss', taskId: task.id });
    const opened = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' });
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.get(opened.sessionId)).toBe(f.projectPath);
  });

  it('rejects a stale entry identity before creating anything', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt + 1 }))
      .rejects.toMatchObject({ code: 'INSTRUCTION_ALREADY_RESOLVED' });
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.size).toBe(0);
  });

  it('rejects a changed reviewed instruction', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedInstruction: 'Other text' }))
      .rejects.toMatchObject({ code: 'INSTRUCTION_CHANGED' });
    expect(f.git.created).toBe(0);
  });

  it('rejects a busy task with a confirmed transition', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    await f.store.transact(draft => {
      draft.tasks.find(value => value.id === task.id)!.pendingTransition = { id: 'pending', fromColumnId: 'backlog', columnId: 'done', mode: 'move', status: 'waiting' };
    });
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' })).rejects.toMatchObject({ code: 'TASK_BUSY' });
    expect(f.git.created).toBe(0);
  });

  it('rejects a project with an unresolved relocation', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    await f.store.transact(draft => {
      draft.projects[0]!.operation = {
        id: 'relocation', request: { from: { projectPath: f.projectPath, gitRootPath: f.gitRoot }, to: { name: 'Web 2', projectPath: f.projectPath, gitRootPath: f.gitRoot } },
        phase: 'queued', migratedSessionIds: [], started: false, createdAt: new Date().toISOString(),
      };
    });
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' })).rejects.toMatchObject({ code: 'PROJECT_RELOCATING' });
    expect(f.git.created).toBe(0);
  });

  it('keeps the card and creates no conversation when the worktree fails', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    f.git.create = async () => { throw new KanbanError('GIT_FAILED', 'No checkout.'); };
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' })).rejects.toBeTruthy();
    expect(f.sessions.dirs.size).toBe(0);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
  });

  it('keeps the created worktree when the conversation fails', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    f.sessions.create = async () => { throw new KanbanError('SESSION_FAILED', 'No conversation.'); };
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' })).rejects.toMatchObject({ code: 'SESSION_FAILED' });
    expect(f.git.created).toBe(1);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
  });

  it('rejects a task that moved away from the creation entry', async () => {
    const f = await setup(); const instruction = await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'done' });
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt, expectedInstruction: instruction }))
      .rejects.toMatchObject({ code: 'TASK_MOVED' });
    expect(f.git.created).toBe(0);
    expect(f.sessions.dirs.size).toBe(0);
  });

  it('rejects a stale destination identity on the preparation entry', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'done', expectedEnteredAt: marker.enteredAt }))
      .rejects.toMatchObject({ code: 'TASK_MOVED' });
    expect(f.git.created).toBe(0);
  });

  it('keeps the entry and created resources when the send fails', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    f.sessions.failSend = true;
    await expect(f.app.startFirstExecution(task.id, { send: true, columnId: 'backlog' })).rejects.toMatchObject({ code: 'SEND_FAILED' });
    const current = f.store.requireTask(task.id);
    expect(current.instructionPending).toEqual({ columnId: 'backlog', enteredAt: expect.any(Number) });
    expect(current.sessionIds).toHaveLength(1);
    expect(current.worktree?.status).toBe('ready');
    expect(f.sessions.sent).toEqual([]);
  });

  it('propagates an unavailable worktree default without creating a conversation', async () => {
    const f = await setup(); await instructed(f);
    const trees = path.join(f.root, 'trees'); await mkdir(trees, { recursive: true });
    await f.app.command({ type: 'settings.save', settings: { worktreeBasePath: trees } });
    for (let index = 1; index <= 100; index++) await mkdir(path.join(trees, index === 1 ? 'start-me' : 'start-me-' + index));
    const task = await created(f);
    await expect(f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' })).rejects.toMatchObject({ code: 'WORKTREE_NAME_UNAVAILABLE' });
    expect(f.sessions.dirs.size).toBe(0);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
  });

  it('serializes two concurrent preparations for the same entry', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const [first, second] = await Promise.all([
      f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' }),
      f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog' }),
    ]);
    expect(second.sessionId).toBe(first.sessionId);
    expect(f.git.created).toBe(1);
    expect(f.sessions.dirs.size).toBe(1);
  });

  it('returns the create receipt while the queued tool start still waits for its checkout', async () => {
    const f = await setup(); await instructed(f);
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    let entered!: () => void;
    const atGate = new Promise<void>(done => { entered = done; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args: Parameters<typeof create>) => { entered(); await gate; return create(...args); };
    const result = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Lane free', description: '' }, true);
    expect(result.firstExecution).toEqual({ status: 'queued' });
    await atGate;
    // The persisted entry is still unresolved and the durable record still reports a
    // pending start, so a read never claims the instruction was dispatched.
    const queueing = f.store.requireTask(result.task.id);
    expect(queueing.firstStart?.status).toBe('pending');
    expect(queueing.instructionPending).toBeDefined();
    expect(f.sessions.sent).toEqual([]);
    // Another write lands on the command lane while the checkout is still pending.
    await f.app.command({ type: 'task.edit', taskId: result.task.id, title: 'Lane free edited' });
    expect(f.store.requireTask(result.task.id).title).toBe('Lane free edited');
    release();
    await f.app.whenFirstStartsSettled();
    const settled = f.store.requireTask(result.task.id);
    expect(settled.firstStart?.status).toBe('dispatched');
    expect(settled.worktree?.status).toBe('ready');
    expect(settled.instructionPending).toBeUndefined();
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('applies the board model to the conversation it created', async () => {
    const h = recordingPort();
    const f = await setupWith(h.port);
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW + 'model:\n  provider: anthropic\n  model: claude\n');
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt, expectedInstruction: instruction });
    const conversation = f.store.requireTask(task.id).sessionIds[0]!;
    expect(h.applied).toEqual([{ sessionId: conversation, selection: BOARD_MODEL }]);
  });

  it('applies no model for a conversation the preparation did not create', async () => {
    const h = recordingPort();
    const f = await setupWith(h.port);
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW + 'model:\n  provider: anthropic\n  model: claude\n');
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    const task = await created(f);
    await f.app.command({ type: 'worktree.dismiss', taskId: task.id });
    const existing = await f.app.createConversation(task.id);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt, expectedInstruction: instruction });
    // The board model was installed once, by the conversation that was made for it.
    expect(h.applied.map(entry => entry.sessionId)).toEqual([existing]);
  });

  it('applies the board agent preset to the conversation it created', async () => {
    const applied: Array<{ sessionId: string; presetId: string }> = [];
    const port: SessionPresetPort = { apply: async (sessionId, presetId) => { applied.push({ sessionId, presetId }); return { applied: true }; } };
    const f = await fixture({ presets: port }); active.push(f);
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW + 'agent_preset: standard' + String.fromCharCode(10));
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt, expectedInstruction: instruction });
    const conversation = f.store.requireTask(task.id).sessionIds[0]!;
    expect(applied).toEqual([{ sessionId: conversation, presetId: 'standard' }]);
  });

  it('prepares through the public first-execution entry', async () => {
    const f = await setup(); const instruction = await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    const prepared = await f.app.startFirstExecution(task.id, { send: false, columnId: 'backlog', expectedEnteredAt: marker.enteredAt, expectedInstruction: instruction });
    expect(prepared.sent).toBe(false);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([prepared.sessionId]);
    expect(f.git.created).toBe(1);
    expect(f.sessions.dirs.size).toBe(1);
  });
  it('settles the first start when pending work resumes behind the admitted job', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    let entered!: () => void; const atGate = new Promise<void>(resolve => { entered = resolve; });
    let releaseGate!: () => void; const gate = new Promise<void>(resolve => { releaseGate = resolve; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => { entered(); await gate; return create(...args); };
    const start = f.app.startFirstExecution(task.id, { send: true, columnId: 'backlog' });
    await atGate;
    // A native activity edge resumes pending work and registers a later per-task tail
    // behind the admitted job; the start must still settle once both finish.
    const resumed = f.app.worktrees.resumePending();
    releaseGate();
    await resumed;
    const opened = await start;
    expect(opened.sent).toBe(true);
    const current = f.store.requireTask(task.id);
    expect(current.worktree?.status).toBe('ready');
    expect(current.sessionIds).toHaveLength(1);
    expect(current.instructionPending).toBeUndefined();
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('records a failed start and sends nothing when the workflow instruction changed while preparing', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atGate = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => { entered(); await gate; return create(...args); };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Replaced entry', description: '' }, true);
    await atGate;
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW.replace('Start the task.', 'Start it differently.'));
    release();
    await f.app.whenFirstStartsSettled();
    const current = f.store.requireTask(receipt.task.id);
    expect(f.sessions.sent).toEqual([]);
    expect(current.firstStart?.status).toBe('failed');
    expect(current.firstStart?.error?.code).toBe('INSTRUCTION_CHANGED');
    // The original entry stays unresolved: nothing was dispatched for it.
    expect(current.instructionPending).toBeDefined();
    expect(current.sessionIds).toHaveLength(1);
  });

  it('records a failed start and sends nothing when the card moved while preparing', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atGate = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => { entered(); await gate; return create(...args); };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Moved entry', description: '' }, true);
    await atGate;
    await f.store.transact(draft => {
      const value = draft.tasks.find(candidate => candidate.id === receipt.task.id)!;
      value.columnId = 'done';
      delete value.instructionPending;
    });
    release();
    await f.app.whenFirstStartsSettled();
    const current = f.store.requireTask(receipt.task.id);
    expect(f.sessions.sent).toEqual([]);
    expect(current.firstStart?.status).toBe('failed');
    expect(current.firstStart?.error?.code).toBe('TASK_MOVED');
    expect(current.columnId).toBe('done');
  });

  it('dispatches once when a manual start competes with the queued background start', async () => {
    const f = await setup(); await instructed(f);
    let entered!: () => void; const atGate = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    const create = f.git.create.bind(f.git);
    f.git.create = async (...args) => { entered(); await gate; return create(...args); };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Competing start', description: '' }, true);
    await atGate;
    const manual = f.app.startFirstExecution(receipt.task.id, { send: true, columnId: 'backlog' }).catch(error => error);
    release();
    await f.app.whenFirstStartsSettled();
    expect(f.sessions.sent).toHaveLength(1);
    expect(await manual).toMatchObject({ code: 'INSTRUCTION_ALREADY_RESOLVED' });
    expect(f.store.requireTask(receipt.task.id).firstStart?.status).toBe('dispatched');
  });

  it('records an actionable failed start without retrying or losing the card', async () => {
    const f = await setup(); await instructed(f);
    let attempts = 0;
    f.git.create = async () => { attempts++; throw new KanbanError('GIT_FAILED', 'No checkout.'); };
    const receipt = await f.app.createTaskAndStart({ projectId: f.project.id, title: 'Failed start', description: '' }, true);
    expect(receipt.firstExecution).toEqual({ status: 'queued' });
    await f.app.whenFirstStartsSettled();
    const current = f.store.requireTask(receipt.task.id);
    expect(current.firstStart).toMatchObject({ status: 'failed', error: { code: 'GIT_FAILED' } });
    expect(current.instructionPending).toEqual({ columnId: 'backlog', enteredAt: expect.any(Number) });
    expect(current.sessionIds).toEqual([]);
    expect(f.sessions.sent).toEqual([]);
    expect(attempts).toBe(1);
  });

  const visibleStage = (requestId: string) => ({ type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'stage-instruction', form: 'notice', summary: 'Stage: Backlog', requestId } } });
  const inboxStage = (requestId: string) => ({ type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'stage-instruction', form: 'notice', summary: 'Stage: Backlog', requestId } }] } });
  const humanPrompt = () => ({ type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } } });

  async function pendingStart(f: Awaited<ReturnType<typeof setup>>, taskId: string, deliveryId: string, enteredAt: number, instruction: string): Promise<void> {
    await f.store.transact(draft => {
      const value = draft.tasks.find(candidate => candidate.id === taskId)!;
      value.firstStart = { columnId: 'backlog', enteredAt, instruction, deliveryId, status: 'pending', at: new Date().toISOString() };
    });
  }
  async function restart(f: Awaited<ReturnType<typeof setup>>, history?: (sessionId: string) => Promise<readonly unknown[]>): Promise<KanbanApp> {
    const second = new KanbanApp(f.hubs, f.sessions, f.git, { probe: f.probe, ...(history === undefined ? {} : { history }) });
    await second.initialize();
    await second.whenSettled();
    return second;
  }

  it('settles a pending start after a restart without resending it', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-interrupted', marker.enteredAt, instruction);
    const second = await restart(f, async () => []);
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'failed', error: { code: 'START_INTERRUPTED' } });
      // The card survives with its entry still unresolved, and nothing was resent.
      expect(current.instructionPending).toEqual(marker);
      expect(current.sessionIds).toEqual([]);
      expect(f.sessions.sent).toEqual([]);
      expect(f.git.created).toBe(0);
    } finally { await second.close(); }
  });

  it('recovers a restart dispatch from the exact visible stage-instruction identity', async () => {
    const f = await setup(); await instructed(f);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Durable start', description: '' });
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-visible', marker.enteredAt, instruction);
    const second = await restart(f, async () => [visibleStage('delivery-visible')]);
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'dispatched', sessionId: task.sessionIds[0] });
      expect(current.instructionPending).toBeUndefined();
      expect(f.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });

  it('recovers a restart dispatch from an inbox insertion that carries the exact identity', async () => {
    const f = await setup(); await instructed(f);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Inbox admission', description: '' });
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-inbox', marker.enteredAt, instruction);
    const second = await restart(f, async () => [inboxStage('delivery-inbox')]);
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'dispatched', sessionId: task.sessionIds[0] });
      expect(current.instructionPending).toBeUndefined();
      expect(f.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });

  it('never treats a human prompt or a foreign delivery identity as the queued dispatch', async () => {
    const human = await setup(); await instructed(human);
    const humanTask = await taskWithConversation(human.app, { projectId: human.project.id, title: 'Human prompt', description: '' });
    const humanMarker = human.store.requireTask(humanTask.id).instructionPending!;
    const instruction = human.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(human, humanTask.id, 'delivery-human-mismatch', humanMarker.enteredAt, instruction);
    const first = await restart(human, async () => [humanPrompt()]);
    try {
      expect(human.store.requireTask(humanTask.id).firstStart).toMatchObject({ status: 'failed', error: { code: 'START_INTERRUPTED' } });
      expect(human.sessions.sent).toEqual([]);
    } finally { await first.close(); }

    const foreign = await setup(); await instructed(foreign);
    const foreignTask = await taskWithConversation(foreign.app, { projectId: foreign.project.id, title: 'Foreign identity', description: '' });
    const foreignMarker = foreign.store.requireTask(foreignTask.id).instructionPending!;
    await pendingStart(foreign, foreignTask.id, 'delivery-expected', foreignMarker.enteredAt, instruction);
    const second = await restart(foreign, async () => [visibleStage('delivery-unrelated')]);
    try {
      expect(foreign.store.requireTask(foreignTask.id).firstStart).toMatchObject({ status: 'failed', error: { code: 'START_INTERRUPTED' } });
      expect(foreign.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });

  it('reports unverifiable history without claiming the start was refused', async () => {
    const f = await setup(); await instructed(f);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Unverifiable', description: '' });
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-unknown', marker.enteredAt, instruction);
    const second = await restart(f, async () => { throw new Error('history unavailable'); });
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'failed', error: { code: 'START_UNVERIFIED' } });
      expect(current.firstStart!.error!.message).toContain('could not be verified');
      expect(current.instructionPending).toEqual(marker);
      expect(f.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });

  it('reports a superseded pending start after a restart without touching the replacement entry', async () => {
    const f = await setup(); await instructed(f);
    const task = await created(f);
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-superseded', marker.enteredAt - 1, instruction);
    const second = await restart(f, async () => []);
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'failed', error: { code: 'START_SUPERSEDED' } });
      expect(current.instructionPending).toEqual(marker);
      expect(f.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });

  it('keeps the replacement entry intact when exact evidence settles only the older attempt', async () => {
    const f = await setup(); await instructed(f);
    const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Replacement entry', description: '' });
    const marker = f.store.requireTask(task.id).instructionPending!;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'backlog')!.onEnterPrompt!;
    await pendingStart(f, task.id, 'delivery-old-entry', marker.enteredAt - 1, instruction);
    const second = await restart(f, async () => [visibleStage('delivery-old-entry')]);
    try {
      const current = f.store.requireTask(task.id);
      expect(current.firstStart).toMatchObject({ status: 'dispatched' });
      expect(current.instructionPending).toEqual(marker);
      expect(f.sessions.sent).toEqual([]);
    } finally { await second.close(); }
  });
});
