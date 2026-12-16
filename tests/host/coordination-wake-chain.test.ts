import { afterEach, describe, expect, it, vi } from 'vitest';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { CoordinationPlans } from '../../src/host/coordination.js';
import type { KanbanApp } from '../../src/host/app.js';
import type { TaskMessageDeliveryPort } from '../../src/shared/ports.js';
import type { TaskMessageDelivery } from '../../src/shared/task-message.js';
import { fixture, planWith, taskWithConversation } from './helpers.js';

const FLOW = [
  'name: Wake chain',
  'initial_column: queue',
  'columns:',
  '  - id: queue',
  '    label: Queue',
  '    allowed_transitions: [work]',
  '  - id: work',
  '    label: Work',
  '    on_enter_prompt: |',
  '      Do the work.',
  '    allowed_transitions: [review, done]',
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

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { vi.useRealTimers(); for (const f of active.splice(0)) await f.close(); });

async function setup() {
  const sent: Array<{ sessionId: string; delivery: TaskMessageDelivery }> = [];
  const seen = new Set<string>();
  const delivery: TaskMessageDeliveryPort = { async deliver(sessionId, value) { if (seen.has(value.requestId)) return; seen.add(value.requestId); sent.push({ sessionId, delivery: value }); } };
  const f = await fixture({
    taskMessageDelivery: delivery,
    history: async sessionId => (f?.sessions.sent ?? [])
      .filter(message => message.id === sessionId && message.requestId !== undefined)
      .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
  });
  active.push(f);
  await f.store.setWorkflow(FLOW);
  return { ...f, sent, plans: new CoordinationPlans(f.app.hubs, { nativeBusy: taskId => f.app.pendingUserBusy(taskId) }) };
}
declare let f: Awaited<ReturnType<typeof fixture>> | undefined;

async function endTurn(app: KanbanApp, sessionId: string, seq: number): Promise<void> {
  vi.useFakeTimers();
  try {
    app.observe(sessionId, { type: 'turn/end', seq, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 25);
  } finally { vi.useRealTimers(); }
}

describe('the wake carries the context of the stage the card is woken in', () => {
  it('sends the short message and the current stage context to a card already working, once', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(working.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id], gates: [
      { taskId: working.id, columnId: 'work', prerequisites: [], unlockContext: 'Merge the in-flight work of the other card first.' },
      { taskId: working.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Resume your work.', maxParallel: 2 });
    await expect.poll(() => fx.sent.length).toBe(1);
    const text = fx.sent[0]!.delivery.text;
    expect(text).toContain('Resume your work.');
    expect(text).toContain('Merge the in-flight work of the other card first.');
    // Stopping and starting again sends nothing to a card that was already woken.
    await fx.plans.stop(plan.id);
    const reviewed = fx.store.coordinationPlan(plan.id)!.plan;
    const other = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Other', description: '' });
    await fx.plans.patch(plan.id, { expectedRevision: reviewed.revision, addMembers: [other.id], upsertGates: [{ taskId: other.id, columnId: 'work', prerequisites: [], unlockContext: 'Start the other work.' }, { taskId: other.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' }] });
    await fx.plans.start(plan.id, { expectedRevision: fx.store.coordinationPlan(plan.id)!.plan.revision, message: 'Resume again.', maxParallel: 2 });
    await expect.poll(() => fx.sent.length).toBe(2);
    expect(fx.sent.filter(entry => entry.delivery.text.includes('Merge the in-flight work'))).toHaveLength(1);
    expect(fx.sent[1]!.delivery.text).toContain('Start the other work.');
    expect(fx.sent[1]!.sessionId).toBe(fx.store.requireTask(other.id).sessionIds[0]);
  });
});

describe('context at a later entry, and the message reused for a later wake', () => {
  it('delivers a working card its next stage context once, with the released entry and not again', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(working.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id], gates: [
      { taskId: working.id, columnId: 'work', prerequisites: [], unlockContext: 'Carry on.' },
      { taskId: working.id, columnId: 'review', prerequisites: [], unlockContext: 'Review the diff against the plan.' },
    ] });
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Resume your work.', maxParallel: 2 });
    await expect.poll(() => fx.sent.length).toBe(1);
    // The wake carried only the context of the stage the card was in.
    expect(fx.sent[0]!.delivery.text).toContain('Carry on.');
    expect(fx.sent[0]!.delivery.text).not.toContain('Review the diff against the plan.');
    await fx.store.transact(draft => { delete draft.tasks.find(task => task.id === working.id)!.instructionPending; });
    await fx.app.command({ type: 'task.recordTransition', taskId: working.id, columnId: 'review', reason: 'Done.' });
    await endTurn(fx.app, fx.store.requireTask(working.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Review the work.')).length).toBe(1);
    const entry = fx.sessions.sent.find(value => value.text.includes('Review the work.'))!;
    expect(entry.text.split('Review the diff against the plan.').length - 1).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fx.sessions.sent.filter(value => value.text.includes('Review the diff against the plan.'))).toHaveLength(1);
  });

  it('wakes a member freed later with the same start message, in the same activation', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const first = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'First', description: '' });
    const second = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Second', description: '' });
    await fx.app.command({ type: 'task.move', taskId: first.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(first.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [first.id, second.id], gates: [
      { taskId: first.id, columnId: 'work', prerequisites: [], unlockContext: 'First context.' },
      { taskId: first.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
      { taskId: second.id, columnId: 'work', prerequisites: [], unlockContext: 'Second context.' },
      { taskId: second.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel: 1 });
    await expect.poll(() => fx.sent.length).toBe(1);
    expect(fx.sent[0]!.sessionId).toBe(fx.store.requireTask(first.id).sessionIds[0]);
    const activationId = fx.store.coordinationPlan(plan.id)!.plan.lastActive!.activation!.id;
    // The first member leaves the limit's way; the other is woken with the same message in the same activation.
    await fx.plans.finish(first.id);
    await expect.poll(() => fx.sent.length).toBe(2);
    expect(fx.sent[1]!.sessionId).toBe(fx.store.requireTask(second.id).sessionIds[0]);
    expect(fx.sent[1]!.delivery.text).toContain('Start your work.');
    expect(fx.store.coordinationPlan(plan.id)!.plan.lastActive!.activation!.id).toBe(activationId);
  });
});

describe('a card woken in an instructed first stage', () => {
  it('receives the context of that stage with the wake, once, and the next stage context with its entry', async () => {
    const fx = await setup();
    await fx.store.setWorkflow(FLOW.replace("'  - id: queue',\n", '').replace('label: Queue', 'label: Queue\n    on_enter_prompt: Triage the card.'));
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const card = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Card', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [card.id], gates: [
      { taskId: card.id, columnId: 'queue', prerequisites: [], unlockContext: 'Triage this card before anything else.' },
      { taskId: card.id, columnId: 'work', prerequisites: [], unlockContext: 'Work only on the triaged scope.' },
      { taskId: card.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel: 2 });
    await expect.poll(() => fx.sent.length).toBe(1);
    const text = fx.sent[0]!.delivery.text;
    expect(text).toContain('Start your work.');
    expect(text.split('Triage this card before anything else.').length - 1).toBe(1);
    expect(text.split('Work only on the triaged scope.').length - 1).toBe(1);
    // Neither paragraph is delivered again when the card later enters the next stage.
    await fx.store.transact(draft => { delete draft.tasks.find(task => task.id === card.id)!.instructionPending; });
    await fx.app.command({ type: 'task.recordTransition', taskId: card.id, columnId: 'work', reason: 'Triaged.' });
    await endTurn(fx.app, fx.store.requireTask(card.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
    expect(fx.sessions.sent.find(entry => entry.text.includes('Do the work.'))!.text).not.toContain('Work only on the triaged scope.');
  });
});

describe('restarting to change the limit', () => {
  it('starts again with a new limit and wakes nobody when every member was already woken', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(working.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id], gates: [
      { taskId: working.id, columnId: 'work', prerequisites: [], unlockContext: 'Carry on.' },
      { taskId: working.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel: 6 });
    await expect.poll(() => fx.sent.length).toBe(1);
    await fx.plans.stop(plan.id);
    const restarted = await fx.plans.start(plan.id, { expectedRevision: fx.store.coordinationPlan(plan.id)!.plan.revision, message: 'Resume your work.', maxParallel: 4 });
    expect(restarted.woken).toEqual([]);
    expect(fx.store.coordinationPlan(plan.id)!.plan.lastActive?.activation?.maxParallel).toBe(4);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fx.sent).toHaveLength(1);
  });
});

describe('the whole chain, from Start to a single delivered instruction', () => {
  it('wakes the card, lets it declare its own move, holds the entry on a milestone, then delivers once', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const card = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Card', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [card.id], gates: [
      // The card is woken in its first stage: the context for the stage it will enter next is the wake text.
      { taskId: card.id, columnId: 'work', prerequisites: [], unlockContext: 'Go to work as soon as you are woken.' },
      { taskId: card.id, columnId: 'review', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Review after the provider.' },
    ] });
    // 1. Start wakes the card with the short message and its reachable context, nothing else.
    await fx.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Start your work.', maxParallel: 2 });
    await expect.poll(() => fx.sent.length).toBe(1);
    expect(fx.sent[0]!.delivery.text).toContain('Start your work.');
    expect(fx.sent[0]!.delivery.text).toContain('Go to work as soon as you are woken.');
    expect(fx.store.requireTask(card.id).columnId).toBe('queue');
    // 2. The card declares its own move into work (ungated), and receives the stage instruction once.
    await fx.app.command({ type: 'task.recordTransition', taskId: card.id, columnId: 'work', reason: 'Woken.' });
    await endTurn(fx.app, fx.store.requireTask(card.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
    expect(fx.store.requireTask(card.id).columnId).toBe('work');
    // 3. It declares the next move into review: the card moves there, the entry waits for the provider.
    await fx.store.transact(draft => { delete draft.tasks.find(task => task.id === card.id)!.instructionPending; });
    await fx.app.command({ type: 'task.recordTransition', taskId: card.id, columnId: 'review', reason: 'Done working.' });
    await endTurn(fx.app, fx.store.requireTask(card.id).sessionIds[0]!, 2);
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry?.columnId).toBe('review');
    expect(fx.store.requireTask(card.id).columnId).toBe('review');
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Review the work.'))).toHaveLength(0);
    // 4. The milestone lands: the review instruction and its context arrive together, exactly once.
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done', overrideTransition: true });
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Review the work.')).length).toBe(1);
    const review = fx.sessions.sent.find(entry => entry.text.includes('Review the work.'))!;
    expect(review.text).toContain('Review after the provider.');
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Review the work.'))).toHaveLength(1);
    expect(fx.sent.filter(entry => entry.delivery.text.includes('Start your work.'))).toHaveLength(1);
  });
});
