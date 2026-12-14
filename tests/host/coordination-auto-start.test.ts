import { afterEach, describe, expect, it } from 'vitest';
import { KanbanApp } from '../../src/host/app.js';
import type { Task } from '../../src/shared/types.js';
import { boardCoordinationView } from '../../src/domain/coordination-view.js';
import { fixture, taskWithConversation } from './helpers.js';

const FLOW = [
  'name: Auto start flow',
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

const BACK_FLOW = [
  'name: Back route flow',
  'initial_column: backlog',
  'columns:',
  '  - id: backlog',
  '    label: Backlog',
  '    allowed_transitions: [apply]',
  '  - id: apply',
  '    label: Apply',
  '    on_enter_prompt: |',
  '      Apply the change.',
  '    allowed_transitions: [review]',
  '  - id: review',
  '    label: Review',
  '    allowed_transitions: [apply, done]',
  '  - id: done',
  '    label: Done',
  '    allowed_transitions: []',
  '',
].join('\n');

const DECISION_FLOW = [
  'name: Decision source',
  'initial_column: gate',
  'columns:',
  '  - id: gate',
  '    label: Gate',
  '    decision:',
  '      question: Proceed?',
  '      options:',
  '        - id: go',
  '          title: Go',
  '          to: apply',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions: []',
  '',
].join('\n');

const SCRIPTED_FLOW = [
  'name: Scripted source',
  'initial_column: wait',
  'columns:',
  '  - id: wait',
  '    label: Wait',
  '    scripted:',
  '      language: bash',
  '      code: echo hi',
  '      directory: project',
  '      exits: {passed: apply}',
  '  - id: apply',
  '    label: Apply',
  '    allowed_transitions: []',
  '',
].join('\n');

let active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0)) await f.close(); });

async function setup(flow = FLOW, report?: (error: unknown) => void) {
  const f = await fixture({
    history: async sessionId => f.sessions.sent
      .filter(message => message.id === sessionId && message.requestId !== undefined)
      .map(message => ({ type: 'user/message', seq: 1, data: { source: { kind: 'stage-instruction', requestId: message.requestId }, role: 'user', content: [{ type: 'text', text: message.text }] } })),
    ...(report === undefined ? {} : { report }),
  });
  active.push(f);
  await f.store.setWorkflow(flow);
  return f;
}

const stageEntries = (f: Awaited<ReturnType<typeof fixture>>, taskId: string) =>
  (f.hubs.requireHub(f.hubs.defaultHubId()).coordination?.entries ?? []).filter(entry => entry.taskId === taskId).map(entry => entry.columnId);
const releasesOf = (f: Awaited<ReturnType<typeof fixture>>, taskId: string) =>
  (f.hubs.requireHub(f.hubs.defaultHubId()).coordination?.releases ?? []).filter(release => release.taskId === taskId);
const gateOfTask = (f: Awaited<ReturnType<typeof fixture>>, taskId: string, gateId: string) => {
  const hub = f.hubs.requireHub(f.hubs.defaultHubId());
  const board = hub.boards.find(value => value.id === f.board.id)!;
  return boardCoordinationView(hub, board).gatesByTask[taskId]?.find(gate => gate.gateId === gateId);
};
const wait = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));


describe('automatic start durable admission and race evidence (round 1)', () => {
  it('never restarts an admitted member after Stop and Start on a back-route workflow', async () => {
    const f = await setup(BACK_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Start once.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'review' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('review');
    await f.store.stopCoordinationPlan(plan.id);
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('review');
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply', 'review']);
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('stays admitted when a milestone card leaves and re-enters its milestone stage', async () => {
    const f = await setup(BACK_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'apply' }], unlockContext: 'Start after Source.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'review' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('review');
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'review' });
    await expect.poll(() => f.store.requireTask(source.id).columnId).toBe('review');
    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(source.id).columnId).toBe('apply');
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('review');
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(1);
  });

  it('keeps the same gate admitted across Stop, patch, Start while a new gate starts', async () => {
    const f = await setup(BACK_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const first = await taskWithConversation(f.app, { projectId: f.project.id, title: 'First', description: '' });
    const second = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Second', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: first.id, columnId: 'apply', prerequisites: [], unlockContext: 'First once.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(first.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await f.app.command({ type: 'task.move', taskId: first.id, columnId: 'review' });
    await expect.poll(() => f.store.requireTask(first.id).columnId).toBe('review');
    await f.store.stopCoordinationPlan(plan.id);
    const patched = await f.store.patchCoordinationPlan(plan.id, {
      expectedRevision: plan.revision,
      upsertGates: [{ id: plan.gates[0]!.id, taskId: first.id, columnId: 'apply', prerequisites: [], unlockContext: 'First revised.', autoStart: true }],
      addMembers: [second.id],
    });
    const withSecond = await f.store.patchCoordinationPlan(plan.id, {
      expectedRevision: patched.revision,
      upsertGates: [{ taskId: second.id, columnId: 'apply', prerequisites: [], unlockContext: 'Second starts.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, withSecond.revision);
    await expect.poll(() => f.store.requireTask(second.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(2);
    await wait();
    expect(f.store.requireTask(first.id).columnId).toBe('review');
    expect(releasesOf(f, first.id)).toHaveLength(1);
    expect(releasesOf(f, second.id)).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(2);
  });

  it('admits exactly one start when two passes are triggered together', async () => {
    const errors: unknown[] = [];
    const f = await setup(FLOW, error => errors.push(error));
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Start once together.', autoStart: true }],
    });
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const factsGate = new Promise<void>(resolve => { release = resolve; });
    const originalFacts = f.sessions.facts.bind(f.sessions);
    let first = true;
    f.sessions.facts = async (id: string) => {
      if (first) { first = false; entered(); await factsGate; }
      return originalFacts(id);
    };
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await enteredPromise;
    const internal = f.app as unknown as { autoStartPass(): void };
    internal.autoStartPass();
    internal.autoStartPass();
    release();
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await wait();
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('drops a pass that loses to a manual move with no second entry or release', async () => {
    const errors: unknown[] = [];
    const f = await setup(FLOW, error => errors.push(error));
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Manual move wins.', autoStart: true }],
    });
    let entered!: () => void;
    let release!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const factsGate = new Promise<void>(resolve => { release = resolve; });
    const originalFacts = f.sessions.facts.bind(f.sessions);
    let first = true;
    f.sessions.facts = async (id: string) => {
      if (first) { first = false; entered(); await factsGate; }
      return originalFacts(id);
    };
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await enteredPromise;
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'apply' });
    release();
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await wait();
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('releases one entry after restarting with an admitted but not yet placed transition', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'done', prerequisites: [], unlockContext: 'Restart pending.', autoStart: true }],
    });
    await f.app.close();
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await f.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === member.id)!;
      task.pendingTransition = {
        id: 'auto-pending-transition',
        fromColumnId: 'backlog',
        columnId: 'done',
        mode: 'move',
        status: 'waiting',
        coordinationAutoStart: true,
        reason: 'Coordination Plan: gate satisfied (revision ' + plan.revision + ')',
        ...(task.stageEntry === undefined ? {} : { sourceEntryId: task.stageEntry.id }),
      };
    });
    const restarted = new KanbanApp(f.hubs, f.sessions, f.git, { probe: f.probe }, f.workspaces);
    try {
      await restarted.initialize();
      await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('done');
      await wait();
      expect(stageEntries(f, member.id)).toEqual(['backlog', 'done']);
      const releases = releasesOf(f, member.id);
      expect(releases).toHaveLength(1);
      expect(releases[0]).toMatchObject({ origin: 'auto-start', outcome: 'no-turn', paragraph: 'Restart pending.' });
      expect(f.sessions.sent).toHaveLength(0);
    } finally { await restarted.close(); }
  });

  it('starts nothing when the in-progress count is at or above the limit and never moves members back', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const activeA = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Active A', description: '' });
    const activeB = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Active B', description: '' });
    const waiting = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Waiting', description: '' });
    await f.app.command({ type: 'task.move', taskId: activeA.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(activeA.id).columnId).toBe('apply');
    await f.app.command({ type: 'task.move', taskId: activeB.id, columnId: 'apply' });
    await expect.poll(() => f.store.requireTask(activeB.id).columnId).toBe('apply');
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      maxInProgress: 1,
      members: [activeA.id, activeB.id],
      gates: [{ taskId: waiting.id, columnId: 'apply', prerequisites: [], unlockContext: 'No free slot.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    expect(f.store.requireTask(waiting.id).columnId).toBe('backlog');
    expect(f.store.requireTask(activeA.id).columnId).toBe('apply');
    expect(f.store.requireTask(activeB.id).columnId).toBe('apply');
    expect(releasesOf(f, waiting.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    expect(gateOfTask(f, waiting.id, plan.gates[0]!.id)).toMatchObject({ autoStartState: 'ready-waiting', autoStartReason: 'no-slot' });
  });

  it('skips a member with a running turn, a pending question, or a pending approval', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const running = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Running', description: '' });
    const questioning = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Questioning', description: '' });
    const approving = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Approving', description: '' });
    const members = [running, questioning, approving];
    f.sessions.busy.add(running.sessionIds[0]!);
    f.sessions.awaiting.add(questioning.sessionIds[0]!);
    f.sessions.approvals.add(approving.sessionIds[0]!);
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      maxInProgress: 6,
      gates: members.map(member => ({ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Not while busy: ' + member.title, autoStart: true })),
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    for (const member of members) {
      expect(f.store.requireTask(member.id).columnId).toBe('backlog');
      expect(releasesOf(f, member.id)).toHaveLength(0);
      expect(gateOfTask(f, member.id, plan.gates.find(gate => gate.taskId === member.id)!.id)).toMatchObject({ autoStartState: 'ready-waiting' });
    }
    expect(f.sessions.sent).toHaveLength(0);
  });

  it('skips a member whose project is relocating', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    await f.store.transact(draft => {
      const project = draft.projects.find(value => value.id === f.project.id)!;
      const gitRootPath = f.project.gitRootPath;
      project.operation = {
        id: 'relocation-fixture',
        request: {
          from: { projectPath: f.project.projectPath, ...(gitRootPath === undefined ? {} : { gitRootPath }) },
          to: { name: f.project.name, projectPath: f.project.projectPath + '-moved', ...(gitRootPath === undefined ? {} : { gitRootPath: gitRootPath + '-moved' }) },
        },
        phase: 'waiting',
        migratedSessionIds: [],
        started: false,
        createdAt: new Date().toISOString(),
      };
    });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Not while relocating.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(releasesOf(f, member.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    expect(gateOfTask(f, member.id, plan.gates[0]!.id)).toMatchObject({ autoStartState: 'ready-waiting' });
  });

  it('keeps a satisfied gate pending when the member sits in a stage with no direct route', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const milestone = await f.app.createTask({ projectId: f.project.id, title: 'Milestone', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: milestone.id, columnId: 'done' }], unlockContext: 'After the milestone.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await f.app.command({ type: 'task.move', taskId: member.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('done');
    await f.app.command({ type: 'task.move', taskId: milestone.id, columnId: 'done' });
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('done');
    expect(releasesOf(f, member.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    expect(gateOfTask(f, member.id, plan.gates[0]!.id)).toMatchObject({ autoStartState: 'ready-waiting', autoStartReason: 'not-startable' });
  });

  it('does not start a member whose source stage is a decision stage', async () => {
    const f = await setup(DECISION_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await f.app.createTask({ projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Not from a decision.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('gate');
    expect(releasesOf(f, member.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    expect(gateOfTask(f, member.id, plan.gates[0]!.id)).toMatchObject({ autoStartState: 'ready-waiting', autoStartReason: 'not-startable' });
  });

  it('does not start a member whose source stage is a scripted stage', async () => {
    const f = await setup(SCRIPTED_FLOW);
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await f.app.createTask({ projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Not from a script.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await wait();
    expect(f.store.requireTask(member.id).columnId).toBe('wait');
    expect(releasesOf(f, member.id)).toHaveLength(0);
    expect(f.sessions.sent).toHaveLength(0);
    expect(gateOfTask(f, member.id, plan.gates[0]!.id)).toMatchObject({ autoStartState: 'ready-waiting', autoStartReason: 'not-startable' });
  });
});

describe('coordination plan automatic start', () => {
  it('starts an opted-in member once its milestone is proven and delivers the paragraph once', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const source = await f.app.createTask({ projectId: f.project.id, title: 'Source', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      maxInProgress: 4,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [{ taskId: source.id, columnId: 'done' }], unlockContext: 'Read Source first.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(f.sessions.sent).toHaveLength(0);
    expect(f.store.requireTask(member.id).autoMode?.enabled).not.toBe(true);

    await f.app.command({ type: 'task.move', taskId: source.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(f.sessions.sent[0]!.text).toContain('Apply the change.');
    expect(f.sessions.sent[0]!.text).toContain('Read Source first.');
    const releases = releasesOf(f, member.id);
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ planRevision: plan.revision, paragraph: 'Read Source first.', origin: 'auto-start' });
    expect(f.store.requireTask(member.id).pendingTransition).toBeUndefined();
  });

  it('starts a member with no conversation through the normal first-entry path', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await f.app.createTask({ projectId: f.project.id, title: 'Member', description: '' });
    expect(member.sessionIds).toEqual([]);
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Start this member from its plan.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    expect(f.sessions.sent[0]!.text).toContain('Apply the change.');
    expect(f.sessions.sent[0]!.text).toContain('Start this member from its plan.');
    expect(releasesOf(f, member.id)).toHaveLength(1);
  });

  it('skips a paused member and keeps its gate waiting', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    await f.app.command({ type: 'task.autoMode', taskId: member.id, enabled: true });
    await f.app.command({ type: 'task.pause', taskId: member.id, reason: 'Wait for the owner.' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Not while paused.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(f.sessions.sent).toHaveLength(0);
    expect(releasesOf(f, member.id)).toHaveLength(0);
  });

  it('keeps guarding when autoStart is absent', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Only after authorization.', autoStart: false }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    expect(f.sessions.sent).toHaveLength(0);
    expect(releasesOf(f, member.id)).toHaveLength(0);
  });

  it('starts nothing while stopped and starts the eligible members on Start', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'After Start.', autoStart: true }],
    });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await f.store.stopCoordinationPlan(plan.id);
    expect(f.store.requireTask(member.id).columnId).toBe('apply');
  });

  it('starts at most maxInProgress members in FIFO order and starts the next when a slot frees', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const members: Task[] = [];
    for (const title of ['First', 'Second', 'Third']) {
      members.push(await taskWithConversation(f.app, { projectId: f.project.id, title, description: '' }));
    }
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      maxInProgress: 1,
      gates: members.map(member => ({ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Paragraph for ' + member.title, autoStart: true })),
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(members[0]!.id).columnId).toBe('apply');
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(f.store.requireTask(members[1]!.id).columnId).toBe('backlog');
    expect(f.store.requireTask(members[2]!.id).columnId).toBe('backlog');
    let inProgress = 0;
    const hub = f.hubs.requireHub(f.hubs.defaultHubId());
    for (const member of members) {
      const task = hub.tasks.find(value => value.id === member.id)!;
      if (task.columnId !== 'backlog' && task.columnId !== 'done') inProgress += 1;
    }
    expect(inProgress).toBeLessThanOrEqual(1);
    await f.app.command({ type: 'task.move', taskId: members[0]!.id, columnId: 'done' });
    await expect.poll(() => f.store.requireTask(members[1]!.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(2);
    expect(f.store.requireTask(members[2]!.id).columnId).toBe('backlog');
  });

  it('does not duplicate an automatic start across a host restart', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'apply', prerequisites: [], unlockContext: 'Restart paragraph.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('apply');
    await expect.poll(() => f.sessions.sent.length).toBe(1);
    await f.app.close();
    const restarted = new KanbanApp(f.hubs, f.sessions, f.git, { probe: f.probe }, f.workspaces);
    await restarted.initialize();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(stageEntries(f, member.id)).toEqual(['backlog', 'apply']);
    expect(releasesOf(f, member.id)).toHaveLength(1);
    expect(f.sessions.sent).toHaveLength(1);
    await restarted.close();
  });

  it('records a no-turn outcome when the destination designates no agent turn', async () => {
    const f = await setup();
    const planner = await f.app.createTask({ projectId: f.project.id, title: 'Planner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member', description: '' });
    const plan = await f.store.createCoordinationPlan({
      ownerTaskId: planner.id,
      gates: [{ taskId: member.id, columnId: 'done', prerequisites: [], unlockContext: 'Context without a turn.', autoStart: true }],
    });
    await f.store.startCoordinationPlan(plan.id, plan.revision);
    await expect.poll(() => f.store.requireTask(member.id).columnId).toBe('done');
    const releases = releasesOf(f, member.id);
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ paragraph: 'Context without a turn.', outcome: 'no-turn', origin: 'auto-start' });
    expect(f.sessions.sent).toHaveLength(0);
  });
});
