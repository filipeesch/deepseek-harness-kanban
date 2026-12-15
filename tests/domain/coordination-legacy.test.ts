import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import { evaluateCoordinationEntry } from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import { MemoryHubStorage, operationDeps, sampleHub } from './hub-helpers.js';

const FLOW = [
  'name: Flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions: []',
  '',
].join('\n');

describe('legacy coordination documents', () => {
  it('loads a stored autoStart and maxInProgress, drops them on the next write, and the plan keeps guarding', async () => {
    const hub = sampleHub();
    const board = hub.boards[0]!;
    board.workflowYaml = FLOW;
    board.workflow = parseWorkflow(FLOW);
    board.localStageIdentities = { backlog: 'backlog', apply: 'apply' };
    const deps = operationDeps();
    const planner = operations.createTask(hub, { boardId: 'board', projectId: 'project', title: 'Planner', description: '' }, deps);
    const source = operations.createTask(hub, { boardId: 'board', projectId: 'project', title: 'Source', description: '' }, deps);
    const member = operations.createTask(hub, { boardId: 'board', projectId: 'project', title: 'Member', description: '' }, deps);
    const stage = { columnId: 'apply', stageIdentity: 'apply' };
    const gate = {
      id: 'legacy-gate', taskId: member.id, stage,
      prerequisites: [{ id: 'legacy-prereq', taskId: source.id, stage }],
      unlockContext: 'Legacy paragraph.', autoStart: true,
    };
    const at = '2026-01-01T00:00:00.000Z';
    (hub as any).coordination = {
      plans: [{
        id: 'legacy-plan', ownerTaskId: planner.id, boardId: 'board', projectId: 'project',
        state: 'active', revision: 1, maxInProgress: 3, members: [member.id], gates: [gate],
        lastActive: { revision: 1, activatedAt: at, maxInProgress: 3, members: [member.id], gates: [gate] },
        createdAt: at, updatedAt: at,
      }],
      entries: [],
      releases: [{
        id: 'legacy-release', planId: 'legacy-plan', gateId: 'legacy-gate', planRevision: 1,
        taskId: member.id, columnId: 'apply', stageIdentity: 'apply', paragraph: 'Legacy paragraph.',
        outcome: 'no-turn', origin: 'auto-start', at,
      }],
    };
    // The stored document is valid and readable before any write.
    expect(HubStateSchema.safeParse(structuredClone(hub)).success).toBe(true);
    expect(JSON.stringify(hub)).toContain('autoStart');
    expect(JSON.stringify(hub)).toContain('maxInProgress');
    const storage = new MemoryHubStorage();
    storage.hubs.set(hub.id, structuredClone(hub));
    const repository = await HubRepository.open(storage, operationDeps());
    const store = repository.defaultHub();
    const loaded = store.coordinationPlan('legacy-plan')!.plan;
    expect(loaded.gates[0]).not.toHaveProperty('autoStart');
    expect(loaded).not.toHaveProperty('maxInProgress');
    expect(loaded.lastActive).not.toHaveProperty('maxInProgress');
    // Legacy active plans only guard: no wake activation exists and entries still hold/release.
    expect(loaded.lastActive?.activation).toBeUndefined();
    const boardNow = hub.boards[0]!;
    const before = evaluateCoordinationEntry(hub, boardNow, member.id, 'apply');
    expect(before.kind).toBe('hold');
    // Opening dropped the tolerated keys; the next write persists the clean record.
    await store.transact(() => {});
    const written = storage.hubs.get(hub.id)!;
    expect(JSON.stringify(written)).not.toContain('autoStart');
    expect(JSON.stringify(written)).not.toContain('maxInProgress');
    expect(JSON.stringify(written)).not.toContain('auto-start');
    expect(written.coordination?.releases[0]).not.toHaveProperty('origin');
    // The legacy active plan keeps guarding its entry: still held until the milestone lands.
    expect(evaluateCoordinationEntry(written, boardNow, member.id, 'apply').kind).toBe('hold');
    operations.placeTask(written, source.id, 'apply', 'start', 1, { at: at });
    expect(evaluateCoordinationEntry(written, boardNow, member.id, 'apply').kind).toBe('release');
    await repository.close();
  });
});
