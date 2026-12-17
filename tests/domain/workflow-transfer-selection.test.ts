import { describe, expect, it } from 'vitest';
import type { Board, HubState, HubTask, Note } from '../../src/shared/types.js';
import type { CoordinationPlan } from '../../src/shared/coordination.js';
import { ALL_TRANSFER_CATEGORIES } from '../../src/shared/types.js';
import { estimateTransfer, neededProjects, notesOfTask, planOmissions, schedulesOfProjects, tasksOfSelection, type TransferSizing } from '../../src/domain/workflow-transfer/selection.js';

const now = '2026-11-20T10:00:00.000Z';
const yaml = 'name: Flow\ninitial_column: backlog\ncolumns:\n  - id: backlog\n    label: Backlog\n';
const board = (id: string, name: string): Board => ({ id, name, workflowYaml: yaml, workflow: { name: 'Flow', initialColumnId: 'backlog', columns: [{ id: 'backlog', name: 'Backlog' }], groups: [] }, createdAt: now, updatedAt: now });
const task = (id: string, boardId: string, extra: Partial<HubTask> = {}): HubTask => ({ id, boardId, projectId: 'project-api', title: 'Task ' + id, description: '', columnId: 'backlog', position: 0, sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo/api', worktree: null, operation: null, createdAt: now, updatedAt: now, ...extra });
const plan = (id: string, boardId: string, ownerTaskId: string, members: string[]): CoordinationPlan => ({ id, ownerTaskId, boardId, projectId: 'project-api', state: 'active', revision: 1, members, gates: [], createdAt: now, updatedAt: now });
const note = (id: string, taskId: string, content = 'note'): Note => ({ id, taskId, content, createdAt: now, updatedAt: now });

function hub(): HubState {
  return {
    id: 'hub-1', name: 'Hub', revision: 3,
    projects: [
      { id: 'project-api', projectKey: 'api', name: 'API', projectPath: '/repo/api', gitRootPath: '/repo/api', defaultBranch: 'main' },
      { id: 'project-docs', projectKey: 'docs', publishedKey: 'shared-docs', name: 'Docs', projectPath: '/repo/docs' },
      { id: 'project-unused', projectKey: 'unused', name: 'Unused', projectPath: '/repo/unused' },
    ],
    boards: [board('b1', 'Delivery'), board('b2', 'Research'), board('b3', 'Ops')],
    tasks: [task('t1', 'b1'), task('t2', 'b2', { projectId: 'project-docs' }), task('t3', 'b1'), task('t4', 'b3')],
    notes: [note('n1', 't1'), note('n2', 't1'), note('n3', 't2')],
    schedules: [
      { id: 's1', title: 'Nightly', prompt: 'go', cron: '0 0 * * *', timeZone: 'UTC', projectId: 'project-api', newConversation: true, archiveWhenIdle: false, enabled: true, createdAt: now, updatedAt: now },
      { id: 's2', title: 'Other', prompt: 'go', cron: '0 1 * * *', timeZone: 'UTC', projectId: 'project-unused', newConversation: true, archiveWhenIdle: false, enabled: true, createdAt: now, updatedAt: now },
    ],
    coordination: { plans: [], entries: [], releases: [] },
    createdAt: now, updatedAt: now,
  };
}

const sizing = (sessions: Record<string, number> = {}, bundles: Record<string, number> = {}): TransferSizing => ({ sessionBytes: id => sessions[id], bundleBytes: id => bundles[id] });

describe('tasksOfSelection', () => {
  it('returns only the tasks of boards selected with tasks, in Hub order', () => {
    const tasks = tasksOfSelection(hub(), [{ boardId: 'b2', level: 'tasks' }, { boardId: 'b1', level: 'tasks' }, { boardId: 'b3', level: 'config' }]);
    expect(tasks.map(item => item.id)).toEqual(['t1', 't2', 't3']);
  });

  it('returns nothing for a configuration-only selection', () => {
    expect(tasksOfSelection(hub(), [{ boardId: 'b1', level: 'config' }])).toEqual([]);
  });
});

describe('neededProjects', () => {
  it('names each project once by its identity, preferring the published key', () => {
    const state = hub();
    const tasks = tasksOfSelection(state, [{ boardId: 'b1', level: 'tasks' }, { boardId: 'b2', level: 'tasks' }]);
    expect(neededProjects(state, tasks)).toEqual([
      { projectId: 'project-api', key: 'api', name: 'API', defaultBranch: 'main', isGit: true },
      { projectId: 'project-docs', key: 'shared-docs', name: 'Docs', defaultBranch: null, isGit: false },
    ]);
  });

  it('leaves out a project no selected task uses', () => {
    const state = hub();
    expect(neededProjects(state, tasksOfSelection(state, [{ boardId: 'b2', level: 'tasks' }])).map(item => item.key)).toEqual(['shared-docs']);
  });

  it('finds the schedules of those projects only', () => {
    expect(schedulesOfProjects(hub(), ['project-api']).map(item => item.id)).toEqual(['s1']);
    expect(schedulesOfProjects(hub(), new Set(['project-unused'])).map(item => item.id)).toEqual(['s2']);
  });

  it('reads the notes of one task', () => {
    expect(notesOfTask(hub(), 't1').map(item => item.id)).toEqual(['n1', 'n2']);
  });
});

describe('planOmissions', () => {
  it('carries a plan whose board and members are all selected with tasks', () => {
    const state = hub();
    state.coordination = {
      plans: [plan('p1', 'b1', 't1', ['t1', 't2'])],
      entries: [{ entryId: 'e1', taskId: 't2', columnId: 'backlog', stageIdentity: 'x', enteredAt: 'a', at: now }, { entryId: 'e2', taskId: 't4', columnId: 'backlog', stageIdentity: 'x', enteredAt: 'a', at: now }],
      releases: [{ id: 'r1', planId: 'p1', gateId: 'g', planRevision: 1, taskId: 't2', columnId: 'backlog', stageIdentity: 'x', paragraph: 'go', outcome: 'confirmed', at: now }],
    };
    const result = planOmissions(state, [{ boardId: 'b1', level: 'tasks' }, { boardId: 'b2', level: 'tasks' }]);
    expect(result.carried).toEqual(['p1']);
    expect(result.omitted).toEqual([]);
    expect(result.entries.map(item => item.entryId)).toEqual(['e1']);
    expect(result.releases.map(item => item.id)).toEqual(['r1']);
  });

  it('omits a plan with a member on a configuration-only board and names that board', () => {
    const state = hub();
    state.coordination = { plans: [plan('p1', 'b1', 't1', ['t1', 't2'])], entries: [{ entryId: 'e1', taskId: 't2', columnId: 'backlog', stageIdentity: 'x', enteredAt: 'a', at: now }], releases: [{ id: 'r1', planId: 'p1', gateId: 'g', planRevision: 1, taskId: 't2', columnId: 'backlog', stageIdentity: 'x', paragraph: 'go', outcome: 'confirmed', at: now }] };
    const result = planOmissions(state, [{ boardId: 'b1', level: 'tasks' }, { boardId: 'b2', level: 'config' }]);
    expect(result.carried).toEqual([]);
    expect(result.omitted).toEqual([{ planId: 'p1', ownerTitle: 'Task t1', missingBoardName: 'Research' }]);
    expect(result.entries).toEqual([]);
    expect(result.releases).toEqual([]);
  });

  it('omits a plan whose own board is not selected, or only selected as configuration', () => {
    const state = hub();
    state.coordination = { plans: [plan('p1', 'b1', 't1', ['t1'])], entries: [], releases: [] };
    expect(planOmissions(state, [{ boardId: 'b2', level: 'tasks' }]).omitted).toEqual([{ planId: 'p1', ownerTitle: 'Task t1', missingBoardName: 'Delivery' }]);
    expect(planOmissions(state, [{ boardId: 'b1', level: 'config' }]).omitted[0]?.missingBoardName).toBe('Delivery');
  });

  it('decides each plan on its own and keeps releases only with their carried plan', () => {
    const state = hub();
    state.coordination = {
      plans: [plan('p1', 'b1', 't1', ['t1', 't3']), plan('p2', 'b1', 't3', ['t3', 't4'])],
      entries: [],
      releases: [
        { id: 'r1', planId: 'p1', gateId: 'g', planRevision: 1, taskId: 't3', columnId: 'backlog', stageIdentity: 'x', paragraph: 'a', outcome: 'pending', at: now },
        { id: 'r2', planId: 'p2', gateId: 'g', planRevision: 1, taskId: 't4', columnId: 'backlog', stageIdentity: 'x', paragraph: 'b', outcome: 'pending', at: now },
      ],
    };
    const result = planOmissions(state, [{ boardId: 'b1', level: 'tasks' }, { boardId: 'b3', level: 'config' }]);
    expect(result.carried).toEqual(['p1']);
    expect(result.omitted).toEqual([{ planId: 'p2', ownerTitle: 'Task t3', missingBoardName: 'Ops' }]);
    expect(result.releases.map(item => item.id)).toEqual(['r1']);
  });

  it('carries nothing from a Hub without coordination', () => {
    const state = hub();
    delete state.coordination;
    expect(planOmissions(state, [{ boardId: 'b1', level: 'tasks' }])).toMatchObject({ carried: [], omitted: [], entries: [], releases: [] });
  });
});

describe('estimateTransfer', () => {
  const selection = [{ boardId: 'b1', level: 'tasks' as const }, { boardId: 'b3', level: 'config' as const }];

  it('sums every category for the selected tasks', () => {
    const state = hub();
    state.tasks[0] = task('t1', 'b1', { sessionIds: ['s-a', 's-b'], closedSessionIds: ['s-b'], attachments: [{ id: 'a1', name: 'x', bytes: 1000, origin: 'upload' }, { id: 'a2', name: 'y', bytes: 24, origin: 'path' }] });
    const result = estimateTransfer({ hub: state, boards: selection, categories: ALL_TRANSFER_CATEGORIES, sizing: sizing({ 's-a': 100, 's-b': 50, other: 9999 }, { t1: 700, t3: 300, t4: 5000 }) });
    expect(result.conversations).toBe(150);
    expect(result.attachments).toBe(1024);
    expect(result.code).toBe(1000);
    expect(result.tasks).toBe(Buffer.byteLength(JSON.stringify({ task: state.tasks[0], notes: [state.notes[0], state.notes[1]] }), 'utf8') + Buffer.byteLength(JSON.stringify({ task: state.tasks[2], notes: [] }), 'utf8'));
    expect(result.configuration).toBeGreaterThan(Buffer.byteLength(yaml) * 2);
  });

  it('counts a category switched off as zero and leaves the others alone', () => {
    const state = hub();
    state.tasks[0] = task('t1', 'b1', { sessionIds: ['s-a'], attachments: [{ id: 'a1', name: 'x', bytes: 1000, origin: 'upload' }] });
    const sizes = sizing({ 's-a': 100 }, { t1: 700 });
    const all = estimateTransfer({ hub: state, boards: selection, categories: ALL_TRANSFER_CATEGORIES, sizing: sizes });
    const off = estimateTransfer({ hub: state, boards: selection, categories: { conversations: false, attachments: false, code: false }, sizing: sizes });
    expect(off).toEqual({ configuration: all.configuration, tasks: all.tasks, conversations: 0, attachments: 0, code: 0 });
    expect(estimateTransfer({ hub: state, boards: selection, categories: { conversations: true, attachments: false, code: true }, sizing: sizes })).toMatchObject({ conversations: 100, attachments: 0, code: 700 });
  });

  it('counts a configuration-only board as configuration and nothing else', () => {
    const state = hub();
    state.tasks[0] = task('t1', 'b1', { sessionIds: ['s-a'], attachments: [{ id: 'a1', name: 'x', bytes: 1000, origin: 'upload' }] });
    const result = estimateTransfer({ hub: state, boards: [{ boardId: 'b1', level: 'config' }], categories: ALL_TRANSFER_CATEGORIES, sizing: sizing({ 's-a': 100 }, { t1: 700 }) });
    expect(result).toMatchObject({ tasks: 0, conversations: 0, attachments: 0, code: 0 });
    expect(result.configuration).toBeGreaterThan(0);
  });

  it('treats a missing size as zero and uses the supplied conversation list', () => {
    const state = hub();
    state.tasks[0] = task('t1', 'b1', { sessionIds: ['s-a'] });
    const result = estimateTransfer({ hub: state, boards: selection, categories: ALL_TRANSFER_CATEGORIES, sizing: { sessionBytes: id => (id === 'sub' ? 40 : undefined), bundleBytes: () => undefined, sessionIdsOf: item => (item.id === 't1' ? ['s-a', 'sub'] : []) } });
    expect(result.conversations).toBe(40);
    expect(result.code).toBe(0);
  });

  it('adds the revision log, projects, schedules, and carried plans to configuration only with tasks', () => {
    const state = hub();
    const base = estimateTransfer({ hub: state, boards: [{ boardId: 'b1', level: 'tasks' }], categories: ALL_TRANSFER_CATEGORIES, sizing: sizing() }).configuration;
    state.coordination = { plans: [plan('p1', 'b1', 't1', ['t1', 't3'])], entries: [], releases: [] };
    const withPlan = estimateTransfer({ hub: state, boards: [{ boardId: 'b1', level: 'tasks' }], categories: ALL_TRANSFER_CATEGORIES, sizing: sizing() }).configuration;
    expect(withPlan).toBeGreaterThan(base);
    const withLog = estimateTransfer({ hub: state, boards: [{ boardId: 'b1', level: 'tasks' }], categories: ALL_TRANSFER_CATEGORIES, sizing: { ...sizing(), revisionBytes: () => 500 } }).configuration;
    expect(withLog).toBe(withPlan + 500);
    const configOnly = estimateTransfer({ hub: state, boards: [{ boardId: 'b1', level: 'config' }], categories: ALL_TRANSFER_CATEGORIES, sizing: { ...sizing(), revisionBytes: () => 500 } }).configuration;
    expect(configOnly).toBeLessThan(base);
  });
});
