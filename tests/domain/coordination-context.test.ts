import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  createCoordinationPlan,
  missingContextFindings,
  patchCoordinationPlan,
  startCoordinationPlan,
  validateCoordinationPlan,
} from '../../src/domain/coordination-plan.js';
import { parseWorkflow } from '../../src/domain/workflow.js';
import { HubStateSchema } from '../../src/domain/hub-schema.js';
import { COORDINATION_LIMITS } from '../../src/shared/coordination.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps, sampleHub } from './hub-helpers.js';

/** The first stage carries no instruction on purpose: the rule never depends on its name or position. */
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
  '    allowed_transitions: [check]',
  '  - id: check',
  '    label: Check',
  '    on_enter_prompt: |',
  '      Check the work.',
  '    allowed_transitions: [wrap, done]',
  '  - id: wrap',
  '    label: Wrap',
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

function draftWith(hub: HubState, deps: ReturnType<typeof operationDeps>, members: HubTask[], gates: Array<{ taskId: string; columnId: string; unlockContext: string }> = []) {
  const owner = addTask(hub, deps, 'Planner');
  const plan = createCoordinationPlan(hub, { ownerTaskId: owner.id }, deps);
  return patchCoordinationPlan(hub, plan.id, {
    expectedRevision: plan.revision,
    addMembers: members.map(member => member.id),
    ...(gates.length === 0 ? {} : { upsertGates: gates.map(gate => ({ ...gate, prerequisites: [] })) }),
  }, deps).plan;
}

describe('gate context limits', () => {
  it('accepts a 300-character context and refuses a longer one without changing the plan', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = draftWith(hub, deps, [member]);
    const ok = patchCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, upsertGates: [{ taskId: member.id, columnId: 'work', prerequisites: [], unlockContext: 'x'.repeat(300) }] }, deps).plan;
    expect(ok.gates[0]!.unlockContext).toHaveLength(300);
    expect(() => patchCoordinationPlan(hub, plan.id, { expectedRevision: ok.revision, upsertGates: [{ id: ok.gates[0]!.id, taskId: member.id, columnId: 'work', prerequisites: [], unlockContext: 'x'.repeat(301) }] }, deps))
      .toThrow(/at most 300 characters/);
    const stored = hub.coordination!.plans.find(value => value.id === plan.id)!;
    expect(stored.revision).toBe(ok.revision);
    expect(stored.gates[0]!.unlockContext).toHaveLength(300);
  });

  it('still loads and keeps a stored context longer than the write limit', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = draftWith(hub, deps, [member], [{ taskId: member.id, columnId: 'work', unlockContext: 'short' }]);
    (hub.coordination!.plans.find(value => value.id === plan.id)!.gates[0] as { unlockContext: string }).unlockContext = 'y'.repeat(4000);
    const parsed = HubStateSchema.safeParse(JSON.parse(JSON.stringify(hub)));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.coordination!.plans.find(value => value.id === plan.id)!.gates[0]!.unlockContext).toHaveLength(4000);
  });

  it('refuses a Start message above 300 characters and leaves the plan inactive', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = draftWith(hub, deps, [member], [{ taskId: member.id, columnId: 'work', unlockContext: 'Go.' }, { taskId: member.id, columnId: 'check', unlockContext: 'Check.' }]);
    expect(() => startCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, message: 'm'.repeat(COORDINATION_LIMITS.startMessageLength + 1) }, deps)).toThrow(/at most 300 characters/);
    expect(hub.coordination!.plans.find(value => value.id === plan.id)!.state).toBe('draft');
  });

  it('holds one gate per member and reachable stage inside a plan', () => {
    expect(COORDINATION_LIMITS.gatesPerPlan).toBeGreaterThanOrEqual(COORDINATION_LIMITS.membersPerPlan * 4);
  });
});

describe('required context for every reachable agent stage', () => {
  it('names each missing member and stage and refuses Start before waking anybody', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const plan = draftWith(hub, deps, [member], [{ taskId: member.id, columnId: 'work', unlockContext: 'Start with the spec.' }]);
    const findings = missingContextFindings(hub, plan);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ code: 'missing-context', taskId: member.id, columnId: 'check' });
    expect(findings[0]!.message).toContain('Member');
    expect(() => startCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, message: 'Start your work.' }, deps)).toThrow(/no gate context for the stage Check/);
    const stored = hub.coordination!.plans.find(value => value.id === plan.id)!;
    expect(stored.state).toBe('draft');
    expect(stored.lastActive).toBeUndefined();
    const validation = validateCoordinationPlan(hub, stored);
    expect(validation.ok).toBe(false);
    expect(!validation.ok && validation.findings.some(finding => finding.code === 'missing-context')).toBe(true);
  });

  it('does not require context for a stage with no instruction, and ignores a finished or terminal member', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'Member');
    const finished = addTask(hub, deps, 'Finished');
    const terminal = addTask(hub, deps, 'Terminal');
    operations.placeTask(hub, terminal.id, 'done', 'start', 1, { at: deps.now() });
    const plan = draftWith(hub, deps, [member, finished, terminal], [
      { taskId: member.id, columnId: 'work', unlockContext: 'Do the spec first.' },
      { taskId: member.id, columnId: 'check', unlockContext: 'Check it.' },
    ]);
    hub.coordination!.plans.find(value => value.id === plan.id)!.finished = { [finished.id]: deps.now() };
    // "wrap" has no instruction, the queue stage is not agentic, and the other two members need nothing.
    expect(missingContextFindings(hub, hub.coordination!.plans.find(value => value.id === plan.id)!)).toEqual([]);
    expect(() => startCoordinationPlan(hub, plan.id, { expectedRevision: plan.revision, message: 'Start your work.' }, deps)).not.toThrow();
  });

  it('requires the context of the stage the member is in now, not only the stages ahead', () => {
    const hub = hubWithFlow();
    const deps = operationDeps();
    const member = addTask(hub, deps, 'In progress');
    operations.placeTask(hub, member.id, 'work', 'start', 1, { at: deps.now() });
    const plan = draftWith(hub, deps, [member], [{ taskId: member.id, columnId: 'check', unlockContext: 'Check it.' }]);
    const findings = missingContextFindings(hub, hub.coordination!.plans.find(value => value.id === plan.id)!);
    expect(findings.map(finding => finding.columnId)).toEqual(['work']);
  });
});
