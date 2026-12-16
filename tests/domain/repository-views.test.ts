import { afterEach, describe, expect, it } from 'vitest';
import { HubRepository } from '../../src/host/hub-repository.js';
import { BoardAdministration } from '../../src/host/board-administration.js';
import { TRANSFER_FORMAT, TRANSFER_VERSION, type TransferDocument } from '../../src/domain/workflow-transfer/document.js';
import { encodeTransferDocument } from '../../src/host/workflow-transfer/archive.js';
import { analyzeTransfer, importedScope, settlePlan } from '../../src/host/workflow-transfer/import.js';
import { MemoryHubStorage } from '../host/helpers.js';
import { operationDeps, sampleHub, MemoryHubStorage as DomainStorage } from './hub-helpers.js';

const repositories: HubRepository[] = [];
afterEach(async () => { for (const repository of repositories.splice(0)) await repository.close(); });

async function opened(storage = new MemoryHubStorage()) {
  const hubs = await HubRepository.open(storage, operationDeps());
  repositories.push(hubs);
  return { hubs, storage };
}

async function seeded() {
  const storage = new DomainStorage();
  storage.hubs.set('hub', sampleHub());
  const hubs = await HubRepository.open(storage, operationDeps());
  repositories.push(hubs);
  const store = hubs.hub('hub');
  const first = await store.createTask({ projectId: 'project', boardId: 'board', title: 'First', description: '' });
  const second = await store.createTask({ projectId: 'project', boardId: 'board', title: 'Second', description: '' });
  await store.addSession(first.id, 'session-first');
  await store.addSession(second.id, 'session-second');
  return { hubs, store, storage, first, second };
}

describe('HubRepository read-only task views', () => {
  it('returns the stored objects while the copying methods stay detached', async () => {
    const { hubs, first, second } = await seeded();
    const storedHub = hubs.requireHub('hub');
    const views = hubs.allTaskViews();
    expect(views.map(view => view.task.id)).toEqual([first.id, second.id]);
    expect(views.map(view => view.task.title)).toEqual(hubs.allTasks().map(task => task.task.title));
    for (const view of views) {
      expect(view.hubId).toBe('hub');
      expect(view.hub).toBe(storedHub);
      expect(view.task).toBe(storedHub.tasks.find(task => task.id === view.task.id));
      expect(view.board).toBe(storedHub.boards.find(board => board.id === 'board'));
      expect(view.project).toBe(storedHub.projects.find(project => project.id === 'project'));
    }
    const byId = hubs.findTaskView(first.id);
    expect(byId).toBeDefined();
    expect(byId!.task).toBe(storedHub.tasks.find(task => task.id === first.id));
    expect(byId!.hub).toBe(storedHub);
    const bySession = hubs.findTaskViewBySession('session-second');
    expect(bySession?.task.id).toBe(second.id);
    expect(bySession?.task).toBe(storedHub.tasks.find(task => task.id === second.id));

    const copy = hubs.findTask(first.id)!;
    expect(copy.hub).not.toBe(storedHub);
    expect(copy.task).not.toBe(byId!.task);
    expect(copy.board).not.toBe(byId!.board);
    expect(copy.project).not.toBe(byId!.project);
    copy.hub.name = 'Mutated copy';
    copy.task.title = 'Mutated copy';
    expect(hubs.requireHub('hub').name).toBe('Hub');
    expect(hubs.requireHub('hub').tasks.find(task => task.id === first.id)?.title).toBe('First');
    const copies = hubs.allTasks();
    expect(copies[0]!.hub).not.toBe(storedHub);
    copies[0]!.hub.name = 'Mutated list';
    expect(hubs.requireHub('hub').name).toBe('Hub');
  });

  it('matches the copying lookups when a task board or project is missing', async () => {
    const { hubs, first } = await seeded();
    expect(hubs.findTask(first.id)).toBeDefined();
    expect(hubs.findTaskView(first.id)).toBeDefined();
    // A stored record can only reach this state after external corruption; both readers
    // apply the same missing board/project rule.
    const stored = hubs.requireHub('hub');
    stored.boards = [];
    expect(hubs.findTask(first.id)).toBeUndefined();
    expect(hubs.findTaskView(first.id)).toBeUndefined();
    expect(hubs.findTaskViewBySession('session-first')).toBeUndefined();
    expect(hubs.allTasks()).toEqual([]);
    expect(hubs.allTaskViews()).toEqual([]);
    expect(hubs.findTaskView('missing')).toBeUndefined();
  });

  it('changes revision on load, commit, Hub creation, import, and exceptional reconciliation', async () => {
    const { hubs, store, first } = await seeded();
    const loaded = hubs.revision();
    expect(loaded).toBeGreaterThan(0);
    await store.editTask(first.id, { title: 'Edited' });
    const afterEdit = hubs.revision();
    expect(afterEdit).toBeGreaterThan(loaded);
    const created = await hubs.createHub('Second');
    const afterCreate = hubs.revision();
    expect(afterCreate).toBeGreaterThan(afterEdit);
    await hubs.deleteHub(created.id);
    const afterDelete = hubs.revision();
    expect(afterDelete).toBeGreaterThan(afterCreate);

    const service = new BoardAdministration({ hubs });
    const hubId = hubs.defaultHubId();
    const value: TransferDocument = {
      format: TRANSFER_FORMAT, version: TRANSFER_VERSION, origin: { hubName: 'Other Hub' },
      boards: [{ name: 'Imported', workflowYaml: 'name: Imported\ncolumns:\n  - id: todo\n    label: Todo\n', presetMode: null, projectKeys: null, stageIdentities: null }],
    };
    const archive = encodeTransferDocument(value).toString('base64');
    const analyzed = analyzeTransfer(hubs, { hubId, archive });
    const entry = analyzed.entries.find(candidate => candidate.name === 'Imported')!;
    const settled = settlePlan(hubs, { hubId, archive, decisions: [] });
    const entries = settled.entries.map(settledEntry => ({
      name: settledEntry.name, destination: settledEntry.destination, targetBoardId: settledEntry.targetBoardId, copyName: settledEntry.copyName ?? null,
      workflowYaml: value.boards[0]!.workflowYaml, presetMode: null, projectScope: importedScope(value.boards[0]!), stageIdentities: null,
    }));
    const beforeImport = hubs.revision();
    await service.importBoards({ hubId, entries });
    expect(hubs.revision()).toBeGreaterThan(beforeImport);
  });

  it('serves stored Hub views sorted like list and replaces them on commit', async () => {
    const { hubs, store, first } = await seeded();
    const stored = hubs.requireHub('hub');
    const views = hubs.hubViews();
    expect(views).toHaveLength(1);
    expect(views[0]).toBe(stored);
    expect(hubs.viewHub('hub')).toBe(stored);
    expect(hubs.viewHub('missing')).toBeUndefined();
    expect(hubs.hubViews()[0]).toBe(stored);
    expect(hubs.list()[0]).not.toBe(stored);
    expect(hubs.list()[0]).toEqual(stored);
    expect(hubs.get('hub')).not.toBe(stored);
    const copy = hubs.get('hub')!;
    copy.name = 'Mutated copy';
    expect(hubs.requireHub('hub').name).toBe('Hub');
    const listCopy = hubs.list();
    listCopy[0]!.name = 'Mutated list';
    expect(hubs.requireHub('hub').name).toBe('Hub');
    await store.editTask(first.id, { title: 'Edited' });
    const commit = hubs.requireHub('hub');
    expect(commit).not.toBe(stored);
    expect(hubs.viewHub('hub')).toBe(commit);
    expect(hubs.hubViews()).not.toBe(views);
    expect(hubs.hubViews()[0]).toBe(commit);
    const created = await hubs.createHub('Second');
    expect(hubs.hubViews().map(hub => hub.id)).toEqual(hubs.list().map(hub => hub.id));
    expect(hubs.viewHub(created.id)).toBe(hubs.requireHub(created.id));
  });

  it('changes revision when an exceptional finalization is replaced from storage', async () => {
    const storage = new MemoryHubStorage();
    const now = '2026-01-01T00:00:00.000Z';
    const exceptionId = 'exception-1';
    const pendingId = 'pending-1';
    const hub = sampleHub();
    hub.tasks.push({
      id: 'task', boardId: 'board', projectId: 'project', title: 'Task', description: '', columnId: 'backlog', position: 0,
      sessionIds: ['session-1'], closedSessionIds: [], effectiveCwd: '/repo/app', worktree: null, operation: null,
      stageEntry: { id: 'entry-1', columnId: 'backlog', stageIdentity: 'backlog', enteredAt: now },
      pendingTransition: { id: pendingId, fromColumnId: 'backlog', columnId: 'backlog', mode: 'move', status: 'waiting', origin: 'agent', reason: 'Requested.', transitionOverride: true, exceptionUnfinalized: exceptionId },
      recordedTransition: { fromColumnId: 'backlog', columnId: 'backlog', at: now, reason: 'Requested.', exception: { id: exceptionId, sessionId: 'session-1', turn: 1, entryId: 'entry-1' } },
      createdAt: now, updatedAt: now,
    });
    storage.hubs.set('hub', hub);
    const { hubs } = await opened(storage);
    const current = hubs.requireHub('hub');
    const finalized = structuredClone(current);
    finalized.revision = current.revision + 1;
    const finalizedTask = finalized.tasks[0]!;
    delete finalizedTask.pendingTransition!.exceptionUnfinalized;
    delete finalizedTask.recordedTransition;
    storage.hubs.set('hub', structuredClone(finalized));
    const before = hubs.revision();
    await expect(hubs.reconcileExceptionalFinalization('hub', 'task', pendingId, exceptionId)).resolves.toBe('finalized');
    expect(hubs.revision()).toBeGreaterThan(before);
    expect(hubs.findTaskView('task')?.task.recordedTransition).toBeUndefined();
  });
});
