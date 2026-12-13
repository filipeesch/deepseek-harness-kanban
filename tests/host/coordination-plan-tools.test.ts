import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolActivationContext, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CoordinationPlans } from '../../src/host/coordination.js';
import { COORDINATION_PLAN_TOOLS, productToolDefinitions, registerProductTools } from '../../src/host/tools.js';
import { fixture, taskWithConversation } from './helpers.js';

const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
afterEach(async () => { for (const f of active.splice(0).reverse()) await f.close(); });

const exec = (sessionId = 'ordinary-session') => ({ signal: new AbortController().signal, agent: { id: sessionId, session: { id: sessionId } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext);

/** Two stages, so a gate can guard one destination and require the other. */
const WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    allowed_transitions: [done]', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));
/** An initial stage with an entry instruction, so an ordinary creation queues a start. */
const INSTRUCTED_WORKFLOW = ['name: Flow', 'initial_column: backlog', 'columns:', '  - id: backlog', '    label: Backlog', '    on_enter_prompt: |', '      Start the task.', '  - id: done', '    label: Done', ''].join(String.fromCharCode(10));

function named(definitions: ToolDefinition[], name: string): ToolDefinition {
  const definition = definitions.find(value => value.name === name);
  if (!definition) throw new Error('Missing tool ' + name);
  return definition;
}

async function setup() {
  const f = await fixture();
  active.push(f);
  await f.store.saveBoardWorkflow(f.board.id, WORKFLOW);
  const coordinationPlans = new CoordinationPlans(f.app.hubs);
  const tools = productToolDefinitions(f.app, f.app.boards, undefined, { coordinationPlans, isProjectPlanner: session => (session as { id?: string }).id === 'planner-session' });
  const run = (name: string, args: Record<string, unknown>, sessionId?: string): Promise<unknown> => named(tools, name).execute(args, sessionId === undefined ? exec() : exec(sessionId));
  return { ...f, coordinationPlans, tools, run };
}

async function cards(f: Awaited<ReturnType<typeof setup>>) {
  const owner = await f.store.createTask({ projectId: f.project.id, title: 'Plan owner', description: '' });
  const member = await f.store.createTask({ projectId: f.project.id, title: 'Member card', description: '' });
  const milestone = await f.store.createTask({ projectId: f.project.id, title: 'Milestone card', description: '' });
  return { owner, member, milestone };
}

function gateOf(value: { gates: Array<{ id: string; unlockContext: string }> }): { id: string; unlockContext: string } {
  const gate = value.gates[0];
  if (!gate) throw new Error('The plan has no gate.');
  return gate;
}

describe('the coordination plan tool preset', () => {
  interface Registration { readonly name: string; readonly when?: (context: ToolActivationContext) => boolean }
  function fakeContext() {
    const registrations: Registration[] = [];
    const definitions: ToolDefinition[] = [];
    const context = {
      tools: {
        get: () => undefined,
        register: (definition: ToolDefinition, options: { when?: (context: ToolActivationContext) => boolean } = {}) => {
          registrations.push({ name: definition.name, ...(options.when === undefined ? {} : { when: options.when }) });
          definitions.push(definition);
          return () => {};
        },
      },
      get: (service: string) => (service === 'agentPresets' ? { presetForSession: (session: unknown) => (session as { preset: string }).preset } : undefined),
    };
    return { context: context as unknown as Context, registrations, definitions };
  }
  const activation = (preset: string | null) => ({ agent: { session: { preset } }, modelSelection: {}, signal: new AbortController().signal } as unknown as ToolActivationContext);

  it('declares all seven tools for the planner and none for another preset', async () => {
    const f = await setup();
    const { context, registrations } = fakeContext();
    const dispose = registerProductTools(context, f.app, undefined, { coordinationPlans: f.coordinationPlans });
    dispose();
    for (const name of COORDINATION_PLAN_TOOLS) {
      const gate = registrations.find(entry => entry.name === name)?.when;
      expect(gate, name).toBeDefined();
      expect(gate!(activation('kanban-project-planner')), name).toBe(true);
      expect(gate!(activation('kanban-project-manager')), name).toBe(false);
      expect(gate!(activation('kanban-workflow-architect')), name).toBe(false);
      expect(gate!(activation('kanban-workflow-operator')), name).toBe(false);
      expect(gate!(activation(null)), name).toBe(false);
    }
  });

  it('links a planned card through the mounted registration for the planner session only', async () => {
    const f = await setup();
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Mounted owner', description: '' });
    const plan = await f.coordinationPlans.create({ ownerTaskId: owner.id });
    const { context, definitions } = fakeContext();
    const dispose = registerProductTools(context, f.app, undefined, { coordinationPlans: f.coordinationPlans });
    try {
      const createCard = named(definitions, 'create_card');
      const plannerExec = { signal: new AbortController().signal, agent: { id: 'planner', session: { preset: 'kanban-project-planner' } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
      const ordinaryExec = { signal: new AbortController().signal, agent: { id: 'ordinary', session: { preset: 'kanban-workflow-operator' } }, deferContext: vi.fn(), concludeTurn: vi.fn() } as unknown as ToolRunContext;
      const args = { project_id: f.project.id, board_id: f.board.id, title: 'Mounted member', description: 'Mounted member body.', coordination_plan_id: plan.id };
      await expect(createCard.execute(args, ordinaryExec)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(f.store.snapshot().tasks.some(task => task.title === 'Mounted member')).toBe(false);
      const created = await createCard.execute(args, plannerExec) as { id: string };
      expect(created.id).toBeDefined();
      expect(f.store.coordinationPlan(plan.id)!.plan.members).toContain(created.id);
    } finally { dispose(); }
  });

  it('declares no plan tool when the composition binds no service', async () => {
    const f = await setup();
    const names = productToolDefinitions(f.app, f.app.boards).map(tool => tool.name);
    for (const name of COORDINATION_PLAN_TOOLS) expect(names, name).not.toContain(name);
  });
});

describe('coordination plan writes', () => {
  it('creates, patches, starts, and stops one plan through the real host', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', {
      owner_task_id: owner.id,
      members: [member.id],
      gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Start after the milestone.' }],
    }) as { planId: string; state: string; revision: number; activeRevision?: number; members: string[]; gates: Array<{ id: string; unlockContext: string }> };
    expect(created).toMatchObject({ ownerTaskId: owner.id, state: 'draft', revision: 1, members: [member.id] });
    expect(created.activeRevision).toBeUndefined();
    expect(gateOf(created).unlockContext).toBe('Start after the milestone.');

    const gateId = gateOf(created).id;
    const patched = await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 1,
      upsert_gates: [{ gate_id: gateId, task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Start after the reviewed milestone.' }],
    }) as { planId: string; state: string; revision: number; gates: Array<{ id: string; unlockContext: string }> };
    expect(patched).toMatchObject({ planId: created.planId, state: 'draft', revision: 2 });
    expect(gateOf(patched).id).toBe(gateId);
    expect(gateOf(patched).unlockContext).toBe('Start after the reviewed milestone.');

    const started = await f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 2 }) as { state: string; revision: number; activeRevision?: number };
    expect(started).toMatchObject({ state: 'active', revision: 2, activeRevision: 2 });

    const stopped = await f.run('stop_coordination_plan', { plan_id: created.planId }) as { state: string; revision: number; activeRevision?: number; gates: unknown[] };
    expect(stopped).toMatchObject({ state: 'stopped', revision: 2, activeRevision: 2 });
    expect(stopped.gates).toHaveLength(1);

    const repatched = await f.run('patch_coordination_plan', {
      plan_id: created.planId,
      expected_revision: 2,
      upsert_gates: [{ gate_id: gateId, task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'A later reviewed paragraph.' }],
    }) as { state: string; revision: number; activeRevision?: number };
    expect(repatched).toMatchObject({ state: 'stopped', revision: 3, activeRevision: 2 });
    expect((await f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 3 }) as { state: string; activeRevision?: number })).toMatchObject({ state: 'active', activeRevision: 3 });
    expect((await f.run('stop_coordination_plan', { plan_id: created.planId }) as { state: string }).state).toBe('stopped');
  });

  it('refuses an active edit and a stale revision without changing the plan', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', {
      owner_task_id: owner.id,
      gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Reviewed paragraph.' }],
    }) as { planId: string; gates: Array<{ id: string }> };
    // A revision the caller read before another accepted patch is refused.
    await f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 1, add_members: [milestone.id] });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 1, add_members: [owner.id] })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 1 })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    // The reviewed revision activates, then edits are refused until Stop.
    await expect(f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 2 })).resolves.toMatchObject({ state: 'active' });
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, add_members: [owner.id] })).rejects.toMatchObject({ code: 'PLAN_ACTIVE' });
    const read = await f.run('get_coordination_plan', { plan_id: created.planId }) as { state: string; revision: number; members: string[] };
    expect(read).toMatchObject({ state: 'active', revision: 2, members: [member.id, milestone.id] });
    await expect(f.run('stop_coordination_plan', { plan_id: created.planId })).resolves.toMatchObject({ state: 'stopped' });
    // A stopped plan accepts the next reviewed revision.
    await expect(f.run('patch_coordination_plan', { plan_id: created.planId, expected_revision: 2, remove_members: [milestone.id] })).resolves.toMatchObject({ state: 'stopped', revision: 3 });
  });

  it('refuses a plan that does not exist with an actionable problem', async () => {
    const f = await setup();
    await expect(f.run('get_coordination_plan', { plan_id: 'ghost' })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    await expect(f.run('validate_coordination_plan', { plan_id: 'ghost' })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    await expect(f.run('patch_coordination_plan', { plan_id: 'ghost', expected_revision: 1, add_members: ['x'] })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    await expect(f.run('start_coordination_plan', { plan_id: 'ghost', expected_revision: 1 })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
    await expect(f.run('stop_coordination_plan', { plan_id: 'ghost' })).rejects.toMatchObject({ code: 'PLAN_NOT_FOUND' });
  });
});

describe('planned creation through create_card', () => {
  it('creates the card and its membership together and reports the first execution as held', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Planning card', description: '' });
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    const before = f.store.snapshot().tasks.length;
    const created = await f.run('create_card', {
      board_id: f.board.id,
      project_id: f.project.id,
      title: 'Planned card',
      description: 'Body',
      coordination_plan_id: plan.planId,
    }, 'planner-session') as { id: string; firstExecution: { status: string } };
    expect(created.firstExecution).toEqual({ status: 'held' });
    const stored = f.store.snapshot();
    expect(stored.tasks).toHaveLength(before + 1);
    const card = stored.tasks.find(task => task.id === created.id)!;
    expect(card.deferredFirstStart).toMatchObject({ planId: plan.planId, status: 'held' });
    expect(stored.coordination?.plans[0]?.members).toContain(created.id);
    // Nothing is prepared, sent, or started before the plan releases the entry.
    expect(f.git.created).toBe(0);
    expect(f.sessions.sent).toEqual([]);
    expect(f.sessions.dirs.size).toBe(0);
    const read = await f.run('get_card', { task_id: created.id }) as { firstExecution: { status: string }; coordination: { deferredFirstExecution?: { planId: string } } };
    expect(read.firstExecution).toEqual({ status: 'not-applicable' });
    expect(read.coordination.deferredFirstExecution).toEqual({ planId: plan.planId, status: 'held' });
  });

  it('leaves no card or membership behind when the plan cannot take it', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Planning card', description: '' });
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    await f.store.transact(draft => { draft.coordination!.plans[0]!.members = Array.from({ length: 100 }, (_value, index) => 'ghost-' + index); });
    const before = JSON.stringify(f.store.snapshot());
    await expect(f.run('create_card', {
      board_id: f.board.id,
      project_id: f.project.id,
      title: 'Refused planned card',
      description: 'Body',
      coordination_plan_id: plan.planId,
    }, 'planner-session')).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    expect(JSON.stringify(f.store.snapshot())).toBe(before);
    expect(f.sessions.sent).toEqual([]);
  });

  it('refuses planned creation from a session that is not the project planner', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Planning card', description: '' });
    const plan = await f.run('create_coordination_plan', { owner_task_id: owner.id }) as { planId: string };
    const before = f.store.snapshot().tasks.length;
    await expect(f.run('create_card', {
      board_id: f.board.id,
      project_id: f.project.id,
      title: 'Not the planner',
      description: 'Body',
      coordination_plan_id: plan.planId,
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.store.snapshot().tasks).toHaveLength(before);
  });

  it('keeps ordinary creation when no plan is named', async () => {
    const f = await setup();
    await f.store.saveBoardWorkflow(f.board.id, INSTRUCTED_WORKFLOW);
    const created = await f.run('create_card', { board_id: f.board.id, project_id: f.project.id, title: 'Ordinary card', description: 'Body' }) as { id: string; firstExecution: { status: string } };
    expect(created.firstExecution).toEqual({ status: 'queued' });
    const stored = f.store.snapshot();
    expect(stored.coordination?.plans).toEqual([]);
    expect(stored.tasks.find(task => task.id === created.id)?.deferredFirstStart).toBeUndefined();
    await f.app.whenFirstStartsSettled();
  });
});

describe('route and hold receipts', () => {
  it('reports a retained hold and a future gate without moving the card', async () => {
    const f = await setup();
    const owner = await f.store.createTask({ projectId: f.project.id, title: 'Plan owner', description: '' });
    const member = await taskWithConversation(f.app, { projectId: f.project.id, title: 'Member card', description: '' });
    const milestone = await f.store.createTask({ projectId: f.project.id, title: 'Milestone card', description: '' });
    const created = await f.run('create_coordination_plan', {
      owner_task_id: owner.id,
      gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Reviewed paragraph.' }],
    }) as { planId: string; gates: Array<{ id: string; prerequisites: Array<{ id: string; stageIdentity: string }> }> };
    const gate = created.gates[0]!;
    await f.run('start_coordination_plan', { plan_id: created.planId, expected_revision: 1 });

    // A destination targeted by the active gate reports a future rule, not a hold.
    const declared = await f.run('set_next_transition', { column_id: 'done', reason: 'The gate should hold this entry.' }, member.sessionIds[0]) as { coordinationGate?: { status: string; gateId: string; planId: string }; stage: { columnId: string } };
    expect(declared.stage.columnId).toBe('backlog');
    expect(declared.coordinationGate).toMatchObject({ status: 'future', gateId: gate.id, planId: created.planId });
    expect(f.store.requireTask(member.id).columnId).toBe('backlog');

    // A real retained request reports the gate and the missing milestone it waits for.
    await f.store.transact(draft => {
      const task = draft.tasks.find(value => value.id === member.id)!;
      task.pendingTransition = {
        id: 'pending-hold', fromColumnId: 'backlog', columnId: 'done', mode: 'move', status: 'waiting',
        coordination: {
          planId: created.planId, gateId: gate.id, planRevision: 1, planState: 'active',
          missing: [{ prerequisiteId: gate.prerequisites[0]!.id, taskId: milestone.id, stageIdentity: gate.prerequisites[0]!.stageIdentity }],
          at: new Date().toISOString(),
        },
      };
    });
    const before = JSON.stringify(f.store.snapshot());
    const routes = await f.run('list_allowed_transitions', { task_id: member.id }) as { coordination?: { gateId: string; planId: string; planRevision: number; planState: string; missing: Array<{ taskId: string; taskTitle?: string; stageName?: string }> } };
    expect(routes.coordination).toMatchObject({ gateId: gate.id, planId: created.planId, planRevision: 1, planState: 'active' });
    expect(routes.coordination!.missing).toEqual([expect.objectContaining({ taskId: milestone.id, taskTitle: 'Milestone card', stageName: 'Done' })]);
    // The read reports the hold and changes nothing.
    expect(JSON.stringify(f.store.snapshot())).toBe(before);
  });
});

describe('coordination plan reads', () => {
  it('lists plans scoped by board, project, and owner without changing anything', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const first = await f.run('create_coordination_plan', { owner_task_id: owner.id, members: [member.id] }) as { planId: string };
    const second = await (async () => {
      const other = await f.store.createTask({ projectId: f.project.id, title: 'Second owner', description: '' });
      return f.run('create_coordination_plan', { owner_task_id: other.id }) as Promise<{ planId: string }>;
    })();
    const secondBoard = await f.store.addBoard('Second board');
    const otherBoardCard = await f.store.createTask({ projectId: f.project.id, boardId: secondBoard.id, title: 'Other board owner', description: '' });
    const third = await f.run('create_coordination_plan', { owner_task_id: otherBoardCard.id }) as { planId: string };
    const otherProject = await f.store.saveProject({ name: 'Other project', projectPath: f.projectPath, gitRootPath: f.gitRoot });
    const otherProjectCard = await f.store.createTask({ projectId: otherProject.id, title: 'Other project owner', description: '' });
    const fourth = await f.run('create_coordination_plan', { owner_task_id: otherProjectCard.id }) as { planId: string };

    const before = JSON.stringify(f.store.snapshot());
    const byBoard = await f.run('list_coordination_plans', { board_id: f.board.id }) as Array<{ id: string }>;
    expect(byBoard.map(plan => plan.id).sort()).toEqual([first.planId, second.planId, fourth.planId].sort());
    const byProject = await f.run('list_coordination_plans', { project_id: f.project.id }) as Array<{ id: string }>;
    expect(byProject.map(plan => plan.id).sort()).toEqual([first.planId, second.planId, third.planId].sort());
    const byOwner = await f.run('list_coordination_plans', { owner_task_id: owner.id }) as Array<{ id: string; members: string[]; state: string; revision: number }>;
    expect(byOwner.map(plan => plan.id)).toEqual([first.planId]);
    expect(byOwner[0]).toMatchObject({ state: 'draft', revision: 1, members: [member.id] });
    // Reads report persisted state and never move a card or send a message.
    expect(JSON.stringify(f.store.snapshot())).toBe(before);
    expect(f.sessions.sent).toEqual([]);
    const card = f.store.requireTask(member.id);
    expect(card.columnId).toBe('backlog');
    expect(card.position).toBe(member.position);
  });

  it('reports validation findings for a deleted milestone without mutating the plan', async () => {
    const f = await setup();
    const { owner, member, milestone } = await cards(f);
    const created = await f.run('create_coordination_plan', {
      owner_task_id: owner.id,
      gates: [{ task_id: member.id, column_id: 'done', prerequisites: [{ task_id: milestone.id, column_id: 'done' }], unlock_context: 'Reviewed paragraph.' }],
    }) as { planId: string };
    await f.store.transact(draft => { draft.tasks = draft.tasks.filter(task => task.id !== milestone.id); });
    const before = JSON.stringify(f.store.snapshot());
    const validation = await f.run('validate_coordination_plan', { plan_id: created.planId }) as { ok: boolean; findings: Array<{ code: string; message: string; gateId?: string }> };
    expect(validation.ok).toBe(false);
    expect(validation.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'missing-task', message: expect.stringContaining('no longer exists') })]));
    const read = await f.run('get_coordination_plan', { plan_id: created.planId }) as { ok: boolean; findings: unknown[] };
    expect(read.ok).toBe(false);
    expect(read.findings).toHaveLength(1);
    expect(JSON.stringify(f.store.snapshot())).toBe(before);
    expect(f.sessions.sent).toEqual([]);
  });
});
