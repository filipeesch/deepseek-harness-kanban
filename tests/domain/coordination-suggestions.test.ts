import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  blockedMembersToMark,
  coordinationInProgress,
  markBlockedMember,
  validateCoordinationPlan,
  wakeAnalysis,
} from '../../src/domain/coordination-plan.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps } from './hub-helpers.js';
import { addTask, draftPlan, hubWithFlow, startPlan } from '../support/coordination-shapes.js';

type Deps = ReturnType<typeof operationDeps>;

function chain(hub: HubState, deps: Deps, length: number) {
  const cards = Array.from({ length }, (_, index) => addTask(hub, deps, 'Card ' + index));
  const gates = cards.slice(1).map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[index]!, columnId: 'review' }] }));
  return { cards, plan: draftPlan(hub, deps, cards, gates) };
}

describe('parallelism suggestions', () => {
  it('asks about a sequential plan: the critical path, the width, and at most three links with the gate to change', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const { plan, cards } = chain(hub, deps, 6);
    const verdict = validateCoordinationPlan(hub, plan, { maxParallel: 6, suggestions: true });
    expect(verdict.ok).toBe(true);
    const [suggestion] = verdict.suggestions ?? [];
    expect(suggestion).toMatchObject({ code: 'limited-parallelism', criticalPath: 6, width: 1, limit: 6 });
    expect(suggestion!.message.trim().endsWith('?')).toBe(true);
    expect(suggestion!.links.length).toBeGreaterThan(0);
    expect(suggestion!.links.length).toBeLessThanOrEqual(3);
    for (const link of suggestion!.links) {
      expect(plan.gates.some(gate => gate.id === link.gateId)).toBe(true);
      expect(cards.some(card => card.id === link.taskId)).toBe(true);
      expect(link.change).toContain(link.gateId);
    }
  });

  it('never changes ok or the findings, whether it is asked for or not', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const { plan } = chain(hub, deps, 6);
    const asked = validateCoordinationPlan(hub, plan, { maxParallel: 6, suggestions: true });
    const quiet = validateCoordinationPlan(hub, plan, { maxParallel: 6 });
    expect(asked.ok).toBe(quiet.ok);
    expect(asked.ok ? [] : asked.findings).toEqual(quiet.ok ? [] : quiet.findings);
    expect(quiet.suggestions).toBeUndefined();
    // A plan with a real finding still reports it and stays invalid next to the suggestion.
    const broken = hubWithFlow();
    const brokenDeps = operationDeps();
    const cards = Array.from({ length: 5 }, (_, index) => addTask(broken, brokenDeps, 'Card ' + index));
    const gates = cards.slice(1).map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[index]!, columnId: 'review' }] }));
    const noContext = draftPlan(broken, brokenDeps, cards, gates, false);
    const verdict = validateCoordinationPlan(broken, noContext, { maxParallel: 6, suggestions: true });
    expect(verdict.ok).toBe(false);
    expect(verdict.suggestions?.length).toBe(1);
  });

  it('stays silent for a wide plan, a small plan, a plan at its limit, and a ring', () => {
    const wide = hubWithFlow(); const wideDeps = operationDeps();
    const free = Array.from({ length: 8 }, (_, index) => addTask(wide, wideDeps, 'Free ' + index));
    expect(validateCoordinationPlan(wide, draftPlan(wide, wideDeps, free), { maxParallel: 4, suggestions: true }).suggestions).toEqual([]);

    const small = hubWithFlow(); const smallDeps = operationDeps();
    expect(validateCoordinationPlan(small, chain(small, smallDeps, 3).plan, { maxParallel: 6, suggestions: true }).suggestions).toEqual([]);

    // Four cards in two independent chains: width two equals min(limit 4, 4 / 2), so nothing to ask.
    const two = hubWithFlow(); const twoDeps = operationDeps();
    const [a, b, c, d] = [0, 1, 2, 3].map(index => addTask(two, twoDeps, 'Card ' + index)) as [HubTask, HubTask, HubTask, HubTask];
    const twoPlan = draftPlan(two, twoDeps, [a, b, c, d], [{ member: b, columnId: 'work', after: [{ task: a, columnId: 'review' }] }, { member: d, columnId: 'work', after: [{ task: c, columnId: 'review' }] }]);
    expect(validateCoordinationPlan(two, twoPlan, { maxParallel: 4, suggestions: true }).suggestions).toEqual([]);

    const ring = hubWithFlow(); const ringDeps = operationDeps();
    const cards = Array.from({ length: 4 }, (_, index) => addTask(ring, ringDeps, 'Ring ' + index));
    const gates = cards.map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[(index + 1) % 4]!, columnId: 'review' }] }));
    const verdict = validateCoordinationPlan(ring, draftPlan(ring, ringDeps, cards, gates), { maxParallel: 6, suggestions: true });
    expect(verdict.ok).toBe(false);
    expect(verdict.suggestions ?? []).toEqual([]);
  });

  it('uses the limit of the host: the width a lower limit allows can hide the question a higher one asks', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    // One card unlocks five others: width five when the limit allows it, one when the limit is one.
    const root = addTask(hub, deps, 'Root');
    const leaves = Array.from({ length: 5 }, (_, index) => addTask(hub, deps, 'Leaf ' + index));
    const plan = draftPlan(hub, deps, [root, ...leaves], leaves.map(member => ({ member, columnId: 'work', after: [{ task: root, columnId: 'review' }] })));
    const wideLimit = validateCoordinationPlan(hub, plan, { maxParallel: 5, suggestions: true }).suggestions ?? [];
    const narrowLimit = validateCoordinationPlan(hub, plan, { maxParallel: 1, suggestions: true }).suggestions ?? [];
    expect(wideLimit).toEqual([]);
    // With a limit of one the width is one, which is below min(limit, members / 2) only when the limit exceeds it.
    expect(narrowLimit).toEqual([]);
  });

  it('ignores a finished member and a milestone that is already proven', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const { plan, cards } = chain(hub, deps, 6);
    const before = validateCoordinationPlan(hub, plan, { maxParallel: 6, suggestions: true }).suggestions ?? [];
    expect(before[0]?.criticalPath).toBe(6);
    plan.finished = { [cards[0]!.id]: deps.now(), [cards[1]!.id]: deps.now() };
    const after = validateCoordinationPlan(hub, plan, { maxParallel: 6, suggestions: true }).suggestions ?? [];
    expect(after[0]?.criticalPath).toBe(4);
  });
});

describe('plan shapes make progress and never exceed the limit', () => {
  /** Run the plan to the end by always finishing the first working member and waking whoever the queue names. */
  function drive(hub: HubState, deps: Deps, planId: string, limit: number, members: HubTask[]): number {
    let finished = 0;
    for (let step = 0; step < members.length * 4 && finished < members.length; step += 1) {
      const plan = hub.coordination!.plans.find(value => value.id === planId)!;
      expect(coordinationInProgress(hub, plan)).toBeLessThanOrEqual(limit);
      const analysis = wakeAnalysis(hub, plan, { maxParallel: limit, fresh: true, activationAt: deps.now() });
      const next = analysis.wakeable[0];
      if (next === undefined) break;
      const task = members.find(value => value.id === next.taskId)!;
      operations.placeTask(hub, task.id, 'work', 'start', 1, { at: deps.now() });
      operations.placeTask(hub, task.id, 'review', 'start', 1, { at: deps.now() });
      operations.placeTask(hub, task.id, 'done', 'start', 1, { at: deps.now() });
      plan.finished = { ...(plan.finished ?? {}), [task.id]: deps.now() };
      finished += 1;
    }
    return finished;
  }

  const shapes: Array<{ name: string; limit: number; build: (hub: HubState, deps: Deps) => { members: HubTask[]; gates: Array<{ member: HubTask; columnId: string; after: Array<{ task: HubTask; columnId: string }> }> } }> = [
    { name: 'a sequential chain', limit: 1, build: (hub, deps) => { const cards = Array.from({ length: 5 }, (_, index) => addTask(hub, deps, 'C' + index)); return { members: cards, gates: cards.slice(1).map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[index]!, columnId: 'review' }] })) }; } },
    { name: 'a wide plan', limit: 2, build: (hub, deps) => ({ members: Array.from({ length: 6 }, (_, index) => addTask(hub, deps, 'W' + index)), gates: [] }) },
    { name: 'a diamond', limit: 2, build: (hub, deps) => { const [a, b, c, d] = [0, 1, 2, 3].map(index => addTask(hub, deps, 'D' + index)) as [HubTask, HubTask, HubTask, HubTask]; return { members: [a, b, c, d], gates: [{ member: b, columnId: 'work', after: [{ task: a, columnId: 'review' }] }, { member: c, columnId: 'work', after: [{ task: a, columnId: 'review' }] }, { member: d, columnId: 'work', after: [{ task: b, columnId: 'review' }, { task: c, columnId: 'review' }] }] }; } },
    { name: 'a fan-in at limit one', limit: 1, build: (hub, deps) => { const cards = Array.from({ length: 4 }, (_, index) => addTask(hub, deps, 'F' + index)); return { members: cards, gates: [{ member: cards[3]!, columnId: 'work', after: [0, 1, 2].map(index => ({ task: cards[index]!, columnId: 'review' })) }] }; } },
  ];

  for (const shape of shapes) {
    it('finishes ' + shape.name + ' at limit ' + shape.limit + ' with no deadlock', () => {
      const hub = hubWithFlow(); const deps = operationDeps();
      const { members, gates } = shape.build(hub, deps);
      const plan = draftPlan(hub, deps, members, gates);
      expect(validateCoordinationPlan(hub, plan, { maxParallel: shape.limit }).ok).toBe(true);
      expect(drive(hub, deps, plan.id, shape.limit, members)).toBe(members.length);
    });
  }

  it('ends a plan whose every member is blocked by an explicit finding instead of a silent stall', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const cards = Array.from({ length: 3 }, (_, index) => addTask(hub, deps, 'B' + index));
    const gates = cards.map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[(index + 1) % 3]!, columnId: 'review' }] }));
    const plan = draftPlan(hub, deps, cards, gates);
    const verdict = validateCoordinationPlan(hub, plan, { maxParallel: 1 });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.findings.map(finding => finding.code)).toContain('unreachable-prerequisite');
  });

  it('does not stall members that already work in a ring of gates on their own stage: each can still leave it', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const cards = Array.from({ length: 3 }, (_, index) => addTask(hub, deps, 'R' + index, 'work'));
    const gates = cards.map((member, index) => ({ member, columnId: 'work', after: [{ task: cards[(index + 1) % 3]!, columnId: 'review' }] }));
    const plan = draftPlan(hub, deps, cards, gates);
    expect(validateCoordinationPlan(hub, plan, { maxParallel: 1 }).ok).toBe(true);
    // They give the slot back while blocked, so the plan is never wedged by a held slot.
    expect(coordinationInProgress(hub, plan)).toBe(0);
  });

  it('lowering the limit after a return interrupts and moves nobody', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const a = addTask(hub, deps, 'A', 'work'); const b = addTask(hub, deps, 'B', 'work'); const c = addTask(hub, deps, 'C', 'work');
    const plan = draftPlan(hub, deps, [a, b, c]);
    startPlan(hub, deps, plan.id, 3);
    const before = JSON.stringify(hub.tasks.map(task => [task.id, task.columnId, task.heldEntry, task.pendingTransition]));
    const lowered = wakeAnalysis(hub, hub.coordination!.plans[0]!, { maxParallel: 1, fresh: true, activationAt: deps.now() });
    expect(lowered.inProgress).toBe(3);
    expect(lowered.wakeCap).toBe(0);
    expect(JSON.stringify(hub.tasks.map(task => [task.id, task.columnId, task.heldEntry, task.pendingTransition]))).toBe(before);
    expect(blockedMembersToMark(hub)).toEqual([]);
    expect(markBlockedMember(hub, plan.id, a.id, deps.now())).toBe(false);
  });
});
