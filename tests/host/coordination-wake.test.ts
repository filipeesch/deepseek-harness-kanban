import { afterEach, describe, expect, it, vi } from 'vitest';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { KanbanApp } from '../../src/host/app.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import type { TaskMessageDeliveryPort } from '../../src/shared/ports.js';
import type { TaskMessageDelivery } from '../../src/shared/task-message.js';
import { fixture, planWith, startPlan, taskWithConversation } from './helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';

const SLOT_FLOW = [
  'name: Slot flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: |',
  '      Apply the change.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

const FLOW = [
  'name: Wake flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply, done]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: |',
  '      Apply the change.',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

interface SentDelivery { readonly sessionId: string; readonly delivery: TaskMessageDelivery }
interface FakeDelivery extends TaskMessageDeliveryPort {
  readonly sent: SentDelivery[];
  readonly seen: Set<string>;
  fail: boolean;
}
function fakeDelivery(): FakeDelivery {
  const sent: SentDelivery[] = [];
  const seen = new Set<string>();
  return {
    sent, seen, fail: false,
    async deliver(sessionId, delivery) {
      if (this.fail) throw new Error('delivery unavailable');
      const key = sessionId + ':' + delivery.requestId;
      if (seen.has(key)) return;
      seen.add(key);
      sent.push({ sessionId, delivery });
    },
  };
}

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0).reverse()) await f.close(); });

async function setup(configure?: (delivery: FakeDelivery) => void) {
  const delivery = fakeDelivery();
  configure?.(delivery);
  let sessions: Awaited<ReturnType<typeof fixture>>['sessions'] | undefined;
  const f = await fixture({
    taskMessageDelivery: delivery,
    history: async sessionId => (sessions?.sent ?? [])
      .filter(message => message.id === sessionId && message.requestId !== undefined)
      .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
  });
  sessions = f.sessions;
  active.push(f);
  await f.store.setWorkflow(FLOW);
  const real = new CoordinationPlans(f.app.hubs, { nativeBusy: taskId => f.app.pendingUserBusy(taskId) });
  // Tests in this file are about wake and slots, not the context rule: when Start refuses
  // for missing context, complete it as an unconditional gate and start again. The
  // refusal itself is covered in the domain and tool tests.
  const plans = Object.create(real) as CoordinationPlans;
  plans.start = async (planId, input) => {
    try { return await real.start(planId, input); } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('has no gate context for the stage')) throw error;
      await f.store.transact(draft => { fillMissingContext(draft, planId); });
      return real.start(planId, { ...input, expectedRevision: f.store.coordinationPlan(planId)!.plan.revision });
    }
  };
  return { ...f, delivery, plans };
}


async function endTurn(app: Awaited<ReturnType<typeof fixture>>['app'], sessionId: string, seq: number): Promise<void> {
  vi.useFakeTimers();
  try {
    app.observe(sessionId, { type: 'turn/end', seq, data: { turn: 1, reason: { kind: 'completed' } } } as never);
    await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 25);
  } finally { vi.useRealTimers(); }
}

describe('coordination wake delivery on the host', () => {
  it('wakes one backlog member plus the in-progress members, keeps cards still, and sends the receipt only', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const working: Awaited<ReturnType<typeof taskWithConversation>>[] = [];
    for (let index = 0; index < 3; index += 1) {
      const task = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Working ' + index, description: '' });
      await f.app.command({ type: 'task.move', taskId: task.id, columnId: 'apply' });
      await expect.poll(() => f.store.requireTask(task.id).columnId).toBe('apply');
      working.push(task);
    }
    const backlog: Array<{ id: string; title: string }> = [];
    for (let index = 0; index < 5; index += 1) {
      backlog.push(await f.store.createTask({ projectId: f.project.id, title: 'Ready ' + index, description: '' }));
    }
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      members: working.map(task => task.id),
      gates: backlog.map(task => ({ taskId: task.id, columnId: 'apply', prerequisites: [], unlockContext: 'Context for ' + task.title })),
    });
    const receipt = await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Begin your work.', maxParallel: 4 });
    expect(receipt.woken).toHaveLength(4);
    for (const member of receipt.woken) {
      expect(Object.keys(member).sort()).toEqual(['stage', 'taskId', 'title']);
      expect(member.stage.id).toBeDefined();
    }
    expect(receipt.woken.map(member => member.taskId)).toContain(working[0]!.id);
    expect(receipt.woken.filter(member => backlog.some(task => task.id === member.taskId))).toHaveLength(1);
    // No card moved: the woken backlog member stays in its stage until it declares a transition.
    for (const task of backlog) expect(f.store.requireTask(task.id).columnId).toBe('backlog');
    // Every woken member receives one inter-card message; the backlog member gets a conversation and worktree.
    await expect.poll(() => f.delivery.sent.length).toBe(4);
    const backlogWake = f.delivery.sent.find(sent => sent.delivery.text.includes('Context for Ready'));
    expect(backlogWake).toBeDefined();
    expect(backlogWake!.delivery.senderTaskId).toBe(planner.id);
    expect(backlogWake!.delivery.text).toContain('Begin your work.');
    expect(backlogWake!.delivery.text).toContain('Context for Ready 0');
    const wokeTask = f.store.requireTask(backlog[0]!.id);
    expect(wokeTask.sessionIds.length).toBe(1);
    expect(wokeTask.sessionIds[0]).toBe(backlogWake!.sessionId);
    await expect.poll(() => (f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes ?? []).every(wake => wake.confirmed)).toBe(true);
    // Start again on the active plan is refused.
    await expect(f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Again.' })).rejects.toMatchObject({ code: 'PLAN_ACTIVE' });
  });

  it('delivers a gate paragraph once across Stop, restart, and a new Start, then omits it at entry', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Read this shared context once.' }],
    });
    const gateId = plan.gates[0]!.id;
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 2 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.text).toContain('Read this shared context once.');
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(f.store.coordinationPlan(plan.id)!.plan.delivered?.[member.id]?.[gateId]).toBe('wake');
    await f.plans.stop(plan.id);

    // Restart the host on the same storage: the delivery ledger survives the activation boundary.
    await f.app.close();
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, {
      probe: f.probe, taskMessageDelivery: f.delivery,
      history: async sessionId => f.sessions.sent
        .filter(message => message.id === sessionId && message.requestId !== undefined)
        .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
    }, f.workspaces);
    try {
      await reopened.initialize();
      const reopenedHub = reopened.hubs.requireHub(reopened.hubs.defaultHubId());
      const stored = reopenedHub.coordination!.plans.find(value => value.id === plan.id)!;
      expect(stored.delivered?.[member.id]?.[gateId]).toBe('wake');
      // The member was woken once: the second Start wakes only a member that was never woken.
      const newcomer = await taskWithConversation(reopened, { projectId: f.project.id, title: 'Newcomer', description: '' });
      await reopened.hubs.defaultHub().patchCoordinationPlan(plan.id, { expectedRevision: stored.revision, addMembers: [newcomer.id] });
      await reopened.hubs.defaultHub().transact(draft => { fillMissingContext(draft, plan.id); });
      const reopenedPlans = new CoordinationPlans(reopened.hubs, { nativeBusy: taskId => reopened.pendingUserBusy(taskId) });
      const reviewed = reopened.hubs.requireHub(reopened.hubs.defaultHubId()).coordination!.plans.find(value => value.id === plan.id)!;
      await reopenedPlans.start(plan.id, { expectedRevision: reviewed.revision, message: 'Second start.', maxParallel: 2 });
      await expect.poll(() => f.delivery.sent.length).toBe(2);
      expect(f.delivery.sent[1]!.delivery.text).toContain('Second start.');
      expect(f.delivery.sent.filter(entry => entry.delivery.text.includes('Read this shared context once.'))).toHaveLength(1);
      const afterSecond = reopened.hubs.requireHub(reopened.hubs.defaultHubId()).coordination!.plans.find(value => value.id === plan.id)!;
      expect(afterSecond.lastActive?.wakes?.some(wake => wake.taskId === member.id)).toBe(false);
      expect(afterSecond.lastActive?.wakes?.some(wake => wake.taskId === newcomer.id)).toBe(true);

      const sessionId = reopenedHub.tasks.find(task => task.id === member.id)!.sessionIds[0]!;
      await reopened.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
      await endTurn(reopened, sessionId, 1);
      await expect.poll(() => reopened.hubs.requireTask(member.id).task.columnId).toBe('apply');
      await expect.poll(() => f.sessions.sent.some(message => message.kind === 'stage-instruction' && message.text.includes('Apply the change.'))).toBe(true);
      const instruction = f.sessions.sent.find(message => message.kind === 'stage-instruction' && message.text.includes('Apply the change.'));
      expect(instruction?.text).not.toContain('Read this shared context once.');
      expect(instruction?.text).toContain('Apply the change.');
      const releases = reopened.hubs.requireHub(reopened.hubs.defaultHubId()).coordination?.releases ?? [];
      expect(releases.find(release => release.taskId === member.id)?.paragraphDelivered).toBe('wake');
    } finally {
      await reopened.close();
    }
  });

  it('clears a dropped wake ledger and delivers the gate paragraph once after reopen', async () => {
    const f = await setup(delivery => { delivery.fail = true; });
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Read this exactly once.' }],
    });
    const gateId = plan.gates[0]!.id;
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'First start.', maxParallel: 2 });
    await expect.poll(() => f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes?.[0]?.confirmed).toBe(false);
    expect(f.store.coordinationPlan(plan.id)!.plan.delivered?.[member.id]?.[gateId]).toBe('wake');
    expect(f.delivery.sent).toHaveLength(0);
    // Finishing before delivery makes the host drop the wake and its ledger entries.
    await f.plans.finish(member.id);
    await expect.poll(() => f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes?.length ?? 0).toBe(0);
    expect(f.store.coordinationPlan(plan.id)!.plan.delivered?.[member.id]?.[gateId]).toBeUndefined();
    await f.plans.stop(plan.id);
    const reopened = await f.plans.patch(plan.id, {
      expectedRevision: f.store.coordinationPlan(plan.id)!.plan.revision,
      reopenMembers: [member.id],
    });
    f.delivery.fail = false;
    await f.plans.start(plan.id, { expectedRevision: reopened.plan.revision, message: 'Second start.', maxParallel: 2 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.text).toContain('Second start.');
    expect(f.delivery.sent[0]!.delivery.text).toContain('Read this exactly once.');
    const stored = f.store.coordinationPlan(plan.id)!.plan;
    expect(stored.lastActive?.wakes?.[0]?.gateIdsDelivered).toEqual([gateId]);
    expect(stored.delivered?.[member.id]?.[gateId]).toBe('wake');
  });

  it('holds unconditional-gate and later-gated initial exits through the real declared-transition path and releases FIFO', async () => {
    const f = await setup();
    await f.store.setWorkflow(SLOT_FLOW);
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Working', description: '' });
    await f.app.command({ type: 'task.move', taskId: working.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(working.id).columnId).toBe('apply');
    const gapless = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Gapless', description: '' });
    const laterGated = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Later gated', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      members: [working.id, gapless.id],
      gates: [{ taskId: laterGated.id, columnId: 'done', prerequisites: [], unlockContext: 'Later stage context.' }],
    });
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 1 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    // Both initial-stage members declare their exit toward apply while the slot is occupied.
    await f.app.command({ type: 'task.autoMode', taskId: gapless.id, enabled: true });
    await endTurn(f.app, f.store.requireTask(gapless.id).sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(gapless.id).heldEntry?.hold?.reason).toBe('waiting-for-slot');
    // The card is in its destination; only the entry waits for a slot.
    expect(f.store.requireTask(gapless.id).columnId).toBe('apply');
    // Start required a context for the stage this card exits to, so its slot hold names that unconditional gate.
    expect(f.store.requireTask(gapless.id).heldEntry?.hold?.gateId).toBeDefined();
    await f.app.command({ type: 'task.autoMode', taskId: laterGated.id, enabled: true });
    await endTurn(f.app, f.store.requireTask(laterGated.id).sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(laterGated.id).heldEntry?.hold?.reason).toBe('waiting-for-slot');
    expect(f.store.requireTask(laterGated.id).columnId).toBe('apply');
    expect(f.store.requireTask(laterGated.id).heldEntry?.hold?.gateId).toBeDefined();
    // The held requests are durable Hub state, including across a schema read.
    const hubState = f.store.snapshot();
    expect(hubState.tasks.find(task => task.id === gapless.id)?.heldEntry?.hold).toMatchObject({ reason: 'waiting-for-slot' });

    // The member working in a later stage ends in a terminal stage and frees its slot.
    await f.app.command({ type: 'task.move', taskId: working.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(working.id).columnId).toBe('done');
    // The earlier-queued entry is released first: its marker is gone, the later one still waits.
    await expect.poll(() => f.store.requireTask(gapless.id).heldEntry).toBeUndefined();
    expect(f.store.requireTask(laterGated.id).heldEntry?.hold?.reason).toBe('waiting-for-slot');
    // Finishing the released member frees the next slot in queue order.
    await f.plans.finish(gapless.id);
    await expect.poll(() => f.store.requireTask(laterGated.id).heldEntry).toBeUndefined();
  });

  it('holds an initial-stage exit without a slot and releases it when a slot opens', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Working', description: '' });
    await f.app.command({ type: 'task.move', taskId: working.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(working.id).columnId).toBe('apply');
    const queued = await f.store.createTask({ projectId: f.project.id, title: 'Queued', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      members: [working.id],
      gates: [{ taskId: queued.id, columnId: 'apply', prerequisites: [], unlockContext: 'Wait your turn.' }],
    });
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 1 });
    await f.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === queued.id)!;
      task.pendingTransition = { id: 'queued-exit', fromColumnId: 'backlog', columnId: 'apply', mode: 'move', status: 'waiting' };
    });
    // The card enters its destination at once; the entry is what waits for a slot.
    await expect.poll(() => f.store.requireTask(queued.id).heldEntry?.hold.reason).toBe('waiting-for-slot');
    expect(f.store.requireTask(queued.id).columnId).toBe('apply');
    expect(f.store.requireTask(queued.id).pendingTransition).toBeUndefined();
    expect(f.delivery.sent.filter(entry => entry.delivery.text.includes('Wait your turn.'))).toHaveLength(0);
    await f.plans.finish(working.id);
    // The slot frees: the entry is released, and the marker is gone.
    await expect.poll(() => f.store.requireTask(queued.id).heldEntry).toBeUndefined();
    expect(f.store.requireTask(queued.id).columnId).toBe('apply');
  });

  it('never wakes a member with a pending question and reports it by validation', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const waiting = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Waiting for the person', description: '' });
    const free = await f.store.createTask({ projectId: f.project.id, title: 'Free', description: '' });
    f.sessions.awaiting.add(f.store.requireTask(waiting.id).sessionIds[0]!);
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [waiting.id, free.id] });
    await expect.poll(() => f.app.pendingUserBusy(waiting.id)).toBe(true);
    const validation = await f.plans.validate(plan.id);
    expect(validation?.members?.find(member => member.taskId === waiting.id)?.reason).toBe('pending-user');
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 1 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.text).not.toContain('Waiting for the person');
    const wakes = f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes ?? [];
    expect(wakes.map(wake => wake.taskId)).toEqual([free.id]);
  });

  it('wakes a card whose turn is running, while a pending question keeps it awake-free', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const running = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Running member', description: '' });
    const sessionId = f.store.requireTask(running.id).sessionIds[0]!;
    f.sessions.busy.add(sessionId);
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [running.id] });
    await expect.poll(() => f.app.pendingUserBusy(running.id)).toBe(false);
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Join at the next step.', maxParallel: 2 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.text).toContain('Join at the next step.');
    expect(f.sessions.busy.has(sessionId)).toBe(true);
  });

  it('excludes a finished member from Start and Stop, frees its slot, and restores it on reopen', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Working', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Finished member', description: '' });
    await f.app.command({ type: 'task.move', taskId: working.id, columnId: 'apply' });
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(working.id).columnId).toBe('apply');
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [working.id, member.id] });
    await f.plans.finish(member.id);
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Wake workers.', maxParallel: 1 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.text).not.toContain('Finished member');
    const wakes = f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes ?? [];
    expect(wakes.map(wake => wake.taskId)).toEqual([working.id]);
    const halted = await f.plans.stop(plan.id, { haltInFlight: true, message: 'Wrap up.' });
    expect(halted.halted.map(entry => entry.taskId)).toEqual([working.id]);
    await expect.poll(() => f.delivery.sent.some(sent => sent.delivery.text.includes('Wrap up.'))).toBe(true);
    expect(f.delivery.sent.some(sent => sent.delivery.text.includes('Wrap up.') && sent.sessionId === f.store.requireTask(member.id).sessionIds[0])).toBe(false);
    // Reopening through a patch makes the member eligible for the next Start.
    const reopened = await f.plans.patch(plan.id, { expectedRevision: f.store.coordinationPlan(plan.id)!.plan.revision, reopenMembers: [member.id] });
    expect(reopened.changed.reopenedMembers).toEqual([member.id]);
    await f.plans.start(plan.id, { expectedRevision: reopened.plan.revision, message: 'Wake everyone.', maxParallel: 2 });
    // The reopened member is woken like one never woken; the one already woken keeps its place and gets nothing.
    await expect.poll(() => f.delivery.sent.filter(sent => sent.delivery.text.includes('Wake everyone.')).length).toBe(1);
    const second = f.delivery.sent.find(sent => sent.delivery.text.includes('Wake everyone.'))!;
    expect(second.sessionId).toBe(f.store.requireTask(member.id).sessionIds[0]);
    expect(f.delivery.sent.filter(sent => sent.sessionId === f.store.requireTask(working.id).sessionIds[0] && sent.delivery.text.includes('Wake everyone.'))).toHaveLength(0);
  });

  it('retries an unconfirmed wake with the same identity and resumes on initialize', async () => {
    const f = await setup(delivery => { delivery.fail = true; });
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await f.store.createTask({ projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [member.id] });
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 2 });
    await new Promise(resolve => setTimeout(resolve, 30));
    const wake = f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes?.[0];
    expect(wake).toMatchObject({ taskId: member.id, confirmed: false });
    f.delivery.fail = false;
    await f.app.initialize();
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    expect(f.delivery.sent[0]!.delivery.requestId).toBe('coordination-wake:' + plan.id + ':' + f.store.coordinationPlan(plan.id)!.plan.lastActive!.activation!.id + ':' + member.id);
    await expect.poll(() => f.store.coordinationPlan(plan.id)!.plan.lastActive?.wakes?.[0]?.confirmed).toBe(true);
    // A replayed pass sends nothing more for the confirmed wake.
    await f.store.transact(() => {});
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.delivery.sent).toHaveLength(1);
  });

  it('halts in-progress members once on Stop with halt_in_flight and sends nothing without it', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const working = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Working', description: '' });
    await f.app.command({ type: 'task.move', taskId: working.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(working.id).columnId).toBe('apply');
    const backlog = await f.store.createTask({ projectId: f.project.id, title: 'Backlog', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, members: [working.id, backlog.id] });
    await f.plans.start(plan.id, { expectedRevision: plan.revision, message: 'Go.', maxParallel: 1 });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
    const stopped = await f.plans.stop(plan.id);
    expect(stopped.halted).toEqual([]);
    expect(f.store.coordinationPlan(plan.id)!.plan.halts).toBeUndefined();
    // Start a fresh activation: members already woken are not woken again, so a member that was
    // never woken is added and receives it. Then stop that activation with a halt message.
    const late = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Late member', description: '' });
    await f.app.command({ type: 'task.move', taskId: late.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(late.id).columnId).toBe('apply');
    const patched = await f.plans.patch(plan.id, { expectedRevision: f.store.coordinationPlan(plan.id)!.plan.revision, addMembers: [late.id] });
    await f.store.transact(draft => { fillMissingContext(draft, plan.id); });
    await f.plans.start(plan.id, { expectedRevision: f.store.coordinationPlan(plan.id)!.plan.revision, message: 'Go again.', maxParallel: 2 });
    void patched;
    await expect.poll(() => f.delivery.sent.length).toBe(2);
    const halted = await f.plans.stop(plan.id, { haltInFlight: true, message: 'Wrap up.' });
    expect(halted.halted.map(member => member.taskId).sort()).toEqual([working.id, late.id].sort());
    await expect.poll(() => f.delivery.sent.some(sent => sent.delivery.text.includes('Wrap up.'))).toBe(true);
    const haltMessage = f.delivery.sent.find(sent => sent.delivery.text.includes('Wrap up.'))!;
    expect(haltMessage.delivery.requestId).toContain('coordination-halt:' + plan.id + ':');
    await expect.poll(() => (f.store.coordinationPlan(plan.id)!.plan.halts ?? []).every(halt => halt.confirmed)).toBe(true);
  });

  it('guards a legacy active plan without waking until its next Start', async () => {
    const f = await setup();
    const planner = await f.store.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.store.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await f.store.createTask({ projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'apply' }], unlockContext: 'Legacy paragraph.' }],
    });
    // Freeze a legacy active snapshot without an activation.
    await f.store.transact(draft => {
      const stored = draft.coordination!.plans.find(value => value.id === plan.id)!;
      stored.state = 'active';
      stored.lastActive = {
        revision: stored.revision,
        activatedAt: new Date().toISOString(),
        members: [...stored.members],
        gates: stored.gates.map(gate => ({ ...gate })),
      };
    });
    await f.app.initialize();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.delivery.sent).toHaveLength(0);
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    // The legacy plan keeps guarding: the gate holds the entry while its milestone is missing.
    expect(f.store.coordinationPlan(plan.id)!.plan.lastActive?.activation).toBeUndefined();
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(source.id).columnId).toBe('apply');
    await f.store.stopCoordinationPlan(plan.id);
    const current = f.store.coordinationPlan(plan.id)!.plan;
    await f.plans.start(plan.id, { expectedRevision: current.revision, message: 'Wake now.' });
    await expect.poll(() => f.delivery.sent.length).toBe(1);
  });
});
