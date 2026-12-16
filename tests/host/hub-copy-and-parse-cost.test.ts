import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptedDefinition } from '../../src/shared/scripted.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { fixture, MemoryHubStorage } from './helpers.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { TaskLocator, RepositoryWorktreeStore } from '../../src/host/task-locator.js';
import { sampleHub, operationDeps } from '../domain/hub-helpers.js';
import { openKanbanStorage } from '../../src/host/storage.js';
import { fakeKanbanStorage } from './fake-kanban-storage.js';
import { HubSharingService } from '../../src/host/sharing/service.js';
import { emptyRecord } from '../../src/host/sharing/state.js';
import { productToolDefinitions } from '../../src/host/tools.js';
import { admitStageInstruction, type StageInstructionDeps } from '../../src/host/stage-instruction.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';

/**
 * Guards for the copy cost of task lookups, snapshot assembly, and Hub writes. They count
 * structuredClone calls over a 150-task Hub and never read the clock: the verdict depends
 * on counts only, so a loaded machine cannot change it.
 */
const at = '2026-01-01T00:00:00.000Z';
const TASKS = 150;
const PAD = 'x'.repeat(10_000);
const definition: ScriptedDefinition = { language: 'typescript', code: 'return { exit: "passed", message: "ok" }', directory: 'task', exits: { passed: 'review' } };
const yaml = ['name: Flow', 'initial_column: wait', 'columns:', '  - id: wait', '    label: Wait', '    scripted: ' + JSON.stringify(definition), '  - id: review', '    label: Review', ''].join('\n');

/** A clone of any stored record a lookup could copy: a Hub, a board, a project, or a task. */
function isStoredRecord(value: unknown): boolean {
  if (isHubClone(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return ('workflowYaml' in record && 'workflow' in record) || 'projectPath' in record || ('columnId' in record && 'sessionIds' in record);
}

function taskAt(index: number, projectId: string, boardId: string, cwd: string): HubTask {
  return {
    id: 'task-' + index, boardId, projectId, title: 'Task ' + index, description: PAD + ' ' + index, columnId: 'wait', position: index,
    sessionIds: [], closedSessionIds: [], effectiveCwd: cwd, worktree: null, operation: null, createdAt: at, updatedAt: at,
    stageEntry: { id: 'entry-' + index, columnId: 'wait', stageIdentity: 'wait-key', enteredAt: at },
    scripted: { entryId: 'entry-' + index, executionId: 'exec-' + index, stageIdentity: 'wait-key', definition: structuredClone(definition), phase: 'active', startedAt: at, attempt: 1, restartCount: 0 },
  } as unknown as HubTask;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function largeFixture() {
  const f = await fixture();
  cleanups.push(async () => { await f.close(); });
  await f.store.saveBoardWorkflow(f.board.id, yaml);
  for (let index = 0; index < 5; index += 1) await f.store.addBoard('Extra ' + index);
  await f.store.transact(draft => { draft.tasks.push(...Array.from({ length: TASKS }, (_, index) => taskAt(index, f.project.id, f.board.id, f.projectPath))); });
  expect(f.hubs.requireHub(f.hub.id).tasks).toHaveLength(TASKS);
  return f;
}

/** Run one operation and report how many stored records it copied. */
async function recordCopies(run: () => unknown | Promise<unknown>): Promise<{ records: number; hubs: number }> {
  const counter = countStructuredClones();
  try { await run(); } finally { counter.restore(); }
  return { records: counter.calls.filter(call => isStoredRecord(call.value)).length, hubs: counter.calls.filter(call => isHubClone(call.value)).length };
}

describe('task lookups that only read', () => {
  it('derives the worktree default without copying a Hub, board, project, or task', async () => {
    const f = await largeFixture();
    const expected = await f.app.worktreeDefault('task-3');
    const unfreeze = freezeStoredState(f.hubs);
    try {
      let derived: Awaited<ReturnType<typeof f.app.worktreeDefault>> | undefined;
      const copies = await recordCopies(async () => { derived = await f.app.worktreeDefault('task-3'); });
      expect(copies).toEqual({ records: 0, hubs: 0 });
      expect(derived).toEqual(expected);
    } finally { unfreeze(); }
  });

  it('reads and opens a transaction through the worktree store with only the transaction working copy', async () => {
    const f = await largeFixture();
    const store = new RepositoryWorktreeStore(f.hubs);
    // The in-memory test storage copies what it saves; the production adapter does not.
    f.storage.saveHub = async value => { f.storage.hubs.set(value.id, value); };
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const located = await recordCopies(() => { const value = store.locate('task-4'); expect(value.task.id).toBe('task-4'); });
      expect(located).toEqual({ records: 0, hubs: 0 });
      expect(await recordCopies(() => store.worktreeBasePath())).toEqual({ records: 0, hubs: 0 });
      // The transaction copies the Hub once for its own draft and once to persist it.
      const written = await recordCopies(() => store.transactTask('task-4', draft => { draft.tasks.find(value => value.id === 'task-4')!.title = 'Renamed'; }));
      expect(written.hubs).toBe(2);
    } finally { unfreeze(); }
    expect(f.hubs.requireTask('task-4').task.title).toBe('Renamed');
  });

  it('keeps the detached copy where the caller mutates or keeps the card', async () => {
    const f = await largeFixture();
    const locator = new TaskLocator(f.hubs);
    const copy = locator.byTask('task-5')!;
    copy.task.title = 'Changed in the copy';
    copy.hub.name = 'Changed in the copy';
    expect(f.hubs.requireTask('task-5').task.title).toBe('Task 5');
    expect(f.hubs.requireHub(f.hub.id).name).not.toBe('Changed in the copy');
  });
});

describe('app paths that read a card and then write through a transaction', () => {
  it('resolves the card without a copy and writes with only the transaction copy and the persisted one', async () => {
    const f = await largeFixture();
    f.storage.saveHub = async value => { f.storage.hubs.set(value.id, value); };
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const copies = await recordCopies(async () => {
        await f.app.retireInstructionEntry('task-7', 'entry-7');
        await f.app.finalizeHeldMessages('task-7', []);
      });
      expect(copies).toEqual({ records: expect.any(Number), hubs: 2 });
    } finally { unfreeze(); }
  });
});

describe('snapshot assembly', () => {
  it('copies no Hub, publishes no scripted control, and leaves the stored tasks untouched', async () => {
    const f = await largeFixture();
    await f.app.snapshot();
    await f.store.transact(draft => { draft.tasks[0]!.title = 'Changed'; });
    const unfreeze = freezeStoredState(f.hubs);
    try {
      let published: Awaited<ReturnType<typeof f.app.snapshot>> | undefined;
      const copies = await recordCopies(async () => { published = await f.app.snapshot(); });
      expect(copies.hubs).toBe(0);
      expect(published!.state.hubs[0]!.tasks).toHaveLength(TASKS);
      expect(published!.state.hubs[0]!.tasks.every(task => task.scripted === undefined)).toBe(true);
      expect(f.hubs.requireHub(f.hub.id).tasks.every(task => task.scripted !== undefined)).toBe(true);
      const expected = f.hubs.snapshot().hubs;
      for (const hub of expected) for (const task of hub.tasks) delete task.scripted;
      expect(published!.state.hubs).toEqual(expected);
    } finally { unfreeze(); }
  });
});

/** A storage that keeps the exact object it receives, so aliasing is observable. */
class AliasingStorage extends MemoryHubStorage {
  saved: HubState[] = [];
  override async saveHub(state: HubState) { this.saved.push(state); }
}

describe('Hub write', () => {
  it('copies the Hub once to persist it, besides the transaction working copy', async () => {
    const storage = new AliasingStorage();
    storage.hubs.set('hub', sampleHub());
    const hubs = await HubRepository.open(storage, operationDeps());
    cleanups.push(async () => { await hubs.close(); });
    storage.saved.length = 0;
    const copies = await recordCopies(() => hubs.hub('hub').transact(draft => { draft.name = 'Renamed'; }));
    expect(copies.hubs).toBe(2);
    expect(storage.saved).toHaveLength(1);
  });

  it('hands storage a record that later changes of the repository state cannot alter', async () => {
    const storage = new AliasingStorage();
    storage.hubs.set('hub', sampleHub());
    const hubs = await HubRepository.open(storage, operationDeps());
    cleanups.push(async () => { await hubs.close(); });
    await hubs.hub('hub').transact(draft => { draft.name = 'First'; });
    const saved = storage.saved.at(-1)!;
    expect(saved).not.toBe(hubs.requireHub('hub'));
    await hubs.hub('hub').transact(draft => { draft.name = 'Second'; });
    expect(saved.name).toBe('First');
    expect(storage.saved.at(-1)!.name).toBe('Second');
  });

  it('keeps the previous repository state when storage rejects the write', async () => {
    const storage = new MemoryHubStorage();
    storage.hubs.set('hub', sampleHub());
    const hubs = await HubRepository.open(storage, operationDeps());
    cleanups.push(async () => { await hubs.close(); });
    storage.failSave = true;
    await expect(hubs.hub('hub').transact(draft => { draft.name = 'Lost'; })).rejects.toThrow();
    expect(hubs.requireHub('hub').name).toBe('Hub');
  });
});

describe('storage adapter', () => {
  it('passes the record it receives to the storage domain without copying it', async () => {
    const fake = fakeKanbanStorage();
    fake.meta.initializedAt = at;
    const received: unknown[] = [];
    const facility = {
      async open(spec: { name: string }) {
        const domain = await fake.facility.open(spec) as { table?: (name: string) => { put: (key: string, value: unknown) => Promise<void> } };
        if (spec.name !== 'kanban_hubs' || domain.table === undefined) return domain;
        const table = domain.table.bind(domain);
        return { ...domain, table: (name: string) => { const inner = table(name); return { ...inner, put: async (_key: string, value: unknown) => { received.push(value); } }; } };
      },
    };
    const { storage, close } = await openKanbanStorage({ storageDomain: facility } as never);
    cleanups.push(close);
    const hub = sampleHub();
    const copies = await recordCopies(() => storage.saveHub(hub));
    expect(copies.hubs).toBe(0);
    expect(received).toEqual([hub]);
    expect(received[0]).toBe(hub);
  });
});

describe('guards for the other migrated read paths', () => {
  it('builds the sharing views of a 150-task Hub without a copy', async () => {
    const f = await largeFixture();
    const records = new Map<string, ReturnType<typeof emptyRecord>>();
    records.set(f.hub.id, emptyRecord(f.hub.id, { provider: 'local-folder', intervalMinutes: 5, settings: { path: '/team' } }, at));
    const service = new HubSharingService({
      hubs: f.hubs,
      store: { load: id => records.get(id), list: () => [...records.values()], save: async value => { records.set(value.hubId, value); }, delete: async id => { records.delete(id); }, close: async () => {} },
      providers: {
        createLayoutStore: () => { throw new Error('unused'); },
        describe: (binding: { provider: string }) => ({ id: binding.provider, label: 'Local folder', address: '/team', defaultIntervalMinutes: 5, requiresAuthorization: false, supportsFiles: true }),
        normalize: (_provider: string, settings: unknown) => settings, prepare: async (_hub: string, binding: unknown) => binding, defaultInterval: () => 5,
      } as never,
      now: () => at, debounceMs: 1,
    });
    cleanups.push(() => service.close());
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const copies = await recordCopies(() => { service.views(); service.view(f.hub.id); service.publishedHubs(); });
      expect(copies.hubs).toBe(0);
      expect(Object.keys(service.views())).toEqual([f.hub.id]);
    } finally { unfreeze(); }
  });

  it('runs the read-only tools list_notes and list_allowed_transitions without a Hub copy', async () => {
    const f = await largeFixture();
    const tools = productToolDefinitions(f.app);
    const run = (name: string, args: Record<string, unknown>) => tools.find(tool => tool.name === name)!.execute(args as never, { signal: new AbortController().signal, agent: { id: 'ordinary' }, deferContext: () => {}, concludeTurn: () => {} } as never);
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const notes = await recordCopies(() => run('list_notes', { task_id: 'task-9' }));
      expect(notes.hubs).toBe(0);
      const transitions = await recordCopies(() => run('list_allowed_transitions', { task_id: 'task-9' }));
      expect(transitions.hubs).toBe(0);
      expect(await run('list_allowed_transitions', { task_id: 'task-9' })).toMatchObject({ taskId: 'task-9', stage: { columnId: 'wait' } });
    } finally { unfreeze(); }
  });

  it('admits a stage instruction reading the card through views, and refuses when the card moved during an await', async () => {
    const f = await largeFixture();
    const hubOf = () => f.hubs.requireHub(f.hub.id);
    f.storage.saveHub = async value => { f.storage.hubs.set(value.id, value); };
    let moved = false;
    // The app's own wiring supplies locate and transact; only the native edges are replaced.
    const real = (f.app as unknown as { stageInstructionDeps(): StageInstructionDeps }).stageInstructionDeps();
    const deps: StageInstructionDeps = {
      ...real,
      resolveSession: async () => { if (moved) await f.hubs.transact(f.hub.id, draft => { draft.tasks.find(value => value.id === 'task-11')!.columnId = 'review'; }); return 'session-x'; },
      assertExecutionContext: async () => {},
      deliver: async () => {},
      releaseHeld: async () => {},
      prepareHeld: undefined as never,
      classifyDelivery: async () => 'appended',
    } as StageInstructionDeps;
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const copies = await recordCopies(() => admitStageInstruction(deps, { taskId: 'task-10', columnId: 'wait', instruction: 'Go' }));
      // Every read of the card is a view. The only copies are the one write that retires the entry:
      // the transaction's working copy and the single copy it persists.
      expect(copies.hubs).toBe(2);
    } finally { unfreeze(); }
    moved = true;
    await expect(admitStageInstruction(deps, { taskId: 'task-11', columnId: 'wait', instruction: 'Go' })).rejects.toMatchObject({ code: 'TASK_MOVED' });
    expect(hubOf().tasks.find(value => value.id === 'task-11')!.columnId).toBe('review');
  });
});
