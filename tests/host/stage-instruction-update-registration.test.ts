import { describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { Board, HubTask } from '../../src/shared/types.js';
import {
  instructionUpdateText,
  registerStageInstructionUpdate,
  STAGE_INSTRUCTION_UPDATE_ORDER,
  STAGE_INSTRUCTION_UPDATE_SECTION,
} from '../../src/host/stage-instruction-update.js';

const NOW = '2026-01-01T00:00:00.000Z';
const board = {
  id: 'board', name: 'Board', workflowYaml: '', workflow: { name: 'Flow', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }], groups: [] },
  createdAt: NOW, updatedAt: NOW,
} as Board;

function card(): HubTask {
  return {
    id: 'task', boardId: 'board', projectId: 'project', title: 'Card', description: '', columnId: 'backlog', position: 0,
    sessionIds: ['session'], closedSessionIds: [], effectiveCwd: '/repo', worktree: null, operation: null,
    stageEntry: { id: 'entry-1', columnId: 'backlog', stageIdentity: 'backlog', enteredAt: NOW },
    instructionUpdate: { entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 4, instruction: 'Do the work.' },
    createdAt: NOW, updatedAt: NOW,
  } as HubTask;
}

const mark = instructionUpdateText({ entryId: 'entry-1', columnId: 'backlog', boardId: 'board', version: 4, instruction: 'Do the work.' }, 'Backlog');
const snapshotEvent = {
  type: 'user/message',
  seq: 9,
  data: { role: 'user', content: [{ type: 'text', text: mark }], source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: STAGE_INSTRUCTION_UPDATE_SECTION, text: mark }] } },
};

function setup(options: { historyEvents?: readonly unknown[] } = {}) {
  const ctx = new Context();
  const registered: Array<{ name: string; order: number; required?: boolean; text: (context: unknown) => string }> = [];
  const off = ctx.provide('systemPrompt', { context: (input: typeof registered[number]) => { registered.push(input); return () => {}; } });
  void off;
  const task = card();
  const clear = vi.fn(async (_taskId: string, _entryId: string, _version: number) => {});
  const history = { read: vi.fn(async () => ({ events: options.historyEvents ?? [] })) };
  const durableEvents = { read: vi.fn(async () => ({ events: options.historyEvents ?? [] })) };
  const locator = { bySession: (id: string) => id === 'session' ? { hubId: 'hub', hub: { name: 'Hub' }, board, project: {} as never, task } as never : undefined };
  const dispose = registerStageInstructionUpdate(ctx, { locator, history: history as never, durableEvents: durableEvents as never, clear });
  return { ctx, task, clear, history, durableEvents, registered, dispose };
}

describe('stage instruction update registration', () => {
  it('registers one required, late runtime-context contribution', async () => {
    const f = setup();
    expect(f.registered).toHaveLength(1);
    expect(f.registered[0]).toMatchObject({ name: STAGE_INSTRUCTION_UPDATE_SECTION, order: STAGE_INSTRUCTION_UPDATE_ORDER, required: true });
    const provider = f.registered[0]!.text as (context: unknown) => string;
    // Admission path returns the notice; assembly contributes nothing.
    expect(provider({ agent: { id: 'session' } })).toContain('Do the work.');
    expect(provider({ agent: { id: 'session' }, toolSet: { schemas: [] } })).toBe('');
    f.dispose();
  });

  it('clears the pending version only after a turn boundary and a durable log that records it', async () => {
    const f = setup({ historyEvents: [snapshotEvent] });
    // An in-memory snapshot event is not proof on its own; the durable read decides.
    f.ctx.emit('session/event', { id: SessionId('session') } as never, snapshotEvent as never);
    expect(f.clear).not.toHaveBeenCalled();
    f.ctx.emit('session/event', { id: SessionId('session') } as never, { type: 'turn/end', seq: 10, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(f.durableEvents.read).toHaveBeenCalledWith('session');
    expect(f.clear).toHaveBeenCalledWith('task', 'entry-1', 4);
  });

  it('keeps the version pending and redelivers when persistence proves no append', async () => {
    const f = setup({ historyEvents: [] });
    const provider = f.registered[0]!.text as (context: unknown) => string;
    expect(provider({ agent: { id: 'session' }, signal: new AbortController().signal })).toContain('Do the work.');
    f.ctx.emit('session/event', { id: SessionId('session') } as never, { type: 'turn/end', seq: 10, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(f.clear).not.toHaveBeenCalled();
    // The next eligible request renders it again instead of silently succeeding.
    expect(provider({ agent: { id: 'session' }, signal: new AbortController().signal })).toContain('Do the work.');
  });

  it('does not let an older recorded version clear a newer pending version', async () => {
    const f = setup({ historyEvents: [{ ...snapshotEvent, data: { ...snapshotEvent.data, content: [{ type: 'text', text: 'Kanban instruction update: entry entry-1, version 3.' }], source: { ...snapshotEvent.data.source, sections: [{ name: STAGE_INSTRUCTION_UPDATE_SECTION, text: 'Kanban instruction update: entry entry-1, version 3.' }] } } }] });
    f.ctx.emit('session/event', { id: SessionId('session') } as never, { type: 'turn/end', seq: 10, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(f.clear).not.toHaveBeenCalled();
  });

  it('reconciles a restart from the durable log instead of repeating the notice', async () => {
    const f = setup({ historyEvents: [snapshotEvent] });
    f.ctx.emit('agent/created', { agent: { id: SessionId('session') }, source: 'resume' } as never);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(f.durableEvents.read).toHaveBeenCalledWith('session');
    expect(f.clear).toHaveBeenCalledWith('task', 'entry-1', 4);
  });

  it('does nothing when the host offers no prompt registry', () => {
    const ctx = new Context();
    const clear = vi.fn(async () => {});
    expect(() => registerStageInstructionUpdate(ctx, {
      locator: { bySession: () => undefined },
      clear,
    })).not.toThrow();
  });
});
