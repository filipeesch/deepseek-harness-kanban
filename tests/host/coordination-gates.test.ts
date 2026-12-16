import { afterEach, describe, expect, it, vi } from 'vitest';
import { TURN_ADVANCE_SETTLE_MS } from '../../src/host/turn-advance.js';
import { join } from 'node:path';
import { KanbanApp } from '../../src/host/app.js';
import { HubRepository } from '../../src/host/hub-repository.js';
import * as operations from '../../src/domain/hub-operations.js';
import { fixture, taskWithConversation, TestSessions, planWith, startPlan, patchPlan } from './helpers.js';
import { fillMissingContext } from '../support/coordination-context.js';
import { boardCoordinationView } from '../../src/domain/coordination-view.js';
import { createStageInstructionMessage } from '../../src/host/stage-message.js';

const FLOW = [
  'name: Coordination flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: |',
  '      Apply the change.',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

let active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { vi.useRealTimers(); for (const f of active.splice(0)) await f.close(); });
const PLANNED_FLOW = [
  'name: Planned flow',
  'initial_column: start',
  'columns:',
  '  - id: start',
  '    label: Start',
  '    on_enter_prompt: |',
  '      Start in the initial stage.',
  '  - id: apply',
  '    label: Apply',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

let sessions: TestSessions | undefined;
async function setup(flow = FLOW) {
  const f = await fixture({
    history: async sessionId => (sessions?.sent ?? [])
      .filter(message => message.id === sessionId && message.requestId !== undefined)
      .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
  });
  active.push(f);
  sessions = f.sessions;
  await f.store.setWorkflow(flow);
  return f;
}

const turnEnd = (seq: number, kind = 'completed') => ({ type: 'turn/end', seq, data: { turn: 1, reason: { kind } } });
async function endTurn(app: KanbanApp, sessionId: string, seq: number, kind = 'completed'): Promise<void> {
  vi.useFakeTimers();
  try {
    app.observe(sessionId, turnEnd(seq, kind));
    await vi.advanceTimersByTimeAsync(TURN_ADVANCE_SETTLE_MS + 25);
  } finally { vi.useRealTimers(); }
}

/** The persisted stage entries of one task, as the milestone ledger proves them. */
function stageEntries(f: Awaited<ReturnType<typeof fixture>>, taskId: string): string[] {
  const hub = f.hubs.requireHub(f.hubs.defaultHubId());
  return (hub.coordination?.entries ?? []).filter(entry => entry.taskId === taskId).map(entry => entry.columnId);
}

function releasesOf(f: Awaited<ReturnType<typeof fixture>>, taskId: string) {
  const hub = f.hubs.requireHub(f.hubs.defaultHubId());
  return (hub.coordination?.releases ?? []).filter(release => release.taskId === taskId);
}

describe('coordination plan entry gates', () => {
  it('holds an authorized entry without placing or sending until the milestone lands', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Read the implementation of Source before you start.' }],
    });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });

    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    // The card is placed in its destination, which proves no milestone and sends nothing.
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(stageEntries(f, member.id)).toEqual(['backlog']);
    expect(f.sessions.sent).toHaveLength(0);

    // The milestone lands through a separate card: one entry fact, then the release.
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(f.store.requireTask(member.id).pendingTransition).toBeUndefined();
    const sent = f.sessions.sent[0]!.text;
    expect(sent).toContain('Apply the change.');
    expect(sent).toContain('Read the implementation of Source before you start.');
    const release = releasesOf(f, member.id)[0]!;
    expect(release.planRevision).toBe(plan.revision);
    expect(release.paragraph).toContain('Read the implementation');
    await expect.poll(() => releasesOf(f, member.id)[0]?.outcome).toBe('confirmed');
  });

  it('does not release while the plan is stopped, then releases on Start without another turn', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Start from the reviewed paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await f.store.stopCoordinationPlan(plan.id);
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.planState).toBe('stopped');
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.sessions.sent).toHaveLength(0);
    await startPlan(f.store, plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    // The first activation delivered the paragraph with the wake, so the entry does not repeat it.
    expect(f.sessions.sent[0]!.text).toContain('Apply the change.');
    expect(f.sessions.sent[0]!.text).not.toContain('Start from the reviewed paragraph.');
    expect(releasesOf(f, member.id)[0]?.paragraphDelivered).toBe('wake');
  });

  it('retains a planned creation until Start and releases its first execution once', async () => {
    const f = await setup(PLANNED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: plan.boardId, title: 'Created member', description: '', coordinationPlanId: plan.id }, true);
    expect(created.firstExecution.status).toBe('held');
    expect(created.task.deferredFirstStart?.status).toBe('held');
    expect(f.store.snapshot().tasks.find(task => task.id === created.task.id)).toBeDefined();
    expect(f.sessions.sent).toHaveLength(0);
    expect(f.store.requireTask(created.task.id).sessionIds).toEqual([]);
    // Neither preparation nor a manual run may start the retained entry before Start.
    const marker = f.store.requireTask(created.task.id).instructionPending!;
    await expect(f.app.startFirstExecution(created.task.id, { send: false, columnId: 'start', expectedEnteredAt: marker.enteredAt })).rejects.toMatchObject({ code: 'COORDINATION_HELD' });
    await expect(f.app.command({ type: 'task.runInstruction', taskId: created.task.id, columnId: 'start', expectedEnteredAt: marker.enteredAt, expectedInstruction: f.store.requireTask(created.task.id).deferredFirstStart!.instruction! })).rejects.toMatchObject({ code: 'COORDINATION_HELD' });
    // The linked creation is a reviewed membership change: the plan revision advanced,
    // so the earlier revision can no longer be patched or started.
    const reviewed = f.store.coordinationPlan(plan.id)!.plan;
    expect(reviewed.revision).toBe(plan.revision + 1);
    await expect(startPlan(f.store, plan.id, plan.revision)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    // The planner authors the gate once the member exists, then starts the reviewed revision.
    const patched = await patchPlan(f.store, plan.id, { expectedRevision: reviewed.revision, upsertGates: [{ taskId: created.task.id, columnId: 'start', prerequisites: [], unlockContext: 'The plan reviewed this card before it started.' }] });
    // Resolve the worktree choice so the release can prepare this card.
    await f.app.command({ type: 'worktree.dismiss', taskId: created.task.id });
    await startPlan(f.store, plan.id, patched.revision);
    await expect.poll(() => f.store.requireTask(created.task.id).deferredFirstStart?.status).toBe('started');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Start in the initial stage.');
    expect(f.sessions.sent[0]!.text).toContain('The plan reviewed this card before it started.');
  });
});

const TWO_GATE_FLOW = [
  'name: Two gates',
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

describe('coordination gates across entry paths', () => {
  it('applies two independent gates of the same card without another source turn', async () => {
    const f = await setup(TWO_GATE_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const sourceA = await f.app.createTask({ projectId: f.project.id, title: 'Source A', description: '' });
    const sourceB = await f.app.createTask({ projectId: f.project.id, title: 'Source B', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, {
      ownerTaskId: planner.id,
      gates: [
        { taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: sourceA.id, columnId: 'done' }], unlockContext: 'Read Source A first.' },
        { taskId: member.id, columnId: 'done', prerequisites: [{ taskId: sourceB.id, columnId: 'apply' }], unlockContext: 'Then read Source B before finishing.' },
      ],
    });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.sessions.sent).toHaveLength(0);

    // The first milestone releases the first entry only.
    await f.app.command({ type: 'task.move', taskId: sourceA.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Read Source A first.');

    // The second destination needs the member to be moved, and it holds independently.
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[1]!.id);
    // The card sits in the second destination, but its entry there proves nothing yet.
    expect(f.store.requireTask(member.id).columnId).toBe('done');
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(f.sessions.sent).toHaveLength(1);

    // The second milestone releases it as a no-turn entry: no destination instruction exists.
    await f.app.command({ type: 'task.move', taskId: sourceB.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry).toBeUndefined();
    expect(f.store.requireTask(member.id).columnId).toBe('done');
    expect(f.sessions.sent).toHaveLength(1);
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply', 'done']);
    const releases = releasesOf(f, member.id);
    expect(releases).toHaveLength(2);
    expect(releases.map(release => release.paragraph)).toEqual(['Read Source A first.', 'Then read Source B before finishing.']);
    expect(releases[1]!.outcome).toBe('no-turn');
  });

  it('delivers the patched paragraph after Stop, patch, and Start of a held request', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Old paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    await f.store.stopCoordinationPlan(plan.id);
    // The milestone lands while stopped; the request still waits for Start.
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.planState).toBe('stopped');
    expect(f.sessions.sent).toHaveLength(0);
    const patched = await patchPlan(f.store, plan.id, { expectedRevision: plan.revision, upsertGates: [{ id: plan.gates[0]!.id, taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'New paragraph.' }] });
    expect(patched.revision).toBe(plan.revision + 1);
    await startPlan(f.store, plan.id, patched.revision);
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('New paragraph.');
    expect(f.sessions.sent[0]!.text).not.toContain('Old paragraph.');
  });

  it('releases a held request after the host restarts', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Survive the restart.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.sessions.sent).toHaveLength(0);

    await f.app.close();
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe, history: async sessionId => (sessions?.sent ?? []).filter(message => message.id === sessionId && message.requestId !== undefined).map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })) }, f.workspaces);
    await reopened.initialize();
    try {
      await reopened.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
      await expect.poll(() => reopened.hubs.requireTask(member.id).task.columnId).toBe('apply');
      await new Promise(resolve => setTimeout(resolve, 50));
      const after = reopened.hubs.requireTask(member.id).task;
      expect({ sent: f.sessions.sent.length, pending: after.pendingTransition?.status, error: after.pendingTransition?.error, instructionPending: after.instructionPending }).toEqual({ sent: 1 });
      expect(f.sessions.sent[0]!.text).toContain('Survive the restart.');
    } finally {
      await reopened.close();
    }
  });

  it('retries a failed released delivery with the same paragraph and identity', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Deliver this paragraph once.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    f.sessions.failSend = true;
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).pendingTransition?.status).toBe('failed');
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.sessions.sent).toHaveLength(0);
    expect(releasesOf(f, member.id)[0]?.outcome).toBe('pending');

    f.sessions.failSend = false;
    const requestId = f.store.requireTask(member.id).pendingTransition!.id;
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'apply')!.onEnterPrompt!;
    await f.app.command({ type: 'task.runInstruction', taskId: member.id, columnId: 'apply', expectedEnteredAt: f.store.requireTask(member.id).instructionPending!.enteredAt, expectedInstruction: instruction });
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Apply the change.');
    expect(f.sessions.sent[0]!.text).not.toContain('Deliver this paragraph once.');
    expect(f.sessions.sent[0]!.requestId).toBe(requestId);
    expect(releasesOf(f, member.id)[0]?.paragraphDelivered).toBe('wake');
    await expect.poll(() => releasesOf(f, member.id)[0]?.outcome).toBe('confirmed');
  });
});

const SCRIPTED_FLOW = [
  'name: Scripted start',
  'initial_column: start',
  'columns:',
  '  - id: start',
  '    label: Start',
  '    scripted:',
  '      language: bash',
  '      code: echo ok',
  '      exits:',
  '        ok: done',
  '  - id: review',
  '    label: Review',
  '    allowed_transitions: [done]',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

describe('planned scripted first execution', () => {
  it('retains a scripted initial entry until Start, preserving control and trust', async () => {
    const f = await setup(SCRIPTED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: plan.boardId, title: 'Scripted member', description: '', coordinationPlanId: plan.id }, true);
    expect(created.firstExecution.status).toBe('held');
    const held = f.store.requireTask(created.task.id);
    expect(held.deferredFirstStart).toMatchObject({ mode: 'scripted', status: 'held' });
    expect(held.scripted?.phase).toBe('capture-pending');
    expect(held.instructionPending).toBeUndefined();
    expect(f.sessions.sent).toEqual([]);
    const reviewed = f.store.coordinationPlan(plan.id)!.plan;
    await startPlan(f.store, plan.id, reviewed.revision);
    await expect.poll(() => f.store.requireTask(created.task.id).deferredFirstStart?.status).toBe('released');
    const released = f.store.requireTask(created.task.id);
    // The release authorizes the entry; capture, trust, and parameters stay as authored.
    expect(released.scripted?.phase).toBe('capture-pending');
    expect(f.sessions.sent).toEqual([]);
  });

  it('re-reads the live plan before freezing a planned release, so a queued Stop wins', async () => {
    const f = await setup(PLANNED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: plan.boardId, title: 'Planned member', description: '', coordinationPlanId: plan.id }, true);
    expect(created.firstExecution.status).toBe('held');
    await f.app.command({ type: 'worktree.dismiss', taskId: created.task.id });
    // The context Start requires is in place first, so Start and Stop are admitted back to back.
    await f.store.transact(draft => { fillMissingContext(draft, plan.id); });
    // Both writes are admitted before the asynchronous release pass can decide.
    const started = startPlan(f.store, plan.id, f.store.coordinationPlan(plan.id)!.plan.revision);
    const stopped = f.store.stopCoordinationPlan(plan.id);
    await started;
    await stopped;
    await new Promise(resolve => setTimeout(resolve, 50));
    // The pass re-read the live plan inside its transaction: no commitment behind a stopped plan.
    expect(f.store.requireTask(created.task.id).deferredFirstStart?.status).toBe('held');
    expect(releasesOf(f, created.task.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    // A later Start releases it exactly once.
    const reviewed = f.store.coordinationPlan(plan.id)!.plan;
    await startPlan(f.store, plan.id, reviewed.revision);
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    // The unconditional gate Start required records exactly one release, never a second one.
    expect(releasesOf(f, created.task.id)).toHaveLength(1);
  });

  it('releases an eligible planned first execution after a clean reopen', async () => {
    const f = await setup(PLANNED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: plan.boardId, title: 'Reopened member', description: '', coordinationPlanId: plan.id }, true);
    expect(created.firstExecution.status).toBe('held');
    await f.app.command({ type: 'worktree.dismiss', taskId: created.task.id });
    await f.app.close();
    const reviewed = f.store.coordinationPlan(plan.id)!.plan;
    await startPlan(f.store, plan.id, reviewed.revision);
    // Nothing else writes the Hub: the clean open itself must find the eligible intent.
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe }, f.workspaces);
    await reopened.initialize();
    try {
      await expect.poll(() => f.sessions.sent.length, { timeout: 5000 }).toBe(1);
      expect(f.sessions.sent[0]!.text).toContain('Start in the initial stage.');
    } finally {
      await reopened.close();
    }
  });
});

describe('coordination release guards and identity', () => {
  const humanEvent = (seq: number) => ({ type: 'user/message', seq, time: Date.now(), data: { source: { kind: 'user' }, text: 'Approved.' } });

  it('keeps a held entry while a native approval is pending, then releases on the native edge', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Read the source first.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);

    // The milestone lands while an approval is still pending: the request must stay put.
    const sessionId = member.sessionIds[0]!;
    f.sessions.approvals.add(sessionId);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await new Promise(resolve => setTimeout(resolve, 50));
    // The card is in its destination and the entry is still held: nothing is delivered.
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.store.requireTask(member.id).heldEntry).toBeDefined();
    expect(f.sessions.sent).toHaveLength(0);

    // Clearing the approval is a native status edge; no new source turn is admitted.
    f.sessions.approvals.delete(sessionId);
    f.app.observe(sessionId, humanEvent(9));
    await expect.poll(() => f.store.requireTask(member.id).heldEntry).toBeUndefined();
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Read the source first.');
  });

  it('does not treat a same-column reorder as a gated entry', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'backlog', prerequisites: [], unlockContext: 'Never delivered for a reorder.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    const before = f.store.requireTask(member.id).stageEntry?.id;
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'backlog' });
    const after = f.store.requireTask(member.id);
    expect(after.columnId).toBe('backlog');
    expect(after.stageEntry?.id).toBe(before);
    expect(after.pendingTransition?.coordination).toBeUndefined();
    expect(releasesOf(f, member.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
  });

  it('follows a true rename of the saved destination', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Renamed destination.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.entryId).toBeDefined();
    const entryId = f.store.requireTask(member.id).heldEntry!.entryId;
    // While the entry is held the board refuses to rename the stage it sits in,
    // so the binding is never silently rewritten.
    await expect(f.store.transact(draft => { operations.updateBoardStage(draft, f.board.id, { stageId: 'apply', patch: { id: 'verify' } }, f.hubs.operationDeps()); })).rejects.toMatchObject({ code: 'STAGE_RENAME_IN_FLIGHT' });
    expect(f.store.requireTask(member.id).heldEntry).toMatchObject({ entryId, columnId: 'apply' });
    // Once the milestone lands, the entry is released into the stage it was bound to.
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry).toBeUndefined();
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Renamed destination.');
  });

  it('refuses a replaced destination instead of retargeting the saved request', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Old destination.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.entryId).toBeDefined();
    const heldEntry = f.store.requireTask(member.id).heldEntry!;
    // A whole-workflow save that would drop the bound stage is refused while a card sits
    // in it, rather than retargeting or dropping the held entry.
    await expect(f.store.setWorkflow(['name: Coordination flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10)))).rejects.toMatchObject({ code: 'WORKFLOW_ORPHAN_COLUMNS' });
    // The held entry still owns exactly the stage it was placed in.
    expect(f.store.requireTask(member.id).heldEntry).toMatchObject({ entryId: heldEntry.entryId, columnId: 'apply' });
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry).toBeUndefined();
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
  });
});

describe('interrupted release reconciliation', () => {
  async function seedSending(f: Awaited<ReturnType<typeof setup>>, taskId: string, sessionId: string, release: Record<string, unknown>) {
    const at = new Date().toISOString();
    await f.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === taskId)!;
      task.columnId = 'apply';
      task.stageEntry = { id: 'entry-x', columnId: 'apply', stageIdentity: 'apply-key', enteredAt: at };
      task.instructionPending = { columnId: 'apply', enteredAt: 1 };
      task.pendingTransition = { id: 'pending-1', fromColumnId: 'backlog', columnId: 'apply', mode: 'run', status: 'sending', sessionId, text: 'Apply the change.', sourceEntryId: 'source-entry', destinationStageIdentity: 'apply-key' };
      draft.coordination = { plans: [], entries: [], releases: [release as never] };
    });
  }
  function reopenedWith(f: Awaited<ReturnType<typeof setup>>) {
    return HubRepository.open(f.storage).then(hubs => new KanbanApp(hubs, f.sessions, f.git, {
      probe: f.probe,
      history: async sessionId => (f.sessions.sent ?? [])
        .filter(message => message.id === sessionId && message.requestId !== undefined)
        .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
    }, f.workspaces));
  }
  const releaseRecord = (taskId: string) => ({ id: 'release-1', planId: 'plan', gateId: 'gate', planRevision: 1, taskId, columnId: 'apply', stageIdentity: 'apply-key', entryId: 'entry-x', requestId: 'pending-1', paragraph: 'Frozen paragraph.', outcome: 'pending', at: new Date().toISOString() });

  it('confirms a release whose exact append survived the interruption', async () => {
    const f = await setup();
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Interrupted', description: '' });
    const sessionId = member.sessionIds[0]!;
    f.sessions.sent.push({ id: sessionId, text: 'Apply the change.', requestId: 'pending-1', kind: 'stage-instruction' });
    await seedSending(f, member.id, sessionId, releaseRecord(member.id));
    await f.app.close();
    const reopened = await reopenedWith(f);
    await reopened.initialize();
    try {
      const stored = reopened.hubs.requireHub(f.hub.id);
      expect(stored.coordination?.releases[0]?.outcome).toBe('confirmed');
      expect(stored.tasks.find(task => task.id === member.id)?.pendingTransition).toMatchObject({ status: 'failed', error: { code: 'DELIVERY_UNCERTAIN' } });
    } finally { await reopened.close(); }
  });

  it('reconciles with the journaled destination session, not another open tab', async () => {
    const f = await setup();
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Journaled tab', description: '' });
    const destination = member.sessionIds[0]!;
    const other = await f.app.createConversation(member.id);
    f.sessions.sent.push({ id: destination, text: 'Apply the change.', requestId: 'pending-1', kind: 'stage-instruction' });
    await seedSending(f, member.id, other, { ...releaseRecord(member.id), sessionId: destination });
    await f.app.close();
    const reopened = await reopenedWith(f);
    await reopened.initialize();
    try {
      const stored = reopened.hubs.requireHub(f.hub.id);
      expect(stored.coordination?.releases[0]).toMatchObject({ outcome: 'confirmed', sessionId: destination });
    } finally { await reopened.close(); }
  });

  it('reports an unverifiable interrupted release as unconfirmed', async () => {
    const f = await setup();
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Absent', description: '' });
    await seedSending(f, member.id, member.sessionIds[0]!, releaseRecord(member.id));
    await f.app.close();
    const reopened = await reopenedWith(f);
    await reopened.initialize();
    try {
      const stored = reopened.hubs.requireHub(f.hub.id);
      expect(stored.coordination?.releases[0]?.outcome).toBe('unconfirmed');
    } finally { await reopened.close(); }
  });
});

const DECLARED_FLOW = [
  'name: Declared flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply, done]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: |',
  '      Apply the change.',
  '  - id: done',
  '    label: Done',
  '',
].join('\n');

describe('declared and manual gated routes', () => {
  it('holds a declared advance with auto mode off and releases it once', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Declared member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Declared paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Implement after the source lands.' });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.sessions.sent).toHaveLength(0);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Apply the change.');
    expect(f.sessions.sent[0]!.text).toContain('Declared paragraph.');
    await expect.poll(() => releasesOf(f, member.id)[0]?.outcome).toBe('confirmed');
  });

  it('holds a manual move, places without sending, and confirms when the instruction is run', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Manual member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Manual paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.sessions.sent).toHaveLength(0);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    // A manual move places without an agent turn; the context waits for the explicit run.
    expect(f.sessions.sent).toHaveLength(0);
    expect(releasesOf(f, member.id)[0]?.outcome).toBe('pending');
    const instruction = f.store.snapshot().workflow.columns.find(column => column.id === 'apply')!.onEnterPrompt!;
    await f.app.command({ type: 'task.runInstruction', taskId: member.id, columnId: 'apply', expectedEnteredAt: f.store.requireTask(member.id).instructionPending!.enteredAt, expectedInstruction: instruction });
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Manual paragraph.');
    await expect.poll(() => releasesOf(f, member.id)[0]?.outcome).toBe('confirmed');
  });
});

describe('Hub-wide coordination', () => {
  it('delivers a gate whose member lives on another board and project of the same Hub', async () => {
    const f = await setup();
    await f.app.command({ type: 'board.create', hubId: f.hub.id, name: 'Board B' });
    const boardB = f.store.snapshot().boards.find(board => board.name === 'Board B')!;
    await f.store.saveBoardWorkflow(boardB.id, FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, boardId: boardB.id, title: 'Member on B', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Cross-board paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.sessions.sent).toHaveLength(0);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Cross-board paragraph.');
    const view = boardCoordinationView(f.hubs.requireHub(f.hub.id), boardB);
    const gate = view.gatesByTask[member.id]![0]!;
    expect(gate.boardName).toBe('Board B');
    // The production projection names the member's own board and project, so a client
    // reading the plan can open the card where it actually lives.
    expect(gate).toMatchObject({ boardId: boardB.id, projectId: f.project.id });
    const memberViews = view.plans[0]!.memberViews ?? [];
    expect(memberViews).toHaveLength(view.plans[0]!.members);
    expect(memberViews.find(value => value.taskId === member.id)).toMatchObject({ boardId: boardB.id, boardName: 'Board B', projectId: f.project.id, gated: true });
    // The milestone keeps the board it lives on, which is what makes it navigable.
    const sourceBoardId = f.store.snapshot().tasks.find(task => task.id === source.id)!.boardId;
    expect(gate.milestones[0]).toMatchObject({ taskId: source.id, boardId: sourceBoardId });
  });

  it('creates a planned member on another board and holds its first execution', async () => {
    const f = await setup();
    await f.app.command({ type: 'board.create', hubId: f.hub.id, name: 'Board B' });
    const boardB = f.store.snapshot().boards.find(board => board.name === 'Board B')!;
    await f.store.saveBoardWorkflow(boardB.id, PLANNED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: boardB.id, title: 'Planned on B', description: '', coordinationPlanId: plan.id }, true);
    expect(created.task.boardId).toBe(boardB.id);
    expect(created.firstExecution.status).toBe('held');
    const reviewed = f.store.coordinationPlan(plan.id)!.plan;
    expect(reviewed.revision).toBe(plan.revision + 1);
    expect(reviewed.members).toContain(created.task.id);
  });
});

describe('live running authority', () => {
  it('keeps the saved declared release while the source conversation is running', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Running member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Running-turn paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    const sessionId = member.sessionIds[0]!;
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Declared while queued.' });
    await endTurn(f.app, sessionId, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.sessions.sent).toHaveLength(0);

    // A fresh turn starts in the source conversation before the milestone lands.
    f.sessions.busy.add(sessionId);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await new Promise(resolve => setTimeout(resolve, 80));
    // The card is already in its destination, but the running turn keeps the entry held.
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
    expect(f.store.requireTask(member.id).heldEntry).toBeDefined();
    expect(f.sessions.sent).toHaveLength(0);
    expect(releasesOf(f, member.id)).toHaveLength(0);

    // Idle clearance releases the same saved entry once, with no new declaration.
    f.sessions.busy.delete(sessionId);
    await endTurn(f.app, sessionId, 2);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry).toBeUndefined();
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Running-turn paragraph.');
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(f.store.requireTask(member.id).pendingTransition).toBeUndefined();
  });
});

describe('admitted delivery journal after cleanup', () => {
  async function enqueueWithoutAppend(f: Awaited<ReturnType<typeof setup>>, memberId: string, sourceId: string, planId: string) {
    await f.app.command({ type: 'task.move', taskId: sourceId, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(memberId).columnId).toBe('apply');
    await expect.poll(() => releasesOf(f, memberId)[0]?.sessionId).toBeDefined();
    expect(f.store.requireTask(memberId).pendingTransition).toBeUndefined();
    // The unresolved entry keeps its run action as the safe retry affordance.
    expect(f.store.requireTask(memberId).instructionPending).toBeDefined();
    expect(releasesOf(f, memberId)[0]).toMatchObject({ outcome: 'pending', planId });
  }
  it('reconciles a normal post-enqueue receipt with no append as unconfirmed on reopen', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Queued member', description: '' });
    // A second open tab must not be mistaken for the destination conversation.
    await f.app.createConversation(member.id);
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Journal paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Queued declaration.' });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    f.sessions.deliverStageInstruction = async () => {};
    f.sessions.promptQueued = () => false;
    await enqueueWithoutAppend(f, member.id, source.id, plan.id);
    const pinned = releasesOf(f, member.id)[0]!.sessionId;
    expect(pinned).toBeDefined();
    await f.app.close();
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe, history: async sessionId => (f.sessions.sent ?? []).filter(message => message.id === sessionId && message.requestId !== undefined).map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })) }, f.workspaces);
    await reopened.initialize();
    try {
      expect(reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)?.outcome).toBe('unconfirmed');
      expect(reopened.hubs.requireTask(member.id).task.instructionPending).toBeDefined();
      // The explicit retry is the only resend path and reuses the pinned identity.
      const release = reopened.hubs.requireHub(f.hub.id).coordination!.releases.find(value => value.taskId === member.id)!;
      f.sessions.deliverStageInstruction = async (sessionId, delivery) => {
        f.sessions.sent.push({ id: sessionId, text: delivery.text, requestId: delivery.requestId, kind: 'stage-instruction' } as never);
      };
      const marker = reopened.hubs.requireTask(member.id).task.instructionPending!;
      await reopened.command({ type: 'task.runInstruction', taskId: member.id, columnId: 'apply', expectedEnteredAt: marker.enteredAt, expectedInstruction: reopened.hubs.requireHub(f.hub.id).boards[0]!.workflow.columns.find(column => column.id === 'apply')!.onEnterPrompt! });
      await expect.poll(() => reopened.hubs.requireHub(f.hub.id).coordination!.releases.find(value => value.taskId === member.id)!.outcome).toBe('confirmed');
      expect(f.sessions.sent).toHaveLength(1);
      expect(f.sessions.sent[0]!.requestId).toBe(release.requestId);
      expect(reopened.hubs.requireTask(member.id).task.instructionPending).toBeUndefined();
    } finally { await reopened.close(); }
  });
});

describe('coordinated worktree admission', () => {
  it('releases a held entry inside an admitted worktree', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Worktree member', description: '' });
    await f.app.command({ type: 'worktree.create', taskId: member.id, mode: 'new', path: join(f.root, 'trees', 'coordinated'), branchName: 'coordinated' });
    await expect.poll(() => f.store.requireTask(member.id).worktree?.status).toBe('ready');
    const tree = f.store.requireTask(member.id).effectiveCwd;
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Worktree paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Run in the worktree.' });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    expect(f.sessions.sent).toHaveLength(0);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Worktree paragraph.');
    expect(f.store.requireTask(member.id).effectiveCwd).toBe(tree);
  });
});

describe('admitted delivery journal unreadable', () => {
  it('reports an unreadable admitted receipt as unconfirmed without resending', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Unreadable member', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Unreadable paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Declared.' });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    f.sessions.deliverStageInstruction = async () => {};
    f.sessions.promptQueued = () => false;
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => releasesOf(f, member.id)[0]?.sessionId).toBeDefined();
    await f.app.close();
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe, history: async () => { throw new Error('stored log failed validation'); } }, f.workspaces);
    await reopened.initialize();
    try {
      expect(reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)).toMatchObject({ outcome: 'unconfirmed' });
      expect(f.sessions.sent).toEqual([]);
    } finally { await reopened.close(); }
  });
});

describe('planned first start journal', () => {
  it('freezes the destination session before the planned transport', async () => {
    const f = await setup(PLANNED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id });
    const created = await f.app.createTaskAndStart({ projectId: f.project.id, boardId: plan.boardId, title: 'Planned journal', description: '', coordinationPlanId: plan.id }, true);
    expect(created.firstExecution.status).toBe('held');
    await f.app.command({ type: 'worktree.dismiss', taskId: created.task.id });
    const draftPlan = f.store.coordinationPlan(plan.id)!.plan;
    await patchPlan(f.store, plan.id, { expectedRevision: draftPlan.revision, upsertGates: [{ taskId: created.task.id, columnId: 'start', prerequisites: [], unlockContext: 'Planned paragraph.' }] });
    let atTransport: { journaled?: string; request?: string; delivered?: string; session?: string; entry?: string } | undefined;
    f.sessions.deliverStageInstruction = async (sessionId, delivery) => {
      const release = (f.hubs.requireHub(f.hub.id).coordination?.releases ?? []).find(value => value.taskId === created.task.id)!;
      atTransport = { journaled: release.sessionId, request: release.requestId, delivered: delivery.requestId, session: sessionId, entry: release.entryId };
      f.sessions.sent.push({ id: sessionId, text: delivery.text, requestId: delivery.requestId, kind: 'stage-instruction' } as never);
    };
    await startPlan(f.store, plan.id, f.store.coordinationPlan(plan.id)!.plan.revision);
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(atTransport).toBeDefined();
    expect(atTransport!.journaled).toBe(atTransport!.session);
    expect(atTransport!.request).toBe(atTransport!.delivered);
    expect(atTransport!.entry).toBe(f.store.requireTask(created.task.id).stageEntry?.id);
  });
});

describe('queued admitted receipt', () => {
  it('keeps a restored native queue item pending, not unconfirmed', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Queued tab', description: '' });
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Queued paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Declared.' });
    await endTurn(f.app, member.sessionIds[0]!, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    f.sessions.deliverStageInstruction = async () => {};
    f.sessions.promptQueued = () => true;
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => releasesOf(f, member.id)[0]?.sessionId).toBeDefined();
    await f.app.close();
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe, history: async () => [] }, f.workspaces);
    await reopened.initialize();
    try {
      expect(reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)?.outcome).toBe('pending');
    } finally { await reopened.close(); }
  });
});


describe('post-reopen live append', () => {
  it('settles an unconfirmed receipt when the exact append becomes readable, without resend', async () => {
    const f = await setup(DECLARED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Recovering receipt', description: '' });
    const destination = member.sessionIds[0]!;
    const other = await f.app.createConversation(member.id);
    const plan = await planWith(f.store, { ownerTaskId: planner.id, gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Recovered paragraph.' }] });
    await startPlan(f.store, plan.id, plan.revision);
    await f.app.command({ type: 'task.recordTransition', taskId: member.id, columnId: 'apply', reason: 'Declared.' });
    await endTurn(f.app, destination, 1);
    await expect.poll(() => f.store.requireTask(member.id).heldEntry?.hold?.gateId).toBe(plan.gates[0]!.id);
    // Enqueue without an append: the admission stays pending, then the journaled session is used.
    f.sessions.deliverStageInstruction = async () => {};
    f.sessions.promptQueued = () => false;
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => releasesOf(f, member.id)[0]?.sessionId).toBe(destination);
    const requestId = releasesOf(f, member.id)[0]!.requestId!;
    await f.app.close();
    let readable = false;
    const events: unknown[] = [];
    const reopened = new KanbanApp(await HubRepository.open(f.storage), f.sessions, f.git, { probe: f.probe, history: async () => { if (!readable) throw new Error('stored log failed validation'); return events; } }, f.workspaces);
    await reopened.initialize();
    try {
      expect(reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)?.outcome).toBe('unconfirmed');
      readable = true;
      // A production stage-instruction envelope is the durable append evidence.
      events.push({ type: 'user/message', seq: 2, data: createStageInstructionMessage({ text: 'Apply the change.', summary: 'Apply', requestId } as never) });
      // A different open tab must not settle this receipt, even with the same record readable.
      reopened.observe(other, { type: 'user/message', seq: 3, data: (events[0] as { data: unknown }).data });
      expect(reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)?.outcome).toBe('unconfirmed');
      // The pinned destination observes the exact append: confirmed, no transport.
      reopened.observe(destination, events[0] as never);
      await expect.poll(() => reopened.hubs.requireHub(f.hub.id).coordination?.releases.find(release => release.taskId === member.id)?.outcome).toBe('confirmed');
      expect(f.sessions.sent).toEqual([]);
      expect(reopened.hubs.requireTask(member.id).task.instructionPending).toBeUndefined();
    } finally { await reopened.close(); }
  });
});
