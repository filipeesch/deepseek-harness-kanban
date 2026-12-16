import { describe, expect, it } from 'vitest';
import { coordinationPlanView, patchCoordinationPlan, startCoordinationPlan, stopCoordinationPlan, validateCoordinationPlan } from '../../src/domain/coordination-plan.js';
import { boardCoordinationView } from '../../src/domain/coordination-view.js';
import type { HubState } from '../../src/shared/types.js';
import { operationDeps } from './hub-helpers.js';
import { addTask, draftPlan, hubWithFlow, startPlan } from '../support/coordination-shapes.js';

type Deps = ReturnType<typeof operationDeps>;

describe('validation agrees with Start in every state', () => {
  const shapes: Array<{ name: string; build: (hub: HubState, deps: Deps) => { planId: string; stopFirst: boolean } }> = [
    { name: 'a plan with a member without context', build: (hub, deps) => { const a = addTask(hub, deps, 'A'); return { planId: draftPlan(hub, deps, [a], [], false).id, stopFirst: false }; } },
    { name: 'a plan whose only member is finished', build: (hub, deps) => { const a = addTask(hub, deps, 'A'); const plan = draftPlan(hub, deps, [a]); plan.finished = { [a.id]: deps.now() }; return { planId: plan.id, stopFirst: false }; } },
    { name: 'a valid plan', build: (hub, deps) => { const a = addTask(hub, deps, 'A'); return { planId: draftPlan(hub, deps, [a]).id, stopFirst: false }; } },
    { name: 'a plan whose milestone nobody can reach', build: (hub, deps) => { const a = addTask(hub, deps, 'A'); const b = addTask(hub, deps, 'B', 'done'); return { planId: draftPlan(hub, deps, [a, b], [{ member: a, columnId: 'work', after: [{ task: b, columnId: 'work' }] }]).id, stopFirst: false }; } },
  ];

  for (const shape of shapes) {
    it('gives the same answer as Start for ' + shape.name + ', in a stopped plan', () => {
      const hub = hubWithFlow(); const deps = operationDeps();
      const { planId } = shape.build(hub, deps);
      const plan = hub.coordination!.plans.find(value => value.id === planId)!;
      const verdict = validateCoordinationPlan(hub, plan, { maxParallel: 3 });
      let refusal = '';
      try { startPlan(hub, deps, planId, 3); } catch (error) { refusal = (error as Error).message; }
      expect(verdict.ok).toBe(refusal === '');
      if (!verdict.ok) for (const finding of verdict.findings) expect(refusal).toContain(finding.message);
    });
  }

  it('reports the findings the next Start reports when the plan is active, and the same ones after Stop', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const a = addTask(hub, deps, 'A'); const b = addTask(hub, deps, 'B');
    const draft = draftPlan(hub, deps, [a]);
    startPlan(hub, deps, draft.id, 2);
    const active = hub.coordination!.plans[0]!;
    // The member arrives after Start, without any context for the stages it can reach.
    patchCoordinationPlan(hub, active.id, { expectedRevision: active.revision, addMembers: [b.id] }, deps);
    const during = validateCoordinationPlan(hub, hub.coordination!.plans[0]!);
    expect(during.ok).toBe(false);
    expect(during.ok ? [] : during.findings.map(finding => finding.code)).toEqual(['missing-context', 'missing-context']);
    expect(during.members?.map(member => member.taskId)).toEqual([a.id, b.id]);
    stopCoordinationPlan(hub, active.id, {}, deps);
    const stopped = hub.coordination!.plans[0]!;
    const after = validateCoordinationPlan(hub, stopped);
    expect(after.ok ? [] : after.findings).toEqual(during.ok ? [] : during.findings);
    expect(() => startCoordinationPlan(hub, stopped.id, { expectedRevision: stopped.revision, message: 'Go.' }, deps)).toThrow(/has no gate context/);
  });

  it('assumes the frozen limit of an active plan and states the limit it used', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const a = addTask(hub, deps, 'A');
    const plan = draftPlan(hub, deps, [a]);
    expect(validateCoordinationPlan(hub, plan).ok && (validateCoordinationPlan(hub, plan) as { assumedMaxParallel?: number }).assumedMaxParallel).toBe(6);
    startPlan(hub, deps, plan.id, 3);
    const active = hub.coordination!.plans[0]!;
    expect((validateCoordinationPlan(hub, active) as { assumedMaxParallel?: number }).assumedMaxParallel).toBe(3);
    expect((validateCoordinationPlan(hub, active, { maxParallel: 1 }) as { assumedMaxParallel?: number }).assumedMaxParallel).toBe(1);
  });

  it('refuses a restart with the same finding of an active plan that nobody can be woken in', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const a = addTask(hub, deps, 'A');
    const plan = draftPlan(hub, deps, [a]);
    plan.finished = { [a.id]: deps.now() };
    const verdict = validateCoordinationPlan(hub, plan);
    expect(verdict.ok ? [] : verdict.findings.map(finding => finding.code)).toContain('no-wakeable-member');
    expect(() => startPlan(hub, deps, plan.id, 2)).toThrow(/no member of this plan can be woken|No member of this plan can be woken/i);
  });

  it('keeps the overview and the list to the problems of a running plan, and leaves the Start-only findings to validation', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const a = addTask(hub, deps, 'A'); const b = addTask(hub, deps, 'B');
    const draft = draftPlan(hub, deps, [a]);
    startPlan(hub, deps, draft.id, 2);
    const active = hub.coordination!.plans[0]!;
    patchCoordinationPlan(hub, active.id, { expectedRevision: active.revision, addMembers: [b.id] }, deps);
    const running = hub.coordination!.plans[0]!;
    // Validation tells the planner what the next Start would refuse.
    expect(validateCoordinationPlan(hub, running).ok).toBe(false);
    // The running plan is not broken by it: the list and the board overview report no issue for it.
    expect(coordinationPlanView(hub, running).issues).toBe(0);
    const overview = boardCoordinationView(hub, hub.boards[0]!).plans.find(value => value.id === running.id)!;
    expect(overview.issues).toBe(0);
    // Once stopped, the same plan reports the findings it would be refused with.
    stopCoordinationPlan(hub, running.id, {}, deps);
    const stopped = hub.coordination!.plans[0]!;
    expect(coordinationPlanView(hub, stopped).issues).toBe(2);
  });

});
