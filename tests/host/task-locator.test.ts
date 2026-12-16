import { afterEach, describe, expect, it } from 'vitest';
import { HubRepository } from '../../src/host/hub-repository.js';
import { TaskLocator } from '../../src/host/task-locator.js';
import { freezeStoredState } from '../support/repository-view-guards.js';
import { MemoryHubStorage, operationDeps, sampleHub } from '../domain/hub-helpers.js';

const repositories: HubRepository[] = [];
afterEach(async () => { for (const repository of repositories.splice(0)) await repository.close(); });

async function fixture() {
  const storage = new MemoryHubStorage();
  storage.hubs.set('hub', sampleHub());
  const hubs = await HubRepository.open(storage, operationDeps());
  repositories.push(hubs);
  const store = hubs.hub('hub');
  const first = await store.createTask({ projectId: 'project', boardId: 'board', title: 'First', description: '' });
  const second = await store.createTask({ projectId: 'project', boardId: 'board', title: 'Second', description: '' });
  await store.addSession(second.id, 'session-second');
  const locator = new TaskLocator(hubs);
  freezeStoredState(hubs);
  return { hubs, locator, first, second };
}

describe('TaskLocator read-only views', () => {
  it('matches the copying lookups by value and reads the stored objects', async () => {
    const { hubs, locator, first, second } = await fixture();
    const stored = hubs.requireHub('hub');
    const views = locator.allViews();
    expect(views.map(view => view.task.id)).toEqual([first.id, second.id]);
    expect(views.map(view => ({ hubId: view.hubId, hub: view.hub, board: view.board, project: view.project, task: view.task })))
      .toEqual(locator.all().map(value => ({ hubId: value.hubId, hub: value.hub, board: value.board, project: value.project, task: value.task })));
    expect(locator.viewByTask(first.id)?.task).toBe(stored.tasks.find(task => task.id === first.id));
    expect(locator.viewByTask(first.id)?.hub).toBe(stored);
    expect(locator.viewByTask(first.id)).toEqual(locator.byTask(first.id));
    expect(locator.viewBySession('session-second')?.task).toBe(stored.tasks.find(task => task.id === second.id));
    expect(locator.viewBySession('session-second')).toEqual(locator.bySession('session-second'));
    expect(locator.viewByTask('missing')).toBeUndefined();
    expect(locator.viewBySession('missing')).toBeUndefined();
    expect(locator.viewHub('hub')).toBe(stored);
    expect(locator.viewHubs()[0]).toBe(stored);
    expect(locator.viewHub('missing')).toBeUndefined();
  });

  it('keeps the copying methods detached from stored state', async () => {
    const { hubs, locator, first } = await fixture();
    const copy = locator.byTask(first.id)!;
    copy.hub.name = 'Mutated copy';
    copy.task.title = 'Mutated copy';
    copy.board.name = 'Mutated copy';
    copy.project.name = 'Mutated copy';
    expect(hubs.requireHub('hub').name).toBe('Hub');
    expect(hubs.findTaskView(first.id)?.task.title).toBe('First');
    const all = locator.all();
    all[0]!.hub.name = 'Mutated list';
    expect(hubs.requireHub('hub').name).toBe('Hub');
  });
});
