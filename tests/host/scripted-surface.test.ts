import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptedDefinition, ScriptedPhase, ScriptedSummary } from '../../src/shared/scripted.js';
import type { Board, HubTask } from '../../src/shared/types.js';
import { HubRepository, type LocatedTask } from '../../src/host/hub-repository.js';
import { ScriptedSurface } from '../../src/host/scripted-surface.js';
import { scriptedEqual } from '../../src/domain/scripted-definition.js';
import { operationDeps, sampleHub, MemoryHubStorage } from '../domain/hub-helpers.js';

const at = '2026-01-01T00:00:00.000Z';
const definition: ScriptedDefinition = { language: 'typescript', code: 'return { exit: "passed", message: "ok" }', directory: 'task', exits: { passed: 'review' } };

function workflowYaml(scripted: ScriptedDefinition = definition): string {
  return ['name: Flow', 'initial_column: wait', 'columns:', '  - id: wait', '    label: Wait', '    scripted: ' + JSON.stringify(scripted), '  - id: review', '    label: Review', ''].join('\n');
}

/** The previous implementation, fed with detached copies, used as the parity oracle. */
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

function taskOf(id: string, position: number, phase: ScriptedPhase, extra: Partial<NonNullable<HubTask['scripted']>> = {}, overrides: Partial<HubTask> = {}): HubTask {
  const entryId = 'entry-' + id;
  return {
    id, boardId: 'board', projectId: 'project', title: 'Task ' + id, description: '', columnId: 'wait', position,
    sessionIds: [], closedSessionIds: [], effectiveCwd: '/repo/app', worktree: null, operation: null,
    createdAt: at, updatedAt: at,
    stageEntry: { id: entryId, columnId: 'wait', stageIdentity: 'wait-key', enteredAt: at },
    scripted: {
      entryId, executionId: 'exec-' + id, stageIdentity: 'wait-key', definition: structuredClone(definition),
      phase, startedAt: at, attempt: phase === 'capture-pending' ? 0 : 1, restartCount: phase === 'failed' ? 1 : 0,
      ...extra,
    },
    ...overrides,
  };
}

async function fixture() {
  const storage = new MemoryHubStorage();
  storage.hubs.set('hub', sampleHub());
  const hubs = await HubRepository.open(storage, operationDeps());
  const repositories = [hubs];
  const store = hubs.hub('hub');
  await store.saveBoardWorkflow('board', workflowYaml());
  const board = hubs.requireHub('hub').boards[0]! as Board;
  const changedDefinition: ScriptedDefinition = { ...definition, code: 'return { exit: "passed", message: "changed" }' };
  const capture = { sourceRef: 'source', fingerprint: 'fp-1', language: 'typescript' as const, directory: 'task' as const, executionDirectory: '/repo/app', source: { kind: 'inline' as const }, env: [], params: [], exits: { passed: { columnId: 'review', stageIdentity: 'review-key' } } };
  const tasks: HubTask[] = [
    taskOf('capture-pending', 0, 'capture-pending'),
    taskOf('awaiting-trust', 1, 'awaiting-trust', { capture }),
    taskOf('active', 2, 'active', { parameters: { pipeline: 'ci-main' } }),
    taskOf('stopping', 3, 'stopping'),
    taskOf('stopped', 4, 'stopped', { result: { id: 'result-stopped', exit: 'passed', message: 'stopped result', at, deliveryStatus: 'accepted' } }),
    taskOf('result-ready', 5, 'result-ready', { result: { id: 'result-ready', exit: 'passed', message: 'ready result', at, deliveryStatus: 'pending' }, hold: { code: 'background-work', at, background: [{ kind: 'job', id: 'job-1', label: 'Build' }] } }),
    taskOf('delivering', 6, 'delivering', { result: { id: 'result-delivering', exit: 'failed', message: 'failed result', at, deliveryStatus: 'pending' }, error: { code: 'SCRIPTED_EXECUTION_FAILED', message: 'failed' } }),
    taskOf('failed', 7, 'failed', { error: { code: 'PARAMETERS_REQUIRED', message: 'Missing required parameter: pipeline', details: { nested: { value: 'original' } } } }),
    taskOf('version-changed', 8, 'active', { definition: structuredClone(changedDefinition) }),
    taskOf('orphan', 9, 'active', { entryId: 'old-entry' }),
  ];
  await store.transact(draft => { draft.tasks.push(...tasks); });
  expect(board.workflow.columns.find(column => column.id === 'wait')).toBeDefined();
  return { hubs, store, repositories, board };
}

function surfaceOf(hubs: HubRepository, state: { available: boolean }) {
  let allCalls = 0;
  const surface = new ScriptedSurface({
    all: () => { allCalls += 1; return hubs.allTaskViews(); },
    revision: () => hubs.revision(),
    locate: taskId => hubs.findTask(taskId),
    supervisor: () => state.available ? { reconcile() {} } : undefined,
    transact: async () => undefined,
    ensureConversation: async () => 'session-1',
    admit: async () => undefined,
    dispatchPending: () => undefined,
    live: () => false,
    closing: () => false,
  });
  return { surface, allCalls: () => allCalls };
}

const openRepositories: HubRepository[] = [];
afterEach(async () => { for (const repository of openRepositories.splice(0)) await repository.close(); });

describe('ScriptedSurface summaries from read-only views', () => {
  it('matches the previous implementation byte for byte for every phase, hold, capture, and availability', async () => {
    const { hubs } = await fixture();
    openRepositories.push(hubs);
    const state = { available: true };
    const { surface } = surfaceOf(hubs, state);
    for (const available of [true, false, true]) {
      state.available = available;
      const actual = surface.summaries();
      const expected = legacySummaries(hubs.allTasks(), available);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    }
  });

  it('reuses the cached summaries while nothing changed', async () => {
    const { hubs } = await fixture();
    openRepositories.push(hubs);
    const state = { available: true };
    const { surface, allCalls } = surfaceOf(hubs, state);
    const first = surface.summaries();
    expect(allCalls()).toBe(1);
    expect(surface.summaries()).toBe(first);
    expect(allCalls()).toBe(1);
    const second = surface.summaries();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(allCalls()).toBe(1);
  });

  it('invalidates on task scripted, stage entry, column, saved stage, and supervisor changes', async () => {
    const { hubs, store } = await fixture();
    openRepositories.push(hubs);
    const state = { available: true };
    const { surface } = surfaceOf(hubs, state);
    const check = () => expect(JSON.stringify(surface.summaries())).toBe(JSON.stringify(legacySummaries(hubs.allTasks(), state.available)));

    check();
    await store.transact(draft => {
      const task = draft.tasks.find(value => value.id === 'active')!;
      task.scripted!.phase = 'failed';
      task.scripted!.error = { code: 'CHANGED', message: 'changed' };
    });
    expect(surface.summaries()['active']).toMatchObject({ phase: 'failed', error: { code: 'CHANGED' } });
    check();

    await store.transact(draft => {
      const task = draft.tasks.find(value => value.id === 'awaiting-trust')!;
      task.stageEntry!.id = 'entry-replaced';
    });
    expect(surface.summaries()['awaiting-trust']).toBeUndefined();
    check();

    await store.transact(draft => {
      const task = draft.tasks.find(value => value.id === 'stopping')!;
      task.columnId = 'review';
    });
    expect(surface.summaries()['stopping']?.savedVersionChanged).toBe(true);
    check();

    const changedDefinition: ScriptedDefinition = { ...definition, code: 'return { exit: "passed", message: "saved edit" }' };
    await store.saveBoardWorkflow('board', workflowYaml(changedDefinition));
    expect(surface.summaries()['active']?.savedVersionChanged).toBe(true);
    check();

    state.available = false;
    expect(surface.summaries()['active']).toMatchObject({ phase: 'failed', error: { code: 'SCRIPTED_UNAVAILABLE' } });
    check();
    state.available = true;
    expect(surface.summaries()['active']?.error).toEqual({ code: 'CHANGED', message: 'changed' });
    check();
  });

  it('does not alias stored error or hold through cached summaries', async () => {
    const { hubs, store } = await fixture();
    openRepositories.push(hubs);
    const state = { available: true };
    const { surface } = surfaceOf(hubs, state);
    const first = surface.summaries();
    const failed = first['failed']!;
    failed.error!.code = 'MUTATED';
    (failed.error!.details as { nested: { value: string } }).nested.value = 'MUTATED';
    const held = first['result-ready']!;
    held.hold!.code = 'pending-transition';
    held.hold!.background![0]!.label = 'MUTATED';

    const stored = hubs.requireHub('hub');
    expect(stored.tasks.find(task => task.id === 'failed')?.scripted?.error).toEqual({
      code: 'PARAMETERS_REQUIRED', message: 'Missing required parameter: pipeline', details: { nested: { value: 'original' } },
    });
    expect(stored.tasks.find(task => task.id === 'result-ready')?.scripted?.hold).toMatchObject({
      code: 'background-work', background: [{ kind: 'job', id: 'job-1', label: 'Build' }],
    });

    // A recompute after an unrelated commit reads the untouched stored values.
    await store.editTask('active', { title: 'Unrelated title edit' });
    const next = surface.summaries();
    expect(next['failed']!.error).toEqual({
      code: 'PARAMETERS_REQUIRED', message: 'Missing required parameter: pipeline', details: { nested: { value: 'original' } },
    });
    expect(next['result-ready']!.hold).toMatchObject({
      code: 'background-work', background: [{ kind: 'job', id: 'job-1', label: 'Build' }],
    });
    expect(JSON.stringify(next)).toBe(JSON.stringify(legacySummaries(hubs.allTasks(), true)));
  });

  it('recomputes after an unrelated commit without returning stale data', async () => {
    const { hubs, store } = await fixture();
    openRepositories.push(hubs);
    const state = { available: true };
    const { surface, allCalls } = surfaceOf(hubs, state);
    const before = surface.summaries();
    expect(allCalls()).toBe(1);
    await store.editTask('active', { title: 'Unrelated title edit' });
    const after = surface.summaries();
    expect(after).toEqual(before);
    expect(after).not.toBe(before);
    expect(allCalls()).toBe(2);
    expect(JSON.stringify(after)).toBe(JSON.stringify(legacySummaries(hubs.allTasks(), true)));

    const secondHub = await hubs.createHub('Other');
    await hubs.hub(secondHub.id).addBoard('Other board');
    const afterOtherHub = surface.summaries();
    expect(afterOtherHub).not.toBe(after);
    expect(afterOtherHub).toEqual(after);
    expect(JSON.stringify(afterOtherHub)).toBe(JSON.stringify(legacySummaries(hubs.allTasks(), true)));
  });
});
