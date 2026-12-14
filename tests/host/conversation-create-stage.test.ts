import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionPresetPort } from '../../src/host/session-preset.js';
import type { SessionModelPort } from '../../src/host/session-model.js';
import { fixture } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { while (active.length > 0) await active.pop()!.close(); });
async function setup(options: Parameters<typeof fixture>[0] = {}) { const f = await fixture(options); active.push(f); return f; }

const CATALOG = { default: { provider: 'deepseek', model: 'chat' }, providers: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'chat', name: 'Chat' }, { id: 'reason', name: 'Reason' }] }], failures: [] };

const AGENT_FLOW = [
  'name: Agent flow',
  'initial_column: backlog',
  'agents:',
  '  - id: designer',
  '    name: UX Design',
  '    preset: ux',
  '    model:',
  '      provider: deepseek',
  '      model: reason',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '  - id: design',
  '    label: Design',
  '    agent: designer',
  '    on_enter_prompt: Design it.',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

function presetPort(available: Set<string>): SessionPresetPort {
  return { apply: vi.fn(async (_sessionId: string, presetId: string) => available.has(presetId) ? { applied: true as const } : { applied: false as const, reason: 'unavailable' as const }) };
}
function modelPort(): SessionModelPort {
  return { catalog: vi.fn(async () => CATALOG), apply: vi.fn(async () => ({ applied: true as const })) };
}
/** A task whose worktree choice is already settled, so only the conversation is at stake. */
async function taskWithoutConversation(f: Awaited<ReturnType<typeof fixture>>) {
  const created = await f.app.createTask({ projectId: f.project.id, title: 'First execution', description: '' });
  await f.app.command({ type: 'worktree.dismiss', taskId: created.id });
  return created;
}

describe('conversation.create with an entered stage', () => {
  it('creates only the stage agent conversation with its preset and model', async () => {
    const presets = presetPort(new Set(['ux']));
    const models = modelPort();
    const f = await setup({ presets, models });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);
    // The command carries the entry the move just made current.
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'design' });
    await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('design');

    const result = await f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' });
    const current = f.store.requireTask(task.id);
    expect(current.sessionIds).toHaveLength(1);
    const session = current.sessionIds[0]!;
    expect(current.sessionRoles?.[session]).toEqual({ agent: 'designer' });
    expect(f.sessions.dirs.size).toBe(1);
    expect(f.sessions.titles.get(session)).toBe('UX Design');
    expect(presets.apply).toHaveBeenCalledWith(session, 'ux');
    expect(models.apply).toHaveBeenCalledWith(session, { provider: 'deepseek', model: 'reason' });
    expect(result.commandReceipt).toMatchObject({
      kind: 'conversation', id: session,
      preset: { requested: 'ux', applied: true },
      model: { requested: { provider: 'deepseek', model: 'reason' }, applied: true },
    });
  });

  it('reopens the closed conversation of the stage agent instead of creating another', async () => {
    const f = await setup({ presets: presetPort(new Set(['ux'])), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'design' });
    await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('design');
    const created = await f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' });
    const session = String((created.commandReceipt as { id: string }).id);
    await f.app.command({ type: 'conversation.close', taskId: task.id, sessionId: session });
    expect(f.store.requireTask(task.id).closedSessionIds).toEqual([session]);

    const reopened = await f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' });
    const current = f.store.requireTask(task.id);
    expect((reopened.commandReceipt as { id: string }).id).toBe(session);
    expect(current.closedSessionIds).not.toContain(session);
    expect(current.sessionIds).toEqual([session]);
    expect(f.sessions.dirs.size).toBe(1);
  });

  it('holds the entry with no conversation created when the agent preset is unavailable', async () => {
    const f = await setup({ presets: presetPort(new Set()), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'design' });
    await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('design');

    await expect(f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' }))
      .rejects.toMatchObject({ code: 'AGENT_PRESET_UNAVAILABLE' });
    const held = f.store.requireTask(task.id);
    expect(held.sessionIds).toEqual([]);
    expect(held.instructionPending?.hold).toEqual({ code: 'agent-preset-unavailable', agent: 'designer', preset: 'ux' });
    expect(f.sessions.archived).toHaveLength(1);
  });

  it('keeps the main conversation path for a stage that names no agent', async () => {
    const f = await setup({ presets: presetPort(new Set(['ux'])), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);

    const result = await f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'backlog' });
    const current = f.store.requireTask(task.id);
    expect(current.sessionIds).toHaveLength(1);
    expect(current.sessionRoles?.[current.sessionIds[0]!]).toBeUndefined();
    expect((result.commandReceipt as { id: string }).id).toBe(current.sessionIds[0]);
  });

  it('enforces the same worktree decision guard as the main branch', async () => {
    const f = await setup({ presets: presetPort(new Set(['ux'])), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await f.app.createTask({ projectId: f.project.id, title: 'Undecided stage', description: '' });
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'design' });
    await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('design');
    await expect(f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' }))
      .rejects.toMatchObject({ code: 'WORKTREE_DECISION_REQUIRED' });
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
    expect(f.sessions.dirs.size).toBe(0);
    // The main branch keeps the same guard for the same undecided task.
    await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'backlog' });
    await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('backlog');
    await expect(f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'backlog' }))
      .rejects.toMatchObject({ code: 'WORKTREE_DECISION_REQUIRED' });
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
  });

  it('refuses an unknown stage and a stage the task no longer occupies', async () => {
    const f = await setup({ presets: presetPort(new Set(['ux'])), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);
    await expect(f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'missing' }))
      .rejects.toMatchObject({ code: 'STAGE_NOT_FOUND' });
    // The task is still in backlog: a preparation for design is abandoned, not prepared again.
    await expect(f.app.command({ type: 'conversation.create', taskId: task.id, columnId: 'design' }))
      .rejects.toMatchObject({ code: 'PREPARATION_ABANDONED' });
    expect(f.store.requireTask(task.id).sessionIds).toEqual([]);
    expect(f.sessions.dirs.size).toBe(0);
  });

  it('behaves as before when the command names no stage', async () => {
    const f = await setup({ presets: presetPort(new Set(['ux'])), models: modelPort() });
    await f.store.setWorkflow(AGENT_FLOW);
    const task = await taskWithoutConversation(f);

    const first = await f.app.command({ type: 'conversation.create', taskId: task.id });
    const session = (first.commandReceipt as { id: string }).id;
    expect(f.store.requireTask(task.id).sessionIds).toEqual([session]);
    const reused = await f.app.command({ type: 'conversation.create', taskId: task.id, ensureFirst: true });
    expect((reused.commandReceipt as { id: string }).id).toBe(session);
    expect(f.store.requireTask(task.id).sessionIds).toEqual([session]);
  });
});
