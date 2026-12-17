import { describe, expect, it } from 'vitest';
import type { HubTask, Note } from '../../src/shared/types.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import { classifyTasks, neutralizeTask, remapNotes } from '../../src/domain/workflow-transfer/task-import.js';
import { sampleHub } from './hub-helpers.js';

const now = '2026-11-20T10:00:00.000Z';

/** A task in the middle of its workflow with every piece of execution state set. */
function busyTask(): HubTask {
  return {
    id: 'task-1', boardId: 'old-board', projectId: 'old-project', title: 'Busy task', description: 'Details', columnId: 'backlog', position: 4.5,
    sessionIds: ['main', 'sub'], closedSessionIds: [], sessionRoles: { sub: { agent: 'reviewer' } }, effectiveCwd: '/old/worktree',
    stageEntry: { id: 'entry-1', columnId: 'backlog', stageIdentity: 'stage-1', enteredAt: now },
    worktree: { path: '/old/worktree', branch: 'feature', owned: true, status: 'ready' }, worktreeDismissed: true,
    worktreeWorkspaceId: 'ws-1', worktreeWorkspaceOwned: true,
    unclaimedWorktrees: [{ path: '/old/leftover', branch: 'leftover', error: { code: 'X', message: 'y' } }],
    operation: { id: 'op-1', request: { kind: 'return' }, phase: 'git', previousDirectories: { main: '/old' }, switchedSessionIds: ['main'], archivedSessionIds: [], gitCompleted: false, createdAt: now },
    pendingTransition: { id: 'pt-1', fromColumnId: 'backlog', columnId: 'backlog', mode: 'move', status: 'waiting' },
    instructionPending: { columnId: 'backlog', enteredAt: 1 },
    instructionUpdate: { entryId: 'entry-1', columnId: 'backlog', boardId: 'old-board', version: 2, instruction: 'new' },
    firstStart: { columnId: 'backlog', enteredAt: 1, instruction: 'go', deliveryId: 'd1', status: 'pending', at: now },
    deferredFirstStart: { planId: 'p1', mode: 'agent', columnId: 'backlog', enteredAt: 1, deliveryId: 'd2', status: 'held', at: now },
    heldEntry: { entryId: 'e1', columnId: 'backlog', hold: { planId: 'p1', planRevision: 1, planState: 'active', missing: [], at: now }, mode: 'move', since: now },
    heldMessages: [{ id: 'm1', fromSessionId: 'main', columnId: 'backlog', body: 'hi', at: now }], releasedMessages: ['m0'],
    autoMode: { enabled: true, pause: { reason: 'turn-error', at: now } },
    recordedTransition: { fromColumnId: 'backlog', columnId: 'backlog', at: now, reason: 'because' },
    history: [{ kind: 'created', at: now, columnId: 'backlog' }],
    attachments: [{ id: 'att-1', name: 'a.txt', bytes: 3, origin: 'upload' }],
    createdAt: now, updatedAt: now,
  };
}

const input = { boardId: 'board', projectId: 'project', effectiveCwd: '/repo/app', sessionIds: ['main', 'sub'] };

describe('neutralizeTask', () => {
  it('clears every piece of execution state and disables auto mode', () => {
    const result = neutralizeTask(busyTask(), input);
    for (const field of ['pendingTransition', 'instructionPending', 'instructionUpdate', 'firstStart', 'deferredFirstStart', 'heldEntry', 'scripted', 'scriptedHandoff', 'recordedTransition', 'unclaimedWorktrees', 'worktreeWorkspaceId', 'worktreeWorkspaceOwned', 'heldMessages', 'releasedMessages', 'autoMode'] as const) {
      expect(result[field], field).toBeUndefined();
    }
    expect(result.operation).toBeNull();
    expect(result.worktree).toBeNull();
  });

  it('keeps the identity, text, stage, order, history, attachments, and timestamps', () => {
    const source = busyTask();
    const result = neutralizeTask(source, input);
    expect(result).toMatchObject({ id: 'task-1', title: 'Busy task', description: 'Details', columnId: 'backlog', position: 4.5, stageEntry: source.stageEntry, history: source.history, attachments: source.attachments, createdAt: now, updatedAt: now, worktreeDismissed: true });
  });

  it('places the task on the destination board, project, and directory', () => {
    expect(neutralizeTask(busyTask(), input)).toMatchObject({ boardId: 'board', projectId: 'project', effectiveCwd: '/repo/app' });
  });

  it('restores every conversation closed, preserving roles of the restored ones', () => {
    const result = neutralizeTask(busyTask(), input);
    expect(result.sessionIds).toEqual(['main', 'sub']);
    expect(result.closedSessionIds).toEqual(['main', 'sub']);
    expect(result.sessionRoles).toEqual({ sub: { agent: 'reviewer' } });
    const partial = neutralizeTask(busyTask(), { ...input, sessionIds: ['main'] });
    expect(partial.sessionIds).toEqual(['main']);
    expect(partial.sessionRoles).toBeUndefined();
  });

  it('arrives with no conversation when none was restored', () => {
    const result = neutralizeTask(busyTask(), { ...input, sessionIds: [] });
    expect(result.sessionIds).toEqual([]);
    expect(result.closedSessionIds).toEqual([]);
    expect(result.sessionRoles).toBeUndefined();
  });

  it('can drop the attachment records when the bytes were left out', () => {
    expect(neutralizeTask(busyTask(), { ...input, keepAttachments: false }).attachments).toBeUndefined();
  });

  it('does not modify its input', () => {
    const source = busyTask();
    const copy = structuredClone(source);
    neutralizeTask(source, input);
    expect(source).toEqual(copy);
  });

  it('produces a task the Hub schema accepts, from a mid-workflow task with auto mode on', () => {
    const state = sampleHub();
    state.tasks = [neutralizeTask(busyTask(), input)];
    expect(HubStateSchema.safeParse(state).success).toBe(true);
  });

  it('also validates when the source is already neutral and has no optional fields', () => {
    const bare: HubTask = { id: 't', boardId: 'x', projectId: 'y', title: 'T', description: '', columnId: 'backlog', position: 0, sessionIds: [], closedSessionIds: [], effectiveCwd: '/a', worktree: null, operation: null, createdAt: now, updatedAt: now };
    const state = sampleHub();
    state.tasks = [neutralizeTask(bare, { ...input, sessionIds: [] })];
    expect(HubStateSchema.safeParse(state).success).toBe(true);
  });
});

describe('classifyTasks', () => {
  const archived = [
    { taskId: 'a', boardId: 'src-1', projectKey: 'api', title: 'A' },
    { taskId: 'b', boardId: 'src-1', projectKey: 'docs', title: 'B' },
    { taskId: 'c', boardId: 'src-2', projectKey: 'api', title: 'C' },
    { taskId: 'd', boardId: 'src-3', projectKey: 'api', title: 'D' },
  ];
  const hub = { tasks: [{ id: 'a' } as HubTask] };
  const boardMap = new Map<string, string | null>([['src-1', 'dest-1'], ['src-2', 'dest-copy'], ['src-3', null]]);

  it('skips a task whose identifier already exists, even when its board and project are fine', () => {
    const result = classifyTasks(hub, archived, boardMap);
    expect(result[0]).toMatchObject({ taskId: 'a', verdict: 'skip-exists', boardId: null });
    expect(result[0]!.reason).toMatch(/already exists/);
  });

  it('imports the rest onto the mapped board, which is the copy for a copied board', () => {
    const result = classifyTasks(hub, archived, boardMap);
    expect(result[1]).toMatchObject({ taskId: 'b', verdict: 'import', boardId: 'dest-1', reason: null });
    expect(result[2]).toMatchObject({ taskId: 'c', verdict: 'import', boardId: 'dest-copy' });
  });

  it('skips the tasks of a board that is not imported or unknown', () => {
    const result = classifyTasks(hub, [...archived, { taskId: 'e', boardId: 'unknown', projectKey: 'api', title: 'E' }], boardMap);
    expect(result[3]).toMatchObject({ taskId: 'd', verdict: 'skip-board', boardId: null });
    expect(result[4]).toMatchObject({ taskId: 'e', verdict: 'skip-board' });
  });

  it('skips the tasks of an ignored project and reports the reason', () => {
    const result = classifyTasks({ tasks: [] }, archived, boardMap, new Set(['docs']));
    expect(result.find(item => item.taskId === 'b')).toMatchObject({ verdict: 'skip-project', boardId: null });
    expect(result.find(item => item.taskId === 'b')!.reason).toMatch(/ignored/);
    expect(result.filter(item => item.verdict === 'import').map(item => item.taskId)).toEqual(['a', 'c']);
  });

  it('reports an existing identifier before an ignored project', () => {
    expect(classifyTasks(hub, archived, boardMap, new Set(['api']))[0]!.verdict).toBe('skip-exists');
  });

  it('answers one entry per archived task in archive order', () => {
    expect(classifyTasks({ tasks: [] }, archived, boardMap).map(item => item.taskId)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('remapNotes', () => {
  const note = (id: string, taskId: string): Note => ({ id, taskId, content: 'c-' + id, createdAt: now, updatedAt: now, tags: ['x'] });

  it('keeps identifiers, task reference, and content', () => {
    const result = remapNotes('t1', [note('n1', 't1'), note('n2', 't1')]);
    expect(result.notes).toEqual([note('n1', 't1'), note('n2', 't1')]);
    expect(result.conflicts).toEqual([]);
  });

  it('ignores a note of another task', () => {
    expect(remapNotes('t1', [note('n1', 't2')]).notes).toEqual([]);
  });

  it('reports a note identifier the Hub already holds instead of writing it', () => {
    const result = remapNotes('t1', [note('n1', 't1'), note('n2', 't1'), note('n1', 't1')], new Set(['n2']));
    expect(result.notes.map(item => item.id)).toEqual(['n1']);
    expect(result.conflicts).toEqual(['n2', 'n1']);
  });

  it('returns copies that do not alias the archived notes', () => {
    const source = note('n1', 't1');
    const result = remapNotes('t1', [source]);
    result.notes[0]!.tags!.push('y');
    expect(source.tags).toEqual(['x']);
  });
});
