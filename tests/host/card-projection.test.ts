import { describe, expect, it } from 'vitest';
import type { Board, HubState, HubTask, TaskActivity } from '../../src/shared/types.js';
import { compactCard, detailCard, plainCard } from '../../src/host/card-projection.js';
import { UNAVAILABLE_TASK_ACTIVITY } from '../../src/domain/task-activity.js';

const IDLE: TaskActivity = { available: true, running: false, pending: [], queuedPrompts: 0, backgroundCount: 0, settledTurns: [] };

function task(overrides: Partial<HubTask> = {}): HubTask {
  return {
    id: 'task', boardId: 'board', projectId: 'project', title: 'Card', description: 'Description', columnId: 'backlog', position: 3,
    sessionIds: [], closedSessionIds: [], effectiveCwd: '/repos/app', worktree: null, operation: null,
    attachments: [{ id: 'a1', name: 'spec.md', bytes: 12, origin: 'path' }],
    createdAt: '2026-11-20T09:00:00.000Z', updatedAt: '2026-11-20T09:00:00.000Z',
    ...overrides,
  };
}

const board = { id: 'board', name: 'Board', workflowYaml: '', workflow: { name: 'Flow', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }], groups: [] }, createdAt: '', updatedAt: '' } as unknown as Board;
const project = { id: 'project', projectKey: 'project', name: 'Project', projectPath: '/repos/app' };

function hub(tasks: readonly HubTask[], extras: Partial<HubState> = {}): HubState {
  return { id: 'hub', name: 'Hub', revision: 0, projects: [], boards: [board], tasks: [...tasks], notes: [], ...extras, createdAt: '', updatedAt: '' };
}

describe('card payloads', () => {
  it('keeps a listing compact while reporting the attention facts', () => {
    const compact = compactCard({ task: task(), hubId: 'hub', activity: IDLE });
    expect(compact).toMatchObject({ id: 'task', boardId: 'board', columnId: 'backlog', position: 3, hubId: 'hub', activity: IDLE, coordination: { held: false } });
    expect('description' in compact).toBe(false);
    expect('attachments' in compact).toBe(false);
  });

  it('keeps the description and attachments in the detail read', () => {
    const detail = detailCard({ task: task(), hub: hub([task()]), hubId: 'hub', hubName: 'Hub', project, board, activity: IDLE });
    expect(detail).toMatchObject({ description: 'Description', project, board: { id: 'board', name: 'Board' }, hub: { id: 'hub', name: 'Hub' } });
    expect(detail.firstExecution).toEqual({ status: 'not-applicable' });
    expect(detail.attachments).toEqual([]);
    expect(detail.entryGates).toEqual([]);
  });

  it('reports only an actual retained request as a coordination hold', () => {
    const held = task({ pendingTransition: { id: 'p', fromColumnId: 'backlog', columnId: 'apply', mode: 'move', status: 'waiting', coordination: { planId: 'plan', gateId: 'gate', planRevision: 1, planState: 'active', missing: [], at: '2026-11-20T09:00:00.000Z' } } });
    expect(compactCard({ task: held, hubId: 'hub', activity: UNAVAILABLE_TASK_ACTIVITY }).coordination).toMatchObject({ held: true, hold: { gateId: 'gate' } });
    const deferred = task({ deferredFirstStart: { planId: 'plan', mode: 'agent', columnId: 'backlog', enteredAt: 1, instruction: 'Start.', deliveryId: 'd', status: 'held', at: '2026-11-20T09:00:00.000Z' } });
    expect(compactCard({ task: deferred, hubId: 'hub', activity: IDLE }).coordination).toMatchObject({ held: false, deferredFirstExecution: { planId: 'plan', status: 'held' } });
    expect((plainCard(task()) as { history?: unknown }).history).toBeUndefined();
  });
});
