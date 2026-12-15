import { afterEach, describe, expect, it } from 'vitest';
import { HubRepository } from '../../src/host/hub-repository.js';
import { countStructuredClones, deepFreeze, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';
import { MemoryHubStorage, operationDeps, sampleHub } from './hub-helpers.js';

const repositories: HubRepository[] = [];
afterEach(async () => { for (const repository of repositories.splice(0)) await repository.close(); });

describe('repository view test guards', () => {
  it('deep-freezes and throws on a write through a stored view', async () => {
    const storage = new MemoryHubStorage();
    storage.hubs.set('hub', sampleHub());
    const hubs = await HubRepository.open(storage, operationDeps());
    repositories.push(hubs);
    const store = hubs.hub('hub');
    const task = await store.createTask({ projectId: 'project', boardId: 'board', title: 'Frozen', description: '' });
    freezeStoredState(hubs);
    const view = hubs.findTaskView(task.id)!;
    expect(Object.isFrozen(view.task)).toBe(true);
    expect(() => { (view.task as { title: string }).title = 'Scratch'; }).toThrow(TypeError);
    expect(() => { (view.hub as { name: string }).name = 'Scratch'; }).toThrow(TypeError);
    expect(() => { deepFreeze(view.board.workflow.columns); }).not.toThrow();
    expect(hubs.findTaskView(task.id)?.task.title).toBe('Frozen');
  });

  it('keeps freezing committed state after the subscription', async () => {
    const storage = new MemoryHubStorage();
    storage.hubs.set('hub', sampleHub());
    const hubs = await HubRepository.open(storage, operationDeps());
    repositories.push(hubs);
    const store = hubs.hub('hub');
    const task = await store.createTask({ projectId: 'project', boardId: 'board', title: 'Frozen', description: '' });
    freezeStoredState(hubs);
    await store.editTask(task.id, { title: 'Updated' });
    const view = hubs.findTaskView(task.id)!;
    expect(view.task.title).toBe('Updated');
    expect(Object.isFrozen(view.task)).toBe(true);
    expect(() => { (view.task as { title: string }).title = 'Scratch'; }).toThrow(TypeError);
  });

  it('counts structuredClone calls and identifies Hub-shaped clones', () => {
    const counter = countStructuredClones();
    try {
      const clone = structuredClone({ boards: [], projects: [], tasks: [{ id: 'task' }] });
      structuredClone({ unrelated: true });
      expect(counter.count()).toBe(2);
      expect(counter.calls.map(call => isHubClone(call.value))).toEqual([true, false]);
      expect(isHubClone(clone)).toBe(true);
      counter.reset();
      expect(counter.count()).toBe(0);
    } finally { counter.restore(); }
  });
});
