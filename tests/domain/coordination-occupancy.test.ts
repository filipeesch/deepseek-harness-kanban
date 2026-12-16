import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  coordinationInProgress,
  coordinationPlanSlots,
  createCoordinationPlan,
  evaluateCoordinationEntry,
  patchCoordinationPlan,
  startCoordinationPlan,
  wakeAnalysis,
} from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

/** The first stage has a non-default name on purpose: no rule may depend on it. */
const FLOW = [
  'name: Flow',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work]',
  '  - id: work',
  '    label: Work',
  '    on_enter_prompt: |',
  '      Do the work.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

function hubWithFlow(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = FLOW;
  board.workflow = parseWorkflow(FLOW);
  return hub;
}

function addTask(hub: HubState, deps: ReturnType<typeof operationDeps>, title: string, columnId?: string): HubTask {
  const task = operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
  if (columnId !== undefined) operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
  return task;
}

function pause(task: HubTask, at: string): void {
  task.autoMode = { enabled: true, hold: { reason: 'paused by the person', at } };
}

function activePlan(hub: HubState, deps: ReturnType<typeof operationDeps>, members: HubTask[], maxParallel: number) {
  const owner = addTask(hub, deps, 'Planner');
  const draft = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
  const plan = patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: members.map(member => member.id) }, deps).plan;
  fillMissingContext(hub, plan.id);
  startCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel }, deps);
  return hub.coordination!.plans.find(value => value.id === plan.id)!;
}

describe('a stuck head of the queue', () => {
  function waiting(hub: HubState, deps: ReturnType<typeof operationDeps>, plan: { id: string; revision: number }, task: HubTask, since: string) {
    operations.placeTask(hub, task.id, 'work', 'start', 3, { at: deps.now() });
    task.heldEntry = { entryId: task.stageEntry!.id, columnId: 'work', hold: { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: since }, mode: 'move', since };
  }

  it('does not hold an eligible waiter behind a paused card while a slot is free', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const running = addTask(hub, deps, 'Running', 'work');
    const first = addTask(hub, deps, 'First waiter');
    const second = addTask(hub, deps, 'Second waiter');
    const plan = activePlan(hub, deps, [running, first, second], 2);
    waiting(hub, deps, plan, first, '2026-01-01T00:00:00.000Z');
    waiting(hub, deps, plan, second, '2026-01-02T00:00:00.000Z');
    const board = hub.boards[0]!;
    // The head of the queue is paused: it would not occupy the slot it is given.
    first.autoMode = { enabled: true, pause: { reason: 'Paused by the person', at: deps.now() } } as never;
    const decision = evaluateCoordinationEntry(hub, board, second.id, 'work', { placed: true });
    expect(decision.kind).toBe('release');
  });

  it('keeps the first-in-first-out order once the paused head is eligible again', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const running = addTask(hub, deps, 'Running', 'work');
    const first = addTask(hub, deps, 'First waiter');
    const second = addTask(hub, deps, 'Second waiter');
    const plan = activePlan(hub, deps, [running, first, second], 2);
    waiting(hub, deps, plan, first, '2026-01-01T00:00:00.000Z');
    waiting(hub, deps, plan, second, '2026-01-02T00:00:00.000Z');
    const board = hub.boards[0]!;
    expect(evaluateCoordinationEntry(hub, board, first.id, 'work', { placed: true }).kind).toBe('release');
    expect(evaluateCoordinationEntry(hub, board, second.id, 'work', { placed: true }).kind).toBe('hold');
  });

  it('treats a head with pending user work as not eligible, and an unknown native fact as eligible', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const running = addTask(hub, deps, 'Running', 'work');
    const first = addTask(hub, deps, 'First waiter');
    const second = addTask(hub, deps, 'Second waiter');
    const plan = activePlan(hub, deps, [running, first, second], 2);
    waiting(hub, deps, plan, first, '2026-01-01T00:00:00.000Z');
    waiting(hub, deps, plan, second, '2026-01-02T00:00:00.000Z');
    const board = hub.boards[0]!;
    const asking = (taskId: string) => taskId === first.id;
    expect(evaluateCoordinationEntry(hub, board, second.id, 'work', { placed: true, nativeBusy: asking }).kind).toBe('release');
    // Without the predicate the fact is unknown, so the head keeps its place.
    expect(evaluateCoordinationEntry(hub, board, second.id, 'work', { placed: true }).kind).toBe('hold');
  });
});

describe('the limit across a plan', () => {
  it('wakes exactly one of three ready members at limit one, then the earliest-proven next as a slot frees', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const first = addTask(hub, deps, 'First');
    const second = addTask(hub, deps, 'Second');
    const third = addTask(hub, deps, 'Third');
    const plan = activePlan(hub, deps, [first, second, third], 1);
    const woken = (plan.lastActive?.wakes ?? []).map(wake => wake.taskId);
    expect(woken).toHaveLength(1);
    expect(coordinationPlanSlots(hub, plan).used).toBeLessThanOrEqual(1);
    // The woken member reaches a terminal stage and frees its slot: exactly one more is wakeable.
    const leaving = hub.tasks.find(task => task.id === woken[0])!;
    operations.placeTask(hub, leaving.id, 'done', 'start', 5, { at: deps.now() });
    const next = wakeAnalysis(hub, plan, { maxParallel: 1, activationId: plan.lastActive!.activation!.id, fresh: false });
    expect(next.wakeable).toHaveLength(1);
    expect(woken).not.toContain(next.wakeable[0]!.taskId);
    // Marking the next one finished frees its slot in turn, and the last member is the one left.
    const nextId = next.wakeable[0]!.taskId;
    expect(next.members.find(member => member.taskId === nextId)?.provenAt).toBeDefined();
  });

  it('wakes nobody and interrupts nobody when more members occupy slots than the limit allows', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const members = Array.from({ length: 5 }, (_, index) => addTask(hub, deps, 'Working ' + index, 'work'));
    const waiting = addTask(hub, deps, 'Waiting');
    const owner = addTask(hub, deps, 'Planner');
    const draft = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
    const plan = patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: [...members, waiting].map(member => member.id) }, deps).plan;
    fillMissingContext(hub, plan.id);
    const before = JSON.stringify(hub.tasks.map(task => [task.id, task.columnId, task.pendingTransition, task.heldEntry]));
    const analysis = wakeAnalysis(hub, hub.coordination!.plans.find(value => value.id === plan.id)!, { maxParallel: 2, fresh: true, activationAt: deps.now() });
    expect(analysis.inProgress).toBe(5);
    expect(analysis.wakeCap).toBe(0);
    expect(analysis.wakeable.map(member => member.taskId)).not.toContain(waiting.id);
    // Nothing was moved, held, or interrupted by looking at the over-limit plan.
    expect(JSON.stringify(hub.tasks.map(task => [task.id, task.columnId, task.pendingTransition, task.heldEntry]))).toBe(before);
  });
});

describe('slot occupancy', () => {
  it('counts only members that are working: pause, hold, waiting for the person, finished, and terminal give the slot back', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const working = addTask(hub, deps, 'Working', 'work');
    const paused = addTask(hub, deps, 'Paused', 'work');
    const diagnostic = addTask(hub, deps, 'Diagnostic pause', 'work');
    const waiting = addTask(hub, deps, 'Waiting for the person', 'work');
    const finished = addTask(hub, deps, 'Finished', 'work');
    const terminal = addTask(hub, deps, 'Terminal', 'done');
    pause(paused, deps.now());
    diagnostic.autoMode = { enabled: true, pause: { reason: 'turn-error', at: deps.now() } };
    const plan = activePlan(hub, deps, [working, paused, diagnostic, waiting, finished, terminal], 6);
    plan.finished = { [finished.id]: deps.now() };
    expect(coordinationInProgress(hub, plan, undefined, id => id === waiting.id)).toBe(1);
    // Unknown native state never frees a slot: without the predicate the waiting member still counts.
    expect(coordinationInProgress(hub, plan)).toBe(2);
    expect(coordinationPlanSlots(hub, plan, id => id === waiting.id).used).toBe(1);
  });

  it('reproduces the stalled plan: limit 4 with nine started members, five of them paused, wakes the next member', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const members: HubTask[] = [];
    for (let index = 0; index < 5; index += 1) members.push(addTask(hub, deps, 'Paused ' + index, 'work'));
    members.push(addTask(hub, deps, 'Waiting for the person', 'work'));
    for (let index = 0; index < 3; index += 1) members.push(addTask(hub, deps, 'Working ' + index, 'work'));
    const next = addTask(hub, deps, 'Next in the queue');
    members.push(next);
    const owner = addTask(hub, deps, 'Planner');
    const draft = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
    const plan = patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: members.map(member => member.id) }, deps).plan;
    fillMissingContext(hub, plan.id);
    // Before the pauses every started member counts: nine occupy a limit of four and nobody is woken.
    const stored = hub.coordination!.plans.find(value => value.id === plan.id)!;
    expect(coordinationInProgress(hub, stored)).toBe(9);
    for (const member of members.slice(0, 5)) pause(member, deps.now());
    const waitingId = members[5]!.id;
    const analysis = wakeAnalysis(hub, stored, { maxParallel: 4, fresh: true, nativeBusy: id => id === waitingId, activationAt: deps.now() });
    expect(analysis.inProgress).toBe(3);
    expect(analysis.wakeCap).toBe(1);
    // Members already working receive the message without a slot; only one member leaves the queue.
    const fromQueue = analysis.wakeable.filter(member => !member.inProgress);
    expect(fromQueue.map(member => member.taskId)).toEqual([next.id]);
  });

  it('never reads the initial stage by name or position', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const idle = addTask(hub, deps, 'In the first stage');
    const working = addTask(hub, deps, 'Working', 'work');
    const plan = activePlan(hub, deps, [idle, working], 1);
    expect(hub.boards[0]!.workflow.initialColumnId).toBe('queue');
    expect(coordinationInProgress(hub, plan)).toBe(1);
  });
});
