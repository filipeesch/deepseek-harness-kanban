import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptedDefinition, ScriptedSummary } from '../../src/shared/scripted.js';
import type { HubTask } from '../../src/shared/types.js';
import type { LocatedTask, HubRepository } from '../../src/host/hub-repository.js';
import { ScriptedSurface } from '../../src/host/scripted-surface.js';
import { scriptedEqual } from '../../src/domain/scripted-definition.js';
import { fixture } from './helpers.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';

const at = '2026-01-01T00:00:00.000Z';
const definition: ScriptedDefinition = { language: 'typescript', code: 'return { exit: "passed", message: "ok" }', directory: 'task', exits: { passed: 'review' } };
const PAD = 'x'.repeat(10_000);
const TASKS = 150;

function workflowYaml(): string {
  return ['name: Flow', 'initial_column: wait', 'columns:', '  - id: wait', '    label: Wait', '    scripted: ' + JSON.stringify(definition), '  - id: review', '    label: Review', ''].join('\n');
}

function legacySummaries(tasks: readonly LocatedTask[], supervisorAvailable: boolean): Record<string, ScriptedSummary> {
  const result: Record<string, ScriptedSummary> = {};
  const unavailable = !supervisorAvailable;
  for (const { task, board } of tasks) {
    const value = task.scripted;
    if (!value || task.stageEntry?.id !== value.entryId) continue;
    const saved = board.workflow.columns.find(column => column.id === task.columnId)?.scripted;
    result[task.id] = {
      entryId: value.entryId, executionId: value.executionId, phase: unavailable ? 'failed' : value.phase,
      startedAt: value.startedAt, attempt: value.attempt, restartCount: value.restartCount,
      ...(value.parameters === undefined ? {} : { parameters: { ...value.parameters } }),
      ...(unavailable
        ? { error: { code: 'SCRIPTED_UNAVAILABLE', message: 'Mount the native filesystem, sandbox, shell, and function-body TypeScript capabilities to run scripted steps.' } }
        : value.error ? { error: value.error } : {}),
      ...(value.result === undefined ? {} : {
        exit: value.result.exit, message: value.result.message,
        ...(value.result.deliveryStatus === undefined ? {} : { deliveryStatus: value.result.deliveryStatus }),
      }),
      ...(value.hold === undefined ? {} : { hold: value.hold }),
      ...(value.capture === undefined ? {} : { fingerprint: value.capture.fingerprint }),
      savedVersionChanged: !saved || !scriptedEqual(saved, value.definition),
    };
  }
  return result;
}

function taskAt(index: number, projectId: string, boardId: string, effectiveCwd: string): HubTask {
  const id = 'task-' + index;
  const entryId = 'entry-' + index;
  const phases = ['capture-pending', 'awaiting-trust', 'active', 'stopping', 'stopped', 'result-ready', 'delivering', 'failed'] as const;
  const phase = phases[index % phases.length]!;
  return {
    id, boardId, projectId, title: 'Task ' + index, description: PAD + ' ' + index, columnId: 'wait', position: index,
    sessionIds: [], closedSessionIds: [], effectiveCwd, worktree: null, operation: null, createdAt: at, updatedAt: at,
    stageEntry: { id: entryId, columnId: 'wait', stageIdentity: 'wait-key', enteredAt: at },
    scripted: {
      entryId, executionId: 'exec-' + index, stageIdentity: 'wait-key', definition: structuredClone(definition),
      phase, startedAt: at, attempt: phase === 'capture-pending' ? 0 : 1, restartCount: 0,
      ...(phase === 'active' ? { parameters: { pipeline: 'ci-main' } } : {}),
      ...(phase === 'result-ready' ? { result: { id: 'result-' + index, exit: 'passed', message: 'ready', at, deliveryStatus: 'pending' } } : {}),
    },
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)]!;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function largeFixture() {
  const f = await fixture();
  cleanups.push(async () => { await f.close(); });
  await f.store.saveBoardWorkflow(f.board.id, workflowYaml());
  const tasks = Array.from({ length: TASKS }, (_, index) => taskAt(index, f.project.id, f.board.id, f.projectPath));
  await f.store.transact(draft => { draft.tasks.push(...tasks); });
  const hub = f.hubs.requireHub(f.hub.id);
  expect(hub.tasks).toHaveLength(TASKS);
  expect(JSON.stringify(hub).length).toBeGreaterThan(1_400_000);
  return f;
}

describe('snapshot clone cost guard', () => {
  it('performs zero clones for scripted summaries over a 150-task frozen fixture', async () => {
    const f = await largeFixture();
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const state = { available: true };
      const surface = new ScriptedSurface({
        all: () => f.hubs.allTaskViews(),
        revision: () => f.hubs.revision(),
        locate: taskId => f.hubs.findTask(taskId),
        supervisor: () => state.available ? { reconcile() {} } : undefined,
        transact: async () => undefined,
        ensureConversation: async () => 'session-1',
        admit: async () => undefined,
        dispatchPending: () => undefined,
        live: () => false,
        closing: () => false,
      });
      const counter = countStructuredClones();
      let actual: Record<string, ScriptedSummary>;
      try { actual = surface.summaries(); } finally { counter.restore(); }
      expect(counter.count()).toBe(0);
      expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
      expect(Object.keys(actual)).toHaveLength(TASKS);
      const expected = legacySummaries(f.hubs.allTasks(), true);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    } finally { unfreeze(); }
  });

  it('serves the new Hub and task views over a 150-task frozen Hub without any copy', async () => {
    const f = await largeFixture();
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const stored = f.hubs.requireHub(f.hub.id);
      const counter = countStructuredClones();
      let views: readonly Readonly<typeof stored>[];
      let byId: Readonly<typeof stored> | undefined;
      let tasks: ReturnType<typeof f.hubs.allTaskViews>;
      let one: ReturnType<typeof f.hubs.findTaskView>;
      try {
        views = f.hubs.hubViews();
        byId = f.hubs.viewHub(f.hub.id);
        tasks = f.hubs.allTaskViews();
        one = f.hubs.findTaskView(stored.tasks[0]!.id);
      } finally { counter.restore(); }
      expect(counter.count()).toBe(0);
      expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
      expect(views[0]).toBe(stored);
      expect(byId).toBe(stored);
      expect(tasks).toHaveLength(TASKS);
      expect(one?.task).toBe(stored.tasks[0]);
    } finally { unfreeze(); }
  });

  it('snapshots a 150-task frozen Hub without per-task Hub copies and matches the previous content', async () => {
    const f = await largeFixture();
    const unfreeze = freezeStoredState(f.hubs);
    try {
      // Warm the assembly path once, then measure steady-state publication cost.
      await f.app.snapshot();
      const allViewsTimes: number[] = [];
      for (let index = 0; index < 11; index += 1) {
        const started = performance.now();
        const views = f.hubs.allTaskViews();
        allViewsTimes.push(performance.now() - started);
        expect(views).toHaveLength(TASKS);
      }
      const snapshotTimes: number[] = [];
      let published: Awaited<ReturnType<typeof f.app.snapshot>> | undefined;
      for (let index = 0; index < 11; index += 1) {
        const started = performance.now();
        published = await f.app.snapshot();
        snapshotTimes.push(performance.now() - started);
      }
      expect(median(allViewsTimes)).toBeLessThanOrEqual(5);
      expect(median(snapshotTimes)).toBeLessThanOrEqual(20);

      const counter = countStructuredClones();
      let fresh: Awaited<ReturnType<typeof f.app.snapshot>>;
      try { fresh = await f.app.snapshot(); } finally { counter.restore(); }
      const hubClones = counter.calls.filter(call => isHubClone(call.value)).length;
      // One copy produces the published state; the scripted-summary path adds none per task.
      expect(hubClones).toBeLessThanOrEqual(1);
      expect(fresh.scripted).toEqual(published?.scripted);
      expect(JSON.stringify(fresh.scripted)).toBe(JSON.stringify(legacySummaries(f.hubs.allTasks(), false)));
      expect(fresh.state.hubs).toHaveLength(1);
      expect(fresh.state.hubs[0]!.tasks).toHaveLength(TASKS);
      expect(fresh.state.hubs[0]!.tasks.every(task => task.scripted === undefined)).toBe(true);
      const stored = f.hubs.snapshot().hubs;
      for (const hub of stored) for (const task of hub.tasks) delete task.scripted;
      expect(fresh.state.hubs).toEqual(stored);
    } finally { unfreeze(); }
  });
});
