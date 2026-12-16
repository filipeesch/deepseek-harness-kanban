import { describe, expect, it } from 'vitest';
import * as operations from '../../src/domain/hub-operations.js';
import {
  blockedMembersToMark,
  compareQueueContenders,
  demoteMilestoneReturn,
  coordinationInProgress,
  evaluateCoordinationEntry,
  markBlockedMember,
  stopCoordinationPlan,
  validateCoordinationPlan,
  wakeAnalysis,
} from '../../src/domain/coordination-plan.js';
import type { HubState, HubTask } from '../../src/shared/types.js';
import { operationDeps } from './hub-helpers.js';
import { addTask, draftPlan, hubWithFlow, startPlan } from '../support/coordination-shapes.js';

type Deps = ReturnType<typeof operationDeps>;

/** Mark every blocked member of an active plan the way the held-entry pass does. */
function markAll(hub: HubState, deps: Deps): string[] {
  const marked: string[] = [];
  for (const blocked of blockedMembersToMark(hub)) if (markBlockedMember(hub, blocked.planId, blocked.taskId, deps.now())) marked.push(blocked.taskId);
  return marked;
}

/** Prove a milestone by moving the card through the stage, as a released entry would. */
function enter(hub: HubState, deps: Deps, task: HubTask, columnId: string): void {
  operations.placeTask(hub, task.id, columnId, 'start', 1, { at: deps.now() });
}

describe('a member blocked by the gate of its own stage', () => {
  it('gives the only slot back, so the member that proves the milestone is woken (no deadlock at limit one)', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const waiting = addTask(hub, deps, 'Waits for the milestone', 'work');
    const provider = addTask(hub, deps, 'Provides the milestone');
    const plan = draftPlan(hub, deps, [waiting, provider], [{ member: waiting, columnId: 'work', after: [{ task: provider, columnId: 'review' }] }]);
    expect(coordinationInProgress(hub, plan)).toBe(0);
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 1, fresh: true, activationAt: deps.now() });
    expect(analysis.members.find(member => member.taskId === provider.id)?.wakeable).toBe(true);
    const verdict = validateCoordinationPlan(hub, plan, { maxParallel: 1 });
    expect(verdict.ok).toBe(true);
  });

  it('keeps the slot of a member that is working and only cannot leave its stage yet', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const working = addTask(hub, deps, 'Working', 'work');
    const provider = addTask(hub, deps, 'Provides');
    const plan = draftPlan(hub, deps, [working, provider], [{ member: working, columnId: 'review', after: [{ task: provider, columnId: 'review' }] }]);
    expect(coordinationInProgress(hub, plan)).toBe(1);
    const analysis = wakeAnalysis(hub, plan, { maxParallel: 1, fresh: true, activationAt: deps.now() });
    expect(analysis.members.find(member => member.taskId === provider.id)?.reason).toBe('no-slot');
  });

  it('never frees a slot on an unknown native fact: a working member still counts without the predicate', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const working = addTask(hub, deps, 'Working', 'work');
    const plan = draftPlan(hub, deps, [working]);
    expect(coordinationInProgress(hub, plan)).toBe(1);
    expect(coordinationInProgress(hub, plan, undefined, () => true)).toBe(0);
  });

  it('is marked as a resumed entry that returns through the queue and delivers nothing new', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const waiting = addTask(hub, deps, 'Waits', 'work');
    const provider = addTask(hub, deps, 'Provides');
    const plan = draftPlan(hub, deps, [waiting, provider], [{ member: waiting, columnId: 'work', after: [{ task: provider, columnId: 'review' }] }]);
    startPlan(hub, deps, plan.id, 1);
    expect(markAll(hub, deps)).toEqual([waiting.id]);
    expect(waiting.heldEntry).toMatchObject({ mode: 'resume', cause: 'milestone', columnId: 'work' });
    // The marker is written once; a second pass changes nothing.
    expect(markAll(hub, deps)).toEqual([]);
    const board = hub.boards[0]!;
    expect(evaluateCoordinationEntry(hub, board, waiting.id, 'work', { placed: true }).kind).toBe('hold');
    // The provider reaches the milestone: the blocked member returns when a slot is free.
    enter(hub, deps, provider, 'work'); enter(hub, deps, provider, 'review');
    expect(blockedMembersToMark(hub)).toEqual([]);
    // The provider now works in the only slot: the milestone is proven but the member waits its turn.
    expect(evaluateCoordinationEntry(hub, board, waiting.id, 'work', { placed: true }).kind).toBe('hold');
    // The provider reaches a terminal stage and frees the slot: the member returns, once, with no new instruction.
    enter(hub, deps, provider, 'done');
    expect(evaluateCoordinationEntry(hub, board, waiting.id, 'work', { placed: true }).kind).toBe('release');
  });
});

describe('the slot queue puts a returning member before one that never started', () => {
  function queued(hub: HubState, deps: Deps, task: HubTask, plan: { id: string; revision: number }, mark: { cause?: 'milestone' }, since: string) {
    enter(hub, deps, task, 'work');
    task.heldEntry = { entryId: task.stageEntry!.id, columnId: 'work', hold: { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: since }, mode: 'resume', since, ...mark };
  }

  it('admits the member that started first, then the never-started one, and a pause return last', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const running = addTask(hub, deps, 'Running', 'work');
    const returning = addTask(hub, deps, 'Returning from a block');
    const fresh = addTask(hub, deps, 'Never started');
    const resumed = addTask(hub, deps, 'Resumed after a pause');
    const plan = draftPlan(hub, deps, [running, returning, fresh, resumed]);
    startPlan(hub, deps, plan.id, 2);
    const board = hub.boards[0]!;
    // Never started: the oldest waiter by the proof key, held by the slot queue.
    queued(hub, deps, fresh, plan, {}, '2026-01-01T00:00:00.000Z');
    fresh.heldEntry!.mode = 'move';
    queued(hub, deps, returning, plan, { cause: 'milestone' }, '2026-01-03T00:00:00.000Z');
    queued(hub, deps, resumed, plan, {}, '2026-01-04T00:00:00.000Z');
    // One free slot: the returning member is first even though it started waiting after the never-started one.
    expect(evaluateCoordinationEntry(hub, board, returning.id, 'work', { placed: true }).kind).toBe('release');
    expect(evaluateCoordinationEntry(hub, board, fresh.id, 'work', { placed: true }).kind).toBe('hold');
    expect(evaluateCoordinationEntry(hub, board, resumed.id, 'work', { placed: true }).kind).toBe('hold');
  });

  it('names the same head whatever the member order of the plan, and breaks ties by member order then identifier', () => {
    const heads = new Set<string>();
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]]) {
      const hub = hubWithFlow(); const deps = operationDeps();
      const running = addTask(hub, deps, 'Running', 'work');
      const one = addTask(hub, deps, 'One'); const two = addTask(hub, deps, 'Two'); const three = addTask(hub, deps, 'Three');
      const members = [one, two, three];
      const plan = draftPlan(hub, deps, [running, ...order.map(index => members[index]!)]);
      startPlan(hub, deps, plan.id, 2);
      // Everyone waits since the same moment, so only the tie-break decides.
      for (const member of members) queued(hub, deps, member, plan, { cause: 'milestone' }, '2026-01-01T00:00:00.000Z');
      const board = hub.boards[0]!;
      const head = members.filter(member => evaluateCoordinationEntry(hub, board, member.id, 'work', { placed: true }).kind === 'release');
      expect(head).toHaveLength(1);
      // The head is the first member in the plan order of that run.
      expect(head[0]!.title).toBe(members[order[0]!]!.title);
      heads.add(head[0]!.title);
    }
    expect(heads.size).toBeGreaterThan(1);
  });
});

describe('a member the plan marked goes before a member that never started, whatever the order of the cards', () => {
  for (const order of ['marked member first', 'waiting member first']) {
    it('releases the returning member and keeps the never-started one waiting when the milestone is proven and the slot frees together (' + order + ')', () => {
      const hub = hubWithFlow(); const deps = operationDeps();
      const provider = addTask(hub, deps, 'Provider', 'work');
      const blocked = addTask(hub, deps, 'Blocked', 'work');
      const waiter = addTask(hub, deps, 'Never started');
      const plan = draftPlan(hub, deps, [provider, blocked, waiter], [{ member: blocked, columnId: 'work', after: [{ task: provider, columnId: 'review' }] }]);
      startPlan(hub, deps, plan.id, 1);
      if (order === 'waiting member first') hub.tasks.reverse();
      // The marker comes from the real marking path, never from a hand-built hold.
      expect(markAll(hub, deps)).toEqual([blocked.id]);
      enter(hub, deps, waiter, 'work');
      waiter.heldEntry = { entryId: waiter.stageEntry!.id, columnId: 'work', hold: { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: deps.now() }, mode: 'move', since: '2026-01-01T00:00:00.000Z' };
      // The provider proves the milestone and ends: the slot frees in the same change.
      enter(hub, deps, provider, 'review'); enter(hub, deps, provider, 'done');
      const board = hub.boards[0]!;
      expect(evaluateCoordinationEntry(hub, board, blocked.id, 'work', { placed: true }).kind).toBe('release');
      expect(evaluateCoordinationEntry(hub, board, waiter.id, 'work', { placed: true }).kind).toBe('hold');
    });
  }

  it('orders two returning members by who started first, then by member order', () => {
    const base = { provenAt: '2026-01-05T00:00:00.000Z', memberOrder: 0 };
    const earlier = { ...base, taskId: 'b', startedAt: '2026-01-01T00:00:00.000Z' };
    const later = { ...base, taskId: 'a', startedAt: '2026-01-02T00:00:00.000Z' };
    const fresh = { taskId: 'c', provenAt: '2026-01-01T00:00:00.000Z', memberOrder: 0 };
    expect([later, fresh, earlier].sort(compareQueueContenders).map(value => value.taskId)).toEqual(['b', 'a', 'c']);
  });

  it('a card resumed after a pause loses the milestone priority and goes behind a never-started waiter', () => {
    /** One free slot, a provider that proved the milestone and ended, a returning member, and an older never-started waiter. */
    function scenario(resumedAfterPause: boolean) {
      const hub = hubWithFlow(); const deps = operationDeps();
      const provider = addTask(hub, deps, 'Provider', 'work');
      const blocked = addTask(hub, deps, 'Blocked', 'work');
      const waiter = addTask(hub, deps, 'Never started');
      const plan = draftPlan(hub, deps, [provider, blocked, waiter], [{ member: blocked, columnId: 'work', after: [{ task: provider, columnId: 'review' }] }]);
      startPlan(hub, deps, plan.id, 1);
      expect(markAll(hub, deps)).toEqual([blocked.id]);
      enter(hub, deps, waiter, 'work');
      waiter.heldEntry = { entryId: waiter.stageEntry!.id, columnId: 'work', hold: { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: deps.now() }, mode: 'move', since: '2026-01-01T00:00:00.000Z' };
      enter(hub, deps, provider, 'review'); enter(hub, deps, provider, 'done');
      if (resumedAfterPause) {
        demoteMilestoneReturn(blocked, '2026-02-01T00:00:00.000Z');
        expect(blocked.heldEntry?.cause).toBeUndefined();
        // The held-entry pass states the wait as a slot wait once the milestone is proven and no slot is taken.
        blocked.heldEntry!.hold = { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: '2026-02-01T00:00:00.000Z' };
      }
      const board = hub.boards[0]!;
      return {
        blocked: evaluateCoordinationEntry(hub, board, blocked.id, 'work', { placed: true }).kind,
        waiter: evaluateCoordinationEntry(hub, board, waiter.id, 'work', { placed: true }).kind,
      };
    }
    // The same state with the milestone cause: the returning member is first.
    expect(scenario(false)).toEqual({ blocked: 'release', waiter: 'hold' });
    // After the person resumes the card, it is an ordinary resume and the older waiter is first.
    expect(scenario(true)).toEqual({ blocked: 'hold', waiter: 'release' });
  });
});

describe('Stop reads pending user work like Start', () => {
  it('does not halt a member that is waiting for the person, and still halts one it cannot read', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const asking = addTask(hub, deps, 'Asking', 'work');
    const working = addTask(hub, deps, 'Working', 'work');
    const plan = draftPlan(hub, deps, [asking, working]);
    startPlan(hub, deps, plan.id, 4);
    const result = stopCoordinationPlan(hub, plan.id, { haltInFlight: true, message: 'Stop.', nativeBusy: id => id === asking.id }, deps);
    expect(result.affected).toEqual([working.id]);
  });
});

describe('Stop with a halt message', () => {
  it('halts only members that occupy a slot, never one held or blocked', () => {
    const hub = hubWithFlow(); const deps = operationDeps();
    const workingMember = addTask(hub, deps, 'Working', 'work');
    const held = addTask(hub, deps, 'Held', 'review');
    const blocked = addTask(hub, deps, 'Blocked', 'work');
    const provider = addTask(hub, deps, 'Provides');
    const plan = draftPlan(hub, deps, [workingMember, held, blocked, provider], [{ member: blocked, columnId: 'work', after: [{ task: provider, columnId: 'review' }] }]);
    startPlan(hub, deps, plan.id, 4);
    held.heldEntry = { entryId: held.stageEntry!.id, columnId: 'review', hold: { planId: plan.id, planRevision: plan.revision, planState: 'active', missing: [], reason: 'waiting-for-slot', at: deps.now() }, mode: 'move', since: deps.now() };
    const result = stopCoordinationPlan(hub, plan.id, { haltInFlight: true, message: 'Stop.' }, deps);
    expect(result.affected).toEqual([workingMember.id]);
  });
});
