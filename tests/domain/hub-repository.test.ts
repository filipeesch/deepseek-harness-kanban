import { describe, expect, it, vi } from 'vitest';
import { HubRepository } from '../../src/host/hub-repository.js';
import { operationDeps, MemoryHubStorage, sampleHub } from './hub-helpers.js';
import { planWith, startPlan } from '../host/helpers.js';

async function repo() {
  const storage = new MemoryHubStorage();
  const hubs = await HubRepository.open(storage, operationDeps());
  return { storage, hubs, store: hubs.defaultHub() };
}

describe('HubRepository', () => {
  it('copies retired card links into an inert local copy once, without coordination activity', async () => {
    const storage = new MemoryHubStorage();
    const legacy = sampleHub() as unknown as Record<string, unknown>;
    legacy.relations = [
      { id: 'link-1', type: 'epic', from: 'card-a', to: 'card-b' },
      { id: 'link-2', type: 'related', from: 'card-b', to: 'card-c' },
    ];
    storage.hubs.set('hub', legacy as never);
    const writesBefore = storage.writes.length;
    const hubs = await HubRepository.open(storage, operationDeps());
    const hub = hubs.requireHub('hub');
    expect((hub as { relations?: unknown }).relations).toBeUndefined();
    expect(hub.coordination?.legacyLinks).toEqual([
      { id: 'link-1', type: 'epic', from: 'card-a', to: 'card-b' },
      { id: 'link-2', type: 'related', from: 'card-b', to: 'card-c' },
    ]);
    expect(hub.coordination?.plans).toEqual([]);
    expect(hub.coordination?.entries).toEqual([]);
    expect(hub.coordination?.releases).toEqual([]);
    expect(storage.writes.length).toBe(writesBefore + 1);
    await hubs.close();
    // The second open finds nothing left to copy, so it writes nothing.
    const writes = storage.writes.length;
    const reopened = await HubRepository.open(storage, operationDeps());
    expect(reopened.requireHub('hub').coordination?.legacyLinks).toHaveLength(2);
    expect(storage.writes.length).toBe(writes);
    await reopened.close();
  });

  it('seeds one default Hub and board when the domain is empty', async () => {
    const { hubs, storage } = await repo();
    expect(hubs.list()).toHaveLength(1);
    expect(hubs.list()[0]).toMatchObject({ name: 'My Hub' });
    expect(hubs.list()[0]!.boards[0]).toMatchObject({ name: 'Kanban' });
    expect(storage.meta.initializedAt).toBeTruthy();
  });

  it('creates Hubs with unique names and lists them by creation order', async () => {
    const { hubs } = await repo();
    const second = await hubs.createHub('Second');
    expect(hubs.list().map(hub => hub.name)).toEqual(['My Hub', 'Second']);
    await expect(hubs.createHub(' second ')).rejects.toMatchObject({ code: 'HUB_NAME_CONFLICT' });
    await hubs.renameHub(second.id, 'Renamed');
    expect(hubs.requireHub(second.id).name).toBe('Renamed');
    await expect(hubs.renameHub(second.id, ' my hub ')).rejects.toMatchObject({ code: 'HUB_NAME_CONFLICT' });
  });

  it('derives safe Hub ids for reserved and long names and reopens them', async () => {
    const storage = new MemoryHubStorage();
    const hubs = await HubRepository.open(storage, operationDeps());
    const reserved = await hubs.createHub('Constructor');
    expect(reserved.id).not.toBe('constructor');
    await hubs.hub(reserved.id).addBoard('Reserved board');
    const long = await hubs.createHub('x'.repeat(300));
    expect(long.id.length).toBeLessThanOrEqual(256);
    await hubs.close();
    const reopened = await HubRepository.open(storage, operationDeps());
    expect(reopened.list().map(hub => hub.name)).toEqual(expect.arrayContaining(['Constructor', 'x'.repeat(300)]));
    expect(reopened.requireHub(long.id).boards).toHaveLength(0);
  });

  it('serializes transactions, checks expected revisions, and keeps memory on save failure', async () => {
    const { hubs, storage, store } = await repo();
    await store.addBoard('A');
    const revision = store.snapshot().revision;
    await store.transact(() => undefined, revision);
    await expect(store.transact(() => undefined, revision)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const before = store.snapshot();
    storage.failSave = true;
    await expect(store.addBoard('B')).rejects.toMatchObject({ code: 'STORAGE_SAVE_FAILED' });
    expect(store.snapshot()).toEqual(before);
    storage.failSave = false;
    await store.addBoard('B');
    expect(store.snapshot().boards.map(board => board.name)).toContain('B');
  });

  it('writes only the changed Hub record', async () => {
    const { hubs, storage } = await repo();
    const second = await hubs.createHub('Second');
    const writesBefore = storage.writes.length;
    await hubs.hub(second.id).addBoard('Only second');
    expect(storage.writes.length).toBe(writesBefore + 1);
    expect(storage.writes.at(-1)).toBe(second.id);
    expect(hubs.requireHub(hubs.defaultHubId()).boards).toHaveLength(1);
  });

  it('persists a coordination plan in one revision and reopens it', async () => {
    const { hubs, storage, store } = await repo();
    const project = await store.saveProject({ name: 'Project', projectPath: '/repo/app' });
    const planner = await store.createTask({ projectId: project.id, title: 'Planner', description: '' });
    const member = await store.createTask({ projectId: project.id, title: 'Member', description: '' });
    const writesBefore = storage.writes.length;
    const revisionBefore = store.snapshot().revision;
    const plan = await planWith(store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'backlog', prerequisites: [], unlockContext: 'Read the reviewed paragraph.' }] });
    expect(storage.writes.length).toBe(writesBefore + 2);
    expect(store.snapshot().revision).toBe(revisionBefore + 2);
    expect(store.snapshot().coordination?.plans).toHaveLength(1);
    await hubs.close();
    const reopened = await HubRepository.open(storage, operationDeps());
    const reopenedStore = reopened.defaultHub();
    expect(reopenedStore.snapshot().coordination?.plans[0]?.gates[0]?.unlockContext).toBe('Read the reviewed paragraph.');
    const started = await startPlan(reopenedStore, plan.id, plan.revision);
    expect(started.state).toBe('active');
    expect(started.lastActive?.revision).toBe(plan.revision);
    await reopened.close();
  });

  it('serializes concurrent writers, notifies subscribers, and returns snapshot clones', async () => {
    const { store } = await repo();
    const listener = vi.fn(); const off = store.subscribe(listener);
    await Promise.all([store.addBoard('Concurrent A'), store.addBoard('Concurrent B')]);
    expect(store.snapshot().boards.map(board => board.name)).toEqual(expect.arrayContaining(['Concurrent A', 'Concurrent B']));
    expect(listener).toHaveBeenCalledTimes(2);
    const snapshot = store.snapshot(); snapshot.boards[0]!.name = 'Mutated outside';
    expect(store.snapshot().boards[0]!.name).not.toBe('Mutated outside');
    off();
  });

  it('does not duplicate a seeded Hub after a metadata write failure', async () => {
    const storage = new MemoryHubStorage(); storage.failMeta = true;
    await expect(HubRepository.open(storage, operationDeps())).rejects.toMatchObject({ code: 'STORAGE_SAVE_FAILED' });
    expect(storage.hubs.size).toBe(1);
    storage.failMeta = false;
    const reopened = await HubRepository.open(storage, operationDeps());
    expect(reopened.list()).toHaveLength(1);
  });

  it('enforces last-Hub protection and task-blocked deletion', async () => {
    const { hubs, store } = await repo();
    await store.saveProject({ name: 'Web', projectPath: '/repo', gitRootPath: '/repo' });
    await store.createTask({ projectId: store.snapshot().projects[0]!.id, title: 'Task', description: '' });
    const second = await hubs.createHub('Second');
    await expect(hubs.deleteHub(hubs.defaultHubId())).rejects.toMatchObject({ code: 'HUB_IN_USE' });
    await hubs.deleteHub(second.id);
    await expect(hubs.deleteHub(hubs.defaultHubId())).rejects.toMatchObject({ code: 'LAST_HUB' });
  });

  it('rejects a native session shared by tasks in another Hub', async () => {
    const { hubs, store } = await repo();
    await store.saveProject({ name: 'Web', projectPath: '/repo', gitRootPath: '/repo' });
    const task = await store.createTask({ projectId: store.snapshot().projects[0]!.id, title: 'Task', description: '' });
    const shared = await store.addSession(task.id, 'shared-session');
    const second = await hubs.createHub('Second');
    const secondStore = hubs.hub(second.id);
    const secondBoard = await secondStore.addBoard('B');
    secondStore.requireProject; // keep the facade shape used by callers
    await expect(secondStore.transact(draft => {
      draft.projects.push({ id: 'p', projectKey: 'p', name: 'P', projectPath: '/repo2', gitRootPath: '/repo2' });
      draft.tasks.push({ ...shared, id: 'other', boardId: secondBoard.id, projectId: 'p' });
    })).rejects.toMatchObject({ code: 'SESSION_IN_USE' });
  });

  it('refuses to attach a conversation after the task directory changed', async () => {
    const { store } = await repo();
    await store.saveProject({ name: 'Web', projectPath: '/repo', gitRootPath: '/repo' });
    const task = await store.createTask({ projectId: store.snapshot().projects[0]!.id, title: 'Task', description: '' });
    await expect(store.addSession(task.id, 'late-fork', '/old')).rejects.toMatchObject({ code: 'CONTEXT_CHANGED' });
    expect(store.requireTask(task.id).sessionIds).toEqual([]);
    await store.addSession(task.id, 'late-fork', '/repo');
    expect(store.requireTask(task.id).sessionIds).toEqual(['late-fork']);
  });

  it('rejects a project identifier shared by two Hubs', async () => {
    const { hubs, store } = await repo();
    await store.saveProject({ id: 'shared-project', name: 'A', projectPath: '/a', gitRootPath: '/a' });
    const second = await hubs.createHub('Second');
    await expect(hubs.hub(second.id).saveProject({ id: 'shared-project', name: 'B', projectPath: '/b', gitRootPath: '/b' })).rejects.toMatchObject({ code: 'PROJECT_ID_CONFLICT' });
  });

  it('tracks settings with their own revision', async () => {
    const { hubs, store } = await repo();
    await hubs.saveSettings({ worktreeBasePath: '/trees' }, 0);
    expect(store.snapshot().settings).toEqual({ worktreeBasePath: '/trees' });
    await expect(hubs.saveSettings({ worktreeBasePath: '/other' }, 0)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await hubs.saveSettings({}, 1);
    expect(store.snapshot().settings).toEqual({});
  });
});
