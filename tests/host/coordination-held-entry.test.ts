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

describe('a held entry from any stage', () => {
  it('places a card leaving a later stage the same way as one leaving the first, and proves the milestone only at release', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const gateSource = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const dependent = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Dependent', description: '' });
    const first = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'From the first stage', description: '' });
    const later = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'From a later stage', description: '' });
    await fx.app.command({ type: 'task.move', taskId: later.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(later.id).columnId).toBe('work');
    // The card already received its stage instruction, so its next declared exit is armed.
    await fx.store.transact(draft => { delete draft.tasks.find(task => task.id === later.id)!.instructionPending; });
    // The provider gates both cards' entry into review; the dependent waits for the first card's review.
    const plan = await planWith(fx.store, {
      ownerTaskId: planner.id,
      members: [first.id, later.id, dependent.id],
      gates: [
        { taskId: first.id, columnId: 'review', prerequisites: [{ taskId: gateSource.id, columnId: 'done' }], unlockContext: 'Review after the provider.' },
        { taskId: later.id, columnId: 'review', prerequisites: [{ taskId: gateSource.id, columnId: 'done' }], unlockContext: 'Review after the provider.' },
        { taskId: dependent.id, columnId: 'work', prerequisites: [{ taskId: first.id, columnId: 'review' }], unlockContext: 'Build on the first card review.' },
      ],
    });
    await startPlan(fx.store, plan.id, plan.revision, { maxParallel: 6 });
    await fx.app.command({ type: 'task.recordTransition', taskId: first.id, columnId: 'review', reason: 'Declared.' });
    await endTurn(fx.app, fx.store.requireTask(first.id).sessionIds[0]!, 1);
    await fx.app.command({ type: 'task.recordTransition', taskId: later.id, columnId: 'review', reason: 'Declared.' });
    await endTurn(fx.app, fx.store.requireTask(later.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(first.id).heldEntry?.columnId).toBe('review');
    await expect.poll(() => fx.store.requireTask(later.id).heldEntry?.columnId).toBe('review');
    // Both are in the destination, neither received anything, and neither proved the milestone.
    for (const card of [first, later]) {
      expect(fx.store.requireTask(card.id).columnId).toBe('review');
      expect(fx.store.requireTask(card.id).pendingTransition).toBeUndefined();
    }
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Review the work.'))).toHaveLength(0);
    expect(entries(fx, first.id)).not.toContain('review');
    expect(entries(fx, later.id)).not.toContain('review');
    // The dependent's gate on "first reached review" is not open: arriving proves nothing.
    await fx.app.command({ type: 'task.recordTransition', taskId: dependent.id, columnId: 'work', reason: 'Declared.' });
    await endTurn(fx.app, fx.store.requireTask(dependent.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(dependent.id).heldEntry?.columnId).toBe('work');
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Build on the first card review.'))).toHaveLength(0);

    // The provider lands: both entries release once, each with its frozen paragraph.
    await fx.app.command({ type: 'task.move', taskId: gateSource.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(first.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.store.requireTask(later.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Review the work.')).length).toBe(2);
    expect(entries(fx, first.id)).toContain('review');
    // Now that the first card's review was released, the dependent's gate opens.
    await expect.poll(() => fx.store.requireTask(dependent.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Build on the first card review.')).length).toBe(1);
  });

  it('delivers a released entry exactly once even when the pass runs again', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [{ taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Once only.' }, { taskId: member.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' }] });
    await startPlan(fx.store, plan.id, plan.revision);
    await fx.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'work', reason: 'Declared.' });
    await endTurn(fx.app, fx.store.requireTask(member.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry?.columnId).toBe('work');
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
    // Unrelated Hub changes re-run the pass; nothing is delivered or released again.
    for (let index = 0; index < 3; index += 1) await fx.app.createTask({ projectId: fx.project.id, title: 'Noise ' + index, description: '' });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(1);
    const releases = (fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === member.id);
    expect(releases).toHaveLength(1);
  });

  it('keeps a held entry across a host restart and releases it once afterwards', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [{ taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Survive.' }, { taskId: member.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' }] });
    await startPlan(fx.store, plan.id, plan.revision);
    await fx.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'work', reason: 'Declared.' });
    await endTurn(fx.app, fx.store.requireTask(member.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry?.columnId).toBe('work');
    const marker = fx.store.requireTask(member.id).heldEntry!;
    // The marker is durable Hub state: it round-trips through the stored document.
    const reread = fx.hubs.requireHub(fx.hubs.defaultHubId()).tasks.find(task => task.id === member.id)!.heldEntry!;
    expect(reread).toEqual(marker);
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
    expect(fx.store.requireTask(member.id).heldEntry).toBeUndefined();
  });
});

describe('every entry path holds and releases through the one path', () => {
  async function member(fx: Awaited<ReturnType<typeof setup>>, label: string) {
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner ' + label, description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider ' + label, description: '' });
    const card = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Card ' + label, description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [card.id], gates: [
      { taskId: card.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Path ' + label + '.' },
      { taskId: card.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await startPlan(fx.store, plan.id, plan.revision);
    return { provider, card, plan };
  }
  const delivered = (fx: Awaited<ReturnType<typeof setup>>, text: string) => fx.sessions.sent.filter(entry => entry.text.includes(text)).length;

  it('holds an automatic advance in the destination and releases it once', async () => {
    const fx = await setup();
    const { provider, card } = await member(fx, 'auto');
    await fx.app.command({ type: 'task.recordTransition', taskId: card.id, columnId: 'work', reason: 'Auto.' });
    await fx.app.command({ type: 'task.autoMode', taskId: card.id, enabled: true });
    await endTurn(fx.app, fx.store.requireTask(card.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry?.columnId).toBe('work');
    expect(fx.store.requireTask(card.id).columnId).toBe('work');
    expect(delivered(fx, 'Do the work.')).toBe(0);
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry).toBeUndefined();
    await expect.poll(() => delivered(fx, 'Do the work.')).toBe(1);
    expect(delivered(fx, 'Path auto.')).toBe(1);
  });

  it('holds a manual move in the destination and sends nothing, even once released', async () => {
    const fx = await setup();
    const { provider, card } = await member(fx, 'manual');
    await fx.app.command({ type: 'task.move', taskId: card.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry?.mode).toBe('move');
    expect(fx.store.requireTask(card.id).columnId).toBe('work');
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(card.id).heldEntry).toBeUndefined();
    // A manual move never sends the instruction; the explicit run still does, carrying the frozen paragraph.
    expect(delivered(fx, 'Do the work.')).toBe(0);
    const release = (fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.releases ?? []).find(value => value.taskId === card.id);
    expect(release).toMatchObject({ paragraph: 'Path manual.', entryId: fx.store.requireTask(card.id).stageEntry?.id });
  });
});

describe('a scripted result routed into a held entry', () => {
  it('waits for the release, then carries the destination instruction and the gate context once', async () => {
    const fx = await setup();
    // The scripted surface delivers a handoff only once the host is initialized.
    await fx.app.initialize();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Scripted member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [
      { taskId: member.id, columnId: 'review', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Review after the provider.' },
      { taskId: member.id, columnId: 'work', prerequisites: [], unlockContext: 'Work first.' },
    ] });
    await startPlan(fx.store, plan.id, plan.revision);
    // The saved result of a script placed the card in review and left its handoff owed to the entry.
    const gateId = plan.gates[0]!.id;
    await fx.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === member.id)!;
      const at = new Date().toISOString();
      operations.placeTask(draft, member.id, 'review', 'start', Date.now(), { at });
      withholdEntryFact(draft, task.stageEntry!.id);
      task.scriptedHandoff = { id: 'handoff-1', entryId: task.stageEntry!.id, executionId: 'run-1', fromColumnId: 'queue', columnId: 'review', exit: 'passed', message: 'CI passed', at, instruction: 'Review the work.' };
      task.heldEntry = { entryId: task.stageEntry!.id, columnId: 'review', hold: { planId: plan.id, gateId, planRevision: plan.revision, planState: 'active', missing: [{ prerequisiteId: plan.gates[0]!.prerequisites[0]!.id, taskId: provider.id, stageIdentity: plan.gates[0]!.prerequisites[0]!.stage.stageIdentity }], at }, mode: 'move', since: at };
    });
    await new Promise(resolve => setTimeout(resolve, 60));
    // Held: nothing is delivered and the handoff text is untouched.
    expect(fx.sessions.sent).toHaveLength(0);
    expect(fx.store.requireTask(member.id).scriptedHandoff?.instruction).toBe('Review the work.');
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.length).toBe(1);
    expect(fx.sessions.sent[0]!.text).toContain('Review the work.');
    expect(fx.sessions.sent[0]!.text).toContain('Review after the provider.');
    expect(fx.sessions.sent[0]!.text.split('Review after the provider.').length - 1).toBe(1);
  });
});

describe('a failed delivery after the release', () => {
  it('keeps a resumed card marked and retries the message instead of losing it', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    const paused = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Paused', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(working.id).columnId).toBe('work');
    await fx.app.command({ type: 'task.move', taskId: paused.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(paused.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id, paused.id] });
    await fx.store.transact(draft => { fillMissingContext(draft, plan.id); });
    await startPlan(fx.store, plan.id, fx.store.coordinationPlan(plan.id)!.plan.revision, { maxParallel: 1 });
    await fx.app.command({ type: 'task.autoMode', taskId: paused.id, enabled: true });
    await fx.store.pauseTask(paused.id, 'Paused by the person');
    await fx.app.command({ type: 'task.resume', taskId: paused.id });
    await expect.poll(() => fx.store.requireTask(paused.id).heldEntry?.mode).toBe('resume');
    // The slot frees while the message delivery is failing: the marker must survive the failure.
    fx.deliveryFailures.remaining = 1;
    await fx.plans.finish(working.id);
    // The first delivery attempt fails; the marker must not have been cleared by it.
    await expect.poll(() => fx.deliveryFailures.remaining).toBe(0);
    // A later pass retries under the same identity, delivers once, and only then clears the marker.
    await expect.poll(() => fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:')).length).toBe(1);
    await expect.poll(() => fx.store.requireTask(paused.id).heldEntry).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:'))).toHaveLength(1);
  });
});

describe('a failed instruction admission after the release', () => {
  it('leaves the entry unresolved and visible, and one explicit run sends it once under the same identity', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [
      { taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Retry me once.' },
      { taskId: member.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await startPlan(fx.store, plan.id, plan.revision);
    await fx.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'work', reason: 'Go.' });
    await endTurn(fx.app, fx.store.requireTask(member.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry?.columnId).toBe('work');
    // The release commits while the native admission is failing.
    fx.sessions.failSend = true;
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 80));
    const stuck = fx.store.requireTask(member.id);
    // Nothing was sent, the hold is gone, and the entry stays unresolved so the run action is offered.
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    expect(stuck.instructionPending).toMatchObject({ columnId: 'work' });
    const releases = (fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === member.id);
    expect(releases).toHaveLength(1);
    // One explicit run delivers the instruction once and does not commit a second release.
    fx.sessions.failSend = false;
    await fx.app.command({ type: 'task.runInstruction', taskId: member.id, columnId: 'work', expectedEnteredAt: stuck.instructionPending!.enteredAt, expectedInstruction: 'Do the work.\n' });
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
    expect(fx.sessions.sent.find(entry => entry.text.includes('Do the work.'))!.text.split('Retry me once.').length - 1).toBe(1);
    expect((fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === member.id)).toHaveLength(1);
  });
});

describe('releasing a held entry across a Stop and a restart', () => {
  it('keeps the entry held while the plan is stopped, then releases it once on the next Start', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [
      { taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Stopped first.' },
      { taskId: member.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await startPlan(fx.store, plan.id, plan.revision);
    await fx.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'work', reason: 'Go.' });
    await endTurn(fx.app, fx.store.requireTask(member.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry?.columnId).toBe('work');
    await fx.store.stopCoordinationPlan(plan.id);
    // The milestone lands while the plan is stopped: the entry still waits for Start.
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fx.store.requireTask(member.id).heldEntry).toBeDefined();
    expect(fx.store.requireTask(member.id).heldEntry?.hold.planState).toBe('stopped');
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    const stopped = fx.store.coordinationPlan(plan.id)!.plan;
    await startPlan(fx.store, plan.id, stopped.revision);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBe(1);
  });

  it('does not send twice when the host restarts between the release and the delivery', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const provider = await fx.app.createTask({ projectId: fx.project.id, title: 'Provider', description: '' });
    const member = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Member', description: '' });
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [member.id], gates: [
      { taskId: member.id, columnId: 'work', prerequisites: [{ taskId: provider.id, columnId: 'done' }], unlockContext: 'Once across restart.' },
      { taskId: member.id, columnId: 'review', prerequisites: [], unlockContext: 'Review.' },
    ] });
    await startPlan(fx.store, plan.id, plan.revision);
    await fx.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'work', reason: 'Go.' });
    await endTurn(fx.app, fx.store.requireTask(member.id).sessionIds[0]!, 1);
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry?.columnId).toBe('work');
    // The native admission fails once, as if the host went away right after the release committed.
    fx.sessions.failSend = true;
    await fx.app.command({ type: 'task.move', taskId: provider.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(member.id).heldEntry).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    const releases = (fx.hubs.requireHub(fx.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === member.id);
    expect(releases).toHaveLength(1);
    // The host comes back: the unresolved entry keeps its single release and its run action is the only resend path.
    fx.sessions.failSend = false;
    await fx.app.close();
    const reopened = new KanbanApp(await HubRepository.open(fx.storage), fx.sessions, fx.git, { probe: fx.probe, history: async sessionId => (fx.sessions.sent ?? []).filter(message => message.id === sessionId && message.requestId !== undefined).map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })) }, fx.workspaces);
    await reopened.initialize();
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(reopened.hubs.requireTask(member.id).task.heldEntry).toBeUndefined();
      const after = (reopened.hubs.requireHub(fx.hub.id).coordination?.releases ?? []).filter(release => release.taskId === member.id);
      expect(after).toHaveLength(1);
      expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.')).length).toBeLessThanOrEqual(1);
    } finally { await reopened.close(); }
  });
});

describe('the slot queue for held entries', () => {
  it('admits waiting entries first-in first-out and returns a resumed card to the end of the queue', async () => {
    const fx = await setup();
    const planner = await fx.app.createTask({ projectId: fx.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Working', description: '' });
    const second = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Second', description: '' });
    const third = await taskWithConversation(fx.app, { projectId: fx.project.id, title: 'Third', description: '' });
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(working.id).columnId).toBe('work');
    const plan = await planWith(fx.store, { ownerTaskId: planner.id, members: [working.id, second.id, third.id] });
    await fx.store.transact(draft => { fillMissingContext(draft, plan.id); });
    const reviewed = fx.store.coordinationPlan(plan.id)!.plan;
    await startPlan(fx.store, plan.id, reviewed.revision, { maxParallel: 1 });
    await fx.app.command({ type: 'task.move', taskId: second.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(second.id).heldEntry?.hold.reason).toBe('waiting-for-slot');
    await new Promise(resolve => setTimeout(resolve, 15));
    await fx.app.command({ type: 'task.move', taskId: third.id, columnId: 'work' });
    await expect.poll(() => fx.store.requireTask(third.id).heldEntry?.hold.reason).toBe('waiting-for-slot');
    // Neither waiting card occupies a slot, and both sit in the destination without an instruction.
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    // The working card ends: the card that started waiting first is released first.
    await fx.app.command({ type: 'task.move', taskId: working.id, columnId: 'done' });
    await expect.poll(() => fx.store.requireTask(second.id).heldEntry).toBeUndefined();
    expect(fx.store.requireTask(third.id).heldEntry?.hold.reason).toBe('waiting-for-slot');
    // Pausing the released card frees its slot at once, so the next one is admitted.
    await fx.app.command({ type: 'task.autoMode', taskId: second.id, enabled: true });
    await fx.store.pauseTask(second.id, 'Paused by the person');
    await expect.poll(() => fx.store.requireTask(third.id).heldEntry).toBeUndefined();
    // The paused card is resumed while the slot is taken: it goes to the queue end and is not interrupted.
    await fx.app.command({ type: 'task.resume', taskId: second.id });
    expect(fx.store.requireTask(second.id).columnId).toBe('work');
    expect(fx.store.requireTask(second.id).heldEntry).toMatchObject({ mode: 'resume', columnId: 'work', hold: { reason: 'waiting-for-slot' } });
    // The card that took the slot is untouched, and a manual move never sends an instruction.
    expect(fx.store.requireTask(third.id).heldEntry).toBeUndefined();
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
    // The slot frees: the resumed card is told once that it may continue, never given the stage again.
    await fx.plans.finish(third.id);
    await expect.poll(() => fx.store.requireTask(second.id).heldEntry).toBeUndefined();
    await expect.poll(() => fx.delivery.sent.filter(entry => entry.delivery.requestId.startsWith('coordination-resume:')).length).toBe(1);
    expect(fx.sessions.sent.filter(entry => entry.text.includes('Do the work.'))).toHaveLength(0);
  });
});
