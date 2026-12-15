import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScriptedCapture, ScriptedDefinition } from '../../src/shared/scripted.js';
import type { HubTask } from '../../src/shared/types.js';
import type { ScriptedRuntime } from '../../src/host/scripted/ports.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { ScriptedSurface } from '../../src/host/scripted-surface.js';
import { ScriptedSupervisor } from '../../src/host/scripted-supervisor.js';
import { ScriptedApprovalService } from '../../src/host/scripted-approval.js';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { fixture, taskWithConversation } from './helpers.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';
import { operationDeps, sampleHub, MemoryHubStorage } from '../domain/hub-helpers.js';

const at = '2026-01-01T00:00:00.000Z';
const definition: ScriptedDefinition = { language: 'typescript', code: 'return { exit: "passed", message: "ok" }', directory: 'task', exits: { passed: 'review' } };

function workflowYaml(): string {
  return ['name: Flow', 'initial_column: wait', 'columns:', '  - id: wait', '    label: Wait', '    scripted: ' + JSON.stringify(definition), '  - id: review', '    label: Review', ''].join('\n');
}

function captureOf(sourceRef: string, fingerprint: string): ScriptedCapture {
  return { sourceRef, fingerprint, language: 'typescript', directory: 'task', executionDirectory: '/repo/app', source: { kind: 'inline' }, env: [], params: [], exits: { passed: { columnId: 'review', stageIdentity: 'review-key' } } };
}

function scriptedTask(id: string, position: number, phase: 'stopped' | 'awaiting-trust' | 'active', sourceRef: string, fingerprint: string): HubTask {
  const entryId = 'entry-' + id;
  return {
    id, boardId: 'board', projectId: 'project', title: id, description: '', columnId: 'wait', position,
    sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo/app', worktree: null, operation: null,
    createdAt: at, updatedAt: at,
    stageEntry: { id: entryId, columnId: 'wait', stageIdentity: 'wait-key', enteredAt: at },
    scripted: {
      entryId, executionId: 'exec-' + id, stageIdentity: 'wait-key', definition: structuredClone(definition),
      phase, startedAt: at, attempt: 1, restartCount: 0,
      ...(phase === 'active' ? {} : { capture: captureOf(sourceRef, fingerprint) }),
    },
  };
}

const repositories: HubRepository[] = [];
afterEach(async () => { for (const repository of repositories.splice(0)) await repository.close(); });

async function scriptedRepository() {
  const storage = new MemoryHubStorage();
  storage.hubs.set('hub', sampleHub());
  const hubs = await HubRepository.open(storage, operationDeps());
  repositories.push(hubs);
  const store = hubs.hub('hub');
  await store.saveBoardWorkflow('board', workflowYaml());
  const stopped = scriptedTask('stopped-task', 0, 'stopped', 'blob-stopped', 'fp-stopped');
  const waiting = scriptedTask('waiting-task', 1, 'awaiting-trust', 'blob-waiting', 'fp-waiting');
  const surfaceTask = scriptedTask('surface-task', 2, 'active', 'blob-surface', 'fp-surface');
  surfaceTask.scriptedHandoff = { id: 'handoff-1', entryId: 'entry-surface-task', executionId: 'exec-surface-task', fromColumnId: 'wait', columnId: 'wait', exit: 'passed', message: 'ok', at, acceptedAt: at, instruction: 'Deliver this.', sessionId: 'session-surface' };
  await store.transact(draft => { draft.tasks.push(stopped, waiting, surfaceTask); });
  freezeStoredState(hubs);
  return { hubs, store };
}

function fakeRuntime(): ScriptedRuntime {
  return { normalizeCapture: async (value: ScriptedCapture) => value } as unknown as ScriptedRuntime;
}

describe('read-only sweeps run over frozen stored state', () => {
  it('supervisor sync, wakeWaiting, and source references only read', async () => {
    const { hubs } = await scriptedRepository();
    const refs: string[] = [];
    let transacts = 0;
    const supervisor = new ScriptedSupervisor({
      locate: taskId => hubs.findTask(taskId),
      view: taskId => hubs.findTaskView(taskId),
      all: () => hubs.allTaskViews(),
      transact: async () => { transacts += 1; throw new Error('The sweep must not write.'); },
      capture: {
        capture: async () => { throw new Error('No capture expected.'); },
        load: async () => '',
        collectSources: async (referenced) => { refs.push(...referenced); },
      },
      runtime: { reclaim: async () => undefined, execute: async () => { throw new Error('No execution expected.'); } },
      trust: { isApproved: async () => false },
      variable: { resolve: async () => ({}) },
      route: async () => ({ status: 'held' }),
      canStart: () => false,
    });
    const revision = hubs.revision();
    supervisor.sync();
    supervisor.wakeWaiting({ boardId: 'board', stageIdentity: 'wait-key', fingerprint: 'fp-waiting' });
    await supervisor.collectSources();
    expect(supervisor.isRunning('waiting-task')).toBe(false);
    expect(transacts).toBe(0);
    expect(refs).toEqual(expect.arrayContaining(['blob-stopped', 'blob-waiting']));
    expect(hubs.revision()).toBe(revision);
    supervisor.dispose();
  });

  it('scripted surface dispatch only reads accepted handoffs', async () => {
    const { hubs } = await scriptedRepository();
    let writes = 0;
    const surface = new ScriptedSurface({
      all: () => hubs.allTaskViews(),
      revision: () => hubs.revision(),
      locate: taskId => hubs.findTask(taskId),
      supervisor: () => undefined,
      transact: async () => { writes += 1; throw new Error('The dispatch must not write.'); },
      ensureConversation: async () => { writes += 1; throw new Error('The dispatch must not create conversations.'); },
      admit: async () => { writes += 1; throw new Error('The dispatch must not admit context.'); },
      dispatchPending: () => undefined,
      live: () => true,
      closing: () => false,
    });
    const revision = hubs.revision();
    await surface.dispatch();
    expect(writes).toBe(0);
    expect(hubs.revision()).toBe(revision);
  });

  it('approval waiting and normalization sweeps only read', async () => {
    const { hubs } = await scriptedRepository();
    const runtime = fakeRuntime();
    let transacts = 0;
    const service = new ScriptedApprovalService({
      runtime: () => runtime,
      findBoard: boardId => hubs.findBoard(boardId),
      locate: taskId => hubs.findTask(taskId),
      all: () => hubs.allTaskViews(),
      transact: async () => { transacts += 1; throw new Error('The sweep must not write.'); },
      wake: () => undefined,
    });
    const internal = service as unknown as { normalizeWaiting(boardId: string, stageId: string, stageIdentity: string, fingerprint: string, runtime: ScriptedRuntime): Promise<void>; waiting(boardId: string, stageId: string, stageIdentity: string, fingerprint: string): number };
    const revision = hubs.revision();
    await internal.normalizeWaiting('board', 'wait', 'wait-key', 'other-fingerprint', runtime);
    expect(internal.waiting('board', 'wait', 'wait-key', 'fp-waiting')).toBe(1);
    expect(transacts).toBe(0);
    expect(hubs.revision()).toBe(revision);
  });

  it('workspace reconciliation reads the store views over frozen state', async () => {
    const f = await fixture();
    try {
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Workspace task', description: '' });
      expect(task.sessionIds).toHaveLength(1);
      const ensured = await f.workspaces.ensure(f.projectPath, { title: 'Web' });
      await f.store.setProjectWorkspace(f.project.id, ensured.workspace.id, ensured.owned);
      freezeStoredState(f.hubs);
      const coordinator = (f.app as unknown as { workspaceCoordinator?: { reconcile(): Promise<void> } }).workspaceCoordinator;
      expect(coordinator).toBeDefined();
      const revision = f.hubs.revision();
      await coordinator!.reconcile();
      expect(f.hubs.revision()).toBe(revision);
    } finally { await f.close(); }
  });

  it('scripted capture migration reads the task views over frozen state', async () => {
    const f = await fixture();
    try {
      await f.store.setWorkflow(workflowYaml());
      const task = await f.app.createTask({ projectId: f.project.id, title: 'Migrate capture', description: '' });
      await f.store.transact(draft => {
        const current = draft.tasks.find(value => value.id === task.id)!;
        current.scripted!.phase = 'awaiting-trust';
        current.scripted!.capture = captureOf('legacy-source', 'legacy-fingerprint');
      });
      f.app.attachScriptedRuntime(fakeRuntime());
      freezeStoredState(f.hubs);
      const revision = f.hubs.revision();
      await (f.app as unknown as { migrateScriptedCaptures(): Promise<void> }).migrateScriptedCaptures();
      expect(f.hubs.revision()).toBe(revision);
      expect(f.store.requireTask(task.id).scripted?.capture?.sourceRef).toBe('legacy-source');
    } finally { await f.close(); }
  });

  it('project relocation guards read the views over frozen state and complete', async () => {
    const f = await fixture();
    try {
      await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Relocated task', description: '' });
      f.probe.locations.set(f.projectPath, { kind: 'git', projectPath: f.projectPath, gitRootPath: f.root, defaultBranch: 'trunk' });
      freezeStoredState(f.hubs);
      await f.app.command({ type: 'project.relocate', project: { id: f.project.id, name: f.project.name, projectPath: f.projectPath, gitRootPath: f.root, defaultBranch: 'trunk' }, confirmed: true });
      await f.app.relocations.settle();
      expect(f.store.requireProject(f.project.id).gitRootPath).toBe(f.root);
    } finally { await f.close(); }
  });

  it('drainPending reads its waiting task view over frozen state without writing', async () => {
    const f = await fixture();
    try {
      await f.store.setWorkflow(['name: Flow', 'initial_column: wait', 'columns:', '  - id: wait', '    label: Wait', '  - id: review', '    label: Review', ''].join('\n'));
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Pending task', description: '' });
      await f.store.transact(draft => {
        const current = draft.tasks.find(value => value.id === task.id)!;
        current.pendingTransition = {
          id: 'pending-1', fromColumnId: 'wait', columnId: 'review', mode: 'move', status: 'waiting',
          worktreeRequest: { mode: 'new', path: join(f.root, 'pending-worktree'), branchName: 'pending-branch' },
        };
      });
      freezeStoredState(f.hubs);
      const revision = f.hubs.revision();
      await (f.app as unknown as { dispatchPending(): Promise<void> }).dispatchPending();
      expect(f.hubs.revision()).toBe(revision);
      expect(f.store.requireTask(task.id).pendingTransition?.status).toBe('waiting');
    } finally { await f.close(); }
  });

  it('finalizeDeferredStart reads its task view over frozen state', async () => {
    const f = await fixture();
    try {
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Deferred task', description: '' });
      const sessionId = task.sessionIds[0]!;
      await f.store.transact(draft => {
        const current = draft.tasks.find(value => value.id === task.id)!;
        current.deferredFirstStart = { planId: 'plan-1', mode: 'agent', columnId: current.columnId, enteredAt: 1, instruction: 'Start.', deliveryId: 'delivery-1', status: 'released', at };
        current.instructionPending = { columnId: current.columnId, enteredAt: 1 };
      });
      freezeStoredState(f.hubs);
      const revision = f.hubs.revision();
      await (f.app as unknown as { finalizeDeferredStart(taskId: string, deliveryId: string, outcome: { status: 'started' | 'failed'; sessionId?: string }): Promise<void> })
        .finalizeDeferredStart(task.id, 'delivery-1', { status: 'started', sessionId });
      const current = f.store.requireTask(task.id);
      expect(current.deferredFirstStart).toMatchObject({ status: 'started', sessionId });
      expect(current.instructionPending).toBeUndefined();
      expect(f.hubs.revision()).toBeGreaterThan(revision);
    } finally { await f.close(); }
  });

  it('assertExecutionContext reads its task view over frozen state', async () => {
    const f = await fixture();
    try {
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Context task', description: '' });
      freezeStoredState(f.hubs);
      const revision = f.hubs.revision();
      await expect(f.app.assertExecutionContext(task.sessionIds[0]!)).resolves.toBeUndefined();
      expect(f.hubs.revision()).toBe(revision);
    } finally { await f.close(); }
  });

  it('drives the timer-based turn-advance settle over frozen state', async () => {
    const errors: unknown[] = [];
    const f = await fixture({ report: error => { errors.push(error); } });
    try {
      await f.store.setWorkflow(['name: Auto flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '  - id: plan', '    label: Plan', '    on_enter_prompt: Plan it.', '  - id: done', '    label: Done', ''].join('\n'));
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Auto task', description: '' });
      await f.app.command({ type: 'task.autoMode', taskId: task.id, enabled: true });
      const sessionId = task.sessionIds[0]!;
      freezeStoredState(f.hubs);
      vi.useFakeTimers();
      try {
        f.app.observe(sessionId, { type: 'turn/end', seq: 1, data: { turn: 1, reason: { kind: 'completed' } } });
        await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 25);
      } finally { vi.useRealTimers(); }
      await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('plan');
      expect(errors).toEqual([]);
    } finally { await f.close(); }
  });
});

describe('conversation events do not copy Hub state', () => {
  it('reads task events from views without a Hub copy', async () => {
    const f = await fixture();
    try {
      const task = await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Event task', description: '' });
      const sessionId = task.sessionIds[0]!;
      const counter = countStructuredClones();
      try {
        f.app.observe(sessionId, { type: 'turn/start', seq: 1, data: { turn: 1 } });
      } finally { counter.restore(); }
      expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
    } finally { await f.close(); }
  });

  it('ignores an unrelated conversation without copying a Hub or publishing', async () => {
    const f = await fixture();
    try {
      const before = await f.app.snapshot();
      let publishes = 0;
      const off = f.app.subscribe(() => { publishes += 1; });
      const counter = countStructuredClones();
      try {
        f.app.observe('unrelated-session', { type: 'turn/start', seq: 1, data: { turn: 1 } });
      } finally { counter.restore(); }
      off();
      expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
      expect(publishes).toBe(0);
      const after = await f.app.snapshot();
      expect(after.sequence).toBe(before.sequence);
    } finally { await f.close(); }
  });

  it('survives an event burst across several task conversations over frozen state', async () => {
    const errors: unknown[] = [];
    const f = await fixture({ report: error => { errors.push(error); } });
    try {
      const tasks = [
        await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Burst A', description: '' }),
        await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Burst B', description: '' }),
        await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Burst C', description: '' }),
      ];
      freezeStoredState(f.hubs);
      const revision = f.hubs.revision();
      for (const task of tasks) {
        const sessionId = task.sessionIds[0]!;
        f.app.observe(sessionId, { type: 'turn/start', seq: 1, data: { turn: 1 } });
        f.app.observe(sessionId, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } });
      }
      expect(errors).toEqual([]);
      expect(f.hubs.revision()).toBe(revision);
      const snapshot = await f.app.snapshot();
      expect(snapshot.sequence).toBeGreaterThan(0);
      expect(snapshot.state.hubs[0]!.tasks).toHaveLength(3);
    } finally { await f.close(); }
  });
});
