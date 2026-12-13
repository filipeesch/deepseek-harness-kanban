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
  const locator = { bySession: (id: string) => id === 'session' ? { hubId: 'hub', hub: { name: 'Hub' }, board, project: {} as never, task } as never : undefined };
  const dispose = registerStageInstructionUpdate(ctx, { locator, history: history as never, clear });
  return { ctx, task, clear, history, registered, dispose };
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

  it('clears the pending version only after the durable snapshot records it', async () => {
    const f = setup();
    // An unrelated runtime snapshot is not proof.
    f.ctx.emit('session/event', { id: SessionId('session') } as never, { type: 'user/message', seq: 3, data: { role: 'user', content: [], source: { kind: 'runtime-context', form: 'snapshot', sections: [] } } } as never);
    expect(f.clear).not.toHaveBeenCalled();
    f.ctx.emit('session/event', { id: SessionId('session') } as never, snapshotEvent as never);
    expect(f.clear).toHaveBeenCalledWith('task', 'entry-1', 4);
  });

  it('reconciles a restart from the conversation log instead of repeating the notice', async () => {
    const f = setup({ historyEvents: [snapshotEvent] });
    f.ctx.emit('agent/created', { agent: { id: SessionId('session') }, source: 'resume' } as never);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.history.read).toHaveBeenCalledWith('session');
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
