import { afterEach, describe, expect, it, vi } from 'vitest';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { fixture, taskWithConversation, planWith, startPlan } from './helpers.js';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { KanbanApp } from '../../src/host/app.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import type { TaskMessageDeliveryPort } from '../../src/shared/ports.js';
import type { TaskMessageDelivery } from '../../src/shared/task-message.js';
import { fillMissingContext } from '../support/coordination-context.js';
import * as operations from '../../src/domain/hub-operations.js';
import { withholdEntryFact } from '../../src/domain/coordination-plan.js';

/** The first stage is named "queue": nothing in the rule may depend on that name. */
const FLOW = [
  'name: Held entry flow',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work, review, done]',
  '  - id: work',
  '    label: Work',
  '    on_enter_prompt: |',
  '      Do the work.',
  '    allowed_transitions: [work, review, done]',
  '  - id: review',
  '    label: Review',
  '    on_enter_prompt: |',
  '      Review the work.',
  '    allowed_transitions: [work, done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { vi.useRealTimers(); for (const f of active.splice(0)) await f.close(); });

async function setup() {
  const sent: Array<{ sessionId: string; delivery: TaskMessageDelivery }> = [];
  const seen = new Set<string>();
  const failures = { remaining: 0 };
  const delivery: TaskMessageDeliveryPort = { async deliver(sessionId, value) {
    if (failures.remaining > 0 && value.requestId.startsWith('coordination-resume:')) { failures.remaining -= 1; throw new Error('Injected delivery failure.'); }
    if (seen.has(value.requestId)) return; seen.add(value.requestId); sent.push({ sessionId, delivery: value });
  } };
  const f = await fixture({
    taskMessageDelivery: delivery,
    history: async sessionId => (f?.sessions.sent ?? [])
      .filter(message => message.id === sessionId && message.requestId !== undefined)
      .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
  });
  active.push(f);
  await f.store.setWorkflow(FLOW);
  const plans = new CoordinationPlans(f.app.hubs, { nativeBusy: taskId => f.app.pendingUserBusy(taskId) });
  return { ...f, delivery: { sent }, deliveryFailures: failures, plans };
}
declare let f: Awaited<ReturnType<typeof fixture>> | undefined;

async function endTurn(app: KanbanApp, sessionId: string, seq: number): Promise<void> {
  vi.useFakeTimers();
  try {
    app.observe(sessionId, { type: 'turn/end', seq, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 25);
  } finally { vi.useRealTimers(); }
}

const entries = (fx: Awaited<ReturnType<typeof fixture>>, taskId: string) => (fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.entries ?? []).filter(entry => entry.taskId === taskId).map(entry => entry.columnId);

describe('a member blocked by the gate of its own stage', () => {
  it('gives its slot back, is told once that it may continue, and is never given the stage again', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const blocked = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Blocked', description: '' });
    const provider = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Provider', description: '' });
    await fx.app.command({ type: 'task.move', taskId: blocked.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(blocked.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [blocked.id, provider.id], gates: [
      // The gate of the stage the member already works in waits for a milestone of the provider.
      { taskId: blocked.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'review' }], unlockContext: 'Continue once the provider reached review.' },
    ] });
    await fx.store.transact(draft => { fillMissingContext(draft, plan.id); });
    const reviewed = fx.store.coordinationPlan(plan.id)!.plan;
    await startPlan(fx.store, plan.id, reviewed.revision, { maxParallel: 1 });
    // The blocked member does not hold the only slot: the provider is woken and the member is marked.
    await expect.poll(() => fx.store.requireTask(blocked.id).heldEntry).toMatchObject({ mode: 'resume', cause: 'milestone', columnId: 'work' });
    await expect.poll(() => (fx.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes ?? []).map(wake => wake.taskId)).toContain(provider.id);
    expect(fx.store.requireTask(blocked.id).columnId).toBe('work');
    expect(fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:'))).toHaveLength(0);
    // The provider reaches the milestone and then ends: the slot frees and the blocked member returns.
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'work' });
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'review' });
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(blocked.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:')).length).toBe(1);
    // The return interrupts nothing and gives no new instruction.
    expect(fx.store.requireTask(blocked.id).columnId).toBe('work');
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    // A later change on the Hub marks nobody a second time.
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(fx.store.requireTask(blocked.id).heldEntry).toBeUndefined();
    expect(fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:'))).toHaveLength(1);
  });

  it('sends the Stop halt message only to a member that occupies a slot', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    const blocked = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Blocked', description: '' });
    const provider = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Provider', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await fx.app.command({ type: 'task.move', taskId: blocked.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(blocked.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id, blocked.id, provider.id], gates: [
      { taskId: blocked.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'review' }], unlockContext: 'Continue after the provider.' },
    ] });
    await fx.store.transact(draft => { fillMissingContext(draft, plan.id); });
    await startPlan(fx.store, plan.id, fx.store.coordinationPlan(plan.id)!.plan.revision, { maxParallel: 4 });
    await expect.poll(() => fx.store.requireTask(blocked.id).heldEntry?.cause).toBe('milestone');
    const stopped = await fx.plans.stop(plan.id, { haltInFlight: true, message: 'Stop now.' });
    expect(stopped.halted.map(member => member.taskId)).toEqual([working.id]);
    await expect.poll(() => fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-halt:')).length).toBe(1);
  });
});
