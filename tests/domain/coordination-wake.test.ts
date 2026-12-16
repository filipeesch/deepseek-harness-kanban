import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  commitCoordinationRelease,
  createCoordinationPlan,
  dropCoordinationWake,
  evaluateCoordinationEntry,
  finishCoordinationWork,
  patchCoordinationPlan,
  recordCoordinationWakes,
  startCoordinationPlan,
  stopCoordinationPlan,
  validateCoordinationPlan,
  wakeAnalysis,
} from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

const FLOW = [
  'name: Flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions: [review, done]',
  '  - id: review',
  '    label: Review',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

// The first stage has an instruction: a card sitting in it is woken there and never "enters" it.
const INSTRUCTED_INITIAL_FLOW = [
  'name: Instructed first stage',
  'initial_column: intake',
  'columns:',
  '  - id: intake',
  '    label: Intake',
  '    on_enter_prompt: Triage the card.',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: Apply the change.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

const SCRIPTED_FLOW = [
  'name: Scripted',
  'initial_column: wait',
  'columns:',
  '  - id: wait',
  '    label: Wait',
  '    scripted:',
  '      language: bash',
  '      code: echo hi',
  '      exits: {passed: done}',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

describe('the context of the stage a card is woken in', () => {
  function planFor(hub: HubState, deps: ReturnType<typeof operationDeps>, member: HubTask, gates: Array<{ columnId: string; context: string; prerequisites?: Array<{ taskId: string; columnId: string }> }>) {
    const planner = addTask(hub, deps, 'Planner');
    const draft = createCoordinationPlan(hub, { ownerTaskId: planner.id }, deps);
    patchCoordinationPlan(hub, draft.id, { expectedRevision: draft.revision, addMembers: [member.id], upsertGates: gates.map(value => ({ taskId: member.id, columnId: value.columnId, prerequisites: value.prerequisites ?? [], unlockContext: value.context })) }, deps);
    return hub.coordination!.plans.find(value => value.id === draft.id)!;
  }

  it('delivers the current-stage context with the wake of a card still in an instructed first stage', () => {
    const hub = hubWith(INSTRUCTED_INITIAL_FLOW);
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = planFor(hub, deps, member, [{ columnId: 'intake', context: 'Triage this one first.' }, { columnId: 'apply', context: 'Apply after triage.' }]);
    const intakeGate = plan.gates.find(value => value.stage.columnId === 'intake')!;
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 2, fresh: true, activationAt: deps.now() });
    expect(analysis.wakeable.map(value => value.taskId)).toEqual([member.id]);
    expect(analysis.wakeable[0]!.gateIds).toContain(intakeGate.id);
    start(hub, plan, deps, { maxParallel: 2, message: 'Start your work.' });
    expect(plan.lastActive?.wakes?.[0]?.gateIdsDelivered).toContain(intakeGate.id);
    expect(plan.delivered?.[member.id]?.[intakeGate.id]).toBe('wake');
  });

  it('leaves the current-stage context to the entry when a planned first execution is still retained', () => {
    const hub = hubWith(INSTRUCTED_INITIAL_FLOW);
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = planFor(hub, deps, member, [{ columnId: 'intake', context: 'Triage this one first.' }, { columnId: 'apply', context: 'Apply after triage.' }]);
    const intakeGate = plan.gates.find(value => value.stage.columnId === 'intake')!;
    member.deferredFirstStart = { status: 'held', columnId: 'intake', planId: plan.id } as never;
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 2, fresh: true, activationAt: deps.now() });
    expect(analysis.wakeable.map(value => value.taskId)).toEqual([member.id]);
    expect(analysis.wakeable[0]!.gateIds).not.toContain(intakeGate.id);
  });

  it('keeps delivering the next-stage context of that card too, and neither twice', () => {
    const hub = hubWith(INSTRUCTED_INITIAL_FLOW);
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = planFor(hub, deps, member, [{ columnId: 'intake', context: 'Triage this one first.' }, { columnId: 'apply', context: 'Apply after triage.' }]);
    start(hub, plan, deps, { maxParallel: 2, message: 'Start your work.' });
    const delivered = plan.lastActive?.wakes?.[0]?.gateIdsDelivered ?? [];
    expect(delivered).toHaveLength(2);
    expect(new Set(delivered).size).toBe(2);
  });

  it('does not deliver a first-stage context that has no instruction to act on, and still wakes the card', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = planFor(hub, deps, member, [{ columnId: 'apply', context: 'Apply the change.' }]);
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 2, fresh: true, activationAt: deps.now() });
    expect(analysis.wakeable.map(value => value.taskId)).toEqual([member.id]);
    expect(analysis.wakeable[0]!.gateIds).toEqual(plan.gates.map(value => value.id));
  });
});

function hubWith(flow: string): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = flow;
  board.workflow = parseWorkflow(flow);
  return hub;
}

function addTask(hub: HubState, deps: ReturnType<typeof operationDeps>, title: string): HubTask {
  return operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
}

function move(hub: HubState, deps: ReturnType<typeof operationDeps>, task: HubTask, columnId: string): void {
  operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
}

function gate(taskId: string, columnId = 'apply', prerequisites: Array<{ taskId: string; columnId: string }> = []) {
  return { taskId, columnId, prerequisites, unlockContext: 'Read the prerequisite before you start.' };
}

function planWith(hub: HubState, deps: ReturnType<typeof operationDeps>, input: { ownerTaskId: string; members?: string[]; gates?: any[] }) {
  const plan = createCoordinationPlan(hub, { ownerTaskId: input.ownerTaskId }, deps);
  if ((input.members ?? []).length === 0 && (input.gates ?? []).length === 0) return plan;
  return patchCoordinationPlan(hub, plan.id, {
    expectedRevision: plan.revision,
    ...(input.members === undefined ? {} : { addMembers: input.members }),
    ...(input.gates === undefined ? {} : { upsertGates: input.gates }),
  }, deps).plan;
}

function start(hub: HubState, plan: { id: string; revision: number }, deps: ReturnType<typeof operationDeps>, options: { message?: string; maxParallel?: number; nativeBusy?: (taskId: string) => boolean } = {}) {
  const begin = () => startCoordinationPlan(hub, plan.id, {
    expectedRevision: plan.revision,
    message: options.message ?? 'Start your work.',
    ...(options.maxParallel === undefined ? {} : { maxParallel: options.maxParallel }),
    ...(options.nativeBusy === undefined ? {} : { nativeBusy: options.nativeBusy }),
  }, deps);
  try {
    return begin();
  } catch (error) {
    // Tests whose subject is not the context rule complete the context and start again.
    if (!(error instanceof Error) || !error.message.includes('has no gate context for the stage')) throw error;
    fillMissingContext(hub, plan.id);
    return begin();
  }
}

describe('wake eligibility', () => {
  it('reports every member with its reason', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const inProgress = addTask(hub, deps, 'In progress');
    const free = addTask(hub, deps, 'Free');
    const gated = addTask(hub, deps, 'Gated');
    const busy = addTask(hub, deps, 'Busy');
    const paused = addTask(hub, deps, 'Paused');
    const pendingUser = addTask(hub, deps, 'Waiting for the person');
    const finished = addTask(hub, deps, 'Finished');
    const terminal = addTask(hub, deps, 'Terminal');
    move(hub, deps, inProgress, 'apply');
    move(hub, deps, terminal, 'done');
    busy.pendingTransition = { id: 'p', fromColumnId: 'backlog', columnId: 'apply', mode: 'move', status: 'waiting' };
    paused.autoMode = { enabled: true, hold: { reason: 'wait', at: deps.now() } };
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [inProgress.id, free.id, gated.id, busy.id, paused.id, pendingUser.id, finished.id, terminal.id],
      gates: [gate(gated.id, 'apply', [{ taskId: source.id, columnId: 'apply' }])],
    });
    plan.finished = { [finished.id]: deps.now() };
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 10, activationId: 'a1', fresh: true, nativeBusy: id => id === pendingUser.id });
    const byId = new Map(analysis.members.map(member => [member.taskId, member]));
    expect(byId.get(inProgress.id)?.wakeable).toBe(true);
    expect(byId.get(free.id)?.wakeable).toBe(true);
    expect(byId.get(gated.id)?.reason).toBe('gate-pending');
    expect(byId.get(busy.id)?.reason).toBe('busy');
    expect(byId.get(paused.id)?.reason).toBe('paused');
    expect(byId.get(pendingUser.id)?.reason).toBe('pending-user');
    expect(byId.get(finished.id)?.reason).toBe('finished');
    expect(byId.get(terminal.id)?.reason).toBe('terminal');
    expect(analysis.wakeable.map(member => member.taskId).sort()).toEqual([inProgress.id, free.id].sort());
  });

  it('reports scripted, no-route, and no-slot reasons', () => {
    const hub = hubWith(SCRIPTED_FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const scripted = addTask(hub, deps, 'Scripted');
    const plan = planWith(hub, deps, { ownerTaskId: planner.id, members: [scripted.id] });
    let analysis = wakeAnalysis(hub, plan, { maxParallel: 4, activationId: 'a1', fresh: true });
    expect(analysis.members.find(member => member.taskId === scripted.id)?.reason).toBe('scripted');

    const noRouteHub = sampleHub();
    const noRouteBoard = noRouteHub.boards[0]!;
    const noRouteFlow = ['name: No route', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    allowed_transitions: []', ''].join('\n');
    noRouteBoard.workflowYaml = noRouteFlow;
    noRouteBoard.workflow = parseWorkflow(noRouteFlow);
    const noRoutePlanner = addTask(noRouteHub, deps, 'Planner');
    const stuck = addTask(noRouteHub, deps, 'Stuck');
    const stuckPlan = planWith(noRouteHub, deps, { ownerTaskId: noRoutePlanner.id, members: [stuck.id] });
    analysis = wakeAnalysis(noRouteHub, stuckPlan, { maxParallel: 4, activationId: 'a1', fresh: true });
    expect(analysis.members.find(member => member.taskId === stuck.id)?.reason).toBe('no-route');

    const slotHub = hubWith(FLOW);
    const slotDeps = operationDeps();
    const slotPlanner = addTask(slotHub, slotDeps, 'Planner');
    const first = addTask(slotHub, slotDeps, 'First');
    const second = addTask(slotHub, slotDeps, 'Second');
    const slotPlan = planWith(slotHub, slotDeps, { ownerTaskId: slotPlanner.id, members: [first.id, second.id] });
    const slotAnalysis = wakeAnalysis(slotHub, slotPlan, { maxParallel: 1, activationId: 'a1', fresh: true });
    expect(slotAnalysis.wakeable).toHaveLength(1);
    expect(slotAnalysis.wakeable[0]?.taskId).toBe(first.id);
    expect(slotAnalysis.members.find(member => member.taskId === second.id)?.reason).toBe('no-slot');
  });

  it('reports a relocating project as a reason', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Moving');
    (hub.projects[0] as any).operation = { id: 'relocation', phase: 'queued' };
    const plan = planWith(hub, deps, { ownerTaskId: planner.id, members: [member.id] });
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 4, activationId: 'a1', fresh: true });
    expect(analysis.members.find(value => value.taskId === member.id)?.reason).toBe('relocating');
    expect(analysis.wakeable).toHaveLength(0);
  });

  it('never marks an in-progress member gate-pending behind a later gate', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    move(hub, deps, member, 'apply');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [gate(member.id, 'review', [{ taskId: source.id, columnId: 'done' }])],
    });
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 4, activationId: 'a1', fresh: true });
    const state = analysis.members.find(value => value.taskId === member.id);
    expect(state?.wakeable).toBe(true);
    expect(state?.reason).toBeUndefined();
  });
});

describe('wake on start and slots', () => {
  it('wakes one backlog member and the in-progress members under limit 4 with 3 in progress', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const inProgress = [0, 1, 2].map(index => addTask(hub, deps, 'Working ' + index));
    for (const task of inProgress) move(hub, deps, task, 'apply');
    const backlog = [0, 1, 2, 3, 4].map(index => addTask(hub, deps, 'Ready ' + index));
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: inProgress.map(task => task.id),
      gates: backlog.map(task => gate(task.id)),
    });
    const started = start(hub, plan, deps, { maxParallel: 4, message: 'Begin your work.' });
    const wakes = started.lastActive?.wakes ?? [];
    expect(wakes).toHaveLength(4);
    const wokeIds = wakes.map(wake => wake.taskId);
    for (const task of inProgress) expect(wokeIds).toContain(task.id);
    expect(wokeIds.filter(id => backlog.some(task => task.id === id))).toEqual([backlog[0]!.id]);
    expect(started.lastActive?.activation).toMatchObject({ message: 'Begin your work.', maxParallel: 4 });
    expect(wakes.find(wake => wake.taskId === backlog[0]!.id)?.gateIdsDelivered).toEqual([plan.gates[0]!.id]);
  });

  it('wakes the five in-progress members and no backlog member at limit 4', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const working = [0, 1, 2, 3, 4].map(index => addTask(hub, deps, 'Working ' + index));
    for (const task of working) move(hub, deps, task, 'apply');
    const backlog = [0, 1, 2, 3, 4].map(index => addTask(hub, deps, 'Ready ' + index));
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: working.map(task => task.id),
      gates: backlog.map(task => gate(task.id)),
    });
    const started = start(hub, plan, deps, { maxParallel: 4 });
    const wakes = started.lastActive?.wakes ?? [];
    expect(wakes).toHaveLength(5);
    for (const task of working) expect(wakes.map(wake => wake.taskId)).toContain(task.id);
    for (const task of backlog) expect(wakes.map(wake => wake.taskId)).not.toContain(task.id);
    const analysis = wakeAnalysis(hub, started, { maxParallel: 4, activationId: started.lastActive!.activation!.id });
    expect(analysis.inProgress).toBe(5);
    expect(analysis.wakeCap).toBe(0);
    for (const task of backlog) expect(analysis.members.find(member => member.taskId === task.id)?.reason).toBe('no-slot');
  });

  it('wakes one of three ready members at limit 1 and the earliest proven next', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const first = addTask(hub, deps, 'First');
    const second = addTask(hub, deps, 'Second');
    const third = addTask(hub, deps, 'Third');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [
        gate(first.id, 'apply', [{ taskId: source.id, columnId: 'apply' }]),
        gate(second.id, 'apply', [{ taskId: source.id, columnId: 'apply' }]),
        gate(third.id, 'apply', [{ taskId: source.id, columnId: 'apply' }]),
      ],
    });
    // Prove the milestone so all three gates are satisfied.
    move(hub, deps, source, 'apply');
    const started = start(hub, plan, deps, { maxParallel: 1 });
    expect(started.lastActive?.wakes).toHaveLength(1);
    const woken = started.lastActive!.wakes![0]!.taskId;
    expect([first.id, second.id, third.id]).toContain(woken);
    // Proven milestone time is shared; member order decides, so the first member wakes.
    expect(woken).toBe(first.id);
    // Finishing the woken member frees the slot for the next member in order.
    const current = hub.coordination!.plans.find(value => value.id === plan.id)!;
    finishCoordinationWork(hub, woken, deps);
    const added = recordCoordinationWakes(hub, plan.id, {}, deps);
    expect(added.map(wake => wake.taskId)).toEqual([second.id]);
    expect(current.finished?.[woken]).toBeDefined();
  });

  it('holds an initial-stage exit without a slot and releases it when one opens', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const working = addTask(hub, deps, 'Working');
    const queued = addTask(hub, deps, 'Queued');
    move(hub, deps, working, 'apply');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [working.id],
      gates: [gate(queued.id)],
    });
    start(hub, plan, deps, { maxParallel: 1 });
    const board = hub.boards[0]!;
    const held = evaluateCoordinationEntry(hub, board, queued.id, 'apply');
    expect(held.kind).toBe('hold');
    if (held.kind === 'hold') {
      expect(held.hold.reason).toBe('waiting-for-slot');
      expect(held.hold.missing).toEqual([]);
    }
    // A later-stage transition is never held by the limit.
    expect(evaluateCoordinationEntry(hub, board, working.id, 'done').kind).not.toBe('hold');
    // Free the slot by finishing the working member.
    finishCoordinationWork(hub, working.id, deps);
    const released = evaluateCoordinationEntry(hub, board, queued.id, 'apply');
    expect(released.kind).toBe('release');
  });

  it('orders the slot queue by proof time before activation, not member order, for Start and release', () => {
    const makeScenario = () => {
      const hub = hubWith(FLOW);
      const deps = operationDeps();
      const planner = addTask(hub, deps, 'Planner');
      const sourceA = addTask(hub, deps, 'Source A');
      const sourceB = addTask(hub, deps, 'Source B');
      // First is earlier in member order but its milestone is proven later.
      const first = addTask(hub, deps, 'First');
      const second = addTask(hub, deps, 'Second');
      const plan = planWith(hub, deps, {
        ownerTaskId: planner.id,
        gates: [
          gate(first.id, 'apply', [{ taskId: sourceA.id, columnId: 'apply' }]),
          gate(second.id, 'apply', [{ taskId: sourceB.id, columnId: 'apply' }]),
        ],
      });
      const firstGate = plan.gates.find(value => value.taskId === first.id)!;
      const secondGate = plan.gates.find(value => value.taskId === second.id)!;
      const firstStage = firstGate.prerequisites[0]!.stage.stageIdentity;
      const secondStage = secondGate.prerequisites[0]!.stage.stageIdentity;
      hub.coordination ??= { plans: [], entries: [], releases: [] };
      // Both proofs are earlier than the Start clock (2026) and ordered Second before First.
      hub.coordination.entries.push(
        { entryId: 'entry-a', taskId: sourceA.id, columnId: 'apply', stageIdentity: firstStage, enteredAt: '2025-01-01T00:00:02.000Z', at: '2025-01-01T00:00:02.000Z' },
        { entryId: 'entry-b', taskId: sourceB.id, columnId: 'apply', stageIdentity: secondStage, enteredAt: '2025-01-01T00:00:01.000Z', at: '2025-01-01T00:00:01.000Z' },
      );
      return { hub, deps, planner, first, second, plan };
    };

    // Start wakes the earlier-proven member even though it is later in member order.
    const wakeScenario = makeScenario();
    const started = start(wakeScenario.hub, wakeScenario.plan, wakeScenario.deps, { maxParallel: 1 });
    expect(started.lastActive?.wakes).toHaveLength(1);
    expect(started.lastActive!.wakes![0]!.taskId).toBe(wakeScenario.second.id);
    finishCoordinationWork(wakeScenario.hub, wakeScenario.second.id, wakeScenario.deps);
    const added = recordCoordinationWakes(wakeScenario.hub, wakeScenario.plan.id, {}, wakeScenario.deps);
    expect(added.map(wake => wake.taskId)).toEqual([wakeScenario.first.id]);

    // With the slot occupied, the same proof order releases Second before First.
    const slotScenario = makeScenario();
    const working = addTask(slotScenario.hub, slotScenario.deps, 'Working');
    move(slotScenario.hub, slotScenario.deps, working, 'apply');
    const stored = slotScenario.hub.coordination!.plans.find(value => value.id === slotScenario.plan.id)!;
    stored.members.push(working.id);
    start(slotScenario.hub, stored, slotScenario.deps, { maxParallel: 1 });
    const board = slotScenario.hub.boards[0]!;
    expect(evaluateCoordinationEntry(slotScenario.hub, board, slotScenario.first.id, 'apply').kind).toBe('hold');
    expect(evaluateCoordinationEntry(slotScenario.hub, board, slotScenario.second.id, 'apply').kind).toBe('hold');
    finishCoordinationWork(slotScenario.hub, working.id, slotScenario.deps);
    expect(evaluateCoordinationEntry(slotScenario.hub, board, slotScenario.first.id, 'apply').kind).toBe('hold');
    expect(evaluateCoordinationEntry(slotScenario.hub, board, slotScenario.second.id, 'apply').kind).toBe('release');
  });

  it('holds a gate-less initial-stage exit without a slot and frees it in FIFO order', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const working = addTask(hub, deps, 'Working');
    const gapless = addTask(hub, deps, 'Gapless');
    const laterGated = addTask(hub, deps, 'Later gated');
    move(hub, deps, working, 'apply');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [working.id, gapless.id],
      gates: [gate(laterGated.id, 'review', [{ taskId: working.id, columnId: 'review' }])],
    });
    start(hub, plan, deps, { maxParallel: 1 });
    const board = hub.boards[0]!;
    const gaplessHeld = evaluateCoordinationEntry(hub, board, gapless.id, 'apply');
    expect(gaplessHeld.kind).toBe('hold');
    if (gaplessHeld.kind === 'hold') {
      expect(gaplessHeld.hold.reason).toBe('waiting-for-slot');
      expect(gaplessHeld.hold.gateId).toBeUndefined();
      expect(gaplessHeld.gate).toBeUndefined();
    }
    const laterHeld = evaluateCoordinationEntry(hub, board, laterGated.id, 'apply');
    expect(laterHeld.kind).toBe('hold');
    if (laterHeld.kind === 'hold') {
      expect(laterHeld.hold.reason).toBe('waiting-for-slot');
      expect(laterHeld.hold.gateId).toBeUndefined();
    }
    // A later-stage transition is never held by the slot limit.
    expect(evaluateCoordinationEntry(hub, board, working.id, 'done').kind).toBe('none');
    // Freeing the slot releases the first queued exit only; the next waits for another slot.
    finishCoordinationWork(hub, working.id, deps);
    expect(evaluateCoordinationEntry(hub, board, gapless.id, 'apply').kind).toBe('none');
    expect(evaluateCoordinationEntry(hub, board, laterGated.id, 'apply').kind).toBe('hold');
  });

  it('ignores a woken member own pending transition when evaluating its exit', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = planWith(hub, deps, { ownerTaskId: planner.id, members: [member.id] });
    start(hub, plan, deps, { maxParallel: 1 });
    const board = hub.boards[0]!;
    // The wake reserved the slot; the member's own declared exit still consumes that reservation.
    hub.tasks.find(task => task.id === member.id)!.pendingTransition = {
      id: 'declared', fromColumnId: 'backlog', columnId: 'apply', mode: 'move', status: 'waiting',
    };
    const decision = evaluateCoordinationEntry(hub, board, member.id, 'apply');
    expect(decision.kind).toBe('none');
  });

  it('delivers a gate paragraph with the wake once across Stop and Start and once at entry', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const other = addTask(hub, deps, 'Other');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [other.id],
      gates: [gate(member.id)],
    });
    const gateId = plan.gates[0]!.id;
    start(hub, plan, deps, { maxParallel: 2, message: 'First start.' });
    expect(plan.lastActive?.wakes?.find(wake => wake.taskId === member.id)?.gateIdsDelivered).toEqual([gateId]);
    expect(plan.delivered?.[member.id]?.[gateId]).toBe('wake');
    stopCoordinationPlan(hub, plan.id, {}, deps);
    // A member woken before is not woken again: only the member that was never woken is.
    plan.woken = { [member.id]: plan.woken![member.id]! };
    const fresh = addTask(hub, deps, 'Fresh');
    plan.members.push(fresh.id);
    fillMissingContext(hub, plan.id);
    start(hub, plan, deps, { maxParallel: 4, message: 'Second start.' });
    expect(plan.lastActive?.wakes?.some(wake => wake.taskId === member.id)).toBe(false);
    expect(plan.lastActive?.wakes?.some(wake => wake.taskId === fresh.id)).toBe(true);
    expect(plan.delivered?.[member.id]?.[gateId]).toBe('wake');
    const decision = evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply');
    expect(decision.kind).toBe('release');
    if (decision.kind === 'release') expect(decision.paragraphDelivered).toBe('wake');
  });

  it('does not deliver at a later wake a gate whose paragraph was already committed at entry', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const driver = addTask(hub, deps, 'Driver');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [driver.id],
      gates: [gate(member.id, 'apply', [{ taskId: source.id, columnId: 'apply' }])],
    });
    const gateId = plan.gates[0]!.id;
    // The gate is not satisfied yet: only the driver wakes and no paragraph is delivered.
    start(hub, plan, deps, { maxParallel: 2, message: 'First start.' });
    expect(plan.lastActive?.wakes?.find(wake => wake.taskId === member.id)).toBeUndefined();
    // Its paragraph reaches the card at entry and the committed release records it.
    move(hub, deps, source, 'apply');
    const released = evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply');
    expect(released.kind).toBe('release');
    if (released.kind === 'release') expect(released.paragraphDelivered).toBe('entry');
    commitCoordinationRelease(hub, {
      planId: plan.id, gateId, planRevision: plan.revision, taskId: member.id,
      columnId: 'apply', stageIdentity: plan.gates[0]!.stage.stageIdentity,
      paragraph: plan.gates[0]!.unlockContext, paragraphDelivered: 'entry', outcome: 'no-turn',
    }, deps);
    expect(plan.delivered?.[member.id]?.[gateId]).toBe('entry');
    stopCoordinationPlan(hub, plan.id, {}, deps);
    start(hub, plan, deps, { maxParallel: 2, message: 'Second start.' });
    expect(plan.lastActive?.wakes?.find(wake => wake.taskId === member.id)?.gateIdsDelivered).toEqual([]);
    const later = evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply');
    expect(later.kind).toBe('release');
    if (later.kind === 'release') expect(later.paragraphDelivered).toBe('earlier');
  });

  it('ranks gate-less and gated members with the same activation time across validate, Start and later analysis', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const working = addTask(hub, deps, 'Working');
    const gapless = addTask(hub, deps, 'Gapless');
    const gated = addTask(hub, deps, 'Gated');
    move(hub, deps, working, 'apply');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [working.id, gapless.id],
      gates: [gate(gated.id, 'apply', [{ taskId: source.id, columnId: 'apply' }])],
    });
    // Prove the gated member after the plan's own updatedAt but before Start.
    const proofAt = deps.now();
    const stageIdentity = plan.gates[0]!.prerequisites[0]!.stage.stageIdentity;
    hub.coordination ??= { plans: [], entries: [], releases: [] };
    hub.coordination.entries.push({
      entryId: 'proof', taskId: source.id, columnId: 'apply', stageIdentity,
      enteredAt: proofAt, at: proofAt,
    });
    const validationAt = deps.now();
    const validation = validateCoordinationPlan(hub, plan, { maxParallel: 2, activationAt: validationAt });
    expect(validation.ok).toBe(true);
    const validated = (validation.members ?? []).filter(member => member.wakeable).map(member => member.taskId).sort();
    expect(validated).toContain(working.id);
    expect(validated).toContain(gated.id);
    expect(validated).not.toContain(gapless.id);
    const preview = wakeAnalysis(hub, plan, { maxParallel: 2, activationId: 'preview', fresh: true, activationAt: validationAt });
    expect(preview.wakeable.map(member => member.taskId).sort()).toEqual(validated);
    const started = start(hub, plan, deps, { maxParallel: 2 });
    expect(started.lastActive!.activation!.at > proofAt).toBe(true);
    expect(started.lastActive!.wakes!.map(wake => wake.taskId).sort()).toEqual(validated);
    // A fresh analysis after Start ranks by that same activation time instead of plan.updatedAt,
    // and a member already woken is not woken again: only the member that waited is eligible.
    const after = wakeAnalysis(hub, plan, { maxParallel: 2, activationId: 'after', fresh: true });
    expect(after.wakeable.map(member => member.taskId)).not.toContain(working.id);
    expect(after.wakeable.map(member => member.taskId)).not.toContain(gated.id);
    expect(after.members.find(member => member.taskId === working.id)?.alreadyWoken).toBe(true);
  });

  it('clears the ledger entries of a dropped wake and delivers the paragraph once after reopen', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [gate(member.id)],
    });
    const gateId = plan.gates[0]!.id;
    start(hub, plan, deps, { maxParallel: 2, message: 'First start.' });
    const activationId = plan.lastActive!.activation!.id;
    expect(plan.delivered?.[member.id]?.[gateId]).toBe('wake');
    finishCoordinationWork(hub, member.id, deps);
    expect(dropCoordinationWake(hub, plan.id, activationId, member.id)).toBe(true);
    expect(plan.lastActive?.wakes).toEqual([]);
    expect(plan.delivered?.[member.id]?.[gateId]).toBeUndefined();
    const reopened = patchCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, reopenMembers: [member.id] }, deps);
    stopCoordinationPlan(hub, plan.id, {}, deps);
    const startedAgain = start(hub, reopened.plan, deps, { maxParallel: 2, message: 'Second start.' });
    expect(startedAgain.lastActive?.wakes?.[0]?.gateIdsDelivered).toEqual([gateId]);
    expect(startedAgain.delivered?.[member.id]?.[gateId]).toBe('wake');
  });

  it('delivers a gate paragraph with the wake and never again at entry, in both orders', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const backlog = addTask(hub, deps, 'Backlog');
    const working = addTask(hub, deps, 'Working');
    move(hub, deps, working, 'apply');
    planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [
        gate(backlog.id, 'apply'),
        gate(working.id, 'review', [{ taskId: source.id, columnId: 'done' }]),
      ],
    });
    const stored = hub.coordination!.plans[0]!;
    start(hub, stored, deps, { maxParallel: 4 });
    const board = hub.boards[0]!;
    const backlogWake = stored.lastActive!.wakes!.find(wake => wake.taskId === backlog.id)!;
    expect(backlogWake.gateIdsDelivered).toContain(stored.gates[0]!.id);
    const early = evaluateCoordinationEntry(hub, board, backlog.id, 'apply');
    expect(early.kind).toBe('release');
    if (early.kind === 'release') {
      expect(early.paragraphDelivered).toBe('wake');
      expect(early.paragraph).toContain('Read the prerequisite');
    }
    const workingWake = stored.lastActive!.wakes!.find(wake => wake.taskId === working.id)!;
    expect(workingWake.gateIdsDelivered).toEqual([]);
    move(hub, deps, source, 'done');
    const late = evaluateCoordinationEntry(hub, board, working.id, 'review');
    expect(late.kind).toBe('release');
    if (late.kind === 'release') expect(late.paragraphDelivered).toBe('entry');
  });

  it('refuses Start on an active plan and with no wakeable member', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [gate(member.id, 'apply', [{ taskId: source.id, columnId: 'apply' }])],
    });
    const validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.findings.some(finding => finding.code === 'no-wakeable-member' && finding.message.includes('gate-pending'))).toBe(true);
    }
    expect(() => start(hub, plan, deps)).toThrow(/No member of this plan can be woken/);
    expect(plan.state).toBe('draft');
    // Prove the milestone so the member becomes wakeable; Start succeeds once and is then refused.
    move(hub, deps, source, 'apply');
    expect(validateCoordinationPlan(hub, plan)).toMatchObject({ ok: true });
    const started = start(hub, plan, deps, { maxParallel: 2 });
    expect(started.state).toBe('active');
    expect(started.lastActive?.wakes).toHaveLength(1);
    expect(() => start(hub, plan, deps)).toThrow(/already active/);
  });
});

describe('finished members, Stop halt, live edits, and validation', () => {
  it('finishes idempotently without moving the card and reopens through a patch', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    move(hub, deps, member, 'apply');
    const plan = planWith(hub, deps, { ownerTaskId: planner.id, members: [member.id] });
    start(hub, plan, deps, { maxParallel: 2 });
    const first = finishCoordinationWork(hub, member.id, deps);
    expect(first.changed).toBe(true);
    expect(plan.finished?.[member.id]).toBe(first.result.finishedAt);
    expect(hub.tasks.find(task => task.id === member.id)?.columnId).toBe('apply');
    const second = finishCoordinationWork(hub, member.id, deps);
    expect(second.changed).toBe(false);
    expect(second.result.finishedAt).toBe(first.result.finishedAt);
    const reopen = patchCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, reopenMembers: [member.id] }, deps);
    expect(reopen.changed.reopenedMembers).toEqual([member.id]);
    expect(reopen.plan.finished?.[member.id]).toBeUndefined();
    const outsider = addTask(hub, deps, 'Outsider');
    expect(() => finishCoordinationWork(hub, outsider.id, deps)).toThrow(/not a member/);
  });

  it('halts in-progress members on Stop without halting finished or backlog ones', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const working = addTask(hub, deps, 'Working');
    const finished = addTask(hub, deps, 'Finished');
    const backlog = addTask(hub, deps, 'Backlog');
    move(hub, deps, working, 'apply');
    move(hub, deps, finished, 'apply');
    const plan = planWith(hub, deps, { ownerTaskId: planner.id, members: [working.id, finished.id, backlog.id] });
    start(hub, plan, deps, { maxParallel: 4 });
    finishCoordinationWork(hub, finished.id, deps);
    const stopped = stopCoordinationPlan(hub, plan.id, { haltInFlight: true, message: 'Wrap up.' }, deps);
    expect(stopped.affected).toEqual([working.id]);
    expect(stopped.plan.halts).toEqual([expect.objectContaining({ taskId: working.id, message: 'Wrap up.', confirmed: false })]);
    expect(stopped.plan.state).toBe('stopped');
    expect(() => stopCoordinationPlan(hub, plan.id, {}, deps)).toThrow(/Only an active plan/);
  });

  it('refuses edits to a started gate or woken member and names the offender', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const woken = addTask(hub, deps, 'Woken');
    move(hub, deps, source, 'done');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      members: [woken.id],
      gates: [gate(member.id, 'apply', [{ taskId: source.id, columnId: 'done' }])],
    });
    start(hub, plan, deps, { maxParallel: 4 });
    const gateId = plan.gates[0]!.id;
    // A gate with no release and no pending transition can be changed live.
    const live = patchCoordinationPlan(hub, plan.id, {
      expectedRevision: plan.revision,
      upsertGates: [{ id: gateId, taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Edited live.' }],
    }, deps);
    expect(live.plan.revision).toBe(plan.revision + 1);
    expect(live.changed.editedGates).toEqual([gateId]);
    // Removing a woken member is refused.
    expect(() => patchCoordinationPlan(hub, live.plan.id, { expectedRevision: live.plan.revision, removeMembers: [woken.id] }, deps)).toThrow(woken.id);
    // A started gate (committed release) is refused.
    commitCoordinationRelease(hub, {
      planId: live.plan.id, gateId, planRevision: live.plan.revision, taskId: member.id,
      columnId: 'apply', stageIdentity: live.plan.gates[0]!.stage.stageIdentity, paragraph: 'Delivered.', outcome: 'no-turn',
    }, deps);
    const before = structuredClone(live.plan);
    expect(() => patchCoordinationPlan(hub, live.plan.id, { expectedRevision: live.plan.revision, removeGates: [gateId] }, deps)).toThrow(gateId);
    expect(hub.coordination!.plans.find(value => value.id === live.plan.id)).toEqual(before);
  });

  it('reports no-wakeable-member with per-member reasons and keeps unreachable findings', () => {
    const hub = hubWith(FLOW);
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    move(hub, deps, source, 'done');
    const plan = planWith(hub, deps, {
      ownerTaskId: planner.id,
      gates: [gate(member.id, 'apply', [{ taskId: source.id, columnId: 'review' }])],
    });
    const validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.findings.map(finding => finding.code)).toContain('no-wakeable-member');
      expect(validation.findings.map(finding => finding.code)).not.toContain('unreachable-auto-start');
      expect(validation.findings.map(finding => finding.code)).not.toContain('invalid-limit');
    }
  });
});
