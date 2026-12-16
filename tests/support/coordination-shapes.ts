/** Shared builders for Coordination Plan domain tests: a small flow, cards, drafts, and Start. */
import * as operations from '../../src/domain/hub-operations.js';
import { createCoordinationPlan, patchCoordinationPlan, startCoordinationPlan } from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from '../domain/hub-helpers.js';
import { fillMissingContext } from './coordination-context.js';

const FLOW = [
  'name: Flow', 'initial_column: queue', 'columns:',
  '  - id: queue', '    label: Queue', '    allowed_transitions: [work]',
  '  - id: work', '    label: Work', '    on_enter_prompt: Do the work.', '    allowed_transitions: [review]',
  '  - id: review', '    label: Review', '    on_enter_prompt: Review it.', '    allowed_transitions: [done]',
  '  - id: done', '    label: Done', '    allowed_transitions: []', '',
].join('\n');

type Deps = ReturnType<typeof operationDeps>;

export function hubWithFlow(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = FLOW;
  board.workflow = parseWorkflow(FLOW);
  return hub;
}

export function addTask(hub: HubState, deps: Deps, title: string, columnId?: string): HubTask {
  const task = operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
  if (columnId !== undefined) operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
  return task;
}

interface GateSpec { member: HubTask; columnId: string; after?: Array<{ task: HubTask; columnId: string }> }

/** A draft with the given members and gates; every other reachable stage gets a filler context. */
export function draftPlan(hub: HubState, deps: Deps, members: HubTask[], gates: GateSpec[] = [], fill = true) {
  const owner = addTask(hub, deps, 'Planner');
  const created = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
  const plan = patchCoordinationPlan(hub, created.id, {
    expectedRevision: created.revision,
    addMembers: members.map(member => member.id),
    upsertGates: gates.map(gate => ({ taskId: gate.member.id, columnId: gate.columnId, prerequisites: (gate.after ?? []).map(value => ({ taskId: value.task.id, columnId: value.columnId })), unlockContext: 'Go.' })),
  }, deps).plan;
  if (fill) fillMissingContext(hub, plan.id);
  return hub.coordination!.plans.find(value => value.id === plan.id)!;
}

export function startPlan(hub: HubState, deps: Deps, planId: string, maxParallel: number) {
  const plan = hub.coordination!.plans.find(value => value.id === planId)!;
  return startCoordinationPlan(hub, planId, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel }, deps);
}
