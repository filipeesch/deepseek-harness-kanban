import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import { createCoordinationPlan, patchCoordinationPlan, startCoordinationPlan, withholdEntryFact } from '../../src/domain/coordination-plan.js';
import { boardCoordinationView, planCoordinationDetail } from '../../src/domain/coordination-view.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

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
  '    allowed_transitions: [review]',
  '  - id: review',
  '    label: Review',
  '    on_enter_prompt: |',
  '      Review the work.',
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
const addTask = (hub: HubState, deps: ReturnType<typeof operationDeps>, title: string, columnId?: string): HubTask => {
  const task = operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
  if (columnId !== undefined) operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
  return task;
};

describe('the member view reads the new states', () => {
  function started(maxParallel = 6) {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const owner = addTask(hub, deps, 'Planner');
    const idle = addTask(hub, deps, 'Idle member');
    const working = addTask(hub, deps, 'Working member', 'work');
    const draft = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
    const plan = patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: [idle.id, working.id] }, deps).plan;
    fillMissingContext(hub, plan.id);
    const stored = hub.coordination!.plans.find(value => value.id === plan.id)!;
    startCoordinationPlan(hub, stored.id, { expectedRevision: stored.revision, message: 'Start your work.', maxParallel }, deps);
    return { hub, deps, plan: hub.coordination!.plans.find(value => value.id === plan.id)!, idle, working };
  }
  const view = (hub: HubState, plan: { id: string }, taskId: string) => planCoordinationDetail(hub, hub.coordination!.plans.find(value => value.id === plan.id)!)!.membersDetail.find(member => member.taskId === taskId)!;

  it('marks a woken member that has not left its stage, and clears it once it moves', () => {
    const { hub, deps, plan, working } = started();
    expect(view(hub, plan, working.id)).toMatchObject({ woken: true, notMoved: true });
    expect(typeof view(hub, plan, working.id).wokenAt).toBe('string');
    expect(typeof view(hub, plan, working.id).inStageSince).toBe('string');
    operations.placeTask(hub, working.id, 'review', 'start', 2, { at: deps.now() });
    expect(view(hub, plan, working.id).notMoved).toBeUndefined();
  });

  it('reports a held entry with its reason and does not call the card woken-and-idle', () => {
    const { hub, deps, plan, working } = started();
    operations.placeTask(hub, working.id, 'review', 'start', 2, { at: deps.now() });
    withholdEntryFact(hub, working.stageEntry!.id);
    working.heldEntry = { entryId: working.stageEntry!.id, columnId: 'review', hold: { planId: plan.id, planRevision: 2, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    expect(view(hub, plan, working.id).heldEntry).toMatchObject({ reason: 'waiting-for-milestone' });
    expect(view(hub, plan, working.id).waitingForSlot).toBeUndefined();
    working.heldEntry.hold = { ...working.heldEntry.hold, reason: 'waiting-for-slot' };
    expect(view(hub, plan, working.id)).toMatchObject({ heldEntry: { reason: 'waiting-for-slot' }, waitingForSlot: true });
  });

  it('counts a card whose entry waits for a slot as waiting, whether or not it was ever woken', () => {
    const { hub, deps, plan, idle } = started(1);
    // The idle member was never woken (the limit is one and the other member took it).
    expect(view(hub, plan, idle.id).woken).toBeUndefined();
    operations.placeTask(hub, idle.id, 'work', 'start', 3, { at: deps.now() });
    idle.heldEntry = { entryId: idle.stageEntry!.id, columnId: 'work', hold: { planId: plan.id, planRevision: 2, planState: 'active', missing: [], reason: 'waiting-for-slot', at: deps.now() }, mode: 'move', since: deps.now() };
    const summary = boardCoordinationView(hub, hub.boards[0]!).plans.find(value => value.id === plan.id)!;
    expect(summary.waiting).toBe(1);
    expect(summary.memberViews?.find(member => member.taskId === idle.id)?.waitingForSlot).toBe(true);
  });

  it('lists a held entry among the plan holds, in the stage where the card sits', () => {
    const { hub, deps, plan, working } = started();
    operations.placeTask(hub, working.id, 'review', 'start', 2, { at: deps.now() });
    working.heldEntry = { entryId: working.stageEntry!.id, columnId: 'review', hold: { planId: plan.id, planRevision: 2, planState: 'active', missing: [], at: deps.now() }, mode: 'move', since: deps.now() };
    const board = boardCoordinationView(hub, hub.boards[0]!);
    const summary = board.plans.find(value => value.id === plan.id)!;
    expect(summary.held).toBe(1);
    expect(summary.holds[0]).toMatchObject({ taskId: working.id });
    expect(summary.memberViews?.find(member => member.taskId === working.id)).toMatchObject({ held: true, heldEntry: { reason: 'waiting-for-milestone' } });
  });
});
