import { describe, expect, it } from 'vitest';
import type { Task } from '../../src/shared/types.js';
import type { CoordinationBoardPlanView, CoordinationReleaseView } from '../../src/shared/coordination.js';
import {
  buildCoordinationGates,
  buildCoordinationOverview,
  buildCoordinationReleaseHistory,
  coordinationHoldLabel,
} from '../../src/client/coordination/coordination-view.js';

const COLUMNS = [{ id: 'explore', name: 'Explore' }, { id: 'propose', name: 'Propose' }, { id: 'apply', name: 'Apply' }];
const TASKS = [
  { id: 'woken', title: 'Woken member', columnId: 'explore' },
  { id: 'working', title: 'Working member', columnId: 'propose' },
  { id: 'waiting', title: 'Waiting member', columnId: 'explore' },
  { id: 'finished', title: 'Finished member', columnId: 'apply' },
];

function plan(overrides: Partial<CoordinationBoardPlanView> = {}): CoordinationBoardPlanView {
  return {
    id: 'plan', ownerTaskId: 'owner', state: 'active', revision: 3, activeRevision: 3,
    members: 4, held: 0, issues: 0, holds: [], findings: [],
    slots: { used: 2, limit: 2, reserved: 1 },
    woken: 1, waiting: 1, finished: 1,
    memberIds: ['woken', 'working', 'waiting', 'finished'],
    memberViews: [
      { taskId: 'woken', title: 'Woken member', stageId: 'explore', stageName: 'Explore', woken: true, wokenAt: '2026-11-20T09:00:00.000Z', gated: false },
      { taskId: 'working', title: 'Working member', stageId: 'propose', stageName: 'Propose', gated: false },
      { taskId: 'waiting', title: 'Waiting member', stageId: 'explore', stageName: 'Explore', waitingForSlot: true, gated: true },
      { taskId: 'finished', title: 'Finished member', stageId: 'apply', stageName: 'Apply', finished: true, finishedAt: '2026-11-20T09:00:00.000Z', gated: false },
    ],
    ...overrides,
  };
}

describe('wake and slot states in the drawer', () => {
  it('reports woken, waiting, finished, and slots in use as distinct read-only states', () => {
    const view = buildCoordinationOverview({ plan: plan(), gatesByTask: {}, tasks: TASKS, columns: COLUMNS });
    expect(view.summary).toBe('4 members · 0 held · 0 issues · 1 woken · 1 waiting · 1 finished');
    expect(view.slotsLabel).toBe('2 of 2 slots in use');
    const rows = new Map(view.rows.all.map(row => [row.taskId, row]));
    expect(rows.get('woken')).toMatchObject({ statusKind: 'woken' });
    expect(rows.get('woken')?.statusLabel).toContain('Woken');
    expect(rows.get('woken')?.statusLabel).toContain('not yet moved');
    expect(rows.get('waiting')).toMatchObject({ statusKind: 'waiting-for-slot', statusLabel: 'Waiting for a free slot' });
    expect(rows.get('finished')).toMatchObject({ statusKind: 'finished', statusLabel: 'Finished' });
    expect(rows.get('working')?.statusLabel).toBeUndefined();
  });

  it('distinguishes a waiting-for-slot hold from an entry gate hold', () => {
    const gates = buildCoordinationGates({
      taskId: 'waiting',
      tasks: TASKS,
      columns: COLUMNS,
      gates: [{
        planId: 'plan', gateId: 'gate', planState: 'active', planRevision: 3,
        destinationStageId: 'propose', destinationStageName: 'Propose',
        held: true, waitingForSlot: true, holdReason: 'Waiting for a free slot.',
        milestones: [], issues: [], paragraph: 'Context.', releases: [],
      }],
    });
    expect(gates[0]).toMatchObject({ state: 'waiting-for-slot', stateLabel: 'Waiting for a free slot', holdReason: 'Waiting for a free slot.' });
    const task = {
      id: 'waiting', title: 'Waiting member', description: '', columnId: 'explore', position: 0,
      projectId: 'p', boardId: 'board', sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo',
      worktree: null, operation: null, createdAt: '', updatedAt: '',
      pendingTransition: {
        id: 'pending', fromColumnId: 'explore', columnId: 'propose', mode: 'move', status: 'waiting',
        coordination: { planId: 'plan', gateId: 'gate', planRevision: 3, planState: 'active', missing: [], reason: 'waiting-for-slot', at: '2026-11-20T09:00:00.000Z' },
      },
    } as unknown as Task;
    expect(coordinationHoldLabel({ task, coordination: undefined, columns: COLUMNS })).toContain('Waiting for a free slot.');
  });

  it('labels where a release paragraph was delivered once', () => {
    const release: CoordinationReleaseView = {
      id: 'release', planRevision: 3, paragraph: 'Context.', paragraphDelivered: 'wake',
      outcome: 'confirmed', at: '2026-11-20T09:00:00.000Z',
    };
    const rows = buildCoordinationReleaseHistory({ releases: [release], gates: [] });
    expect(rows[0]).toMatchObject({ paragraphDelivered: 'wake', paragraphDeliveredLabel: 'Delivered with the wake' });
  });
});
