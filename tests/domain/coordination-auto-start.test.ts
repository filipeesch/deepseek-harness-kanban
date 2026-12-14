import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  autoStartCandidates,
  commitCoordinationRelease,
  createCoordinationPlan,
  patchCoordinationPlan,
  startCoordinationPlan,
  stopCoordinationPlan,
  validateCoordinationPlan,
} from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { COORDINATION_LIMITS } from '../../src/shared/coordination.js';
import { operationDeps, sampleHub } from './hub-helpers.js';

const FLOW = [
  'name: Flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply, done]',
  '  - id: apply',
  '    label: Apply',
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

function addTask(hub: HubState, deps: ReturnType<typeof operationDeps>, title: string): HubTask {
  return operations.createTask(hub, { boardId: 'board', projectId: 'project', title, description: '' }, deps);
}

function enter(hub: HubState, deps: ReturnType<typeof operationDeps>, task: HubTask, columnId: string): void {
  operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
}

function gate(taskId: string, extra: Record<string, unknown> = {}) {
  return { taskId, columnId: 'apply', prerequisites: [], unlockContext: 'Read the prerequisites first.', ...extra };
}

describe('coordination automatic-start data and validation', () => {
  it('loads a stored Hub without the new fields unchanged and survives a round trip with them', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const created = createCoordinationPlan(hub, { ownerTaskId: planner.id, maxInProgress: 3, gates: [gate(member.id, { autoStart: true })] }, deps);
    expect(created.maxInProgress).toBe(3);
    expect(created.gates[0]!.autoStart).toBe(true);
    const parsed = HubStateSchema.parse(JSON.parse(JSON.stringify(hub)));
    expect(parsed.coordination?.plans[0]?.maxInProgress).toBe(3);
    expect(parsed.coordination?.plans[0]?.gates[0]?.autoStart).toBe(true);

    // A stored plan authored before the fields existed keeps its shape and loads unchanged.
    const legacy = hubWithFlow();
    const legacyDeps = operationDeps();
    const legacyPlanner = addTask(legacy, legacyDeps, 'Planner');
    const legacyMember = addTask(legacy, legacyDeps, 'Member');
    const legacyPlan = createCoordinationPlan(legacy, { ownerTaskId: legacyPlanner.id, gates: [gate(legacyMember.id)] }, legacyDeps);
    delete (legacyPlan as { maxInProgress?: number }).maxInProgress;
    delete (legacyPlan.gates[0] as { autoStart?: boolean }).autoStart;
    const legacyParsed = HubStateSchema.parse(JSON.parse(JSON.stringify(legacy)));
    expect(legacyParsed.coordination?.plans[0]?.maxInProgress).toBeUndefined();
    expect(legacyParsed.coordination?.plans[0]?.gates[0]?.autoStart).toBeUndefined();
  });

  it('freezes the limit and opt-in with the revision and refuses active or stale edits', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const other = addTask(hub, deps, 'Other planner');
    const member = addTask(hub, deps, 'Member');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, maxInProgress: 2, gates: [gate(member.id, { autoStart: true })] }, deps);
    expect(() => createCoordinationPlan(hub, { ownerTaskId: other.id, maxInProgress: 0 }, deps)).toThrow(/max in progress/);
    expect(() => createCoordinationPlan(hub, { ownerTaskId: other.id, maxInProgress: 21 }, deps)).toThrow(/max in progress/);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    expect(plan.lastActive?.maxInProgress).toBe(2);
    expect(plan.lastActive?.gates[0]?.autoStart).toBe(true);
    expect(() => patchCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, maxInProgress: 5 }, deps)).toThrow(/Stop the plan/);
    stopCoordinationPlan(hub, plan.id, deps);
    expect(() => patchCoordinationPlan(hub, plan.id, { expectedRevision: 99, maxInProgress: 5 }, deps)).toThrow(/reviewed revision/);
    const patched = patchCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, maxInProgress: 5, upsertGates: [{ id: plan.gates[0]!.id, taskId: member.id, columnId: 'apply', unlockContext: 'Revised paragraph.', autoStart: false }] }, deps);
    expect(patched.revision).toBe(2);
    // The stopped plan still enforces its last active revision until Start.
    expect(plan.lastActive?.maxInProgress).toBe(2);
    expect(plan.lastActive?.gates[0]?.autoStart).toBe(true);
    startCoordinationPlan(hub, plan.id, patched.revision, deps);
    const current = hub.coordination!.plans.find(value => value.id === plan.id)!;
    expect(current.lastActive?.maxInProgress).toBe(5);
    expect(current.lastActive?.gates[0]?.autoStart).toBe(false);
  });

  it('validates the limit range and an unreachable automatic-start destination', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, maxInProgress: 1, gates: [gate(member.id, { autoStart: true })] }, deps);
    expect(validateCoordinationPlan(hub, plan).ok).toBe(true);
    plan.maxInProgress = COORDINATION_LIMITS.maxInProgress;
    expect(validateCoordinationPlan(hub, plan).ok).toBe(true);
    plan.maxInProgress = 0;
    let validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) expect(validation.findings.some(finding => finding.code === 'invalid-limit')).toBe(true);
    plan.maxInProgress = 1.5;
    validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) expect(validation.findings.some(finding => finding.code === 'invalid-limit')).toBe(true);
    plan.maxInProgress = 2;

    // A terminal member has no configured route back to apply.
    enter(hub, deps, member, 'done');
    validation = validateCoordinationPlan(hub, plan);
    expect(validation.ok).toBe(false);
    if (!validation.ok) expect(validation.findings.some(finding => finding.code === 'unreachable-auto-start' && finding.gateId === plan.gates[0]!.id)).toBe(true);
    expect(() => startCoordinationPlan(hub, plan.id, plan.revision, deps)).toThrow(/cannot start automatically/);
    // The same unreachable destination is fine for a gate without the opt-in.
    delete (plan.gates[0] as { autoStart?: boolean }).autoStart;
    expect(validateCoordinationPlan(hub, plan).ok).toBe(true);
  });
});

const FLEX_FLOW = [
  'name: Flex flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions: [review]',
  '  - id: review',
  '    label: Review',
  '    allowed_transitions: [apply, done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

function flexHub(): HubState {
  const hub = sampleHub();
  const board = hub.boards[0]!;
  board.workflowYaml = FLEX_FLOW;
  board.workflow = parseWorkflow(FLEX_FLOW);
  return hub;
}

describe('automatic-start durable admission (R-1)', () => {
  it('never re-arms a gate with a committed release after Stop/Start or a back route', () => {
    const hub = flexHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const member = addTask(hub, deps, 'Member');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Start once.', autoStart: true }] }, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    enter(hub, deps, member, 'apply');
    commitCoordinationRelease(hub, { planId: plan.id, gateId: plan.gates[0]!.id, planRevision: plan.revision, taskId: member.id, columnId: 'apply', stageIdentity: plan.gates[0]!.stage.stageIdentity, paragraph: 'Start once.', outcome: 'no-turn' }, deps);
    enter(hub, deps, member, 'review');
    expect(autoStartCandidates(hub).plans.find(value => value.planId === plan.id)?.candidates).toEqual([]);
    stopCoordinationPlan(hub, plan.id, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    expect(autoStartCandidates(hub).plans.find(value => value.planId === plan.id)?.candidates).toEqual([]);
    expect(hub.coordination!.releases.filter(release => release.taskId === member.id)).toHaveLength(1);
  });

  it('stays admitted when a milestone card leaves and re-enters its milestone stage', () => {
    const hub = flexHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const source = addTask(hub, deps, 'Source');
    const member = addTask(hub, deps, 'Member');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'apply' }], unlockContext: 'Start after Source.', autoStart: true }] }, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    enter(hub, deps, source, 'apply');
    expect(autoStartCandidates(hub).plans.find(value => value.planId === plan.id)?.candidates).toHaveLength(1);
    enter(hub, deps, member, 'apply');
    commitCoordinationRelease(hub, { planId: plan.id, gateId: plan.gates[0]!.id, planRevision: plan.revision, taskId: member.id, columnId: 'apply', stageIdentity: plan.gates[0]!.stage.stageIdentity, paragraph: 'Start after Source.', outcome: 'no-turn' }, deps);
    enter(hub, deps, member, 'review');
    enter(hub, deps, source, 'review');
    enter(hub, deps, source, 'apply');
    expect(autoStartCandidates(hub).plans.find(value => value.planId === plan.id)?.candidates).toEqual([]);
  });

  it('keeps the same gate admitted across Stop, patch, Start while a new gate still starts', () => {
    const hub = flexHub();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const first = addTask(hub, deps, 'First');
    const second = addTask(hub, deps, 'Second');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, gates: [{ taskId: first.id, columnId: 'apply', prerequisites: [], unlockContext: 'First once.', autoStart: true }] }, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    const firstGate = plan.gates[0]!;
    enter(hub, deps, first, 'apply');
    commitCoordinationRelease(hub, { planId: plan.id, gateId: firstGate.id, planRevision: plan.revision, taskId: first.id, columnId: 'apply', stageIdentity: firstGate.stage.stageIdentity, paragraph: 'First once.', outcome: 'no-turn' }, deps);
    stopCoordinationPlan(hub, plan.id, deps);
    const patched = patchCoordinationPlan(hub, plan.id, {
      expectedRevision: plan.revision,
      upsertGates: [{ id: firstGate.id, taskId: first.id, columnId: 'apply', prerequisites: [], unlockContext: 'First paragraph revised.', autoStart: true }],
      addMembers: [second.id],
    }, deps);
    const withSecond = patchCoordinationPlan(hub, plan.id, {
      expectedRevision: patched.revision,
      upsertGates: [{ taskId: second.id, columnId: 'apply', prerequisites: [], unlockContext: 'Second may start.', autoStart: true }],
    }, deps);
    startCoordinationPlan(hub, plan.id, withSecond.revision, deps);
    const candidates = autoStartCandidates(hub).plans.find(value => value.planId === plan.id)!.candidates;
    expect(candidates.map(candidate => candidate.taskId)).toEqual([second.id]);
    expect(candidates.some(candidate => candidate.taskId === first.id)).toBe(false);
  });
});

describe('automatic-start candidates', () => {
  interface ScenarioGate {
    memberIndex?: number;
    autoStart?: boolean;
    prerequisites?: Array<{ taskId: string; columnId: string }>;
    paragraph?: string;
  }
  function scenario(gates: ScenarioGate[], options: { maxInProgress?: number; state?: 'draft' | 'active' | 'stopped' } = {}) {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const members = ['First', 'Second', 'Third'].map(title => addTask(hub, deps, title));
    const plan = createCoordinationPlan(hub, {
      ownerTaskId: planner.id,
      ...(options.maxInProgress === undefined ? {} : { maxInProgress: options.maxInProgress }),
      gates: gates.map(entry => ({
        taskId: members[Number(entry.memberIndex ?? 0)]!.id,
        columnId: 'apply',
        prerequisites: entry.prerequisites ?? [],
        unlockContext: String(entry.paragraph ?? 'Paragraph.'),
        ...(entry.autoStart === undefined ? {} : { autoStart: entry.autoStart }),
      })),
    }, deps);
    if (options.state !== 'draft') startCoordinationPlan(hub, plan.id, plan.revision, deps);
    if (options.state === 'stopped') stopCoordinationPlan(hub, plan.id, deps);
    return { hub, deps, planner, members, plan };
  }

  it('starts nothing without opt-in, for a draft, or for a stopped plan', () => {
    const noOptIn = scenario([{ memberIndex: 0 }]);
    expect(autoStartCandidates(noOptIn.hub).candidates).toEqual([]);
    expect(autoStartCandidates(noOptIn.hub, () => false).candidates).toEqual([]);
    const draft = scenario([{ memberIndex: 0, autoStart: true }], { state: 'draft' });
    expect(autoStartCandidates(draft.hub).candidates).toEqual([]);
    expect(autoStartCandidates(draft.hub).plans).toEqual([]);
    const stopped = scenario([{ memberIndex: 0, autoStart: true }], { state: 'stopped' });
    expect(autoStartCandidates(stopped.hub).candidates).toEqual([]);
    expect(autoStartCandidates(stopped.hub).plans).toEqual([]);
  });

  it('skips a busy or paused member and a member with no direct eligible route', () => {
    const { hub, deps, members, plan } = scenario([
      { memberIndex: 0, autoStart: true },
      { memberIndex: 1, autoStart: true },
      { memberIndex: 2, autoStart: true },
    ], { maxInProgress: 10 });
    members[0]!.autoMode = { enabled: true, hold: { reason: 'wait', at: deps.now() } };
    members[1]!.pendingTransition = { id: 'pending', fromColumnId: 'backlog', columnId: 'done', mode: 'move', status: 'waiting' };
    enter(hub, deps, members[2]!, 'done');
    const analysis = autoStartCandidates(hub);
    const result = analysis.plans.find(value => value.planId === plan.id)!;
    expect(result.candidates).toEqual([]);
    expect(result.skipped.map(skip => [skip.taskId, skip.reason])).toEqual(expect.arrayContaining([
      [members[0]!.id, 'busy'],
      [members[1]!.id, 'busy'],
    ]));
    expect(result.skipped.find(skip => skip.taskId === members[2]!.id)?.reason).toBe('not-startable');
    // Busy and not-startable gates are never candidates.
    expect(result.skipped.some(skip => skip.reason === 'busy')).toBe(true);
  });

  it('applies the in-progress limit with FIFO order and reports no-slot for the rest', () => {
    const { hub, plan, members } = scenario([
      { memberIndex: 0, autoStart: true },
      { memberIndex: 1, autoStart: true },
      { memberIndex: 2, autoStart: true },
    ], { maxInProgress: 1 });
    const analysis = autoStartCandidates(hub);
    const result = analysis.plans.find(value => value.planId === plan.id)!;
    expect(result.slots).toEqual({ used: 0, limit: 1 });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]!.taskId).toBe(members[0]!.id);
    expect(result.skipped.filter(skip => skip.reason === 'no-slot').map(skip => skip.taskId)).toEqual([members[1]!.id, members[2]!.id]);
  });

  it('counts members already in progress and starts nothing when the count is at or above the limit', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const active = addTask(hub, deps, 'Active');
    const waiting = addTask(hub, deps, 'Waiting');
    enter(hub, deps, active, 'apply');
    const plan = createCoordinationPlan(hub, { ownerTaskId: planner.id, maxInProgress: 1, members: [active.id], gates: [gate(waiting.id, { autoStart: true })] }, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    const result = autoStartCandidates(hub).plans.find(value => value.planId === plan.id)!;
    expect(result.slots).toEqual({ used: 1, limit: 1 });
    expect(result.candidates).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ taskId: waiting.id, reason: 'no-slot' })]);
  });

  it('orders satisfied gates by the last proven prerequisite fact and omits an already admitted destination', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const planner = addTask(hub, deps, 'Planner');
    const sourceA = addTask(hub, deps, 'Source A');
    const sourceB = addTask(hub, deps, 'Source B');
    const first = addTask(hub, deps, 'First');
    const second = addTask(hub, deps, 'Second');
    const admitted = addTask(hub, deps, 'Admitted');
    const plan = createCoordinationPlan(hub, {
      ownerTaskId: planner.id,
      maxInProgress: 10,
      gates: [
        { taskId: first.id, columnId: 'apply', prerequisites: [{ taskId: sourceA.id, columnId: 'done' }], unlockContext: 'First paragraph.', autoStart: true },
        { taskId: second.id, columnId: 'apply', prerequisites: [{ taskId: sourceB.id, columnId: 'done' }], unlockContext: 'Second paragraph.', autoStart: true },
        { taskId: admitted.id, columnId: 'apply', prerequisites: [], unlockContext: 'Already started.', autoStart: true },
      ],
    }, deps);
    startCoordinationPlan(hub, plan.id, plan.revision, deps);
    enter(hub, deps, sourceA, 'done');
    enter(hub, deps, sourceB, 'done');
    enter(hub, deps, admitted, 'apply');
    const candidates = autoStartCandidates(hub).candidates;
    expect(candidates.map(candidate => candidate.taskId)).toEqual([first.id, second.id]);
    expect(candidates.find(candidate => candidate.taskId === admitted.id)).toBeUndefined();
  });

  it('reports an invalid gate as invalid rather than startable', () => {
    const { hub, plan, members } = scenario([{ memberIndex: 0, autoStart: true }]);
    operations.removeTaskCascade(hub, members[0]!.id);
    const result = autoStartCandidates(hub).plans.find(value => value.planId === plan.id);
    expect(result?.skipped).toEqual([expect.objectContaining({ reason: 'invalid' })]);
  });
});
