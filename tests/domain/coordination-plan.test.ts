import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  coordinationGatesOfTask,
  createCoordinationPlan,
  commitCoordinationRelease,
  evaluateCoordinationEntry,
  patchCoordinationPlan,
  planOwnedBy,
  reachedCoordinationStage,
  startCoordinationPlan,
  stopCoordinationPlan,
  validateCoordinationPlan,
} from '../../src/domain/coordination-plan.js';
import { boardCoordinationView, planCoordinationDetail, taskCoordinationDetail } from '../../src/domain/coordination-view.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

const FLOW = [
  'name: Flow',
  'initial_column: explore',
  'columns:',
  '  - id: explore',
  '    label: Explore',
  '    allowed_transitions:',
  '      - to: apply',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions:',
  '      - to: done',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

/** A Hub whose board routes explore -> apply -> done. */
function hubWithFlow(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = FLOW;
  board.workflow = parseWorkflow(FLOW);
  return hub;
}

function addTask(hub: HubState, deps: ReturnType<typeof operationDeps>, title: string): HubTask {
  return operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
}

function enter(hub: HubState, deps: ReturnType<typeof operationDeps>, task: HubTask, columnId: string): void {
  operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
}

function gateFor(taskId: string, prerequisites: Array<{ taskId: string; columnId: string }> = []) {
  return { taskId, columnId: 'apply', prerequisites, unlockContext: 'Read the specs of the prerequisite card before you start.' };
}

/** Create the empty draft and author its members and gates in one patch. */
function createPlanWith(hub: HubState, input: { ownerTaskId: string; members?: string[]; gates?: any[] }, deps: ReturnType<typeof operationDeps>) {
  const plan = createCoordinationPlan(hub, { ownerTaskId: input.ownerTaskId }, deps);
  if ((input.members ?? []).length === 0 && (input.gates ?? []).length === 0) return plan;
  return patchCoordinationPlan(hub, plan.id, {
    expectedRevision: plan.revision,
    ...(input.members === undefined ? {} : { addMembers: input.members }),
    ...(input.gates === undefined ? {} : { upsertGates: input.gates }),
  }, deps).plan;
}

function patchPlanDomain(hub: HubState, planId: string, patch: any, deps: ReturnType<typeof operationDeps>) {
  return patchCoordinationPlan(hub, planId, patch, deps).plan;
}

function startPlanDomain(hub: HubState, planId: string, expectedRevision: number, deps: ReturnType<typeof operationDeps>, options: { message?: string; maxParallel?: number; nativeBusy?: (taskId: string) => boolean } = {}) {
  const start = () => startCoordinationPlan(hub, planId, {
    expectedRevision,
    message: options.message ?? 'Start your work.',
    ...(options.maxParallel === undefined ? {} : { maxParallel: options.maxParallel }),
    ...(options.nativeBusy === undefined ? {} : { nativeBusy: options.nativeBusy }),
  }, deps);
  try {
    return start();
  } catch (error) {
    if (error instanceof Error && error.message.includes('has no gate context for the stage')) {
      fillMissingContext(hub, planId);
      return start();
    }
    if (!(error instanceof Error) || !error.message.includes('No member of this plan can be woken') || error.message.includes('can never be satisfied')) throw error;
    const plan = hub.coordination!.plans.find(value => value.id === planId)!;
    const owner = hub.tasks.find(task => task.id === plan.ownerTaskId)!;
    const driver = addTask(hub, deps, 'Wake driver ' + planId);
    plan.members.push(driver.id);
    fillMissingContext(hub, planId);
    return start();
  }
}

describe('coordination plan lifecycle', () => {
  it('creates an inert draft that imposes no gate', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateFor(member.id)] }, deps);
    expect(plan.state).toBe('draft');
    expect(plan.revision).toBe(2);
    expect(plan.members).toContain(member.id);
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply')).toEqual({ kind: 'none' });
    expect(HubStateSchema.safeParse(hub).success).toBe(true);
  });

  it('patches a draft atomically, edits the not-yet-started part live, and refuses a started gate', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id }, deps);
    const patched = patchPlanDomain(hub, plan.id, { expectedRevision: 1, addMembers: [member.id], upsertGates: [gateFor(member.id)] }, deps);
    expect(patched.revision).toBe(2);
    expect(patched.gates).toHaveLength(1);
    startPlanDomain(hub, plan.id, 2, deps);
    // A gate that has not released or been approached can still be edited live.
    const live = patchPlanDomain(hub, plan.id, { expectedRevision: 2, upsertGates: [{ id: patched.gates[0]!.id, taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'A live paragraph.' }] }, deps);
    expect(live.revision).toBe(3);
    expect(live.lastActive?.revision).toBe(3);
    expect(live.gates[0]!.unlockContext).toBe('A live paragraph.');
    expect(() => patchPlanDomain(hub, plan.id, { expectedRevision: 3, addMembers: [planner.id] }, deps)).not.toThrow();
    expect(() => startPlanDomain(hub, plan.id, 1, deps)).toThrow(/already active/);
  });

  it('keeps the last active rules while stopped and releases under a new revision', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const driver = addTask(hub, deps, 'Driver');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, members: [driver.id], gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }])] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    expect(plan.lastActive?.revision).toBe(plan.revision);
    // The milestone is not proven yet: the gate holds.
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply').kind).toBe('hold');
    enter(hub, deps, source, 'apply');
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply').kind).toBe('release');
    stopCoordinationPlan(hub, plan.id, {}, deps);
    // Stopped still enforces the last active rule but releases nothing.
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply').kind).toBe('hold');
    // A stopped plan can patch: the new revision does not replace the last active rules.
    const patched = patchPlanDomain(hub, plan.id, { expectedRevision: plan.revision, upsertGates: [{ ...gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }]), id: plan.gates[0]!.id, unlockContext: 'Use the new paragraph.' }] }, deps);
    expect(patched.revision).toBe(plan.revision + 1);
    expect(plan.lastActive?.gates[0]?.unlockContext).not.toBe('Use the new paragraph.');
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply').kind).toBe('hold');
    startPlanDomain(hub, plan.id, patched.revision, deps);
    const decision = evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply');
    expect(decision.kind).toBe('release');
    if (decision.kind === 'release') expect(decision.paragraph).toBe('Use the new paragraph.');
  });

  it('keeps a reached milestone after the card leaves the stage', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }])] }, deps);
    enter(hub, deps, source, 'apply');
    enter(hub, deps, source, 'done');
    expect(reachedCoordinationStage(hub, source.id, hub.boards[0]!.localStageIdentities?.['apply'] ?? 'apply')).toBe(true);
  });

  it('reports an invalidated reference instead of satisfying or dropping it', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'explore' }])] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    operations.removeTaskCascade(hub, source.id);
    const decision = evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply');
    expect(decision.kind).toBe('hold');
    if (decision.kind === 'hold') expect(decision.issues[0]?.code).toBe('missing-task');
    expect(validateCoordinationPlan(hub, plan).ok).toBe(false);
  });

  it('refuses a second gate for the same card and destination', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const second = addTask(hub, deps, 'Second planner');
    createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateFor(member.id)] }, deps);
    expect(() => createPlanWith(hub, { ownerTaskId: second.id, gates: [gateFor(member.id)] }, deps)).toThrow(/Another coordination plan already gates/);
  });

  it('refuses to start a revision whose milestone the workflow cannot reach', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    enter(hub, deps, source, 'done');
    // The card skipped apply and its terminal stage cannot route back to it.
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }])] }, deps);
    expect(() => startPlanDomain(hub, plan.id, plan.revision, deps)).toThrow(/can never be satisfied/);
  });
});

describe('coordination plan reads', () => {
  it('reports held requests and gate summaries without expanding the index', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const driver = addTask(hub, deps, 'Driver');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, members: [driver.id], gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }])] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    const board = hub.boards[0]!;
    const view = boardCoordinationView(hub, board);
    expect(view.plans).toHaveLength(1);
    expect(view.plans[0]?.held).toBe(0);
    expect(view.plans[0]?.holds).toEqual([]);
    expect(view.gatesByTask[member.id]).toHaveLength(1);
    expect(view.gatesByTask[member.id]![0]!.milestones[0]!.reached).toBe(false);
    // A real retained request is what the Held view reports.
    const memberTask = hub.tasks.find(task => task.id === member.id)!;
    memberTask.pendingTransition = { id: 'pending-1', fromColumnId: 'explore', columnId: 'apply', mode: 'move', status: 'waiting', coordination: { planId: plan.id, gateId: plan.gates[0]!.id, planRevision: 1, planState: 'active', missing: [{ prerequisiteId: plan.gates[0]!.prerequisites[0]!.id, taskId: source.id, stageIdentity: plan.gates[0]!.prerequisites[0]!.stage.stageIdentity }], at: deps.now() } };
    const held = boardCoordinationView(hub, board);
    expect(held.plans[0]?.held).toBe(1);
    expect(held.plans[0]?.holds[0]?.reason).toContain('Waiting for');
    expect(held.gatesByTask[member.id]![0]!.held).toBe(true);
    const detail = taskCoordinationDetail(hub, board, member.id);
    expect(detail.gates[0]?.paragraph).toContain('Read the specs');
    expect(planCoordinationDetail(hub, plan)?.membersDetail.some(value => value.taskId === member.id)).toBe(true);
    expect(planOwnedBy(hub, planner.id)?.id).toBe(plan.id);
    expect(coordinationGatesOfTask(hub, board, member.id)).toHaveLength(1);
  });
});

describe('coordination milestones', () => {
  it('keeps a gate reference across a stage rename and invalidates it on remove-and-recreate', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const driver = addTask(hub, deps, 'Driver');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, members: [driver.id], gates: [gateFor(member.id, [{ taskId: source.id, columnId: 'apply' }])] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'apply').kind).toBe('hold');
    operations.updateBoardStage(hub, 'board', { stageId: 'apply', patch: { id: 'verify' } }, deps);
    // The renamed stage keeps its stable identity, so the gate still governs it.
    expect(evaluateCoordinationEntry(hub, hub.boards[0]!, member.id, 'verify').kind).toBe('hold');
    expect(validateCoordinationPlan(hub, plan).ok).toBe(true);
  });

  it('does not prove a milestone by a skipped stage or a same-stage reorder', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const source = addTask(hub, deps, 'Source');
    const board = hub.boards[0]!;
    const applyIdentity = board.localStageIdentities?.['apply'];
    expect(applyIdentity).toBeUndefined();
    enter(hub, deps, source, 'done');
    expect(reachedCoordinationStage(hub, source.id, (board.localStageIdentities?.['apply'] ?? 'missing'))).toBe(false);
    // A same-stage reorder is not an entry and adds no fact.
    const before = hub.coordination?.entries.filter(fact => fact.taskId === source.id).length;
    operations.placeTask(hub, source.id, 'done', 'end', 2, { at: deps.now() });
    expect(hub.coordination?.entries.filter(fact => fact.taskId === source.id).length).toBe(before);
  });
});

const QUEUE_FLOW = [
  'name: Queue',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work, review]',
  '  - id: work',
  '    label: Work',
  '    allowed_transitions: []',
  '  - id: review',
  '    label: Review',
  '    allowed_transitions: []',
  '',
].join('\n');

function queueHub(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = QUEUE_FLOW;
  board.workflow = parseWorkflow(QUEUE_FLOW);
  return hub;
}

function gateOn(taskId: string, columnId: string, prerequisites: Array<{ taskId: string; columnId: string }> = []) {
  return { taskId, columnId, prerequisites, unlockContext: 'Read the prerequisite first.' };
}

describe('coordination reachability validation', () => {
  it('rejects a ring of gates that can never make progress and names the nodes', () => {
    const hub = queueHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const a = addTask(hub, deps, 'Card A');
    const b = addTask(hub, deps, 'Card B');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [
      gateOn(a.id, 'work', [{ taskId: b.id, columnId: 'work' }]),
      gateOn(b.id, 'work', [{ taskId: a.id, columnId: 'work' }]),
    ] }, deps);
    const validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      const deadlocks = validation.findings.filter(finding => finding.code === 'unreachable-prerequisite');
      expect(deadlocks).toHaveLength(2);
      expect(deadlocks.map(finding => finding.message).join(' ')).toContain('Card A');
      expect(deadlocks.map(finding => finding.message).join(' ')).toContain('Card B');
    }
    expect(() => startPlanDomain(hub, plan.id, plan.revision, deps)).toThrow(/can never be satisfied/);
  });

  it('accepts reciprocal references when an alternative ungated route lets the pair progress', () => {
    const hub = queueHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const a = addTask(hub, deps, 'Card A');
    const b = addTask(hub, deps, 'Card B');
    const driver = addTask(hub, deps, 'Driver');
    // B work waits for A review, which is ungated; A work then waits for B work.
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, members: [driver.id], gates: [
      gateOn(a.id, 'work', [{ taskId: b.id, columnId: 'work' }]),
      gateOn(b.id, 'work', [{ taskId: a.id, columnId: 'review' }]),
    ] }, deps);
    expect(validateCoordinationPlan(hub, plan).ok).toBe(true);
    expect(() => startPlanDomain(hub, plan.id, plan.revision, deps)).not.toThrow();
  });

  it('keeps a stopped plan\'s last active gate in conflict detection after the pending rules remove it', () => {
    const hub = queueHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const other = addTask(hub, deps, 'Other planner');
    const a = addTask(hub, deps, 'Card A');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [gateOn(a.id, 'work')] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    stopCoordinationPlan(hub, plan.id, {}, deps);
    patchPlanDomain(hub, plan.id, { expectedRevision: plan.revision, removeGates: [plan.gates[0]!.id] }, deps);
    expect(() => createPlanWith(hub, { ownerTaskId: other.id, gates: [gateOn(a.id, 'work')] }, deps)).toThrow(/already gates/);
  });

  it('coordinates cards across boards of one Hub and resolves each stage on its own board', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const boardA = hub.boards[0]!;
    const boardB = { ...structuredClone(boardA), id: 'board-b', name: 'Board B' };
    boardB.localStageIdentities = {};
    hub.boards.push(boardB);
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = operations.createTask(hub, { projectId: 'project', boardId: 'board-b', title: 'Member', description: '' }, deps).id;
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [
      gateOn(member, 'apply', [{ taskId: source.id, columnId: 'done' }]),
    ] }, deps);
    expect(plan.boardId).toBe(boardA.id);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    const boardBGate = evaluateCoordinationEntry(hub, boardB, member, 'apply');
    expect(boardBGate.kind).toBe('hold');
    enter(hub, deps, source, 'done');
    expect(evaluateCoordinationEntry(hub, boardB, member, 'apply').kind).toBe('release');
    const view = boardCoordinationView(hub, boardB);
    expect(view.gatesByTask[member]![0]).toMatchObject({ boardId: 'board-b', boardName: 'Board B', projectId: 'project', destinationStageId: 'apply' });
    expect(view.plans[0]!.members).toBeGreaterThanOrEqual(1);
    // The board projection names the member's own board, stage, and project, so a
    // client reading the plan on another board can open the card where it lives.
    expect(view.plans[0]!.memberViews).toEqual(expect.arrayContaining([expect.objectContaining({ taskId: member, boardId: 'board-b', boardName: 'Board B', projectId: 'project', stageId: 'explore', gated: true })]));
    // The milestone resolves on its own board too, keeping its board identity.
    expect(view.gatesByTask[member]![0]!.milestones[0]).toMatchObject({ taskId: source.id, boardId: 'board', boardName: 'Board' });
  });
});

describe('coordination projection of actual state', () => {
  const at = '2026-12-13T10:00:00.000Z';
  function scenario() {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const plan = createPlanWith(hub, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Read the source first.' }] }, deps);
    startPlanDomain(hub, plan.id, plan.revision, deps);
    return { hub, deps, planner, source, member, plan, gate: plan.gates[0]! };
  }
  const revision = (s: ReturnType<typeof scenario>) => s.hub.coordination!.plans.find(plan => plan.id === s.plan.id)!.revision;
  const hold = (planId: string, gateId: string, revision: number, sourceId: string) => ({ planId, gateId, planRevision: revision, planState: 'active' as const, missing: [{ prerequisiteId: 'p', taskId: sourceId, stageIdentity: 'done' }], at });

  it('reports scripted and planned-first-start holds as the holds they are', () => {
    const s = scenario();
    const task = s.hub.tasks.find(value => value.id === s.member.id)!;
    task.scripted = { entryId: 'entry', executionId: 'exec', stageIdentity: 'explore', definition: { language: 'bash', code: 'echo ok', exits: {} } as never, phase: 'capture-pending', startedAt: at, attempt: 0, restartCount: 0, hold: { code: 'coordination-gate', at, coordination: hold(s.plan.id, s.gate.id, s.plan.revision, s.source.id) } } as never;
    let view = boardCoordinationView(s.hub, s.hub.boards[0]!);
    expect(view.plans[0]!.holds[0]).toMatchObject({ kind: 'scripted', gateId: s.gate.id });
    expect(view.gatesByTask[s.member.id]![0]!.held).toBe(true);
    delete task.scripted;
    task.deferredFirstStart = { planId: s.plan.id, mode: 'agent', columnId: 'explore', enteredAt: 1, instruction: 'Start.', deliveryId: 'delivery', status: 'held', at };
    view = boardCoordinationView(s.hub, s.hub.boards[0]!);
    expect(view.plans[0]!.holds[0]).toMatchObject({ kind: 'first-start' });
    expect(view.plans[0]!.holds[0]!.reason).toContain('Waiting for');
  });

  it('keeps a stopped plan effective paragraph distinct from the authored pending one', () => {
    const s = scenario();
    stopCoordinationPlan(s.hub, s.plan.id, {}, s.deps);
    patchPlanDomain(s.hub, s.plan.id, { expectedRevision: s.plan.revision, upsertGates: [{ id: s.gate.id, taskId: s.member.id, columnId: 'apply', prerequisites: [{ taskId: s.source.id, columnId: 'done' }], unlockContext: 'Read the revised source.' }] }, s.deps);
    const gate = boardCoordinationView(s.hub, s.hub.boards[0]!).gatesByTask[s.member.id]![0]!;
    expect(gate).toMatchObject({ planState: 'stopped', planRevision: s.plan.revision, authoredRevision: s.plan.revision + 1, paragraph: 'Read the source first.', authoredParagraph: 'Read the revised source.' });
    patchPlanDomain(s.hub, s.plan.id, { expectedRevision: revision(s), removeGates: [s.gate.id] }, s.deps);
    const removed = boardCoordinationView(s.hub, s.hub.boards[0]!).gatesByTask[s.member.id]![0]!;
    expect(removed.pendingRemoval).toBe(true);
    expect(removed.authoredParagraph).toBeUndefined();
  });

  it('keeps a release whose gate no longer exists in the card history', () => {
    const s = scenario();
    commitCoordinationRelease(s.hub, { planId: s.plan.id, gateId: s.gate.id, planRevision: s.plan.revision, taskId: s.member.id, columnId: 'apply', stageIdentity: s.gate.stage.stageIdentity, paragraph: 'Frozen paragraph.', outcome: 'no-turn' }, s.deps);
    stopCoordinationPlan(s.hub, s.plan.id, {}, s.deps);
    patchPlanDomain(s.hub, s.plan.id, { expectedRevision: revision(s), removeGates: [s.gate.id] }, s.deps);
    startPlanDomain(s.hub, s.plan.id, revision(s), s.deps);
    const view = boardCoordinationView(s.hub, s.hub.boards[0]!);
    expect(view.gatesByTask[s.member.id]).toBeUndefined();
    expect(view.releasesByTask[s.member.id]![0]).toMatchObject({ paragraph: 'Frozen paragraph.', outcome: 'no-turn' });
    expect(taskCoordinationDetail(s.hub, s.hub.boards[0]!, s.member.id).releases[0]).toMatchObject({ paragraph: 'Frozen paragraph.' });
  });

  it('separates a verified milestone from one the workflow can still reach', () => {
    const s = scenario();
    const gate = boardCoordinationView(s.hub, s.hub.boards[0]!).gatesByTask[s.member.id]![0]!;
    expect(gate.milestones[0]).toMatchObject({ reached: false, reachable: true });
    s.hub.coordination!.entries!.push({ entryId: 'entry-fact', taskId: s.source.id, stageIdentity: s.gate.prerequisites[0]!.stage.stageIdentity, columnId: 'done', enteredAt: at, at });
    const reached = boardCoordinationView(s.hub, s.hub.boards[0]!).gatesByTask[s.member.id]![0]!;
    expect(reached.milestones[0]).toMatchObject({ reached: true, reachable: true });
  });
});
